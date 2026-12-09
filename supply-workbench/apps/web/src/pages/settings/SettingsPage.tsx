import { settingsSection, settingsSectionLabels } from './settings-section.js';
import { useEffect, useState, type ReactNode } from 'react';
import { Navigate, useSearchParams } from 'react-router';
import { Alert, Button, Result, Skeleton } from 'antd';
import {
  AuditEntryViewSchema,
  SettingsSchema,
  UserViewSchema,
  listResponseSchema,
  type AuditEntryView,
  type ListResponse,
  type Settings,
  type UserView,
} from '@sw/contracts';
import { apiErrorMessage, apiGet, asArray } from '../../shared/api/client.js';
import type { UiNotice } from '../../shared/ui/notice.js';
import { WorkbenchPage } from '../../shared/ui/page.js';
import { ContentTabs } from '../../shared/ui/view-switch.js';
import { space } from '../../theme/tokens.js';
import { importDataSourceOf, importDataSourcesSearch } from '../imports/import-data-source-location.js';
import { AuditPanel, ThresholdPanel, UsersPanel } from './SettingsPanels.js';
import { settingsFormCss } from './settings-form-css.js';

export function SettingsPage() {
  const [params, setParams] = useSearchParams();
  const { activeKey, defaultSection } = settingsSection(params);
  const isSourceRedirect = params.get('section') === 'sources';
  const { status, sections } = useSettingsData(params.get('entity') ?? '', !isSourceRedirect);
  if (isSourceRedirect) {
    const source = importDataSourceOf(params.get('source')) ?? 'overview';
    return <Navigate to={{ pathname: '/imports', search: importDataSourcesSearch('', source) }} replace />;
  }
  return (
    <WorkbenchPage title="设置">
      <style>{settingsFormCss()}</style>
      <ContentTabs
        aria-label="设置内容"
        activeKey={activeKey}
        onChange={(key) => setParams((previous) => nextSettingsParams({ key, previous, defaultSection }))}
        items={(['users', 'settings', 'audit'] as const).map((key) => ({
          key,
          label: settingsSectionLabels[key],
          children: <SettingsContent {...status}>{sections[key]}</SettingsContent>,
        }))}
      />
    </WorkbenchPage>
  );
}

function useSettingsData(entity: string, enabled: boolean) {
  const [users, setUsers] = useState<readonly UserView[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [audit, setAudit] = useState<ListResponse<AuditEntryView> | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [message, setMessage] = useState<UiNotice | null>(null);
  // Keep the first render useful for SSR and route snapshots. The effect below
  // immediately moves the page into an explicit loading state in the browser.
  const [loadState, setLoadState] = useState<SettingsLoadState>({ kind: 'ready' });
  const refresh = () => {
    setLoadState({ kind: 'loading' });
    setMessage(null);
    void load({ entity, setUsers, setSettings, setAudit, setLoadState });
  };
  useEffect(() => { if (enabled) refresh(); }, [entity, enabled]);
  const status = { message, loadState, onRetry: refresh };
  const sections = {
    users: <UsersPanel users={users} onRefresh={refresh} setMessage={setMessage} />,
    settings: settings === null ? null : <ThresholdPanel settings={settings} onDone={setSettings} setMessage={setMessage} />,
    audit: <AuditPanel audit={audit} openId={openId} setOpenId={setOpenId} />,
  };
  return { status, sections };
}

function nextSettingsParams({ key, previous, defaultSection }: {
  readonly key: string;
  readonly previous: URLSearchParams;
  readonly defaultSection: string;
}) {
  const next = new URLSearchParams(previous);
  if (key === defaultSection) next.delete('section');
  else next.set('section', key);
  next.delete('source');
  return next;
}

type SettingsLoadState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready' }
  | { readonly kind: 'error'; readonly message: string };

function SettingsContent(input: {
  readonly message: UiNotice | null;
  readonly loadState: SettingsLoadState;
  readonly onRetry: () => void;
  readonly children: ReactNode;
}) {
  return (
    <>
      {input.message === null ? null : <Alert style={{ marginBottom: space[4] }} type={input.message.kind} showIcon title={input.message.text} />}
      {input.loadState.kind === 'loading' ? <Skeleton active paragraph={{ rows: 10 }} /> : null}
      {input.loadState.kind === 'error' ? <Result status="error" title="设置没有读出来" subTitle={input.loadState.message} extra={<Button type="primary" onClick={input.onRetry}>重试</Button>} /> : null}
      {input.loadState.kind === 'ready' ? input.children : null}
    </>
  );
}

async function load(input: {
  readonly entity: string;
  readonly setUsers: (users: readonly UserView[]) => void;
  readonly setSettings: (settings: Settings) => void;
  readonly setAudit: (entries: ListResponse<AuditEntryView>) => void;
  readonly setLoadState: (state: SettingsLoadState) => void;
}) {
  try {
    const query = input.entity === '' ? '' : `?entity=${encodeURIComponent(input.entity)}`;
    const [users, settings, audit] = await Promise.all([
      apiGet('/api/v1/users', asArray(UserViewSchema)),
      apiGet('/api/v1/settings', SettingsSchema),
      apiGet(`/api/v1/audit${query}`, listResponseSchema(AuditEntryViewSchema)),
    ]);
    input.setUsers(users);
    input.setSettings(settings);
    input.setAudit(audit);
    input.setLoadState({ kind: 'ready' });
  } catch (error) {
    input.setLoadState({ kind: 'error', message: apiErrorMessage(error) ?? '检查登录或网络后重试。' });
  }
}

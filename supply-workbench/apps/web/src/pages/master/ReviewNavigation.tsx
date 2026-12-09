import { useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router';
import type { QueueFacts } from '../../features/shell/index.js';
import { writeUrlState } from '../../shared/hooks/url-state.js';
import { MASTER_TABS, masterTabOf, preferredMasterTab, writeMasterTab, type FactoryReviewScope, type MasterTabKey } from './master-tabs.js';
import { readPartyAliasDrawer } from './party-alias-drawer-url.js';

export function useReviewType(params: URLSearchParams, queue: QueueFacts): MasterTabKey | null {
  const [firstType, setFirstType] = useState<MasterTabKey | null>(null);
  if (params.has('tab') || params.has('importBatchId') || readPartyAliasDrawer(params.toString()) !== null) return masterTabOf(params.get('tab'));
  if (firstType !== null || queue.kind === 'pending') return firstType;
  const preferred = preferredMasterTab(queue);
  setFirstType(preferred);
  return preferred;
}

export function ReviewNavigation({ tab, scope }: { readonly tab: MasterTabKey | null; readonly scope: FactoryReviewScope }) {
  const { search, state } = useLocation();
  return <div className="master-review-controls">
    <ReviewLinks label="待处理类型">
      {MASTER_TABS.map(({ key, label }) => <Link key={key} to={{ search: writeMasterTab(search, key) }} state={state}
        aria-current={tab === key ? 'page' : undefined}>{label}</Link>)}
    </ReviewLinks>
    {tab === 'factory-link' ? <FactoryReviewNavigation search={search} state={state} scope={scope} /> : null}
  </div>;
}

function FactoryReviewNavigation({ search, state, scope }: {
  readonly search: string;
  readonly state: unknown;
  readonly scope: FactoryReviewScope;
}) {
  const factorySearch = writeMasterTab(search, 'factory-link');
  const isDiagnostic = scope !== 'actionable';
  return <>
    <ReviewLinks label="工厂关联视图">
      <Link to={{ search: factorySearch }} state={state} aria-current={!isDiagnostic ? 'page' : undefined}>处理上报</Link>
      <Link to={{ search: writeUrlState(factorySearch, { scope: isDiagnostic ? scope : 'active' }) }} state={state}
        aria-current={isDiagnostic ? 'page' : undefined}>关联诊断</Link>
    </ReviewLinks>
    {isDiagnostic ? <ReviewLinks label="诊断范围">
      <Link to={{ search: writeUrlState(factorySearch, { scope: 'active' }) }} state={state}
        aria-current={scope === 'active' ? 'page' : undefined}>当前</Link>
      <Link to={{ search: writeUrlState(factorySearch, { scope: 'historical' }) }} state={state}
        aria-current={scope === 'historical' ? 'page' : undefined}>历史</Link>
    </ReviewLinks> : null}
  </>;
}

function ReviewLinks({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return <nav aria-label={label} className="master-review-links">{children}</nav>;
}

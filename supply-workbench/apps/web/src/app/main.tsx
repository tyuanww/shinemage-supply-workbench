import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { App as AntApp, Button, ConfigProvider, Result } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import 'antd/dist/reset.css';
import '../theme/cards.css';
import { antdThemes, themePatchCss } from '../theme/antd.js';
import { ColorModeProvider, useColorMode } from '../theme/color-mode.js';
import { SessionMetaSchema, type MeResponse } from '@sw/contracts';
import { ApiError, apiGet } from '../shared/api/client.js';
import { failureText, read, readFailureOf, ReadError } from '../shared/api/reads.js';
import { RouteImportFailure, RouteLoading } from './route-content.js';
import { SignedOutRoutes } from './signed-out-routes.js';
import { fontFamily } from '../theme/tokens.js';
import { setBusinessTimeZone } from '../shared/business-time-zone.js';
import { BrowserEntryHistory } from '../shared/hooks/browser-entry-history.js';

const root = document.querySelector('#root');
if (root === null) throw new Error('找不到根节点');

async function boot(mount: Element): Promise<void> {
  provideStaticMediaQueries();
  if (import.meta.env.DEV) {
    const mocks = await import('../mocks/browser.js');
    await mocks.startMocks();
  }
  const session = loadSession();
  const app = createRoot(mount);
  function render(state: BootState) {
    app.render(<ColorModeProvider><AppRoot state={state} /></ColorModeProvider>);
  }
  render({ kind: 'loading' });
  render(await session);
}

function provideStaticMediaQueries(): void {
  if (typeof window.matchMedia === 'function') return;
  window.matchMedia = (media) => Object.assign(new EventTarget(), {
    media,
    matches: false,
    onchange: null,
    addListener() {},
    removeListener() {},
  });
}

type BootState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'signed-out' }
  | { readonly kind: 'signed-in'; readonly session: MeResponse; readonly View: typeof import('./routes.js').AppRoutes }
  | { readonly kind: 'route-import-failed' }
  | { readonly kind: 'failed'; readonly message: string };

function AppRoot({ state }: { readonly state: BootState }) {
  const { mode } = useColorMode();
  return (
    <StrictMode>
      <ConfigProvider theme={antdThemes[mode]} locale={zhCN} button={{ autoInsertSpace: false }}>
        <AntApp>
          <style>{themePatchCss}</style>
          <BrowserRouter>
            <BrowserEntryHistory>
              <div style={{ fontFamily }}>
                <BootScreen state={state} />
              </div>
            </BrowserEntryHistory>
          </BrowserRouter>
        </AntApp>
      </ConfigProvider>
    </StrictMode>
  );
}

function BootScreen(props: { readonly state: BootState }) {
  if (props.state.kind === 'loading') return <RouteLoading />;
  if (props.state.kind === 'failed') {
    return (
      <Result
        status="error"
        title="会话没有读出来"
        subTitle={props.state.message}
        extra={<Button type="primary" onClick={() => window.location.reload()}>重试</Button>}
      />
    );
  }
  if (props.state.kind === 'route-import-failed') return <RouteImportFailure />;
  if (props.state.kind === 'signed-out') return <SignedOutRoutes />;
  return <props.state.View user={props.state.session} />;
}

async function loadSession(): Promise<BootState> {
  try {
    const session = await read({ name: 'me' });
    const [, routes] = await Promise.all([readSessionMeta(), import('./routes.js').catch(() => null)]);
    if (routes === null) return { kind: 'route-import-failed' };
    return { kind: 'signed-in', session, View: routes.AppRoutes };
  } catch (error) {
    if (error instanceof ReadError && error.failure.kind === 'api') return { kind: 'signed-out' };
    if (error instanceof ApiError) return { kind: 'signed-out' };
    const failure = readFailureOf(error);
    if (failure === null) throw error;
    return { kind: 'failed', message: failureText(failure) };
  }
}

async function readSessionMeta(): Promise<void> {
  try {
    const meta = await apiGet('/api/v1/meta/session', SessionMetaSchema);
    setBusinessTimeZone(meta.businessTimeZone);
  } catch (error) {
    if (error instanceof ApiError) return;
    throw error;
  }
}

void boot(root);

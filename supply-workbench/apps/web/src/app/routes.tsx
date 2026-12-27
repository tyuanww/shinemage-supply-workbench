import { useEffect } from 'react';
import { Result } from 'antd';
import { Link, Navigate, Route, Routes, useLocation } from 'react-router';
import { NAV_ROUTES, PAGE_MANIFEST, type PageManifestEntry } from './page-manifest.js';
import type { SessionUser } from '@sw/contracts';
import { ActorRoles } from '../shared/actor.js';
import { ForbiddenPage, MissingPage, ReviewQueueProvider, routeAccess, shellHome, shellView, useProcurementDate, useShellLoad, type ShellLoadState } from '../features/shell/index.js';
import { Shell } from './Shell.js';
import { SignedOutRoutes } from './signed-out-routes.js';
import { RouteContent } from './route-content.js';
import { followUpLoginResume } from '../features/follow-up/line-list/follow-up-login.js';

export function AppRoutes({ user }: { readonly user: SessionUser | undefined }) {
  if (user === undefined) return <SignedOutRoutes />;
  return <SignedInRoutes user={user} />;
}

function SignedInRoutes({ user }: { readonly user: SessionUser }) {
  const resume = followUpLoginResume(useLocation());
  if (resume !== null) return <FollowUpLoginReturn {...resume} />;
  return (
    <ActorRoles roles={user.roles} userId={user.id}>
      <Routes>
        {PAGE_MANIFEST.filter((entry) => entry.standalone).map((entry) => pageRoute(entry, user.roles))}
        <Route element={<Workbench user={user} />}>
          <Route path="/" element={<Blank />} />
          <Route path="/login" element={<Blank />} />
          {PAGE_MANIFEST.filter((entry) => !entry.standalone).map((entry) => pageRoute(entry, user.roles))}
          <Route path="*" element={<MissingPage />} />
        </Route>
      </Routes>
    </ActorRoles>
  );
}

function FollowUpLoginReturn({ storageKey, to }: { readonly storageKey: string; readonly to: string | null }) {
  useEffect(() => {
    try { window.sessionStorage.removeItem(storageKey); } catch { /* Storage can be disabled. */ }
  }, [storageKey]);
  if (to === null) return <Result status="warning" title="登录成功，暂时无法恢复这组订单"
    subTitle="请在当前浏览器重新打开原来的订单链接。" extra={<Link to="/">回到工作台</Link>} />;
  return <Navigate to={to} replace />;
}

function pageRoute(entry: PageManifestEntry, roles: SessionUser['roles']) {
  const access = routeAccess({ roles, gate: entry.gate ?? 'always' });
  return <Route key={entry.path} path={entry.path} element={access === 'open' ? <RouteContent>{entry.element}</RouteContent> : <ForbiddenPage />} />;
}

function Workbench({ user }: { readonly user: SessionUser }) {
  const { pathname } = useLocation();
  const loaded = useShellLoad(user);
  if (pathname === '/' || pathname === '/login') {
    const home = shellHome({ roles: user.roles, queue: loaded.queue });
    return home === undefined ? null : <Navigate to={home} replace />;
  }
  return <WorkbenchShell user={user} loaded={loaded} pathname={pathname} />;
}

function WorkbenchShell({ user, loaded, pathname }: {
  readonly user: SessionUser;
  readonly loaded: ShellLoadState;
  readonly pathname: string;
}) {
  const procurementDate = useProcurementDate({ name: user.name, pathname });
  const view = shellView({
    user,
    queue: loaded.queue,
    today: loaded.today,
    procurementDate,
    navRoutes: NAV_ROUTES,
  });
  return (
    <ReviewQueueProvider queue={loaded.queue} refresh={loaded.refreshReviewQueue}>
      <Shell view={{ ...view, userId: user.id }} />
    </ReviewQueueProvider>
  );
}

function Blank(): null {
  return null;
}

import { useLayoutEffect, useRef, type MouseEvent } from 'react';
import { createPath, Link, matchPath, useLocation, type Location } from 'react-router';
import { orderLensOf } from '../features/follow-up/index.js';
import { isScheduleRiskAddress } from '../features/progress/index.js';
import { routeAccess, type NavRow } from '../features/shell/index.js';
import { importCenterReturn } from '../pages/imports/ImportBatchPage.js';
import { useOptionalLineDetailNavigation } from '../pages/lines/detail/desk-navigation.js';
import { productCatalogReturn, showcaseCatalogHref } from '../pages/products/product-catalog-url.js';
import { purchaseRecordParam } from '../pages/products/product-edit-url.js';
import { productSection } from '../pages/products/product-section.js';
import { settingsSection } from '../pages/settings/settings-section.js';
import { useActorRoles, useCan } from '../shared/actor.js';
import { detailReturnState } from '../shared/hooks/detail-return-focus.js';
import { writeUrlState } from '../shared/hooks/url-state.js';
import { destinationHref, navigationSelection, parentDestinationHref, type NavSelection } from './navigation-destinations.js';
import { PAGE_MANIFEST, type PageManifestEntry } from './page-manifest.js';
import { sidebarGroups } from './sidebar-groups.js';
import './workspace-breadcrumb.css';

type Target = { readonly to: string; readonly state?: unknown; readonly restoreSourceFocus?: boolean };
type Candidate = { readonly label: string; readonly target?: Target | null };
type Crumb = { readonly label: string; readonly target: Target | null; readonly isCurrent: boolean };
type Access = { readonly roles: ReturnType<typeof useActorRoles>; readonly canSeeRisk: boolean };
type LineNavigation = ReturnType<typeof useOptionalLineDetailNavigation>;
type TrailContext = { readonly page: PageManifestEntry; readonly location: Location<unknown>; readonly line: LineNavigation };

export function WorkspaceBreadcrumb({ rows, inline = false }: { readonly rows: readonly NavRow[]; readonly inline?: boolean }) {
  const location = useLocation();
  const roles = useActorRoles();
  const canSeeRisk = useCan('dashboard.read');
  const line = useOptionalLineDetailNavigation();
  const address = { to: createPath(location) };
  const { current, onLinkClick } = useBreadcrumbFocus(location.key, address.to);
  const trail = breadcrumbTrail({ rows, location, address, access: { roles, canSeeRisk }, line });
  if (trail.length === 0) return null;

  return <nav aria-label="当前位置" className="workspace-breadcrumb" data-inline={inline}>
    <ol>{trail.map(({ label, target, isCurrent }) => <li key={label}>
      {target === null ? <span aria-disabled="true" title="正在核对导入范围">{label}</span> : (
        <Link to={target.to} state={target.state} ref={isCurrent ? current : undefined}
          aria-current={isCurrent ? 'page' : undefined} title={inline ? label : undefined}
          onClick={(event) => onLinkClick(event, target)}>
          {label}
        </Link>
      )}
    </li>)}</ol>
  </nav>;
}

function useBreadcrumbFocus(key: string, address: string) {
  const current = useRef<HTMLAnchorElement>(null);
  const pending = useRef<{ key: string; link: HTMLAnchorElement; restoreSourceFocus: boolean } | null>(null);
  useLayoutEffect(() => {
    const click = pending.current;
    if (click === null || click.key === key) return;
    pending.current = null;
    const active = document.activeElement;
    if (active !== document.body && active !== click.link) return;
    if (click.restoreSourceFocus) {
      if (active === click.link) click.link.blur();
    } else current.current?.focus({ preventScroll: true });
  }, [key]);
  return {
    current,
    onLinkClick(event: MouseEvent<HTMLAnchorElement>, target: Target) {
      if (event.defaultPrevented || event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (target.to === address) {
        event.preventDefault();
        return;
      }
      pending.current = { key, link: event.currentTarget, restoreSourceFocus: target.restoreSourceFocus === true };
    },
  };
}

function breadcrumbTrail({ rows, location, address, access, line }: {
  readonly rows: readonly NavRow[]; readonly location: Location<unknown>; readonly address: Target; readonly access: Access; readonly line: LineNavigation;
}): readonly Crumb[] {
  const page = openPage(location, access);
  if (page === undefined) return [];
  const params = new URLSearchParams(location.search);
  const labels = pageLabels(page, params);
  const context = { page, location, line };
  const candidates = navigationCrumbs({ rows, active: navigationSelection(rows, location), hasPageLabels: labels.length > 0, context });
  const detail = detailTarget({ page, location, params });
  candidates.push(...labels.map((label, index) => index === 0 && detail !== undefined ? { label, target: detail } : { label }));
  const current = candidates.pop();
  return current === undefined ? [] : toCrumbs({ candidates, current: current.label, address, access });
}

function navigationCrumbs({ rows, active, hasPageLabels, context }: {
  readonly rows: readonly NavRow[];
  readonly active: NavSelection | undefined; readonly hasPageLabels: boolean; readonly context: TrailContext;
}): Candidate[] {
  if (active === undefined) return [];
  const { row, destination } = active;
  const { page, location } = context;
  const href = parentDestinationHref({ active, location });
  const parent = {
    label: row.label,
    ...(href === undefined ? {} : { target: navigationParentTarget(context, href) }),
  };
  const group = sidebarGroups({ rows, location, active }).activeRow;
  const grouped = groupedCrumbs({ group, parent, path: row.to, hasPageLabels, isOrderList: page.path === '/lines' });
  if (grouped !== undefined) return grouped;
  if (destination === undefined || hasPageLabels && (page.nav !== null || row.to === '/progress')) return [parent];
  return [parent, { label: destination.label, target: parentTarget(context, destinationHref({ row, destination, location })) }];
}

function groupedCrumbs({ group, parent, path, hasPageLabels, isOrderList }: {
  readonly group: ReturnType<typeof sidebarGroups>['activeRow'];
  readonly parent: Candidate;
  readonly path: NavRow['to'];
  readonly hasPageLabels: boolean;
  readonly isOrderList: boolean;
}): Candidate[] | undefined {
  if (group === undefined || group.to !== '/today' && group.to !== '/products') return undefined;
  const ancestor = { label: group.label, target: { to: group.to } };
  if (path === '/today') return [{ ...parent, label: group.label }];
  if (path === '/progress') return [ancestor];
  if (path === '/dashboard') return [ancestor, parent];
  if (path !== '/lines') return undefined;
  return isOrderList && hasPageLabels ? [ancestor] : [ancestor, orderListCrumb(parent)];
}

function orderListCrumb(parent: Candidate): Candidate {
  const lens = parent.target ? orderLensOf(new URLSearchParams(splitAddress(parent.target.to).search)) : 'query';
  return { ...parent, label: lens === 'delivery' ? '按店铺交付' : '订单查询' };
}

function toCrumbs({ candidates, current, address, access }: {
  readonly candidates: Candidate[]; readonly current: string; readonly address: Target; readonly access: Access;
}): readonly Crumb[] {
  const used = new Set([current]);
  const ancestors: Crumb[] = [];
  for (const { label, target } of candidates.reverse()) {
    const destination = target === undefined ? address : target;
    if (used.has(label) || (destination !== null && openPage(splitAddress(destination.to), access) === undefined)) continue;
    used.add(label);
    ancestors.push({ label, target: destination, isCurrent: false });
  }
  return [...ancestors.reverse(), { label: current, target: address, isCurrent: true }];
}

function pageLabels(page: PageManifestEntry, params: URLSearchParams): readonly string[] {
  if (page.breadcrumb === undefined) return [];
  if (typeof page.breadcrumb === 'string') return [page.breadcrumb];
  return page.breadcrumb(params);
}

function openPage(location: Pick<Location, 'pathname' | 'search'>, { roles, canSeeRisk }: Access) {
  const page = PAGE_MANIFEST.find(({ path }) => matchPath(path, location.pathname) !== null);
  if (page === undefined || page.standalone || routeAccess({ roles, gate: page.gate ?? 'always' }) !== 'open') return undefined;
  return canSeeRisk || !isScheduleRiskAddress(page.path, location.search) ? page : undefined;
}

function navigationParentTarget(context: TrailContext, fallback: string): Target | null {
  const { pathname, search, state } = context.location;
  return isScheduleRiskAddress(pathname, search) ? dashboardRiskParent(state, fallback) : parentTarget(context, fallback);
}

function parentTarget({ page, location, line }: TrailContext, fallback: string): Target | null {
  if (page.path === '/lines/:id' && fallback === '/lines') return lineParentTarget(line);
  if (page.path === '/products' && fallback === '/products') return { to: showcaseCatalogHref(location.search) };
  if ((page.path === '/products/:id' || page.path === '/products/new') && fallback === '/products') return productParentTarget(location);
  if (page.path === '/imports/:id' && fallback === '/imports') return importParentTarget(location);
  return { to: fallback };
}

function dashboardRiskParent(state: unknown, fallback: string): Target {
  const to = dashboardReturnPath(state);
  if (to === undefined) return { to: fallback };
  const returnState = detailReturnState(state, to);
  return returnState === undefined ? { to: fallback } : { to, state: returnState, restoreSourceFocus: true };
}

function dashboardReturnPath(state: unknown): string | undefined {
  if (typeof state !== 'object' || state === null || !('detailOrigin' in state)) return undefined;
  const origin = state.detailOrigin;
  if (typeof origin !== 'object' || origin === null || !('detailPath' in origin)) return undefined;
  const path = origin.detailPath;
  return typeof path === 'string' && (path === '/dashboard' || path.startsWith('/dashboard?')) ? path : undefined;
}

function lineParentTarget(line: LineNavigation): Target | null {
  if (line === null) return { to: '/lines' };
  const { back, membership } = line;
  if (back !== null) {
    const { pathname, search } = splitAddress(back.to);
    if (pathname === '/lines') {
      const params = new URLSearchParams(search);
      const hasLegacyFocus = params.get('lens') === 'delivery' && params.has('focusLine');
      return { to: back.to, state: back.state, restoreSourceFocus: back.state !== undefined || hasLegacyFocus };
    }
  }
  if (back === null && (membership.isCheckingImportMembership || membership.isCheckingImportSource)) return null;
  return { to: '/lines' };
}

function productParentTarget({ pathname, state }: Location<unknown>): Target {
  const back = productCatalogReturn({ detailPath: pathname, locationState: state });
  return { to: createPath(back.to), state: back.state, restoreSourceFocus: back.state !== undefined };
}

function importParentTarget(location: Location<unknown>): Target {
  const back = importCenterReturn(location);
  return { to: createPath(back.to), state: back.state, restoreSourceFocus: back.state !== undefined && 'detailOrigin' in back.state };
}

function detailTarget({ page, location, params }: {
  readonly page: PageManifestEntry; readonly location: Location<unknown>; readonly params: URLSearchParams;
}): Target | undefined {
  const { pathname, search, state } = location;
  if (page.path === '/products/:id' && productSection(params) !== 'archive') {
    return { to: pathname + writeUrlState(search, { card: null, [purchaseRecordParam]: null }), state };
  }
  if (page.path === '/settings' && settingsSection(params).activeKey !== 'users') return { to: '/settings' };
  return undefined;
}

function splitAddress(address: string) {
  const { pathname, search } = new URL(address, 'https://workbench.invalid');
  return { pathname, search };
}

import { useLayoutEffect, useRef, type MouseEvent } from 'react';
import { createPath, Link, matchPath, useLocation, type Location } from 'react-router';
import { isScheduleRiskAddress } from '../features/progress/index.js';
import { routeAccess, type NavRow } from '../features/shell/index.js';
import { importCenterReturn } from '../pages/imports/ImportBatchPage.js';
import { readLineDetailBack } from '../pages/lines/detail/desk-navigation.js';
import { productCatalogReturn } from '../pages/products/ProductPages.js';
import { purchaseRecordParam } from '../pages/products/product-edit-url.js';
import { productSection } from '../pages/products/product-section.js';
import { settingsSection } from '../pages/settings/settings-section.js';
import { useActorRoles, useCan } from '../shared/actor.js';
import { writeUrlState } from '../shared/hooks/url-state.js';
import { destinationHref, navigationSelection, parentDestinationHref, type NavSelection } from './navigation-destinations.js';
import { PAGE_MANIFEST, type PageManifestEntry } from './page-manifest.js';
import './workspace-breadcrumb.css';

type Target = { readonly to: string; readonly state?: unknown; readonly restoreSourceFocus?: boolean };
type Candidate = { readonly label: string; readonly target?: Target };
type Crumb = { readonly label: string; readonly target: Target; readonly isCurrent: boolean };
type Access = { readonly roles: ReturnType<typeof useActorRoles>; readonly canSeeRisk: boolean };
type TrailContext = { readonly page: PageManifestEntry; readonly location: Location<unknown>; readonly access: Access };

export function WorkspaceBreadcrumb({ rows, inline = false }: { readonly rows: readonly NavRow[]; readonly inline?: boolean }) {
  const location = useLocation();
  const roles = useActorRoles();
  const canSeeRisk = useCan('dashboard.read');
  const { current, onLinkClick } = useBreadcrumbFocus(location.key);
  const address = { to: createPath(location), state: location.state };
  const trail = breadcrumbTrail({ rows, location, address, access: { roles, canSeeRisk } });
  if (trail.length === 0) return null;

  return <nav aria-label="当前位置" className="workspace-breadcrumb" data-inline={inline}>
    <ol>{trail.map(({ label, target, isCurrent }) => {
      const isHere = target.to === address.to;
      return <li key={label}>
        <Link to={target.to} state={isHere ? address.state : target.state}
          replace={isHere} preventScrollReset={isHere} ref={isCurrent ? current : undefined}
          aria-current={isCurrent ? 'page' : undefined}
          onClick={(event) => { if (!isCurrent) onLinkClick(event, target); }}>
          {label}
        </Link>
      </li>;
    })}</ol>
  </nav>;
}

function useBreadcrumbFocus(key: string) {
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
      pending.current = { key, link: event.currentTarget, restoreSourceFocus: target.restoreSourceFocus === true };
    },
  };
}

function breadcrumbTrail({ rows, location, address, access }: {
  readonly rows: readonly NavRow[]; readonly location: Location<unknown>; readonly address: Target; readonly access: Access;
}): readonly Crumb[] {
  const page = openPage(location, access);
  if (page === undefined) return [];
  const params = new URLSearchParams(location.search);
  const labels = pageLabels(page, params);
  const context = { page, location, access };
  const candidates = navigationCrumbs({ active: navigationSelection(rows, location), hasPageLabels: labels.length > 0, context });
  const detail = detailTarget({ page, location, params });
  candidates.push(...labels.map((label, index) => index === 0 && detail !== undefined ? { label, target: detail } : { label }));
  const current = candidates.pop();
  return current === undefined ? [] : toCrumbs({ candidates, current: current.label, address, access });
}

function navigationCrumbs({ active, hasPageLabels, context }: {
  readonly active: NavSelection | undefined; readonly hasPageLabels: boolean; readonly context: TrailContext;
}): Candidate[] {
  if (active === undefined) return [];
  const { row, destination } = active;
  const { page, location } = context;
  const href = parentDestinationHref({ active, location });
  const parent = href === undefined ? { label: row.label } : { label: row.label, target: parentTarget(context, href) };
  if (destination === undefined || (hasPageLabels && (page.nav !== null || row.to === '/progress'))) return [parent];
  return [parent, { label: destination.label, target: parentTarget(context, destinationHref({ row, destination, location })) }];
}

function toCrumbs({ candidates, current, address, access }: {
  readonly candidates: Candidate[]; readonly current: string; readonly address: Target; readonly access: Access;
}): readonly Crumb[] {
  const used = new Set([current]);
  const ancestors: Crumb[] = [];
  for (const { label, target } of candidates.reverse()) {
    const destination = target ?? address;
    if (used.has(label) || openPage(splitAddress(destination.to), access) === undefined) continue;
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

function parentTarget({ page, location, access }: TrailContext, fallback: string): Target {
  if (page.path === '/lines/:id' && fallback === '/lines') return lineParentTarget(location, access.canSeeRisk) ?? { to: fallback };
  if (page.path === '/products/:id' && fallback === '/products') return productParentTarget(location);
  if (page.path === '/imports/:id' && fallback === '/imports') return importParentTarget(location);
  return { to: fallback };
}

function lineParentTarget({ pathname, search, state }: Location<unknown>, canReadDashboard: boolean): Target | undefined {
  const lineId = matchPath('/lines/:id', pathname)?.params.id ?? '';
  const back = readLineDetailBack({ lineId, params: new URLSearchParams(search), state, canReadDashboard, canReadImports: false });
  if (back === null || splitAddress(back.to).pathname !== '/lines') return undefined;
  return { to: back.to, state: back.state, restoreSourceFocus: back.state !== undefined };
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

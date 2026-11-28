import { Breadcrumb } from 'antd';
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
import { space } from '../theme/tokens.js';
import { destinationHref, navigationSelection, parentDestinationHref, type NavSelection } from './navigation-destinations.js';
import { PAGE_MANIFEST, type PageManifestEntry } from './page-manifest.js';
import './workspace-breadcrumb.css';

type Target = { readonly to: string; readonly state?: unknown; readonly restoreSourceFocus?: boolean };
type Candidate = { readonly label: string; readonly target?: Target };
type Crumb = { readonly kind: 'current' | 'label'; readonly label: string }
  | { readonly kind: 'link'; readonly label: string; readonly target: Target };
type Access = { readonly roles: ReturnType<typeof useActorRoles>; readonly canSeeRisk: boolean };
type TrailContext = { readonly page: PageManifestEntry; readonly location: Location<unknown>; readonly access: Access };

export function WorkspaceBreadcrumb({ rows, inline = false }: { readonly rows: readonly NavRow[]; readonly inline?: boolean }) {
  const location = useLocation();
  const roles = useActorRoles();
  const canSeeRisk = useCan('dashboard.read');
  const { current, onLinkClick } = useBreadcrumbFocus(location.key);
  const trail = breadcrumbTrail({ rows, location, access: { roles, canSeeRisk } });
  if (trail.length === 0) return null;

  const items = trail.map((crumb) => ({
    key: crumb.label,
    title: crumb.kind === 'current' ? <span ref={current} tabIndex={-1} aria-current="page">{crumb.label}</span>
      : crumb.kind === 'link' ? <Link to={crumb.target.to} state={crumb.target.state} onClick={(event) => onLinkClick(event, crumb.target)}>{crumb.label}</Link>
      : crumb.label,
  }));
  return <Breadcrumb aria-label="当前位置" className="workspace-breadcrumb" items={items} style={inline
    ? { minWidth: 0, lineHeight: '20px' }
    : { marginBottom: space[3] }} />;
}

function useBreadcrumbFocus(key: string) {
  const current = useRef<HTMLSpanElement>(null);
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

function breadcrumbTrail({ rows, location, access }: {
  readonly rows: readonly NavRow[]; readonly location: Location<unknown>; readonly access: Access;
}): readonly Crumb[] {
  const page = openPage(location, access);
  if (page === undefined) return [];
  const { pathname, search } = location;
  const params = new URLSearchParams(search);
  const labels = pageLabels(page, params);
  const context = { page, location, access };
  const candidates = navigationCrumbs({ active: navigationSelection(rows, location), hasPageLabels: labels.length > 0, context });
  const detail = detailTarget({ page, location, params });
  candidates.push(...labels.map((label, index) => index === 0 && detail !== undefined ? { label, target: detail } : { label }));
  const current = candidates.pop();
  return current === undefined ? [] : toCrumbs({ candidates, current: current.label, currentAddress: pathname + search, access });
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

function toCrumbs({ candidates, current, currentAddress, access }: {
  readonly candidates: Candidate[]; readonly current: string; readonly currentAddress: string; readonly access: Access;
}): readonly Crumb[] {
  const used = new Set([addressKey(currentAddress)]);
  const ancestors: Crumb[] = [];
  for (const { label, target } of candidates.reverse()) {
    if (label === current || ancestors.some((crumb) => crumb.label === label)) continue;
    if (target === undefined || used.has(addressKey(target.to)) || openPage(splitAddress(target.to), access) === undefined) {
      ancestors.push({ kind: 'label', label });
    } else {
      used.add(addressKey(target.to));
      ancestors.push({ kind: 'link', label, target });
    }
  }
  return [...ancestors.reverse(), { kind: 'current', label: current }];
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

function addressKey(address: string) {
  const { pathname, search } = splitAddress(address);
  const params = new URLSearchParams(search);
  params.sort();
  return `${pathname.toLowerCase().replace(/\/+$/, '')}?${params}`;
}

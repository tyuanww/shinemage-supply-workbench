import { matchPath } from 'react-router';
import { isScheduleRiskAddress, planningSectionForEntry, progressViewOf, type PlanningEntry } from '../features/progress/index.js';
import type { NavRow } from '../features/shell/index.js';
import { coordinationViewOf } from '../pages/dashboard/coordination-links.js';
import { catalogViewOf, catalogViews, catalogViewSearch, productCatalogReturn } from '../pages/products/product-catalog-url.js';
import { planningEntries, planningSectionPath } from '../pages/progress/planning-navigation.js';
import { todaySectionOf, todaySectionPath, todaySections } from '../pages/today/today-section-navigation.js';
import type { NavDestination, NavPath } from '../shared/page-manifest.js';

const catalogDestinations = catalogViews.map(({ key, label }) => ({ key, label, to: `/products${catalogViewSearch('', key)}` }));

export const destinations: Partial<Record<NavPath, readonly NavDestination[]>> = {
  '/today': todaySections.map(({ to, label }) => ({ to, label })),
  '/products': catalogDestinations,
  '/master': [
    { to: '/master', label: '别名审核' },
    { to: '/master?tab=multi', label: '一号多名' },
    { to: '/master?tab=owner-map', label: '负责人映射' },
    { to: '/master?tab=factory-link', label: '工厂待处理', aliases: ['/master?tab=unlinked'] },
    { to: '/master?tab=factory-link&scope=active', label: '当前关联诊断', aliases: ['/master?tab=unlinked&scope=active'] },
    { to: '/master?tab=factory-link&scope=historical', label: '历史关联诊断', aliases: ['/master?tab=unlinked&scope=historical'] },
  ],
};

export type NavLocation = { readonly pathname: string; readonly search: string; readonly state?: unknown };
export type NavSelection = { readonly row: NavRow; readonly destination?: NavDestination };

function planningEntryAt(location: NavLocation): PlanningEntry | undefined {
  const params = new URLSearchParams(location.search);
  if (matchPath(planningEntries.development, location.pathname) !== null) return planningSectionForEntry(params, 'development');
  if (matchPath(planningEntries.orders, location.pathname) !== null) return planningSectionForEntry(params, 'orders');
  if (matchPath('/progress', location.pathname) === null) return undefined;
  const view = progressViewOf(params.get('view'));
  return view === 'current' ? undefined : planningSectionForEntry(params, view === 'development' ? view : 'orders');
}

function tabDestinationHref(input: { readonly group: NavPath; readonly to: string; readonly location: NavLocation }): string | undefined {
  const { group, to, location } = input;
  const search = matchPath({ path: group, end: false }, location.pathname) === null ? '' : location.search;
  if (group === '/today') {
    const section = todaySections.find((item) => item.to === to);
    if (section !== undefined) return todaySectionPath({ to: section.key, search });
  }
  if (group === '/progress' && to === planningEntries.orders) return planningSectionPath({ to: 'orders', search });
  return undefined;
}

export function navigationSelection(rows: readonly NavRow[], location: NavLocation): NavSelection | undefined {
  if (isScheduleRiskAddress(location.pathname, location.search)) {
    const row = rows.find(({ to }) => to === '/dashboard');
    return row === undefined ? undefined : { row };
  }
  const planning = planningEntryAt(location);
  if (planning !== undefined) {
    const row = rows.find(({ to }) => to === (planning === 'development' ? planningEntries.development : '/progress'));
    if (row !== undefined) return { row };
  }
  const query = new URLSearchParams(location.search);
  const [match] = rows.flatMap((row) => (row.destinations ?? []).flatMap((destination) => [destination.to, ...(destination.aliases ?? [])]
    .map((target) => ({ row, destination, score: matchDestination({ target, pathname: location.pathname, query, end: row.to === '/products' }) }))
    .filter(({ score }) => score >= 0))).sort((left, right) => right.score - left.score);
  if (match !== undefined) return { row: match.row, destination: match.destination };
  const row = rows.flatMap((candidate) => candidate.matchPaths
    .filter((path) => matchPath({ path, end: false }, location.pathname) !== null)
    .map((path) => ({ candidate, length: path.length })))
    .sort((left, right) => right.length - left.length)[0]?.candidate;
  return row === undefined ? undefined : { row };
}

export function selectedDestination(active: NavSelection | undefined, location: NavLocation): string | undefined {
  if (active?.row.destinations === undefined) return active?.row.to;
  const { row } = active;
  if (row.to === '/products') {
    const view = catalogViewOf(catalogNavigationParams(location).get('view'));
    return catalogDestinations.find(({ key }) => key === view.key)?.to;
  }
  if (row.to === '/today') {
    const section = todaySectionOf(new URLSearchParams(location.search));
    return todaySections.find(({ key }) => key === section)?.to;
  }
  return active.destination?.to ?? row.to;
}

function matchDestination({ target, pathname, query, end }: {
  readonly target: string; readonly pathname: string; readonly query: URLSearchParams; readonly end: boolean;
}): number {
  const [path = '', search] = target.split('?');
  if (path === '' || matchPath({ path, end }, pathname) === null) return -1;
  const expected = new URLSearchParams(search);
  for (const [key, value] of expected) if (query.get(key) !== value) return -1;
  return path.length + expected.size;
}

export function destinationHref({ row, destination, location }: { readonly row: NavRow; readonly destination: NavDestination; readonly location: NavLocation }): string {
  const tabHref = tabDestinationHref({ group: row.to, to: destination.to, location });
  if (tabHref !== undefined) return tabHref;
  if (row.to === '/products') return catalogDestinationHref(destination, location);
  return destination.to;
}

function catalogNavigationParams({ pathname, search, state }: NavLocation): URLSearchParams {
  if (matchPath('/products', pathname) !== null) return new URLSearchParams(search);
  if (matchPath('/products/:id', pathname) === null) return new URLSearchParams();
  return new URLSearchParams(productCatalogReturn({ detailPath: pathname, locationState: state }).to.search);
}

function catalogDestinationHref(destination: NavDestination, location: NavLocation): string {
  const view = catalogDestinations.find(({ to }) => to === destination.to);
  if (view === undefined) return destination.to;
  const filters = new URLSearchParams([...catalogNavigationParams(location)].filter(([key]) => key === 'q' || key === 'page'));
  return `/products${catalogViewSearch(filters.toString(), view.key)}`;
}

export function parentDestinationHref({ active, location }: { readonly active: NavSelection; readonly location: NavLocation }): string | undefined {
  const { row } = active;
  if (row.to === '/dashboard') {
    const params = new URLSearchParams(location.search);
    if (matchPath('/dashboard', location.pathname) !== null && coordinationViewOf(params.get('view')) === 'stuck') return undefined;
    return dashboardOverviewHref(params);
  }
  const destination = row.destinations?.find(({ to }) => to === row.to);
  if (destination === undefined) return row.to;
  if (selectedDestination(active, location) === destination.to
    && (matchPath(row.to, location.pathname) !== null || matchPath(destination.to, location.pathname) !== null)) return undefined;
  return destinationHref({ row, destination, location });
}

function dashboardOverviewHref(previous: URLSearchParams): string {
  const next = new URLSearchParams();
  for (const key of ['preset', 'from', 'to', 'lane']) {
    const value = previous.get(key);
    if (value !== null) next.set(key, value);
  }
  return next.size === 0 ? '/dashboard' : `/dashboard?${next}`;
}

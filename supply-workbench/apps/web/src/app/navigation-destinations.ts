import { matchPath } from 'react-router';
import { currentProgressPath, isScheduleRiskAddress, progressViewOf, schedulePath, scheduleRiskLabel, type PlanningEntry } from '../features/progress/index.js';
import type { NavRow } from '../features/shell/index.js';
import { catalogViewOf, catalogViews, catalogViewSearch, productCatalogReturn } from '../pages/products/product-catalog-url.js';
import { planningScope, planningSectionOf, planningSectionPath, planningSections } from '../pages/progress/planning-navigation.js';
import { todaySectionOf, todaySectionPath, todaySections } from '../pages/today/today-section-navigation.js';
import type { NavDestination, NavPath } from '../shared/page-manifest.js';

const catalogDestinations = catalogViews.map(({ key, label }) => ({ key, label, to: `/products${catalogViewSearch('', key)}` }));

export const destinations: Partial<Record<NavPath, readonly NavDestination[]>> = {
  '/today': todaySections.map(({ to, label }) => ({ to, label })),
  '/progress': [
    ...planningSections.map(({ key, to, label }) => ({
      to, label, aliases: [key === 'development' ? '/progress?view=development' : '/progress?view=schedule'],
    })),
    { to: currentProgressPath, label: '当前进度', aliases: ['/progress?view=current'] },
  ],
  '/dashboard': [
    { to: '/dashboard', label: '卡点' },
    { to: '/dashboard?view=suppliers', label: '供应商表现' },
    { to: '/dashboard?view=buyers', label: '采购负荷' },
    { to: `${schedulePath}?lens=risk`, label: scheduleRiskLabel, aliases: ['/dashboard?view=project'] },
    { to: '/dashboard?view=meeting', label: '管理周会' },
    { to: '/reports', label: '周报（待开发）' },
  ],
  '/products': catalogDestinations,
  '/imports': [
    { to: '/imports', label: '导入中心' },
    { to: '/master', label: '别名审核', gate: 'review' },
    { to: '/master?tab=multi', label: '一号多名', gate: 'review' },
    { to: '/master?tab=owner-map', label: '负责人映射', gate: 'review' },
    { to: '/master?tab=factory-link', label: '工厂待处理', gate: 'review', aliases: ['/master?tab=unlinked'] },
    { to: '/master?tab=factory-link&scope=active', label: '当前关联诊断', gate: 'review', aliases: ['/master?tab=unlinked&scope=active'] },
    { to: '/master?tab=factory-link&scope=historical', label: '历史关联诊断', gate: 'review', aliases: ['/master?tab=unlinked&scope=historical'] },
  ],
};

type TabGroup = '/today' | '/progress';
export type NavLocation = { readonly pathname: string; readonly search: string; readonly state?: unknown };
export type NavSelection = { readonly row: NavRow; readonly destination?: NavDestination };

export function tabDestination(group: TabGroup, location: NavLocation): string | undefined {
  const params = new URLSearchParams(location.search);
  if (group === '/today') return todaySections.find(({ key }) => key === todaySectionOf(params))?.to;

  if (isScheduleRiskAddress(location.pathname, location.search)) return undefined;
  if (matchPath(currentProgressPath, location.pathname) !== null) return currentProgressPath;
  const explicit = planningSections.find(({ to }) => matchPath(to, location.pathname) !== null);
  if (explicit !== undefined) return planningDestination(params, explicit.key);
  if (matchPath('/progress', location.pathname) === null) return undefined;
  const view = progressViewOf(params.get('view'));
  return view === 'current' ? currentProgressPath : planningDestination(params, view === 'development' ? 'development' : 'orders');
}

function planningDestination(params: URLSearchParams, entry: PlanningEntry) {
  const current = planningSectionOf(planningScope(params, entry));
  return planningSections.find(({ key }) => key === current)?.to;
}

export function tabDestinationHref(input: { readonly group: NavPath; readonly to: string; readonly location: NavLocation }): string | undefined {
  const { group, to, location } = input;
  const search = matchPath({ path: group, end: false }, location.pathname) === null ? '' : location.search;
  if (group === '/today') {
    const section = todaySections.find((item) => item.to === to);
    if (section !== undefined) return todaySectionPath({ to: section.key, search });
  }
  if (group === '/progress') {
    if (to === currentProgressPath) {
      const current = new URLSearchParams([...new URLSearchParams(search)].filter(([key]) => key === 'store' || key === 'scope'));
      return current.size === 0 ? to : `${to}?${current}`;
    }
    const section = planningSections.find((item) => item.to === to);
    if (section !== undefined) return planningSectionPath({ to: section.key, search });
  }
  return undefined;
}

export function navigationSelection(rows: readonly NavRow[], location: NavLocation): NavSelection | undefined {
  if (isScheduleRiskAddress(location.pathname, location.search)) {
    const row = rows.find(({ to }) => to === '/dashboard');
    const destination = row?.destinations?.find(({ to }) => {
      const [path = '', search = ''] = to.split('?');
      return isScheduleRiskAddress(path, search);
    });
    return row === undefined || destination === undefined ? undefined : { row, destination };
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
  return row.to === '/today' || row.to === '/progress' ? tabDestination(row.to, location) : active.destination?.to ?? row.to;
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
  return row.to === '/dashboard' ? dashboardDestinationHref(destination.to, location) : destination.to;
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
  const base = row.to === '/progress' ? tabDestination('/progress', { pathname: row.to, search: '' }) : row.to;
  const destination = row.destinations?.find(({ to }) => to === base);
  if (destination === undefined) return row.to;
  if (selectedDestination(active, location) === destination.to
    && (matchPath(row.to, location.pathname) !== null || matchPath(destination.to, location.pathname) !== null)) return undefined;
  return destinationHref({ row, destination, location });
}

function dashboardDestinationHref(to: string, location: NavLocation): string {
  const [path = '', search = ''] = to.split('?');
  if (!isDashboardView({ pathname: path, search }) || !isDashboardView(location)) return to;
  const previous = new URLSearchParams(location.search);
  const next = new URLSearchParams(search);
  for (const key of ['preset', 'from', 'to', 'lane']) {
    const value = previous.get(key);
    if (value !== null) next.set(key, value);
  }
  return next.size === 0 ? to : `${path}?${next}`;
}

function isDashboardView({ pathname, search }: NavLocation): boolean {
  return matchPath('/dashboard', pathname) !== null || isScheduleRiskAddress(pathname, search);
}

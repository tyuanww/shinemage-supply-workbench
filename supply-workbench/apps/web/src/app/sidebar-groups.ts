import { matchPath } from 'react-router';
import { orderLensOf } from '../features/follow-up/index.js';
import { legacyCurrentProgressPath, planningLabels, progressViewOf } from '../features/progress/index.js';
import type { NavRow } from '../features/shell/index.js';
import { planningEntries } from '../pages/progress/planning-navigation.js';
import type { HomeShortcut, NavDestination, NavPath } from '../shared/page-manifest.js';
import { destinationHref, navigationSelection, selectedDestination, type NavLocation, type NavSelection } from './navigation-destinations.js';

type SidebarDestination = NavDestination & { readonly href: string; readonly icon: NavPath };
type SidebarLocation = NavLocation & { readonly lineBack?: string | null };
export type SidebarRow = Omit<NavRow, 'destinations'> & { readonly destinations?: readonly SidebarDestination[] };

const delivery = { to: '/lines?lens=delivery', label: '按店铺交付' } as const;
const orders = { to: '/lines', label: '订单查询' } as const;
const schedule = { to: planningEntries.orders, label: planningLabels.orders };
const development = { to: planningEntries.development, label: planningLabels.development };

export function sidebarGroups({ rows, location, active = navigationSelection(rows, location) }: {
  readonly rows: readonly NavRow[];
  readonly location: SidebarLocation;
  readonly active?: NavSelection;
}) {
  const selected = sidebarDestination(active, location);
  const projected = sidebarRows(rows, location);
  const group = projected.find((row) => row.to === selected || row.destinations?.some(({ to }) => to === selected));
  return { rows: projected, activeRow: group, selected };
}

export function homeShortcutLinks(nav: readonly NavRow[]): HomeShortcut[] {
  return sidebarRows(nav, { pathname: '/home', search: '' }).flatMap((row) => {
    if (row.to === '/home') return [];
    if (row.to === '/today') return (row.destinations ?? [])
      .filter(({ to }) => to !== delivery.to).map(({ to, label, icon }) => ({ to, label, icon }));
    return [{ to: row.destinations?.[0]?.to ?? row.to, label: row.label, icon: row.to }];
  });
}

function sidebarRows(rows: readonly NavRow[], location: NavLocation): SidebarRow[] {
  const today = rows.find(({ to }) => to === '/today');
  const products = rows.find(({ to }) => to === '/products');
  if (today === undefined || products === undefined) return rows.map((row) => sidebarRow(row, location));

  function fromPage(path: NavPath, links: readonly NavDestination[]): SidebarDestination[] {
    const page = rows.find(({ to }) => to === path);
    return page === undefined ? [] : links.map((link) => sidebarLink({ page, link, location }));
  }

  const dashboard = rows.find(({ to }) => to === '/dashboard');
  const procurement = {
    ...today, label: '采购履约',
    destinations: [
      sidebarLink({ page: today, link: { to: today.to, label: '待处理' }, location }),
      ...fromPage('/lines', [orders, delivery]),
      ...fromPage('/progress', [schedule]),
      ...(dashboard === undefined ? [] : [sidebarLink({ page: dashboard, link: { to: dashboard.to, label: dashboard.label }, location })]),
    ],
  };
  const catalog = {
    ...products,
    destinations: [...(products.destinations ?? []).map((link) => sidebarLink({ page: products, link, location })),
      ...fromPage('/progress', [development])],
  };
  return rows.flatMap((row) => {
    if (row.to === '/today') return [procurement, catalog];
    if (row.to === '/lines' || row.to === '/progress' || row.to === '/dashboard' || row.to === '/products') return [];
    return [sidebarRow(row, location)];
  });
}

function sidebarDestination(active: ReturnType<typeof navigationSelection>, location: SidebarLocation): string | undefined {
  const params = new URLSearchParams(location.search);
  if (matchPath(legacyCurrentProgressPath, location.pathname) !== null
    || (matchPath('/progress', location.pathname) !== null && progressViewOf(params.get('view')) === 'current')) return delivery.to;
  if (active?.row.to === '/today') return active.row.to;
  if (active?.row.to === '/lines') return orderLensOf(lineListParams(params, location.lineBack)) === 'delivery' ? delivery.to : orders.to;
  return selectedDestination(active, location);
}

function lineListParams(params: URLSearchParams, back: SidebarLocation['lineBack']): URLSearchParams {
  if (back === undefined || back === null) return params;
  const target = new URL(back, 'https://workbench.invalid');
  return target.pathname === '/lines' ? target.searchParams : params;
}

function sidebarRow({ destinations, ...row }: NavRow, location: NavLocation): SidebarRow {
  return destinations === undefined ? row : { ...row, destinations: destinations.map((link) => sidebarLink({ page: row, link, location })) };
}

function sidebarLink({ page, link, location }: { readonly page: NavRow; readonly link: NavDestination; readonly location: NavLocation }): SidebarDestination {
  const isRiskInbox = page.to === '/today' && new URLSearchParams(location.search).get('view') === 'risk';
  return { ...link, icon: page.to, href: isRiskInbox ? link.to : destinationHref({ row: page, destination: link, location }) };
}

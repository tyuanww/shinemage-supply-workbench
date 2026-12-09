import { OrderLineIdSchema, type ProcurementStore } from '@sw/contracts';
import { meetingStoreLabels } from '../../features/reporting/index.js';
import type { BrandScope } from './project-register.js';
import { initialFilter, SIGNALS, VIEWS, type WorkFilter } from './work-register.js';

type SortColumn = 'product' | 'owner' | 'date';
export type WorkSort = { readonly column: SortColumn; readonly order: 'ascend' | 'descend' };
type HomeWorkTarget = { readonly kind: 'risk' } | { readonly kind: 'order'; readonly lineId: string };
export type HomeWorkLocation = {
  readonly scope: BrandScope;
  readonly filter: WorkFilter;
  readonly sort: WorkSort | null;
  readonly page: number;
  readonly isSearchOpen: boolean;
  readonly drawer: HomeWorkTarget | null;
};

export const initialHomeWork: HomeWorkLocation = {
  scope: 'all', filter: initialFilter, sort: null, page: 1, isSearchOpen: false, drawer: null,
};

export function switchHomeScope(location: HomeWorkLocation, scope: BrandScope): HomeWorkLocation {
  return { ...location, scope, filter: { ...location.filter, owner: undefined }, page: 1, drawer: null };
}

const STORE_SCOPES = {
  all: 'all', unassigned: 'unassigned', dafuyan: `brand:${meetingStoreLabels.dafuyan}`, yiling: `brand:${meetingStoreLabels.yiling}`,
} as const satisfies Record<ProcurementStore, BrandScope>;

export function homeRiskStore(scope: BrandScope): ProcurementStore | null {
  if (scope === STORE_SCOPES.dafuyan) return 'dafuyan';
  if (scope === STORE_SCOPES.yiling) return 'yiling';
  return scope === 'all' ? 'all' : null;
}

export function homeRiskInboxStore(scope: BrandScope): ProcurementStore | null {
  return scope === 'unassigned' ? scope : homeRiskStore(scope);
}

export function homeScopeLabel(scope: BrandScope): string {
  if (scope === 'all') return '全部店铺';
  if (scope === 'unassigned') return meetingStoreLabels.unassigned;
  return scope.slice('brand:'.length);
}

export function homeScopeOf(value: string | null): BrandScope {
  if (value === 'dafuyan' || value === 'yiling' || value === 'unassigned') return STORE_SCOPES[value];
  return isBrandScope(value) ? value : 'all';
}

function isBrandScope(value: string | null): value is `brand:${string}` {
  return value !== null && value.startsWith('brand:') && value.length > 'brand:'.length;
}

function keyOf<T extends object>(options: T, value: string | null): (keyof T & string) | undefined {
  return Object.keys(options).find((key): key is keyof T & string => key === value);
}

export function workSortOf(column: unknown, order: unknown): WorkSort | null {
  return (column === 'product' || column === 'owner' || column === 'date') && (order === 'ascend' || order === 'descend')
    ? { column, order } : null;
}

const homeWorkStateKeys = ['store', 'owner', 'signal', 'q', 'search', 'sort', 'order', 'page', 'drawer', 'previewLine'];

function hasHomeWorkState(params: URLSearchParams): boolean {
  return homeWorkStateKeys.some((key) => params.has(key));
}

export function readHomeWork(params: URLSearchParams): HomeWorkLocation {
  const view = params.get('view');
  const defaultView = view === null && hasHomeWorkState(params) ? 'watch' : initialFilter.view;
  const search = params.get('q') ?? '';
  const page = Number(params.get('page'));
  return {
    scope: homeScopeOf(params.get('store')),
    filter: { view: keyOf(VIEWS, view) ?? defaultView, owner: params.get('owner') ?? undefined,
      signal: keyOf(SIGNALS, params.get('signal')), search },
    sort: workSortOf(params.get('sort'), params.get('order')),
    page: Number.isSafeInteger(page) && page > 0 ? page : 1,
    isSearchOpen: search !== '' || params.get('search') === 'open',
    drawer: readDrawer(params),
  };
}

function readDrawer(params: URLSearchParams): HomeWorkTarget | null {
  const drawer = params.get('drawer');
  if (drawer === 'risk') return { kind: 'risk' };
  const lineId = drawer === 'order' ? OrderLineIdSchema.safeParse(params.get('previewLine')).data : undefined;
  return lineId === undefined ? null : { kind: 'order', lineId };
}

export function homeWorkParams(location: HomeWorkLocation, previous?: URLSearchParams): URLSearchParams {
  const { scope, filter, sort, page, isSearchOpen, drawer } = location;
  const params = new URLSearchParams(previous);
  for (const key of homeWorkStateKeys) params.delete(key);
  params.delete('view');
  if (scope !== 'all') params.set('store', homeRiskStore(scope) ?? scope);
  params.set('view', filter.view);
  writeWorkFilters(params, { filter, isSearchOpen });
  if (sort !== null) {
    params.set('sort', sort.column);
    params.set('order', sort.order);
  }
  if (page !== 1) params.set('page', String(page));
  if (drawer !== null) {
    params.set('drawer', drawer.kind);
    if (drawer.kind === 'order') params.set('previewLine', drawer.lineId);
  }
  if (filter.view === initialFilter.view && !hasHomeWorkState(params)) params.delete('view');
  return params;
}

function writeWorkFilters(params: URLSearchParams, { filter, isSearchOpen }: Pick<HomeWorkLocation, 'filter' | 'isSearchOpen'>): void {
  if (filter.owner !== undefined) params.set('owner', filter.owner);
  if (filter.signal !== undefined) params.set('signal', filter.signal);
  if (filter.search !== '') params.set('q', filter.search);
  else if (isSearchOpen) params.set('search', 'open');
}

export function homeProjectsAddress(scope: BrandScope): string {
  const params = new URLSearchParams({ developmentSource: 'home' });
  const store = homeRiskStore(scope);
  if (store !== null && store !== 'all') params.set('store', store);
  else if (store === null) params.set('homeStore', scope);
  return '/progress/development?' + params;
}

export const HOME_RETURN_PARAM = 'backToHome';
export const HOME_RISK_GROUP_FOCUS = 'home-risk:group';

export function homeRiskLineFocus(lineId: string, batchId: string | null): string {
  return JSON.stringify(['home-risk', lineId, batchId]);
}

export function isHomeRiskFocus(sourceLink: string): boolean {
  return sourceLink === HOME_RISK_GROUP_FOCUS || sourceLink.startsWith('["home-risk",');
}

export function homeAddress(params: URLSearchParams): string {
  return params.size === 0 ? '/home' : `/home?${params}`;
}

function homeWorkReturn(search: string | null) {
  if (search === null) return null;
  const location = readHomeWork(new URLSearchParams(search));
  const source: HomeWorkTarget | null = location.drawer ?? (location.filter.view === 'risk' && homeRiskStore(location.scope) !== null
    ? { kind: 'risk' } : null);
  return source === null ? null : { source, address: homeAddress(homeWorkParams(location)) };
}

export function homeRiskBackAddress(search: string | null): string | null {
  const home = homeWorkReturn(search);
  return home?.source.kind === 'risk' ? home.address : null;
}

export function homeWorkBackAddress(search: string | null): string | null {
  return homeWorkReturn(search)?.address ?? null;
}

export function homePreviewFocus(lineId: string, targetId: string): string {
  return JSON.stringify(['home-preview', lineId, targetId]);
}

export function homeOrderBack({ search, targetId, batchId }: {
  readonly search: string | null; readonly targetId: string; readonly batchId: string | null;
}) {
  const home = homeWorkReturn(search);
  if (home === null) return null;
  const { source, address } = home;
  return {
    detailPath: address,
    sourceLink: source.kind === 'risk' ? homeRiskLineFocus(targetId, batchId) : homePreviewFocus(source.lineId, targetId),
  };
}

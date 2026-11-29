import { detailReturnState } from '../../shared/hooks/detail-return-focus.js';
import { writeUrlState } from '../../shared/hooks/url-state.js';

export const catalogViews = [
  { key: 'showcase', label: '橱窗' },
  { key: 'table', label: '档案列表' },
] as const;

export type CatalogView = typeof catalogViews[number]['key'];

export function catalogViewOf(value: string | null) {
  const view = value === 'card' ? 'showcase' : value;
  return catalogViews.find(({ key }) => key === view) ?? catalogViews[1];
}

export function catalogViewSearch(search: string, view: CatalogView): string {
  return writeUrlState(search, { view });
}

export function showcaseCatalogHref(search = ''): string {
  return `/products${catalogViewSearch(search, 'showcase')}`;
}

export function catalogProductPath(id: string): string {
  return `/products/${encodeURIComponent(id)}`;
}

export function productCatalogReturn({ detailPath, locationState }: { readonly detailPath: string; readonly locationState: unknown }) {
  return {
    to: { pathname: '/products', search: catalogSearchOf(locationState) },
    state: detailReturnState(locationState, catalogOriginPathOf(locationState) ?? detailPath),
  };
}

export function catalogOriginPathOf(state: unknown): string | null {
  if (state === null || typeof state !== 'object' || !('catalogOriginPath' in state)) return null;
  return typeof state.catalogOriginPath === 'string' ? state.catalogOriginPath : null;
}

function catalogSearchOf(state: unknown): string {
  if (state === null || typeof state !== 'object' || !('catalogSearch' in state)) return '';
  return typeof state.catalogSearch === 'string' ? state.catalogSearch : '';
}

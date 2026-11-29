import type { Product, ProductImage } from '../entities/records.js';

export const PRODUCT_VERSION_SOURCES = ['baseline', 'manual', 'excel', 'restore', 'import'] as const;
export type ProductVersionSource = (typeof PRODUCT_VERSION_SOURCES)[number];

export type ProductVersionImage = Pick<ProductImage, 'slot' | 'order'> & { readonly id: string };

type ProductVersionFields = Pick<Product,
  'skuName' | 'barcodeRaw' | 'filingName' | 'filingNo' | 'productLine' | 'netContent' | 'casePack' | 'outerSize'
>;

export type ProductVersionSnapshot = ProductVersionFields & { readonly images: readonly ProductVersionImage[] };
export type StoredProductVersionSnapshot = ProductVersionFields & {
  readonly images: readonly (ProductVersionImage & { readonly fileId: string })[];
};

export type ProductVersionSummary = {
  readonly version: number;
  readonly createdAt: string;
  readonly actorName: string | null;
  readonly source: ProductVersionSource;
  readonly restoredFrom: number | null;
};

export type ProductVersionDetail = ProductVersionSummary & {
  readonly snapshot: ProductVersionSnapshot;
  readonly workbookReceipt?: { readonly id: string; readonly anchorProductId: string | null };
};
export type ProductVersionList = { readonly items: readonly ProductVersionSummary[]; readonly nextBefore: number | null };

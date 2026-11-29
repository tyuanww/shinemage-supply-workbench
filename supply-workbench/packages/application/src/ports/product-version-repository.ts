import type { ProductId, ProductVersionList, ProductVersionSummary, StoredProductVersionSnapshot } from '@sw/domain';
import type { ProductVersionChange } from './product-repository.js';

export type StoredProductVersion = ProductVersionSummary & { readonly snapshot: StoredProductVersionSnapshot };
export type ProductVersionKey = { readonly productId: ProductId; readonly version: number };

export interface ProductVersionRepository {
  list(input: { readonly productId: ProductId; readonly before: number | undefined }): Promise<ProductVersionList>;
  find(key: ProductVersionKey): Promise<StoredProductVersion | undefined>;
  latestVersion(productId: ProductId): Promise<number | undefined>;
  stampChange(change: ProductVersionChange): Promise<void>;
}

import type { ProductImage } from '@sw/domain';

export interface ProductImageRepository {
  /** 找不到就抛 NotFoundError。 */
  get(id: string): Promise<ProductImage>;
  isVisible(input: { readonly productId: ProductImage['productId']; readonly imageId: string; readonly fileId: string }): Promise<boolean>;
  listByProduct(productId: string): Promise<readonly ProductImage[]>;
  listByProducts?(productIds: readonly string[]): Promise<readonly ProductImage[]>;
  save(image: ProductImage): Promise<void>;
  saveMany?(images: readonly ProductImage[]): Promise<void>;
}

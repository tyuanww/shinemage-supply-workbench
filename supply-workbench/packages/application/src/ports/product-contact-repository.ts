import type { ProductContact, ProductContactRole } from '@sw/domain';

export type ProductInfoContact = ProductContact & { readonly role: 'product_info' };

export interface ProductContactRepository {
  listByProduct(productId: string): Promise<readonly ProductContact[]>;
  listByProducts?(productIds: readonly string[]): Promise<readonly ProductContact[]>;
  /** 替换名单涉及的产品资料联系人。 */
  replaceProductInfo?(people: readonly ProductInfoContact[]): Promise<void>;
  /** 替换这一职责下的全部联系人。其他人不动。 */
  replaceRole(input: { readonly productId: string; readonly role: ProductContactRole; readonly people: readonly ProductContact[] }): Promise<void>;
}

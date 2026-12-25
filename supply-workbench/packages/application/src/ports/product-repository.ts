import type { EntityId, Product } from '@sw/domain';
import type { Actor } from '../shared/actor.js';

export type ProductVersionChange = { readonly actor: Actor; readonly at: string } & (
  | { readonly source: 'manual' | 'import' }
  | { readonly source: 'excel'; readonly workbookReceiptId: EntityId }
  | { readonly source: 'restore'; readonly restoredFrom: number }
);

export interface ProductRepository {
  /** 找不到就抛 NotFoundError。 */
  get(id: string): Promise<Product>;
  /** 找不到返回 undefined。 */
  find(id: string): Promise<Product | undefined>;
  findByBarcode?(barcode: string): Promise<Product | undefined>;
  findByBarcodes?(barcodes: readonly string[]): Promise<readonly Product[]>;
  lockBarcodes?(barcodes: readonly string[]): Promise<void>;
  stampVersionChange?(change: ProductVersionChange): Promise<void>;
  /** 插入或按 id 覆盖。事务由 UnitOfWork.run 负责。 */
  save(entity: Product): Promise<void>;
  saveMany?(products: readonly Product[]): Promise<void>;
}

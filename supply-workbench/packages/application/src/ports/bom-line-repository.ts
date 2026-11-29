import type { BomLine } from '@sw/domain';

export interface BomLineRepository {
  listCurrentParts(productBarcodes: readonly string[], options?: { readonly lock: true }): Promise<readonly BomLine[]>;
  /** 按产品条码替换这一批 BOM 行。空数组表示删掉这个条码下的行。 */
  replace(productBarcodeRaw: string, lines: readonly BomLine[]): Promise<void>;
}

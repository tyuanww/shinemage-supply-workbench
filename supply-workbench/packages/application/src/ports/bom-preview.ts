import type { BomLine } from '@sw/domain';

export type BomPreviewValues = Omit<BomLine, 'productBarcodeRaw' | 'partCodeRaw' | 'importBatchId' | 'rowNo'>;
export type BomPreviewQuantities = Pick<BomPreviewValues, 'reorderCount' | 'cumulativeQty'>;

export type BomPreviewPart = { readonly partCode: string } & (
  | { readonly kind: 'added'; readonly rowNo: number; readonly before: null; readonly after: BomPreviewValues }
  | { readonly kind: 'retained' | 'changed'; readonly rowNo: number; readonly before: BomPreviewValues; readonly after: BomPreviewValues }
  | { readonly kind: 'removed'; readonly rowNo: null; readonly before: BomPreviewValues; readonly after: null }
);

export type BomPreviewGroup = {
  readonly barcode: string;
  readonly productName: string;
  readonly sheetName: string;
  readonly quantities: { readonly before: BomPreviewQuantities; readonly after: BomPreviewQuantities } | null;
  readonly parts: readonly BomPreviewPart[];
};

export type BomImportPreview = {
  readonly stale: boolean;
  readonly groups: readonly BomPreviewGroup[];
};

import { z } from 'zod';

const nonEmpty = z.string().min(1);
const evidenceRef = z.string().trim().min(1);
const sha256 = z.string().regex(/^[a-f0-9]{64}$/u);
const businessFields = z.strictObject({
  po: nonEmpty, barcode: nonEmpty, name: nonEmpty,
  quantity: z.number().nonnegative(), unit: nonEmpty.nullable(), status: nonEmpty,
});
const sourceRow = businessFields.extend({ externalId: nonEmpty, version: nonEmpty });
export const ProcurementPeriodSchema = z.strictObject({ scope: nonEmpty, from: z.iso.date(), through: z.iso.date() });
export const ProcurementSourcePageSchema = ProcurementPeriodSchema.extend({
  snapshot: nonEmpty, nextCursor: nonEmpty.nullable(), rows: z.array(sourceRow),
});
const stagedPage = z.strictObject({ cursor: nonEmpty.nullable(), raw: z.string(), sha256 });
export const ProcurementCaptureSchema = z.strictObject({ source: nonEmpty, records: z.array(stagedPage) });
export const ProcurementComparisonManifestSchema = z.strictObject({
  period: ProcurementPeriodSchema,
  periodField: z.literal('oaSubmittedOn'),
  keyFields: z.tuple([z.literal('po'), z.literal('barcode'), z.literal('name')]),
  scopeEvidence: evidenceRef,
  excelUnit: z.strictObject({ value: evidenceRef, evidence: evidenceRef }).optional(),
  batchId: nonEmpty,
  apiSource: nonEmpty,
  workbookSha256: sha256,
  receiptSha256: sha256,
  rowsSha256: sha256,
  captureSha256: sha256,
});
export const ProcurementReceiptFieldsSchema = z.object({
  po: z.object({ value: z.object({ poNorm: nonEmpty }) }),
  barcodeRaw: z.object({ value: nonEmpty }),
  nameRaw: z.object({ value: nonEmpty }),
  qtyOrdered: z.object({ value: z.number().nonnegative() }),
  statusReported: z.object({ value: nonEmpty }),
  oaSubmittedOn: z.object({ value: z.iso.date() }),
});

export type ProcurementPeriod = z.infer<typeof ProcurementPeriodSchema>;
export type ProcurementComparisonRow = z.infer<typeof businessFields>;
export type ProcurementSourceRow = z.infer<typeof sourceRow>;
export type ProcurementSourcePage = z.infer<typeof ProcurementSourcePageSchema>;
export type ProcurementCapture = z.infer<typeof ProcurementCaptureSchema>;
export type ProcurementStagedPage = z.infer<typeof stagedPage>;
export type ProcurementComparisonManifest = z.infer<typeof ProcurementComparisonManifestSchema>;

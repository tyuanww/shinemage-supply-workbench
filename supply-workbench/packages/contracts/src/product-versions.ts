import { PRODUCT_VERSION_SOURCES, type ProductVersionDetail, type ProductVersionList, type ProductVersionSnapshot, type ProductVersionSummary } from '@sw/domain';
import { z } from 'zod';
import { ImageSlotSchema } from './enums.js';
import { optional, strictObject } from './shape.js';

export const ProductVersionNumberSchema = z.int().min(1).max(2_147_483_647);
export const ProductVersionSourceSchema = z.enum(PRODUCT_VERSION_SOURCES);

export const ProductVersionSnapshotSchema = strictObject({
  skuName: z.string(),
  barcodeRaw: z.string(),
  filingName: z.string().nullable(),
  filingNo: z.string().nullable(),
  productLine: z.string().nullable(),
  netContent: z.string().nullable(),
  casePack: z.string().nullable(),
  outerSize: z.string().nullable(),
  images: z.array(strictObject({ id: z.string().min(1), slot: ImageSlotSchema, order: z.int() })),
}) satisfies z.ZodType<ProductVersionSnapshot>;

export const ProductVersionSummarySchema = strictObject({
  version: ProductVersionNumberSchema,
  createdAt: z.iso.datetime(),
  actorName: z.string().nullable(),
  source: ProductVersionSourceSchema,
  restoredFrom: ProductVersionNumberSchema.nullable(),
}) satisfies z.ZodType<ProductVersionSummary>;

export const ProductVersionListSchema = strictObject({
  items: z.array(ProductVersionSummarySchema),
  nextBefore: ProductVersionNumberSchema.nullable(),
}) satisfies z.ZodType<ProductVersionList>;

export const ProductVersionDetailSchema = ProductVersionSummarySchema.extend({
  snapshot: ProductVersionSnapshotSchema,
  workbookReceipt: optional(strictObject({ id: z.string().min(1), anchorProductId: z.string().min(1).nullable() })),
}) satisfies z.ZodType<ProductVersionDetail>;

export const RestoreProductVersionRequestSchema = strictObject({ expectedVersion: ProductVersionNumberSchema });
export const RestoreProductVersionResponseSchema = strictObject({ version: ProductVersionNumberSchema });
export type RestoreProductVersionRequest = z.output<typeof RestoreProductVersionRequestSchema>;
export type RestoreProductVersionResponse = z.output<typeof RestoreProductVersionResponseSchema>;

export type { ProductVersionDetail, ProductVersionImage, ProductVersionList, ProductVersionSnapshot, ProductVersionSource, ProductVersionSummary } from '@sw/domain';

import type { DeliveryRiskBatch, DeliveryRiskPage, DeliveryRiskQuery } from '@sw/application';
import { z } from 'zod';
import { LocalDateSchema } from './values.js';
import { ProcurementStoreSchema } from './procurement-store.js';
import { nullable, strictObject } from './shape.js';

export type { DeliveryRiskBatch, DeliveryRiskPage, DeliveryRiskReason } from '@sw/application';

export const DeliveryRiskReasonSchema = z.enum(['overdue', 'late']);
export const DeliveryRiskQuerySchema = strictObject({
  store: ProcurementStoreSchema.default('all'),
  page: z.coerce.number().int().min(1).max(1000000).default(1),
  reason: DeliveryRiskReasonSchema.optional(),
}) satisfies z.ZodType<DeliveryRiskQuery>;

const optionalText = nullable(z.string());
const batchSchema = strictObject({
  lineId: z.string(),
  batchId: z.string(),
  sequence: z.number().int().positive(),
  po: optionalText,
  name: optionalText,
  buyer: optionalText,
  confirmed: LocalDateSchema,
  required: nullable(LocalDateSchema),
  reasons: z.array(DeliveryRiskReasonSchema).min(1),
  unshipped: nullable(z.number()),
  inTransit: nullable(z.number()),
  received: nullable(z.number()),
  unit: optionalText,
}) satisfies z.ZodType<DeliveryRiskBatch>;

export const DeliveryRiskPageSchema = strictObject({
  asOf: LocalDateSchema,
  items: z.array(batchSchema),
  page: strictObject({
    page: z.number().int().positive(),
    pageSize: z.number().int().positive(),
    total: z.number().int().nonnegative(),
  }),
}) satisfies z.ZodType<DeliveryRiskPage>;

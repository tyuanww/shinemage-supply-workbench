import type { OrderLineDetail } from '@sw/application';
import { z } from 'zod';
import {
  BatchViewSchema,
  ExceptionViewSchema,
  FollowUpViewSchema,
  OrderLineRowSchema,
} from './follow-up-views.js';
import { comboPayload, demandPayload, demandSlot, inTransitPayload, schedulePayload, shipmentPayload, stockPayload } from './factory-payloads.js';
import { LinkStatusSchema, PoFormatSchema } from './enums.js';
import { ItemCodeViewSchema } from './master-views.js';
import { ProcurementScheduleViewSchema } from './procurement-schedule.js';
import { procurementFact } from './procurement-preview.js';
import { EntityIdSchema } from './values.js';
import { UserRef } from './refs.js';
import { nullable, optional, strictObject } from './shape.js';
import { provenancedSchema } from './values.js';

const report = <K extends string, P>(kind: K, payload: z.ZodType<P>) => strictObject({
  id: z.string(),
  importBatchId: z.string(),
  factoryPartyId: z.string(),
  sheetName: z.string(),
  rowNo: z.number(),
  fingerprint: z.string(),
  linkedOrderLineId: nullable(z.string()),
  linkStatus: LinkStatusSchema,
  linkReason: nullable(z.string()),
  kind: z.literal(kind),
  payload,
});

const originalCells = optional(z.record(z.string(), nullable(z.string())));
const shipmentSourceReport = report('shipment', shipmentPayload).extend({ originalCells });
const demandSourceSlot = demandSlot.extend({ originalCells });
const demandSourceReport = report('demand', demandPayload.extend({ slots: z.array(demandSourceSlot) })).extend({ originalCells });

export const OrderLineDetailSchema: z.ZodType<OrderLineDetail> = strictObject({
  pendingBuyerName: optional(z.string()),
  ownerUndo: optional(strictObject({ expectedAssignmentId: EntityIdSchema, previousBuyer: nullable(UserRef) })),
  line: z.intersection(OrderLineRowSchema, strictObject({
    unit: nullable(z.string()),
    purchaseOrderId: z.string(),
    itemId: nullable(z.string()),
    cancelledAt: nullable(z.string()),
    cancelReason: nullable(z.string()),
  })),
  po: strictObject({
    id: z.string(),
    poRaw: nullable(z.string()),
    poFormat: PoFormatSchema,
    relatedPoRaws: z.array(z.string()),
  }),
  codes: z.array(ItemCodeViewSchema),
  snapshot: nullable(strictObject({
    importBatchId: z.string(),
    at: z.string(),
    fields: z.record(z.string(), provenancedSchema(z.unknown())),
  })),
  batches: z.array(BatchViewSchema),
  sourceFiles: optional(z.record(z.string(), z.string())),
  archivedShipmentSources: optional(z.array(shipmentSourceReport)),
  batchDemandSources: optional(z.record(z.string(), strictObject({
    importBatchId: z.string(),
    sheetName: z.string(),
    rowNo: z.number(),
    slot: demandSourceSlot.pick({ index: true, dateRaw: true, qtyRaw: true, sourceColumns: true, originalCells: true }),
  }))),
  factoryReports: strictObject({
    inTransit: z.array(report('in_transit', inTransitPayload).extend({ originalCells })),
    shipments: z.array(shipmentSourceReport),
    stock: z.array(report('stock', stockPayload)),
    schedule: z.array(report('schedule', schedulePayload)),
    demand: z.array(demandSourceReport),
    packagingCombo: z.array(report('packaging_combo', comboPayload)),
  }),
  exceptions: z.array(ExceptionViewSchema),
  followUps: z.array(FollowUpViewSchema),
  latestBatchPromises: z.record(z.string(), z.string()),
  procurementSchedule: optional(ProcurementScheduleViewSchema),
  procurement: optional(strictObject({
    relatedLines: z.array(strictObject({ id: z.string(), nameRaw: nullable(z.string()), codeRaw: nullable(z.string()), poRaw: nullable(z.string()) })),
    sources: z.array(strictObject({ importBatchId: z.string(), fileName: nullable(z.string()), committedAt: nullable(z.string()), finishedLineIds: z.array(z.string()), fact: procurementFact })),
  })),
});

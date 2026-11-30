import { factoryRevisionOf } from '@sw/domain';
import { z } from 'zod';
import { strictObject } from './shape.js';
import { EntityIdSchema, LocalDateSchema } from './values.js';

const revisionSchema = strictObject({
  replacesBatchId: EntityIdSchema,
  approvedBy: z.string().trim(),
  reason: z.string().trim(),
  evidenceRef: z.string().trim(),
}).refine(factoryRevision => factoryRevisionOf({ factoryRevision }) !== null, '修订批准信息缺失或过长');

export const FactoryAttestationApprovalSchema = strictObject({
  attestationId: z.string().trim().min(1).max(128),
  issuer: z.string().trim().min(1).max(128),
  factoryPartyId: EntityIdSchema,
  factoryReportDay: LocalDateSchema,
  payloadSha256: z.string().regex(/^[a-f0-9]{64}$/u),
  factoryRevision: revisionSchema.optional(),
});

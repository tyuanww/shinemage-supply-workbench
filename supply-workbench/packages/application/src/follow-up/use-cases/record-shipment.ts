import { addShipment, normalizeUnit, roundQuantity, type Shipment } from '@sw/domain';
import type { RecordShipment, RecordShipmentDeps } from '../boundary.js';
import type { RecordShipmentInput } from '../views.js';
import { auditOf } from '../../shared/audit.js';
import { authorize } from '../../shared/authorize.js';
import { StateConflictError, ValidationFailedError } from '../../shared/errors.js';
import { commandContext, persistBatch } from './persist-batch.js';

export const makeRecordShipment =
  (deps: RecordShipmentDeps): RecordShipment =>
  async (input, actor) => {
    authorize(actor, 'records.write');
    if (input.fulfillment?.kind === 'verified' && input.shippedOn > deps.clock.today()) {
      throw new ValidationFailedError('实发日期不能晚于业务日期');
    }
    const at = deps.clock.now();
    const shipmentId = input.attemptShipmentId ?? deps.ids.next();
    await deps.uow.run(async (tx) => {
      const loaded = await tx.batches.lockWithRecords(input.batchId);
      if (input.attemptShipmentId !== undefined) {
        const previous = loaded.shipments.find((row) => row.id === shipmentId);
        if (previous !== undefined) {
          if (previous.createdBy !== actor.id || !matchesShipment(previous, input)) throw new StateConflictError('shipment.attempt');
          return;
        }
        if (await tx.audit.hasEntry({ action: 'record.undo', entity: 'shipment', actorUserId: actor.id, entityId: shipmentId })) {
          throw new StateConflictError('shipment.attempt_undone');
        }
      }
      const next = addShipment({ records: loaded, input: { qty: input.qty, shippedOn: input.shippedOn, note: input.note ?? null, ...(input.fulfillment === undefined ? {} : { fulfillment: input.fulfillment }) }, ctx: commandContext({ actor, at, nextId: shipmentId }) });
      await persistBatch({ tx, records: next, dateChanges: loaded.dateChanges });
      const action = input.fulfillment?.kind === 'reported' ? 'shipment.report' : 'shipment.create';
      await tx.audit.record(auditOf({ action, subject: { id: shipmentId }, ctx: { actor, at, entity: '发货记录' } }));
    });
    return { shipmentId };
  };

function matchesShipment(previous: Shipment, input: RecordShipmentInput): boolean {
  return previous.voidedAt === null && previous.source === 'manual' && roundQuantity(previous.qty) === roundQuantity(input.qty)
    && previous.shippedOn === input.shippedOn && previous.note === (input.note ?? null)
    && matchesEvidence(previous.fulfillment, input.fulfillment);
}

function matchesEvidence(previous: Shipment['fulfillment'], input: RecordShipmentInput['fulfillment']): boolean {
  if (previous == null || input === undefined) return previous == null && input === undefined;
  if (previous.kind !== input.kind || previous.unit !== normalizeUnit(input.unit) || previous.evidence !== input.evidence.trim()) return false;
  return previous.kind === 'reported' || (input.kind === 'verified' && previous.reportId === input.reportId);
}

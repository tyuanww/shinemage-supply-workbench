import type { AddFollowUp, AddFollowUpDeps } from '../boundary.js';
import { authorize } from '../../shared/authorize.js';
import { appendFollowUp } from './append-follow-up.js';

export const makeAddFollowUp =
  (deps: AddFollowUpDeps): AddFollowUp =>
  async (input, actor) => {
    authorize(actor, 'records.write');
    const at = deps.clock.now();
    const followUpId = deps.ids.next();
    const row = await deps.uow.run((tx) => appendFollowUp(tx, { input, actor, at, id: followUpId }));
    const { id, orderLineId, batchId, kind, text, partyId, createdBy, nextFollowUpAt } = row;
    return { followUpId, followUp: { id, orderLineId, batchId, kind, text, partyId, createdBy,
      ...(nextFollowUpAt === undefined ? {} : { nextFollowUpAt }) } };
  };

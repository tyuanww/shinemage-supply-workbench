import { confirmNameMerge, type EntityId } from '@sw/domain';
import type { ApproveAlias, ApproveAliasDeps } from '../boundary.js';
import type { ApproveAliasInput } from '../views.js';
import type { IdGenerator } from '../../ports/id-generator.js';
import type { UnitOfWorkStores } from '../../ports/unit-of-work.js';
import { auditOf } from '../../shared/audit.js';
import { authorize } from '../../shared/authorize.js';
import { ValidationFailedError } from '../../shared/errors.js';
import { lockOrderLines } from '../../shared/locked-order-lines.js';
import { refreshLockedLineProjections } from '../../shared/line-projection.js';
import { backfillSupplier } from './backfill.js';
import { partyDraft } from './drafts.js';
import { reviewed } from './reviewed.js';

export const makeApproveAlias =
  (deps: ApproveAliasDeps): ApproveAlias =>
  async (input, actor) => {
    authorize(actor, 'master.review');
    const at = deps.clock.now();
    await deps.uow.run(async (tx) => {
      await tx.procurement.lockReview();
      const alias = await tx.aliases.lock(input.aliasId);
      const partyId = await partyFor(tx, { ids: deps.ids, input, at });
      const party = await tx.parties.get(partyId);
      confirmNameMerge({ left: alias.rawName, right: party.displayName, confirmed: input.confirmForbiddenPair === true });
      await tx.aliases.save({ ...reviewed(alias, { actorId: actor.id, at, status: 'approved' }), partyId });
      const lineIds = await backfillSupplier(tx, { normName: alias.normName, partyId, at });
      const lines = await lockOrderLines(tx.orderLines, lineIds);
      await refreshLockedLineProjections(tx, [...lines.values()]);
      await tx.audit.record(auditOf({ action: 'alias.approve', subject: alias, ctx: { actor, at, before: alias, entity: '别名' } }));
    });
    return { aliasId: input.aliasId };
  };

async function partyFor({ parties }: Pick<UnitOfWorkStores, 'parties'>, { ids, input, at }: { readonly ids: IdGenerator; readonly input: ApproveAliasInput; readonly at: string }): Promise<EntityId> {
  const { createParty, partyId } = input;
  if (createParty === undefined) {
    if (partyId === undefined) throw new ValidationFailedError('要指定主体或新建主体');
    return partyId;
  }
  const id = ids.next();
  await parties.save(partyDraft({ id, at, input: createParty }));
  return id;
}

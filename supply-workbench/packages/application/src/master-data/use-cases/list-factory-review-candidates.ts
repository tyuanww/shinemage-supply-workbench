import { factoryMatchCandidates } from '../../factory-links/index.js';
import type { MasterDataQueries } from '../../ports/master-data-queries.js';
import { authorize } from '../../shared/authorize.js';
import { NotFoundError } from '../../shared/errors.js';
import type { ListFactoryReviewCandidates } from '../boundary.js';
import type { FactoryReviewCandidate } from '../views.js';

const PAGE_SIZE = 20;

export const makeListFactoryReviewCandidates =
  ({ master }: { readonly master: Pick<MasterDataQueries, 'readFactoryReviewMatch'> }): ListFactoryReviewCandidates =>
  async (input, actor) => {
    authorize(actor, 'master.review');
    authorize(actor, 'imports.read');
    const context = await master.readFactoryReviewMatch(input);
    if (context === undefined) throw new NotFoundError('待审上报行', input.rowId);
    const match = factoryMatchCandidates(context.source, context.lines);
    const lines = match?.lines ?? [];
    const page = Math.min(input.page, Math.max(1, Math.ceil(lines.length / PAGE_SIZE)));
    const start = (page - 1) * PAGE_SIZE;
    return {
      basis: match?.basis ?? null,
      items: lines.slice(start, start + PAGE_SIZE).map(candidateOf),
      page: { page, pageSize: PAGE_SIZE, total: lines.length },
    };
  };

function candidateOf({ orderLineId, poRaw, nameRaw, itemCodeRaw, barcodeRaw }: FactoryReviewCandidate): FactoryReviewCandidate {
  return { orderLineId, poRaw, nameRaw, itemCodeRaw, barcodeRaw };
}

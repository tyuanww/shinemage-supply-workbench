import { expect, it } from 'vitest';
import { batchFulfillment, localDate } from '../../packages/domain/src/index.js';
import { makeGetStuckBatches } from '../../packages/application/src/performance/index.js';
import type { StuckCandidate, StuckDetail, StuckReadModel } from '../../packages/application/src/ports/stuck-read-model.js';
import { aUser } from '../../packages/testkit/src/index.js';

const today = localDate('2026-10-12');
const period = { from: today, to: today };
const manager = aUser({ roles: ['manager'] });
const detail: StuckDetail = {
  seq: 1, orderLineId: 'line', poRaw: 'PO1', nameRaw: '成品', buyerName: null,
  supplierPartyId: 'supplier', supplierName: '供应商', receiverPartyId: 'warehouse', receiverName: '仓库',
  isLineCancelled: false, noteStatus: 'returned',
  fulfillment: batchFulfillment({
    batch: { plannedQty: 1, plannedUnit: '件' },
    shipments: [{ id: 'sent', qty: 1, fulfillment: { kind: 'verified', unit: '件', evidence: '出库', reviewReason: null } }],
    receipts: [],
  }),
};

function fixture() {
  const pages: (readonly string[])[] = [];
  const batches = Array.from({ length: 125 }, (_, i): StuckCandidate => ({
    batchId: String(i).padStart(3, '0'), status: 'shipped', daysInStage: 16,
    dateBuyerConfirmed: localDate('2026-10-11'), buyerUserId: null, inTransit: i < 63,
    exceptionOpen: i < 53, factoryLinked: false, factoryUnlinked: false, supplierAliasPending: false, bomMissing: false,
  })).reverse();
  const performance: StuckReadModel = {
    withStuckSnapshot: (_, read) => read({
      today, batches,
      details: async (ids) => {
        pages.push(ids);
        return new Map([...ids].reverse().map((id) => [id, detail]));
      },
    }),
  };
  return { getStuck: makeGetStuckBatches({ performance }), pages };
}

it('先算卡片和原因，再按停留日、批次 ID 分页，只取当前页明细', async () => {
  const { getStuck, pages } = fixture();
  const query = { ...period, card: 'in_transit', cause: 'exception_open' } as const;
  const last = await getStuck({ ...query, page: 999 }, manager);
  expect(last).toMatchObject({
    total: 53, page: 2, pageSize: 50, kpis: { openBatches: 125, overdue: 125, shippedNotReceived: 63 },
    causeCounts: { missing_owner: 63, exception_open: 53 }, distribution: [{ stage: 'shipped', buckets: { '15+': 125 } }],
  });
  expect(last.items.map((item) => item.batchId)).toEqual(['050', '051', '052']);
  expect(pages).toEqual([['050', '051', '052']]);
  const first = await getStuck(query, manager);
  expect(first.items.map((item) => item.batchId)).toEqual(Array.from({ length: 50 }, (_, i) => String(i).padStart(3, '0')));
  expect(pages[1]).toHaveLength(50);
});

it('空结果保留其他原因计数并且不读取明细', async () => {
  const { getStuck, pages } = fixture();
  const page = await getStuck({ ...period, page: 500, cause: 'bom_missing' }, manager);
  expect(page).toMatchObject({ page: 1, total: 0, items: [], causeCounts: { missing_owner: 125, exception_open: 53 } });
  expect(pages).toEqual([]);
});

// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';
import { localDate } from '../../packages/domain/src/index.js';
import { progressRows } from '../../apps/web/src/features/progress/model/rows.js';
import { deliveryOrders, deliveryPeriod } from '../../apps/web/src/pages/progress/delivery-workspace-model.js';
import { DeliveryResults } from '../../apps/web/src/pages/progress/delivery-workspace-results.js';
import { act, element, memoryRouter, mount, resetDom } from './party-preview-dom.js';
import { sampleRow } from './party-preview-fixture.js';

it('所选周有未确认的另一批时，同一订单行同时出现在应到和需求待确认', () => {
  const today = localDate('2026-11-24');
  const period = deliveryPeriod(null, today);
  const confirmed = localDate('2026-11-25');
  const line = {
    ...sampleRow({}),
    nextDue: { batchId: 'confirmed-first', dateBuyerConfirmed: confirmed, overdueDays: null, dateFactoryRequired: null },
    deliveryRequirements: [
      { batchId: 'pending-second', seq: 2, dateFactoryRequired: localDate('2026-11-27') },
      { batchId: 'pending-third', seq: 3, dateFactoryRequired: localDate('2026-11-29') },
      { batchId: 'pending-later', seq: 4, dateFactoryRequired: localDate('2026-12-03') },
    ],
  };
  const rows = progressRows({ lines: [{ id: line.id, nameRaw: line.nameRaw, poRaw: line.po.poRaw, stage: line.stage,
    daysInStage: line.daysInStage, materialRisks: [], supplier: line.supplier, nextDue: line.nextDue }], nudges: [] });
  const data = { lines: new Map([[line.id, line]]), batchFacts: new Map(), rows, arrivalMemos: [], actionNotice: '' };
  const orders = deliveryOrders({ data, rows, period });
  const [order] = orders;
  expect(order?.views).toContain('expected');
  expect(order?.views).toContain('required');
  expect(order).toMatchObject({ requiredBatches: line.deliveryRequirements.slice(0, 2) });
  const search = 'lens=delivery&deliveryView=required&deliveryWeek=2026-11-23';
  const results = element(DeliveryResults, { data, orders, search, isLoaded: true, error: '', retry: vi.fn(), notes: {},
    page: 1, pageSize: 20, setPage: vi.fn(), setPageSize: vi.fn(), expanded: [], setExpanded: vi.fn(),
    hasFilters: true, showRequiredBatches: true });
  const mounted = mount(memoryRouter(results, `/lines?${search}`));
  try {
    expect(document.querySelectorAll('.delivery-order-row')).toHaveLength(1);
    const pending = document.querySelector<HTMLAnchorElement>('a[aria-label="核对第 2 批，采购确认到货日待填"]');
    if (pending === null) throw new Error('没有第 2 批的核对入口');
    const target = new URL(pending.href);
    expect(target.searchParams.get('focusBatch')).toBe('pending-second');
    expect(target.searchParams.get('backToDelivery')).toBe(search + '&pageSize=20');
    expect(pending.parentElement?.textContent).toContain('2026-11-27');
    expect(document.body.textContent).toContain('2026-11-29');
    expect(document.body.textContent).not.toContain('2026-12-03');
  } finally {
    act(() => mounted.unmount());
    resetDom();
  }
});

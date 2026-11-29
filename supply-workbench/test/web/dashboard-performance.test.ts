import { describe, expect, it, vi } from 'vitest';
import { localDate } from '../../packages/domain/src/index.js';
import {
  buyerSelectionParams,
  dashboardQuery,
  loadDashboard,
  readBuyerSelection,
  readSupplierSelection,
  supplierSelectionParams,
} from '../../apps/web/src/features/performance/index.js';
import { read } from '../../apps/web/src/shared/api/reads.js';

const now = new Date('2026-10-12T16:30:00.000Z');

describe('表现看板的查询与明细', () => {
  const from = localDate('2026-10-01');
  const to = localDate('2026-10-31');

  it('看板只请求当前模块聚合，保留线别并延后读取明细', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => Response.json(
      String(input).includes('/suppliers?') ? { rows: [], unassigned: { dateChanges: 2, openExceptions: 1 } }
        : { rows: [], unassignedExceptions: null },
    ));
    try {
      await expect(loadDashboard({ view: 'suppliers', from, to, lane: 'finished' })).resolves.toEqual({
        view: 'suppliers', suppliers: [], supplierUnassigned: { dateChanges: 2, openExceptions: 1 },
      });
      expect(fetch.mock.calls.map(([path]) => path)).toEqual(['/api/v1/dashboard/suppliers?from=2026-10-01&to=2026-10-31&lane=finished']);
      fetch.mockClear();
      await expect(loadDashboard({ view: 'buyers', from, to, lane: 'material' })).resolves.toEqual({
        view: 'buyers', buyers: [], buyerLane: 'material', unassignedExceptions: null,
      });
      expect(fetch.mock.calls.map(([path]) => path)).toEqual(['/api/v1/dashboard/buyers?from=2026-10-01&to=2026-10-31&lane=material']);
    } finally {
      fetch.mockRestore();
    }
  });

  it('同期间的排期汇总和明细使用独立请求，只有风险下钻取任务', async () => {
    const summary = { from, to, total: 0, done: 0, overdue: 0, blocked: 0, completionRate: null,
      byOwner: [], bySupplier: [], byFactory: [] };
    const details = { asOf: to, tasks: [] };
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => Response.json(
      new URL(String(input), 'https://workbench.test').searchParams.get('includeItems') === 'true' ? { ...summary, details } : summary,
    ));
    try {
      const [aggregate, drill] = await Promise.all([
        read({ name: 'planProgress', from, to, includeItems: false }),
        read({ name: 'planProgress', from, to }),
      ]);
      expect(aggregate).toEqual(summary);
      expect(drill).toEqual({ ...summary, details });
      expect(fetch.mock.calls.map(([path]) => path)).toEqual([
        '/api/v1/plan/progress?from=2026-10-01&to=2026-10-31',
        '/api/v1/plan/progress?from=2026-10-01&to=2026-10-31&includeItems=true',
      ]);
    } finally {
      fetch.mockRestore();
    }
  });

  it('供应商及样本周可随日期与线别从地址回读', () => {
    const base = new URLSearchParams({ view: 'suppliers', lane: 'finished', from, to });
    const detail = { kind: 'week' as const, start: localDate('2026-10-19') };
    const url = supplierSelectionParams(base, { partyId: 's/1', detail });
    expect(readSupplierSelection(url)).toEqual({ partyId: 's/1', detail });
    expect(dashboardQuery(url.toString(), now)).toMatchObject({ from, to, lane: 'finished' });
    const closed = supplierSelectionParams(url, { partyId: 's/1', detail: null });
    expect(readSupplierSelection(closed)).toEqual({ partyId: 's/1', detail: null });
    expect(readSupplierSelection(new URLSearchParams('supplier=s&supplierSample=2026-02-31'))).toEqual({ partyId: 's', detail: null });
  });

  it('同名负责人由账号 ID 识别，未归属异常与按人逾期各开一份明细', () => {
    const base = new URLSearchParams({ view: 'buyers', from, to });
    const first = buyerSelectionParams(base, { kind: 'overdue', buyerId: 'a/1' });
    const second = buyerSelectionParams(first, { kind: 'overdue', buyerId: 'a/2' });
    expect(readBuyerSelection(first)).toEqual({ kind: 'overdue', buyerId: 'a/1' });
    expect(readBuyerSelection(second)).toEqual({ kind: 'overdue', buyerId: 'a/2' });
    const unassigned = buyerSelectionParams(second, { kind: 'unassigned-exceptions' });
    expect(readBuyerSelection(unassigned)).toEqual({ kind: 'unassigned-exceptions' });
    expect(buyerSelectionParams(unassigned, null).toString()).toBe(base.toString());
  });
});

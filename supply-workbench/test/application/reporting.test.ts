import { expect, it } from 'vitest';
import { makeGetBuyerLoad, makeGetSupplierPerformance } from '../../packages/application/src/performance/index.js';
import { WeeklyReportDataSchema } from '../../packages/contracts/src/index.js';
import { packWeekly, unpackWeekly } from '../../packages/application/src/reporting/policies/stored-weekly.js';
import {addDays, localDate, weekStart, type KpiBatch, entityId} from '../../packages/domain/src/index.js';
import { makeExportWeeklyReport, makeGenerateWeeklyReport, makeGetWeeklyReport, makeListWeeklyReports, makePublishWeeklyReportToFeishu } from '../../packages/application/src/reporting/index.js';
import { assembleWeeklyReport } from '../../packages/application/src/reporting/policies/assemble-weekly-report.js';
import type { PerformanceFacts, PerformanceReadModel } from '../../packages/application/src/ports/performance-read-model.js';
import type { ReportRenderer } from '../../packages/application/src/ports/report-renderer.js';
import { FeishuNotConfiguredError } from '../../packages/application/src/shared/errors.js';
import { anActor, createMemory, FixedClock, SequentialIds } from '../../packages/testkit/src/index.js';

const monday = weekStart(localDate('2026-10-12'));
const at = '2026-10-12T01:00:00.000Z';
const timeZone = 'Asia/Shanghai';

function batch(id: string, date: string): KpiBatch {
  return {
    id: entityId(id),
    status: 'confirmed',
    lane: 'finished',
    firstConfirmedDate: localDate(date),
    dateBuyerConfirmed: localDate(date),
    statusChangedAt: `${date}T00:00:00.000Z`,
    cancelledAt: null,
    closedAt: null,
    buyerUserId: entityId('buyer-1'),
    supplierPartyId: entityId('supplier'),
    receiverPartyId: entityId('warehouse'),
    receipts: [],
    shipments: [],
    noteReturnedOn: null,
  };
}

function facts(batches: readonly KpiBatch[]): PerformanceFacts {
  return {
    supplierIds: [],
    buyerIds: [],
    kpi: { timeZone, today: localDate('2026-10-12'), from: monday, to: addDays(monday, 6), batches, lines: [], dateChanges: [], exceptions: [] },
    followUps: [],
    partyNames: { supplier: '宜侬' },
    buyerNames: { 'buyer-1': '样例采购员' },
    batchLabels: { late: { seq: 1, poRaw: 'PO1', nameRaw: '面膜', orderLineId: 'line-1' } },
    linkedFactoryOrderLineIds: new Set<string>(),
    unlinkedFactoryOrderLineIds: new Set<string>(),
    openExceptionOrderLineIds: new Set<string>(),
    pendingSupplierAliasOrderLineIds: new Set<string>(),
    bomMissingOrderLineIds: new Set<string>(),
  };
}

it('周报保留只有历史记录的供应商和采购员，不为零值行虚构批次', () => {
  const input = { ...facts([]), supplierIds: [entityId('inactive-supplier')], buyerIds: [entityId('inactive-buyer')] };
  const report = assembleWeeklyReport({ weekStart: monday, facts: input, previous: null, sources: [] });
  expect(report.suppliers).toMatchObject([{ partyId: 'inactive-supplier', dueBatches: { numerator: 0 }, onTime: { denominator: 0 } }]);
  expect(report.buyers).toMatchObject([{ buyer: { id: 'inactive-buyer' }, openBatches: 0, openLines: 0 }]);
  expect(report.risks).toEqual([]);
  expect(report.dueNextWeek).toEqual([]);
});

it('周报把已知和未归属的供应商事件分别冻结', () => {
  const known = batch('known', '2026-10-13');
  const unknown = { ...batch('unknown', '2026-10-13'), supplierPartyId: null };
  const loaded = facts([known, unknown]);
  const input = { ...loaded, kpi: { ...loaded.kpi, dateChanges: [
    { field: 'dateBuyerConfirmed' as const, changedAt: '2026-10-11T16:30:00.000Z', isFirstSet: false, supplierPartyId: known.supplierPartyId },
    { field: 'dateBuyerConfirmed' as const, changedAt: at, isFirstSet: false },
  ], exceptions: [
    { status: 'open' as const, openedAt: at, closedAt: null, supplierPartyId: known.supplierPartyId },
    { status: 'open' as const, openedAt: at, closedAt: null },
    { status: 'open' as const, openedAt: at, closedAt: null, supplierPartyId: entityId('exception-only') },
  ] } };
  const report = WeeklyReportDataSchema.parse(assembleWeeklyReport({ weekStart: monday, facts: input, previous: null, sources: [] }));
  expect(report.suppliers.find((row) => row.partyId === known.supplierPartyId)).toMatchObject({ dateChanges: { numerator: 1 }, openExceptions: { numerator: 1 } });
  expect(report.suppliers.find((row) => row.partyId === 'exception-only')).toMatchObject({ dueBatches: { numerator: 0 }, openExceptions: { numerator: 1 } });
  expect(report.supplierUnassigned).toEqual({ dateChanges: 1, openExceptions: 1 });
});

it('同一周的看板与周报逐项一致，改期单独出现不新增供应商，线别不串数据', async () => {
  const a = entityId('a');
  const b = entityId('b');
  const loaded = facts([
    { ...batch('material', '2026-10-12'), supplierPartyId: b, lane: 'material' },
    { ...batch('finished', '2026-10-13'), supplierPartyId: a, status: 'received', receipts: [{ receivedOn: monday, voidedAt: null }] },
    { ...batch('next-week', '2026-10-19'), supplierPartyId: a },
  ]);
  const change = { field: 'dateBuyerConfirmed', changedAt: at, isFirstSet: false } as const;
  const input: PerformanceFacts = {
    ...loaded,
    kpi: {
      ...loaded.kpi,
      dateChanges: [
        { ...change, supplierPartyId: a, lane: 'finished' },
        { ...change, supplierPartyId: a, lane: 'material' },
        { ...change, supplierPartyId: entityId('change-only'), lane: 'finished' },
        { ...change, lane: 'material' },
      ],
      exceptions: [{ status: 'open', openedAt: at, closedAt: null, supplierPartyId: b, lane: 'finished' }],
    },
    followUps: [{ buyerUserId: entityId('buyer-2'), on: monday }],
  };
  const performance: PerformanceReadModel = { load: async () => input };
  const manager = anActor('manager');
  const getSuppliers = makeGetSupplierPerformance({ performance });
  const period = { from: monday, to: addDays(monday, 6) };
  const suppliers = await getSuppliers(period, manager);
  const buyers = await makeGetBuyerLoad({ performance })(period, manager);
  const report = assembleWeeklyReport({ weekStart: monday, facts: input, previous: null, sources: [] });
  expect(report.suppliers).toEqual(suppliers.rows);
  expect(report.supplierUnassigned).toEqual({ dateChanges: 1, openExceptions: 0 });
  expect(report.supplierUnassigned).toEqual(suppliers.unassigned);
  expect(report.buyers).toEqual(buyers.rows);
  expect(report.buyers.map((row) => row.followUpsInPeriod)).toEqual([0, 1]);
  expect(report.suppliers).toMatchObject([
    { partyId: a, dueBatches: { numerator: 1 }, onTime: { numerator: 1, denominator: 1 }, dateChanges: { numerator: 2 } },
    { partyId: b, dueBatches: { numerator: 1 }, onTime: { numerator: 0, denominator: 0 }, openExceptions: { numerator: 1 } },
  ]);
  const finished = await getSuppliers({ ...period, lane: 'finished' }, manager);
  expect(finished.rows).toMatchObject([
    { partyId: a, dateChanges: { numerator: 1 } },
    { partyId: b, dueBatches: { numerator: 0 }, openExceptions: { numerator: 1 } },
  ]);
  expect(finished.unassigned).toEqual({ dateChanges: 0, openExceptions: 0 });
});

it('不是周一开始就拒绝，没有上一周时不给出变化值', async () => {
  const memory = createMemory();
  const clock = new FixedClock(at);
  const generate = makeGenerateWeeklyReport({
    uow: memory.unitOfWork,
    clock,
    ids: new SequentialIds(),
    performance: { load: async () => facts([]) },
    freshness: { load: async () => ({ sources: [] }) },
  });
  await expect(generate({ weekStart: addDays(monday, 1) }, anActor('manager'))).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  const assembled = assembleWeeklyReport({ weekStart: monday, facts: facts([]), previous: null, sources: [] });
  expect(assembled.overview.dueBatches.previous).toBeNull();
  expect(assembled.overview.onTime.previous).toBeNull();
  expect(assembled.overview.overdue.previous).toBeNull();
});

it('生成后数据冻结，重新生成把旧版本标成已被替代', async () => {
  const memory = createMemory();
  let batches = [batch('late', '2026-10-06')];
  const generate = makeGenerateWeeklyReport({
    uow: memory.unitOfWork,
    clock: new FixedClock(at),
    ids: new SequentialIds(),
    performance: { load: async () => facts(batches) },
    freshness: { load: async () => ({ sources: [{ template: 'po-master-v1', factoryPartyId: null, label: '总表', lastCommittedAt: null, fileModifiedAt: null }] }) },
  });
  const first = await generate({ weekStart: monday }, anActor('manager'));
  const frozen = await makeGetWeeklyReport({ reports: memory.stores.weeklyReports })({ reportId: first.reportId }, anActor('manager'));
  batches = [];
  const again = await makeGetWeeklyReport({ reports: memory.stores.weeklyReports })({ reportId: first.reportId }, anActor('manager'));
  expect(again.data.overview.dueBatches.value).toBe(frozen.data.overview.dueBatches.value);
  expect(again.data.notes.basedOnWorkbenchRecords).toBe(true);
  const second = await generate({ weekStart: monday }, anActor('manager'));
  expect((await memory.stores.weeklyReports.get(first.reportId)).supersededBy).toBe(second.reportId);
});

it('有上一周时算出变化，导出把冻结数据交给渲染器', async () => {
  const memory = createMemory();
  const ids = new SequentialIds();
  const clock = new FixedClock(at);
  const generate = makeGenerateWeeklyReport({
    uow: memory.unitOfWork,
    clock,
    ids,
    performance: { load: async () => facts([batch('late', '2026-10-06')]) },
    freshness: { load: async () => ({ sources: [] }) },
  });
  const previousId = await generate({ weekStart: previousMonday(monday) }, anActor('manager'));
  const currentId = await generate({ weekStart: monday }, anActor('manager'));
  const current = await makeGetWeeklyReport({ reports: memory.stores.weeklyReports })({ reportId: currentId.reportId }, anActor('manager'));
  const previous = await makeGetWeeklyReport({ reports: memory.stores.weeklyReports })({ reportId: previousId.reportId }, anActor('manager'));
  expect(current.data.overview.dueBatches.previous).toBe(previous.data.overview.dueBatches.value);
  let rendered: unknown;
  const renderer: ReportRenderer = {
    format: 'pdf',
    render: async (data) => {
      rendered = data;
      return new Uint8Array([1]);
    },
  };
  const exported = await makeExportWeeklyReport({
    reports: memory.stores.weeklyReports,
    renderers: [renderer],
    files: memory.files,
    clock,
  })({ reportId: currentId.reportId, format: 'pdf' }, anActor('manager'));
  expect(rendered).toEqual(current.data);
  expect(exported.fileName).toContain(monday);
  const history = await makeListWeeklyReports({ reports: memory.stores.weeklyReports })({}, anActor('manager'));
  expect(history.items.find((item) => item.id === currentId.reportId)?.exports).toEqual([
    { format: 'pdf', fileId: exported.fileId, docUrl: null },
  ]);
});

it('飞书没配置时不返回空链接', async () => {
  const memory = createMemory();
  const generate = makeGenerateWeeklyReport({
    uow: memory.unitOfWork,
    clock: new FixedClock(at),
    ids: new SequentialIds(),
    performance: { load: async () => facts([]) },
    freshness: { load: async () => ({ sources: [] }) },
  });
  const created = await generate({ weekStart: monday }, anActor('manager'));
  const publish = makePublishWeeklyReportToFeishu({
    reports: memory.stores.weeklyReports,
    publisher: { publish: async () => { throw new FeishuNotConfiguredError(); } },
    clock: new FixedClock(at),
  });
  await expect(publish({ reportId: created.reportId }, anActor('manager'))).rejects.toMatchObject({ code: 'FEISHU_NOT_CONFIGURED' });
});

it('按业务时区划分周初和周末的异常新增及关闭', () => {
  const week = facts([]);
  const withEvents = {
    ...week,
    kpi: {
      ...week.kpi,
      exceptions: [
        { status: 'closed' as const, openedAt: '2026-10-11T15:59:59.999Z', closedAt: '2026-10-11T16:00:00.000Z' },
        { status: 'closed' as const, openedAt: '2026-10-11T16:00:00.000Z', closedAt: '2026-10-18T15:59:59.999Z' },
        { status: 'closed' as const, openedAt: '2026-10-18T15:59:59.999Z', closedAt: '2026-10-18T16:00:00.000Z' },
        { status: 'open' as const, openedAt: '2026-10-18T16:00:00.000Z', closedAt: null },
      ],
    },
  };
  const report = assembleWeeklyReport({ weekStart: monday, facts: withEvents, previous: null, sources: [] });
  expect(report.overview).toMatchObject({ exceptionsOpened: 2, exceptionsClosed: 2 });
  expect(report.exceptions).toEqual({ opened: 2, closed: 2 });
});

it('完整周报能按原样读回并通过契约，缺字段的旧对象读不出来', async () => {
  const memory = createMemory();
  const created = await makeGenerateWeeklyReport({
    uow: memory.unitOfWork,
    clock: new FixedClock(at),
    ids: new SequentialIds(),
    performance: { load: async () => facts([batch('late', '2026-10-06')]) },
    freshness: { load: async () => ({ sources: [{ template: 'po-master-v1', factoryPartyId: null, label: '总表', lastCommittedAt: null, fileModifiedAt: null }] }) },
  })({ weekStart: monday }, anActor('manager'));
  const loaded = await makeGetWeeklyReport({ reports: memory.stores.weeklyReports })({ reportId: created.reportId }, anActor('manager'));
  const stored = packWeekly({ report: loaded.data, generatedByName: '经理' });
  const roundTrip = unpackWeekly(JSON.parse(JSON.stringify(stored)));
  expect(roundTrip).toEqual(stored);
  expect(WeeklyReportDataSchema.safeParse(roundTrip?.report).success).toBe(true);
  expect(unpackWeekly({ report: {}, generatedByName: '经理', exports: [] })).toBeNull();
});

function previousMonday(start: ReturnType<typeof localDate>) {
  return addDays(start, -7);
}

it('周报按当前确认日的逾期天数排序，同周下钻只返回指定供应商的已结论批次', async () => {
  const other = { ...batch('other', '2026-10-02'), supplierPartyId: entityId('other') };
  const received: KpiBatch = {
    ...batch('received', '2026-10-13'),
    status: 'received',
    receipts: [{ receivedOn: monday, voidedAt: null }],
  };
  const loaded = facts([batch('late', '2026-10-10'), other, received, batch('pending', '2026-10-13')]);
  const input = {
    ...loaded,
    partyNames: { supplier: '' },
    buyerNames: { 'buyer-1': '' },
    batchLabels: {
      ...loaded.batchLabels,
      other: { seq: 1, poRaw: 'PO2', nameRaw: null, orderLineId: 'line-2' },
      received: { seq: 2, poRaw: '', nameRaw: '', orderLineId: 'line-3' },
    },
  };
  const report = assembleWeeklyReport({ weekStart: monday, facts: input, previous: null, sources: [] });
  expect(report.suppliers.map((row) => [row.partyId, row.displayName])).toEqual([['other', null], ['supplier', '']]);
  expect(report.buyers[0]?.buyer.name).toBe('');
  expect(report.risks.map(({ batchId, overdueDays }) => [batchId, overdueDays])).toEqual([['other', 10], ['late', 2]]);
  const suppliers = makeGetSupplierPerformance({ performance: { load: async () => input } });
  const detail = await suppliers({ from: monday, to: addDays(monday, 6), partyId: 'supplier' }, anActor('manager'));
  expect(detail).toEqual({ rows: [], detail: [{
    batchId: 'received', orderLineId: 'line-3', poRaw: '', nameRaw: '',
    firstConfirmedDate: '2026-10-13', lastReceivedOn: monday, onTime: true,
  }] });
});

it('同天逾期超过 20 批时，周报在截取风险名单前按批次 ID 排定并列名次', () => {
  const tied = Array.from({ length: 21 }, (_, index) => batch(`tied-${100 + index}`, '2026-10-10'));
  const older = batch('urgent', '2026-10-09');
  const batchLabels = Object.fromEntries([...tied, older].map(({ id }) => [
    id, { seq: 1, poRaw: null, nameRaw: null, orderLineId: `line-${id}` },
  ]));
  for (const order of [tied, [...tied].reverse()]) {
    const input = { ...facts([...order, older]), batchLabels };
    const report = assembleWeeklyReport({ weekStart: monday, facts: input, previous: null, sources: [] });
    expect(report.risks.map((risk) => risk.batchId)).toEqual(['urgent', ...tied.slice(0, 19).map(({ id }) => id)]);
  }
});

it('下周应到与供应商明细先按各自日期、再按批次 ID 排序', async () => {
  const input = facts([
    batch('a-next', '2026-10-20'), batch('c-next', '2026-10-19'), batch('b-next', '2026-10-19'),
    { ...batch('a-done', '2026-10-14'), status: 'received' },
    { ...batch('c-done', '2026-10-13'), status: 'received' },
    { ...batch('b-done', '2026-10-13'), status: 'received' },
  ]);
  const report = assembleWeeklyReport({ weekStart: monday, facts: input, previous: null, sources: [] });
  expect(report.dueNextWeek.map((item) => item.batchId)).toEqual(['b-next', 'c-next', 'a-next']);
  const getSuppliers = makeGetSupplierPerformance({ performance: { load: async () => input } });
  const result = await getSuppliers({ from: monday, to: addDays(monday, 6), partyId: 'supplier' }, anActor('manager'));
  expect(result.detail?.map((item) => item.batchId)).toEqual(['b-done', 'c-done', 'a-done']);
});

import { and, count, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { unionAll, type AnyPgColumn } from 'drizzle-orm/pg-core';
import type { FactoryReportRowView, LinkedFactoryRow, UnlinkedQuery } from '@sw/application';
import { NotFoundError } from '@sw/application/errors';
import type { AppDatabase } from '../../client.js';
import { factoryInTransitRows, factoryMaterialDemandRows, factoryPackagingComboRows, factoryScheduleCells, factoryShipmentRows, factoryStockRows } from '../../schema/factory.js';
import { factoryReportTables } from '../factory-links/report-tables.js';
import { activeFactoryBatchIds, isActiveFactoryBatch } from '../factory-links/snapshot-scope.js';
import { activeActionableFactoryReport } from '../factory-report-actionable.js';
import { comboOf, demandOf, scheduleOf, shipmentOf, stockOf, transitOf } from '../follow-up/payloads.js';

type ReportFilter = Omit<UnlinkedQuery, 'page' | 'pageSize'>;

type LinkKind = LinkedFactoryRow['kind'];
type ReportIdentity = { readonly id: string; readonly kind: LinkKind };

type ReportKey = ReportIdentity & {
  readonly sheetName: string;
  readonly rowNo: number;
};

type ReportTable = {
  readonly id: AnyPgColumn;
  readonly importBatchId: AnyPgColumn;
};

export async function listUnlinkedPage(db: AppDatabase, query: ReportFilter & { readonly page: number; readonly pageSize: number }) {
  const batchId = query.importBatchId;
  const activeIds = batchId === undefined
    ? [...await activeFactoryBatchIds(db)]
    : (await isActiveFactoryBatch(db, batchId) ? [batchId] : []);
  if (activeIds.length === 0) return { items: [], page: { page: query.page, pageSize: query.pageSize, total: 0 } };
  const report = (kind: LinkKind) => reportKeys(db, { kind, activeIds, query });
  const keys = unionAll(
    report('in_transit'), report('shipment'), report('stock'), report('schedule'), report('demand'), report('packaging_combo'),
  ).as('unlinked');
  const [rows, [total]] = await Promise.all([
    db.select().from(keys)
      .orderBy(sql`${keys.sheetName} collate "C"`, keys.rowNo, keys.kind, sql`${keys.id} collate "C"`)
      .limit(query.pageSize).offset((query.page - 1) * query.pageSize),
    db.select({ value: count() }).from(keys),
  ]);
  if (total === undefined) throw new Error('未关联上报计数没有结果');
  return { items: await hydrateUnlinked(db, { keys: rows, activeIds }), page: { page: query.page, pageSize: query.pageSize, total: total.value } };
}

async function hydrateUnlinked(db: AppDatabase, { keys, activeIds }: { readonly keys: readonly ReportKey[]; readonly activeIds: readonly string[] }): Promise<FactoryReportRowView[]> {
  if (keys.length === 0) return [];
  const views = viewsOf(await loadPage({ db, keys, activeIds }));
  const byId = new Map(views.map((view) => [`${view.kind}:${view.id}`, view]));
  return keys.flatMap((key) => {
    const view = byId.get(`${key.kind}:${key.id}`);
    return view === undefined ? [] : [view];
  });
}

export async function linkedReportView(db: AppDatabase, input: LinkedFactoryRow): Promise<FactoryReportRowView> {
  const [row] = viewsOf(await loadPage({ db, keys: [{ id: input.rowId, kind: input.kind }] }));
  if (row === undefined) throw new NotFoundError('上报行', input.rowId);
  return row;
}

function reportKeys(db: AppDatabase, input: {
  readonly kind: LinkKind;
  readonly query: ReportFilter;
  readonly activeIds: readonly string[];
}) {
  const { kind, query, activeIds } = input;
  const table = factoryReportTables[kind];
  return db.select({ id: table.id, sheetName: table.sheetName, rowNo: table.rowNo, kind: sql<LinkKind>`${kind}::text`.as('kind') })
    .from(table).where(and(
      activeActionableFactoryReport(kind, activeIds),
      query.factoryPartyId === undefined ? undefined : eq(table.factoryPartyId, query.factoryPartyId),
      query.sheet === undefined ? undefined : eq(table.sheetName, query.sheet),
    ));
}

async function loadPage(input: { readonly db: AppDatabase; readonly keys: readonly ReportIdentity[]; readonly activeIds?: readonly string[] }) {
  const { db, keys, activeIds } = input;
  const transitIds = idsOf(keys, 'in_transit');
  const shipmentIds = idsOf(keys, 'shipment');
  const stockIds = idsOf(keys, 'stock');
  const scheduleIds = idsOf(keys, 'schedule');
  const demandIds = idsOf(keys, 'demand');
  const comboIds = idsOf(keys, 'packaging_combo');
  const [transit, shipment, stock, schedule, demand, combo] = await Promise.all([
    transitIds.length === 0 ? Promise.resolve([]) : db.select().from(factoryInTransitRows).where(scopedByIds({ table: factoryInTransitRows, ids: transitIds, activeIds })),
    shipmentIds.length === 0 ? Promise.resolve([]) : db.select().from(factoryShipmentRows).where(scopedByIds({ table: factoryShipmentRows, ids: shipmentIds, activeIds })),
    stockIds.length === 0 ? Promise.resolve([]) : db.select().from(factoryStockRows).where(scopedByIds({ table: factoryStockRows, ids: stockIds, activeIds })),
    scheduleIds.length === 0 ? Promise.resolve([]) : db.select().from(factoryScheduleCells).where(scopedByIds({ table: factoryScheduleCells, ids: scheduleIds, activeIds })),
    demandIds.length === 0 ? Promise.resolve([]) : db.select().from(factoryMaterialDemandRows).where(scopedByIds({ table: factoryMaterialDemandRows, ids: demandIds, activeIds })),
    comboIds.length === 0 ? Promise.resolve([]) : db.select().from(factoryPackagingComboRows).where(scopedByIds({ table: factoryPackagingComboRows, ids: comboIds, activeIds })),
  ]);
  return { transit, shipment, stock, schedule, demand, combo };
}

function idsOf(keys: readonly ReportIdentity[], kind: LinkKind): string[] {
  return keys.flatMap((key) => key.kind === kind ? [key.id] : []);
}

function viewsOf(loaded: Awaited<ReturnType<typeof loadPage>>): FactoryReportRowView[] {
  return [
    ...loaded.transit.map(transitOf),
    ...loaded.shipment.map(shipmentOf),
    ...loaded.stock.map(stockOf),
    ...loaded.schedule.flatMap(keptSchedule),
    ...loaded.demand.map(demandOf),
    ...loaded.combo.map(comboOf),
  ];
}

function keptSchedule(row: Parameters<typeof scheduleOf>[0]): NonNullable<ReturnType<typeof scheduleOf>>[] {
  const view = scheduleOf(row);
  return view === undefined ? [] : [view];
}

function scopedByIds(input: { readonly table: ReportTable; readonly ids: readonly string[]; readonly activeIds: readonly string[] | undefined }): SQL | undefined {
  const { table, ids, activeIds } = input;
  return and(inArray(table.id, [...ids]), activeIds === undefined ? undefined : inArray(table.importBatchId, [...activeIds]));
}

import { expect, it } from 'vitest';
import { makeStartImport } from '../../packages/application/src/imports/index.js';
import type { ProcurementPreviewFact, ProcurementSource } from '../../packages/application/src/ports/procurement-preview.js';
import type { UnitOfWork } from '../../packages/application/src/ports/unit-of-work.js';
import { entityId, type PartyAlias } from '../../packages/domain/src/index.js';
import { REQUIRED_COLUMNS } from '../../packages/importers/src/templates/po-master-v1/columns.js';
import { templates } from '../../packages/importers/src/registry.js';
import { workbookReader } from '../../packages/importers/src/workbook/index.js';
import { procurementSubmission } from '../../packages/persistence/src/queries/imports/procurement.js';
import { aParty, aPurchaseOrder, aUser, anActor, createMemory, FixedClock, SequentialIds } from '../../packages/testkit/src/index.js';
import { makeCommitImport } from './commit-import-fixture.js';
import { createPgFixture } from './pg-fixtures.js';

const at = '2026-10-12T00:00:00.000Z';
const partyId = entityId('synthetic-supplier');
const approved: PartyAlias = {
  id: entityId('legacy-alias'),
  rawName: '合成工厂 Ａ',
  normName: '合成工厂 A',
  partyId,
  status: 'approved',
  firstSeenImportBatchId: entityId('previous-import'),
  createdAt: '2026-09-01T00:00:00.000Z',
  updatedAt: '2026-09-30T00:00:00.000Z',
  reviewedAt: '2026-09-30T00:00:00.000Z',
  reviewedBy: entityId('synthetic-reviewer'),
  seenCount: 4,
};

it('单表一次读取并写入去重别名，跳过行仍计入原始出现次数', async () => {
  const memory = createMemory();
  const actor = anActor('buyer');
  const clock = new FixedClock(at);
  await memory.stores.parties.save(aParty({ id: partyId, displayName: '合成供应商主体' }));
  await memory.stores.aliases.save(approved);
  const start = makeStartImport({ uow: memory.unitOfWork, clock, ids: new SequentialIds(), files: memory.files, workbooks: workbookReader(), templates });
  const file = await memory.files.put({ bytes: csv(['合成工厂 A', '合成工厂　Ａ', '合成工厂 B', '／']), originalName: 'alias.csv', mime: 'text/csv' });
  const batch = await start({ fileId: entityId(file.sha256), template: 'po-master-v1' }, actor);
  const rows = await memory.stores.imports.listRows(batch.importBatchId);
  const skipped = rows.find(({ rowNo }) => rowNo === 3);
  if (skipped === undefined) throw new Error('缺少待跳过的供应商来源行');
  await memory.stores.imports.saveRow({ ...skipped, action: 'skip' });

  const { uow, reads, writes } = recordAliasCalls(memory.unitOfWork);
  await makeCommitImport({ uow, clock })(batch, actor);

  expect(await memory.stores.purchaseOrders.listByPoNorm('PO20261101000001')).toMatchObject([{ supplierPartyId: approved.partyId }]);
  const observed = { ...approved, updatedAt: at, seenCount: 6, seenBatchCount: 1 };
  expect(await memory.stores.aliases.get(approved.id)).toEqual(observed);
  const pending = await memory.stores.aliases.get('alias:合成工厂 B');
  expect(pending).toMatchObject({ status: 'pending', seenCount: 1, seenBatchCount: 1, firstSeenImportBatchId: batch.importBatchId });
  expect(reads).toEqual([['合成工厂 A', '合成工厂 B']]);
  expect(writes).toEqual([[observed, pending]]);
});

it('多表复用成品与子件的别名匹配结果，按成功来源行登记出现次数', async () => {
  const { uow: base, handle } = await createPgFixture({ procurement: true });
  const actor = anActor('buyer');
  const clock = new FixedClock(at);
  const files = createMemory().files;
  const alternate = { ...approved, id: entityId('alternate-alias'), rawName: '合成工厂 B', normName: '合成工厂 B', seenBatchCount: 2 };
  const historical = { ...approved, id: entityId('historical-alias'), rawName: '合成历史工厂 Ｃ', normName: '合成历史工厂 C', seenBatchCount: 2 };
  const originalPo = 'PO20261101000007';
  const originalOrder = aPurchaseOrder({
    id: entityId(`procurement-po:${originalPo}`), lane: 'material', poRaw: originalPo, poNorm: originalPo,
    supplierRaw: ` ${historical.rawName} `,
  });
  try {
    await base.run(async (tx) => {
      await tx.users.save(aUser(actor));
      await tx.parties.save(aParty({ id: partyId, displayName: '合成供应商主体' }));
      for (const alias of [{ ...approved, seenBatchCount: 0 }, alternate, historical]) await tx.aliases.save(alias);
      await tx.purchaseOrders.save(originalOrder);
      const unlinkedPo = 'PO20261101000009';
      await tx.purchaseOrders.save(aPurchaseOrder({
        id: entityId(`procurement-po:${unlinkedPo}`), lane: 'material', poRaw: unlinkedPo, poNorm: unlinkedPo,
        supplierRaw: '不应查询的历史供应商',
      }));
    });
    const start = makeStartImport({ uow: base, clock, ids: new SequentialIds(), files, workbooks: workbookReader(), templates });
    const file = await files.put({ bytes: csv(['合成工厂 A', '合成跨表工厂', '合成跳过工厂']), originalName: 'procurement.csv', mime: 'text/csv' });
    const started = await start({ fileId: entityId(file.sha256), template: 'po-master-v1' }, actor);
    const facts = [
      component(2, { poRaw: originalPo, supplierRaw: ' 合成工厂　Ａ ' }),
      component(3, { poRaw: originalPo, supplierRaw: ' 合成工厂 Ｂ ' }),
      component(4, { poRaw: 'PO20261101000008', supplierRaw: '合成跨表工厂' }),
      component(5, { poRaw: 'PO20261101000009', supplierRaw: '合成未解析工厂' }),
    ];
    await stageProcurement({ base, importBatchId: started.importBatchId, facts });

    const { uow, reads, writes } = recordAliasCalls(base);
    await makeCommitImport({ uow, clock })(started, actor);

    expect(reads.map((names) => [...names].sort())).toEqual([
      ['合成工厂 A', '合成跨表工厂'].sort(),
      ['合成工厂 B', '合成历史工厂 C', '合成未解析工厂'].sort(),
    ]);
    expect(writes).toHaveLength(1);
    expect(writes[0]).toHaveLength(3);
    const expected = expect.arrayContaining([
      { ...approved, updatedAt: at, seenCount: 6, seenBatchCount: 1 },
      { ...alternate, updatedAt: at, seenCount: 5, seenBatchCount: 3 },
      expect.objectContaining({ normName: '合成跨表工厂', seenCount: 2, seenBatchCount: 1 }),
    ]);
    await base.run(async (tx) => {
      const aliases = await tx.aliases.listByNormNames([approved.normName, alternate.normName, '合成跨表工厂']);
      expect(aliases).toEqual(expected);
      expect(await tx.aliases.get(historical.id)).toEqual(historical);
      expect(await tx.aliases.find('alias:合成未解析工厂')).toBeUndefined();
      expect(await tx.aliases.find('alias:合成跳过工厂')).toBeUndefined();
      expect(await tx.purchaseOrders.get(originalOrder.id)).toMatchObject({ supplierPartyId: partyId });
    });
    const submission = await procurementSubmission(handle.db, started.importBatchId);
    expect(submission?.observations).toEqual(expect.arrayContaining([
      expect.objectContaining({ rowNo: 2, materialLineId: `procurement-component:${originalPo}:PART-2`, reasons: [] }),
      expect.objectContaining({ rowNo: 3, materialLineId: `procurement-component:${originalPo}:PART-3`, reasons: [] }),
      expect.objectContaining({ rowNo: 5, materialLineId: null, reasons: ['no_confirmed_finished_line'] }),
    ]));
  } finally {
    await handle.close();
  }
});

async function stageProcurement({ base, importBatchId, facts }: {
  readonly base: UnitOfWork;
  readonly importBatchId: string;
  readonly facts: readonly ProcurementPreviewFact[];
}) {
  await base.run(async (tx) => {
    const batch = await tx.imports.get(importBatchId);
    const rows = await tx.imports.listRows(importBatchId);
    const first = rows.find(({ rowNo }) => rowNo === 2);
    const skipped = rows.find(({ rowNo }) => rowNo === 4);
    if (first === undefined || skipped === undefined) throw new Error('缺少待提交或跳过的成品来源行');
    const procurement = {
      finishedRows: [],
      componentFacts: facts,
      links: facts.map(({ source }) => ({
        finishedRow: sourceOf(source.rowNo === 5 ? skipped : first), component: source, kind: 'direct',
      })),
    };
    await tx.imports.save({ ...batch, fileMeta: { procurement } });
    await tx.imports.saveRow({ ...skipped, action: 'skip' });
  });
}

function sourceOf({ sheetName, rowNo }: ProcurementSource): ProcurementSource {
  return { sheetName, rowNo };
}

function component(rowNo: number, fields: Pick<ProcurementPreviewFact, 'poRaw' | 'supplierRaw'>): ProcurementPreviewFact {
  return {
    source: { sheetName: '合成子件表', rowNo },
    status: 'active',
    oa: { raw: null, refs: [], source: null },
    productCodes: { raw: null, source: null },
    componentCodeRaw: `PART-${rowNo}`,
    componentNameRaw: '合成子件',
    buyerRaw: null,
    quantityRaw: '10',
    quantity: 10,
    unitRaw: '个',
    ...fields,
  };
}

function csv(names: readonly string[]): Uint8Array {
  const rows = names.map((name, index) => {
    const fields: Record<string, string> = {
      采购订单号: `PO2026110100000${index + 1}`,
      产品名称: '合成面霜',
      产品条码: '2000000000001',
      供应商: name,
      订单数量: '10',
      状态: '进行中',
    };
    return REQUIRED_COLUMNS.map((header) => fields[header] ?? '').join(',');
  });
  return new TextEncoder().encode([REQUIRED_COLUMNS.join(','), ...rows].join('\n'));
}

function recordAliasCalls(base: UnitOfWork) {
  const reads: (readonly string[])[] = [];
  const writes: (readonly PartyAlias[])[] = [];
  const uow: UnitOfWork = {
    run: (effect) => base.run((tx) => effect({
      ...tx,
      aliases: {
        ...tx.aliases,
        listByNormNames: async (names) => {
          reads.push(names);
          return tx.aliases.listByNormNames(names);
        },
        save: async (entity) => {
          writes.push([entity]);
          await tx.aliases.save(entity);
        },
        saveObservations: async (entities) => {
          writes.push(entities);
          await tx.aliases.saveObservations(entities);
        },
      },
    })),
  };
  return { uow, reads, writes };
}

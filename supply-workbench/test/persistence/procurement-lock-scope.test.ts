import { expect, it } from 'vitest';
import { composeMasterData } from '../../apps/server/src/composition/master-data.js';
import { makeCreateLineFromInTransit } from '../../packages/application/src/follow-up/index.js';
import { makeRejectAlias } from '../../packages/application/src/master-data/index.js';
import { entityId } from '../../packages/domain/src/index.js';
import {
  aliasRepository, factoryReportRepository, orderLineRepository, procurementRepository,
  purchaseOrderRepository, seed, type AppDatabase,
} from '../../packages/persistence/src/index.js';
import { aFactoryStockRow } from '../../packages/testkit/src/index.js';
import { blockedOnPostgres, clock, gate, settled, url, wait, withFixture, writes, type Sample } from './factory-demand-generation-fixture.js';

it.skipIf(!url).each(['同单号', '不同单号'] as const)('两条在途记录并发转单时按成品单号复用采购单（%s）', async (scenario) => {
  await withFixture(async ({ main, competing, sample, applicationName }) => {
    await seed(main.exec);
    const firstId = await transit(main.db, { sample, index: 1, number: sample.poRaw });
    const other = 'ALT-' + sample.id;
    const isSame = scenario === '同单号';
    const secondId = await transit(main.db, { sample, index: 2, number: isSame ? sample.poRaw : other });
    const hold = gate();
    const first = makeCreateLineFromInTransit(writes(main.db, { afterLineSave: hold.hold }));
    const second = makeCreateLineFromInTransit(writes(competing.db));
    const creating = first({ rowId: firstId }, sample.buyer);
    let concurrent: ReturnType<typeof second> | undefined;
    try {
      await Promise.race([hold.entered, creating]);
      expect(hold.hasEntered()).toBe(true);
      const another = settled(second({ rowId: secondId }, sample.buyer));
      concurrent = another.result;
      await expect.poll(() => another.isDone() || blockedOnPostgres(main, applicationName), wait).toBe(true);
      if (!isSame) expect(another.isDone()).toBe(true);
    } finally {
      hold.release();
      await Promise.allSettled([creating, concurrent]);
      await main.exec(`delete from factory_in_transit_rows where import_batch_id = '${sample.importId}'`);
    }
    if (!concurrent) throw new Error('未启动第二次转单');
    const lines = orderLineRepository(main.db);
    const a = await lines.get((await creating).lineId);
    const b = await lines.get((await concurrent).lineId);
    expect(a.id).not.toBe(b.id);
    expect(a.purchaseOrderId === b.purchaseOrderId).toBe(isSame);
    expect(await purchaseOrderRepository(main.db).listByPoNorm(sample.poRaw)).toHaveLength(1);
  });
}, 15000);

async function transit(db: AppDatabase, { sample, index, number }: { sample: Sample; index: number; number: string }) {
  const id = entityId(`${sample.id}-transit-${index}`);
  await factoryReportRepository(db).save(aFactoryStockRow({
    id, importBatchId: sample.importId, factoryPartyId: sample.factoryId, fingerprint: id,
    sheetName: '在途订单汇总', rowNo: index, kind: 'in_transit',
    inTransit: { poRaw: number, poNorm: number, itemCodeRaw: sample.code, nameRaw: '合成在途', barcodeRaw: null, qtyRequired: 10 },
  }));
  return id;
}

it.skipIf(!url).each(['同一别名', '不同别名', '采购总表'] as const)('审核锁只阻塞同一别名和总表提交（%s）', async (scenario) => {
  await withFixture(async ({ main, competing, sample, applicationName }) => {
    const id = sample.id;
    const other = entityId(id + '-alias');
    await main.exec(`insert into party_aliases(id, created_at, updated_at, raw_name, norm_name, status, seen_count)
      values ('${id}', now(), now(), '${id}', '${id}', 'pending', 1), ('${other}', now(), now(), '${other}', '${other}', 'pending', 1)`);
    const hold = gate();
    const deps = writes(main.db, { afterAudit: hold.hold });
    const rejecting = makeRejectAlias(deps)({ aliasId: id, reason: '需要补充' }, sample.reviewer);
    const api = composeMasterData({ db: competing.db, clock, timeZone: 'Asia/Shanghai' });
    const aliasId = scenario === '同一别名' ? id : other;
    let concurrent: Promise<unknown> | undefined;
    try {
      await Promise.race([hold.entered, rejecting]);
      const next = settled<unknown>(scenario === '采购总表'
        ? competing.db.transaction((db) => procurementRepository(db).lockCommit())
        : api.rejectAlias({ aliasId, reason: '复核' }, sample.reviewer));
      concurrent = next.result;
      await expect.poll(() => next.isDone() || blockedOnPostgres(main, applicationName), wait).toBe(true);
      expect(next.isDone()).toBe(scenario === '不同别名');
      if (scenario === '不同别名') expect((await aliasRepository(main.db).get(other)).status).toBe('rejected');
    } finally {
      hold.release();
      await Promise.allSettled([rejecting, concurrent]);
      await main.exec(`delete from party_aliases where id in ('${id}', '${other}')`);
    }
    await Promise.all([rejecting, concurrent]);
    if (scenario === '同一别名') {
      const history = await main.exec(`select "before"->>'status' as status from audit_log
        where entity_id = '${id}' and action = 'alias.reject' and "after"->>'reason' = '复核'`);
      expect(history).toMatchObject({ rows: [{ status: 'rejected' }] });
    }
  });
}, 15000);

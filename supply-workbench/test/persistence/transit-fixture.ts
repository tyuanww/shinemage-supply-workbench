import { entityId } from '../../packages/domain/src/index.js';
import { factoryReportRepository, type AppDatabase } from '../../packages/persistence/src/index.js';
import { aFactoryStockRow } from '../../packages/testkit/src/index.js';
import type { Sample } from './factory-demand-generation-fixture.js';

export async function transit(db: AppDatabase, { sample, index, number }: { sample: Sample; index: number; number: string }) {
  const id = entityId(`${sample.id}-transit-${index}`);
  await factoryReportRepository(db).save(aFactoryStockRow({
    id, importBatchId: sample.importId, factoryPartyId: sample.factoryId, fingerprint: id,
    sheetName: '在途订单汇总', rowNo: index, kind: 'in_transit',
    inTransit: { poRaw: number, poNorm: number, itemCodeRaw: sample.code, nameRaw: '合成在途', barcodeRaw: null, qtyRequired: 10 },
  }));
  return id;
}

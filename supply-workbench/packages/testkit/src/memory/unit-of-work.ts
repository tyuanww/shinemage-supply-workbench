import { NotFoundError, StateConflictError } from '@sw/application/errors';
import { normalizeText, projectLatestImportPresence, type BomLine, type ImportBatch, type Lane, type OrderLineSnapshot, type ProductContact, type ProductContactRole } from '@sw/domain';
import type { BomLineRepository } from '../../../application/src/ports/bom-line-repository.js';
import type { UnitOfWork, UnitOfWorkStores } from '../../../application/src/ports/unit-of-work.js';
import type { ImportedOrderLineChange, OrderLineRepository } from '../../../application/src/ports/order-line-repository.js';
import type { PurchaseOrderRepository } from '../../../application/src/ports/purchase-order-repository.js';
import type { MemoryBox } from './box.js';
import { batchRepository } from './delivery-batches.js';
import { factoryReportRepository } from './factory-reports.js';
import { idRepository } from './repository.js';
import {
  aliasRepository,
  codeLinkRepository,
  itemCodeRepository,
  itemNameRepository,
} from './review-stores.js';
import {
  auditLog,
  settingsRepository,
  userRepository,
  weeklyReportRepository,
} from './services.js';

export function storesOf(box: MemoryBox): UnitOfWorkStores {
  const items = idRepository(() => box.current.items, '物料');
  const exceptions = idRepository(() => box.current.exceptions, '异常');
  return {
    users: userRepository(box),
    settings: settingsRepository(box),
    parties: idRepository(() => box.current.parties, '主体'),
    aliases: aliasRepository(box),
    items: { ...items, lock: items.get },
    itemCodes: itemCodeRepository(box),
    itemNames: itemNameRepository(box),
    codeLinks: codeLinkRepository(box),
    purchaseOrders: purchaseOrderRepository(box),
    orderLines: orderLineRepository(box),
    batches: batchRepository(box),
    exceptions: { ...removable({ repo: exceptions, rows: () => box.current.exceptions, entity: '异常' }), lock: exceptions.get },
    followUps: removable({ repo: idRepository(() => box.current.followUps, '跟进'), rows: () => box.current.followUps, entity: '跟进' }
    ),
    factoryReports: factoryReportRepository(box),
    imports: importRepository(box),
    products: idRepository(() => box.current.products, '产品'),
    productImages: productImageRepository(box),
    productContacts: productContactRepository(box),
    bomLines: bomLineRepository(box),
    weeklyReports: weeklyReportRepository(box),
    audit: auditLog(box),
  };
}

export function memoryUnitOfWork(box: MemoryBox): UnitOfWork {
  let pending = Promise.resolve();
  return {
    async run(fn) {
      if (box.transaction.getStore()?.active === true) return runTurn(box, fn);
      const turn = pending.then(() => runTransaction(box, fn));
      pending = turn.then(() => undefined, () => undefined);
      return turn;
    },
  };
}

async function runTransaction<T>(box: MemoryBox, fn: (stores: UnitOfWorkStores) => Promise<T>): Promise<T> {
  const transaction = { active: true };
  try {
    return await box.transaction.run(transaction, () => runTurn(box, fn));
  } finally {
    transaction.active = false;
  }
}

async function runTurn<T>(box: MemoryBox, fn: (stores: UnitOfWorkStores) => Promise<T>): Promise<T> {
  const before = structuredClone(box.current);
  try {
    return await fn(storesOf(box));
  } catch (error) {
    box.current = before;
    throw error;
  }
}

function hasRevision(batch: ImportBatch | undefined, revision: number) {
  return batch !== undefined && (batch.revision ?? 0) === revision;
}

function importRepository(box: MemoryBox): UnitOfWorkStores['imports'] {
  const repo = idRepository(() => box.current.imports, '导入批次');
  async function saveRows(rows: readonly import('@sw/domain').ImportRow[]) {
    for (const row of rows) box.current.importRows.set(row.id, row);
  }
  return {
    ...repo,
    async save(entity: ImportBatch) {
      box.current.imports.set(entity.id, { ...entity });
    },
    async saveConditional(entity: ImportBatch, expectedRevision: number) {
      if (!hasRevision(box.current.imports.get(entity.id), expectedRevision)) return false;
      box.current.imports.set(entity.id, { ...entity, revision: expectedRevision + 1 });
      return true;
    },
    async lockRevision(id, revision) {
      return hasRevision(box.current.imports.get(id), revision);
    },
    async list(status) {
      const batches = [...box.current.imports.values()];
      return status === undefined ? batches : batches.filter((batch) => batch.status === status);
    },
    async listRows(batchId) {
      return [...box.current.importRows.values()].filter((row) => row.importBatchId === batchId);
    },
    async applyRowDecisions(batchId, decisions) {
      for (const decision of decisions) {
        const row = box.current.importRows.get(decision.rowId);
        if (row?.importBatchId !== batchId) continue;
        box.current.importRows.set(row.id, decision.action === 'skip'
          ? { ...row, action: decision.action, skipReason: decision.skipReason }
          : { ...row, action: decision.action, targetId: decision.targetId, skipReason: null });
      }
    },
    saveRow: (row) => saveRows([row]),
    saveRows,
  };
}

function orderLineRepository(box: MemoryBox) {
  const repo = idRepository(() => box.current.orderLines, '订单行');
  return {
    ...repo,
    lock: repo.get,
    lockForImport: (ids: readonly string[]) => Promise.all([...new Set(ids)].map(repo.get)),
    save: (entity: import('@sw/domain').OrderLine) => saveUniqueLine({ box, repo, entity }),
    async insertImportedMany(lines: readonly import('@sw/domain').OrderLine[]) {
      for (const entity of lines) await saveUniqueLine({ box, repo, entity, isInsert: true });
    },
    async updateImportedMany(changes: readonly ImportedOrderLineChange[]) {
      for (const change of changes) await patchImportedLine(repo, change);
    },
    listAll: async () => [...box.current.orderLines.values()],
    async saveConditional(entity: import('@sw/domain').OrderLine, expectedUpdatedAt: string) {
      const current = box.current.orderLines.get(entity.id);
      if (current === undefined || current.updatedAt !== expectedUpdatedAt) return false;
      if (duplicateCandidateKey(box, entity)) throw new StateConflictError('candidate_key');
      box.current.orderLines.set(entity.id, entity);
      return true;
    },
    async listByPurchaseOrder(purchaseOrderId: string) {
      return [...box.current.orderLines.values()].filter((row) => row.purchaseOrderId === purchaseOrderId);
    },
    async listByCodeNorm(codeNorm: string) {
      return [...box.current.orderLines.values()].filter((row) => sameCode(row.itemCodeRaw, codeNorm) || sameCode(row.barcodeRaw, codeNorm));
    },
    async saveSnapshots(snapshots: readonly OrderLineSnapshot[]) {
      for (const snapshot of snapshots) {
        const status = statusOf(snapshot.data);
        if (status === null) box.current.reportedStatuses.delete(snapshot.orderLineId);
        else box.current.reportedStatuses.set(snapshot.orderLineId, status);
      }
    },
    async reportedStatus(lineId: string) {
      return box.current.reportedStatuses.get(lineId) ?? null;
    },
  };
}

async function patchImportedLine(repo: Pick<OrderLineRepository, 'get' | 'save'>, { id, patch }: ImportedOrderLineChange): Promise<void> {
  const current = await repo.get(id);
  const {
    barcodeRaw = current.barcodeRaw, currentSnapshotId = current.currentSnapshotId, latestImportPresence,
    nameRaw = current.nameRaw, qtyOrdered = current.qtyOrdered, unit = current.unit,
  } = patch;
  const updatedAt = current.updatedAt > patch.updatedAt ? current.updatedAt : patch.updatedAt;
  const presence = latestImportPresence === undefined ? {} : projectLatestImportPresence({ latestImportPresence, missingInLatestImport: latestImportPresence === 'missing', origin: current.origin });
  await repo.save({ ...current, barcodeRaw, currentSnapshotId, nameRaw, qtyOrdered, unit, ...presence, updatedAt });
}

async function saveUniqueLine(input: {
  readonly box: MemoryBox; readonly repo: Pick<OrderLineRepository, 'save'>; readonly entity: import('@sw/domain').OrderLine; readonly isInsert?: boolean;
}): Promise<void> {
  if ((input.isInsert === true && input.box.current.orderLines.has(input.entity.id)) || duplicateCandidateKey(input.box, input.entity)) {
    throw new StateConflictError('candidate_key');
  }
  await input.repo.save(input.entity);
}

function duplicateCandidateKey(box: MemoryBox, entity: import('@sw/domain').OrderLine): boolean {
  const key = entity.candidateKey;
  if (key === null) return false;
  for (const line of box.current.orderLines.values()) {
    if (line.id !== entity.id && line.candidateKey === key) return true;
  }
  return false;
}

function purchaseOrderRepository(box: MemoryBox): PurchaseOrderRepository {
  const repo = idRepository(() => box.current.purchaseOrders, '采购单');
  return {
    ...repo,
    lockForTransit: async () => {},
    async listByPoNorm(poNorm: string) {
      return [...box.current.purchaseOrders.values()].filter((row) => row.poNorm === poNorm);
    },
    async listNoNumber(lane: Lane) {
      return [...box.current.purchaseOrders.values()].filter((row) => row.poRaw === null && row.poFormat === 'NONE' && row.lane === lane);
    },
    async backfillMissingSupplier({ normName, partyId, at }) {
      const updated = [];
      for (const order of box.current.purchaseOrders.values()) {
        if (order.supplierPartyId !== null || !sameCode(order.supplierRaw, normName)) continue;
        box.current.purchaseOrders.set(order.id, { ...order, supplierPartyId: partyId, updatedAt: at });
        updated.push(order.id);
      }
      return updated;
    },
  };
}

function productImageRepository(box: MemoryBox): UnitOfWorkStores['productImages'] {
  const repo = idRepository(() => box.current.productImages, '产品图片');
  return {
    ...repo,
    async isVisible({ productId, imageId, fileId }) {
      const image = box.current.productImages.get(imageId);
      return image !== undefined && image.productId === productId && image.fileId === fileId && image.hiddenAt === null;
    },
    async listByProduct(productId: string) {
      return [...box.current.productImages.values()].filter((row) => row.productId === productId);
    },
  };
}

function productContactRepository(box: MemoryBox) {
  return {
    async listByProduct(productId: string) {
      return box.current.productContacts.get(productId) ?? [];
    },
    async replaceRole({ productId, role, people }: { readonly productId: string; readonly role: ProductContactRole; readonly people: readonly ProductContact[] }) {
      const current = box.current.productContacts.get(productId) ?? [];
      box.current.productContacts.set(productId, [...current.filter((row) => row.role !== role), ...people]);
    },
  };
}

function bomLineRepository(box: MemoryBox): BomLineRepository {
  return {
    async listCurrentParts(productBarcodes) {
      return productBarcodes.flatMap((barcode) =>
        (box.current.bomLines.get(barcode) ?? []).map((line) => ({ ...line, ownerName: null })));
    },
    async replace(productBarcodeRaw: string, lines: readonly BomLine[]) {
      box.current.bomLines.set(productBarcodeRaw, lines.map((line) => ({ ...line })));
    },
  };
}

function statusOf(data: unknown): string | null {
  if (typeof data !== 'object' || data === null || !('statusReported' in data)) return null;
  const cell = data.statusReported;
  if (typeof cell !== 'object' || cell === null || !('value' in cell) || typeof cell.value !== 'string') return null;
  return cell.value;
}

function sameCode(raw: string | null, norm: string): boolean {
  if (raw === null || norm === '') return false;
  return normalizeText(raw) === norm;
}

function removable<T extends { readonly id: string }>({ repo, rows, entity }: { readonly repo: {
    get(id: string): Promise<T>;
    find(id: string): Promise<T | undefined>;
    save(entity: T): Promise<void>;
  }; readonly rows: () => Map<string, T>; readonly entity: string }) {
  return {
    ...repo,
    async remove(id: string) {
      if (!rows().delete(id)) throw new NotFoundError(entity, id);
    },
  };
}

export { fileStore, userDirectory } from './services.js';

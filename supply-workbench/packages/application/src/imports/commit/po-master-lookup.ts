import type { EntityId, ImportRow, OrderLine, PurchaseOrder } from '@sw/domain';
import type { PoMasterPayload } from '../../ports/parsed-rows.js';
import type { FinishedImportPurchases, FinishedImportRequest } from '../../ports/procurement-repository.js';
import { StateConflictError } from '../../shared/errors.js';
import { poMasterLegacyKey } from '../po-master-identity.js';
import type { CommitContext } from './context.js';

export interface PoMasterLookup {
  findLine(poNorm: string | null, keys: readonly string[]): OrderLine | undefined;
  orderId(payload: PoMasterPayload): EntityId | undefined;
  rememberOrder(order: PurchaseOrder): void;
  rememberLine(line: OrderLine): void;
}

type LookupInput = {
  readonly keys: ReadonlyMap<string, string>;
  readonly readPayload: (row: ImportRow) => PoMasterPayload | null;
};

export async function loadPoMasterLookup(ctx: CommitContext, input: LookupInput): Promise<PoMasterLookup> {
  const request = lookupRequest(ctx.rows, input);
  const data = ctx.tx.procurement === undefined
    ? await readByPo(ctx.tx, request)
    : await ctx.tx.procurement.finishedForImport(request);
  return new PoMasterIndex(data);
}

function lookupRequest(rows: readonly ImportRow[], { keys, readPayload }: LookupInput): FinishedImportRequest {
  const poNumbers = new Set<string>();
  const blankSuppliers = new Set<string | null>();
  const candidatesByPo = new Map<string | null, Set<string>>();
  for (const row of rows) {
    const key = keys.get(row.id);
    if (key === undefined) continue;
    const payload = readPayload(row);
    if (payload === null) continue;
    const poNorm = payload.po.value?.poNorm || null;
    if (row.targetId === null) {
      const candidates = setFor(candidatesByPo, poNorm);
      candidates.add(key);
      candidates.add(poMasterLegacyKey(row));
    }
    if (row.action === 'create' || row.action === 'update') {
      if (poNorm === null) blankSuppliers.add(payload.supplierRaw.value);
      else poNumbers.add(poNorm);
    }
  }
  return { poNumbers: [...poNumbers], blankSuppliers: [...blankSuppliers], candidatesByPo };
}

async function readByPo(tx: CommitContext['tx'], request: FinishedImportRequest): Promise<FinishedImportPurchases> {
  const numberedOrders: PurchaseOrder[] = [];
  const blankOrders: PurchaseOrder[] = [];
  const candidates: FinishedImportPurchases['candidates'][number][] = [];
  const scopes = new Set<string | null>([...request.poNumbers, ...request.candidatesByPo.keys()]);
  if (request.blankSuppliers.length > 0) scopes.add(null);
  for (const poNorm of scopes) {
    const orders = poNorm === null
      ? await tx.purchaseOrders.listNoNumber('finished')
      : (await tx.purchaseOrders.listByPoNorm(poNorm)).filter((order) => order.lane === 'finished');
    if (poNorm === null) blankOrders.push(...orders);
    else numberedOrders.push(...orders);
    const keys = request.candidatesByPo.get(poNorm);
    if (keys === undefined) continue;
    for (const order of orders) {
      const lines = await tx.orderLines.listByPurchaseOrder(order.id);
      candidates.push(...lines.filter((line) => line.candidateKey !== null && keys.has(line.candidateKey)).map((line) => ({ line, poNorm })));
    }
  }
  return { numberedOrders, blankOrders, candidates };
}

class PoMasterIndex implements PoMasterLookup {
  private readonly numbered = new Map<string, EntityId>();
  private readonly blanks = new Map<string | null, EntityId>();
  private readonly scopesByOrder = new Map<EntityId, Set<string | null>>();
  private readonly linesByScope = new Map<string | null, Map<string, OrderLine | 'ambiguous'>>();

  constructor(data: FinishedImportPurchases) {
    for (const order of data.numberedOrders) this.rememberNumbered(order);
    for (const order of data.blankOrders) this.rememberBlank(order);
    for (const { poNorm, line } of data.candidates) this.rememberCandidate(poNorm, line);
  }

  findLine(poNorm: string | null, keys: readonly string[]): OrderLine | undefined {
    const lines = this.linesByScope.get(poNorm || null);
    let found: OrderLine | undefined;
    for (const key of keys) {
      const candidate = lines?.get(key);
      if (candidate === undefined) continue;
      if (candidate === 'ambiguous' || (found !== undefined && found.id !== candidate.id)) {
        throw new StateConflictError('po_master_preview');
      }
      found = candidate;
    }
    return found;
  }

  orderId(payload: PoMasterPayload): EntityId | undefined {
    const poNorm = payload.po.value?.poNorm;
    return poNorm ? this.numbered.get(poNorm) : this.blanks.get(payload.supplierRaw.value);
  }

  rememberOrder(order: PurchaseOrder): void {
    if (order.lane !== 'finished') return;
    this.rememberNumbered(order);
    if (order.poRaw === null && order.poFormat === 'NONE') this.rememberBlank(order);
  }

  rememberLine(line: OrderLine): void {
    for (const poNorm of this.scopesByOrder.get(line.purchaseOrderId) ?? []) this.rememberCandidate(poNorm, line);
  }

  private rememberNumbered(order: PurchaseOrder): void {
    const poNorm = order.poNorm;
    if (!poNorm) return;
    if (!this.numbered.has(poNorm)) this.numbered.set(poNorm, order.id);
    setFor(this.scopesByOrder, order.id).add(poNorm);
  }

  private rememberBlank(order: PurchaseOrder): void {
    if (!this.blanks.has(order.supplierRaw)) this.blanks.set(order.supplierRaw, order.id);
    setFor(this.scopesByOrder, order.id).add(null);
  }

  private rememberCandidate(poNorm: string | null, line: OrderLine): void {
    if (line.candidateKey === null) return;
    setFor(this.scopesByOrder, line.purchaseOrderId).add(poNorm);
    const lines = this.linesByScope.get(poNorm) ?? new Map<string, OrderLine | 'ambiguous'>();
    const existing = lines.get(line.candidateKey);
    const isAmbiguous = existing === 'ambiguous' || (existing !== undefined && existing.id !== line.id);
    lines.set(line.candidateKey, isAmbiguous ? 'ambiguous' : line);
    this.linesByScope.set(poNorm, lines);
  }
}

function setFor<K, V>(map: Map<K, Set<V>>, key: K): Set<V> {
  const existing = map.get(key);
  if (existing !== undefined) return existing;
  const values = new Set<V>();
  map.set(key, values);
  return values;
}

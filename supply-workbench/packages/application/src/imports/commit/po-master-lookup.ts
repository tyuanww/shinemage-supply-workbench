import type { EntityId, ImportRow, OrderLine } from '@sw/domain';
import type { PoMasterPayload } from '../../ports/parsed-rows.js';
import type { FinishedImportCandidate, FinishedImportCandidateKeys } from '../../ports/procurement-repository.js';
import { StateConflictError } from '../../shared/errors.js';
import { poMasterLegacyKey } from '../po-master-identity.js';
import type { CommitContext } from './context.js';

export interface PoMasterLookup {
  findLine(poNorm: string | null, keys: readonly string[]): OrderLine | undefined;
  needsBlankLookup(payload: PoMasterPayload): boolean;
  orderId(payload: PoMasterPayload): Promise<EntityId | undefined>;
  rememberOrder(payload: PoMasterPayload, id: EntityId): void;
  rememberLine(line: OrderLine, poNorm?: string | null): void;
}

type LookupInput = {
  readonly keys: ReadonlyMap<string, string>;
  readonly readPayload: (row: ImportRow) => PoMasterPayload | null;
};

export async function loadPoMasterLookup(ctx: CommitContext, input: LookupInput): Promise<PoMasterLookup> {
  const keys = candidateKeysByPo(ctx.rows, input);
  const candidates = ctx.tx.procurement === undefined
    ? await readByPo(ctx.tx, keys)
    : await ctx.tx.procurement.finishedImportCandidates(keys);
  const numbered = await loadNumberedOrders(ctx, input.readPayload);
  return new PoMasterIndex(ctx.tx, { candidates, numbered });
}

async function loadNumberedOrders(ctx: CommitContext, readPayload: LookupInput['readPayload']) {
  const numbered = new Map<string, EntityId | null>();
  const repo = ctx.tx.procurement;
  if (repo === undefined) return numbered;
  for (const row of ctx.rows) {
    if (row.action !== 'create') continue;
    const poNorm = readPayload(row)?.po.value?.poNorm;
    if (poNorm) numbered.set(poNorm, null);
  }
  if (numbered.size === 0) return numbered;
  for (const { poNorm, id } of await repo.finishedOrdersByNumber([...numbered.keys()])) {
    if (numbered.get(poNorm) === null) numbered.set(poNorm, id);
    else numbered.delete(poNorm);
  }
  return numbered;
}

function candidateKeysByPo(rows: readonly ImportRow[], { keys, readPayload }: LookupInput): FinishedImportCandidateKeys {
  const candidatesByPo = new Map<string | null, Set<string>>();
  for (const row of rows) {
    const key = keys.get(row.id);
    if (key === undefined || row.targetId !== null) continue;
    const payload = readPayload(row);
    if (payload === null) continue;
    const poNorm = payload.po.value?.poNorm || null;
    const candidates = setFor(candidatesByPo, poNorm);
    candidates.add(key);
    candidates.add(poMasterLegacyKey(row));
  }
  return candidatesByPo;
}

async function readByPo(tx: CommitContext['tx'], candidatesByPo: FinishedImportCandidateKeys): Promise<FinishedImportCandidate[]> {
  const candidates: FinishedImportCandidate[] = [];
  for (const [poNorm, keys] of candidatesByPo) {
    const orders = poNorm === null
      ? await tx.purchaseOrders.listNoNumber('finished')
      : (await tx.purchaseOrders.listByPoNorm(poNorm)).filter((order) => order.lane === 'finished');
    for (const order of orders) {
      const lines = await tx.orderLines.listByPurchaseOrder(order.id);
      candidates.push(...lines.filter((line) => line.candidateKey !== null && keys.has(line.candidateKey)).map((line) => ({ line, poNorm })));
    }
  }
  return candidates;
}

class PoMasterIndex implements PoMasterLookup {
  private readonly tx: CommitContext['tx'];
  private readonly numbered: Map<string, EntityId | null>;
  private readonly blanks = new Map<string | null, EntityId>();
  private readonly scopesByOrder = new Map<EntityId, Set<string | null>>();
  private readonly linesByScope = new Map<string | null, Map<string, OrderLine | 'ambiguous'>>();

  constructor(tx: CommitContext['tx'], { candidates, numbered }: {
    readonly candidates: readonly FinishedImportCandidate[];
    readonly numbered: Map<string, EntityId | null>;
  }) {
    this.tx = tx;
    this.numbered = numbered;
    for (const { poNorm, line } of candidates) this.rememberCandidate(poNorm, line);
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

  needsBlankLookup(payload: PoMasterPayload): boolean {
    return !payload.po.value?.poNorm && !this.blanks.has(payload.supplierRaw.value);
  }

  async orderId(payload: PoMasterPayload): Promise<EntityId | undefined> {
    const poNorm = payload.po.value?.poNorm;
    const supplierRaw = payload.supplierRaw.value;
    const cached = poNorm ? this.numbered.get(poNorm) : this.blanks.get(supplierRaw);
    if (cached !== undefined) return cached ?? undefined;
    const found = poNorm
      ? (await this.tx.purchaseOrders.listByPoNorm(poNorm)).find((order) => order.lane === 'finished')?.id
      : await this.orderWithoutNumber(supplierRaw);
    if (found !== undefined) this.rememberOrder(payload, found);
    return found;
  }

  rememberOrder(payload: PoMasterPayload, id: EntityId): void {
    const poNorm = payload.po.value?.poNorm;
    if (poNorm) this.numbered.set(poNorm, id);
    else this.blanks.set(payload.supplierRaw.value, id);
  }

  rememberLine(line: OrderLine, poNorm?: string | null): void {
    if (poNorm !== undefined) setFor(this.scopesByOrder, line.purchaseOrderId).add(poNorm || null);
    for (const scope of this.scopesByOrder.get(line.purchaseOrderId) ?? []) this.rememberCandidate(scope, line);
  }

  private async orderWithoutNumber(supplierRaw: string | null): Promise<EntityId | undefined> {
    if (this.tx.procurement !== undefined) return this.tx.procurement.finishedOrderWithoutNumber(supplierRaw);
    return (await this.tx.purchaseOrders.listNoNumber('finished')).find((order) => order.supplierRaw === supplierRaw)?.id;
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

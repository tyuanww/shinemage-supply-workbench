import { entityId, isNotProvided, normalizeText, type EntityId, type PartyAlias } from '@sw/domain';
import type { CommitContext } from './context.js';

type Observation = { readonly rawName: string; readonly rowCount: number };

export class PoMasterSuppliers {
  private readonly names = new Map<string, Observation>();
  private readonly aliases = new Map<string, PartyAlias | null>();
  private readonly ctx: CommitContext;

  constructor(ctx: CommitContext) {
    this.ctx = ctx;
  }

  async preload(rawNames: readonly (string | null)[]): Promise<void> {
    const missing = new Set<string>();
    for (const rawName of rawNames) {
      const normName = supplierNormName(rawName);
      if (normName !== null && !this.aliases.has(normName)) missing.add(normName);
    }
    if (missing.size === 0) return;
    const found = await this.ctx.tx.aliases.listByNormNames([...missing]);
    for (const normName of missing) this.aliases.set(normName, null);
    for (const alias of found) this.aliases.set(alias.normName, alias);
  }

  observe(rawName: string | null): void {
    const normName = supplierNormName(rawName);
    if (rawName === null || normName === null) return;
    const current = this.names.get(normName);
    this.names.set(normName, current === undefined ? { rawName, rowCount: 1 } : { ...current, rowCount: current.rowCount + 1 });
  }

  approvedPartyId(rawName: string | null): EntityId | null {
    const normName = supplierNormName(rawName);
    if (normName === null) return null;
    const alias = this.loadedAlias(normName);
    return alias?.status === 'approved' ? alias.partyId : null;
  }

  async saveObservations(): Promise<void> {
    if (this.names.size === 0) return;
    const observations = Array.from(this.names, ([normName, observation]) => this.observedAlias(normName, observation));
    await this.ctx.tx.aliases.saveObservations(observations);
  }

  private observedAlias(normName: string, { rawName, rowCount }: Observation): PartyAlias {
    const existing = this.loadedAlias(normName);
    const { at, batch } = this.ctx;
    if (existing === null) {
      return {
        id: entityId(`alias:${normName}`),
        createdAt: at,
        updatedAt: at,
        rawName,
        normName,
        partyId: null,
        status: 'pending',
        firstSeenImportBatchId: batch.id,
        seenCount: rowCount,
        seenBatchCount: 1,
        reviewedBy: null,
        reviewedAt: null,
      };
    }
    return {
      ...existing,
      ...(existing.status === 'pending' ? { rawName, firstSeenImportBatchId: existing.firstSeenImportBatchId ?? batch.id } : {}),
      seenCount: existing.seenCount + rowCount,
      seenBatchCount: existing.seenBatchCount === undefined ? 1 : existing.seenBatchCount + 1,
      updatedAt: at,
    };
  }

  private loadedAlias(normName: string): PartyAlias | null {
    const alias = this.aliases.get(normName);
    if (alias === undefined) throw new Error('采购供应商别名尚未加载');
    return alias;
  }
}

function supplierNormName(rawName: string | null): string | null {
  return rawName === null || isNotProvided(rawName) ? null : normalizeText(rawName);
}

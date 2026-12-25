import { StateConflictError } from '@sw/application/errors';
import type { CodeLink, ItemCode, ItemName, PartyAlias } from '@sw/domain';
import type { NameDecision } from '../../../application/src/ports/item-name-repository.js';
import type { PartyAliasRepository } from '../../../application/src/ports/party-alias-repository.js';
import type { MemoryBox } from './box.js';
import { idRepository } from './repository.js';

export function aliasRepository(box: MemoryBox): PartyAliasRepository {
  const repo = idRepository(() => box.current.aliases, '别名');
  return {
    ...repo,
    lock: repo.get,
    async listByNormNames(normNames) {
      if (normNames.length === 0) return [];
      const names = new Set(normNames);
      return [...box.current.aliases.values()].filter((alias) => names.has(alias.normName));
    },
    save: (alias) => repo.save({ ...alias, seenBatchCount: alias.seenBatchCount ?? 0 }),
    async saveObservations(aliases) {
      if (aliases.length === 0) return;
      const stored = box.current.aliases;
      const byName = new Map([...stored.values()].map((alias) => [alias.normName, alias]));
      for (const alias of aliases) {
        const current = byName.get(alias.normName);
        const seenBatchCount = alias.seenBatchCount ?? 0;
        if (current === undefined) {
          if (stored.has(alias.id)) throw new StateConflictError('party_alias_id');
          stored.set(alias.id, { ...alias, seenBatchCount });
        } else {
          stored.set(current.id, {
            ...current,
            ...(current.status === 'pending' ? {
              rawName: alias.rawName,
              firstSeenImportBatchId: current.firstSeenImportBatchId ?? alias.firstSeenImportBatchId,
            } : {}),
            seenCount: alias.seenCount,
            seenBatchCount,
            updatedAt: alias.updatedAt,
          });
        }
      }
    },
  };
}

export function itemCodeRepository(box: MemoryBox) {
  const repo = idRepository(() => box.current.itemCodes, '编码');
  return {
    ...repo,
    lock: repo.get,
    async lockMany(ids: readonly string[]) {
      return [...new Set(ids)].sort().flatMap((id) => {
        const code = box.current.itemCodes.get(id);
        return code === undefined ? [] : [code];
      });
    },
    async insertIfAbsent(code: ItemCode) {
      const existing = [...box.current.itemCodes.values()].find((row) => row.codeType === code.codeType && row.codeNorm === code.codeNorm);
      if (existing !== undefined) return existing.id;
      if (box.current.itemCodes.has(code.id)) throw new StateConflictError('编码标识已被其他编码占用');
      await repo.save(code);
      return code.id;
    },
    async listByNorm(codeNorm: string) {
      return [...box.current.itemCodes.values()].filter((row) => row.codeNorm === codeNorm);
    },
  };
}

export function codeLinkRepository(box: MemoryBox) {
  const repo = idRepository(() => box.current.codeLinks, '编码对照');
  return {
    ...repo,
    async save(link: CodeLink) {
      const current = box.current.codeLinks.get(link.id);
      if (link.status === 'pending' && current !== undefined && current.status !== 'pending') return;
      await repo.save(link);
    },
    async listApproved() {
      return [...box.current.codeLinks.values()].filter((row) => row.status === 'approved');
    },
  };
}

export function itemNameRepository(box: MemoryBox) {
  return {
    async listByItem(itemId: string) {
      return [...box.current.itemNames.values()].filter((row) => row.itemId === itemId);
    },
    async save(name: ItemName) {
      box.current.itemNames.set(`${name.itemId}:${name.nameNorm}`, name);
    },
    async decision(itemId: string): Promise<NameDecision> {
      return box.current.nameDecisions.get(itemId) ?? 'undecided';
    },
    async saveDecision(itemId: string, mode: Exclude<NameDecision, 'undecided'>) {
      box.current.nameDecisions.set(itemId, mode);
    },
  };
}

export type { CodeLink, ItemCode, PartyAlias };

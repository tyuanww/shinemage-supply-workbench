import { eq, inArray, sql } from 'drizzle-orm';
import { NotFoundError, StateConflictError } from '@sw/application/errors';
import type { Party, PartyAlias } from '@sw/domain';
import type { PartyAliasRepository } from '../../../application/src/ports/party-alias-repository.js';
import type { PartyRepository } from '../../../application/src/ports/party-repository.js';
import type { AppDatabase } from '../client.js';
import { parties, partyAliases } from '../schema/platform.js';
import { entityId, entityIdOrNull } from '../mappers/id.js';
import { instant, instantOrNull } from '../mappers/time.js';
import { importInsertChunks } from './import-write-chunks.js';
import { violatesUnique } from './unique-violation.js';

export function partyRepository(db: AppDatabase): PartyRepository {
  return {
    async get(id) {
      const found = await findParty(db, id);
      if (found === undefined) throw new NotFoundError('主体', id);
      return found;
    },
    find: (id) => findParty(db, id),
    async save(entity) {
      await db.insert(parties).values(entity).onConflictDoUpdate({ target: parties.id, set: entity });
    },
  };
}

async function findParty(db: AppDatabase, id: string): Promise<Party | undefined> {
  const row = (await db.select().from(parties).where(eq(parties.id, id)))[0];
  return row === undefined ? undefined : { ...row, id: entityId(row.id), createdAt: instant(row.createdAt), updatedAt: instant(row.updatedAt) };
}

export function aliasRepository(db: AppDatabase): PartyAliasRepository {
  return {
    async get(id) {
      const found = await findAlias(db, id);
      if (found === undefined) throw new NotFoundError('别名', id);
      return found;
    },
    async lock(id) {
      const [row] = await db.select().from(partyAliases).where(eq(partyAliases.id, id)).for('update');
      if (row === undefined) throw new NotFoundError('别名', id);
      return aliasOfRow(row);
    },
    find: (id) => findAlias(db, id),
    async listByNormNames(normNames) {
      const aliases: PartyAlias[] = [];
      for (const names of importInsertChunks([...new Set(normNames)])) {
        const rows = await db.select().from(partyAliases).where(inArray(partyAliases.normName, names));
        aliases.push(...rows.map(aliasOfRow));
      }
      return aliases;
    },
    async save(entity) {
      const row = aliasRow(entity);
      await db.insert(partyAliases).values(row).onConflictDoUpdate({ target: partyAliases.id, set: row });
    },
    saveObservations: (aliases) => saveAliasObservations(db, aliases),
  };
}

async function saveAliasObservations(db: AppDatabase, aliases: readonly PartyAlias[]): Promise<void> {
  const reviewed = sql`${partyAliases.status} in ('approved', 'rejected')`;
  try {
    for (const chunk of importInsertChunks(aliases)) {
      await db.insert(partyAliases).values(chunk.map(aliasRow)).onConflictDoUpdate({
        target: partyAliases.normName,
        set: {
          status: sql`case when ${reviewed} then ${partyAliases.status} else 'pending' end`,
          rawName: sql`case when ${reviewed} then ${partyAliases.rawName} else excluded.raw_name end`,
          firstSeenImportBatchId: sql`case when ${reviewed} then ${partyAliases.firstSeenImportBatchId}
            else coalesce(${partyAliases.firstSeenImportBatchId}, excluded.first_seen_import_batch_id) end`,
          seenCount: sql`excluded.seen_count`,
          seenBatchCount: sql`excluded.seen_batch_count`,
          updatedAt: sql`excluded.updated_at`,
        },
      });
    }
  } catch (error) {
    if (violatesUnique(error, 'party_aliases_pkey')) throw new StateConflictError('party_alias_id');
    throw error;
  }
}

function aliasRow(alias: PartyAlias) {
  const seenBatchCount = alias.seenBatchCount === undefined ? 0 : alias.seenBatchCount;
  return { ...alias, seenBatchCount };
}

async function findAlias(db: AppDatabase, id: string): Promise<PartyAlias | undefined> {
  const [row] = await db.select().from(partyAliases).where(eq(partyAliases.id, id));
  return row === undefined ? undefined : aliasOfRow(row);
}

function aliasOfRow(row: typeof partyAliases.$inferSelect): PartyAlias {
  return { ...row, id: entityId(row.id), partyId: entityIdOrNull(row.partyId), firstSeenImportBatchId: entityIdOrNull(row.firstSeenImportBatchId), reviewedBy: entityIdOrNull(row.reviewedBy), status: row.status === 'approved' || row.status === 'rejected' ? row.status : 'pending', createdAt: instant(row.createdAt), updatedAt: instant(row.updatedAt), reviewedAt: instantOrNull(row.reviewedAt) };
}

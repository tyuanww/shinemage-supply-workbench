import { createHash, randomUUID } from 'node:crypto';
import { and, eq, isNull } from 'drizzle-orm';
import { StateConflictError } from '@sw/application/errors';
import type { UnitOfWork } from '../../../application/src/ports/unit-of-work.js';
import type { AppDatabase } from '../client.js';
import { requireDatabase } from '../require-database.js';
import { createUnitOfWork, type StoreBuilder } from '../unit-of-work.js';
import { commandIdempotency } from '../schema/platform.js';

export type DurableMutationResult = { readonly importBatchId: string };
export type DurableMutationClaim =
  | { readonly kind: 'claimed'; readonly id: string }
  | { readonly kind: 'replay'; readonly result: DurableMutationResult }
  | { readonly kind: 'busy' }
  | { readonly kind: 'payload_conflict' };

export async function claimCommand(input: { readonly db: AppDatabase; readonly actorId: string; readonly route: string; readonly resourceId: string; readonly key: string; readonly payload: unknown; readonly at: string }): Promise<DurableMutationClaim> {
  const payloadHash = hashPayload(input.payload);
  const id = randomUUID();
  const inserted = await input.db.insert(commandIdempotency).values({
    id,
    actorId: input.actorId,
    route: input.route,
    resourceId: input.resourceId,
    idempotencyKey: input.key,
    payloadHash,
    result: null,
    claimedAt: input.at,
    completedAt: null,
  }).onConflictDoNothing().returning();
  if (inserted.length === 1) return { kind: 'claimed', id };
  const existing = (await input.db.select().from(commandIdempotency).where(commandScope(input)))[0];
  if (existing === undefined) return { kind: 'busy' };
  if (existing.payloadHash !== payloadHash) return { kind: 'payload_conflict' };
  const replay = mutationResultOf(existing.result);
  if (replay !== undefined) return { kind: 'replay', result: replay };
  if (isStaleClaim(existing.claimedAt, input.at)) {
    const reclaimed = await input.db.update(commandIdempotency)
      .set({ id, claimedAt: input.at })
      .where(pendingClaim(existing.id))
      .returning();
    if (reclaimed.length === 1) return { kind: 'claimed', id };
  }
  return { kind: 'busy' };
}

function commandScope(input: { readonly actorId: string; readonly route: string; readonly resourceId: string; readonly key: string }) {
  return and(eq(commandIdempotency.actorId, input.actorId), eq(commandIdempotency.route, input.route),
    eq(commandIdempotency.resourceId, input.resourceId), eq(commandIdempotency.idempotencyKey, input.key));
}

function pendingClaim(id: string) {
  return and(eq(commandIdempotency.id, id), isNull(commandIdempotency.completedAt));
}

export async function lockCommand(db: AppDatabase, id: string): Promise<void> {
  const rows = await db.select({ id: commandIdempotency.id }).from(commandIdempotency).where(pendingClaim(id)).for('update');
  if (rows.length !== 1) throw new StateConflictError('idempotency claim lost');
}

export async function completeCommand(input: { readonly db: AppDatabase; readonly id: string; readonly result: DurableMutationResult; readonly at: string }): Promise<void> {
  const rows = await input.db.update(commandIdempotency).set({ result: input.result, completedAt: input.at })
    .where(pendingClaim(input.id)).returning();
  if (rows.length !== 1) throw new StateConflictError('idempotency claim lost');
}

export async function releaseCommand(db: AppDatabase, id: string): Promise<void> {
  await db.delete(commandIdempotency).where(pendingClaim(id));
}

export function importCommandUnitOfWork<TStores extends object>(input: {
  readonly db: AppDatabase;
  readonly uow: UnitOfWork<TStores>;
  readonly stores: StoreBuilder<TStores>;
  readonly now: () => string;
}, { claimId, result }: { readonly claimId?: string | undefined; readonly result: DurableMutationResult }): UnitOfWork<TStores> {
  if (claimId === undefined) return input.uow;
  return createUnitOfWork({
    transaction: (run) => input.db.transaction(async (tx) => {
      const scoped = requireDatabase(tx);
      await lockCommand(scoped, claimId);
      const value = await run(tx);
      await completeCommand({ db: scoped, id: claimId, result, at: input.now() });
      return value;
    }),
  }, input.stores);
}

function hashPayload(value: unknown): string {
  const serialized = typeof value === 'string' ? value : JSON.stringify(value) ?? 'undefined';
  return createHash('sha256').update(serialized).digest('hex');
}

function mutationResultOf(value: unknown): DurableMutationResult | undefined {
  if (typeof value !== 'object' || value === null || !('importBatchId' in value) || typeof value.importBatchId !== 'string') return undefined;
  return { importBatchId: value.importBatchId };
}

function isStaleClaim(claimedAt: string, now: string): boolean {
  const claimed = Date.parse(claimedAt);
  const current = Date.parse(now);
  return Number.isFinite(claimed) && Number.isFinite(current) && current - claimed > 15 * 60 * 1000;
}

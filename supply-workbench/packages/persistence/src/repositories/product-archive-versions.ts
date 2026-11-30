import { and, desc, eq, lt, sql } from 'drizzle-orm';
import type { ProductVersionChange } from '../../../application/src/ports/product-repository.js';
import type { ProductVersionRepository } from '../../../application/src/ports/product-version-repository.js';
import type { AppDatabase } from '../client.js';
import { instant } from '../mappers/time.js';
import { productArchiveVersions as versions, productWorkbookImports as workbooks } from '../schema/archive.js';

const PAGE_SIZE = 25;
const summary = { version: versions.version, createdAt: versions.createdAt, actorName: versions.actorName, source: versions.source, restoredFrom: versions.restoredFrom };

export function productVersionRepository(db: AppDatabase): ProductVersionRepository {
  return {
    async list({ productId, before }) {
      const rows = await db.select(summary).from(versions)
        .where(and(eq(versions.productId, productId), before === undefined ? undefined : lt(versions.version, before)))
        .orderBy(desc(versions.version)).limit(PAGE_SIZE + 1);
      const items = rows.slice(0, PAGE_SIZE).map((row) => ({ ...row, createdAt: instant(row.createdAt) }));
      return { items, nextBefore: rows.length > PAGE_SIZE ? items.at(-1)?.version ?? null : null };
    },
    async find({ productId, version, workbookReaderId }) {
      const scope = workbookReaderId === undefined ? sql`false` : and(
        eq(workbooks.id, versions.workbookReceiptId),
        eq(workbooks.createdBy, workbookReaderId),
        sql`${workbooks.session} #>> '{preview,status}' = 'committed'`,
      );
      const [row] = await db.select({ ...summary, snapshot: versions.snapshot, receiptId: workbooks.id, anchor: workbooks.anchorId })
        .from(versions).leftJoin(workbooks, scope)
        .where(and(eq(versions.productId, productId), eq(versions.version, version))).limit(1);
      if (row === undefined) return undefined;
      const { receiptId, anchor, ...versionDetail } = row;
      const workbookReceipt = receiptId === null ? {} : { workbookReceipt: { id: receiptId, anchorProductId: anchor } };
      return { ...versionDetail, ...workbookReceipt, createdAt: instant(row.createdAt) };
    },
    async latestVersion(productId) {
      const [row] = await db.select({ version: versions.version }).from(versions)
        .where(eq(versions.productId, productId)).orderBy(desc(versions.version)).limit(1);
      return row?.version;
    },
    stampChange: (change) => stampProductVersionChange(db, change),
  };
}

export async function stampProductVersionChange(db: AppDatabase, { actor, at, ...change }: ProductVersionChange): Promise<void> {
  const context = JSON.stringify({ ...change, at, actorId: actor.id, actorName: actor.name });
  await db.execute(sql`select set_config('shinemage.product_archive_version', ${context}, true)`);
}

import { readSnapshot } from '../read-snapshot.js';
import { TEMPLATE_IDS, TEMPLATE_ID_LABELS, type TemplateId } from '@sw/domain';
import { and, desc, eq, gte, lte, sql } from 'drizzle-orm';
import type { AuditQueries } from '../../../../application/src/ports/audit-queries.js';
import type { FreshnessQueries } from '../../../../application/src/ports/freshness-queries.js';
import type { AuditEntryView } from '../../../../application/src/platform/views.js';
import type { AppDatabase } from '../../client.js';
import { instant, instantOrNull } from '../../mappers/time.js';
import { importBatches } from '../../schema/archive.js';
import { isPublishedImportBatch } from '../imports/applied-source.js';
import { auditLog, storedFiles } from '../../schema/platform.js';

const DEFAULT_PAGE = 1;
const DEFAULT_PAGE_SIZE = 50;

export function auditQueries(db: AppDatabase): AuditQueries {
  return {
    async list(query) {
      const page = query.page ?? DEFAULT_PAGE;
      const pageSize = query.pageSize ?? DEFAULT_PAGE_SIZE;
      const where = filters(query);
      return readSnapshot(db, async (read) => {
        const rows = await read.select().from(auditLog).where(where).orderBy(desc(auditLog.at), desc(auditLog.id))
          .limit(pageSize).offset((page - 1) * pageSize);
        const total = await read.$count(auditLog, where);
        return { items: rows.map(toEntry), page: { page, pageSize, total } };
      });
    },
  };
}

export function freshnessQueries(db: AppDatabase): FreshnessQueries {
  return {
    async load() {
      const { template, factoryPartyId, committedAt, fileMeta } = importBatches;
      const rows = await db.selectDistinctOn([template, factoryPartyId], {
        template, factoryPartyId, committedAt, uploadedAt: storedFiles.createdAt,
        modified: sql<unknown>`${fileMeta} -> 'coreXmlModifiedAt'`,
      }).from(importBatches).leftJoin(storedFiles, eq(storedFiles.id, importBatches.fileId))
        .where(isPublishedImportBatch())
        .orderBy(template, factoryPartyId, sql`${committedAt} desc nulls last`, desc(importBatches.id));
      const sources = rows.map((row) => {
        const id = templateOf(row.template);
        return {
          template: id, factoryPartyId: row.factoryPartyId, label: TEMPLATE_ID_LABELS[id],
          lastCommittedAt: instantOrNull(row.committedAt), fileModifiedAt: modifiedAt({ coreXmlModifiedAt: row.modified }),
        };
      });
      const uploaded = rows.find((row) => row.template === 'po-master-v1' && row.factoryPartyId === null)?.uploadedAt;
      return { sources, ...(uploaded ? { procurementUploadedAt: instant(uploaded) } : {}) };
    },
  };
}

function filters(query: { readonly entity?: string; readonly entityId?: string; readonly actorUserId?: string; readonly from?: string; readonly to?: string }) {
  const parts = [
    query.entity === undefined ? undefined : eq(auditLog.entity, query.entity),
    query.entityId === undefined ? undefined : eq(auditLog.entityId, query.entityId),
    query.actorUserId === undefined ? undefined : eq(auditLog.actorUserId, query.actorUserId),
    query.from === undefined ? undefined : gte(sql`(${auditLog.at})::date`, query.from),
    query.to === undefined ? undefined : lte(sql`(${auditLog.at})::date`, query.to),
  ].filter((part) => part !== undefined);
  return parts.length === 0 ? undefined : and(...parts);
}

function toEntry(row: typeof auditLog.$inferSelect): AuditEntryView {
  return { ...row, at: instant(row.at) };
}

function templateOf(value: string): TemplateId {
  for (const id of TEMPLATE_IDS) {
    if (id === value) return id;
  }
  throw new Error(`未知导入模板 ${value}`);
}

export function modifiedAt(value: unknown): string | null {
  if (typeof value !== 'object' || value === null || !('coreXmlModifiedAt' in value)) return null;
  return typeof value.coreXmlModifiedAt === 'string' ? value.coreXmlModifiedAt : null;
}

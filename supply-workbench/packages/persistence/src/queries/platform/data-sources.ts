import { factoryReportDayOf, importCoverageOf } from '@sw/domain';
import { and, desc, eq, inArray, isNotNull } from 'drizzle-orm';
import type { DataSourcePublication, ListDataSourcesDeps } from '@sw/application';
import type { AppDatabase } from '../../client.js';
import { instant } from '../../mappers/time.js';
import { importBatches } from '../../schema/archive.js';
import { parties } from '../../schema/platform.js';
import { isPublishedImportBatch } from '../imports/applied-source.js';

export function latestDataSourcePublications(db: AppDatabase): ListDataSourcesDeps['latestPublications'] {
  return async (templates) => {
    const rows = await db.selectDistinctOn([importBatches.template], {
      template: importBatches.template,
      batchId: importBatches.id,
      committedAt: importBatches.committedAt,
      coverage: importBatches.coverage,
      factoryName: parties.displayName,
      fileMeta: importBatches.fileMeta,
    }).from(importBatches)
      .leftJoin(parties, eq(importBatches.factoryPartyId, parties.id))
      .where(and(inArray(importBatches.template, templates), isPublishedImportBatch(), isNotNull(importBatches.committedAt)))
      .orderBy(importBatches.template, desc(importBatches.committedAt), desc(importBatches.id));
    const latest = new Map<string, DataSourcePublication>();
    for (const { template, batchId, committedAt, coverage, factoryName, fileMeta } of rows) {
      if (committedAt === null) continue;
      const reportDay = template === 'factory-progress-v1' ? factoryReportDayOf(fileMeta) : null;
      latest.set(template, {
        batchId, committedAt: instant(committedAt), coverage: importCoverageOf(coverage), factoryName,
        ...(reportDay === null ? {} : { reportDay }),
      });
    }
    return latest;
  };
}

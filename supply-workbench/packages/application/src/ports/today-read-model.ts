import type { LocalDate } from '@sw/domain';
import type { PendingBatchSource, TodayCatalog } from '../today/views.js';

export interface UncommittedImport {
  readonly id: string;
  readonly createdBy: string;
  readonly createdAt: string;
}

export interface ReviewQueueCounts {
  readonly aliases: number;
  readonly codes: number;
  readonly links: number;
  readonly multiName: number;
}

export type TodayCatalogScope =
  | { readonly kind: 'all' }
  | { readonly kind: 'mine' | 'inbox' | 'personal'; readonly actorId: string };

export interface TodayReadModel {
  loadCatalog(asOf: LocalDate, scope: TodayCatalogScope): Promise<TodayCatalog>;
  loadPendingBatch(buyerId: string | null): Promise<readonly PendingBatchSource[]>;
  loadReviewCounts(): Promise<ReviewQueueCounts>;
  /** 这个用户上传、状态仍是 parsed 的导入。 */
  loadUncommittedImports(actorId: string): Promise<readonly UncommittedImport[]>;
}

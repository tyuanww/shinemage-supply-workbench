import type { LocalDate } from '@sw/domain';
import type { PendingBatchSource, TodayCatalog, TodoBatchView } from '../today/views.js';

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

export interface TodayCatalogScope {
  readonly kind: 'all' | 'mine' | 'inbox' | 'personal';
  readonly actorId: string;
}

export type TodayFollowUps = Pick<TodoBatchView, 'latestFollowUp' | 'latestPromise'>;

export interface TodaySnapshot {
  readonly catalog: TodayCatalog;
  readonly candidates: readonly PendingBatchSource[] | undefined;
  readonly reviewCounts: ReviewQueueCounts;
  readonly uncommittedImports: readonly UncommittedImport[];
  loadFollowUps(batchIds: readonly string[]): Promise<ReadonlyMap<string, TodayFollowUps>>;
}

export interface TodayReadModel {
  withSnapshot<T>(input: {
    readonly today: LocalDate;
    readonly scope: TodayCatalogScope;
    readonly includeReview: boolean;
    readonly pendingBuyerId?: string | null;
  }, read: (snapshot: TodaySnapshot) => T | Promise<T>): Promise<T>;
}

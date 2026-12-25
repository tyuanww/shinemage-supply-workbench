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

export interface TodayCatalogScope {
  readonly kind: 'all' | 'mine' | 'inbox' | 'personal';
  readonly actorId: string;
}

export interface TodaySnapshot {
  readonly catalog: TodayCatalog;
  readonly candidates: readonly PendingBatchSource[] | undefined;
  readonly reviewCounts: ReviewQueueCounts;
  readonly uncommittedImports: readonly UncommittedImport[];
}

export interface TodayReadModel {
  load(input: {
    readonly today: LocalDate;
    readonly scope: TodayCatalogScope;
    readonly includeReview: boolean;
    readonly pendingBuyerId?: string | null;
  }): Promise<TodaySnapshot>;
}

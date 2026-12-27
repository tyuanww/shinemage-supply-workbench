import type { LocalDate } from '@sw/domain';
import type { PendingBatchSource, TodayCatalog, TodoBatchFacts, TodoBatchView, TodoInput } from '../today/views.js';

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

export type TodayCatalogScope = { readonly actorId: string } & (
  | { readonly kind: 'personal'; readonly buyerScope: 'mine'; readonly includeReview: false; readonly includePending: false }
  | { readonly kind: 'inbox'; readonly unassigned?: 'counts'; readonly buyerScope: 'mine'; readonly includeReview: boolean; readonly includePending: boolean }
  | { readonly kind: 'mine'; readonly buyerScope: 'mine'; readonly includeReview: boolean; readonly includePending: boolean }
  | { readonly kind: 'all'; readonly buyerScope: 'mine' | 'all'; readonly includeReview: boolean; readonly includePending: boolean }
);

export type TodayFollowUps = Pick<TodoBatchView, 'latestFollowUp' | 'latestPromise'>;

export type TodayBadgeScope = Pick<Extract<TodayCatalogScope, { kind: 'mine' | 'all' }>, 'actorId' | 'kind' | 'includeReview'>;

export interface TodaySnapshot {
  readonly catalog: TodayCatalog;
  readonly candidates: readonly PendingBatchSource[] | undefined;
  readonly reviewCounts: ReviewQueueCounts;
  readonly uncommittedImports: readonly UncommittedImport[];
  loadFollowUps(batchIds: readonly string[]): Promise<ReadonlyMap<string, TodayFollowUps>>;
}

export interface TodayReadModel {
  loadBadgeInput(input: {
    readonly today: LocalDate;
    readonly scope: TodayBadgeScope;
    readonly knownUnassignedItemLimit: number;
  }): Promise<TodoInput<TodoBatchFacts>>;
  withSnapshot<T>(input: {
    readonly today: LocalDate;
    readonly scope: TodayCatalogScope;
  }, read: (snapshot: TodaySnapshot) => T | Promise<T>): Promise<T>;
}

import { createContext, createElement, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import {
  FactoryReportRowViewSchema,
  FreshnessResponseSchema,
  ReviewCountsSchema,
  listResponseSchema,
} from '@sw/contracts';
import { can, type Role } from '@sw/domain';
import { procurementCutoff } from './model/freshness.js';
import { apiGet, apiPostEmpty } from '../../shared/api/client.js';
import { subscribeTodayBadge, todayBadgeSnapshot } from '../../shared/api/reads.js';
import type { TodayBadgeSnapshot } from '../../shared/api/today-badge-slot.js';
import type { LoadedQueueFacts, QueueFacts } from './model/shell.js';

export type ShellLoadState = {
  readonly queue: QueueFacts;
  readonly today: TodayBadgeSnapshot;
  readonly refreshReviewQueue: () => Promise<void>;
};

type ReviewQueue = { readonly queue: QueueFacts; readonly refresh: () => Promise<void> };

const ReviewQueueContext = createContext<ReviewQueue | null>(null);

export function useShellLoad(input: {
  readonly id: string;
  readonly name: string;
  readonly roles: readonly Role[];
}): ShellLoadState {
  const { id, name, roles } = input;
  const canReadReviewQueue = can(input, 'master.read');
  const badgeUserId = can(input, 'today.read') ? id : undefined;
  const subscribeBadge = useCallback((onChange: () => void) => {
    if (badgeUserId === undefined) return () => {};
    return subscribeTodayBadge(badgeUserId, onChange);
  }, [badgeUserId]);
  const badgeSnapshot = useCallback(() => todayBadgeSnapshot(badgeUserId), [badgeUserId]);
  const [queue, setQueue] = useState<QueueFacts>({ kind: 'pending' });
  const today = useSyncExternalStore(subscribeBadge, badgeSnapshot, badgeSnapshot);
  const race = useRef(createQueueRace());
  const refreshReviewQueue = useCallback(async () => {
    if (!canReadReviewQueue) return;
    const next = await commitQueue({ race: race.current, read: readQueue });
    if (next !== null) setQueue(next);
  }, [canReadReviewQueue]);
  useEffect(() => { void refreshReviewQueue(); }, [name, roles, refreshReviewQueue]);
  return { queue: canReadReviewQueue ? queue : { kind: 'unknown' }, today, refreshReviewQueue };
}

export function ReviewQueueProvider(props: ReviewQueue & { readonly children: ReactNode }): ReactNode {
  return createElement(ReviewQueueContext.Provider, { value: { queue: props.queue, refresh: props.refresh } }, props.children);
}

export function useReviewQueue(): ReviewQueue {
  const queue = useContext(ReviewQueueContext);
  if (queue === null) throw new Error('审核队列只有壳层能刷新');
  return queue;
}

export function createQueueRace(): { start(): number; isLatest(ticket: number): boolean } {
  let current = 0;
  return {
    start() {
      current += 1;
      return current;
    },
    isLatest(ticket) {
      return ticket === current;
    },
  };
}

export async function commitQueue(input: {
  readonly race: ReturnType<typeof createQueueRace>;
  readonly read: () => Promise<QueueFacts>;
}): Promise<QueueFacts | null> {
  const ticket = input.race.start();
  const next = await input.read();
  if (!input.race.isLatest(ticket)) return null;
  return next;
}

export async function endSession(): Promise<void> {
  await apiPostEmpty({ path: '/api/v1/auth/logout' });
  window.location.assign('/login');
}

export async function readQueue(): Promise<LoadedQueueFacts> {
  const [master, factoryPending] = await Promise.all([
    apiGet('/api/v1/master/review-queue/counts', ReviewCountsSchema).then(
      (counts): LoadedQueueFacts => ({ kind: 'known', ...counts }),
      (): LoadedQueueFacts => ({ kind: 'unknown' }),
    ),
    apiGet('/api/v1/factory-reports/unlinked?pageSize=1', listResponseSchema(FactoryReportRowViewSchema))
      .then(({ page }) => page.total, () => null),
  ]);
  return factoryPending === null ? master : { ...master, factoryPending };
}

export function useProcurementDate({ name, pathname }: { readonly name: string; readonly pathname: string }): string | null {
  const [date, setDate] = useState<string | null>(null);
  useEffect(() => {
    let isCurrent = true;
    void apiGet('/api/v1/meta/freshness', FreshnessResponseSchema).then((body) => {
      if (isCurrent) setDate(procurementCutoff(body.procurementUploadedAt));
    }, () => {
      if (isCurrent) setDate(null);
    });
    return () => { isCurrent = false; };
  }, [name, pathname]);
  return date;
}

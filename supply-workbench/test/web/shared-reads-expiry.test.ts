import { expect, it, vi } from 'vitest';
import { emptyReads, read, subscribeTodayBadge, todayBadgeSnapshot } from '../../apps/web/src/shared/api/reads.js';
import { clearFamily, RETAIN_MS } from '../../apps/web/src/shared/api/slots.js';

it('一个今日范围的新数据不会延长另一个范围的保留', async () => {
  vi.useFakeTimers();
  emptyReads();
  const seen: string[] = [];
  const previous = globalThis.fetch;
  globalThis.fetch = async (input) => {
    seen.push(urlOf(input));
    return json(todayOf(urlOf(input).includes('scope=all') ? 11 : 1));
  };
  try {
    await read({ name: 'today', scope: 'mine' });
    await vi.advanceTimersByTimeAsync(20_000);
    await read({ name: 'today', scope: 'all' });
    await vi.advanceTimersByTimeAsync(RETAIN_MS - 15_000);
    await read({ name: 'today', scope: 'mine' });
    await read({ name: 'today', scope: 'all' });
    expect(seen).toEqual([
      '/api/v1/today?scope=mine',
      '/api/v1/today?scope=all',
      '/api/v1/today?scope=mine',
    ]);
  } finally {
    globalThis.fetch = previous;
    emptyReads();
    vi.useRealTimers();
  }
});

it('mine 到期不会把在飞的 scope=all 再请求一次', async () => {
  vi.useFakeTimers();
  emptyReads();
  let allCalls = 0;
  let releaseAll: ((response: Response) => void) | undefined;
  const previous = globalThis.fetch;
  globalThis.fetch = (input) => {
    if (!urlOf(input).includes('scope=all')) return Promise.resolve(json(todayOf(1)));
    allCalls += 1;
    if (allCalls === 1) return new Promise((resolve) => { releaseAll = resolve; });
    return Promise.resolve(json(todayOf(9)));
  };
  try {
    const pending = read({ name: 'today', scope: 'all' });
    await read({ name: 'today', scope: 'mine' });
    await vi.advanceTimersByTimeAsync(RETAIN_MS);
    releaseAll?.(json(todayOf(4)));
    await expect(pending).resolves.toMatchObject({ counts: { overdue: 4 } });
    expect(allCalls).toBe(1);
  } finally {
    globalThis.fetch = previous;
    emptyReads();
    vi.useRealTimers();
  }
});

it('两个角标订阅共享在途请求和缓存，30 秒刷新时只有变化才通知', async () => {
  vi.useFakeTimers();
  emptyReads();
  const user = 'buyer-1';
  let urgent = 1;
  const previous = globalThis.fetch;
  const fetchBadge = vi.fn(async () => json({ scope: 'mine', urgent }));
  globalThis.fetch = fetchBadge;
  const first = vi.fn();
  const second = vi.fn();
  const later = vi.fn();
  const stop = subscribeTodayBadge(user, first);
  const stopSecond = subscribeTodayBadge(user, second);
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchBadge).toHaveBeenCalledExactlyOnceWith('/api/v1/today/badge', expect.objectContaining({ credentials: 'include' }));
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
    expect(todayBadgeSnapshot(user)).toEqual({ kind: 'ready', value: { scope: 'mine', urgent: 1 } });

    const stopCached = subscribeTodayBadge(user, later);
    expect(fetchBadge).toHaveBeenCalledTimes(1);
    expect(todayBadgeSnapshot(user)).toEqual({ kind: 'ready', value: { scope: 'mine', urgent: 1 } });
    stopCached();

    await vi.advanceTimersByTimeAsync(29_999);
    expect(fetchBadge).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchBadge).toHaveBeenCalledTimes(2);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);

    stop();
    urgent = 0;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(fetchBadge).toHaveBeenCalledTimes(3);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(2);
    expect(todayBadgeSnapshot(user)).toEqual({ kind: 'ready', value: { scope: 'mine', urgent: 0 } });
    expect(later).not.toHaveBeenCalled();
    stopSecond();

    await vi.advanceTimersByTimeAsync(30_000);
    expect(fetchBadge).toHaveBeenCalledTimes(3);
    expect(todayBadgeSnapshot(user)).toEqual({ kind: 'pending' });
  } finally {
    stop();
    stopSecond();
    globalThis.fetch = previous;
    emptyReads();
    vi.useRealTimers();
  }
});

it('角标失效后忽略旧请求的失败，刷新可恢复暂时不可用状态', async () => {
  vi.useFakeTimers();
  emptyReads();
  const user = 'buyer-1';
  let failInitial: ((response: Response) => void) | undefined;
  let calls = 0;
  const previous = globalThis.fetch;
  globalThis.fetch = () => {
    calls += 1;
    if (calls === 1) return new Promise((resolve) => { failInitial = resolve; });
    if (calls === 2) return Promise.resolve(json({ scope: 'all', urgent: '0' }));
    return Promise.resolve(json({ scope: 'all', urgent: null }));
  };
  const onChange = vi.fn();
  const stop = subscribeTodayBadge(user, onChange);
  try {
    clearFamily('today');
    await vi.advanceTimersByTimeAsync(0);
    expect(todayBadgeSnapshot(user)).toEqual({ kind: 'failed' });

    await vi.advanceTimersByTimeAsync(30_000);
    expect(todayBadgeSnapshot(user)).toEqual({ kind: 'ready', value: { scope: 'all', urgent: null } });
    failInitial?.(denied());
    await vi.advanceTimersByTimeAsync(0);
    expect(todayBadgeSnapshot(user)).toEqual({ kind: 'ready', value: { scope: 'all', urgent: null } });
    expect(onChange).toHaveBeenCalledTimes(2);
  } finally {
    stop();
    globalThis.fetch = previous;
    emptyReads();
    vi.useRealTimers();
  }
});

it.each([200, 401])('角标请求进行中退订，返回 %s 时不通知旧订阅者', async (status) => {
  vi.useFakeTimers();
  emptyReads();
  const previous = globalThis.fetch;
  globalThis.fetch = async () => status === 200 ? json({ scope: 'mine', urgent: 1 }) : denied();
  const onChange = vi.fn();
  try {
    const stop = subscribeTodayBadge('buyer-1', onChange);
    stop();
    await vi.advanceTimersByTimeAsync(0);
    expect(onChange).not.toHaveBeenCalled();
  } finally {
    globalThis.fetch = previous;
    emptyReads();
    vi.useRealTimers();
  }
});

function denied(): Response {
  return new Response(JSON.stringify({ error: { code: 'UNAUTHENTICATED', message: '服务器原文', details: null } }), {
    status: 401,
    headers: { 'content-type': 'application/json' },
  });
}

function urlOf(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
}

function todayOf(overdue: number): unknown {
  return {
    asOf: '2026-11-11',
    counts: {
      overdue,
      demand_before_confirmed: 0,
      due_today: 0,
      missing_date: 0,
      shipped_not_received: 0,
      unshipped: 0,
      fulfillment_review: 0,
      follow_up_due: 0,
      follow_up_scheduled: 0,
      note_missing: 0,
      upcoming: 0,
      exception_open: 0,
      review_pending: 0,
      import_pending: 0,
      unassigned: 0,
    },
    items: [],
    arrivalMemos: [],
    truncated: false,
  };
}

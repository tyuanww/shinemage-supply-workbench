import { expect, it, vi } from 'vitest';
import { apiPostEmpty, apiSend } from '../../apps/web/src/shared/api/client.js';
import { emptyReads, read, subscribeTodayBadge, todayBadgeSnapshot } from '../../apps/web/src/shared/api/reads.js';
import { loadToday } from '../../apps/web/src/pages/today/today-load.js';
import { pagedToday } from './today-page-fixture.js';

const ME = { id: 'buyer-1', name: '采购甲', roles: ['buyer'], devLogin: true };
const okSchema = {
  safeParse(value: unknown): { success: true; data: unknown } | { success: false } {
    return { success: true, data: value };
  },
};

it('别名通过后今日要重读', async () => {
  emptyReads();
  const seen: string[] = [];
  let todayCalls = 0;
  const previous = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = requestUrl(input);
    seen.push(url);
    if (url.startsWith('/api/v1/today')) {
      todayCalls += 1;
      return json(pagedToday(todayBody(todayCalls === 1)));
    }
    if (url.includes('/api/v1/me')) return json(ME);
    return json({ ok: true });
  };
  try {
    const first = await loadToday();
    await apiSend({ path: '/api/v1/master/aliases/alias-1/approve', method: 'POST', body: {}, schema: okSchema });
    const second = await loadToday();
    expect(first.items.map((item) => item.id)).toEqual(['review']);
    expect(second.items.map((item) => item.id)).toEqual([]);
    expect(seen.filter((url) => url.startsWith('/api/v1/today'))).toEqual([
      '/api/v1/today?scope=mine&includePending=true&inbox=today&page=1&pageSize=10',
      '/api/v1/today?scope=mine&includePending=true&inbox=today&page=1&pageSize=10',
    ]);
  } finally {
    globalThis.fetch = previous;
    emptyReads();
  }
});

it('写入后取消在途角标，旧响应晚到也不能盖住新角标', async () => {
  emptyReads();
  const badgeUrl = '/api/v1/today/badge';
  const pending: { signal: AbortSignal | null | undefined; resolve: (response: Response) => void }[] = [];
  const previous = globalThis.fetch;
  globalThis.fetch = (input, options) => {
    if (requestUrl(input) === badgeUrl) return new Promise((resolve) => { pending.push({ signal: options?.signal, resolve }); });
    return Promise.resolve(json({ ok: true }));
  };
  const user = 'buyer-1';
  const onChange = vi.fn();
  const stop = subscribeTodayBadge(user, onChange);
  try {
    await apiSend({ path: '/api/v1/follow-ups', method: 'POST', body: {}, schema: okSchema });
    const [stale, fresh] = pending;
    if (fresh === undefined || stale === undefined) throw new Error('缺少更新前后的角标请求');
    expect(stale.signal?.aborted).toBe(true);
    fresh.resolve(json({ scope: 'mine', urgent: 0 }));
    await flush();
    stale.resolve(json({ scope: 'mine', urgent: 4 }));
    await flush();
    expect(todayBadgeSnapshot(user)).toEqual({ kind: 'ready', value: { scope: 'mine', urgent: 0 } });
    expect(onChange).toHaveBeenCalledTimes(1);
  } finally {
    stop();
    globalThis.fetch = previous;
    emptyReads();
  }
});

it('退出清空角标并取消刷新，换账号重新取数', async () => {
  emptyReads();
  const badgeUrl = '/api/v1/today/badge';
  const logoutUrl = '/api/v1/auth/logout';
  const previous = globalThis.fetch;
  const seen: string[] = [];
  const pending: { signal: AbortSignal | null | undefined; resolve: (response: Response) => void }[] = [];
  globalThis.fetch = (input, options) => {
    const url = requestUrl(input);
    seen.push(url);
    if (url === badgeUrl) return new Promise((resolve) => { pending.push({ signal: options?.signal, resolve }); });
    if (url === logoutUrl) return Promise.resolve(new Response(null, { status: 204 }));
    return Promise.resolve(json({ ok: true }));
  };
  const first = 'buyer-1';
  const second = 'manager-2';
  const firstChange = vi.fn();
  const secondChange = vi.fn();
  const stop = subscribeTodayBadge(first, firstChange);
  let stopSecond: (() => void) | undefined;
  try {
    pending[0]?.resolve(json({ scope: 'mine', urgent: 8 }));
    await flush();
    expect(todayBadgeSnapshot(first)).toEqual({ kind: 'ready', value: { scope: 'mine', urgent: 8 } });
    expect(todayBadgeSnapshot(second)).toEqual({ kind: 'pending' });

    await apiSend({ path: '/api/v1/follow-ups', method: 'POST', body: {}, schema: okSchema });
    await apiPostEmpty({ path: logoutUrl });
    expect(pending[1]?.signal?.aborted).toBe(true);
    expect(todayBadgeSnapshot(first)).toEqual({ kind: 'pending' });
    pending[1]?.resolve(json({ scope: 'mine', urgent: 12 }));
    await flush();
    expect(seen).toEqual([badgeUrl, '/api/v1/follow-ups', badgeUrl, logoutUrl]);
    expect(todayBadgeSnapshot(first)).toEqual({ kind: 'pending' });

    stopSecond = subscribeTodayBadge(second, secondChange);
    pending[2]?.resolve(json({ scope: 'all', urgent: 1 }));
    await flush();
    expect(seen.at(-1)).toBe(badgeUrl);
    expect(todayBadgeSnapshot(second)).toEqual({ kind: 'ready', value: { scope: 'all', urgent: 1 } });
    expect(firstChange).toHaveBeenCalledTimes(2);
    expect(secondChange).toHaveBeenCalledTimes(1);
  } finally {
    stop();
    stopSecond?.();
    globalThis.fetch = previous;
    emptyReads();
  }
});

it.each(['请求取消', '旧响应晚到'])('退出后不会重发在途的今日读取（%s）', async (outcome) => {
  emptyReads();
  const previous = globalThis.fetch;
  const todayUrl = '/api/v1/today?scope=mine';
  const logoutUrl = '/api/v1/auth/logout';
  const seen: string[] = [];
  let release: (() => void) | undefined;
  globalThis.fetch = (input, options) => {
    const path = requestUrl(input);
    seen.push(path);
    if (path === logoutUrl) return Promise.resolve(new Response(null, { status: 204 }));
    if (seen.length !== 1) return Promise.resolve(json(agedToday(0)));
    return new Promise((resolve, reject) => {
      if (outcome === '请求取消') {
        options?.signal?.addEventListener('abort', () => reject(new DOMException('已取消', 'AbortError')), { once: true });
      }
      release = () => resolve(json(agedToday(4)));
    });
  };
  try {
    const result = read({ name: 'today', scope: 'mine' }).then(
      () => '读取完成',
      (error: unknown) => error instanceof Error ? error.name : '读取失败',
    );
    await apiPostEmpty({ path: logoutUrl });
    release?.();
    const settled = await result;
    expect(seen).toEqual([todayUrl, logoutUrl]);
    expect(settled).toBe('ReadCancelled');
  } finally {
    globalThis.fetch = previous;
    emptyReads();
  }
});

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
}

type TodayFixture = {
  readonly asOf: string;
  readonly counts: Record<string, number>;
  readonly items: readonly unknown[];
  readonly arrivalMemos: readonly unknown[];
  readonly truncated: boolean;
};

function todayBody(withReview: boolean): TodayFixture {
  const base = agedToday(0);
  return {
    ...base,
    counts: { ...base.counts, review_pending: withReview ? 1 : 0 },
    items: withReview ? [reviewItem()] : [],
  };
}

function agedToday(overdue: number): TodayFixture {
  return {
    asOf: '2026-11-03',
    arrivalMemos: [],
    counts: { ...emptyCounts(), overdue },
    items: overdue === 0 ? [] : [urgentItem()],
    truncated: false,
  };
}

function emptyCounts(): Record<string, number> {
  return {
    overdue: 0,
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
  };
}

function reviewItem(): unknown {
  return {
    id: 'review',
    subject: 'review',
    reasons: ['review_pending'],
    severity: 1,
    ownerUserId: null,
    waitingOn: { kind: 'internal', partyId: null },
    dueDate: null,
    overdueDays: null,
    refs: {},
    line: null,
    batch: null,
    waitingOnParty: null,
    exception: null,
  };
}

function urgentItem(): unknown {
  return {
    id: 'batch:b1',
    subject: 'batch',
    reasons: ['overdue'],
    severity: 3,
    ownerUserId: 'buyer-1',
    waitingOn: { kind: 'supplier', partyId: null },
    dueDate: '2026-11-01',
    overdueDays: 4,
    refs: { orderLineId: 'line-1', batchId: 'batch-1' },
    line: null,
    batch: null,
    waitingOnParty: null,
    exception: null,
  };
}

async function flush(): Promise<void> {
  await new Promise((resolve) => { setTimeout(resolve, 0); });
}

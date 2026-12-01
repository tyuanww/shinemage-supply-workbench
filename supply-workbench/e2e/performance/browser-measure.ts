import { setTimeout as delay } from 'node:timers/promises';
import type { Locator, Page, Request, Response } from '../../node_modules/.pnpm/node_modules/playwright/index.js';

export type Milestone = {
  readonly selector: string;
  readonly text?: string;
  readonly absent?: true;
};

export type Action = {
  readonly name: string;
  readonly control?: Locator;
  readonly change?: () => Promise<unknown>;
  readonly visible: readonly Milestone[];
  readonly required?: readonly (string | RegExp)[];
  readonly verify?: () => Promise<void | { readonly businessDate: string }>;
};

type Traffic = {
  readonly request: Request;
  response?: Response;
  failure?: string;
  endedAt?: number;
};

export type BrowserRequest = {
  readonly method: string;
  readonly url: string;
  readonly startedAt: number;
  readonly endedAt: number | null;
  readonly status: number | null;
  readonly failure: string | null;
  readonly requestId: string | null;
  readonly pgMs: number | null;
  readonly pgPoolMs: number | null;
  readonly failedQueries: number | null;
  readonly pendingQueries: number | null;
  readonly queryCount: number | null;
  readonly returnedRows: number | null;
};

export type Sample = {
  readonly action: string;
  readonly interaction: 'click' | 'tap' | 'select';
  readonly interactionAtUnixMs: number | null;
  readonly readableAtUnixMs: number | null;
  readonly businessDate: string | null;
  readonly clickToReadableMs: number | null;
  readonly apiHttpUnionMs: number;
  readonly httpReadUnionMs: number;
  readonly apiRequests: readonly BrowserRequest[];
  readonly files: readonly BrowserRequest[];
  readonly errors: readonly string[];
};

export type Interval = readonly [number, number];

const quietMs = 160;
const timeoutMs = 10_000;

export function intervalUnion(intervals: readonly Interval[]): number {
  let union = 0;
  let latest = -Infinity;
  for (const [start, end] of [...intervals].sort(([a], [b]) => a - b)) {
    union += Math.max(0, end - Math.max(start, latest));
    latest = Math.max(latest, end);
  }
  return union;
}

function beginTraffic(page: Page, origin: URL) {
  const traffic = new Map<Request, Traffic>();
  const exceptions: string[] = [];
  let lastEvent = Date.now();
  const requested = (request: Request) => {
    const url = new URL(request.url());
    if (url.origin !== origin.origin || !/^\/(api\/v1|files)\//u.test(url.pathname)) return;
    traffic.set(request, { request });
    lastEvent = Date.now();
  };
  const responded = (response: Response) => {
    const record = traffic.get(response.request());
    if (record !== undefined) record.response = response;
  };
  const ended = (request: Request) => {
    const record = traffic.get(request);
    if (record === undefined) return;
    record.endedAt = Date.now();
    const failure = request.failure()?.errorText;
    if (failure !== undefined) record.failure = failure;
    lastEvent = record.endedAt;
  };
  const exception = (error: Error) => { exceptions.push(error.message); };
  page.on('request', requested);
  page.on('response', responded);
  page.on('requestfinished', ended);
  page.on('requestfailed', ended);
  page.on('pageerror', exception);
  const waitForQuiet = async (since = lastEvent) => {
    const expires = Date.now() + timeoutMs;
    while (Date.now() < expires) {
      if (Date.now() - Math.max(lastEvent, since) >= quietMs && [...traffic.values()].every(record => record.endedAt !== undefined)) return;
      await delay(quietMs / 4);
    }
    throw new Error('API 或附件读取未结束');
  };
  const stop = () => {
    page.off('request', requested);
    page.off('response', responded);
    page.off('requestfinished', ended);
    page.off('requestfailed', ended);
    page.off('pageerror', exception);
  };
  return { traffic, exceptions, waitForQuiet, stop };
}

async function browserProbe(page: Page, visible: readonly Milestone[], eventType: 'click' | 'change') {
  return page.evaluateHandle(({ milestones, event, timeout }) => {
    const navigationOrigin = globalThis.performance.timeOrigin;
    let startedAt: number | null = null;
    let frame = 0;
    let timer = 0;
    let consecutive = 0;
    let missed: string | undefined;
    const dispose = () => {
      document.removeEventListener(event, mark, true);
      window.cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
    type Stamp = { click: number | null; readable: number | null; error?: string };
    const { promise: ready, resolve: complete } = Promise.withResolvers<Stamp>();
    function mark() {
      if (startedAt !== null) return;
      startedAt = navigationOrigin + globalThis.performance.now();
      frame = window.requestAnimationFrame(check);
    }
    function check() {
      missed = milestones.find(({ selector, text, absent }) => {
        const found = [...document.querySelectorAll(selector)].some(node => {
          const style = getComputedStyle(node);
          if (style.visibility !== 'visible' || node.getClientRects().length === 0) return false;
          return text === undefined || (node.textContent ?? '').replace(/\s+/gu, ' ').includes(text);
        });
        return absent ? found : !found;
      })?.selector;
      consecutive = missed === undefined ? consecutive + 1 : 0;
      if (consecutive >= 2) {
        complete({ click: startedAt, readable: navigationOrigin + globalThis.performance.now() });
        dispose();
      } else frame = window.requestAnimationFrame(check);
    }
    document.addEventListener(event, mark, { capture: true, once: true });
    timer = window.setTimeout(() => {
      complete({ click: startedAt, readable: null, error: startedAt === null ? '未观察到操作事件' : '内容未就绪 ' + (missed ?? '') });
      dispose();
    }, timeout);
    return { ready, dispose };
  }, { milestones: visible, event: eventType, timeout: timeoutMs });
}

function metric(header: string, name: string, field: 'dur' | 'desc'): number | null {
  const match = new RegExp('(?:^|,\\s*)' + name + ';' + field + '="?([0-9.]+)"?', 'u').exec(header);
  if (match?.[1] === undefined) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : null;
}

function finishTraffic(record: Traffic): BrowserRequest {
  const url = new URL(record.request.url());
  const timing = record.request.timing();
  const headers = record.response?.headers();
  const server = headers?.['server-timing'] ?? '';
  return {
    url: url.pathname + url.search,
    method: record.request.method(),
    startedAt: timing.startTime,
    endedAt: timing.responseEnd >= 0 ? timing.startTime + timing.responseEnd : record.endedAt ?? null,
    status: record.response?.status() ?? null,
    failure: record.failure ?? null,
    requestId: headers?.['x-perf-request-id'] ?? null,
    pgMs: metric(server, 'pg', 'dur'),
    pgPoolMs: metric(server, 'pg-pool', 'dur'),
    failedQueries: metric(server, 'pg-failed', 'desc'),
    pendingQueries: metric(server, 'pg-pending', 'desc'),
    queryCount: metric(server, 'pg-count', 'desc'),
    returnedRows: metric(server, 'pg-rows', 'desc'),
  };
}

export function measurePage({ page, origin, useTouch }: {
  readonly page: Page;
  readonly origin: URL;
  readonly useTouch: boolean;
}) {
  const activity = beginTraffic(page, origin);
  const run = (action: Action) => clickToReadable({ page, useTouch, activity, action });
  return { run, stop: activity.stop };
}

async function clickToReadable({ page, useTouch, activity, action }: {
  readonly page: Page;
  readonly useTouch: boolean;
  readonly activity: ReturnType<typeof beginTraffic>;
  readonly action: Action;
}): Promise<Sample> {
  const errors: string[] = [];
  let click: number | null = null;
  let readable: number | null = null;
  let businessDate: string | null = null;
  try {
    await activity.waitForQuiet();
    activity.traffic.clear();
    activity.exceptions.length = 0;
    const probe = await browserProbe(page, action.visible, action.change !== undefined ? 'change' : 'click');
    try {
      if (action.change !== undefined) await action.change();
      else if (useTouch) await action.control?.tap();
      else await action.control?.click();
      const stamp = await probe.evaluate(value => value.ready);
      ({ click, readable } = stamp);
      if (stamp.error !== undefined) errors.push(stamp.error);
      else businessDate = (await action.verify?.())?.businessDate ?? null;
    } finally {
      await probe.evaluate(value => value.dispose());
      await probe.dispose();
    }
  } catch (error: unknown) {
    errors.push(String(error));
  } finally {
    try {
      await activity.waitForQuiet(Date.now());
    } catch (error: unknown) {
      errors.push(String(error));
    }
  }
  const observed = [...activity.traffic.values()].map(finishTraffic).filter(request =>
    click === null || request.startedAt === -1 || request.startedAt >= click - 1);
  const apiRequests = observed.filter(request => request.url.startsWith('/api/v1/'));
  const files = observed.filter(request => request.url.startsWith('/files/'));
  for (const request of observed) {
    if (request.failure !== null || request.status === null || request.status >= 400) {
      errors.push(`${request.method} ${request.url} ${request.failure ?? request.status ?? '无响应'}`);
    }
  }
  for (const expected of action.required ?? []) {
    if (!apiRequests.some(request => typeof expected === 'string'
      ? request.url.split('?')[0] === expected : expected.test(request.url))) errors.push('未观察到必要读取 ' + expected);
  }
  const spans = (requests: readonly BrowserRequest[]) => requests.flatMap(({ startedAt, endedAt }): Interval[] =>
    startedAt < 0 || endedAt === null ? [] : [[startedAt, endedAt]]);
  return {
    action: action.name,
    interaction: action.change !== undefined ? 'select' : useTouch ? 'tap' : 'click',
    interactionAtUnixMs: click,
    readableAtUnixMs: readable,
    businessDate,
    clickToReadableMs: click === null || readable === null ? null : readable - click,
    apiHttpUnionMs: intervalUnion(spans(apiRequests)),
    httpReadUnionMs: intervalUnion(spans(observed)),
    apiRequests, files, errors: [...errors, ...activity.exceptions],
  };
}

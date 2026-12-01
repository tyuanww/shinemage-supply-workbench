import { AsyncLocalStorage } from 'node:async_hooks';
import { subscribe } from 'node:diagnostics_channel';
import { createWriteStream, type WriteStream } from 'node:fs';
import { Server } from 'node:net';
import { performance } from 'node:perf_hooks';
import type { FastifyInstance, FastifyRequest } from '../../apps/server/node_modules/fastify/fastify.js';
import type { Client, Pool, PoolClient } from '../../packages/persistence/node_modules/@types/pg/index.d.ts';
import { postgres, syntheticDatabase, type ProductSqlSample } from './local-postgres.ts';

type Interval = [start: number, end: number];
type RequestIdentity = { readonly id: string; readonly method: string; readonly path: string };
type QueryCounts = { queryCount: number; returnedRows: number; failedQueries: number; pendingQueries: number };
type RequestSummary = RequestIdentity & QueryCounts & {
  readonly status: number; readonly timeOriginUnixMs: number;
  readonly requestStarted: number; readonly headersReady: number;
  readonly pgMs: number; readonly pgIntervals: readonly Interval[];
  readonly poolMs: number; readonly poolIntervals: readonly Interval[];
};
type RequestContext = RequestIdentity & QueryCounts & {
  readonly started: number; readonly pgSpans: Interval[]; readonly poolSpans: Interval[];
  summary: RequestSummary | undefined;
};
type PgResult = { readonly rows: readonly unknown[] } | readonly { readonly rows: readonly unknown[] }[];
type QueryCallback = (error: Error | null, result?: PgResult) => unknown;
type QueryConfig = string | { text: string; values?: unknown[]; submit?: unknown; callback?: unknown };
type QueryArgs = [config: QueryConfig, values?: unknown[] | QueryCallback, callback?: QueryCallback];
type PoolCallback = (error: Error | undefined, client: PoolClient | undefined, done: (release?: Error | boolean) => void) => void;

syntheticDatabase();
if (process.env.AUTH_MODE !== 'dev') throw new Error('Performance instrumentation requires dev auth');

const requests = new AsyncLocalStorage<RequestContext | undefined>();
const requestTrace = traceStream('PERF_REQUEST_TRACE');
const sqlTrace = traceStream('PERF_SQL_TRACE');
const instrumentedServers = new WeakSet<Server>();

subscribe('fastify.initialization', (message) => {
  if (!isFastifyInitialization(message)) throw new Error('Unexpected Fastify initialization payload');
  const { fastify } = message;
  installFastifyHooks(fastify);
  instrumentedServers.add(fastify.server);
});

const listen = Server.prototype.listen;
Server.prototype.listen = function (this: Server, options?: unknown, ...args: unknown[]): Server {
  if (!instrumentedServers.has(this) || typeof options !== 'object' || options === null ||
      !('host' in options) || options.host !== '0.0.0.0' ||
      !('port' in options) || options.port !== Number(process.env.PORT)) {
    throw new Error('Unexpected or uninstrumented Workbench listener');
  }
  return Reflect.apply(listen, this, [{ ...options, host: '127.0.0.1' }, ...args]);
};

function isFastifyInitialization(value: unknown): value is { fastify: FastifyInstance } {
  if (typeof value !== 'object' || value === null || !('fastify' in value)) return false;
  const { fastify } = value;
  return typeof fastify === 'object' && fastify !== null && 'addHook' in fastify && typeof fastify.addHook === 'function'
    && 'server' in fastify && fastify.server instanceof Server;
}

function traceStream(variable: 'PERF_REQUEST_TRACE' | 'PERF_SQL_TRACE'): WriteStream | undefined {
  const path = process.env[variable];
  return path === undefined ? undefined : createWriteStream(path, { flags: 'wx', mode: 0o600 });
}

function writeTrace(stream: WriteStream | undefined, record: ProductSqlSample | (RequestSummary & { responseFinished: number })) {
  if (stream !== undefined) stream.write(JSON.stringify(record) + '\n');
}

function union(spans: Interval[]) {
  const intervals: Interval[] = [];
  for (const [start, end] of spans.sort(([left], [right]) => left - right)) {
    const tail = intervals.at(-1);
    if (tail === undefined || start > tail[1]) intervals.push([start, end]);
    else tail[1] = Math.max(tail[1], end);
  }
  return { intervals, ms: intervals.reduce((total, [start, end]) => total + end - start, 0) };
}

function isMeasuredRoute(path: string) {
  return path.startsWith('/api/') || path.startsWith('/files/');
}

function installFastifyHooks(app: FastifyInstance) {
  const byRequest = new WeakMap<FastifyRequest, RequestContext>();
  app.addHook('onRequest', (request, _reply, next) => {
    if (!isMeasuredRoute(request.url)) return next();
    const context: RequestContext = {
      id: String(request.id),
      method: request.method,
      path: request.url,
      started: performance.now(),
      pgSpans: [],
      poolSpans: [],
      queryCount: 0,
      returnedRows: 0,
      failedQueries: 0,
      pendingQueries: 0,
      summary: undefined,
    };
    byRequest.set(request, context);
    requests.run(context, next);
  });
  app.addHook('preHandler', (request, _reply, next) => {
    // Fastify may parse a POST body on a socket callback before resuming preHandler.
    const context = byRequest.get(request);
    if (context === undefined) return next();
    requests.run(context, next);
  });
  app.addHook('onSend', (request, reply, payload, next) => {
    const context = byRequest.get(request);
    if (context === undefined) return next(null, payload);
    const pg = union(context.pgSpans);
    const pool = union(context.poolSpans);
    context.summary = {
      id: context.id,
      method: context.method,
      path: context.path,
      status: reply.statusCode,
      timeOriginUnixMs: performance.timeOrigin,
      requestStarted: context.started,
      headersReady: performance.now(),
      pgMs: pg.ms,
      pgIntervals: pg.intervals,
      poolMs: pool.ms,
      poolIntervals: pool.intervals,
      queryCount: context.queryCount,
      returnedRows: context.returnedRows,
      failedQueries: context.failedQueries,
      pendingQueries: context.pendingQueries,
    };
    reply.header('X-Perf-Request-Id', context.id);
    reply.header('Server-Timing', [
      `pg;dur=${pg.ms.toFixed(3)}`,
      `pg-pool;dur=${pool.ms.toFixed(3)}`,
      `pg-count;desc="${context.queryCount}"`,
      `pg-rows;desc="${context.returnedRows}"`,
      `pg-failed;desc="${context.failedQueries}"`,
      `pg-pending;desc="${context.pendingQueries}"`,
    ].join(', '));
    next(null, payload);
  });
  app.addHook('onResponse', (request, _reply, next) => {
    const summary = byRequest.get(request)?.summary;
    if (summary !== undefined) writeTrace(requestTrace, { ...summary, responseFinished: performance.now() });
    next();
  });
}

const pg = postgres();
const connect = pg.Pool.prototype.connect;
Object.assign(pg.Pool.prototype, { connect: measuredConnect });

function measuredConnect(this: Pool, callback?: PoolCallback): Promise<PoolClient> | void {
  const context = activeRequest();
  const started = performance.now();
  function record() {
    if (context !== undefined) context.poolSpans.push([started, performance.now()]);
  }
  if (typeof callback === 'function') {
    return Reflect.apply(connect, this, [(...args: Parameters<PoolCallback>) => {
      record();
      // A queued checkout may be delivered by the request releasing its connection.
      return requests.run(context, callback, ...args);
    }]);
  }
  const acquired: Promise<PoolClient> = Reflect.apply(connect, this, []);
  if (context === undefined) return acquired;
  return acquired.then(
    (client) => { record(); return client; },
    (error) => { record(); throw error; },
  );
}

const query = pg.Client.prototype.query;
Object.assign(pg.Client.prototype, { query: measuredQuery });

function measuredQuery(this: Client, ...args: QueryArgs) {
  const [config, values, callback] = args;
  const callbackIndex = typeof callback === 'function' ? 2 : typeof values === 'function' ? 1 : undefined;
  const done = typeof callback === 'function' ? callback : typeof values === 'function' ? values : undefined;
  const context = activeRequest();
  if (callbackIndex !== undefined && done !== undefined) {
    args[callbackIndex] = function (this: unknown, error: Error | null, result?: PgResult) {
      if (context !== undefined) finish(error, result);
      return requests.run(context, () => Reflect.apply(done, this, arguments));
    };
  }
  if (context === undefined) return Reflect.apply(query, this, args);

  const measured = context;
  const started = performance.now();
  let settled = false;
  measured.queryCount += 1;
  measured.pendingQueries += 1;
  function finish(error: unknown, result?: PgResult) {
    if (settled) return;
    settled = true;
    measured.pgSpans.push([started, performance.now()]);
    measured.pendingQueries -= 1;
    measured.returnedRows += countRows(result);
    if (error) measured.failedQueries += 1;
    else traceProductSelect(measured, args, result);
  }

  if (typeof config === 'object' && config !== null && (typeof config.submit === 'function' || typeof config.callback === 'function')) {
    // The workbench uses string and config query calls. Refuse unmeasured custom queries.
    const error = new Error('Unexpected node-postgres query with an embedded callback');
    finish(error);
    throw error;
  }
  try {
    if (callbackIndex !== undefined) return Reflect.apply(query, this, args);
    const result: Promise<PgResult> = Reflect.apply(query, this, args);
    return result.then(
      (rows) => { finish(null, rows); return rows; },
      (error) => { finish(error); throw error; },
    );
  } catch (error) {
    finish(error);
    throw error;
  }
}

function activeRequest() {
  const context = requests.getStore();
  return context?.summary === undefined ? context : undefined;
}

function countRows(result?: PgResult) {
  if (result === undefined) return 0;
  return 'rows' in result ? result.rows.length : result.reduce((count, item) => count + item.rows.length, 0);
}

function traceProductSelect(context: RequestContext, [config, values]: QueryArgs, result?: PgResult) {
  if (sqlTrace === undefined || context.method !== 'GET' || !/^\/api\/v1\/products(?:[/?]|$)/u.test(context.path)) return;
  const text = typeof config === 'string' ? config : config.text;
  if (!/^\s*(?:select|with)\b/iu.test(text)) return;
  writeTrace(sqlTrace, {
    id: context.id,
    path: context.path,
    text,
    values: Array.isArray(values) ? values : typeof config === 'string' ? [] : config.values ?? [],
    returnedRows: countRows(result),
  });
}

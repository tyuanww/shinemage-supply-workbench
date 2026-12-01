import { AsyncLocalStorage } from 'node:async_hooks';
import { subscribe } from 'node:diagnostics_channel';
import { createWriteStream } from 'node:fs';
import { Server } from 'node:net';
import { performance } from 'node:perf_hooks';
import { postgres, syntheticDatabase } from './local-postgres.mjs';

syntheticDatabase();
if (process.env.AUTH_MODE !== 'dev') throw new Error('Performance instrumentation requires dev auth');

const requests = new AsyncLocalStorage();
const requestTrace = traceStream('PERF_REQUEST_TRACE');
const sqlTrace = traceStream('PERF_SQL_TRACE');
const instrumentedServers = new WeakSet();

subscribe('fastify.initialization', ({ fastify }) => {
  installFastifyHooks(fastify);
  instrumentedServers.add(fastify.server);
});

const listen = Server.prototype.listen;
Server.prototype.listen = function (options, ...args) {
  if (!instrumentedServers.has(this) || typeof options !== 'object' ||
      options?.host !== '0.0.0.0' || options?.port !== Number(process.env.PORT)) {
    throw new Error('Unexpected or uninstrumented Workbench listener');
  }
  return listen.call(this, { ...options, host: '127.0.0.1' }, ...args);
};

function traceStream(variable) {
  const path = process.env[variable];
  return path === undefined ? undefined : createWriteStream(path, { flags: 'wx', mode: 0o600 });
}

function writeTrace(stream, record) {
  if (stream !== undefined) stream.write(JSON.stringify(record) + '\n');
}

function union(spans) {
  const intervals = [];
  for (const [start, end] of spans.sort(([left], [right]) => left - right)) {
    const tail = intervals.at(-1);
    if (tail === undefined || start > tail[1]) intervals.push([start, end]);
    else tail[1] = Math.max(tail[1], end);
  }
  return { intervals, ms: intervals.reduce((total, [start, end]) => total + end - start, 0) };
}

function isMeasuredRoute(path) {
  return path.startsWith('/api/') || path.startsWith('/files/');
}

function installFastifyHooks(app) {
  const byRequest = new WeakMap();
  app.addHook('onRequest', (request, _reply, next) => {
    if (!isMeasuredRoute(request.url)) return next();
    const context = {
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
pg.Pool.prototype.connect = function (callback) {
  const context = activeRequest();
  const started = performance.now();
  function record() {
    if (context !== undefined) context.poolSpans.push([started, performance.now()]);
  }
  if (typeof callback === 'function') {
    return connect.call(this, (...args) => {
      record();
      // A queued checkout may be delivered by the request releasing its connection.
      return requests.run(context, callback, ...args);
    });
  }
  if (context === undefined) return connect.call(this);
  return connect.call(this).then(
    (client) => { record(); return client; },
    (error) => { record(); throw error; },
  );
};

const query = pg.Client.prototype.query;
pg.Client.prototype.query = function (...args) {
  const [config, values, callback] = args;
  const callbackIndex = typeof callback === 'function' ? 2 : typeof values === 'function' ? 1 : -1;
  const context = activeRequest();
  if (callbackIndex >= 0) {
    const done = args[callbackIndex];
    args[callbackIndex] = function (error, result) {
      if (context !== undefined) finish(error, result);
      return requests.run(context, () => done.apply(this, arguments));
    };
  }
  if (context === undefined) return query.apply(this, args);

  const started = performance.now();
  let settled = false;
  context.queryCount += 1;
  context.pendingQueries += 1;
  function finish(error, result) {
    if (settled) return;
    settled = true;
    context.pgSpans.push([started, performance.now()]);
    context.pendingQueries -= 1;
    context.returnedRows += countRows(result);
    if (error) context.failedQueries += 1;
    else traceProductSelect(context, args, result);
  }

  if (typeof config?.submit === 'function' || typeof config?.callback === 'function') {
    // The workbench uses string and config query calls. Refuse unmeasured custom queries.
    const error = new Error('Unexpected node-postgres query with an embedded callback');
    finish(error);
    throw error;
  }
  try {
    const result = query.apply(this, args);
    if (callbackIndex >= 0) return result;
    return result.then(
      (rows) => { finish(null, rows); return rows; },
      (error) => { finish(error); throw error; },
    );
  } catch (error) {
    finish(error);
    throw error;
  }
};

function activeRequest() {
  const context = requests.getStore();
  return context?.summary === undefined ? context : undefined;
}

function countRows(result) {
  if (result === undefined) return 0;
  if (Array.isArray(result)) return result.reduce((count, item) => count + item.rows.length, 0);
  return result.rows.length;
}

function traceProductSelect(context, [config, values], result) {
  if (sqlTrace === undefined || context.method !== 'GET' || !/^\/api\/v1\/products(?:[/?]|$)/u.test(context.path)) return;
  const text = typeof config === 'string' ? config : config.text;
  if (!/^\s*(?:select|with)\b/iu.test(text)) return;
  writeTrace(sqlTrace, {
    id: context.id,
    path: context.path,
    text,
    values: Array.isArray(values) ? values : config.values ?? [],
    returnedRows: countRows(result),
  });
}

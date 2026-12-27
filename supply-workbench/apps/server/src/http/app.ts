import { lstat, open, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import type { AuthProvider, RouteReply, RouteRequest } from '@sw/auth';
import type { SessionUser } from '@sw/contracts';
import { HttpError, errorBody } from './plugins/errors.js';
import { canRead } from './read-access.js';
import './actor.js';

export type HttpApp = FastifyInstance;

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.json': 'application/json; charset=utf-8',
};

export async function buildHttpApp(input: {
  readonly auth: AuthProvider;
  readonly register: (app: FastifyInstance) => void;
  readonly serveWebDir?: string;
  readonly acceptanceWebLabel?: boolean;
}): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  app.decorateRequest('actor', undefined);
  // eslint-disable-next-line max-params
  app.setErrorHandler((error, _req, reply) => {
    const mapped = errorBody(error);
    reply.code(mapped.status).send(mapped.body);
  });
  app.addHook('preHandler', async (req) => {
    req.actor = await input.auth.resolve(toRequest(req));
    if (req.actor !== undefined && isReadRequest(req) && !canRead(req.actor, apiPathOf(req.url))) {
      throw new HttpError({ code: 'FORBIDDEN', message: '当前角色不能读取这个资源' });
    }
  });
  input.auth.registerRoutes({
    get: (routePath, handler) => { app.get(routePath, (req, reply) => handler(toRequest(req), toReply(reply))); },
    post: (routePath, handler) => { app.post(routePath, (req, reply) => handler(toRequest(req), toReply(reply))); },
  });
  input.register(app);
  if (input.serveWebDir !== undefined) {
    mountWeb(app, { dir: input.serveWebDir, acceptanceWebLabel: input.acceptanceWebLabel ?? false });
  }
  return app;
}

function isReadRequest(req: FastifyRequest): boolean {
  return (req.method === 'GET' || req.method === 'HEAD') && req.url.startsWith('/api/v1/');
}

function apiPathOf(url: string): string {
  return url.split('?')[0] ?? '/';
}

export function requireActor(req: FastifyRequest): SessionUser {
  if (req.actor === undefined) throw new HttpError({ code: 'UNAUTHENTICATED', message: '没登录或会话过期' });
  return req.actor;
}

function toRequest(req: FastifyRequest): RouteRequest {
  const headers = Object.fromEntries(Object.entries(req.headers).flatMap(([name, value]) => {
    const normalized = header(value);
    return normalized === undefined ? [] : [[name, normalized]];
  }));
  return { headers, ip: req.ip, body: req.body, query: req.query };
}

function toReply(reply: FastifyReply): RouteReply {
  return {
    header: (name, value) => { reply.header(name, value); },
    code: (status) => { reply.code(status); return toReply(reply); },
    send: (body) => reply.send(body),
  };
}

function header(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function mountWeb(app: FastifyInstance, { dir, acceptanceWebLabel }: { readonly dir: string; readonly acceptanceWebLabel: boolean }): void {
  const root = path.resolve(dir);
  const handler = (req: FastifyRequest, reply: FastifyReply) => sendWeb({ root, req, reply, acceptanceWebLabel });
  app.get('/', handler);
  app.get('/*', handler);
}

async function sendWeb({ root, req, reply, acceptanceWebLabel }: {
  readonly root: string; readonly req: FastifyRequest; readonly reply: FastifyReply; readonly acceptanceWebLabel: boolean;
}) {
  const url = req.url.split('?')[0] ?? '/';
  if (url.startsWith('/api/') || url.startsWith('/files/')) return reply.callNotFound();
  const file = await readableFile(root, url);
  if (file === undefined || path.extname(file).toLowerCase() === '.gz') return reply.callNotFound();
  if (acceptanceWebLabel && file === path.join(root, 'index.html')) {
    const html = await readFile(file, 'utf8');
    const marked = html.replace('<head>', '<head>\n    <meta name="workbench-environment" content="acceptance" />');
    if (marked === html) throw new Error('验收站无法标注前端入口环境');
    return reply.type(mimeOf(file)).header('Cache-Control', 'no-store').send(marked);
  }
  return sendWebAsset({ root, file, req, reply });
}

async function sendWebAsset({ root, file, req, reply }: {
  readonly root: string; readonly file: string; readonly req: FastifyRequest; readonly reply: FastifyReply;
}) {
  const isFingerprinted = path.dirname(file) === path.join(root, 'assets') && /-[\w-]{8}\.(?:js|css|woff2)$/u.test(path.basename(file));
  let compressed: string | undefined;
  if (isFingerprinted && /\.(?:js|css)$/u.test(file)) {
    reply.header('Vary', 'Accept-Encoding');
    const accepted = acceptedEncodings(req.headers['accept-encoding']);
    if (accepted.gzip) compressed = await fileAt(root, `${path.relative(root, file)}.gz`);
    if (compressed === undefined && !accepted.identity) return reply.code(406).send();
  }
  const asset = await open(compressed ?? file, 'r');
  reply.type(mimeOf(file));
  reply.header('Cache-Control', isFingerprinted ? 'public, max-age=31536000, immutable' : 'no-cache');
  if (compressed !== undefined) reply.header('Content-Encoding', 'gzip');
  return reply.send(asset.createReadStream());
}

function encodingWeights(value: string | undefined) {
  const preferences = new Map<string, number>();
  for (const member of value?.split(',') ?? []) {
    const match = /^\s*(gzip|identity|\*)\s*(?:;\s*q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?)\s*)?$/iu.exec(member);
    const coding = match?.[1];
    if (coding !== undefined) preferences.set(coding.toLowerCase(), Number(match?.[2] ?? '1'));
  }
  return preferences;
}

function acceptedEncodings(value: string | undefined) {
  const preferences = encodingWeights(value);
  const wildcard = preferences.get('*');
  const gzip = preferences.get('gzip') ?? wildcard ?? 0;
  const identity = preferences.get('identity');
  return {
    gzip: gzip > 0 && gzip >= (identity ?? 0),
    identity: identity === undefined ? wildcard !== 0 : identity > 0,
  };
}

async function readableFile(root: string, url: string): Promise<string | undefined> {
  const relative = url === '/' ? 'index.html' : decode(url.slice(1));
  if (relative === undefined || safeJoin(root, relative) === undefined) return undefined;
  const direct = await fileAt(root, relative);
  if (direct !== undefined) return direct;
  if (path.extname(relative) !== '') return undefined;
  return fileAt(root, 'index.html');
}

async function fileAt(root: string, relative: string): Promise<string | undefined> {
  const file = safeJoin(root, relative);
  if (file === undefined || !await isFile(file) || !await staysInside(root, file)) return undefined;
  return file;
}

async function staysInside(root: string, file: string): Promise<boolean> {
  const realRoot = await realpath(root);
  const realFile = await realpath(file);
  return realFile === realRoot || realFile.startsWith(`${realRoot}${path.sep}`);
}

function safeJoin(root: string, relative: string): string | undefined {
  const file = path.resolve(root, relative);
  if (file !== root && !file.startsWith(`${root}${path.sep}`)) return undefined;
  return file;
}

async function isFile(file: string): Promise<boolean> {
  try {
    return (await lstat(file)).isFile();
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  }
}

function isMissing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}

function decode(value: string): string | undefined {
  try {
    return decodeURIComponent(value);
  } catch (error) {
    if (error instanceof URIError) return undefined;
    throw error;
  }
}

function mimeOf(file: string): string {
  return MIME[path.extname(file)] ?? 'application/octet-stream';
}

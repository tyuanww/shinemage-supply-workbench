import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildHttpApp, type HttpApp } from '../../apps/server/src/http/app.js';

const javascript = 'console.log("supply workbench");';
const stylesheet = 'main { display: grid; }';
const immutableCache = 'public, max-age=31536000, immutable';
let fixture: string;
let app: HttpApp;

beforeAll(async () => {
  fixture = await mkdtemp(path.join(tmpdir(), 'sw-web-static-'));
  const root = path.join(fixture, 'web');
  const assets = path.join(root, 'assets');
  await mkdir(assets, { recursive: true });
  await writeFile(path.join(root, 'index.html'), '<html><head></head><body>工作台</body></html>');
  await writeFile(path.join(assets, 'startup-CO_fBU-2.js'), javascript);
  await writeFile(path.join(assets, 'startup-CO_fBU-2.js.gz'), gzipSync(javascript));
  await writeFile(path.join(assets, 'style-AbCd1234.css'), stylesheet);
  await writeFile(path.join(assets, 'style-AbCd1234.css.gz'), gzipSync(stylesheet));
  await writeFile(path.join(assets, 'previous-AbCd1234.js'), javascript);
  await writeFile(path.join(assets, 'mutable.js'), javascript);
  await writeFile(path.join(assets, 'font-AbCd1234.woff2'), 'font data');
  await writeFile(path.join(assets, 'external-AbCd1234.js'), javascript);
  await writeFile(path.join(fixture, 'outside.gz'), gzipSync('outside web root'));
  await symlink(path.join(assets, 'startup-CO_fBU-2.js.gz'), path.join(assets, 'alias.js'));
  await symlink(path.join(fixture, 'outside.gz'), path.join(assets, 'external-AbCd1234.js.gz'));
  app = await buildHttpApp({
    auth: { mode: 'dev', registerRoutes: () => undefined, resolve: async () => undefined },
    register: () => undefined,
    serveWebDir: root,
  });
});

afterAll(async () => {
  await app?.close();
  await rm(fixture, { recursive: true });
});

it.each(['gzip', 'br, GZip ; q=0.5', 'br;q=0, *;q=0.2'])('接受 %s 时发送预压 JS', async (encoding) => {
  const result = await app.inject({ url: '/assets/startup-CO_fBU-2.js?x=1', headers: { 'accept-encoding': encoding } });
  expect(result.statusCode).toBe(200);
  expect(result.headers).toMatchObject({
    'cache-control': immutableCache,
    'content-type': 'text/javascript; charset=utf-8',
    'content-encoding': 'gzip',
    vary: 'Accept-Encoding',
  });
  expect(gunzipSync(result.rawPayload).toString('utf8')).toBe(javascript);
});

it.each([undefined, '', 'br', 'GZIP;q=0.000, *', 'identity, gzip;q=0.5', 'br, *;q=0, identity', 'gzip;q=invalid'])('接受 %s 时返回原始 JS', async (encoding) => {
  const headers = encoding === undefined ? {} : { 'accept-encoding': encoding };
  const result = await app.inject({ url: '/assets/startup-CO_fBU-2.js', headers });
  expect(result.statusCode).toBe(200);
  expect(result.headers['content-encoding']).toBeUndefined();
  expect(result.headers.vary).toBe('Accept-Encoding');
  expect(result.headers['cache-control']).toBe(immutableCache);
  expect(result.body).toBe(javascript);
});

it.each([
  ['startup-CO_fBU-2.js', 'br, *;q=0'],
  ['startup-CO_fBU-2.js', 'gzip;q=0, identity;q=0'],
  ['previous-AbCd1234.js', 'gzip, identity;q=0'],
])('没有可接受的编码时拒绝 %s (%s)', async (name, encoding) => {
  const result = await app.inject({ url: `/assets/${name}`, headers: { 'accept-encoding': encoding } });
  expect(result.statusCode).toBe(406);
  expect(result.headers.vary).toBe('Accept-Encoding');
  expect(result.headers['cache-control']).toBeUndefined();
});

it('预压 CSS 保留原 MIME 和内容', async () => {
  const result = await app.inject({ url: '/assets/style-AbCd1234.css', headers: { 'accept-encoding': 'gzip' } });
  expect(result.statusCode).toBe(200);
  expect(result.headers).toMatchObject({
    'cache-control': immutableCache,
    'content-type': 'text/css; charset=utf-8',
    'content-encoding': 'gzip',
    vary: 'Accept-Encoding',
  });
  expect(gunzipSync(result.rawPayload).toString('utf8')).toBe(stylesheet);
});

it.each(['previous-AbCd1234.js', 'external-AbCd1234.js'])('无法安全读取 %s 的预压副本时返回原文件', async (file) => {
  const result = await app.inject({ url: `/assets/${file}`, headers: { 'accept-encoding': 'gzip' } });
  expect(result.statusCode).toBe(200);
  expect(result.headers['cache-control']).toBe(immutableCache);
  expect(result.headers.vary).toBe('Accept-Encoding');
  expect(result.headers['content-encoding']).toBeUndefined();
  expect(result.body).toBe(javascript);
});

it('只对 Vite 带指纹的文件设置一年强缓存', async () => {
  const mutable = await app.inject({ url: '/assets/mutable.js' });
  const font = await app.inject({ url: '/assets/font-AbCd1234.woff2' });
  expect(mutable.statusCode).toBe(200);
  expect(mutable.headers['cache-control']).toBe('no-cache');
  expect(font.statusCode).toBe(200);
  expect(font.headers['cache-control']).toBe(immutableCache);
  expect(font.headers['content-type']).toBe('font/woff2');
  expect(font.headers.vary).toBeUndefined();
});

it.each([
  '/assets/alias.js',
  '/assets/startup-CO_fBU-2.js.gz',
  '/assets/startup-CO_fBU-2.js.GZ',
  '/assets/startup-CO_fBU-2.js%2egz',
  '/assets/startup-CO_fBU-2.js.gz%2f.',
  '/api/v1/missing',
  '/files/missing',
])('前端静态服务不公开 %s', async (url) => {
  const result = await app.inject({ url, headers: { 'accept-encoding': 'gzip' } });
  expect(result.statusCode).toBe(404);
  expect(result.headers['cache-control']).toBeUndefined();
});

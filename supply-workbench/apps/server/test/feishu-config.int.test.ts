import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { localDate, weekStart } from '@sw/domain';
import { devAuth } from '@sw/auth';
import { createDb, fileStore, migrate, seed, userDirectory } from '@sw/persistence';
import { feishuApp, loadConfig, type FeishuApp } from '../src/config.js';
import { composePlatform } from '../src/composition/platform.js';
import { composeReporting } from '../src/composition/reporting.js';
import { buildHttpApp } from '../src/http/app.js';
import { registerPlatformRoutes } from '../src/http/platform/routes.js';
import { registerReportingRoutes } from '../src/http/reporting/routes.js';
import { loginAs } from './helpers/server.js';
import { FixedClock } from '../../../packages/testkit/src/index.js';

const AT = '2026-10-12T00:00:00.000Z';
const SECRET = '0123456789abcdef0123456789abcdef';
const APP: FeishuApp = { appId: 'feishu-app', appSecret: 'feishu-secret', folderToken: 'feishu-folder' };
const APP_ENV = { FEISHU_APP_ID: APP.appId, FEISHU_APP_SECRET: APP.appSecret, FEISHU_REPORT_FOLDER_TOKEN: APP.folderToken };
const TEST_APP: FeishuApp = { appId: 'synthetic-acceptance-app', appSecret: 'synthetic-acceptance-secret', folderToken: 'synthetic-acceptance-folder' };
const TEST_ENV = {
  WORKBENCH_ACCEPTANCE_FEISHU_REPORT_APP_ID: TEST_APP.appId,
  WORKBENCH_ACCEPTANCE_FEISHU_REPORT_APP_SECRET: TEST_APP.appSecret,
  WORKBENCH_ACCEPTANCE_FEISHU_REPORT_FOLDER_TOKEN: TEST_APP.folderToken,
};

it('三项都有才算配置了飞书应用', () => {
  const present = { FEISHU_APP_ID: 'app', FEISHU_APP_SECRET: 'secret', FEISHU_REPORT_FOLDER_TOKEN: 'folder' };
  expect(feishuApp(present)).toEqual({ appId: 'app', appSecret: 'secret', folderToken: 'folder' });
  expect(feishuApp({ ...present, FEISHU_APP_ID: undefined })).toBeUndefined();
  expect(feishuApp({ ...present, FEISHU_APP_SECRET: '' })).toBeUndefined();
  expect(feishuApp({ ...present, FEISHU_REPORT_FOLDER_TOKEN: undefined })).toBeUndefined();
});

it('没配置时详情标为未配置，写入飞书是 409 且没有文档链接', async () => {
  const opened = await open();
  const cookie = await loginAs(opened.app, 'manager');
  const reportId = await createReport(opened.app, cookie);
  const detail = await opened.app.inject({ method: 'GET', url: `/api/v1/reports/weekly/${reportId}`, headers: { cookie } });
  expect(detail.statusCode).toBe(200);
  expect(detail.json().feishuConfigured).toBe(false);
  const published = await opened.app.inject({ method: 'POST', url: `/api/v1/reports/weekly/${reportId}/feishu`, headers: { cookie } });
  expect(published.statusCode).toBe(409);
  expect(published.json().error.code).toBe('FEISHU_NOT_CONFIGURED');
  expect(JSON.stringify(published.json())).not.toContain('docUrl');
  await opened.close();
});

it('三项都配置时写入返回文档链接，响应里没有密钥', async () => {
  const previous = globalThis.fetch;
  globalThis.fetch = feishuFetch;
  const opened = await open(feishuApp(reportConfig(APP_ENV)));
  try {
    const cookie = await loginAs(opened.app, 'manager');
    const reportId = await createReport(opened.app, cookie);
    const detail = await opened.app.inject({ method: 'GET', url: `/api/v1/reports/weekly/${reportId}`, headers: { cookie } });
    expect(detail.json().feishuConfigured).toBe(true);
    expect(textOf(detail.json())).not.toContain('feishu-secret');
    const published = await opened.app.inject({ method: 'POST', url: `/api/v1/reports/weekly/${reportId}/feishu`, headers: { cookie } });
    expect(published.statusCode).toBe(200);
    expect(published.json()).toEqual({ docUrl: 'https://open.feishu.cn/docx/doc-1' });
    expect(textOf(published.json())).not.toContain('feishu-secret');
    expect(textOf(published.json())).not.toContain('feishu-app');
    expect(textOf(published.json())).not.toContain('feishu-folder');
  } finally {
    globalThis.fetch = previous;
    await opened.close();
  }
});

it.each([
  { scenario: '测试站误带标准飞书发布配置', overrides: { WORKBENCH_ACCEPTANCE_LABEL: 'enabled', ...APP_ENV } },
  { scenario: '测试站目录只有空白字符', overrides: { WORKBENCH_ACCEPTANCE_LABEL: 'enabled', ...TEST_ENV, WORKBENCH_ACCEPTANCE_FEISHU_REPORT_FOLDER_TOKEN: '  ' } },
  { scenario: '缺少测试标识又混用标准和测试配置', overrides: { ...APP_ENV, ...TEST_ENV } },
])('$scenario 时管理层提交返回 409，外部调用为零', async ({ overrides }) => {
  const provider = vi.fn(feishuFetch);
  vi.stubGlobal('fetch', provider);
  const config = reportConfig(overrides);
  const opened = await open(feishuApp(config));
  try {
    const cookie = await loginAs(opened.app, 'manager');
    const reportId = await createReport(opened.app, cookie);
    const url = `/api/v1/reports/weekly/${reportId}`;
    const before = await opened.app.inject({ url, headers: { cookie } });
    const result = await opened.app.inject({ method: 'POST', url: url + '/feishu', headers: { cookie } });
    expect(result.statusCode, result.body).toBe(409);
    expect(result.json().error.code).toBe('FEISHU_NOT_CONFIGURED');
    expect(provider).not.toHaveBeenCalled();
    expect(before.json().feishuConfigured).toBe(false);
    expect((await opened.app.inject({ url, headers: { cookie } })).json()).toEqual(before.json());
  } finally {
    vi.unstubAllGlobals();
    await opened.close();
  }
});

it('测试发布环境独立，缺项或混配时关闭发布，正式环境可用完整标准配置', () => {
  const scope = { WORKBENCH_ACCEPTANCE_LABEL: 'enabled' };
  expect(feishuApp(reportConfig({ ...scope, ...TEST_ENV }))).toEqual(TEST_APP);
  expect(feishuApp(reportConfig({ ...scope, ...TEST_ENV, WORKBENCH_ACCEPTANCE_FEISHU_REPORT_APP_SECRET: '' }))).toBeUndefined();
  expect(feishuApp(reportConfig({ ...scope, ...TEST_ENV, ...APP_ENV }))).toBeUndefined();
  expect(feishuApp(reportConfig(TEST_ENV))).toBeUndefined();
  expect(feishuApp(reportConfig({ ...APP_ENV, ...TEST_ENV }))).toBeUndefined();
  expect(feishuApp(reportConfig(APP_ENV))).toEqual(APP);
});

it('测试站发布使用专用应用和目录，采购角色无法调用接收方', async () => {
  const provider = vi.fn((...request: Parameters<typeof fetch>) => feishuFetch(request[0]));
  vi.stubGlobal('fetch', provider);
  const config = reportConfig({
    WORKBENCH_ACCEPTANCE_LABEL: 'enabled', FEISHU_APP_ID: 'synthetic-login', FEISHU_APP_SECRET: 'synthetic-login-secret', ...TEST_ENV,
  });
  const opened = await open(feishuApp(config));
  try {
    const manager = await loginAs(opened.app, 'manager');
    const buyer = await loginAs(opened.app, 'buyer');
    const reportId = await createReport(opened.app, manager);
    const url = `/api/v1/reports/weekly/${reportId}`;
    const detail = await opened.app.inject({ url, headers: { cookie: manager } });
    expect(detail.json().feishuConfigured).toBe(true);
    const denied = await opened.app.inject({ method: 'POST', url: url + '/feishu', headers: { cookie: buyer } });
    expect(denied.statusCode).toBe(403);
    expect(provider).not.toHaveBeenCalled();

    const published = await opened.app.inject({ method: 'POST', url: url + '/feishu', headers: { cookie: manager } });
    expect(published.statusCode, published.body).toBe(200);
    expect(postedBody(provider.mock.calls, '/tenant_access_token/internal')).toEqual({
      app_id: TEST_APP.appId, app_secret: TEST_APP.appSecret,
    });
    expect(postedBody(provider.mock.calls, '/documents')).toMatchObject({ folder_token: TEST_APP.folderToken });
    expect(published.json()).toEqual({ docUrl: 'https://open.feishu.cn/docx/doc-1' });
    expect(published.body).not.toContain(TEST_APP.appSecret);
  } finally {
    vi.unstubAllGlobals();
    await opened.close();
  }
});

function postedBody(calls: readonly Parameters<typeof fetch>[], suffix: string): unknown {
  const request = calls.find(([input]) => String(input).endsWith(suffix));
  const body = request?.[1]?.body;
  if (typeof body !== 'string') throw new Error(`没有模拟请求 ${suffix}`);
  return JSON.parse(body);
}

function reportConfig(overrides: Record<string, string | undefined>) {
  return loadConfig({
    DATABASE_URL: 'postgres://localhost/db', AUTH_MODE: 'dev', DEV_ACCESS_CODE: 'dev-code',
    ALLOW_DEV_LOGIN: 'enabled', SESSION_SECRET: SECRET, ...overrides,
  });
}

async function createReport(app: Awaited<ReturnType<typeof open>>['app'], cookie: string): Promise<string> {
  const created = await app.inject({
    method: 'POST',
    url: '/api/v1/reports/weekly',
    headers: { cookie },
    payload: { weekStart: weekStart(localDate('2026-10-12')) },
  });
  return textField(created.json(), 'id');
}

async function open(feishu?: FeishuApp) {
  const handle = await createDb({ driver: 'pglite' });
  await migrate(handle.exec);
  await seed(handle.exec);
  const uploadDir = await mkdtemp(path.join(tmpdir(), 'sw-feishu-'));
  const files = fileStore(uploadDir);
  const reporting = composeReporting({
    db: handle.db,
    files,
    timeZone: 'Asia/Shanghai',
    secret: SECRET,
    clock: new FixedClock(AT),
    ...(feishu === undefined ? {} : { feishu }),
  });
  const platform = composePlatform({
    db: handle.db,
    timeZone: 'Asia/Shanghai',
    weeklyCron: null,
    files,
    health: async () => ({ ok: true, db: 'up' as const, migration: 'test' }),
  });
  const app = await buildHttpApp({
    auth: devAuth({ directory: userDirectory(handle.db), accessCode: 'dev-code', secret: SECRET }),
    register: (server) => {
      registerPlatformRoutes({ app: server, api: platform.api, devLogin: true, businessTimeZone: 'Asia/Shanghai' });
      registerReportingRoutes(server, reporting);
    },
  });
  return { app, close: async () => { await app.close(); await handle.close(); await rm(uploadDir, { recursive: true }); } };
}

function feishuFetch(input: RequestInfo | URL): Promise<Response> {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  if (url.includes('tenant_access_token')) return feishuJson({ code: 0, tenant_access_token: 'token' });
  if (url.endsWith('/documents')) return feishuJson({ code: 0, data: { document: { document_id: 'doc-1' } } });
  return feishuJson({ code: 0 });
}

function feishuJson(body: unknown): Promise<Response> {
  return Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } }));
}

function textOf(value: unknown): string {
  return JSON.stringify(value);
}

function textField(value: unknown, key: string): string {
  if (typeof value !== 'object' || value === null || !(key in value)) throw new Error(`没有 ${key}`);
  const field = Reflect.get(value, key);
  if (typeof field !== 'string') throw new Error(`没有 ${key}`);
  return field;
}

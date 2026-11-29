import { devAuth } from '@sw/auth';
import { DevelopmentWorkbookPreviewSchema } from '@sw/contracts';
import { createDb, migrate, seed, userDirectory } from '@sw/persistence';
import { expect, it } from 'vitest';
import { developmentWorkbook } from '../../../test/importers/fixtures/development-workbook.js';
import { buyer as buyerId, product, root, setup } from '../../../test/plan/product-development-fixture.js';
import { composeProductDevelopment } from '../src/composition/product-development.js';
import { buildHttpApp, type HttpApp } from '../src/http/app.js';
import { registerProductDevelopmentRoutes } from '../src/http/product-development/routes.js';
import { loginAs } from './helpers/server.js';

const PREVIEW = '/api/v1/product-development/workbook/preview';
const BOUNDARY = 'synthetic-development-preview';

function upload(app: HttpApp, input: { readonly bytes: Uint8Array; readonly cookie?: string; readonly url?: string; readonly fileName?: string }) {
  const { cookie, bytes, url = `${PREVIEW}?store=dafuyan`, fileName = '合成新品.xlsx' } = input;
  return app.inject({
    method: 'POST', url,
    headers: { ...cookie === undefined ? {} : { cookie }, 'content-type': `multipart/form-data; boundary=${BOUNDARY}` },
    payload: Buffer.concat([
      Buffer.from(`--${BOUNDARY}\r\nContent-Disposition: form-data; name="file"; filename="${fileName}"\r\nContent-Type: application/octet-stream\r\n\r\n`),
      bytes, Buffer.from(`\r\n--${BOUNDARY}--\r\n`),
    ]),
  });
}

it('预览服从创建项目权限，响应不可缓存，且重复上传不创建项目', async () => {
  const handle = await createDb({ driver: 'pglite' });
  await migrate(handle.exec);
  await seed(handle.exec);
  const uploadDir = await mkdtemp(join(tmpdir(), 'sw-development-preview-'));
  const app = await buildHttpApp({
    auth: devAuth({ directory: userDirectory(handle.db), accessCode: 'dev-code', secret: '0123456789abcdef0123456789abcdef' }),
    register: (server) => registerProductDevelopmentRoutes(server, composeProductDevelopment({
      db: handle.db, timeZone: 'Asia/Shanghai', uploadDir, workbookSecret: 'test-secret-product-development-only',
    })),
  });
  try {
    const reviewer = await loginAs(app, 'reviewer');
    const buyer = await loginAs(app, 'buyer');
    const bytes = developmentWorkbook();
    const list = async () => (await app.inject({ url: '/api/v1/product-development?store=dafuyan', headers: { cookie: reviewer } })).json();
    const before = await list();
    expect(before).toMatchObject({ canCreateProject: true, projects: expect.any(Array) });
    const noSession = await upload(app, { bytes });
    expect(noSession.statusCode).toBe(401);
    const disallowed = await upload(app, { bytes, cookie: buyer });
    expect(disallowed.statusCode).toBe(403);
    expect(disallowed.json()).toMatchObject({ error: { code: 'FORBIDDEN' } });
    const allowed = await upload(app, { bytes, cookie: reviewer });
    expect(allowed.statusCode, allowed.body).toBe(200);
    expect(allowed.headers['cache-control']).toBe('private, no-store');
    const preview = DevelopmentWorkbookPreviewSchema.parse(allowed.json());
    expect(preview.fileName).toBe('合成新品.xlsx');
    expect(preview.candidates).toHaveLength(5);
    expect((await upload(app, { bytes, cookie: reviewer })).json()).toEqual(preview);
    expect(await list()).toEqual(before);
    const missingStore = await upload(app, { bytes, cookie: reviewer, url: PREVIEW });
    expect(missingStore.statusCode).toBe(400);
    const wrongType = await upload(app, { bytes, cookie: reviewer, fileName: '合成.csv' });
    expect(wrongType.json()).toMatchObject({ error: { code: 'FILE_TYPE_NOT_ALLOWED' } });
    const invalidBook = await upload(app, { bytes: Buffer.from('not a workbook'), cookie: reviewer });
    expect(invalidBook.statusCode).toBe(400);
    const oversized = await upload(app, { bytes: Buffer.alloc(4 * 1024 * 1024 + 1), cookie: reviewer });
    expect(oversized.json()).toMatchObject({ error: { code: 'FILE_TOO_LARGE' } });
  } finally {
    await app.close();
    await handle.close();
    await rm(uploadDir, { recursive: true, force: true });
  }
});

it('服务器确认原表行并保留字节，改名重放只创建一个项目', async () => {
  const runtime = await setup();
  try {
    const uploader = await runtime.login(product);
    const otherMaintainer = await runtime.login('0199f0a0-0000-7000-8000-000000000001');
    const buyer = await runtime.login(buyerId);
    const bytes = developmentWorkbook();
    const staged = await upload(runtime.app, { bytes, ...uploader });
    const preview = DevelopmentWorkbookPreviewSchema.parse(staged.json());
    const conflicting = preview.candidates.find(item => item.conflicts.length > 0);
    const candidate = preview.candidates.find(item => item.title === '合成备注款');
    if (candidate === undefined || conflicting === undefined || preview.artifact === undefined) throw new Error('合成工作簿缺少候选或证据');
    const command = {
      ...preview.artifact, fileName: preview.fileName, store: candidate.store, candidateId: candidate.id,
      productLeadUserId: buyerId, confirmedStage: null, acknowledgedConflicts: true,
    };
    const post = (payload = command, headers = uploader) => runtime.app.inject({
      method: 'POST', url: `${root}/workbook/projects`, payload, headers,
    });
    const changedStore = await post({ ...command, store: 'yiling' });
    expect(changedStore.statusCode).toBe(403);
    expect((await post(command, otherMaintainer)).statusCode).toBe(403);
    expect((await post({ ...command, candidateId: conflicting.id, acknowledgedConflicts: false })).statusCode).toBe(400);
    expect((await post({ ...command, candidateId: '34fce189-fa6b-485e-9239-45c4f3580868' })).statusCode).toBe(400);
    const published = await post();
    expect(published.statusCode, published.body).toBe(200);
    expect(published.json()).toEqual({ id: candidate.id });
    const renamed = DevelopmentWorkbookPreviewSchema.parse((await upload(runtime.app, {
      bytes, fileName: '同一份.xlsx', ...uploader,
    })).json());
    expect((await post({ ...command, ...renamed.artifact, fileName: renamed.fileName })).json()).toEqual(published.json());

    const list = await runtime.app.inject({ url: `${root}?store=dafuyan`, headers: uploader });
    const projects = list.json().projects;
    expect(projects).toHaveLength(1);
    expect(projects[0]).toMatchObject({ title: candidate.title, progress: { source: {
      fileId: command.fileId, fileName: preview.fileName, sheet: candidate.source.sheet, row: candidate.source.row,
    } } });
    expect(projects[0].progress.forecast).toEqual({ raw: '46360' });
    expect(projects[0].progress).not.toHaveProperty('contacts');
    expect(projects[0].progress.source.cells).toContainEqual(expect.objectContaining({ address: 'B4', raw: '', formula: 'IF(TRUE,"","核对")' }));
    const forged = await runtime.app.inject({
      method: 'POST', url: `${root}/projects`, headers: uploader,
      payload: {
        id: candidate.id, store: candidate.store, title: candidate.title, productLeadUserId: buyerId,
        progress: projects[0].progress,
      },
    });
    expect(forged.statusCode).toBe(400);
    const path = `${root}/projects/${candidate.id}/workbook`;
    const original = await runtime.app.inject({ url: path, headers: uploader });
    expect(original.statusCode, original.body).toBe(200);
    expect(original.rawPayload).toEqual(Buffer.from(bytes));
    expect(original.headers['cache-control']).toBe('private, no-store');
    expect((await runtime.app.inject({ url: path, headers: otherMaintainer })).statusCode).toBe(404);
    expect((await runtime.app.inject({ url: path, headers: buyer })).statusCode).toBe(403);
    expect((await runtime.app.inject({ url: path })).statusCode).toBe(401);
  } finally {
    await runtime.close();
  }
});
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

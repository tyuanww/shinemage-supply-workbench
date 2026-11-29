import { createHash } from 'node:crypto';
import { unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { CATALOG_ROUTE, CHANNEL, open, pack, ROUTE } from './helpers/product-workbook.js';

it('only the uploader can download the exact original from a committed workbook receipt', async () => {
  const opened = await open();
  try {
    const bytes = pack([['原件回查测试', CHANNEL, '', '', '40g']], { image: true });
    const draft = await opened.upload(bytes);
    const path = `${ROUTE}/${draft.id}/original`;
    const read = (url: string, cookie?: string) => opened.app.inject({
      url, ...(cookie === undefined ? {} : { headers: { cookie } }),
    });
    expect((await read(path, opened.buyer)).statusCode).toBe(404);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const commitUrl = `${ROUTE}/${draft.id}/commit`;
    await unlink(join(opened.uploadDir, sha256.slice(0, 2), sha256));
    const failed = await opened.app.inject({ method: 'POST', url: commitUrl, headers: { cookie: opened.buyer } });
    expect(failed.statusCode).toBe(409);
    expect(failed.json()).toMatchObject({ error: { code: 'STATE_CONFLICT', details: { state: 'missing_workbook_original' } } });
    expect(await opened.read('/api/v1/products/workbook-channel')).toMatchObject({ product: { skuName: { value: '渠道合成装' } } });
    expect((await opened.get(draft.id)).status).toBe('ready');
    expect(await opened.upload(bytes)).toMatchObject({ id: draft.id, status: 'ready' });
    const committed = await opened.commit(draft.id);
    expect(committed).toMatchObject({ id: draft.id, status: 'committed', originalAvailable: true });
    expect(await opened.get(draft.id)).toEqual(committed);
    const downloaded = await read(path, opened.buyer);
    expect(downloaded.statusCode, downloaded.body).toBe(200);
    expect(downloaded.rawPayload).toEqual(bytes);
    expect(downloaded.headers).toMatchObject({
      'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'content-disposition': "attachment; filename*=UTF-8''synthetic.xlsx",
      'cache-control': 'private, no-store',
    });
    expect((await read(path)).statusCode).toBe(401);
    expect((await read(path, opened.reviewer)).statusCode).toBe(404);
    expect((await read(path, opened.manager)).statusCode).toBe(403);
    expect((await read(`${CATALOG_ROUTE}/${draft.id}/original`, opened.buyer)).statusCode).toBe(404);
    expect((await read(`/files/${sha256}`, opened.buyer)).statusCode).toBe(404);
  } finally {
    await opened.close();
  }
});

it('keeps legacy receipts readable and attaches original bytes on an exact catalog replay', async () => {
  const opened = await open();
  try {
    const url = CATALOG_ROUTE;
    const sameBytes = pack([['历史原件补存', '0690000012420']]);
    const uploaded = await opened.uploadResponse(sameBytes, { url });
    expect(uploaded.statusCode).toBe(200);
    const { id } = uploaded.json();
    const commit = () => opened.app.inject({ method: 'POST', url: `${url}/${id}/commit`, headers: { cookie: opened.buyer } });
    expect((await commit()).json()).toMatchObject({ id, status: 'committed' });
    await opened.handle.exec(`UPDATE product_workbook_imports
      SET session = session #- '{preview,originalAvailable}' WHERE id = '${id}'`);
    const sha256 = createHash('sha256').update(sameBytes).digest('hex');
    await unlink(join(opened.uploadDir, sha256.slice(0, 2), sha256));
    const legacy = await opened.app.inject({ url: `${url}/${id}`, headers: { cookie: opened.buyer } });
    expect(legacy.statusCode).toBe(200);
    expect(legacy.json()).not.toHaveProperty('originalAvailable');
    const original = () => opened.app.inject({ url: `${url}/${id}/original`, headers: { cookie: opened.buyer } });
    expect((await original()).statusCode).toBe(404);
    const replayed = await opened.uploadResponse(sameBytes, { url });
    expect(replayed.json()).toMatchObject({ id, status: 'committed', originalAvailable: true });
    expect((await original()).rawPayload).toEqual(sameBytes);
    const again = await commit();
    expect(again.json()).toEqual(replayed.json());
  } finally {
    await opened.close();
  }
});

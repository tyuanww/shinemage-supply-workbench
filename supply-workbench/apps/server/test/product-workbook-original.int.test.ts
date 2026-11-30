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
    const version = '/api/v1/products/workbook-channel/versions/2';
    expect((await read(version, opened.buyer)).json()).toMatchObject({
      source: 'excel', workbookReceipt: { id: draft.id, anchorProductId: 'workbook-channel' },
    });
    expect((await read(version, opened.reviewer)).json()).not.toHaveProperty('workbookReceipt');
    expect((await read(version, opened.manager)).json()).not.toHaveProperty('workbookReceipt');
    expect((await read('/api/v1/products/workbook-channel/versions/1', opened.buyer)).json()).not.toHaveProperty('workbookReceipt');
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
    const receipt = (await commit()).json();
    expect(receipt).toMatchObject({ id, status: 'committed' });
    const version = `/api/v1/products/${encodeURIComponent(receipt.products[0].id)}/versions/1`;
    const lookupVersion = () => opened.app.inject({ url: version, headers: { cookie: opened.buyer } });
    expect((await lookupVersion()).json()).toMatchObject({ source: 'excel', workbookReceipt: { id, anchorProductId: null } });
    await opened.handle.exec(`UPDATE product_workbook_imports
      SET session = session #- '{preview,originalAvailable}' WHERE id = '${id}'`);
    const sha256 = createHash('sha256').update(sameBytes).digest('hex');
    await unlink(join(opened.uploadDir, sha256.slice(0, 2), sha256));
    expect((await lookupVersion()).json()).toMatchObject({ workbookReceipt: { id, anchorProductId: null } });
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

it('requires the same workbook to be uploaded before confirming a legacy draft without an original', async () => {
  const opened = await open();
  try {
    const bytes = pack([['历史待确认档案', CHANNEL]]);
    const draft = await opened.upload(bytes);
    expect(draft.status).toBe('ready');
    await opened.handle.exec(`UPDATE product_workbook_imports
      SET session = session #- '{preview,originalAvailable}' WHERE id = '${draft.id}'`);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    await unlink(join(opened.uploadDir, sha256.slice(0, 2), sha256));

    const rejected = await opened.commitResponse(draft.id);
    expect(rejected.statusCode).toBe(409);
    expect(rejected.json()).toMatchObject({ error: { code: 'STATE_CONFLICT', details: { state: 'missing_workbook_original' } } });
    expect(await opened.read('/api/v1/products/workbook-channel')).toMatchObject({ product: { skuName: { value: '渠道合成装' } } });
    expect(await opened.get(draft.id)).toMatchObject({ status: 'ready' });

    expect(await opened.upload(bytes)).toMatchObject({ id: draft.id, status: 'ready', originalAvailable: true });
    const committed = await opened.commit(draft.id);
    expect(committed).toMatchObject({ id: draft.id, status: 'committed' });
    expect(await opened.commit(draft.id)).toEqual(committed);
    const downloaded = await opened.app.inject({ url: `${ROUTE}/${draft.id}/original`, headers: { cookie: opened.buyer } });
    expect(downloaded.statusCode).toBe(200);
    expect(downloaded.rawPayload).toEqual(bytes);
  } finally {
    await opened.close();
  }
});

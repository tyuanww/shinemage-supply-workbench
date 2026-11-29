import { createHash } from 'node:crypto';
import { CreateProductResponseSchema, ProductListSchema, ProductOverviewSchema } from '@sw/contracts';
import { expect, it } from 'vitest';
import { BARCODE, PNG, open } from './helpers/product-workbook.js';
import { loginAs } from './helpers/server.js';

const ROUTE = '/api/v1/products';
const OUTER = PNG;
const INNER = Buffer.concat([PNG, Buffer.from([0])]);
type Opened = Awaited<ReturnType<typeof open>>;
type Upload = { readonly slot: 'outer' | 'inner'; readonly bytes: Buffer };

it('采购提交时先拒绝权限，审核员可建档并由采购回读字段和两种图片', async () => {
  const opened = await open();
  try {
    const malformed = (cookie: string) => opened.app.inject({
      method: 'POST', url: ROUTE,
      headers: { cookie, 'content-type': 'multipart/form-data' },
      payload: 'not a multipart body',
    });
    const forbidden = await malformed(opened.buyer);
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.json()).toMatchObject({ error: { code: 'FORBIDDEN', details: { action: 'products.maintain' } } });
    expect((await malformed(opened.reviewer)).statusCode).toBe(400);

    const barcodeRaw = `${BARCODE}-4`;
    const uploaded = await create(opened, { cookie: opened.reviewer, fields: {
      skuName: '  合成新品  ', barcodeRaw: ' ０６９０００００１２３４５－４ ',
      filingName: '合成备案产品', filingNo: '合成备案-001', productLine: '合成系列',
      netContent: '10 ml', casePack: '12 件/箱', outerSize: '10 × 20 × 30 cm',
    }, images: [{ slot: 'outer', bytes: OUTER }, { slot: 'inner', bytes: INNER }] });
    expect(uploaded.statusCode, uploaded.body).toBe(201);
    const { id } = CreateProductResponseSchema.parse(uploaded.json());
    const detail = ProductOverviewSchema.parse(await opened.read(`${ROUTE}/${id}`));
    expect(detail.product).toMatchObject({
      id, barcodeRaw, barcodeBase: BARCODE,
      skuName: { value: '合成新品', provenance: { kind: 'manual' } },
      filingName: { value: '合成备案产品' }, filingNo: { value: '合成备案-001' },
      productLine: { value: '合成系列' }, netContent: { value: '10 ml' },
      casePack: { value: '12 件/箱' }, outerSize: { value: '10 × 20 × 30 cm' },
    });
    expect(detail.images).toHaveLength(2);
    expect(detail.images).toEqual(expect.arrayContaining([
      expect.objectContaining({ slot: 'outer', fileId: sha(OUTER), hidden: false, source: 'upload' }),
      expect.objectContaining({ slot: 'inner', fileId: sha(INNER), hidden: false, source: 'upload' }),
    ]));
    for (const bytes of [OUTER, INNER]) {
      const file = await readBlob(opened, bytes);
      expect(file.statusCode).toBe(200);
      expect(file.rawPayload).toEqual(bytes);
    }
    const list = ProductListSchema.parse(await opened.read(`${ROUTE}?q=${barcodeRaw}&cover=packaging`));
    expect(list.items[0]).toMatchObject({ id, barcodeRaw, isChannelVariant: true, thumbnail: { fileId: sha(OUTER) } });
    expect(await opened.handle.exec("SELECT action FROM audit_log WHERE action IN ('product.create', 'product.image-add') ORDER BY action"))
      .toMatchObject([{ rows: [{ action: 'product.create' }, { action: 'product.image-add' }, { action: 'product.image-add' }] }]);
  } finally {
    await opened.close();
  }
});

it('管理员和审核员并发创建同一完整条码时只提交一份档案，不能覆盖已有条码', async () => {
  const opened = await open();
  try {
    const admin = await loginAs(opened.app, 'admin');
    const barcodeRaw = `${BARCODE}-5`;
    const attempts = [{ skuName: '合成产品甲', barcodeRaw }, { skuName: '合成产品乙', barcodeRaw: ' ０６９０００００１２３４５－５ ' }];
    const responses = await Promise.all(attempts.map((fields, index) => create(opened, { cookie: index === 0 ? admin : opened.reviewer, fields })));
    expect(responses.map(({ statusCode }) => statusCode).sort()).toEqual([201, 409]);
    const winnerIndex = responses.findIndex(({ statusCode }) => statusCode === 201);
    const conflict = responses.find(({ statusCode }) => statusCode === 409);
    expect(conflict?.json()).toMatchObject({ error: { code: 'STATE_CONFLICT', details: { state: 'barcode_raw' } } });
    const { id } = CreateProductResponseSchema.parse(responses[winnerIndex]?.json());
    const items = ProductListSchema.parse(await opened.read(`${ROUTE}?q=${barcodeRaw}`)).items;
    expect(items.filter((item) => item.barcodeRaw === barcodeRaw)).toEqual([
      expect.objectContaining({ id, skuName: attempts[winnerIndex]?.skuName }),
    ]);
    const existing = await create(opened, { cookie: admin, fields: { skuName: '不能覆盖基础款', barcodeRaw: BARCODE } });
    expect(existing.statusCode).toBe(409);
    const original = ProductOverviewSchema.parse(await opened.read(`${ROUTE}/workbook-base`));
    expect(original.product.skuName.value).toBe('基础合成装');
  } finally {
    await opened.close();
  }
});

it('拒绝图片冒充或超限；第二张图片写入失败时回滚档案、两张图关联和审计', async () => {
  const opened = await open();
  try {
    const barcodeRaw = `${BARCODE}-6`;
    const fields = { skuName: '合成新品', barcodeRaw };
    const upload = (bytes: Buffer) => create(opened, { cookie: opened.reviewer, fields, images: [{ slot: 'outer', bytes: OUTER }, { slot: 'inner', bytes }] });
    expect((await upload(Buffer.from('这不是 PNG'))).statusCode).toBe(415);
    expect((await upload(Buffer.alloc(10 * 1024 * 1024 + 1))).statusCode).toBe(413);
    expect((await readBlob(opened, OUTER)).statusCode).toBe(404);
    expect((await create(opened, { cookie: opened.reviewer, fields: { ...fields, barcodeRaw: '123' } })).statusCode).toBe(400);
    await opened.handle.exec(`CREATE FUNCTION reject_inner_image() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.slot = 'inner' THEN RAISE EXCEPTION 'test image write failure'; END IF; RETURN NEW; END $$;
      CREATE TRIGGER reject_inner_image BEFORE INSERT ON product_images FOR EACH ROW EXECUTE FUNCTION reject_inner_image()`);
    expect((await upload(INNER)).statusCode).toBe(500);
    const items = ProductListSchema.parse(await opened.read(`${ROUTE}?q=${barcodeRaw}`)).items;
    expect(items.some((item) => item.barcodeRaw === barcodeRaw)).toBe(false);
    for (const bytes of [OUTER, INNER]) {
      expect(await opened.files.read(sha(bytes))).toEqual(new Uint8Array(bytes));
      expect((await readBlob(opened, bytes)).statusCode).toBe(404);
    }
    expect(await opened.handle.exec("SELECT action FROM audit_log WHERE action IN ('product.create', 'product.image-add')"))
      .toMatchObject([{ rows: [] }]);
    expect(await opened.handle.exec('SELECT slot FROM product_images')).toMatchObject([{ rows: [] }]);
  } finally {
    await opened.close();
  }
});

async function create(opened: Opened, { cookie, fields, images = [] }: {
  readonly cookie: string; readonly fields: Readonly<Record<string, string>>; readonly images?: readonly Upload[];
}) {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  for (const { slot, bytes } of images) form.set(slot, new Blob([new Uint8Array(bytes)], { type: 'image/png' }), `${slot}.png`);
  const payload = new Response(form);
  return opened.app.inject({
    method: 'POST', url: ROUTE, headers: { cookie, 'content-type': payload.headers.get('content-type') ?? '' },
    payload: Buffer.from(await payload.arrayBuffer()),
  });
}

function readBlob(opened: Opened, bytes: Buffer) {
  return opened.app.inject({ url: `/files/${sha(bytes)}`, headers: { cookie: opened.buyer } });
}

function sha(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

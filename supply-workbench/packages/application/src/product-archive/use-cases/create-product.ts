import { EDITABLE_PRODUCT_FIELDS, applyProductEdit, barcodeBase, entityId, parseBarcode, spuKey, type Product, type ProductPatch } from '@sw/domain';
import type { CreateProduct, CreateProductDeps, CreateProductInput } from '../boundary.js';
import type { Actor } from '../../shared/actor.js';
import { authorize } from '../../shared/authorize.js';
import { auditOf } from '../../shared/audit.js';
import { FileTypeNotAllowedError, StateConflictError, ValidationFailedError } from '../../shared/errors.js';
import { assertProductImageUpload, saveProductImageUpload } from './product-image-upload.js';

export const makeCreateProduct =
  (deps: CreateProductDeps): CreateProduct =>
  async (input, actor) => {
    authorize(actor, 'products.maintain');
    const barcodeRaw = fullBarcode(input.barcodeRaw);
    const uploads = validatedImages(deps, input.images);
    const at = deps.clock.now();
    const id = deps.ids.product();
    const product = newProduct({ id, at, input, actor, barcodeRaw });
    await deps.uow.run(async (tx) => {
      await tx.products.stampVersionChange?.({ source: 'manual', actor, at });
      await tx.products.lockBarcodes?.([barcodeRaw]);
      if (await tx.products.findByBarcode?.(barcodeRaw) !== undefined) throw new StateConflictError('barcode_raw');
      await tx.products.save(product);
      await tx.audit.record(auditOf({ action: 'product.create', subject: product, ctx: { actor, at, entity: '产品' } }));
      for (const { slot, file } of uploads) {
        const stored = await deps.files.put({ bytes: file.bytes, originalName: file.fileName, mime: file.mime });
        await saveProductImageUpload(tx, { actor, at, image: {
          id: deps.ids.next(), productId: id, slot, fileId: entityId(stored.sha256), order: 0,
        } });
      }
    });
    return { id };
  };

function fullBarcode(raw: string): string {
  const { value, issues } = parseBarcode(raw);
  if (value === null || issues.some(({ code }) => code === 'BARCODE_LENGTH')) {
    throw new ValidationFailedError('请填写 13 位完整条码，渠道装保留「-2」等后缀', { field: 'barcodeRaw' });
  }
  return value;
}

function validatedImages({ imageMime }: Pick<CreateProductDeps, 'imageMime'>, images: CreateProductInput['images']) {
  const slots = ['outer', 'inner'] as const;
  return slots.flatMap((slot) => {
    const file = images[slot];
    if (file === undefined) return [];
    assertProductImageUpload(file);
    if (imageMime(file.bytes) !== file.mime) throw new FileTypeNotAllowedError();
    return [{ slot, file }];
  });
}

function newProduct({ id, at, actor, barcodeRaw, input }: {
  readonly id: Product['id']; readonly at: string; readonly actor: Actor;
  readonly barcodeRaw: string; readonly input: CreateProductInput;
}): Product {
  const skuName = input.skuName.trim();
  if (skuName === '') throw new ValidationFailedError('请填写 SKU 名称', { field: 'skuName' });
  const current: Product = {
    id, createdAt: at, updatedAt: at, barcodeRaw, barcodeBase: barcodeBase(barcodeRaw), skuName,
    filingName: null, filingNo: null, spuKey: null, netContent: null, casePack: null, outerSize: null,
    productLine: null, fieldSources: {}, importBatchId: null, rowNo: null, editedBy: null, editedAt: null,
  };
  const patch: ProductPatch = {};
  for (const field of EDITABLE_PRODUCT_FIELDS) {
    const value = input[field]?.trim();
    if (value) patch[field] = value;
  }
  const product = applyProductEdit({ current, patch, editor: { by: actor.id, at } });
  return { ...product, spuKey: spuKey(product.filingName) };
}

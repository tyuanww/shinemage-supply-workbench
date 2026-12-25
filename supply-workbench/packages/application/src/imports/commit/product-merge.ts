import { entityId, mergeProductReimport, productImageId, type EntityId, type Product, type ProductContact, type ProductId, type ProductImage, type ReimportContact, type ReimportImage } from '@sw/domain';
import type { ImportRow } from '@sw/domain';
import type { ProductInfoContact } from '../../ports/product-contact-repository.js';
import type { ProductArchivePayload } from '../../ports/parsed-rows.js';
import type { CommitContext } from './context.js';

export type ProductImportWrite = {
  readonly product: Product;
  readonly row: ImportRow;
  readonly images: readonly ProductImage[];
  readonly contacts: readonly ProductInfoContact[];
};

export function mergeExistingProduct(input: {
  readonly ctx: CommitContext;
  readonly row: ImportRow;
  readonly payload: ProductArchivePayload;
  readonly current: Product;
  readonly images: readonly ProductImage[];
  readonly contacts: readonly ProductContact[];
  readonly incomingImages: readonly ReimportImage[];
}): ProductImportWrite {
  const { ctx, row, payload, current, images, contacts, incomingImages } = input;
  const plan = mergeProductReimport(
    { product: current, images: images.map(reimportImage), contacts: contacts.map(reimportContact) },
    { fields: fieldsOf(payload), images: incomingImages, contacts: contactOf(payload) },
  );
  const nextPictures = importedImages({ productId: current.id, batchId: ctx.batch.id, images: plan.images });
  const retainedKeys = new Set(plan.images.map(({ slot, sha256 }) => productImageId({ productId: current.id, slot, sha256 })));
  return {
    product: { ...applied(current, plan.fields), updatedAt: ctx.at },
    images: [...images.flatMap((image) => hideReplacedImage({ ctx, image, planned: retainedKeys })), ...nextPictures],
    contacts: importedContacts({ ctx, productId: current.id, contacts: plan.contacts }),
    row: { ...row, action: 'update', targetId: current.id, issues: [...row.issues, ...plan.issues] },
  };
}

export async function findCommittedProduct(ctx: CommitContext, barcode: string): Promise<Product | undefined> {
  for (const batch of await ctx.tx.imports.list()) {
    if (batch.id === ctx.batch.id || batch.template !== 'product-archive-v1' || batch.status !== 'committed') continue;
    const found = await productInBatch({ ctx, batchId: batch.id, barcode });
    if (found !== undefined) return found;
  }
  return undefined;
}

async function productInBatch({ ctx, batchId, barcode }: { readonly ctx: CommitContext; readonly batchId: string; readonly barcode: string }): Promise<Product | undefined> {
  for (const row of await ctx.tx.imports.listRows(batchId)) {
    if (row.targetId === null || barcodeOf(row.parsed) !== barcode) continue;
    const product = await ctx.tx.products.find(row.targetId);
    if (product !== undefined) return product;
  }
  return undefined;
}

function hideReplacedImage(input: { readonly ctx: CommitContext; readonly image: ProductImage; readonly planned: ReadonlySet<EntityId> }): ProductImage[] {
  const { ctx, image, planned } = input;
  const key = productImageId({ productId: image.productId, sha256: image.fileId, slot: image.slot });
  if (image.source !== 'import' || image.hiddenAt !== null || planned.has(key)) return [];
  return [{ ...image, hiddenAt: ctx.at, hiddenBy: ctx.batch.createdBy, hiddenReason: '再次导入替换' }];
}

export function importedImages({ productId, batchId, images }: {
  readonly productId: ProductId;
  readonly batchId: EntityId;
  readonly images: readonly ReimportImage[];
}): ProductImage[] {
  const order = { inner: 0, outer: 0 };
  return images.filter((image) => image.source === 'import').map((image) => ({
    id: productImageId({ productId, sha256: image.sha256, slot: image.slot }),
    productId,
    slot: image.slot,
    fileId: entityId(image.sha256),
    order: order[image.slot]++,
    source: 'import',
    importBatchId: batchId,
    uploadedBy: null,
    hiddenAt: image.hiddenAt,
    hiddenBy: null,
    hiddenReason: null,
  }));
}

export function importedContacts({ ctx, productId, contacts }: {
  readonly ctx: CommitContext;
  readonly productId: ProductId;
  readonly contacts: readonly ReimportContact[];
}): ProductInfoContact[] {
  return contacts.filter((contact) => contact.source === 'import' && contact.role === 'product_info').map((contact) => ({
    productId,
    role: 'product_info',
    userId: contact.userId,
    nameRaw: contact.nameRaw,
    note: null,
    source: 'import',
    updatedBy: ctx.batch.createdBy,
    updatedAt: ctx.at,
  }));
}

export function contactOf(payload: ProductArchivePayload): ReimportContact[] {
  const name = payload.contactNameRaw.value;
  if (name === null) return [];
  return [{ role: 'product_info', userId: null, nameRaw: name, source: 'import' }];
}

function fieldsOf(payload: ProductArchivePayload) {
  return {
    filingName: payload.filingName.value,
    filingNo: payload.filingNo.value,
    skuName: payload.skuName.value,
    netContent: payload.netContent.value,
    casePack: payload.casePack.value,
    outerSize: payload.outerSize.value,
  };
}

function applied(current: Product, fields: { readonly filingName?: string | null; readonly filingNo?: string | null; readonly skuName?: string | null; readonly netContent?: string | null; readonly casePack?: string | null; readonly outerSize?: string | null }): Product {
  return {
    ...current,
    workbookFieldSources: retainedWorkbookSources(current, fields),
    filingName: fields.filingName === undefined ? current.filingName : fields.filingName,
    filingNo: fields.filingNo === undefined ? current.filingNo : fields.filingNo,
    skuName: fields.skuName ?? current.skuName,
    netContent: fields.netContent === undefined ? current.netContent : fields.netContent,
    casePack: fields.casePack === undefined ? current.casePack : fields.casePack,
    outerSize: fields.outerSize === undefined ? current.outerSize : fields.outerSize,
  };
}

function retainedWorkbookSources(current: Product, fields: object): NonNullable<Product['workbookFieldSources']> {
  const retained = { ...current.workbookFieldSources };
  for (const field of Object.keys(fields)) delete retained[field];
  return retained;
}

function reimportImage(image: ProductImage): ReimportImage {
  return { slot: image.slot, sha256: image.fileId, source: image.source, hiddenAt: image.hiddenAt };
}

function reimportContact(contact: { readonly role: ReimportContact['role']; readonly userId: EntityId | null; readonly nameRaw: string | null; readonly source: ReimportContact['source'] }): ReimportContact {
  return { role: contact.role, userId: contact.userId, nameRaw: contact.nameRaw, source: contact.source };
}

function barcodeOf(value: unknown): string | null {
  if (!isRecord(value) || !isRecord(value.barcodeRaw) || typeof value.barcodeRaw.value !== 'string') return null;
  return value.barcodeRaw.value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

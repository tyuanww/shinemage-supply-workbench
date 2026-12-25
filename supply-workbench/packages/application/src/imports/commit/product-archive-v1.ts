import { barcodeBase, productId, spuKey, type EntityId, type ImportRow, type Product, type ProductContact, type ProductId, type ProductImage, type ReimportImage } from '@sw/domain';
import type { ProductArchivePayload } from '../../ports/parsed-rows.js';
import { isTextCell } from './parsed-cells.js';
import { mountsOf } from '../use-cases/archive-images.js';
import type { CommitContext, CommitResult } from './context.js';
import { contactOf, findCommittedProduct, importedContacts, importedImages, mergeExistingProduct, type ProductImportWrite } from './product-merge.js';

const PRODUCT_IMPORT_CHUNK = 500;

type ProductArchiveRow = {
  readonly row: ImportRow;
  readonly barcode: string;
  readonly payload: ProductArchivePayload;
};

export async function commitProductArchive(ctx: CommitContext): Promise<CommitResult> {
  await ctx.tx.products.stampVersionChange?.({ source: 'import', actor: ctx.actor, at: ctx.at });
  const rows = ctx.rows.flatMap(archiveRow);
  await ctx.tx.products.lockBarcodes?.(rows.map(({ barcode }) => barcode));
  const imagesByRow = groupBy(mountsOf(ctx.batch.fileMeta), ({ rowNo }) => rowNo);
  const size = ctx.tx.products.findByBarcodes === undefined ? 1 : PRODUCT_IMPORT_CHUNK;
  for (const group of distinctBarcodeChunks(rows, size)) {
    const current = await committedProductsFor(ctx, group);
    const ids = [...current.values()].map((product) => product.id);
    const pictures = groupBy(await importImages(ctx, ids), (image) => image.productId);
    const contacts = groupBy(await importContacts(ctx, ids), (contact) => contact.productId);
    const writes = group.map((item) => {
      const existing = current.get(item.barcode);
      const incomingImages = (imagesByRow.get(item.row.rowNo) ?? []).map((mount): ReimportImage => ({
        slot: mount.slot, sha256: mount.sha256, source: 'import', hiddenAt: null,
      }));
      return existing === undefined
        ? createProduct({ ctx, item, incomingImages })
        : mergeExistingProduct({
          ctx, row: item.row, payload: item.payload, current: existing, incomingImages,
          images: pictures.get(existing.id) ?? [], contacts: contacts.get(existing.id) ?? [],
        });
    });
    await writeProducts(ctx, writes);
  }
  return { affectedLineIds: [], presentLineIds: [] };
}

function archiveRow(row: ImportRow): ProductArchiveRow[] {
  if (row.action === 'skip') return [];
  const payload = payloadOf(row.parsed);
  if (payload === null || payload.barcodeRaw.value === null) return [];
  return [{ row, payload, barcode: payload.barcodeRaw.value }];
}

function* distinctBarcodeChunks(rows: readonly ProductArchiveRow[], size: number): Generator<ProductArchiveRow[]> {
  let group: ProductArchiveRow[] = [];
  const keys = new Set<string>();
  for (const item of rows) {
    if (group.length === size || keys.has(item.barcode)) {
      yield group;
      group = [];
      keys.clear();
    }
    group.push(item);
    keys.add(item.barcode);
  }
  if (group.length > 0) yield group;
}

async function committedProductsFor(ctx: CommitContext, rows: readonly ProductArchiveRow[]): Promise<ReadonlyMap<string, Product>> {
  const repo = ctx.tx.products;
  if (repo.findByBarcodes !== undefined) {
    const found = await repo.findByBarcodes(rows.map(({ barcode }) => barcode));
    return new Map(found.map((product) => [product.barcodeRaw, product]));
  }

  const found = new Map<string, Product>();
  for (const { row, barcode } of rows) {
    const product = repo.findByBarcode !== undefined
      ? await repo.findByBarcode(barcode)
      : row.targetId !== null ? await repo.find(row.targetId) : await findCommittedProduct(ctx, barcode);
    if (product !== undefined) found.set(barcode, product);
  }
  return found;
}

async function importImages(ctx: CommitContext, ids: readonly ProductId[]): Promise<readonly ProductImage[]> {
  const repo = ctx.tx.productImages;
  if (repo.listByProducts !== undefined) return repo.listByProducts(ids);
  const images: ProductImage[] = [];
  for (const id of ids) {
    for (const image of await repo.listByProduct(id)) images.push(image);
  }
  return images;
}

async function importContacts(ctx: CommitContext, ids: readonly ProductId[]): Promise<readonly ProductContact[]> {
  const repo = ctx.tx.productContacts;
  if (repo.listByProducts !== undefined) return repo.listByProducts(ids);
  const contacts: ProductContact[] = [];
  for (const id of ids) {
    for (const contact of await repo.listByProduct(id)) contacts.push(contact);
  }
  return contacts;
}

function groupBy<Key, Value>(values: readonly Value[], keyOf: (value: Value) => Key): ReadonlyMap<Key, readonly Value[]> {
  const groups = new Map<Key, Value[]>();
  for (const value of values) {
    const key = keyOf(value);
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [value]);
    else group.push(value);
  }
  return groups;
}

function createProduct({ ctx, item, incomingImages }: {
  readonly ctx: CommitContext;
  readonly item: ProductArchiveRow;
  readonly incomingImages: readonly ReimportImage[];
}): ProductImportWrite {
  const { row, payload, barcode } = item;
  const id = productId(`${row.id}:product`);
  return {
    product: newProduct({ id, payload, barcode, at: ctx.at, batchId: ctx.batch.id }),
    contacts: importedContacts({ ctx, productId: id, contacts: contactOf(payload) }),
    images: importedImages({ productId: id, batchId: ctx.batch.id, images: incomingImages }),
    row: { ...row, action: 'create', targetId: id },
  };
}

async function writeProducts({ tx }: CommitContext, writes: readonly ProductImportWrite[]): Promise<void> {
  const products = writes.map(({ product }) => product);
  if (tx.products.saveMany !== undefined) await tx.products.saveMany(products);
  else for (const product of products) await tx.products.save(product);

  const images = writes.flatMap((write) => write.images);
  if (tx.productImages.saveMany !== undefined) await tx.productImages.saveMany(images);
  else for (const image of images) await tx.productImages.save(image);

  if (tx.productContacts.replaceProductInfo !== undefined) {
    await tx.productContacts.replaceProductInfo(writes.flatMap((write) => write.contacts));
  } else {
    for (const { product, contacts: people } of writes) {
      if (people.length > 0) await tx.productContacts.replaceRole({ productId: product.id, role: 'product_info', people });
    }
  }
  await tx.imports.saveRows(writes.map(({ row }) => row));
}

function payloadOf(value: unknown): ProductArchivePayload | null {
  if (!isRecord(value) || !('barcodeRaw' in value) || !('contactNameRaw' in value)) return null;
  if (!isProductArchive(value)) throw new Error('产品档案行无法读取');
  return value;
}

function isProductArchive(value: Record<string, unknown>): value is ProductArchivePayload {
  return archiveNames(value) && archivePack(value);
}

function archiveNames(value: Record<string, unknown>): boolean {
  return isTextCell(value.filingName) && isTextCell(value.filingNo) && isTextCell(value.skuName) && isTextCell(value.barcodeRaw);
}

function archivePack(value: Record<string, unknown>): boolean {
  return isTextCell(value.netContent) && isTextCell(value.casePack) && isTextCell(value.outerSize) && isTextCell(value.contactNameRaw);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function newProduct(input: { readonly id: ProductId; readonly payload: ProductArchivePayload; readonly barcode: string; readonly at: string; readonly batchId: EntityId }): Product {
  const filingName = input.payload.filingName.value;
  return {
    id: input.id,
    createdAt: input.at,
    updatedAt: input.at,
    barcodeRaw: input.barcode,
    barcodeBase: barcodeBase(input.barcode),
    filingName,
    spuKey: spuKey(filingName),
    filingNo: input.payload.filingNo.value,
    skuName: input.payload.skuName.value ?? input.barcode,
    netContent: input.payload.netContent.value,
    casePack: input.payload.casePack.value,
    outerSize: input.payload.outerSize.value,
    productLine: null,
    fieldSources: {},
    importBatchId: input.batchId,
    rowNo: null,
    editedBy: null,
    editedAt: null,
  };
}

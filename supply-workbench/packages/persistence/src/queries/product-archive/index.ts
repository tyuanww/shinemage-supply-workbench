import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { productContactDisplay } from '@sw/application';
import { NotFoundError } from '@sw/application/errors';
import type { LocalDate } from '@sw/domain';
import type { ProductMaterialFacts, ProductQueries } from '../../../../application/src/ports/product-queries.js';
import type { AppDatabase } from '../../client.js';
import { entityId, entityIdOrNull, productId } from '../../mappers/id.js';
import { instant } from '../../mappers/time.js';
import { numberOrNull } from '../../mappers/number.js';
import { bomLines, productArchiveOwners, productContacts, productImages, products } from '../../schema/archive.js';
import { users } from '../../schema/platform.js';
import { coverFile, packagingFiles } from './cover.js';
import { overviewPurchaseSources, purchaseSources, transitSources } from './purchase-sources.js';
import { productStockSources, stockDetailSources } from './stock-sources.js';

type Clock = { today(): LocalDate; now(): string };
type ReadDatabase = Pick<AppDatabase, 'select' | 'selectDistinct'>;
type TimedProductRead = Parameters<ProductQueries['loadOverview']>[0] & { readonly db: ReadDatabase; readonly clock: Clock };
const SNAPSHOT = { isolationLevel: 'repeatable read', accessMode: 'read only' } as const;

export function productQueries(db: AppDatabase, clock: Clock): ProductQueries {
  return {
    listSources: (query) => listSources({ db, clock, query }),
    loadOverview: (input) => db.transaction((tx) => loadOverview({ db: tx, clock, ...input }), SNAPSHOT),
    loadPurchases: (input) => db.transaction((tx) => loadPurchases(tx, input), SNAPSHOT),
    loadStock: (input) => db.transaction((tx) => loadStock({ db: tx, clock, ...input }), SNAPSHOT),
    loadMaterials: (input) => db.transaction((tx) => loadMaterials(tx, input), SNAPSHOT),
  };
}

async function listSources({ db, clock, query }: { readonly db: AppDatabase; readonly clock: Clock; readonly query: Parameters<ProductQueries['listSources']>[0] }) {
  const term = query.q;
  const match = term ? sql`(strpos(${products.skuName}, ${term}) > 0 or strpos(${products.barcodeRaw}, ${term}) > 0)` : undefined;
  const line = query.productLine === undefined ? undefined : eq(products.productLine, query.productLine);
  const rank = term ? [desc(eq(products.barcodeRaw, term)), products.id] : [products.id];
  const where = and(match, line);
  const page = query.page ?? 1;
  const pageSize = query.pageSize ?? 50;
  const { items, total, images, owners } = await db.transaction(async (tx) => {
    const total = await tx.$count(products, where);
    const items = await tx.select().from(products).where(where).orderBy(...rank).limit(pageSize).offset((page - 1) * pageSize);
    const ids = items.map((row) => row.id);
    const images = await pageImages(tx, ids);
    const owners = query.owners ? await pageOwners(tx, ids) : undefined;
    return { items, total, images, owners };
  }, SNAPSHOT);
  const sources = items.map((row) => {
    const productImages = images.filter((image) => image.productId === row.id);
    const thumbnail = coverFile(productImages, query.cover);
    return {
      ...sourceOf(row, thumbnail),
      ...(query.cover === 'packaging' ? { packagingImages: packagingFiles(productImages) } : {}),
      ...(query.filing === true ? { filingNo: row.filingNo } : {}),
      ...(owners === undefined ? {} : { ownerName: owners.get(row.id) ?? null }),
    };
  });
  return { asOf: clock.now(), sources, page: { page, pageSize, total } };
}

async function pageImages(db: ReadDatabase, ids: readonly string[]) {
  if (ids.length === 0) return [];
  return db.select().from(productImages).where(inArray(productImages.productId, ids));
}

async function pageOwners(db: ReadDatabase, ids: readonly string[]): Promise<ReadonlyMap<string, string | null>> {
  if (ids.length === 0) return new Map();
  const rows = await db.select({ productId: productContacts.productId, userId: productContacts.userId, nameRaw: productContacts.nameRaw, userName: users.name })
    .from(productContacts)
    .leftJoin(users, eq(productContacts.userId, users.id))
    .where(and(inArray(productContacts.productId, ids), eq(productContacts.role, 'product_info')));
  const names = new Map(rows.flatMap(({ userId, userName }) => userId === null || userName === null ? [] : [[userId, userName]]));
  const byProduct = new Map<string, typeof rows>();
  for (const row of rows) {
    const people = byProduct.get(row.productId) ?? [];
    people.push(row);
    byProduct.set(row.productId, people);
  }
  return new Map([...byProduct.entries()].map(([id, contacts]) => [id, productContactDisplay(contacts, names)]));
}

function sourceOf(row: typeof products.$inferSelect, thumbnail: ReturnType<typeof coverFile>) {
  return {
    id: row.id,
    skuName: row.skuName,
    barcodeRaw: row.barcodeRaw,
    barcodeBase: row.barcodeBase,
    filingName: row.filingName,
    netContent: row.netContent,
    casePack: row.casePack,
    thumbnail,
    contactsAssigned: 0,
    lines: [],
    stockRows: [],
    approvedLinks: [],
    parts: [],
  };
}

async function loadOverview({ db, clock, productId, owners }: TimedProductRead) {
  const [product] = await db.select().from(products).where(eq(products.id, productId));
  if (product === undefined) throw new NotFoundError('产品', productId);
  const images = await db.select().from(productImages).where(eq(productImages.productId, productId));
  const contacts = await db.select().from(productContacts).where(eq(productContacts.productId, productId));
  const purchaseLines = await overviewPurchaseSources({ db, product, scope: 'all_channels' });
  const { approvedLinks, stockRows } = await productStockSources(db, product.barcodeRaw);
  const parts = await productBom(db, product.barcodeRaw);
  const ownerName = owners ? await finishedOwnerName(db, contacts) : undefined;
  return {
    asOf: clock.now(),
    product: toProduct(product),
    images: images.map(toImage),
    contacts: contacts.map(toContact),
    ...(ownerName === undefined ? {} : { ownerName }),
    purchaseLines,
    stockRows,
    approvedLinks,
    parts: parts.map((row) => ({ partCodeRaw: row.partCodeRaw, linked: false })),
    bomUses: parts.map((row) => ({ productBarcodeRaw: row.productBarcodeRaw, partCodeRaw: row.partCodeRaw })),
    handlingHints: [],
    bomHeader: headerOf(parts),
  };
}

async function loadPurchases(db: ReadDatabase, { productId, scope = 'all_channels' }: Parameters<ProductQueries['loadPurchases']>[0]) {
  const product = await productBarcode(db, productId);
  const selection = { db, product, scope };
  const purchaseRows = await purchaseSources(selection);
  const inTransitRows = await transitSources(selection);
  return { product, purchaseRows, inTransitRows };
}

async function loadStock({ db, clock, productId }: TimedProductRead) {
  const product = await productBarcode(db, productId);
  const stock = await productStockSources(db, product.barcodeRaw);
  const stockViews = await stockDetailSources(db, stock);
  return { asOf: clock.now(), product, approvedLinks: stock.approvedLinks, stockRows: stock.stockRows, stockViews, codeLinkViews: [] };
}

async function loadMaterials(db: ReadDatabase, { productId, owners }: Parameters<ProductQueries['loadMaterials']>[0]) {
  const product = await productBarcode(db, productId);
  const parts = await productBom(db, product.barcodeRaw);
  const ownerRows = owners ? await db.select().from(productArchiveOwners).where(eq(productArchiveOwners.productId, productId)) : undefined;
  return {
    parts: parts.map((row) => ({ partCodeRaw: row.partCodeRaw, linked: false })),
    materialParts: materialPartsOf(parts, ownerRows === undefined ? undefined : new Map(ownerRows.map((row) => [row.partCodeRaw, row.ownerName]))),
  };
}

async function productBarcode(db: ReadDatabase, id: string) {
  const [product] = await db.select({ barcodeRaw: products.barcodeRaw }).from(products).where(eq(products.id, id));
  if (product === undefined) throw new NotFoundError('产品', id);
  return product;
}

function productBom(db: ReadDatabase, barcode: string) {
  return db.select().from(bomLines).where(eq(bomLines.productBarcodeRaw, barcode)).orderBy(bomLines.rowNo, bomLines.partCodeRaw);
}

async function finishedOwnerName(db: ReadDatabase, rows: readonly (typeof productContacts.$inferSelect)[]): Promise<string | null> {
  const contacts = rows.filter((row) => row.role === 'product_info');
  const userIds = contacts.flatMap(({ userId }) => userId === null ? [] : [userId]);
  const directory = userIds.length === 0 ? [] : await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, userIds));
  return productContactDisplay(contacts, new Map(directory.map(({ id, name }) => [id, name])));
}

function materialPartsOf(parts: readonly (typeof bomLines.$inferSelect)[], ownerByPart: ReadonlyMap<string, string> | undefined): ProductMaterialFacts['materialParts'] {
  return parts.map((row) => ({
    partCodeRaw: row.partCodeRaw,
    partName: row.partName,
    ...(ownerByPart === undefined ? {} : { ownerName: row.partCodeRaw === '' ? null : ownerByPart.get(row.partCodeRaw) ?? null }),
    links: { materialLines: 0, demandRows: 0, customerSupplied: 0, inTransit: 0 },
    usedByProducts: [],
    handlingHints: [],
  }));
}

function headerOf(parts: readonly (typeof bomLines.$inferSelect)[]) {
  const first = parts[0];
  if (first === undefined) return null;
  return { reorderCount: first.reorderCount, cumulativeQty: numberOrNull(first.cumulativeQty) };
}

function toProduct(row: typeof products.$inferSelect) {
  return {
    ...row,
    id: productId(row.id),
    importBatchId: entityIdOrNull(row.importBatchId),
    editedBy: entityIdOrNull(row.editedBy),
    fieldSources: sourcesOf(row.fieldSources),
    ...(Object.keys(row.workbookFieldSources).length === 0 ? {} : { workbookFieldSources: row.workbookFieldSources }),
    createdAt: instant(row.createdAt),
    updatedAt: instant(row.updatedAt),
    editedAt: row.editedAt === null ? null : instant(row.editedAt),
  };
}

function sourcesOf(value: unknown): Record<string, 'import' | 'workbench'> {
  if (typeof value !== 'object' || value === null) return {};
  const sources: Record<string, 'import' | 'workbench'> = {};
  for (const [key, item] of Object.entries(value)) if (item === 'import' || item === 'workbench') sources[key] = item;
  return sources;
}

function toImage(row: typeof productImages.$inferSelect) {
  return {
    ...row,
    id: entityId(row.id),
    productId: productId(row.productId),
    fileId: entityId(row.fileId),
    importBatchId: entityIdOrNull(row.importBatchId),
    uploadedBy: entityIdOrNull(row.uploadedBy),
    hiddenBy: entityIdOrNull(row.hiddenBy),
    slot: row.slot === 'outer' ? 'outer' as const : 'inner' as const,
    source: row.source === 'upload' ? 'upload' as const : 'import' as const,
  };
}

function toContact(row: typeof productContacts.$inferSelect) {
  return {
    ...row,
    productId: productId(row.productId),
    userId: entityIdOrNull(row.userId),
    updatedBy: entityId(row.updatedBy),
    role: contactRole(row.role),
    source: row.source === 'workbench' ? 'workbench' as const : 'import' as const,
    updatedAt: instant(row.updatedAt),
  };
}

function contactRole(value: string): 'product_info' | 'packaging' | 'purchasing' | 'production_coord' | 'quality' | 'warehouse' {
  if (value === 'product_info' || value === 'packaging' || value === 'purchasing' || value === 'production_coord' || value === 'quality' || value === 'warehouse') return value;
  return 'purchasing' as const;
}

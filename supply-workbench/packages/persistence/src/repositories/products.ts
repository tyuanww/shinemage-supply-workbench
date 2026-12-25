import { and, eq, inArray, isNull, ne, notExists, sql, type SQL } from 'drizzle-orm';
import { NotFoundError, StateConflictError } from '@sw/application/errors';
import type { BomLine, Product, ProductContact, ProductContactRole, ProductImage } from '@sw/domain';
import type { BomLineRepository } from '../../../application/src/ports/bom-line-repository.js';
import type { ProductContactRepository } from '../../../application/src/ports/product-contact-repository.js';
import type { ProductImageRepository } from '../../../application/src/ports/product-image-repository.js';
import type { ProductRepository } from '../../../application/src/ports/product-repository.js';
import type { AppDatabase } from '../client.js';
import { bomLines, productArchiveOwners, productContacts, productImages, products } from '../schema/archive.js';
import { entityId, entityIdOrNull, productId } from '../mappers/id.js';
import { numberOrNull } from '../mappers/number.js';
import { instant, instantOrNull } from '../mappers/time.js';
import { stampProductVersionChange } from './product-archive-versions.js';
import { violatesUnique } from './unique-violation.js';
import { importInsertChunks, importWriteChunks } from './import-write-chunks.js';

export function productRepository(db: AppDatabase): ProductRepository {
  return {
    async get(id) {
      const [key] = await db.select({ barcode: products.barcodeRaw }).from(products).where(eq(products.id, id)).limit(1);
      if (key === undefined) throw new NotFoundError('产品', id);
      await lockProductBarcodes(db, [key.barcode]);
      const found = await findProduct(db, eq(products.id, id));
      if (found === undefined) throw new NotFoundError('产品', id);
      return found;
    },
    find: (id) => findProduct(db, eq(products.id, id)),
    findByBarcode: (barcode) => findProductByBarcode(db, barcode),
    async findByBarcodes(barcodes) {
      const found: Product[] = [];
      for (const chunk of importInsertChunks(barcodes)) {
        const rows = await db.select().from(products).where(inArray(products.barcodeRaw, chunk));
        found.push(...rows.map(toProduct));
      }
      return found;
    },
    lockBarcodes: (barcodes) => lockProductBarcodes(db, barcodes),
    stampVersionChange: (change) => stampProductVersionChange(db, change),
    async save(entity) {
      await withBarcodeConflict(() => db.insert(products).values(entity).onConflictDoUpdate({ target: products.id, set: entity }));
    },
    saveMany: (entities) => saveProductRows(db, entities),
  };
}

async function saveProductRows(db: AppDatabase, entities: readonly Product[]): Promise<void> {
  for (const chunk of importWriteChunks(entities)) {
    await withBarcodeConflict(() => db.insert(products).values(chunk).onConflictDoUpdate({
      target: products.id,
      set: {
        createdAt: sql`excluded.created_at`, updatedAt: sql`excluded.updated_at`,
        barcodeRaw: sql`excluded.barcode_raw`, barcodeBase: sql`excluded.barcode_base`,
        filingName: sql`excluded.filing_name`, spuKey: sql`excluded.spu_key`, filingNo: sql`excluded.filing_no`,
        skuName: sql`excluded.sku_name`, netContent: sql`excluded.net_content`, casePack: sql`excluded.case_pack`,
        outerSize: sql`excluded.outer_size`, productLine: sql`excluded.product_line`,
        fieldSources: sql`excluded.field_sources`, workbookFieldSources: sql`excluded.workbook_field_sources`,
        importBatchId: sql`excluded.import_batch_id`, rowNo: sql`excluded.row_no`,
        editedBy: sql`excluded.edited_by`, editedAt: sql`excluded.edited_at`,
      },
    }));
  }
}

async function withBarcodeConflict(write: () => PromiseLike<unknown>): Promise<void> {
  try {
    await write();
  } catch (error) {
    if (violatesUnique(error, 'products_barcode_raw')) throw new StateConflictError('barcode_raw');
    throw error;
  }
}

export function bomLineRepository(db: AppDatabase): BomLineRepository {
  return {
    async listCurrentParts(productBarcodes, options) {
      if (productBarcodes.length === 0) return [];
      if (options?.lock === true) await lockProductBarcodes(db, productBarcodes);
      const current = await db.select({
        productBarcodeRaw: bomLines.productBarcodeRaw, productName: bomLines.productName,
        partCodeRaw: bomLines.partCodeRaw, partName: bomLines.partName,
        reorderCount: bomLines.reorderCount, cumulativeQty: bomLines.cumulativeQty, mergedFill: bomLines.mergedFill,
        importBatchId: bomLines.importBatchId, rowNo: bomLines.rowNo,
        ownerName: productArchiveOwners.ownerName,
      }).from(bomLines)
        .leftJoin(products, eq(products.barcodeRaw, bomLines.productBarcodeRaw))
        .leftJoin(productArchiveOwners, and(
          eq(productArchiveOwners.productId, products.id),
          eq(productArchiveOwners.partCodeRaw, bomLines.partCodeRaw),
        ))
        .where(sql`${bomLines.productBarcodeRaw} = any(${sql.param([...productBarcodes])}::text[])`)
        .orderBy(bomLines.productBarcodeRaw, bomLines.rowNo, bomLines.partCodeRaw);
      return current.map((row) => ({ ...row, importBatchId: entityId(row.importBatchId), cumulativeQty: numberOrNull(row.cumulativeQty) }));
    },
    async replace(productBarcodeRaw, lines) {
      await replaceBomLines({ db, productBarcodeRaw, lines: lines.map(bomInsert) });
    },
  };
}

function bomInsert(line: BomLine): typeof bomLines.$inferInsert {
  return { ...line, cumulativeQty: line.cumulativeQty === null ? null : String(line.cumulativeQty) };
}

export async function replaceBomLines({ db, productBarcodeRaw, lines }: { readonly db: AppDatabase; readonly productBarcodeRaw: string; readonly lines: readonly (typeof bomLines.$inferInsert)[] }): Promise<void> {
  await lockBom({ db, productBarcodeRaw });
  await db.delete(bomLines).where(eq(bomLines.productBarcodeRaw, productBarcodeRaw));
  if (lines.length > 0) await db.insert(bomLines).values([...lines]);
  await db.delete(productArchiveOwners).where(and(
    inArray(productArchiveOwners.productId, db.select({ id: products.id }).from(products).where(eq(products.barcodeRaw, productBarcodeRaw))),
    ne(productArchiveOwners.partCodeRaw, ''),
    notExists(db.select({ partCodeRaw: bomLines.partCodeRaw }).from(bomLines).where(and(
      eq(bomLines.productBarcodeRaw, productBarcodeRaw),
      eq(bomLines.partCodeRaw, productArchiveOwners.partCodeRaw),
    ))),
  ));
}

export async function lockBom({ db, productBarcodeRaw }: { readonly db: AppDatabase; readonly productBarcodeRaw: string }): Promise<void> {
  await db.execute(sql`select pg_advisory_xact_lock(hashtext('supply-bom'), hashtext(${productBarcodeRaw}))`);
}

export function productImageRepository(db: AppDatabase): ProductImageRepository {
  return {
    async get(id) {
      const found = await findImage(db, id);
      if (found === undefined) throw new NotFoundError('产品图片', id);
      return found;
    },
    async isVisible({ productId, imageId, fileId }) {
      const [visible] = await db.select({ id: productImages.id }).from(productImages).where(and(
        eq(productImages.id, imageId),
        eq(productImages.productId, productId),
        eq(productImages.fileId, fileId),
        isNull(productImages.hiddenAt),
      )).limit(1);
      return visible !== undefined;
    },
    async listByProduct(productId) {
      return (await db.select().from(productImages).where(eq(productImages.productId, productId))).map(toImage);
    },
    async listByProducts(productIds) {
      const images: ProductImage[] = [];
      for (const chunk of importInsertChunks(productIds)) {
        const rows = await db.select().from(productImages).where(inArray(productImages.productId, chunk));
        for (const row of rows) images.push(toImage(row));
      }
      return images;
    },
    async save(image) {
      await db.insert(productImages).values(image).onConflictDoUpdate({ target: productImages.id, set: image });
    },
    saveMany: (images) => saveImageRows(db, images),
  };
}

async function saveImageRows(db: AppDatabase, images: readonly ProductImage[]): Promise<void> {
  for (const chunk of importWriteChunks(images)) {
    await db.insert(productImages).values(chunk).onConflictDoUpdate({
      target: productImages.id,
      set: {
        productId: sql`excluded.product_id`, slot: sql`excluded.slot`, fileId: sql`excluded.file_id`,
        order: sql`excluded."order"`, source: sql`excluded.source`, importBatchId: sql`excluded.import_batch_id`,
        uploadedBy: sql`excluded.uploaded_by`, hiddenAt: sql`excluded.hidden_at`,
        hiddenBy: sql`excluded.hidden_by`, hiddenReason: sql`excluded.hidden_reason`,
      },
    });
  }
}

export function productContactRepository(db: AppDatabase): ProductContactRepository {
  return {
    async listByProduct(productId) {
      return (await db.select().from(productContacts).where(eq(productContacts.productId, productId))).map(toContact);
    },
    async listByProducts(productIds) {
      const contacts: ProductContact[] = [];
      for (const chunk of importInsertChunks(productIds)) {
        const rows = await db.select().from(productContacts).where(inArray(productContacts.productId, chunk));
        for (const row of rows) contacts.push(toContact(row));
      }
      return contacts;
    },
    async replaceProductInfo(people) {
      const ids = [...new Set(people.map(({ productId }) => productId))];
      for (const chunk of importInsertChunks(ids)) {
        await db.delete(productContacts).where(and(inArray(productContacts.productId, chunk), eq(productContacts.role, 'product_info')));
      }
      for (const chunk of importInsertChunks(people)) await db.insert(productContacts).values(chunk);
    },
    async replaceRole({ productId, role, people }: { readonly productId: string; readonly role: "packaging" | "quality" | "product_info" | "purchasing" | "production_coord" | "warehouse"; readonly people: readonly ProductContact[] }) {
      await db.delete(productContacts).where(and(eq(productContacts.productId, productId), eq(productContacts.role, role)));
      if (people.length === 0) return;
      await db.insert(productContacts).values([...people]);
    },
  };
}

async function findImage(db: AppDatabase, id: string): Promise<ProductImage | undefined> {
  const row = (await db.select().from(productImages).where(eq(productImages.id, id)))[0];
  return row === undefined ? undefined : toImage(row);
}

function toImage(row: typeof productImages.$inferSelect): ProductImage {
  return { ...row, id: entityId(row.id), productId: productId(row.productId), fileId: entityId(row.fileId), importBatchId: entityIdOrNull(row.importBatchId), uploadedBy: entityIdOrNull(row.uploadedBy), hiddenBy: entityIdOrNull(row.hiddenBy), slot: row.slot === 'outer' ? 'outer' : 'inner', source: row.source === 'upload' ? 'upload' : 'import', hiddenAt: instantOrNull(row.hiddenAt) };
}

function toContact(row: typeof productContacts.$inferSelect): ProductContact {
  return { ...row, productId: productId(row.productId), userId: entityIdOrNull(row.userId), updatedBy: entityId(row.updatedBy), role: contactRole(row.role), source: row.source === 'workbench' ? 'workbench' : 'import', updatedAt: instant(row.updatedAt) };
}

function contactRole(value: string): ProductContactRole {
  if (value === 'packaging' || value === 'purchasing' || value === 'production_coord' || value === 'quality' || value === 'warehouse') return value;
  return 'product_info';
}

export function findProductByBarcode(db: AppDatabase, barcode: string): Promise<Product | undefined> {
  return findProduct(db, eq(products.barcodeRaw, barcode));
}

export async function lockProductBarcodes(db: AppDatabase, barcodes: readonly string[]): Promise<void> {
  for (const chunk of importInsertChunks([...new Set(barcodes)].sort())) {
    await db.execute(sql`
      select pg_advisory_xact_lock(hashtext('supply-bom'), hashtext(barcode))
      from unnest(${sql.param(chunk)}::text[]) with ordinality as input(barcode, position)
      order by position
    `);
  }
}

async function findProduct(db: AppDatabase, match: SQL): Promise<Product | undefined> {
  const [row] = await db.select().from(products).where(match).limit(1);
  return row === undefined ? undefined : toProduct(row);
}

function toProduct(row: typeof products.$inferSelect): Product {
  const { workbookFieldSources, ...stored } = row;
  return {
    ...stored,
    id: productId(row.id),
    importBatchId: entityIdOrNull(row.importBatchId),
    editedBy: entityIdOrNull(row.editedBy),
    fieldSources: sourcesOf(row.fieldSources),
    ...(Object.keys(workbookFieldSources).length === 0 ? {} : { workbookFieldSources }),
    createdAt: instant(row.createdAt),
    updatedAt: instant(row.updatedAt),
    editedAt: instantOrNull(row.editedAt),
  };
}

function sourcesOf(value: unknown): Product['fieldSources'] {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  const sources: Record<string, 'import' | 'workbench'> = {};
  for (const [key, item] of Object.entries(value)) {
    if (item === 'import' || item === 'workbench') sources[key] = item;
  }
  return sources;
}

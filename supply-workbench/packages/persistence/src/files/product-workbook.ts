import path from 'node:path';
import { and, eq, isNull } from 'drizzle-orm';
import type { FileStore } from '../../../application/src/ports/file-store.js';
import type { AppDatabase } from '../client.js';
import { productImages } from '../schema/archive.js';
import { fileStore } from './local-disk.js';

export function productWorkbookImageStore(root: string): FileStore {
  return fileStore(path.resolve(root, 'product-workbook-previews'));
}

export function fileStoreWithProductWorkbookImages(root: string, db: AppDatabase): FileStore {
  const stored = fileStore(root);
  const workbooks = productWorkbookImageStore(root);
  return {
    put: stored.put,
    async read(id) {
      const original = await stored.read(id);
      if (original !== undefined) return original;
      return await hasVisibleProductImageFile(db, id) ? workbooks.read(id) : undefined;
    },
  };
}

export async function hasVisibleProductImageFile(db: AppDatabase, fileId: string): Promise<boolean> {
  const [visible] = await db.select({ id: productImages.id }).from(productImages)
    .where(and(eq(productImages.fileId, fileId), isNull(productImages.hiddenAt))).limit(1);
  return visible !== undefined;
}

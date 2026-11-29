import { entityId } from '@sw/domain';
import type { AddProductImage, AddProductImageDeps } from '../boundary.js';
import { authorize } from '../../shared/authorize.js';
import { assertProductImageUpload, saveProductImageUpload } from './product-image-upload.js';

export const makeAddProductImage =
  (deps: AddProductImageDeps): AddProductImage =>
  async (input, actor) => {
    authorize(actor, 'products.maintain');
    assertProductImageUpload(input.file);
    const at = deps.clock.now();
    const stored = await deps.files.put({ bytes: input.file.bytes, originalName: input.file.fileName, mime: input.file.mime });
    const imageId = deps.ids.next();
    await deps.uow.run(async (tx) => {
      await tx.products.stampVersionChange?.({ source: 'manual', actor, at });
      await tx.products.get(input.productId);
      const existing = await tx.productImages.listByProduct(input.productId);
      await saveProductImageUpload(tx, { actor, at, image: {
        id: imageId, productId: input.productId, slot: input.slot, fileId: entityId(stored.sha256),
        order: existing.filter((row) => row.slot === input.slot).length,
      } });
    });
    return { imageId };
  };

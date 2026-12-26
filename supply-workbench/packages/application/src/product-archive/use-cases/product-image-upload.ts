import { ATTACHMENT_MAX_BYTES, type ProductImage } from '@sw/domain';
import type { Actor } from '../../shared/actor.js';
import type { UnitOfWorkStores } from '../../ports/unit-of-work.js';
import { auditOf } from '../../shared/audit.js';
import { FileTooLargeError, FileTypeNotAllowedError } from '../../shared/errors.js';
import type { AddProductImageInput } from '../views.js';

const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

export function assertProductImageUpload(file: AddProductImageInput['file']): void {
  if (file.bytes.byteLength > ATTACHMENT_MAX_BYTES) throw new FileTooLargeError('attachment');
  if (!IMAGE_TYPES.includes(file.mime)) throw new FileTypeNotAllowedError();
}

type NewImage = Pick<ProductImage, 'id' | 'productId' | 'fileId' | 'slot' | 'order'>;

export async function saveProductImageUpload(tx: Pick<UnitOfWorkStores, 'productImages' | 'audit'>, input: { readonly image: NewImage; readonly actor: Actor; readonly at: string }): Promise<void> {
  const { actor, at } = input;
  const image: ProductImage = {
    ...input.image,
    source: 'upload',
    importBatchId: null,
    uploadedBy: actor.id,
    hiddenAt: null,
    hiddenBy: null,
    hiddenReason: null,
  };
  await tx.productImages.save(image);
  await tx.audit.record(auditOf({ action: 'product.image-add', subject: image, ctx: { actor, at, entity: '产品图片' } }));
}

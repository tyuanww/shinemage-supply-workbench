import { EDITABLE_PRODUCT_FIELDS, applyProductEdit, can, spuKey, type Product, type ProductId, type ProductImage, type ProductPatch, type ProductVersionDetail, type ProductVersionList, type StoredProductVersionSnapshot } from '@sw/domain';
import type { Clock } from '../../ports/clock.js';
import type { ProductImageRepository } from '../../ports/product-image-repository.js';
import type { ProductVersionKey, ProductVersionRepository, StoredProductVersion } from '../../ports/product-version-repository.js';
import type { UnitOfWork, UnitOfWorkStores } from '../../ports/unit-of-work.js';
import type { Actor } from '../../shared/actor.js';
import { auditOf } from '../../shared/audit.js';
import { authorize } from '../../shared/authorize.js';
import { NotFoundError, StateConflictError } from '../../shared/errors.js';
import { legacyRasterMime } from './legacy-raster-mime.js';

type VersionStores = Pick<UnitOfWorkStores, 'products' | 'productImages' | 'audit'> & { readonly productVersions: ProductVersionRepository };
type Image = { readonly bytes: Uint8Array; readonly mime: string };
type RestoreInput = ProductVersionKey & { readonly expectedVersion: number };
type Deps = {
  readonly versions: ProductVersionRepository;
  readonly productImages: Pick<ProductImageRepository, 'isVisible'>;
  readonly uow: UnitOfWork<VersionStores>;
  readonly clock: Clock;
  readonly readImage: (fileId: string) => Promise<Uint8Array | undefined>;
  readonly imageMime: (bytes: Uint8Array) => string | null;
};

type ProductVersionApi = {
  list(input: { readonly productId: ProductId; readonly before: number | undefined }, actor: Actor): Promise<ProductVersionList>;
  get(input: ProductVersionKey, actor: Actor): Promise<ProductVersionDetail>;
  image(input: ProductVersionKey & { readonly imageId: string }, actor: Actor): Promise<Image>;
  restore(input: RestoreInput, actor: Actor): Promise<{ readonly version: number }>;
};

export function makeProductArchiveVersions(deps: Deps): ProductVersionApi {
  return {
    async list(input, actor) {
      authorize(actor, 'products.read');
      const page = await deps.versions.list(input);
      if (page.items.length === 0 && (input.before === undefined || await deps.versions.latestVersion(input.productId) === undefined)) {
        throw new NotFoundError('产品', input.productId);
      }
      return page;
    },
    async get(input, actor) {
      authorize(actor, 'products.read');
      const key = can(actor, 'imports.write') ? { ...input, workbookReaderId: actor.id } : input;
      const { snapshot: { images, ...fields }, ...summary } = await requireVersion(deps.versions, key);
      return { ...summary, snapshot: { ...fields, images: images.map(({ id, slot, order }) => ({ id, slot, order })) } };
    },
    async image(input, actor) {
      authorize(actor, 'products.read');
      const { snapshot } = await requireVersion(deps.versions, input);
      const entry = snapshot.images.find(({ id }) => id === input.imageId);
      if (entry === undefined || !await deps.productImages.isVisible({
        productId: input.productId, imageId: entry.id, fileId: entry.fileId,
      })) throw new NotFoundError('版本产品图片', input.imageId);
      const image = await readImage(deps, entry.fileId);
      if (image === undefined) throw new NotFoundError('版本产品图片', input.imageId);
      return image;
    },
    restore: (input, actor) => restoreVersion(deps, { input, actor }),
  };
}

async function requireVersion(versions: ProductVersionRepository, input: Parameters<ProductVersionRepository['find']>[0]): Promise<StoredProductVersion> {
  const version = await versions.find(input);
  if (version === undefined) throw new NotFoundError('产品版本', String(input.version));
  return version;
}

async function readImage(deps: Deps, fileId: string): Promise<Image | undefined> {
  const bytes = await deps.readImage(fileId);
  const mime = bytes === undefined ? null : deps.imageMime(bytes) ?? legacyRasterMime(bytes);
  return bytes === undefined || mime === null ? undefined : { bytes, mime };
}

async function restoreVersion(deps: Deps, { input, actor }: { readonly input: RestoreInput; readonly actor: Actor }): Promise<{ readonly version: number }> {
  authorize(actor, 'products.maintain');
  return deps.uow.run(async (tx) => {
    const current = await tx.products.get(input.productId);
    const latest = await tx.productVersions.latestVersion(input.productId);
    if (latest !== input.expectedVersion) throw new StateConflictError('stale_product_version');
    const { snapshot } = await requireVersion(tx.productVersions, input);
    if (snapshot.barcodeRaw !== current.barcodeRaw) throw new StateConflictError('product_version_barcode_changed');
    const at = deps.clock.now();
    const patch = restoredFields({ current, snapshot });
    const images = await restoredImages(deps, { snapshot, current: await tx.productImages.listByProduct(input.productId), actor, at });
    if (Object.keys(patch).length === 0 && images.length === 0) return { version: latest };
    await tx.productVersions.stampChange({ source: 'restore', actor, at, restoredFrom: input.version });
    if (Object.keys(patch).length > 0) {
      const edited = applyProductEdit({ current, patch, editor: { by: actor.id, at } });
      await tx.products.save({ ...edited, spuKey: spuKey(edited.filingName), updatedAt: at });
    }
    for (const image of images) await tx.productImages.save(image);
    const version = latest + 1;
    await tx.audit.record(auditOf({ action: 'product.version-restore', subject: current, ctx: {
      actor, at, entity: '产品', before: { version: latest }, after: { version, restoredFrom: input.version },
    } }));
    return { version };
  });
}

function restoredFields({ current, snapshot }: { readonly current: Product; readonly snapshot: StoredProductVersionSnapshot }): ProductPatch {
  const patch: ProductPatch = {};
  for (const field of EDITABLE_PRODUCT_FIELDS) {
    if (current[field] !== snapshot[field]) patch[field] = snapshot[field];
  }
  return patch;
}

async function restoredImages(deps: Deps, { current, snapshot, actor, at }: {
  readonly current: readonly ProductImage[]; readonly snapshot: StoredProductVersionSnapshot; readonly actor: Actor; readonly at: string;
}): Promise<ProductImage[]> {
  const desired = new Map(snapshot.images.map((image) => [image.id, image]));
  const changes: ProductImage[] = [];
  for (const image of current) {
    const target = desired.get(image.id);
    const change = await restoredImage(deps, { image, target, actor, at });
    if (change !== undefined) changes.push(change);
    desired.delete(image.id);
  }
  if (desired.size > 0) throw new StateConflictError('missing_product_version_image');
  return changes;
}

async function restoredImage(deps: Deps, { image, target, actor, at }: {
  readonly image: ProductImage; readonly target: StoredProductVersionSnapshot['images'][number] | undefined; readonly actor: Actor; readonly at: string;
}): Promise<ProductImage | undefined> {
  if (target === undefined) {
    return image.hiddenAt === null ? { ...image, hiddenAt: at, hiddenBy: actor.id, hiddenReason: '档案版本恢复' } : undefined;
  }
  if (image.fileId !== target.fileId || (image.hiddenAt !== null && await readImage(deps, target.fileId) === undefined)) {
    throw new StateConflictError('missing_product_version_image');
  }
  if (image.hiddenAt === null && image.slot === target.slot && image.order === target.order) return undefined;
  return { ...image, slot: target.slot, order: target.order, hiddenAt: null, hiddenBy: null, hiddenReason: null };
}

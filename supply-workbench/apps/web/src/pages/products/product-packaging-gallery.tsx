import { Image, Typography } from 'antd';
import { ImageOff } from 'lucide-react';
import { useState } from 'react';
import type { ProductOverview } from '@sw/contracts';
import { imageSlotLabel } from '@sw/domain';

type ProductImage = ProductOverview['images'][number];
type Slot = ProductImage['slot'];
type SlotGallery = {
  readonly slot: Slot;
  readonly images: readonly ProductImage[];
  readonly emptyText: string;
};

function packagingSlot(slot: Slot, images: ProductOverview['images']): SlotGallery {
  const all = images.filter(image => image.slot === slot);
  return { slot, images: all.filter(image => !image.hidden), emptyText: all.length > 0 ? '暂无可见图片' : '原档未附图' };
}

function imagePath(image: ProductImage): string {
  return `/files/${encodeURIComponent(image.fileId)}`;
}

export function ProductPackagingGallery({ overview }: { readonly overview: ProductOverview }) {
  const [selectedId, selectImage] = useState<string | null>(null);
  const slots = [packagingSlot('outer', overview.images), packagingSlot('inner', overview.images)];
  const selectedSlot = slots.find(({ images }) => images.some(({ id }) => id === selectedId)) ??
    slots.find(({ images }) => images.length > 0);
  const activeImage = selectedSlot?.images.find(({ id }) => id === selectedId) ?? selectedSlot?.images[0];
  return <section aria-label="包装图片" className="dossier-packaging-gallery">
    <Typography.Title level={2}>包装图片</Typography.Title>
    <div className="dossier-gallery-display">
      {activeImage === undefined ? <GalleryPlaceholder>暂无包装图片</GalleryPlaceholder> :
        <GalleryPhoto key={activeImage.id} image={activeImage} name={overview.product.skuName.value ?? '产品'} />}
    </div>
    <div role="group" aria-label="包装图片槽位" className="dossier-gallery-slots">
      {slots.map(gallery => <GallerySlot key={gallery.slot} gallery={gallery}
        isSelected={gallery.slot === activeImage?.slot} onSelect={selectImage} />)}
    </div>
    {selectedSlot !== undefined && selectedSlot.images.length > 1 ? <GalleryAlternates gallery={selectedSlot}
      selectedId={activeImage?.id} onSelect={selectImage} /> : null}
  </section>;
}

function GallerySlot({ gallery, isSelected, onSelect }: {
  readonly gallery: SlotGallery; readonly isSelected: boolean; readonly onSelect: (id: string) => void;
}) {
  const first = gallery.images[0];
  const label = imageSlotLabel(gallery.slot);
  return <button type="button" className="dossier-gallery-slot" aria-pressed={isSelected}
    disabled={first === undefined} onClick={() => { if (first !== undefined) onSelect(first.id); }}>
    <span className="dossier-gallery-slot-thumbnail">
      {first === undefined ? <ImageOff size={20} aria-hidden /> : <GalleryThumbnail key={first.id} image={first} />}
    </span>
    <span>{label}</span>
    {first === undefined ? <small>{gallery.emptyText}</small> : null}
  </button>;
}

function GalleryAlternates({ gallery, selectedId, onSelect }: {
  readonly gallery: SlotGallery; readonly selectedId: string | undefined; readonly onSelect: (id: string) => void;
}) {
  const label = imageSlotLabel(gallery.slot);
  return <div role="group" aria-label={`${label}图片`} className="dossier-gallery-alternates">
    {gallery.images.map((image, index) => <button key={image.id} type="button" aria-label={`${label}第 ${index + 1} 张`}
      aria-pressed={selectedId === image.id} onClick={() => onSelect(image.id)}>
      <GalleryThumbnail image={image} />
    </button>)}
  </div>;
}

function GalleryThumbnail({ image }: { readonly image: ProductImage }) {
  const [hasError, setError] = useState(false);
  return hasError ? <ImageOff size={20} aria-hidden /> :
    <img src={imagePath(image)} alt="" loading="lazy" onError={() => setError(true)} />;
}

function GalleryPhoto({ image, name }: { readonly image: ProductImage; readonly name: string }) {
  const [hasError, setError] = useState(false);
  return hasError ? <GalleryPlaceholder>图片加载失败</GalleryPlaceholder> :
    <Image src={imagePath(image)} alt={`${name} · ${imageSlotLabel(image.slot)}`}
      onError={() => setError(true)} width="100%" height="100%" />;
}

function GalleryPlaceholder({ children }: { readonly children: string }) {
  return <div className="dossier-gallery-placeholder"><ImageOff size={24} aria-hidden /><span>{children}</span></div>;
}

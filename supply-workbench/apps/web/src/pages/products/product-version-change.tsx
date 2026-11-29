import { useEffect, useRef, useState } from 'react';
import type { ProductVersionDetail, ProductVersionImage } from '@sw/contracts';
import { imageSlotLabel } from '@sw/domain';
import { packagingSlots, sameVersionImages, slotImages, useProductVersionComparison, versionFields, versionImagePath, type ProductVersionDetails } from './product-version-data.js';

type Props = {
  readonly details: ProductVersionDetails;
  readonly version: number;
  readonly previous: number | undefined;
};

type ChangedImage = {
  readonly version: number;
  readonly image: ProductVersionImage;
  readonly label: string;
};

export function ProductVersionChange(props: Props) {
  const target = useRef<HTMLDivElement>(null);
  const [isNearViewport, setNearViewport] = useState(false);
  useEffect(() => {
    if (target.current === null) return;
    if (typeof IntersectionObserver === 'undefined') {
      setNearViewport(true);
      return;
    }
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      setNearViewport(true);
      observer.disconnect();
    }, { rootMargin: '160px' });
    observer.observe(target.current);
    return () => observer.disconnect();
  }, []);
  return <div className="dossier-version-change" ref={target}>{isNearViewport && <SnapshotChange {...props} />}</div>;
}

function SnapshotChange({ details, version, previous }: Props) {
  const { state } = useProductVersionComparison({ details, selected: previous ?? version, current: version });
  if (state.kind !== 'ready') return null;
  const { selected, current } = state.value;
  const { fields, images } = snapshotChanges(previous === undefined ? null : selected, current);
  return <>
    {fields.length > 0 && <p>变更了{fields.join('、')}。</p>}
    {images.length > 0 && <div className="dossier-version-change-images">
      {images.slice(0, 4).map(({ image, version, label }) => {
        const src = versionImagePath({ path: details.path, version, image });
        return <ChangeThumbnail key={src} src={src} label={label} />;
      })}
    </div>}
  </>;
}

function snapshotChanges(before: ProductVersionDetail | null, after: ProductVersionDetail) {
  const fields = before === null ? [] :
    versionFields.filter(([key]) => before.snapshot[key] !== after.snapshot[key]).map(([, label]) => label);
  const images: ChangedImage[] = [];
  for (const slot of packagingSlots) {
    const label = imageSlotLabel(slot);
    const previous = slotImages(before?.snapshot.images ?? [], slot);
    const current = slotImages(after.snapshot.images, slot);
    if (sameVersionImages(previous, current)) continue;
    if (before !== null) fields.push(label);
    const added = current.filter(image => !previous.some(item => item.id === image.id));
    const removed = previous.filter(image => !current.some(item => item.id === image.id));
    images.push(...added.map(image => ({ version: after.version, image, label: `${label}新增图片` })));
    if (before !== null) {
      images.push(...removed.map(image => ({ version: before.version, image, label: `${label}移出图片` })));
    }
    if (added.length === 0 && removed.length === 0) {
      images.push(...current.map(image => ({ version: after.version, image, label: `${label}调整顺序图片` })));
    }
  }
  return { fields, images };
}

function ChangeThumbnail({ src, label }: { readonly src: string; readonly label: string }) {
  const [hasFailed, setFailed] = useState(false);
  return hasFailed ?
    <span className="dossier-version-change-unavailable">图片无法读取</span> :
    <img src={src} alt={label} width={56} height={56} loading="lazy" onError={() => setFailed(true)} />;
}

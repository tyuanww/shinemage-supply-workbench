import type { ProductCard } from '@sw/contracts';
import { imageSlotLabel } from '@sw/domain';
import { Typography } from 'antd';
import { ArrowUpRight, ImageOff } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router';
import { ProductBarcode, ProductVariantTag, thumbnailSrc, useCatalogProductLink } from './product-cards.js';
import './product-showcase.css';

export function ProductShowcase({ items, exactBarcode }: { readonly items: readonly ProductCard[]; readonly exactBarcode: string }) {
  const grid = useShowcaseReveals(items);
  return <ul ref={grid} className="dossier-showcase-grid" aria-label="产品橱窗" role="list">
    {items.map(item => <li key={item.id}><ShowcaseProduct item={item} exactBarcode={exactBarcode} /></li>)}
  </ul>;
}

function useShowcaseReveals(items: readonly ProductCard[]) {
  const grid = useRef<HTMLUListElement>(null);
  useEffect(() => {
    const list = grid.current;
    if (list === null || typeof IntersectionObserver === 'undefined') return;
    const cards = Array.from(list.children).filter(card => card instanceof HTMLLIElement);
    const observer = new IntersectionObserver(entries => {
      const intersections = new Map(entries.map(entry => [entry.target, entry.isIntersecting]));
      const stagger = Math.min(40, 160 / Math.max(1, entries.length - 1));
      let position = 0;
      for (const card of cards) {
        const isIntersecting = intersections.get(card);
        if (isIntersecting === undefined) continue;
        const hasFocus = card.matches(':focus-within');
        if (!isIntersecting && !hasFocus) {
          card.dataset.reveal = 'pending';
          continue;
        }
        observer.unobserve(card);
        if (card.dataset.reveal === 'pending' && !hasFocus) {
          card.style.setProperty('--dossier-reveal-delay', `${position * stagger}ms`);
          position += 1;
          card.dataset.reveal = 'entered';
        } else {
          card.dataset.reveal = 'visible';
        }
      }
    });
    for (const card of cards) {
      const state = card.dataset.reveal;
      if (state === undefined || state === 'pending') observer.observe(card);
    }
    return () => {
      observer.disconnect();
      observer.takeRecords();
    };
  }, [items]);
  return grid;
}

function ShowcaseProduct({ item, exactBarcode }: { readonly item: ProductCard; readonly exactBarcode: string }) {
  const link = useCatalogProductLink(item.id);
  const label = useId();
  const barcode = useId();
  return <Link {...link} className="dossier-showcase-link" aria-labelledby={label} aria-describedby={barcode}>
    <article className="dossier-showcase-card">
      <ProductCover item={item} />
      <header className="dossier-showcase-identity">
        <ArrowUpRight className="dossier-showcase-arrow" size={16} aria-hidden="true" />
        <Typography.Title className="dossier-showcase-name" level={2} id={label}>{item.skuName}</Typography.Title>
        <div className="dossier-showcase-barcode" id={barcode}>
          <ProductBarcode item={item} exactBarcode={exactBarcode} />
          <ProductVariantTag isChannelVariant={item.isChannelVariant} />
        </div>
      </header>
      <dl className="dossier-showcase-spec">
        <div><dt>净含量</dt><dd>{item.netContent ?? '—'}</dd></div>
        <div><dt>箱规</dt><dd>{item.casePack ?? '—'}</dd></div>
      </dl>
      <p className="dossier-showcase-owner"><span>负责人</span> {item.ownerName ?? '未指定'}</p>
    </article>
  </Link>;
}

type ProductCoverFields = Pick<ProductCard, 'packagingImages' | 'thumbnail'>;

export function ProductCover({ item }: { readonly item: ProductCoverFields }) {
  const [failed, setFailed] = useState<readonly string[]>([]);
  const image = showcaseCovers(item).find(candidate => !failed.includes(candidate.src));
  return image === undefined ? <div className="dossier-showcase-placeholder">
    <ImageOff size={26} aria-hidden="true" />{failed.length > 0 ? '包装图暂不可用' : '暂无包装图'}
  </div> : <img className="dossier-showcase-cover" src={image.src} alt={image.label} loading="lazy" decoding="async"
    onError={() => setFailed(previous => [...previous, image.src])} />;
}

export function hasShowcaseCover(item: ProductCoverFields): boolean {
  return showcaseCovers(item).length > 0;
}

function showcaseCovers({ packagingImages, thumbnail }: ProductCoverFields) {
  const preferred = ['outer', 'inner'].map(slot => packagingImages?.find(image => image.slot === slot));
  const covers = new Map<string, { readonly src: string; readonly label: string }>();
  for (const image of [...preferred, thumbnail]) {
    if (image == null) continue;
    const src = thumbnailSrc(image);
    if (src !== null && !covers.has(src)) covers.set(src, { src, label: image.slot === undefined ? '包装图' : imageSlotLabel(image.slot) });
  }
  return [...covers.values()];
}

import type { ProductCard } from '@sw/contracts';
import { Typography } from 'antd';
import { ArrowUpRight, ChevronDown, ChevronUp } from 'lucide-react';
import { type FocusEvent, type PointerEvent, useEffect, useEffectEvent, useId, useRef, useState, useSyncExternalStore } from 'react';
import { Link } from 'react-router';
import { useCatalogProductLink } from './product-cards.js';
import { mountProductRail } from './product-rail-scroll.js';
import { ProductCover } from './product-showcase.js';
import './product-showcase-rail.css';

const reducedMotion = '(prefers-reduced-motion: reduce)';

export function ProductPreviewRail({ items }: { readonly items: readonly ProductCard[] }) {
  const id = useId();
  const { rail, track, controller, announcement, interaction } = useProductPreview(items);
  if (items.length === 0) return null;
  return <section ref={rail} className="dossier-hero-rail" aria-label="产品速览" aria-roledescription="轮播" {...interaction}>
    <div className="dossier-hero-rail-head">
      <Typography.Title level={2}>产品速览</Typography.Title>
      {items.length > 1 ? <RailControls trackId={id} move={direction => controller.current?.move(direction)} /> : null}
    </div>
    <ol id={id} ref={track} className="dossier-hero-track" role="list" data-single={items.length === 1}>
      {items.map((item, index) => <li key={item.id}>
        <div role="group" aria-roledescription="轮播项" aria-label={`第 ${index + 1} 款，共 ${items.length} 款`}>
          <PreviewProduct item={item} />
        </div>
      </li>)}
    </ol>
    <p className="dossier-hero-status" role="status">{announcement}</p>
  </section>;
}

function useProductPreview(items: readonly ProductCard[]) {
  const sequence = items.map(item => item.id).join(',');
  const { rail, isInView } = useVisibility(items.length > 0);
  const track = useRef<HTMLOListElement>(null);
  const controller = useRef<ReturnType<typeof mountProductRail>>(null);
  const [announcement, setAnnouncement] = useState('');
  const { isInteracting, interaction } = useRailInteraction(target => controller.current?.reveal(target));
  const shouldReduce = useSyncExternalStore(watchMotion, preferReducedMotion, () => true);
  const isPlaying = items.length > 1 && !shouldReduce && !isInteracting && isInView;
  const announce = useEffectEvent((index: number) => {
    const item = items[index];
    if (item !== undefined) setAnnouncement(`第 ${index + 1} 款，共 ${items.length} 款：${item.skuName}`);
  });
  useEffect(() => {
    if (track.current === null) return;
    const mounted = mountProductRail(track.current, index => announce(index));
    controller.current = mounted;
    return () => { mounted.dispose(); controller.current = null; };
  }, [sequence]);
  useEffect(() => controller.current?.setPlaying(isPlaying), [isPlaying, sequence]);
  return { rail, track, controller, announcement, interaction };
}

function useVisibility(hasItems: boolean) {
  const rail = useRef<HTMLElement>(null);
  const [isInView, setInView] = useState(false);
  useEffect(() => {
    if (rail.current === null || !hasItems || typeof IntersectionObserver === 'undefined') return;
    const threshold = .25;
    const observer = new IntersectionObserver(([entry]) => setInView((entry?.intersectionRatio ?? 0) >= threshold), { threshold });
    observer.observe(rail.current);
    return () => observer.disconnect();
  }, [hasItems]);
  return { rail, isInView };
}

function useRailInteraction(reveal: (target: HTMLElement) => void) {
  const [hasFocus, setHasFocus] = useState(false);
  const [isHovered, setHovered] = useState(false);
  return {
    isInteracting: hasFocus || isHovered,
    interaction: {
      onPointerEnter(event: PointerEvent<HTMLElement>) {
        if (event.pointerType === 'mouse' || event.pointerType === 'pen') setHovered(true);
      },
      onPointerLeave() { setHovered(false); },
      onFocusCapture(event: FocusEvent<HTMLElement>) {
        setHasFocus(true);
        if (event.target.matches(':focus-visible')) reveal(event.target);
      },
      onBlurCapture(event: FocusEvent<HTMLElement>) {
        if (!event.currentTarget.contains(event.relatedTarget)) setHasFocus(false);
      },
    },
  };
}

function RailControls({ trackId, move }: {
  readonly trackId: string;
  readonly move: (direction: -1 | 1) => void;
}) {
  return <div className="dossier-hero-controls">
    <button type="button" className="dossier-hero-control" aria-label="上一款产品" aria-controls={trackId} onClick={() => move(-1)}>
      <ChevronUp className="dossier-hero-direction" aria-hidden size={16} />
    </button>
    <button type="button" className="dossier-hero-control" aria-label="下一款产品" aria-controls={trackId} onClick={() => move(1)}>
      <ChevronDown className="dossier-hero-direction" aria-hidden size={16} />
    </button>
  </div>;
}

function PreviewProduct({ item }: { readonly item: ProductCard }) {
  const link = useCatalogProductLink(item.id, 'showcase-rail');
  const title = useId();
  const callToAction = useId();
  const detail = item.netContent === null ? item.barcodeRaw : item.netContent;
  return <Link {...link} className="dossier-hero-preview" aria-labelledby={`${callToAction} ${title}`}>
    <ProductCover item={item} />
    <div className="dossier-hero-preview-copy">
      <b id={title}>{item.skuName}</b>
      <span className="dossier-hero-preview-spec">{detail}</span>
      <span id={callToAction} className="dossier-hero-preview-action">查看档案 <ArrowUpRight aria-hidden size={14} /></span>
    </div>
  </Link>;
}

function preferReducedMotion() {
  return window.matchMedia(reducedMotion).matches;
}

function watchMotion(listener: () => void) {
  const media = window.matchMedia(reducedMotion);
  media.addEventListener('change', listener);
  return () => media.removeEventListener('change', listener);
}

import type { ProductCard } from '@sw/contracts';
import { Button, Typography } from 'antd';
import { ArrowDown, ArrowUpRight } from 'lucide-react';
import { Link } from 'react-router';
import { useCatalogProductLink } from './product-cards.js';
import { ProductPreviewRail } from './product-showcase-rail.js';
import { hasShowcaseCover, ProductCover } from './product-showcase.js';
import './product-showcase-hero.css';

const previewLimit = 6;

export function ProductShowcaseHero({ items, onBrowse }: {
  readonly items: readonly ProductCard[];
  readonly onBrowse: () => void;
}) {
  const featured = items.find(hasShowcaseCover);
  return <div className="dossier-hero">
    <div className="dossier-hero-layout">
      <section className="dossier-hero-banner" aria-label="浏览产品档案">
        <img className="dossier-hero-studio" src="/product-showcase-studio-amethyst.webp" alt="" fetchPriority="high" decoding="async" />
        <div className="dossier-hero-banner-copy">
          <Typography.Title level={2}>按包装找产品</Typography.Title>
          <p>看内外包装，核对条码和规格，再打开商品档案。</p>
          <Button className="dossier-hero-browse" icon={<ArrowDown aria-hidden size={16} />} iconPlacement="end" onClick={onBrowse}>
            浏览全部产品
          </Button>
        </div>
        {featured !== undefined && <FeaturedProduct key={featured.id} item={featured} />}
      </section>
      <ProductPreviewRail items={items.slice(0, previewLimit)} />
    </div>
  </div>;
}

function FeaturedProduct({ item }: { readonly item: ProductCard }) {
  const link = useCatalogProductLink(item.id, 'showcase-banner');
  return <Link {...link} className="dossier-hero-feature" aria-label={'查看包装档案 · ' + item.skuName}>
    <ProductCover item={item} />
    <span><b>{item.skuName}</b><ArrowUpRight aria-hidden size={15} /></span>
  </Link>;
}

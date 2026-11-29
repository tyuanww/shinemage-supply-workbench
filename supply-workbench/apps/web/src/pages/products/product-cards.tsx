import { Flex, Tag, Typography } from 'antd';
import type { ReactNode } from 'react';
import { useLocation } from 'react-router';
import type { ProductCard } from '@sw/contracts';
import { comparableBarcode } from '@sw/domain';
import { useDetailFocusLink } from '../../shared/hooks/detail-return-focus.js';
import { brand, fontSize, space, statusColor, topBar } from '../../theme/tokens.js';
import { catalogProductPath } from './product-catalog-url.js';

export function thumbnailSrc(thumbnail: { readonly fileId: string } | null): string | null {
  return thumbnail === null ? null : `/files/${encodeURIComponent(thumbnail.fileId)}`;
}

export function filingText(value: string | null | undefined): string {
  return value?.trim() || '待补充';
}

export function useCatalogProductLink(id: string, source?: string) {
  const { search } = useLocation();
  const to = catalogProductPath(id);
  const focus = useDetailFocusLink(to, source === undefined ? undefined : `${source}:${id}`);
  return { to, ...focus, state: { ...focus.state, catalogSearch: search }, style: { scrollMarginBlockStart: topBar + space[2] } };
}

export function ProductVariantTag({ isChannelVariant }: { readonly isChannelVariant: boolean }) {
  const tone = isChannelVariant ? statusColor.info : statusColor.neutral;
  return <Tag style={{ flexShrink: 0, marginInlineEnd: 0, color: tone.text, background: tone.bg, borderColor: tone.border }}>
    {isChannelVariant ? '渠道装' : '普通装'}
  </Tag>;
}

export function ProductBarcode({ item, exactBarcode }: { readonly item: ProductCard; readonly exactBarcode: string }): ReactNode {
  const isExact = exactBarcode !== '' && comparableBarcode(item.barcodeRaw) === comparableBarcode(exactBarcode);
  const suffix = item.isChannelVariant ? item.barcodeRaw.match(/-[0-9]+$/)?.[0] : undefined;
  return (
    <Flex align="center" wrap gap={space[1]}>
      <Typography.Text strong={isExact} style={{ fontSize: fontSize.table, fontVariantNumeric: 'tabular-nums' }}>{suffix ? <>{item.barcodeRaw.slice(0, -suffix.length)}<strong className="dossier-suffix">{suffix}</strong></> : item.barcodeRaw}</Typography.Text>
      {isExact ? <Tag style={{ background: brand[100], color: brand[800], marginInlineEnd: 0 }}>条码精确匹配</Tag> : null}
    </Flex>
  );
}

export function ProductPackagingText({ item }: { readonly item: Pick<ProductCard, 'netContent' | 'casePack'> }) {
  return (
    <Typography.Text type="secondary" style={{ fontSize: fontSize.meta }}>
      净含量 {item.netContent ?? '—'} · 箱规 {item.casePack ?? '—'}
    </Typography.Text>
  );
}

import type { FactoryRowMatchRef, OrderLineMatchRef } from './views.js';
import type { FactoryMatchKeys, FactoryReviewMatchBasis } from '../ports/factory-link-views.js';

type Tier = {
  readonly basis: FactoryReviewMatchBasis;
  readonly key: keyof FactoryMatchKeys;
};

const TIERS: readonly Tier[] = [
  { basis: 'po', key: 'poNorm' },
  { basis: 'item_code', key: 'itemCodeNorm' },
  { basis: 'barcode', key: 'barcodeNorm' },
];

export type FactoryMatch =
  | { readonly kind: 'matched'; readonly row: FactoryRowMatchRef; readonly line: OrderLineMatchRef; readonly basis: FactoryReviewMatchBasis }
  | { readonly kind: 'conflict'; readonly row: FactoryRowMatchRef }
  | { readonly kind: 'none'; readonly row: FactoryRowMatchRef };

/** 单行匹配：PO 优先；命中多个时用品号、条码逐级收窄；仍不唯一就是冲突。 */
export function matchFactoryRow(row: FactoryRowMatchRef, lines: readonly OrderLineMatchRef[]): FactoryMatch {
  const result = factoryMatchCandidates(row, lines);
  if (result === null) return { kind: 'none', row };
  const [line] = result.lines;
  if (line === undefined || result.lines.length !== 1) return { kind: 'conflict', row };
  return { kind: 'matched', row, line, basis: result.basis };
}

export function factoryMatchCandidates<T extends FactoryMatchKeys>(row: FactoryMatchKeys, lines: readonly T[]) {
  let candidates = lines;
  let basis: FactoryReviewMatchBasis | null = null;
  for (const tier of TIERS) {
    const key = textOf(row[tier.key]);
    if (key === null) continue;
    // 已收窄的池子没有被这个键命中时，保留池子交给后面的键继续收窄。
    const hits = candidates.filter((line) => textOf(line[tier.key]) === key);
    if (hits.length === 0) continue;
    basis = tier.basis;
    candidates = hits;
    if (hits.length === 1) break;
  }
  return basis === null ? null : { basis, lines: candidates };
}

/** 同一订单行只接受一个工厂行；后来的行记为冲突，避免重复关联。 */
export function planFactoryLinks(input: { readonly orderLines: readonly OrderLineMatchRef[]; readonly factoryRows: readonly FactoryRowMatchRef[] }): readonly FactoryMatch[] {
  const claimed = new Set<string>();
  const results: FactoryMatch[] = [];
  for (const row of input.factoryRows) {
    if (row.linkStatus === 'manual') continue;
    const result = matchFactoryRow(row, input.orderLines);
    if (result.kind === 'matched') {
      if (claimed.has(result.line.orderLineId)) {
        results.push({ kind: 'conflict', row });
        continue;
      }
      claimed.add(result.line.orderLineId);
    }
    results.push(result);
  }
  return results;
}

function textOf(value: string | null): string | null {
  if (value === null) return null;
  const text = value.trim();
  return text === '' ? null : text;
}

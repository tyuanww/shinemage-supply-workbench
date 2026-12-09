import type { QueueFacts } from '../../features/shell/index.js';
import { writeUrlState } from '../../shared/hooks/url-state.js';

export const MASTER_TABS = [
  { key: 'aliases', label: '别名审核' },
  { key: 'multi', label: '一号多名' },
  { key: 'owner-map', label: '负责人映射' },
  { key: 'factory-link', label: '工厂关联' },
] as const;

export type MasterTabKey = (typeof MASTER_TABS)[number]['key'];

export function masterTabOf(value: string | null): MasterTabKey {
  if (value === 'unlinked') return 'factory-link';
  return MASTER_TABS.find((item) => item.key === value)?.key ?? 'aliases';
}

export function preferredMasterTab(queue: QueueFacts): MasterTabKey {
  if (queue.kind === 'pending') return 'aliases';
  if (queue.kind === 'known' && queue.aliases > 0) return 'aliases';
  if ((queue.factoryPending ?? 0) > 0) return 'factory-link';
  return queue.kind === 'known' && queue.multiName > 0 ? 'multi' : 'aliases';
}

export function writeMasterTab(search: string, key: MasterTabKey): string {
  return writeUrlState(search, { tab: key, scope: null, importBatchId: null, aliasPage: null, drawer: null, aliasId: null });
}

const factoryTitles = { actionable: '工厂待处理', active: '当前关联诊断', historical: '历史关联诊断' };

export type FactoryReviewScope = keyof typeof factoryTitles;

export function factoryLinkScopeOf(value: string | null): FactoryReviewScope {
  return value === 'active' || value === 'historical' ? value : 'actionable';
}

export function masterTitle(tab: MasterTabKey, scope: FactoryReviewScope): string {
  if (tab === 'factory-link') return factoryTitles[scope];
  return MASTER_TABS.find((item) => item.key === tab)?.label ?? '别名审核';
}

export function masterBreadcrumb(params: URLSearchParams): readonly string[] {
  if (!params.has('tab') && !params.has('importBatchId')) return ['关联待处理'];
  return ['关联待处理', masterTitle(masterTabOf(params.get('tab')), factoryLinkScopeOf(params.get('scope')))];
}

export function reviewBatchId(params: URLSearchParams, { tab, scope }: {
  readonly tab: MasterTabKey | null;
  readonly scope: FactoryReviewScope;
}): string | null {
  return tab === 'aliases' || (tab === 'factory-link' && scope === 'actionable') ? params.get('importBatchId') : null;
}

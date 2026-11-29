import { CarOutlined, FileDoneOutlined, InboxOutlined, ShopOutlined } from '@ant-design/icons';
import { arrivalShortcutPath } from '../../features/today/index.js';
import { TodayMetricStrip, type TodayMetricItem } from './TodayMetricStrip.js';
import type { ActionPageControls } from './ActionControls.js';

export function TodayActionSummary({ page, search, onArrivals, onPending }: {
  readonly page: ActionPageControls;
  readonly search: string;
  readonly onArrivals: (path: string) => void;
  readonly onPending: () => void;
}) {
  const { paging, work } = page;
  const items: readonly TodayMetricItem[] = [
    { key: 'chase', label: '工厂催货', icon: <ShopOutlined />, value: paging.chaseCounts?.all ?? '—', unit: ' 批',
      action: { isActive: work === 'factory_chase', select: () => page.onWork(work === 'factory_chase' ? undefined : 'factory_chase') } },
    { key: 'arrivals', label: '在途待收', icon: <CarOutlined />, value: paging.arrivalCount ?? '—', unit: ' 批', tone: 'info',
      action: { select: () => onArrivals(arrivalShortcutPath({ returnSearch: search })) } },
    { key: 'notes', label: '内部等回单', icon: <FileDoneOutlined />, value: paging.internalNoteCount ?? '—', unit: ' 批',
      action: { isActive: work === 'internal_note', select: () => page.onWork(work === 'internal_note' ? undefined : 'internal_note') } },
    { key: 'pending', label: '待建批次', icon: <InboxOutlined />, value: paging.pendingCount ?? '—', unit: ' 行',
      ...(paging.pendingCount ? { action: { select: onPending } } : {}) },
  ];
  return <div className="today-action-summary today-procurement-summary"><TodayMetricStrip items={items} label="行动摘要" /></div>;
}

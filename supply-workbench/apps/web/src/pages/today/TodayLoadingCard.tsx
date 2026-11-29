import { Skeleton } from 'antd';

export function TodayLoadingCard({ label }: { readonly label: string }) {
  return <div className="workbench-surface today-loading-panel" aria-busy="true" aria-label={label} role="status"><Skeleton active /></div>;
}

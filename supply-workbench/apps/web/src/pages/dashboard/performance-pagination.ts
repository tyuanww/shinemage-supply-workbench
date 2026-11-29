import type { TablePaginationConfig } from 'antd';
import { useSearchParams } from 'react-router';

export function usePerformancePagination({ total, pageSize, parameter = 'performancePage' }: {
  readonly total: number;
  readonly pageSize: number;
  readonly parameter?: string;
}): TablePaginationConfig {
  const [params, setParams] = useSearchParams();
  const raw = params.get(parameter);
  const requested = raw !== null && /^[1-9][0-9]*$/.test(raw) ? Number(raw) : 1;
  const lastPage = Math.max(1, Math.ceil(total / pageSize));
  const current = Number.isSafeInteger(requested) ? Math.min(requested, lastPage) : 1;
  return {
    current, pageSize, hideOnSinglePage: true, showSizeChanger: false,
    onChange(page) {
      setParams((previous) => {
        const next = new URLSearchParams(previous);
        if (page === 1) next.delete(parameter);
        else next.set(parameter, String(page));
        return next;
      }, { replace: true, preventScrollReset: true });
    },
  };
}

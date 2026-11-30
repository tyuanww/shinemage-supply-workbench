import { useEffect, useRef, useState, type Key, type ReactNode } from 'react';
import { useLocation } from 'react-router';
import type { ProcurementStore } from '@sw/contracts';
import { useFollowUpSearch } from '../../features/follow-up/index.js';
import { PROGRESS_STAYS, progressDrillKey, progressInsights, readProgressDrill, withProgressDrill, type ProgressDrill, type ProgressStay } from '../../features/progress/index.js';
import { loadProgress, type ProgressData } from './progress-load.js';
export { noteBatches, pagesFor } from './progress-load.js';
export { ArrivalTag } from './progress-columns.js';
import { matchingOa, StoreGapSummary } from './store-order.js';
import { progressPagination, resetProgressPagination, withProgressPagination } from './store-query.js';
import { useDeliveryReturnFocus } from './delivery-detail-link.js';
import { DeliveryWorkspace } from './delivery-workspace.js';
import './progress-presentation.css';

type ProgressScope = { readonly store: ProcurementStore; readonly isMine: boolean };
const emptyProgress: ProgressData = { rows: [], lines: new Map(), batchFacts: new Map(), arrivalMemos: [], actionNotice: '' };

export function ProgressCurrent({ filters, ...scope }: ProgressScope & { readonly filters: ReactNode }) {
  const { data, error, isLoaded, hasLoadedResults, notes, now, retry } = useCurrentData(scope);
  const selection = useCurrentFilter();
  const { oa, stay, tableRef, search } = selection;
  const oaRows = data.rows.filter((row) => matchingOa(data.lines.get(row.lineId), oa));
  const scopedRows = stay === null ? oaRows : oaRows.filter((row) => row.stay === stay);
  const isSourceMissing = useDeliveryReturnFocus({ search, isReady: hasLoadedResults, region: tableRef });
  const isLegacySourceMissing = useLegacyProgressRowFocus({ tableRef, search, isReady: hasLoadedResults });
  return <>
    <DeliveryWorkspace {...selection} filters={filters} data={data} scopedRows={scopedRows}
      insight={progressInsights(scopedRows)} notes={notes} now={now} isLoaded={isLoaded} error={error} retry={retry}
      region={tableRef} isSourceMissing={isSourceMissing || isLegacySourceMissing}
    />
    {isLoaded ? <StoreGapSummary lines={oaRows.map((row) => data.lines.get(row.lineId))} /> : null}
  </>;
}

function useLegacyProgressRowFocus({ tableRef, search, isReady }: {
  readonly tableRef: { readonly current: HTMLDivElement | null };
  readonly search: string;
  readonly isReady: boolean;
}) {
  const { key } = useLocation();
  const [missingAt, setMissingAt] = useState<string | null>(null);
  useEffect(() => {
    const id = new URLSearchParams(search).get('focusLine');
    if (!isReady || id === null) return;
    const region = tableRef.current;
    const target = region?.querySelector<HTMLAnchorElement>(`tr[data-row-key="${CSS.escape(id)}"] a`);
    if (target == null) setMissingAt(key);
    if (document.activeElement === document.body) (target ?? region)?.focus();
  }, [isReady, key, search, tableRef]);
  return missingAt === key;
}

function useCurrentFilter() {
  const [params, setParams] = useFollowUpSearch();
  const oa = params.get('oa');
  const savedDrill = readProgressDrill(params.get('drill'));
  const savedStay = PROGRESS_STAYS.find(({ bucket }) => bucket === params.get('stay'));
  const stay = savedStay?.bucket ?? (savedDrill.kind === 'stay' ? savedDrill.bucket : null);
  const drill: ProgressDrill = savedDrill.kind === 'stay' ? { kind: 'all' } : savedDrill;
  const { page, pageSize } = progressPagination(params, 'daily-delivery');
  const tableRef = useRef<HTMLDivElement>(null);
  const writePage = (nextPage: number, nextSize: number) => setParams(
    withProgressPagination(params, { page: nextPage, pageSize: nextSize, view: 'daily-delivery' }), { preventScrollReset: true },
  );
  const writeFilters = (nextDrill: ProgressDrill, nextStay: ProgressStay | null) => {
    const next = withProgressDrill(resetProgressPagination(params), nextDrill);
    if (nextStay === null) next.delete('stay');
    else next.set('stay', nextStay);
    setParams(next, { preventScrollReset: true });
  };
  return {
    oa, stay, drill, tableRef, page, pageSize, search: params.toString(),
    expanded: params.getAll('openLine'),
    setExpanded: (keys: readonly Key[]) => setParams(expandedLineParams(params, { keys, pageSize }), { replace: true, preventScrollReset: true }),
    clearFilters: () => {
      const next = oaParams(withProgressDrill(resetProgressPagination(params), { kind: 'all' }), null);
      next.delete('stay');
      next.delete('deliveryView');
      setParams(next, { preventScrollReset: true });
    },
    setPage: (value: number) => writePage(value, pageSize),
    setPageSize: (value: number) => writePage(1, value),
    setOa: (value: string | null) => setParams(oaParams(resetProgressPagination(params), value), { preventScrollReset: true }),
    setStay: (value: ProgressStay | null) => writeFilters(drill, value),
    setDrill: (value: ProgressDrill) => {
      if (value.kind === 'all' && drill.kind === 'all') return;
      const next: ProgressDrill = progressDrillKey(value) === progressDrillKey(drill) ? { kind: 'all' } : value;
      writeFilters(next, stay);
    },
  };
}

function useCurrentData({ store, isMine }: ProgressScope) {
  const [data, setData] = useState(emptyProgress);
  const [error, setError] = useState('');
  const [now] = useState(() => new Date());
  const [loadedScope, setLoadedScope] = useState<ProgressScope | null>(null);
  const [reload, setReload] = useState(0);
  const [notes, setNotes] = useState<Readonly<Record<string, string>>>({});
  const generation = useRef(0);
  const requestedScope = useRef<ProgressScope>({ store, isMine });
  useEffect(() => {
    const current = ++generation.current;
    setLoadedScope(null);
    if (store !== requestedScope.current.store || isMine !== requestedScope.current.isMine) {
      requestedScope.current = { store, isMine };
      setData(emptyProgress);
      setNotes({});
      setError('');
    }
    void loadProgress({ store, isMine, current, latest: () => generation.current, setData, setNotes, setError })
      .finally(() => { if (current === generation.current) setLoadedScope({ store, isMine }); });
    return () => { generation.current++; };
  }, [reload, store, isMine]);
  const isLoaded = loadedScope?.store === store && loadedScope.isMine === isMine;
  return { data: isLoaded ? data : emptyProgress, error, isLoaded, hasLoadedResults: isLoaded && (error === '' || data.rows.length > 0), notes, now,
    retry: () => setReload((value) => value + 1) };
}

function expandedLineParams(params: URLSearchParams, { keys, pageSize }: {
  readonly keys: readonly Key[]; readonly pageSize: number;
}): URLSearchParams {
  const next = new URLSearchParams(params);
  next.delete('openLine');
  next.delete('focusLine');
  for (const key of keys) next.append('openLine', String(key));
  if (keys.length > 0) next.set('pageSize', String(pageSize));
  return next;
}

function oaParams(params: URLSearchParams, value: string | null): URLSearchParams {
  const next = new URLSearchParams(params);
  if (value === null) next.delete('oa');
  else next.set('oa', value);
  return next;
}

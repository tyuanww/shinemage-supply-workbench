import { Alert } from 'antd';
import { useEffect, useId, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { apiGetWithSignal } from '../../shared/api/client.js';
import { failureText, readFailureOf } from '../../shared/api/reads.js';
import { BottleneckSummarySchema, type BottleneckSummary, type StuckCauseCounts, type StuckDashboard } from '@sw/contracts';
import { BOTTLENECK_CAUSES, type BottleneckCause, type DashboardPatch } from '../../features/performance/index.js';
import { useCan } from '../../shared/actor.js';
import { formatQuantity } from '../../shared/ui/format.js';
const BOTTLENECK_SUMMARY_PATH = '/api/v1/dashboard/bottlenecks';

type SourceState =
  | { readonly kind: 'loading' | 'empty' }
  | { readonly kind: 'ready'; readonly categories: BottleneckSummary['categories'] }
  | { readonly kind: 'error'; readonly message: string };

export const CAUSE_LABEL: Record<BottleneckCause, string> = {
  missing_owner: '缺负责人',
  missing_factory: '缺工厂关联',
  supplier_pending: '供应商别名待审',
  bom_missing: '产品缺 BOM',
  factory_demand_unlinked: '工厂出货未关联',
  missing_date: '缺确认日期',
  exception_open: '异常未关闭',
  aged_15: '停留 15 天以上',
};

export function CauseFilter(props: {
  readonly counts: StuckCauseCounts;
  readonly cause: BottleneckCause | null;
  readonly isSupplierScoped?: boolean;
  readonly onSearch: (patch: DashboardPatch) => void;
}): ReactNode {
  const input = useId();
  const options = [
    { value: '', label: '全部原因' },
    ...BOTTLENECK_CAUSES.map((cause) => ({ value: cause, label: `${CAUSE_LABEL[cause]} ${formatQuantity(props.counts[cause])}` })),
  ];
  return (
    <div className="stuck-cause" role="group" aria-label="当前卡点清单">
      <label htmlFor={input}>卡点原因</label>
      <select id={input} value={props.cause ?? ''} aria-describedby={`${input}-scope`}
        onChange={(event) => {
          const value = event.currentTarget.value;
          props.onSearch({ cause: BOTTLENECK_CAUSES.find((cause) => cause === value) ?? null });
        }}>
        {options.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
      </select>
      <small id={`${input}-scope`}>按当前线别{props.isSupplierScoped ? '、供应商' : ''}、阶段、停留天数和逾期统计</small>
    </div>
  );
}

export function SourceLinks({ asOf }: { readonly asOf: StuckDashboard['asOf'] }): ReactNode {
  const [state, setState] = useState<SourceState>({ kind: 'loading' });
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ from: asOf, to: asOf });
    void apiGetWithSignal({
      path: `${BOTTLENECK_SUMMARY_PATH}?${params}`, schema: BottleneckSummarySchema, signal: controller.signal,
    }).then(
      ({ categories }) => {
        if (controller.signal.aborted) return;
        setState(categories.length === 0 ? { kind: 'empty' } : { kind: 'ready', categories });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        const failure = readFailureOf(error);
        setState({ kind: 'error', message: failure === null ? '请重试。' : failureText(failure) });
      },
    );
    return () => controller.abort();
  }, [asOf, revision]);
  const retry = () => {
    setState({ kind: 'loading' });
    setRevision((value) => value + 1);
  };
  return (
    <div role="group" aria-label="来源汇总" aria-busy={state.kind === 'loading'} className="stuck-surface stuck-sources">
      <h2>跨线别来源汇总</h2>
      <p className="stuck-muted">按各来源当前数据统计</p>
      {state.kind === 'loading' ? <p className="stuck-muted" role="status">正在读取来源汇总…</p> : null}
      {state.kind === 'empty' ? <p className="stuck-muted">暂无来源数据</p> : null}
      {state.kind === 'ready' ? <SourceCategories categories={state.categories} /> : null}
      {state.kind === 'error' ? <Alert type="error" showIcon title="来源汇总没有读出来" description={state.message}
        action={<button className="stuck-link" type="button" onClick={retry}>重试来源汇总</button>} /> : null}
    </div>
  );
}

function SourceCategories({ categories }: { readonly categories: BottleneckSummary['categories'] }): ReactNode {
  const canOpenMaster = useCan('master.read');
  const canOpenData = useCan('data.read');
  const canOpenProducts = useCan('products.read');
  const accessible = {
    '/master': canOpenMaster, '/lines': canOpenData, '/progress': canOpenData, '/products': canOpenProducts,
  };
  const hasMasterSources = categories.some((category) => isMasterHref(category.href));
  return <>
    <ul className="stuck-sources__links">{categories.map((category) => {
      const label = `${category.label} ${formatQuantity(category.count)}`;
      const href = category.href.split(/[?#]/, 1)[0];
      const isAccessible = Object.entries(accessible).some(([path, isAllowed]) => path === href && isAllowed);
      return <li key={category.key}>{isAccessible ? <Link to={category.href}>{label}</Link> : <span>{label}</span>}</li>;
    })}</ul>
    {!canOpenMaster && hasMasterSources ? <p className="stuck-muted">主数据项由审核人或管理员办理</p> : null}
  </>;
}

function isMasterHref(href: string): boolean {
  return href.split(/[?#]/, 1)[0] === '/master';
}

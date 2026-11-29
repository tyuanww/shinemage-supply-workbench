import * as AvatarPrimitive from '@radix-ui/react-avatar';
import { LayoutGrid, List, Search, UsersRound } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { dashboardQuery, loadDashboard, type DashboardQuery } from '../../features/performance/index.js';
import { useShellViewport } from '../../features/shell/index.js';
import { read } from '../../shared/api/reads.js';
import { formatQuantity } from '../../shared/ui/format.js';
import { WorkbenchPage } from '../../shared/ui/page.js';
import { memberDemoRows, type MemberDemoRow } from './member-demo.js';
import './members.css';

type MemberLoad = {
  readonly rows: readonly MemberDemoRow[];
  readonly unavailable: readonly string[];
};

export function MembersPage() {
  const [params, setParams] = useSearchParams();
  const [period] = useState(() => dashboardQuery('', new Date()));
  const { data, retry } = useMemberLoad(period);
  const isPhone = useShellViewport().band === 'phone';
  const view = params.get('view') ?? (isPhone ? 'cards' : 'list');
  const filter = params.get('q') ?? '';
  const selected = data?.rows.find(({ id }) => id === params.get('member'));
  const matches = data?.rows.filter(({ name }) => name.toLocaleLowerCase().includes(filter.trim().toLocaleLowerCase())) ?? [];
  return <WorkbenchPage title="成员" browserTitle="成员 · 项目管理预览">
    <div className="member-demo">
      <div className="workbench-surface member-demo-toolbar">
        <div>
          <h2><UsersRound size={18} aria-hidden="true" />成员目录 <span>项目管理预览</span></h2>
          <p>查看已有分工中的采购批次和排期任务。</p>
        </div>
        <div className="member-demo-tools">
          <label className="member-demo-search"><Search size={16} aria-hidden="true" />
            <input type="search" aria-label="搜索成员" placeholder="搜索成员姓名" value={filter} onChange={(event) => {
              setParams(memberParams(params, { q: event.target.value }), { replace: true, preventScrollReset: true });
            }} />
          </label>
          <div className="member-demo-switch" role="group" aria-label="成员视图">
            <button type="button" aria-pressed={view !== 'cards'} onClick={() => setParams(memberParams(params, { view: 'list' }), { preventScrollReset: true })}><List size={16} aria-hidden="true" />列表</button>
            <button type="button" aria-pressed={view === 'cards'} onClick={() => setParams(memberParams(params, { view: 'cards' }), { preventScrollReset: true })}><LayoutGrid size={16} aria-hidden="true" />卡片</button>
          </div>
        </div>
      </div>
      <MemberResults data={data} matches={matches} params={params} selected={selected} cards={view === 'cards'} period={period} onRetry={retry} />
    </div>
  </WorkbenchPage>;
}

function MemberResults({ data, matches, params, selected, cards, period, onRetry }: {
  readonly data: MemberLoad | null;
  readonly matches: readonly MemberDemoRow[];
  readonly params: URLSearchParams;
  readonly selected: MemberDemoRow | undefined;
  readonly cards: boolean;
  readonly period: DashboardQuery;
  readonly onRetry: () => void;
}) {
  if (data === null) return <p className="workbench-surface member-demo-notice" role="status">正在读取成员所负责的事项…</p>;
  return <>
    {data.unavailable.length === 0 ? null : <div className="workbench-surface member-demo-notice">
      <span role="status">{data.unavailable.join('、')}暂时没有读出来。</span>
      <button className="member-demo-button" type="button" onClick={onRetry}>重新读取</button>
    </div>}
    <MemberSelection row={selected} params={params} period={period} isComplete={data.unavailable.length === 0} />
    {matches.length === 0 && data.unavailable.length < 2 ? <p className="workbench-surface member-demo-notice" role="status">
      {data.rows.length === 0 ? '当前没有已归属给成员的采购或排期事项。' : '没有匹配的成员。'}
    </p> : null}
    {matches.length === 0 ? null : cards ? <MemberCards rows={matches} params={params} /> : <MemberTable rows={matches} params={params} />}
  </>;
}

function MemberSelection({ row, params, period, isComplete }: {
  readonly row: MemberDemoRow | undefined;
  readonly params: URLSearchParams;
  readonly period: DashboardQuery;
  readonly isComplete: boolean;
}) {
  if (row !== undefined) return <MemberDetail row={row} params={params} period={period} />;
  if (!isComplete || !params.has('member')) return null;
  return <p className="workbench-surface member-demo-notice" role="status">当前范围内没有此成员的已归属事项。</p>;
}

function MemberTable({ rows, params }: { readonly rows: readonly MemberDemoRow[]; readonly params: URLSearchParams }) {
  return <div className="workbench-surface member-demo-table" role="region" aria-label="成员列表" tabIndex={0}>
    <table aria-label="成员事项">
      <thead><tr>
        <th scope="col">成员</th><th scope="col">分工</th><th scope="col">开放批次</th><th scope="col">逾期批次</th><th scope="col">期间任务</th><th scope="col">受阻任务</th>
      </tr></thead>
      <tbody>{rows.map((row) => <tr key={row.id}>
        <th scope="row"><MemberIdentity row={row} params={params} /></th>
        <td><MemberRoles row={row} /></td>
        <td>{quantity(row.buyer?.openBatches)}</td><td>{quantity(row.buyer?.overdue)}</td>
        <td>{quantity(row.plan?.total)}</td><td>{quantity(row.plan?.blocked)}</td>
      </tr>)}</tbody>
    </table>
  </div>;
}

function MemberCards({ rows, params }: { readonly rows: readonly MemberDemoRow[]; readonly params: URLSearchParams }) {
  return <ul className="member-demo-cards" aria-label="成员卡片">
    {rows.map((row) => <li className="workbench-surface member-demo-card" key={row.id}>
      <MemberIdentity row={row} params={params} />
      <MemberRoles row={row} />
      <dl><MemberNumber label="开放批次" value={row.buyer?.openBatches} /><MemberNumber label="逾期批次" value={row.buyer?.overdue} />
        <MemberNumber label="期间任务" value={row.plan?.total} /><MemberNumber label="受阻任务" value={row.plan?.blocked} /></dl>
    </li>)}
  </ul>;
}

function MemberIdentity({ row, params }: { readonly row: MemberDemoRow; readonly params: URLSearchParams }) {
  return <Link className="member-demo-person" to={memberPath(memberParams(params, { member: row.id }))}>
    <AvatarPrimitive.Root className="member-demo-avatar" aria-hidden="true">
      <AvatarPrimitive.Fallback>{Array.from(row.name).slice(0, 2).join('')}</AvatarPrimitive.Fallback>
    </AvatarPrimitive.Root>
    <span>{row.name}</span>
  </Link>;
}

function MemberRoles({ row }: { readonly row: MemberDemoRow }) {
  return <span className="member-demo-roles">
    {row.buyer === undefined ? null : <span>采购跟进</span>}
    {row.plan === undefined ? null : <span>排期负责</span>}
  </span>;
}

function MemberDetail({ row, params, period }: {
  readonly row: MemberDemoRow;
  readonly params: URLSearchParams;
  readonly period: DashboardQuery;
}) {
  const heading = useFocusHeading(row.id);
  const tasks = new URLSearchParams({ lens: 'risk', preset: 'custom', from: period.from, to: period.to, dimension: 'owner', riskGroup: `owner:${row.id}` });
  const orders = new URLSearchParams({ buyer: row.id });
  return <section className="workbench-surface member-demo-detail" aria-labelledby="member-demo-detail">
    <header>
      <h2 id="member-demo-detail" ref={heading} tabIndex={-1}>{row.name}的事项</h2>
      <Link to={memberPath(memberParams(params, { member: '' }))}>返回成员目录</Link>
    </header>
    <MemberRoles row={row} />
    <dl><MemberNumber label="开放批次" value={row.buyer?.openBatches} /><MemberNumber label="逾期批次" value={row.buyer?.overdue} />
      <MemberNumber label="期间任务" value={row.plan?.total} /><MemberNumber label="受阻任务" value={row.plan?.blocked} /></dl>
    {row.plan === undefined ? null : <p>排期统计期间 <time>{period.from}</time> 至 <time>{period.to}</time></p>}
    <div className="member-demo-actions">
      {row.buyer === undefined ? null : <Link to={`/lines?${orders.toString()}`}>查看负责订单</Link>}
      {row.plan === undefined ? null : <Link to={`/progress/schedule?${tasks.toString()}`}>查看排期任务</Link>}
    </div>
  </section>;
}

function MemberNumber({ label, value }: { readonly label: string; readonly value: number | undefined }): ReactNode {
  return <div><dt>{label}</dt><dd>{quantity(value)}</dd></div>;
}

function quantity(value: number | undefined) {
  return value === undefined ? '—' : formatQuantity(value);
}

function memberParams(current: URLSearchParams, patch: Partial<Record<'q' | 'view' | 'member', string>>) {
  const params = new URLSearchParams(current);
  for (const [key, value] of Object.entries(patch)) {
    if (value === '') params.delete(key);
    else params.set(key, value);
  }
  return params;
}

function memberPath(params: URLSearchParams) {
  return params.size === 0 ? '/members' : `/members?${params.toString()}`;
}

function useMemberLoad({ from, to }: DashboardQuery) {
  const [data, setData] = useState<MemberLoad | null>(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void Promise.allSettled([
      loadDashboard({ view: 'buyers', lane: 'all', from, to }, controller.signal),
      read({ name: 'planProgress', from, to, includeItems: false, signal: controller.signal }),
    ]).then(([procurement, plan]) => {
      if (controller.signal.aborted) return;
      const unavailable = [procurement.status === 'rejected' ? '采购负荷' : '', plan.status === 'rejected' ? '排期任务' : ''].filter(Boolean);
      const buyers = procurement.status === 'fulfilled' && procurement.value.view === 'buyers' ? procurement.value.buyers : [];
      const plans = plan.status === 'fulfilled' ? plan.value.byOwner : [];
      setData({ rows: memberDemoRows({ buyers, plans }), unavailable });
    });
    return () => controller.abort();
  }, [from, to, revision]);
  return { data, retry: () => { setData(null); setRevision((value) => value + 1); } };
}

function useFocusHeading(id: string) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, [id]);
  return heading;
}

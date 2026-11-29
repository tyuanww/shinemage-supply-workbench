import { Search, X } from 'lucide-react';
import { useId, useRef, useState, type ReactNode } from 'react';
import type { useSearchParams } from 'react-router';
import { importBatchOf, readDesk, writeDesk } from '../../../features/follow-up/index.js';
import { FilterSelect } from '../../../shared/ui/filter-select.js';
import { ProcurementCutoff } from '../../../shared/ui/procurement-cutoff.js';
import { ViewSwitch } from '../../../shared/ui/view-switch.js';
import { clearImportScope } from './import-scope-query.js';

type SearchSetter = ReturnType<typeof useSearchParams>[1];
type Desk = ReturnType<typeof readDesk>;

export function LineFilters(props: { readonly search: string; readonly desk: Desk; readonly setParams: SearchSetter; readonly isPhone: boolean; readonly arrivalAction: ReactNode; readonly onResults: () => void }) {
  const [isFilterOpen, setFilterOpen] = useState(false);
  const filterId = useId();
  const activeFilterCount = Number(props.desk.stage.kind !== 'all') + Number(props.desk.isOverdue);
  return (
    <search className="line-desk-surface line-desk-filters" aria-label="跟进中心筛选">
      <div className="line-desk-search-group">
        <SearchTerm applied={props.desk.q} onSearch={(value) => props.setParams(writeDesk({ search: props.search, change: { kind: 'text', value } }))} />
        {props.desk.q === '' ? null : <button type="button" className="line-desk-quiet-action" aria-controls="line-search-results" onClick={props.onResults}>查看结果</button>}
      </div>
      <ViewSwitch
        aria-label="订单线别"
        value={props.desk.lane}
        options={[{ label: '成品线', value: 'finished' }, { label: '物料线', value: 'material' }, { label: '全部线', value: 'all' }]}
        onChange={(value) => props.setParams(writeDesk({ search: props.search, change: { kind: 'lane', value } }))}
      />
      {props.isPhone ? <button type="button" className="line-desk-secondary-action" aria-expanded={isFilterOpen} aria-controls={filterId} onClick={() => setFilterOpen(!isFilterOpen)}>
        {activeFilterCount === 0 ? '筛选' : `筛选（${activeFilterCount}）`}
      </button> : null}
      <div className="line-desk-filter-options" id={filterId} hidden={props.isPhone && !isFilterOpen}>
        <StageFilter search={props.search} desk={props.desk} setParams={props.setParams} />
        <OverdueFilter search={props.search} isOverdue={props.desk.isOverdue} setParams={props.setParams} />
      </div>
      <ImportScopeAction search={props.search} setParams={props.setParams} />
      {props.arrivalAction}
      <ProcurementCutoff />
    </search>
  );
}

function SearchTerm({ applied, onSearch }: { readonly applied: string; readonly onSearch: (value: string) => void }) {
  const [draft, setDraft] = useState({ applied, value: applied });
  const input = useRef<HTMLInputElement>(null);
  if (draft.applied !== applied) setDraft({ applied, value: applied });
  const value = draft.applied === applied ? draft.value : applied;
  return <form className="line-desk-search-form" method="get" onSubmit={(event) => {
    event.preventDefault();
    onSearch(value);
  }}>
    <div className="line-desk-search-field">
      <Search className="line-desk-search-icon" aria-hidden="true" size={16} />
      <input ref={input} type="search" name="q" aria-label="搜索单号、品名或编码"
        placeholder="搜索单号 / 品名 / 编码" value={value}
        onChange={(event) => setDraft({ applied, value: event.target.value })} />
      {value === '' ? null : <button className="line-desk-search-clear line-desk-quiet-action" type="button" aria-label="清空搜索"
        onClick={() => {
          input.current?.focus();
          setDraft({ applied, value: '' });
          onSearch('');
        }}><X size={14} aria-hidden="true" /></button>}
    </div>
    <button type="submit" className="line-desk-secondary-action line-desk-primary-action">搜索</button>
  </form>;
}

function ImportScopeAction({ search, setParams }: { readonly search: string; readonly setParams: SearchSetter }) {
  const params = new URLSearchParams(search);
  if (importBatchOf(params) === undefined) return null;
  return <button type="button" className="line-desk-secondary-action" onClick={() => setParams(clearImportScope(params))}>退出本次导入范围</button>;
}

function StageFilter(props: { readonly search: string; readonly desk: Desk; readonly setParams: SearchSetter }) {
  const inputId = useId();
  return <div className="line-desk-stage-filter">
    <label htmlFor={inputId}>阶段</label>
    <FilterSelect
      id={inputId}
      name="stage"
      value={props.desk.stage.value}
      onChange={(event) => props.setParams(writeDesk({ search: props.search, change: { kind: 'stage', value: event.currentTarget.value } }))}
    >
      {props.desk.stageChoices.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
    </FilterSelect>
  </div>;
}

function OverdueFilter(props: { readonly search: string; readonly isOverdue: boolean; readonly setParams: SearchSetter }) {
  const description = useId();
  return (
    <label className="line-desk-overdue" title="只显示含逾期开放批次的订单行">
      <input type="checkbox" name="overdue" aria-describedby={description}
        checked={props.isOverdue}
        onChange={(event) => props.setParams(writeDesk({ search: props.search, change: { kind: 'overdue', value: event.target.checked } }))}
      />
      只看逾期
      <span id={description} hidden>只显示含逾期开放批次的订单行</span>
    </label>
  );
}

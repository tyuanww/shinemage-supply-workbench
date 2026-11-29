import { CloseOutlined } from '@ant-design/icons';
import { Search } from 'lucide-react';
import { useId, useRef, useState, type ReactNode } from 'react';
import { Button, Select } from 'antd';
import type { useSearchParams } from 'react-router';
import { importBatchOf, readDesk, writeDesk } from '../../../features/follow-up/index.js';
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
        {props.desk.q === '' ? null : <Button type="link" aria-controls="line-search-results" onClick={props.onResults}>查看结果</Button>}
      </div>
      <ViewSwitch
        aria-label="订单线别"
        value={props.desk.lane}
        options={[{ label: '成品线', value: 'finished' }, { label: '物料线', value: 'material' }, { label: '全部线', value: 'all' }]}
        onChange={(value) => props.setParams(writeDesk({ search: props.search, change: { kind: 'lane', value } }))}
      />
      {props.isPhone ? <Button autoInsertSpace={false} aria-expanded={isFilterOpen} aria-controls={filterId} onClick={() => setFilterOpen(!isFilterOpen)}>
        {activeFilterCount === 0 ? '筛选' : `筛选（${activeFilterCount}）`}
      </Button> : null}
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
      {value === '' ? null : <Button className="line-desk-search-clear" type="text" size="small" aria-label="清空搜索"
        icon={<CloseOutlined aria-hidden />} onClick={() => {
          input.current?.focus();
          setDraft({ applied, value: '' });
          onSearch('');
        }} />}
    </div>
    <Button type="primary" htmlType="submit" autoInsertSpace={false}>搜索</Button>
  </form>;
}

function ImportScopeAction({ search, setParams }: { readonly search: string; readonly setParams: SearchSetter }) {
  const params = new URLSearchParams(search);
  if (importBatchOf(params) === undefined) return null;
  return <Button onClick={() => setParams(clearImportScope(params))}>退出本次导入范围</Button>;
}

function StageFilter(props: { readonly search: string; readonly desk: Desk; readonly setParams: SearchSetter }) {
  const inputId = useId();
  const selected = props.desk.stageChoices.find((choice) => choice.value === props.desk.stage.value)?.label ?? props.desk.stage.value;
  return <div className="line-desk-stage-filter">
    <label htmlFor={inputId} style={{ flexShrink: 0 }}>阶段</label>
    <Select<string>
      id={inputId}
      aria-describedby={`${inputId}-value`}
      value={props.desk.stage.value}
      options={props.desk.stageChoices.map((choice) => ({ value: choice.value, label: choice.label }))}
      onChange={(value) => props.setParams(writeDesk({ search: props.search, change: { kind: 'stage', value } }))}
      style={{ flex: 1, minWidth: 0 }}
    />
    <span id={`${inputId}-value`} hidden>{selected}</span>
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

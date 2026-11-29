import { ProcurementCutoff } from '../../shared/ui/procurement-cutoff.js';
import { DatePicker } from 'antd';
import dayjs, { type Dayjs } from 'dayjs';
import { useId } from 'react';
import { useShellViewport } from '../shell/index.js';
import {
  DASHBOARD_LANES,
  DASHBOARD_PRESETS,
  type DashboardLane,
  type DashboardPatch,
  type DashboardPreset,
  type DashboardQuery,
} from './model/query.js';
import './dashboard-filters.css';

type SearchHandler = (patch: DashboardPatch) => void;

const PRESET_LABEL: Record<DashboardPreset, string> = {
  'recent-month': '近一个月',
  'this-week': '本周',
  'last-week': '上周',
  'four-weeks': '近 4 周',
  'this-month': '本月',
  custom: '自定义',
};

const LANE_LABEL: Record<DashboardLane, string> = {
  all: '全部',
  finished: '成品',
  material: '物料',
};

export function DashboardChrome(props: {
  readonly query: DashboardQuery;
  readonly onSearch: SearchHandler;
}) {
  const { query, onSearch } = props;
  return (
    <search className="dashboard-filters" aria-label="看板筛选" data-view={query.view}>
      {query.view === 'stuck' ? null : <>
        <PeriodChips query={query} onSearch={onSearch} />
        <PeriodPicker query={query} onSearch={onSearch} />
      </>}
      {query.view === 'project' ? null : <FilterChoices label="线别" value={query.lane}
        options={DASHBOARD_LANES.map((value) => ({ value, label: LANE_LABEL[value] }))}
        onChange={(lane) => onSearch({ lane })} />}
      <ProcurementCutoff />
    </search>
  );
}

function PeriodChips({ query, onSearch }: { readonly query: DashboardQuery; readonly onSearch: SearchHandler }) {
  const id = useId();
  const isPhone = useShellViewport().band === 'phone';
  const named = namedPresetOptions();
  const options = query.preset === 'custom' ? [...named, { value: 'custom', label: PRESET_LABEL.custom }] : named;
  if (isPhone) {
    return <div className="dashboard-filters__field">
      <label htmlFor={id}>期间</label>
      <select id={id} value={query.preset} onChange={(event) => choosePreset(event.currentTarget.value, onSearch)}>
        {options.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
      </select>
    </div>;
  }
  return <FilterChoices label="期间" value={query.preset} options={options} onChange={(value) => choosePreset(value, onSearch)} />;
}

function FilterChoices<Value extends string>({ label, value, options, onChange }: {
  readonly label: string;
  readonly value: Value;
  readonly options: readonly { readonly label: string; readonly value: Value }[];
  readonly onChange: (value: Value) => void;
}) {
  const name = useId();
  return <fieldset className="dashboard-filters__choices">
    <legend>{label}</legend>
    <div className="dashboard-filters__segments" role="radiogroup" aria-label={label}>
      {options.map((option) => <label key={option.value}>
        <input type="radio" name={name} value={option.value} checked={value === option.value} onChange={() => onChange(option.value)} />
        <span>{option.label}</span>
      </label>)}
    </div>
  </fieldset>;
}

function PeriodPicker(props: { readonly query: DashboardQuery; readonly onSearch: SearchHandler }) {
  const start = useId();
  const end = useId();
  return (
    <div className="dashboard-filters__field" role="group" aria-label="统计起止日期">
      <span>起止日期</span>
      <label htmlFor={start} className="dashboard-filters__visually-hidden">开始日期</label>
      <label htmlFor={end} className="dashboard-filters__visually-hidden">结束日期</label>
      <DatePicker.RangePicker
        format="YYYY-MM-DD"
        placeholder={['开始日期', '结束日期']}
        id={{ start, end }}
        allowClear={false}
        value={[pickerDay(props.query.from), pickerDay(props.query.to)]}
        onChange={(_dates, dateStrings) => commitRange(dateStrings, props.onSearch)}
        style={{ maxWidth: '100%' }}
      />
    </div>
  );
}

function namedPresetOptions(): { readonly label: string; readonly value: DashboardPreset }[] {
  return DASHBOARD_PRESETS.filter((preset) => preset !== 'custom').map((preset) => ({
    label: PRESET_LABEL[preset],
    value: preset,
  }));
}

function choosePreset(value: string, onSearch: SearchHandler): void {
  const preset = DASHBOARD_PRESETS.find((item) => item === value);
  if (preset === undefined || preset === 'custom') return;
  onSearch({ preset });
}

function commitRange(dateStrings: [string, string] | null, onSearch: SearchHandler): void {
  if (dateStrings === null) return;
  const from = dateStrings[0];
  const to = dateStrings[1];
  if (from === undefined || to === undefined || from === '' || to === '') return;
  onSearch({ preset: 'custom', from, to });
}

function pickerDay(day: string): Dayjs {
  const parts = calendarParts(day);
  return dayjs(new Date(parts.year, parts.month - 1, parts.day));
}

function calendarParts(day: string): {
  readonly year: number;
  readonly month: number;
  readonly day: number;
} {
  const [yearText, monthText, dayText] = day.split('-');
  if (yearText === undefined || monthText === undefined || dayText === undefined) {
    throw new Error('看板日期无法放进选择器');
  }
  return { year: Number(yearText), month: Number(monthText), day: Number(dayText) };
}

import { IMPORT_RETURN_PARAM, importFollowUpCandidate } from '../../../features/imports/index.js';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { Button, Tag } from 'antd';
import { Check, ChevronDown, Download, SlidersHorizontal } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import { LINE_DESK_PINNED_KEY } from '@sw/domain';
import { clearOrderLensParams, DELIVERY_QUERY_PARAM, deskAddress, exportAddress, importBatchOf, lineTableLayout, readDesk, renderedLineColumns, type LineDeskView } from '../../../features/follow-up/index.js';
import { useShellViewport } from '../../../features/shell/index.js';
import { ViewSwitch } from '../../../shared/ui/view-switch.js';
import { saveCurrent } from './actions.js';
import { retainImportViewFilters } from './import-scope-query.js';
import { SaveViewButton } from './SaveViewButton.js';

export type SavedView = LineDeskView;

export type ColumnView = {
  readonly key: string;
  readonly title: string;
};

export type Density = 'small' | 'middle';

type SearchWriter = (next: URLSearchParams) => void;

export type ViewBarProps = {
  readonly search: string;
  readonly query: string;
  readonly views: readonly SavedView[];
  readonly userId: string;
  readonly columns: readonly ColumnView[];
  readonly density: Density;
  readonly hiddenKeys: readonly string[];
  readonly setMessage: (message: string) => void;
  readonly setParams: SearchWriter;
  readonly summary?: ReactNode;
};

const DENSITY_PARAM = 'density';
const HIDDEN_PARAM = 'hide';
const VIEW_PARAM = 'view';
const FIXED_COLUMN = LINE_DESK_PINNED_KEY;
const NON_FILTER_PARAMS: readonly string[] = ['page', 'pageSize', DENSITY_PARAM, HIDDEN_PARAM, VIEW_PARAM, DELIVERY_QUERY_PARAM, IMPORT_RETURN_PARAM];
const DENSITY_OPTIONS = [
  { label: '紧凑', value: 'small' },
  { label: '舒适', value: 'middle' },
] satisfies { readonly label: string; readonly value: Density }[];

export function readDensity(search: string): Density {
  return new URLSearchParams(search).get(DENSITY_PARAM) === 'middle' ? 'middle' : 'small';
}

export function readHiddenColumns(search: string): readonly string[] {
  const raw = new URLSearchParams(search).get(HIDDEN_PARAM);
  if (raw === null || raw === '') return [];
  return raw.split(',').filter((key) => key !== '');
}

export function densityAddress(input: { readonly search: string; readonly density: Density }): URLSearchParams {
  const next = new URLSearchParams(input.search);
  if (input.density === 'small') next.delete(DENSITY_PARAM);
  else next.set(DENSITY_PARAM, input.density);
  return next;
}

export function hiddenAddress(input: { readonly search: string; readonly hiddenKeys: readonly string[] }): URLSearchParams {
  const next = new URLSearchParams(input.search);
  if (input.hiddenKeys.length === 0) next.delete(HIDDEN_PARAM);
  else next.set(HIDDEN_PARAM, input.hiddenKeys.join(','));
  return next;
}

export function toggleColumn(input: { readonly search: string; readonly hiddenKeys: readonly string[]; readonly key: string }): URLSearchParams {
  if (input.key === FIXED_COLUMN) return new URLSearchParams(input.search);
  const hasKey = input.hiddenKeys.includes(input.key);
  const nextKeys = hasKey ? input.hiddenKeys.filter((key) => key !== input.key) : [...input.hiddenKeys, input.key];
  return hiddenAddress({ search: input.search, hiddenKeys: nextKeys });
}

export function filterSignature(search: string): string {
  const params = new URLSearchParams(saveAddress(search));
  if (params.get('lane') === 'all') params.delete('lane');
  const pairs: string[] = [];
  for (const [key, value] of params) pairs.push(`${key}=${value}`);
  return pairs.sort().join('&');
}

export function selectedViewOf(input: { readonly search: string; readonly views: readonly SavedView[] }): SavedView | undefined {
  const id = new URLSearchParams(input.search).get(VIEW_PARAM);
  if (id === null) return undefined;
  return input.views.find((view) => view.id === id);
}

export function isViewModified(input: { readonly search: string; readonly view: SavedView | undefined }): boolean {
  if (input.view === undefined) return false;
  return filterSignature(input.search) !== filterSignature(viewAddress({ search: input.search, view: input.view }).toString());
}

export function viewAddress(input: { readonly search: string; readonly view: SavedView }): URLSearchParams {
  const next = new URLSearchParams(input.view.query);
  const current = new URLSearchParams(input.search);
  if (input.view.preserveLane === true) copyParam({ from: current, to: next, key: 'lane' });
  else if (!next.has('lane')) next.set('lane', 'all');
  retainImportViewFilters(current, next);
  clearOrderLensParams(next);
  copyParam({ from: current, to: next, key: DENSITY_PARAM });
  copyParam({ from: current, to: next, key: HIDDEN_PARAM });
  copyParam({ from: current, to: next, key: DELIVERY_QUERY_PARAM });
  next.set(VIEW_PARAM, input.view.id);
  return next;
}

export function clearFiltersAddress(search: string): URLSearchParams {
  const next = new URLSearchParams();
  const current = new URLSearchParams(search);
  copyParam({ from: current, to: next, key: 'lane' });
  copyParam({ from: current, to: next, key: 'importBatchId' });
  const source = importFollowUpCandidate(current);
  if (source !== null) next.set(IMPORT_RETURN_PARAM, source.to);
  if (importBatchOf(current) !== undefined) copyParam({ from: current, to: next, key: 'store' });
  copyParam({ from: current, to: next, key: DENSITY_PARAM });
  copyParam({ from: current, to: next, key: HIDDEN_PARAM });
  copyParam({ from: current, to: next, key: DELIVERY_QUERY_PARAM });
  return next;
}

export function saveAddress(query: string): string {
  const params = deskAddress(query);
  for (const key of NON_FILTER_PARAMS) params.delete(key);
  clearOrderLensParams(params);
  if (importBatchOf(params) === undefined) params.delete('store');
  params.set('lane', readDesk(query).lane);
  return params.toString();
}

export function hideableColumns<T extends ColumnView>(columns: readonly T[]): readonly T[] {
  return columns.filter((column) => column.key !== FIXED_COLUMN);
}

export { exportAddress };

export function visibleColumns<T extends ColumnView>(input: { readonly columns: readonly T[]; readonly hiddenKeys: readonly string[] }): readonly T[] {
  return renderedLineColumns({ columns: input.columns, hiddenKeys: input.hiddenKeys, layout: 'desk' });
}

export function LineViewBar(props: ViewBarProps): ReactNode {
  const viewport = useShellViewport();
  const isPhone = viewport.band === 'phone';
  const shown = renderedLineColumns({
    columns: props.columns,
    hiddenKeys: props.hiddenKeys,
    layout: lineTableLayout(viewport),
  });
  const views = <>
    <ViewPicker search={props.search} views={props.views} setParams={props.setParams} />
    <SavedViewActions {...props} />
  </>;
  const tools = <div className="line-desk-view-tools" role="group" aria-label="列表工具">
    <DisplayOptions {...props} showColumns={!isPhone} />
    <a className="line-desk-secondary-action" href={exportAddress({ query: props.query, columns: shown })}>
      <Download size={16} aria-hidden="true" />导出 Excel
    </a>
  </div>;
  return <div className="line-desk-view-bar">
    {isPhone ? <>
      {props.summary}
      <PhoneListActions>{views}{tools}</PhoneListActions>
    </> : <>{views}{props.summary}{tools}</>}
  </div>;
}

function PhoneListActions({ children }: { readonly children: ReactNode }) {
  const id = useId();
  const [isOpen, setOpen] = useState(false);
  return <div className="line-desk-list-actions" data-open={isOpen}>
    <Button className="line-desk-secondary-action" aria-expanded={isOpen} aria-controls={id} onClick={() => setOpen((value) => !value)}>
      清单操作 <ChevronDown size={15} aria-hidden="true" />
    </Button>
    <div id={id} className="line-desk-view-bar line-desk-list-actions-content" hidden={!isOpen}>{children}</div>
  </div>;
}

function SavedViewActions(props: ViewBarProps) {
  const selected = selectedViewOf({ search: props.search, views: props.views });
  const isModified = isViewModified({ search: props.search, view: selected });
  return <div className="line-desk-view-actions" role="group" aria-label="视图操作">
    {selected === undefined || !isModified ? null : <ModifiedActions search={props.search} view={selected} setParams={props.setParams} />}
    {selected === undefined ? null : <Button onClick={() => props.setParams(clearFiltersAddress(props.search))}>退出视图</Button>}
    <SaveViewButton isDisabled={props.userId === ''} onSave={(label) => saveAsView(props, label)} />
  </div>;
}

function ViewPicker(props: {
  readonly search: string;
  readonly views: readonly SavedView[];
  readonly setParams: SearchWriter;
}): ReactNode {
  const selected = selectedViewOf({ search: props.search, views: props.views });
  return (
    <div className="line-desk-view-picker">
      <ViewSwitch
        aria-label="常用视图"
        options={props.views.map((view) => ({ label: view.label, value: view.id }))}
        value={selected?.id ?? ''}
        style={{ width: 'max-content' }}
        onChange={(picked) => applyPickedView({ search: props.search, views: props.views, setParams: props.setParams, picked })}
      />
    </div>
  );
}

function applyPickedView(input: { readonly search: string; readonly views: readonly SavedView[]; readonly setParams: SearchWriter; readonly picked: string }): void {
  const view = input.views.find((item) => item.id === input.picked);
  if (view === undefined) return;
  input.setParams(viewAddress({ search: input.search, view }));
}

function ModifiedActions(props: { readonly search: string; readonly view: SavedView; readonly setParams: SearchWriter }): ReactNode {
  return (
    <>
      <Tag>已修改</Tag>
      <Button onClick={() => props.setParams(viewAddress({ search: props.search, view: props.view }))}>清除</Button>
    </>
  );
}

function saveAsView(props: Pick<ViewBarProps, 'search' | 'userId' | 'setMessage' | 'setParams'>, label: string): boolean {
  const query = saveAddress(props.search);
  const id = saveCurrent({ userId: props.userId, search: query, label, setMessage: props.setMessage });
  if (id === undefined) return false;
  props.setParams(viewAddress({ search: props.search, view: { id, label: id, query } }));
  return true;
}

type DisplayPreferences = Pick<ViewBarProps, 'columns' | 'density' | 'hiddenKeys' | 'search' | 'setParams'>;

function DisplayOptions(props: DisplayPreferences & { readonly showColumns: boolean }): ReactNode {
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger className="line-desk-secondary-action">
        <SlidersHorizontal size={16} aria-hidden="true" />显示设置
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="line-desk-column-menu" align="end" sideOffset={4} collisionPadding={8} loop>
          <DropdownMenu.Label className="line-desk-display-label">列表密度</DropdownMenu.Label>
          <DropdownMenu.RadioGroup value={props.density} onValueChange={(value) => {
            if (value === 'small' || value === 'middle') props.setParams(densityAddress({ search: props.search, density: value }));
          }}>
            {DENSITY_OPTIONS.map(({ value, label }) => <DropdownMenu.RadioItem key={value} value={value} className="line-desk-column-menu-item">
              <DisplayIndicator />{label}
            </DropdownMenu.RadioItem>)}
          </DropdownMenu.RadioGroup>
          {props.showColumns ? <VisibleColumnOptions {...props} /> : null}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

function VisibleColumnOptions(props: DisplayPreferences) {
  const hidden = new Set(props.hiddenKeys);
  return <>
    <DropdownMenu.Separator className="line-desk-display-separator" />
    <DropdownMenu.Label className="line-desk-display-label">显示列</DropdownMenu.Label>
    {hideableColumns(props.columns).map((column) => <DropdownMenu.CheckboxItem className="line-desk-column-menu-item"
      key={column.key} checked={!hidden.has(column.key)} onSelect={(event) => event.preventDefault()}
      onCheckedChange={() => props.setParams(toggleColumn({ search: props.search, hiddenKeys: props.hiddenKeys, key: column.key }))}>
      <DisplayIndicator />{column.title}
    </DropdownMenu.CheckboxItem>)}
  </>;
}

function DisplayIndicator() {
  return <span className="line-desk-column-menu-indicator" aria-hidden="true">
    <DropdownMenu.ItemIndicator><Check size={15} /></DropdownMenu.ItemIndicator>
  </span>;
}

function copyParam(input: { readonly from: URLSearchParams; readonly to: URLSearchParams; readonly key: string }): void {
  const value = input.from.get(input.key);
  if (value === null) input.to.delete(input.key);
  else input.to.set(input.key, value);
}

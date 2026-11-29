import { useId, useState } from 'react';
import { Alert, Flex, Select, Table, Typography, type TableProps } from 'antd';
import type { ImportBatchSummary } from '@sw/contracts';
import { formatQuantity } from '../../shared/ui/format.js';
import { surfaceStyle } from '../../shared/ui/page.js';
import { SectionGroup } from '../../shared/ui/section.js';
import { space } from '../../theme/tokens.js';

type Summary = Pick<ImportBatchSummary, 'status' | 'bomPreview'>;
type Group = NonNullable<Summary['bomPreview']>['groups'][number];
type Part = Group['parts'][number];
type Values = NonNullable<Part['before']>;
type PartRow = Part & { readonly key: number };
type Counts = Record<Part['kind'], number>;

const bomPreviewRequired = '这批 BOM 没有保存完整清单差异。请重新上传并核对后提交。';
const bomPreviewChanged = '工作台中的 BOM 自本次核对后已有变更。请重新上传并核对后提交。';

const labels = { removed: '移除', changed: '变更', added: '新增', retained: '保留' } satisfies Record<Part['kind'], string>;

export function canCommitBom(summary: ImportBatchSummary): boolean {
  return summary.template !== 'bom-v1' || summary.bomPreview?.stale === false;
}

export function bomCommitFailureText(state: string | undefined): string | undefined {
  if (state === 'BOM_PREVIEW_CHANGED') return bomPreviewChanged;
  return state === 'BOM_PREVIEW_REQUIRED' ? bomPreviewRequired : undefined;
}

export function BomImportPreview({ summary }: { readonly summary: Summary }) {
  if (summary.status === 'failed') return null;
  const isParsed = summary.status === 'parsed';
  return <SectionGroup title={isParsed ? 'BOM 完整清单差异' : 'BOM 批次差异'}>
    <Flex vertical gap={space[2]} style={{ ...surfaceStyle(), padding: space[3], minWidth: 0 }}>
      {summary.bomPreview === undefined ? <Alert type={isParsed ? 'warning' : 'info'}
        title={isParsed ? bomPreviewRequired : '此历史批次未保存 BOM 差异'} /> :
        <BomGroups preview={summary.bomPreview} isParsed={isParsed} />}
    </Flex>
  </SectionGroup>;
}

function BomGroups({ preview, isParsed }: { readonly preview: NonNullable<Summary['bomPreview']>; readonly isParsed: boolean }) {
  const { groups } = preview;
  const id = useId();
  const [barcode, setBarcode] = useState<string>();
  const selected = groups.find((group) => group.barcode === barcode)
    ?? groups.find((group) => group.parts.some((part) => part.kind === 'removed')) ?? groups[0];
  if (selected === undefined) return <Typography.Text>本批没有可核对的成品子件。</Typography.Text>;
  const counts = countsOf(groups.flatMap(({ parts }) => parts));
  return <>
    {preview.stale ? <Alert type="warning" title={bomPreviewChanged} /> : null}
    <Typography.Text>{groups.length} 个成品 · {countText(counts)}</Typography.Text>
    {isParsed && !preview.stale ? <ReplacementNotice removed={counts.removed} /> : null}
    {groups.length === 1 ? null : <Flex vertical gap={space[1]} style={{ maxWidth: 480 }}>
      <label htmlFor={id}>核对成品</label>
      <Select id={id} value={selected.barcode} onChange={setBarcode} showSearch={{ optionFilterProp: 'label' }}
        options={groups.map((group) => ({ value: group.barcode, label: productTitle(group) }))} />
    </Flex>}
    <GroupPreview key={selected.barcode} group={selected} />
  </>;
}

function ReplacementNotice({ removed }: { readonly removed: number }) {
  return <Typography.Text type={removed > 0 ? 'warning' : 'secondary'}>
    确认导入会按成品替换完整清单。{removed > 0 ? `本批将移除 ${removed} 条子件关联，可在对应成品明细核对。` : ''}
  </Typography.Text>;
}

function GroupPreview({ group }: { readonly group: Group }) {
  const titleId = useId();
  const incomingCodes = new Set(group.parts.filter(({ kind }) => kind !== 'removed').map(({ partCode }) => partCode));
  const columns: NonNullable<TableProps<PartRow>['columns']> = [
    { title: '子件', key: 'part', render: (_, part) => <>
      <Typography.Text strong style={{ whiteSpace: 'nowrap' }}>{part.partCode}</Typography.Text>
      <div>{part.after?.partName || part.before?.partName || '—'}</div>
    </> },
    { title: '处理', dataIndex: 'kind', key: 'kind', className: 'bom-preview-action', render: (_, part) => labels[part.kind] },
    { title: '核对明细', key: 'diff', render: (_, part) => <PartDetail part={part} hasIncomingCode={incomingCodes.has(part.partCode)} /> },
  ];
  return <div>
    <Typography.Title level={3} id={titleId} style={{ marginBlock: space[1], overflowWrap: 'anywhere' }}>
      {productTitle(group)}
    </Typography.Title>
    {group.quantities === null ? null : <div style={{ marginBottom: space[1] }}>
      <FieldDifferences values={quantityDifferences(group.quantities)} />
    </div>}
    <div role="region" aria-labelledby={titleId} tabIndex={0} style={{ overflowX: 'auto', overflowWrap: 'anywhere' }}>
      <style>{'.bom-preview-action { white-space: nowrap; }'}</style>
      <Table<PartRow> columns={columns} dataSource={group.parts.map((part, key) => ({ ...part, key }))}
        size="small" rowKey="key" pagination={group.parts.length > 20 ? { pageSize: 20, showSizeChanger: false } : false} />
    </div>
  </div>;
}

function PartDetail({ part, hasIncomingCode }: { readonly part: Part; readonly hasIncomingCode: boolean }) {
  if (part.kind === 'removed') return <Typography.Text type="secondary">
    {hasIncomingCode ? '本表仍列此条码，本次移除一条重复记录' : '原清单有此子件，本表未列'}
  </Typography.Text>;
  return <>
    <Typography.Text type="secondary">本表第 {part.rowNo} 行</Typography.Text>
    {part.kind === 'changed' ? <FieldDifferences values={partDifferences({ before: part.before, after: part.after })} /> : null}
  </>;
}

type Difference = { readonly label: string; readonly before: string; readonly after: string };
type Pair<T> = { readonly before: T; readonly after: T };
type Quantities = Pick<Values, 'reorderCount' | 'cumulativeQty'>;

function FieldDifferences({ values }: { readonly values: readonly Difference[] }) {
  return <ul style={{ margin: 0, paddingInlineStart: space[3] }}>
    {values.map(({ label, before, after }) => <li key={label}>{label} {before} → {after}</li>)}
  </ul>;
}

function partDifferences({ before, after }: Pair<Values>): readonly Difference[] {
  return [
    ...addDifference('子件名称', [before.partName, after.partName]),
    ...addDifference('成品名称', [before.productName, after.productName]),
    ...quantityDifferences({ before, after }),
    ...addDifference('合并单元格填充', [before.mergedFill ? '是' : '否', after.mergedFill ? '是' : '否']),
  ];
}

function quantityDifferences({ before, after }: Pair<Quantities>): readonly Difference[] {
  return [
    ...addDifference('成品翻单次数', [formatQuantity(before.reorderCount), formatQuantity(after.reorderCount)]),
    ...addDifference('累计数量', [formatQuantity(before.cumulativeQty), formatQuantity(after.cumulativeQty)]),
  ];
}

function addDifference(label: string, [before, after]: readonly [string, string]): Difference[] {
  return before === after ? [] : [{ label, before: before || '—', after: after || '—' }];
}

function productTitle({ productName, barcode }: Group): string {
  return productName === '' ? barcode : `${productName} · ${barcode}`;
}

function countsOf(parts: readonly Part[]): Counts {
  const counts = { removed: 0, changed: 0, added: 0, retained: 0 };
  for (const { kind } of parts) counts[kind] += 1;
  return counts;
}

function countText({ added, retained, changed, removed }: Counts): string {
  return `新增\u00a0${added} · 保留\u00a0${retained} · 变更\u00a0${changed} · 移除\u00a0${removed}`;
}

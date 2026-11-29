import { useEffect, useState } from 'react';
import { Alert, Button, Card, Flex, Table, Typography, type TableProps } from 'antd';
import { ImportRowViewSchema, listResponseSchema, type ImportBatchSummary, type ImportRowView, type ListResponse } from '@sw/contracts';
import { importActionLabel } from '@sw/domain';
import { z } from 'zod';
import { apiGetWithSignal } from '../../shared/api/client.js';
import { space } from '../../theme/tokens.js';
import { ImportPagination } from './ImportPagination.js';
import { ImportSourceButton, ImportSourceDrawer, sourceText, UnavailableImportSource, type ImportSourceRecord } from './ImportSourceDrawer.js';
import { importSourceKey, importSourceQuery, previewPage, useImportSource, type ImportSourceState } from './import-source.js';

const PAGE_SIZE = 20;
const rowsSchema = listResponseSchema(ImportRowViewSchema);
const sourceRowSchema = z.tuple([z.literal('standalone'), z.string(), z.number().int().positive()]);
const payload = z.record(z.string(), z.unknown());
const originalCell = z.object({ raw: z.string().nullable().optional(), value: z.unknown() });
const poValue = z.object({ poRaw: z.string().nullable() });

type Row = ReturnType<typeof previewRow>;
type Load = { readonly kind: 'loading' } | { readonly kind: 'failed' } | { readonly kind: 'ready'; readonly result: ListResponse<ImportRowView> };
type Response = { readonly key: string; readonly load: Load };

export function StandaloneProcurementPreview({ summary }: { readonly summary: ImportBatchSummary }) {
  if (summary.template !== 'po-master-v1' || summary.procurementReplayOf !== undefined || summary.stats.rows === 0) return null;
  return <ProcurementRows summary={summary} />;
}

function ProcurementRows({ summary }: { readonly summary: ImportBatchSummary }) {
  const source = useImportSource();
  const page = previewPage(source.params, importSourceQuery.standalone);
  const { load, retry } = useRows(summary, page);
  const total = load.kind === 'ready' ? load.result.page.total : summary.stats.rows;
  const last = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const move = (next: number) => source.update({ drawer: null, source: null, [importSourceQuery.standalone]: next === 1 ? null : String(next) }, true);
  const rows = load.kind === 'ready' ? load.result.items.map(previewRow) : [];
  const selected = rows.find((row) => row.key === source.sourceKey);
  const isOutside = load.kind === 'ready' && page > last;
  const isMissing = load.kind === 'ready' && !isOutside && selected === undefined && isStandaloneSource(source.sourceKey);
  useEffect(() => {
    if (isOutside) move(last);
  }, [last, move, isOutside]);
  return <Card title="采购订单总表明细">
    {isMissing ? <UnavailableImportSource onClear={source.close} /> : null}
    <PreviewTable load={load} rows={rows} source={source} retry={retry} />
    <ImportPagination label="采购订单总表明细分页" page={Math.min(page, last)} pageSize={PAGE_SIZE} total={total} onChange={move} />
    <ImportSourceDrawer source={source} fileName={summary.file.originalName} record={selected === undefined ? null : rowSource(selected)} />
  </Card>;
}

function PreviewTable({ load, rows, source, retry }: {
  readonly load: Load;
  readonly rows: readonly Row[];
  readonly source: ImportSourceState;
  readonly retry: () => void;
}) {
  if (load.kind === 'failed') return <Alert type="error" title="采购订单总表明细没有读出来。"
    action={<Button onClick={retry}>重试</Button>} />;
  return <div role="region" aria-label="采购订单总表明细" tabIndex={0} aria-busy={load.kind === 'loading'} style={{ overflowX: 'auto' }}>
    <Table<Row> size="small" pagination={false} rowKey="id" columns={columns(source)} dataSource={rows}
      loading={load.kind === 'loading'} locale={{ emptyText: '这页没有明细。' }} style={{ minInlineSize: 320 }} />
  </div>;
}

function useRows({ id, revision }: Pick<ImportBatchSummary, 'id' | 'revision'>, page: number) {
  const [attempt, setAttempt] = useState(0);
  const [response, setResponse] = useState<Response>();
  const key = JSON.stringify([id, revision, page, attempt]);
  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
    const path = `/api/v1/imports/${encodeURIComponent(id)}/rows?${query}`;
    void apiGetWithSignal({ path, schema: rowsSchema, signal: controller.signal })
      .then((result) => { if (!controller.signal.aborted) setResponse({ key, load: { kind: 'ready', result } }); })
      .catch(() => { if (!controller.signal.aborted) setResponse({ key, load: { kind: 'failed' } }); });
    return () => controller.abort();
  }, [id, key, page]);
  const load: Load = response?.key === key ? response.load : { kind: 'loading' };
  return { load, retry: () => setAttempt((value) => value + 1) };
}

function columns(source: ImportSourceState): NonNullable<TableProps<Row>['columns']> {
  return [
    { title: '品名与订单信息', key: 'order', rowScope: 'row', render: (_, row) => <Flex vertical>
      <Typography.Text strong style={{ overflowWrap: 'anywhere' }}>{row.name ?? '品名未填'}</Typography.Text>
      {row.po === null ? null : <Typography.Text style={{ overflowWrap: 'anywhere' }}>{row.po}</Typography.Text>}
      {row.barcode === null ? null : <Typography.Text type="secondary" style={{ overflowWrap: 'anywhere' }}>{row.barcode}</Typography.Text>}
    </Flex> },
    { title: '动作', key: 'action', width: 72, render: (_, row) => importActionLabel(row.action) },
    { title: '原表', key: 'source', width: '34%', render: (_, row) => <Flex vertical align="start" gap={space[1]}>
      <Typography.Text style={{ overflowWrap: 'anywhere' }}>{sourceText(row)}</Typography.Text>
      <ImportSourceButton source={source} recordKey={row.key} label={`查看来源 ${sourceText(row)}`} />
    </Flex> },
  ];
}

function previewRow(row: ImportRowView) {
  const raw = payload.safeParse(row.raw).data;
  const parsed = payload.safeParse(row.parsed).data;
  const value = (key: string) => originalValue(raw?.[key], parsed?.[key]);
  const text = (key: string) => scalarText(value(key));
  const po = value('po');
  return {
    id: row.id, sheetName: row.sheetName, rowNo: row.rowNo, action: row.action, issues: row.issues, skipReason: row.skipReason,
    key: importSourceKey('standalone', row), po: scalarText(po) ?? poValue.safeParse(po).data?.poRaw ?? null,
    name: text('nameRaw'), barcode: text('barcodeRaw'), supplier: text('supplierRaw'), qty: text('qtyOrdered'), status: text('statusReported'),
  };
}

function originalValue(raw: unknown, parsed: unknown): unknown {
  const source = originalCell.safeParse(raw).data;
  const parsedCell = originalCell.safeParse(parsed).data;
  return source?.raw ?? parsedCell?.raw ?? parsedCell?.value ?? source?.value ?? scalarText(raw) ?? scalarText(parsed);
}

function scalarText(value: unknown): string | null {
  if (typeof value === 'string') return value.trim() === '' ? null : value;
  return typeof value === 'number' ? String(value) : null;
}

function rowSource(row: Row): ImportSourceRecord {
  const issues = row.issues.map(({ message }) => message);
  const reason = row.skipReason ?? issues.join('。');
  const values = [
    ['品名', row.name], ['PO 单号', row.po], ['条码', row.barcode],
    ['供应商', row.supplier], ['订单数量', row.qty], ['原表状态', row.status],
    ['导入动作', importActionLabel(row.action)],
  ] as const;
  return {
    key: row.key, location: row, items: values.map(([label, value]) => ({ key: label, label, children: value ?? '未填' })),
    result: { kind: 'local', text: reason || '原表行用于核对本次导入。' },
  };
}

function isStandaloneSource(key: string | null): boolean {
  if (key === null) return false;
  try {
    return sourceRowSchema.safeParse(JSON.parse(key)).success;
  } catch {
    return false;
  }
}

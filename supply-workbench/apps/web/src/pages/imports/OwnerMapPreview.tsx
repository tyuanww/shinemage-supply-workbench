import { Alert, Button, Empty, Flex, Skeleton, Table, Typography, type TableProps } from 'antd';
import { useEffect, useState } from 'react';
import { ImportRowViewSchema, listResponseSchema, type ImportBatchSummary, type ImportRowView } from '@sw/contracts';
import { importActionLabel, issueLabel } from '@sw/domain';
import { z } from 'zod';
import { apiGetWithSignal } from '../../shared/api/client.js';
import { SectionGroup } from '../../shared/ui/section.js';
import { space } from '../../theme/tokens.js';
import { ImportPagination } from './ImportPagination.js';
import { importSourceQuery, previewPage, useImportSource } from './import-source.js';

const size = 20;
const schema = listResponseSchema(ImportRowViewSchema);
const sourceSchema = z.object({
  poRaw: z.string(), ownerNameRaw: z.string(),
  mappingPreview: z.object({
    outsideScope: z.number().int().nonnegative(),
    lines: z.array(z.object({ id: z.string(), itemName: z.string().nullable(), beforeOwner: z.string().nullable(), buyerUserId: z.string().nullable(),
      outcome: z.enum(['keep', 'assign', 'pending']) })),
  }).optional(),
});
type Source = z.infer<typeof sourceSchema>;
type Load = { readonly key: string; readonly result: z.output<typeof schema> | null };
type PreviewRow = ImportRowView & { readonly source: Source | undefined; readonly isCommitted: boolean };

export function OwnerMapPreview({ summary }: { readonly summary: Pick<ImportBatchSummary, 'id' | 'status' | 'revision'> }) {
  const source = useImportSource();
  const page = previewPage(source.params, importSourceQuery.owner);
  const [load, setLoad] = useState<Load>();
  const [attempt, setAttempt] = useState(0);
  const key = `${summary.id}/${summary.revision}/${page}/${attempt}`;
  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ page: String(page), pageSize: String(size) });
    const path = `/api/v1/imports/${encodeURIComponent(summary.id)}/rows?${query}`;
    void apiGetWithSignal({ path, schema, signal: controller.signal }).then((result) => {
      if (!controller.signal.aborted) setLoad({ key, result });
    }).catch(() => {
      if (!controller.signal.aborted) setLoad({ key, result: null });
    });
    return () => controller.abort();
  }, [key, page, summary.id]);
  const current = load?.key === key ? load.result : undefined;
  return <SectionGroup title={summary.status === 'committed' ? '负责人映射回执' : '核对负责人映射'}>
    <Flex vertical gap={space[2]}>
      {current === undefined ? <Skeleton active /> : current === null
        ? <Alert type="error" title="负责人映射还没有读出来。" action={<Button onClick={() => setAttempt((value) => value + 1)}>重试</Button>} />
        : <OwnerMapRows rows={current.items} isCommitted={summary.status === 'committed'} />}
      <ImportPagination label="负责人映射明细分页" page={page} pageSize={size} total={current?.page.total ?? 0}
        onChange={(value) => source.update({ [importSourceQuery.owner]: value === 1 ? null : String(value) }, true)} />
    </Flex>
  </SectionGroup>;
}

function OwnerMapRows({ rows, isCommitted }: { readonly rows: readonly ImportRowView[]; readonly isCommitted: boolean }) {
  if (rows.length === 0) return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="这一页没有负责人映射记录。" />;
  return <div role="region" tabIndex={0} aria-label="负责人映射明细" style={{ overflowX: 'auto' }}>
    <Table<PreviewRow> size="small" rowKey="id" pagination={false} dataSource={rows.map((row) => ({
      ...row, source: sourceSchema.safeParse(row.parsed).data, isCommitted,
    }))} columns={columns} />
  </div>;
}

const columns: NonNullable<TableProps<PreviewRow>['columns']> = [
  { title: '原表位置', key: 'source', render: (_, row) => `${row.sheetName} · 第 ${row.rowNo} 行` },
  { title: '采购单与来源姓名', key: 'input', render: (_, row) => <div>
    <Typography.Text strong>{row.source?.poRaw || '—'}</Typography.Text>
    <div>{row.source?.ownerNameRaw || '—'}</div>
  </div> },
  { title: '订单行与归属', key: 'scope', render: (_, row) => <MappingScope mapping={row.source?.mappingPreview} isCommitted={row.isCommitted} /> },
  { title: '处理', key: 'result', render: (_, row) => <div>
    {importActionLabel(row.action)}
    {row.issues.map(({ code, column }) => <div key={`${code}/${column}`}>{issueLabel(code)}</div>)}
  </div> },
];

function MappingScope({ mapping, isCommitted }: { readonly mapping: Source['mappingPreview']; readonly isCommitted: boolean }) {
  if (mapping === undefined) return <>—</>;
  return <>
    {mapping.outsideScope > 0 ? <p>有 {mapping.outsideScope} 条订单行超出当前分派范围。</p> : null}
    {mapping.lines.map(({ id, itemName, beforeOwner, buyerUserId, outcome }) => <p key={id}>
      {itemName || id} · 导入前 {beforeOwner || (buyerUserId === null ? '未分派' : '已分派')} · {isCommitted ? outcomes[outcome].done : outcomes[outcome].preview}
    </p>)}
  </>;
}

const outcomes = {
  keep: { preview: '保留已有归属', done: '已保留原归属' },
  assign: { preview: '按来源分派', done: '已按来源分派' },
  pending: { preview: '进入待映射', done: '已列入待映射' },
};

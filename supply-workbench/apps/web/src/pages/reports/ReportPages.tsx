import { useEffect, useState } from 'react';
import { useParams, useSearchParams } from 'react-router';
import { Alert, Button, Card, Flex, Form, Input, Result, Skeleton, Tag, Typography } from 'antd';
import { FeishuPublishResultSchema, WeeklyReportDetailSchema, WeeklyReportListItemSchema, WeeklyReportSchema, listResponseSchema, type WeeklyReportDetail, type WeeklyReportListItem } from '@sw/contracts';
import { apiDownload, apiErrorMessage, apiGet, apiSend } from '../../shared/api/client.js';
import { feishuButton } from '../../features/reporting/index.js';
import { useCanWrite } from '../../shared/actor.js';
import { WorkbenchPage } from '../../shared/ui/page.js';
import type { UiNotice } from '../../shared/ui/notice.js';
import { space } from '../../theme/tokens.js';
import { ReportHistory } from './report-history.js';
import { ReportSections } from './report-sections.js';
import './reports.css';

export { ReportPrintPage } from './ReportPrintPage.js';

const fileSchema = {
  safeParse(value: unknown) {
    if (typeof value !== 'object' || value === null || !('fileId' in value) || !('fileName' in value)) return { success: false as const };
    if (typeof value.fileId !== 'string' || typeof value.fileName !== 'string') return { success: false as const };
    return { success: true as const, data: { fileId: value.fileId, fileName: value.fileName } };
  },
};
const REPORT_WEEK_INPUT_ID = 'report-week-start';

export function ReportListPage() {
  const [items, setItems] = useState<readonly WeeklyReportListItem[]>([]);
  const [message, setMessage] = useState<UiNotice | null>(null);
  // Render the actionable form in SSR snapshots; the first browser effect
  // switches to loading while the list request is in flight.
  const [isLoaded, setLoaded] = useState(true);
  const [loadError, setLoadError] = useState('');
  const canGenerate = useCanWrite('reports.generate');
  const load = () => {
    setLoaded(false);
    setLoadError('');
    setMessage(null);
    void loadList(setItems, setMessage).then((ok) => {
      if (!ok) setLoadError('检查登录或网络后重试。');
    }).catch(() => {
      setLoadError('检查登录或网络后重试。');
    }).finally(() => setLoaded(true));
  };
  useEffect(() => { load(); }, []);
  let body;
  if (!isLoaded) {
    body = <Skeleton active paragraph={{ rows: 8 }} />;
  } else if (loadError !== '') {
    body = <Result
      status="error"
      title="周报列表没有读出来"
      subTitle={loadError}
      extra={<Button type="primary" onClick={load}>重试</Button>}
    />;
  } else {
    body = <ReportListBody items={items} message={message} setItems={setItems} setMessage={setMessage} canGenerate={canGenerate} />;
  }
  return (
    <WorkbenchPage title="周报">
      {body}
    </WorkbenchPage>
  );
}

function ReportListBody(props: {
  readonly items: readonly WeeklyReportListItem[];
  readonly message: UiNotice | null;
  readonly setItems: (items: readonly WeeklyReportListItem[]) => void;
  readonly setMessage: (message: UiNotice | null) => void;
  readonly canGenerate: boolean;
}) {
  const { items, message, canGenerate } = props;
  return (
    <Flex vertical gap={space[3]} className="report-workspace">
      {message === null ? null : <Alert type={message.kind} showIcon title={message.text} />}
      {canGenerate ? <ReportForm setItems={props.setItems} setMessage={props.setMessage} /> : null}
      <ReportHistory items={items} {...(canGenerate ? { onFocusWeek: () => document.getElementById(REPORT_WEEK_INPUT_ID)?.focus() } : {})} />
    </Flex>
  );
}

function ReportForm({ setItems, setMessage }: {
  readonly setItems: (items: readonly WeeklyReportListItem[]) => void;
  readonly setMessage: (message: UiNotice | null) => void;
}) {
  const [params] = useSearchParams();
  const requestedWeekStart = params.get('weekStart');
  const initialWeekStart = requestedWeekStart !== null && isMondayIso(requestedWeekStart) ? requestedWeekStart : undefined;
  const [isCreating, setCreating] = useState(false);
  function submit({ weekStart }: { readonly weekStart: string }): void {
    if (isCreating) return;
    setCreating(true);
    void createReport({ weekStart, setItems, setMessage }).finally(() => setCreating(false));
  }
  return <Card className="report-compose">
    <Typography.Title level={2} style={{ marginTop: 0 }}>生成周报</Typography.Title>
    <Form<{ readonly weekStart: string }>
      layout="vertical"
      key={requestedWeekStart}
      initialValues={{ weekStart: initialWeekStart }}
      scrollToFirstError={{ focus: true }}
      onFinish={submit}
      style={{ maxWidth: 560 }}
    >
      <Form.Item name="weekStart" label="周一" htmlFor={REPORT_WEEK_INPUT_ID} extra="选择报表起始周的周一" validateFirst rules={[
        { required: true, message: '请选择周一日期。' },
        { validator: (_rule, value: unknown) => typeof value === 'string' && isMondayIso(value) ? Promise.resolve() : Promise.reject(new Error('报表起始日必须是周一。')) },
      ]}>
        <Input id={REPORT_WEEK_INPUT_ID} type="date" style={{ width: 160, maxWidth: '100%' }} />
      </Form.Item>
      <Form.Item style={{ marginBottom: 0 }}>
        <Button type="primary" htmlType="submit" loading={isCreating} disabled={isCreating}>生成全店周报</Button>
      </Form.Item>
    </Form>
  </Card>;
}

export function ReportDetailPage() {
  const params = useParams();
  const [report, setReport] = useState<WeeklyReportDetail | null>(null);
  const [message, setMessage] = useState<UiNotice | null>(null);
  const [isPublishing, setPublishing] = useState(false);
  const [isLoaded, setLoaded] = useState(false);
  const [exporting, setExporting] = useState<'xlsx' | 'pdf' | null>(null);
  const id = params.id ?? '';
  const isConfigured = report === null ? null : report.feishuConfigured;
  const load = () => {
    if (id === '') {
      setLoaded(true);
      setReport(null);
      setMessage({ kind: 'error', text: '缺少周报编号。' });
      return;
    }
    setLoaded(false);
    setMessage(null);
    void loadOne({ id, setReport, setMessage }).finally(() => setLoaded(true));
  };
  useEffect(() => { load(); }, [id]);
  return (
    <WorkbenchPage title="周报详情" browserTitle={report === null ? '周报详情' : `周报 ${report.weekStart}`} maxWidth={1440}>
      <ReportDetailContent report={report} message={message} isLoaded={isLoaded} load={load} id={id} isConfigured={isConfigured} isPublishing={isPublishing} setPublishing={setPublishing} exporting={exporting} setExporting={setExporting} setMessage={setMessage} />
    </WorkbenchPage>
  );
}

function ReportDetailContent(input: {
  readonly report: WeeklyReportDetail | null;
  readonly message: UiNotice | null;
  readonly isLoaded: boolean;
  readonly load: () => void;
  readonly id: string;
  readonly isConfigured: boolean | null;
  readonly isPublishing: boolean;
  readonly setPublishing: (value: boolean) => void;
  readonly exporting: 'xlsx' | 'pdf' | null;
  readonly setExporting: (value: 'xlsx' | 'pdf' | null) => void;
  readonly setMessage: (value: UiNotice | null) => void;
}) {
  const canExport = useCanWrite('reports.export');
  const canPublish = useCanWrite('reports.generate');
  if (!input.isLoaded) return <Skeleton active paragraph={{ rows: 6 }} />;
  if (input.report === null) return <Result status="error" title="周报没有读出来" subTitle={input.message?.text || '检查登录或网络后重试。'} extra={<Button type="primary" onClick={input.load}>重试</Button>} />;
  return (
    <div className="report-workspace">
      {input.message === null ? null : <Alert type={input.message.kind} showIcon title={input.message.text} style={{ marginBottom: space[3] }} />}
      <Card className="report-summary" style={{ marginBottom: space[3] }}>
        <Flex vertical gap={space[2]}>
          <ReportIdentity report={input.report} />
          <Flex gap={space[1]} align="center" wrap className="report-actions">
            {canExport ? <Button loading={input.exporting === 'xlsx'} disabled={input.exporting !== null} onClick={() => { input.setExporting('xlsx'); void download({ id: input.id, format: 'xlsx', setMessage: input.setMessage }).finally(() => input.setExporting(null)); }}>导出 Excel</Button> : null}
            {canExport ? <Button loading={input.exporting === 'pdf'} disabled={input.exporting !== null} onClick={() => { input.setExporting('pdf'); void download({ id: input.id, format: 'pdf', setMessage: input.setMessage }).finally(() => input.setExporting(null)); }}>导出 PDF</Button> : null}
            <Button href={`/reports/${input.id}/print`}>打印页</Button>
            {canPublish ? <FeishuPublish configured={input.isConfigured} isPending={input.isPublishing} onPublish={() => { void publish({ id: input.id, configured: input.isConfigured, setMessage: input.setMessage, setPublishing: input.setPublishing }); }} /> : null}
          </Flex>
        </Flex>
      </Card>
      <ReportSections data={input.report.data} />
    </div>
  );
}

function ReportIdentity({ report }: { readonly report: WeeklyReportDetail }) {
  return <>
    <Flex gap={space[1]} align="baseline" wrap>
      <Typography.Title level={2} style={{ margin: 0 }}>{report.weekStart} 到 {report.weekEnd}</Typography.Title>
      <Typography.Text type="secondary">全店</Typography.Text>
    </Flex>
    <Flex gap={space[1]} align="center" wrap>
      {report.supersededBy === null ? <Tag color="success">当前版本</Tag> : <Tag>历史版本</Tag>}
      <Typography.Text type="secondary">生成于 {new Date(report.generatedAt).toLocaleString('zh-CN')}</Typography.Text>
    </Flex>
  </>;
}

export function FeishuPublish(props: {
  readonly configured: boolean | null;
  readonly isPending: boolean;
  readonly onPublish: () => void;
}) {
  const canPublish = useCanWrite('reports.generate');
  if (!canPublish) return null;
  const button = props.configured === null ? { disabled: true, hint: '' } : feishuButton(props.configured);
  return (
    <>
      <Button disabled={button.disabled} loading={props.isPending} onClick={props.onPublish}>写入飞书文档</Button>
      {button.hint === '' ? null : <Typography.Text type="secondary">{button.hint}</Typography.Text>}
    </>
  );
}

async function loadList(setItems: (items: readonly WeeklyReportListItem[]) => void, setMessage: (message: UiNotice | null) => void): Promise<boolean> {
  try {
    const listed = await apiGet('/api/v1/reports/weekly', listResponseSchema(WeeklyReportListItemSchema));
    setItems(listed.items);
    return true;
  } catch (error) {
    const message = apiErrorMessage(error);
    if (message === undefined) throw error;
    setMessage({ kind: 'error', text: message });
    return false;
  }
}

async function loadOne({ id, setReport, setMessage }: { readonly id: string; readonly setReport: (report: WeeklyReportDetail | null) => void; readonly setMessage: (message: UiNotice | null) => void }): Promise<boolean> {
  try {
    setReport(await apiGet(`/api/v1/reports/weekly/${encodeURIComponent(id)}`, WeeklyReportDetailSchema));
    setMessage(null);
    return true;
  } catch (error) {
    const message = apiErrorMessage(error);
    if (message === undefined) throw error;
    setReport(null);
    setMessage({ kind: 'error', text: message });
    return false;
  }
}

export async function publishWeekly(input: { readonly id: string; readonly configured: boolean }): Promise<string | null> {
  if (!input.configured) return null;
  const published = await apiSend({
    path: `/api/v1/reports/weekly/${encodeURIComponent(input.id)}/feishu`,
    method: 'POST',
    schema: FeishuPublishResultSchema,
  });
  return published.docUrl;
}

async function publish(input: {
  readonly id: string;
  readonly configured: boolean | null;
  readonly setMessage: (message: UiNotice | null) => void;
  readonly setPublishing: (isPending: boolean) => void;
}) {
  if (input.configured !== true) return;
  input.setPublishing(true);
  try {
    const docUrl = await publishWeekly({ id: input.id, configured: true });
    if (docUrl !== null) input.setMessage({ kind: 'info', text: docUrl });
  } catch (error) {
    const message = apiErrorMessage(error);
    if (message === undefined) throw error;
    input.setMessage({ kind: 'error', text: message });
  } finally {
    input.setPublishing(false);
  }
}

async function createReport({ weekStart, setItems, setMessage }: { readonly weekStart: string; readonly setItems: (items: readonly WeeklyReportListItem[]) => void; readonly setMessage: (message: UiNotice | null) => void }) {
  try {
    await apiSend({ path: '/api/v1/reports/weekly', method: 'POST', body: { weekStart }, schema: WeeklyReportSchema });
    setMessage({ kind: 'info', text: '已生成' });
    await loadList(setItems, setMessage);
  } catch (error) {
    const message = apiErrorMessage(error);
    if (message === undefined) throw error;
    setMessage({ kind: 'error', text: message });
  }
}

export function isMondayIso(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (match === null) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day && date.getUTCDay() === 1;
}

async function download({ id, format, setMessage }: { readonly id: string; readonly format: 'xlsx' | 'pdf'; readonly setMessage: (message: UiNotice | null) => void }) {
  try {
    const file = await apiSend({ path: `/api/v1/reports/weekly/${encodeURIComponent(id)}/exports`, method: 'POST', body: { format }, schema: fileSchema });
    await apiDownload({ path: `/files/${encodeURIComponent(file.fileId)}`, fileName: file.fileName });
    setMessage({ kind: 'info', text: `已下载 ${file.fileName}` });
  } catch (error) {
    const message = apiErrorMessage(error);
    if (message === undefined) throw error;
    setMessage({ kind: 'error', text: message });
  }
}

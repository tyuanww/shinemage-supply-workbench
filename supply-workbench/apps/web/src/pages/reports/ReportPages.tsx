import { useEffect, useState } from 'react';
import { useParams } from 'react-router';
import { Alert, Button, Card, Flex, Result, Skeleton, Tag, Typography } from 'antd';
import { FeishuPublishResultSchema, WeeklyReportDetailSchema, type WeeklyReportDetail } from '@sw/contracts';
import { apiDownload, apiErrorMessage, apiGet, apiSend } from '../../shared/api/client.js';
import { feishuButton } from '../../features/reporting/index.js';
import { useCanWrite } from '../../shared/actor.js';
import { WorkbenchPage } from '../../shared/ui/page.js';
import type { UiNotice } from '../../shared/ui/notice.js';
import { space } from '../../theme/tokens.js';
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

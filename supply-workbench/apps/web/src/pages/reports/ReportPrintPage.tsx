import { useEffect, useState } from 'react';
import { useParams } from 'react-router';
import { Button, ConfigProvider, Result, Skeleton } from 'antd';
import { WeeklyReportDetailSchema, type WeeklyReport } from '@sw/contracts';
import { apiErrorMessage, apiGet } from '../../shared/api/client.js';
import { printStyle } from '../../features/reporting/index.js';
import { PageHeader } from '../../shared/ui/page.js';
import { antdThemes } from '../../theme/antd.js';
import { resolvedPalette } from '../../theme/tokens.js';
import { ReportSections } from './report-sections.js';
import './reports.css';

export function ReportPrintPage() {
  const params = useParams();
  const [report, setReport] = useState<WeeklyReport | null>(null);
  const [error, setError] = useState('');
  const [isLoaded, setLoaded] = useState(false);
  const id = params.id ?? '';
  const load = () => {
    if (id === '') {
      setError('缺少周报编号。');
      setLoaded(true);
      return;
    }
    setLoaded(false);
    setError('');
    void apiGet(`/api/v1/reports/weekly/${encodeURIComponent(id)}`, WeeklyReportDetailSchema)
      .then((value) => { setReport(value); setLoaded(true); })
      .catch((caught: unknown) => { setReport(null); setError(apiErrorMessage(caught) ?? '周报没有读出来。'); setLoaded(true); });
  };
  useEffect(() => { load(); }, [id]);
  return (
    <ConfigProvider theme={antdThemes.light}>
      <main className="report-print" style={{ background: resolvedPalette.light.bg.surface, color: resolvedPalette.light.text.primary }}>
        <style>{printStyle()}</style>
        <PageHeader title="周报" showIdentity
          {...(report === null ? {} : { secondary: `全店 · ${report.weekStart} 到 ${report.weekEnd}` })}
          browserTitle={report === null ? '周报打印' : `周报打印 ${report.weekStart}`} />
        {!isLoaded ? <Skeleton active paragraph={{ rows: 8 }} /> : null}
        {isLoaded && report === null ? <Result status="error" title="周报没有读出来" subTitle={error || '检查登录或网络后重试。'} extra={<Button type="primary" onClick={load}>重试</Button>} /> : null}
        {isLoaded && report !== null ? <ReportSections data={report.data} print /> : null}
      </main>
    </ConfigProvider>
  );
}

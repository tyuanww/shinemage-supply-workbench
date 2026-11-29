import { ChevronDown } from 'lucide-react';
import { lineStageText } from '@sw/domain';
import type { LineSummary } from '@sw/contracts';
import { useId, useState, type ReactNode } from 'react';
import { formatQuantity } from '../../../shared/ui/format.js';
import { useLineSummary } from './use-line-summary.js';

export function LineResultSummary({ query, reload, total, children }: {
  readonly query: string;
  readonly reload: number;
  readonly total: number | null;
  readonly children: (summary: ReactNode) => ReactNode;
}) {
  const [openQuery, setOpenQuery] = useState<string | null>(null);
  if (openQuery !== null && openQuery !== query) setOpenQuery(null);
  const isOpen = openQuery === query;
  const summaryId = useId();
  return (
    <>
      {children(<div className="line-desk-summary-tools">
        <span className="line-desk-result-count" role="status">{total === null ? '' : `共 ${formatQuantity(total)} 行`}</span>
        <button type="button" className="line-desk-quiet-action"
          aria-expanded={isOpen}
          aria-controls={summaryId}
          onClick={() => setOpenQuery(isOpen ? null : query)}
        >
          查看分布 <ChevronDown size={15} aria-hidden="true" />
        </button>
      </div>)}
      <div className="line-desk-summary" id={summaryId} hidden={!isOpen}>
        {isOpen ? <SummaryBody query={query} reload={reload} /> : null}
      </div>
    </>
  );
}

function SummaryBody(request: Parameters<typeof useLineSummary>[0]) {
  const result = useLineSummary(request);
  if (result.summary !== null) return <LineSummaryStrip summary={result.summary} />;
  if (result.error !== '') return <p role="alert">订单分布读取失败。{result.error}</p>;
  return <p role="status">正在读取订单汇总…</p>;
}

function LineSummaryStrip({ summary }: { readonly summary: LineSummary }) {
  return <>
    <div role="group" aria-label="跟进中心筛选结果指标">
      <dl>
        <div><dt>含逾期批次</dt><dd>{formatQuantity(summary.overdue)} 行</dd></div>
        <div><dt>今日应到</dt><dd>{formatQuantity(summary.dueToday)} 行</dd></div>
        <div><dt>待确认日期</dt><dd>{formatQuantity(summary.missingDate)} 行</dd></div>
      </dl>
    </div>
    {summary.stages.length === 0 ? null : <ul aria-label="订单行阶段分布">
      {summary.stages.map(({ stage, count }) => <li key={stage}>{lineStageText(stage)} {formatQuantity(count)} 行</li>)}
    </ul>}
  </>;
}

import type { TableColumnType } from 'antd';
import type { ReactNode } from 'react';
import { EM_DASH, type StuckTableRow } from '../../features/performance/index.js';

export function mobileStuckColumns({ openBatch, renderConfirmed }: {
  readonly openBatch: (row: StuckTableRow) => ReactNode;
  readonly renderConfirmed: (value: string) => ReactNode;
}): TableColumnType<StuckTableRow>[] {
  return [
    { title: '采购单 / 批次', rowScope: 'row', width: '38%', render: (_value, row) => openBatch(row) },
    {
      title: '商品与卡点',
      render: (_value, row) => <div className="stuck-mobile-row">
        <span>{row.name}</span>
        <small>{row.stageLabel} · 停留 {row.daysInStage} 天</small>
        {row.waiting === EM_DASH ? null : <small>等待 {row.waiting}</small>}
        {row.owner === EM_DASH ? null : <small>负责人 {row.owner}</small>}
        {row.confirmed === EM_DASH ? null : <small>确认到货 {renderConfirmed(row.confirmed)}</small>}
      </div>,
    },
  ];
}

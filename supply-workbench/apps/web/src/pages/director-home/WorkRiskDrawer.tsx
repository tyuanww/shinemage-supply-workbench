import { Alert, Card, Descriptions, Drawer, Empty, Flex, Tag, Typography } from 'antd';
import type { ProcurementStore } from '@sw/contracts';
import type { LocalDate } from '@sw/domain';
import { useEffect, useRef, useState } from 'react';
import { DELIVERY_RISK_REASONS, deliveryRiskReasons } from '../../features/follow-up/index.js';
import { useDetailReturnFocus } from '../../shared/hooks/detail-return-focus.js';
import { MissingValue } from '../../shared/ui/widgets.js';
import { drawerWidth, space } from '../../theme/tokens.js';
import { orderIdentity, RiskGroupLink, RiskOrderLink, type RiskSource } from './work-risk-links.js';
import type { WorkRow } from './work-register.js';

export function WorkRiskDrawer({ isOpen, rows, store, scopeLabel, today, search, onClose, onClosed }: {
  readonly isOpen: boolean; readonly rows: readonly WorkRow[];
  readonly store: ProcurementStore | null; readonly scopeLabel: string; readonly today: LocalDate; readonly search: URLSearchParams;
  readonly onClose: () => void; readonly onClosed: () => void;
}) {
  const heading = useRef<HTMLElement>(null);
  const wasOpen = useRef(false);
  const [isShown, setShown] = useState(false);
  const [isMissing, setMissing] = useState(false);
  useEffect(() => {
    if (isOpen) { wasOpen.current = true; return; }
    if (!wasOpen.current) return;
    wasOpen.current = false;
    setMissing(false);
    const frame = window.requestAnimationFrame(onClosed);
    return () => window.cancelAnimationFrame(frame);
  }, [isOpen, onClosed]);
  useDetailReturnFocus(isOpen && isShown, { allowContainerFocus: true, fallback: { heading, onMissing: () => setMissing(true) } });
  const source = store === null ? null : { store, search };

  return <Drawer title={<Typography.Title level={2} ref={heading} tabIndex={-1} style={{ margin: 0, font: 'inherit' }}>交期风险</Typography.Title>}
    size={`min(${drawerWidth}px, 100vw)`} open={isOpen} destroyOnHidden
    closable={{ 'aria-label': '关闭交期风险' }} focusable={{ trap: true, focusTriggerAfterClose: false }} onClose={onClose}
    afterOpenChange={setShown}
    footer={source !== null && rows.length !== 0 ? <Flex justify="end"><RiskGroupLink source={source} rows={rows} today={today} /></Flex> : null}>
    <Flex vertical gap={space[2]}>
      <Typography.Text type="secondary">{scopeLabel} · {today} · {rows.length} 件</Typography.Text>
      {isMissing ? <Alert type="warning" showIcon title="原记录已不在当前交期风险范围内，已保留首页筛选。" /> : null}
      {rows.length === 0 ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="当前店铺范围没有交期风险。" /> : <>
        {source === null ? <Alert type="info" title="该店铺暂不能按原范围查看订单。可在此核对风险原因和日期。" /> : null}
        <Flex component="ul" vertical gap={space[2]} style={{ margin: 0, padding: 0, listStyle: 'none' }}>
          {rows.map((row) => <li key={row.line.id}><RiskOrder row={row} today={today} source={source} /></li>)}
        </Flex>
      </>}
    </Flex>
  </Drawer>;
}

function RiskOrder({ row, today, source }: {
  readonly row: WorkRow; readonly today: LocalDate; readonly source: RiskSource | null;
}) {
  const { line } = row;
  const due = line.nextDue;
  const { name, subtitle } = orderIdentity(row);
  return <Card size="small" style={{ overflowWrap: 'anywhere' }}>
    <Flex vertical gap={space[2]}>
      <div>
        <Typography.Text strong>{name}</Typography.Text>
        <div><Typography.Text type="secondary">{subtitle}</Typography.Text></div>
      </div>
      <Flex wrap gap={space[1]}>{deliveryRiskReasons(line, today).map((reason) =>
        <Tag key={reason} color={reason === 'overdue' ? 'error' : 'warning'} style={{ marginInlineEnd: 0 }}>{DELIVERY_RISK_REASONS[reason]}</Tag>)}</Flex>
      <Descriptions size="small" column={1} items={[
        { key: 'confirmed', label: '采购确认到货日', children: due?.dateBuyerConfirmed ?? <MissingValue reason="not_provided" /> },
        { key: 'required', label: '对应需求日', children: due?.dateFactoryRequired ?? <MissingValue reason="not_provided" /> },
      ]} />
      {source === null ? null : <Flex wrap align="center" gap={space[2]}>
        <RiskOrderLink source={source} row={row} batchId={null} />
        {due === null ? null : <RiskOrderLink source={source} row={row} batchId={due.batchId} />}
      </Flex>}
    </Flex>
  </Card>;
}

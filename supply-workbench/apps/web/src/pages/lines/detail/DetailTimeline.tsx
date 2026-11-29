import { Typography } from 'antd';
import type { BatchView, TimelineEvent } from '@sw/contracts';
import { followUpKindLabel, timelineKindLabel } from '@sw/domain';
import { LineTimestamp } from './line-facts.js';
import './line-detail.css';

export function DetailTimeline({ events, batches, compact = false }: {
  readonly events: readonly TimelineEvent[];
  readonly batches: readonly BatchView[];
  readonly compact?: boolean;
}) {
  return (
    <section aria-label="订单行时间线" className={compact ? 'line-timeline line-timeline-compact' : 'line-timeline line-detail-panel'}>
      {compact ? <h3>订单行时间线</h3> : <Typography.Title level={2}>时间线</Typography.Title>}
      {events.length === 0 ? <p className="line-fact-muted">暂无时间线</p> : <ol className="line-timeline-events" role="list">
        {events.map((event) => <li key={event.id}>
          <div className="line-timeline-event-heading">
            <strong>{eventTitle(event)}{event.voided ? ' · 已作废' : ''}</strong>
            <LineTimestamp at={event.at} />
          </div>
          {event.actor === null ? null : <p className="line-fact-muted">{event.actor.name}</p>}
          {event.kind === 'follow_up' && !event.voided ? <div className="line-timeline-follow-up">
            <span className="line-fact-muted">{followUpSubject(event.batchId, batches)}</span>
            {compact ? null : <p>{event.text}</p>}
            {compact || event.nextFollowUpAt === undefined ? null : event.nextFollowUpAt === null
              ? <p>已取消下次跟进提醒</p>
              : <p>下次跟进 · <LineTimestamp at={event.nextFollowUpAt} /></p>}
          </div> : null}
        </li>)}
      </ol>}
    </section>
  );
}

export function followUpSubject(batchId: string | null, batches: readonly BatchView[]) {
  if (batchId === null) return '订单行';
  const batch = batches.find(({ id }) => id === batchId);
  return batch === undefined ? '关联批次' : `第 ${batch.seq} 批`;
}

function eventTitle(event: TimelineEvent) {
  if (event.kind === 'follow_up') return followUpKindLabel(event.followUpKind);
  if (event.kind === 'shipment' && event.fulfillment?.kind === 'reported') return '工厂报发';
  return timelineKindLabel(event.kind);
}

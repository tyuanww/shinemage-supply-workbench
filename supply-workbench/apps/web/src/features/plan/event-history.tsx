import { Timeline, Typography } from 'antd';
import type { ReactNode } from 'react';
import { formatDateTime } from '../../shared/ui/format.js';
import { eventHistoryParts, type WorkItemDetail } from '../today/index.js';

export function WorkItemEventHistory(props: { readonly events: WorkItemDetail['events'] }): ReactNode {
  const events = props.events.slice(0, 10);
  return (
    <section className="task-drawer-history">
      <Typography.Title level={2}>事件历史</Typography.Title>
      {events.length === 0 ? <Typography.Text type="secondary">还没有事件。</Typography.Text> :
        <Timeline items={events.map((event) => ({ key: event.id, content: <EventHistoryRow event={event} /> }))} />}
    </section>
  );
}

function EventHistoryRow(props: { readonly event: WorkItemDetail['events'][number] }): ReactNode {
  const parts = eventHistoryParts(props.event);
  return (
    <div className="task-drawer-event">
      <div className="task-drawer-event-heading">
        <Typography.Text strong>{parts.sentence}</Typography.Text>
        <time dateTime={props.event.createdAt}>{formatDateTime(props.event.createdAt) ?? '—'}</time>
      </div>
      <Typography.Text type="secondary">{parts.actor} · {parts.owner}</Typography.Text>
    </div>
  );
}

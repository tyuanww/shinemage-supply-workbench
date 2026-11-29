import { Tag, Typography } from 'antd';
import type { ReactNode } from 'react';
import type { GroupMode } from '../../features/today/index.js';
import { ViewSwitch } from '../../shared/ui/view-switch.js';

export function TodayGrouping(props: {
  readonly label: string;
  readonly modes: readonly { readonly id: GroupMode; readonly label: string }[];
  readonly group: GroupMode;
  readonly onGroup: (group: GroupMode) => void;
}): ReactNode {
  return <ViewSwitch<GroupMode>
    aria-label={props.label}
    options={props.modes.map(({ id, label }) => ({ value: id, label }))}
    value={props.group}
    onChange={props.onGroup}
  />;
}

export function TodayGroup(props: {
  readonly name: string;
  readonly counts: readonly { readonly label: string; readonly count: number }[];
  readonly action?: ReactNode;
  readonly children: ReactNode;
}): ReactNode {
  return <section className="workbench-surface today-group">
    <header className="today-touch today-group-heading">
      <Typography.Title level={2}>{props.name}</Typography.Title>
      {props.counts.map(({ label, count }) => <Tag key={label}>{label} {count}</Tag>)}
      {props.action}
    </header>
    {props.children}
  </section>;
}

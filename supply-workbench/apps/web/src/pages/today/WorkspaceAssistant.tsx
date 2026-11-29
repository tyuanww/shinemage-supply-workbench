import { Button, Typography } from 'antd';
import { BulbOutlined, RightOutlined } from '@ant-design/icons';
import { useId, type ReactNode } from 'react';

export function WorkspaceAssistant({ title, hint, shortcuts, children }: {
  readonly title: string;
  readonly hint: string | null;
  readonly shortcuts: readonly { readonly label: string; readonly run: () => void }[];
  readonly children?: ReactNode;
}) {
  const titleId = useId();
  return <aside className="workbench-surface today-action-shortcuts today-assistant" aria-labelledby={titleId}>
    <header className="today-assistant-heading">
      <span className="today-assistant-icon" aria-hidden="true"><BulbOutlined /></span>
      <Typography.Title level={2} id={titleId}>{title}</Typography.Title>
    </header>
    {hint === null ? null : <p className="today-assistant-hint">{hint}</p>}
    {shortcuts.length === 0 ? null : <div className="today-assistant-prompts today-touch">
      <Typography.Title level={3}>快捷处理</Typography.Title>
      {shortcuts.map(({ label, run }) => <Button key={label} block onClick={run}>
        {label}<RightOutlined aria-hidden />
      </Button>)}
    </div>}
    {children}
  </aside>;
}

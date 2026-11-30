import { Card, Typography } from 'antd';
import type { ReactNode, Ref } from 'react';

export function DirectorCard({ sectionClass, title, icon, meta, action, heading, children }: {
  readonly sectionClass: string;
  readonly title: string;
  readonly icon: ReactNode;
  readonly meta?: ReactNode;
  readonly action?: ReactNode;
  readonly heading?: Ref<HTMLElement>;
  readonly children: ReactNode;
}) {
  return <section className={sectionClass} aria-label={title}>
    <Card className="director-card" size="small" title={
      <div className="director-card-title">
        <span className="director-card-icon" aria-hidden="true">{icon}</span>
        <div className="director-card-copy">
          <Typography.Title level={2} className="director-heading" ref={heading} tabIndex={heading === undefined ? undefined : -1}>{title}</Typography.Title>
          {meta}
        </div>
      </div>
    } extra={action}>
      {children}
    </Card>
  </section>;
}

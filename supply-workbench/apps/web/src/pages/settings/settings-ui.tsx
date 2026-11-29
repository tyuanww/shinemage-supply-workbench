import type { CSSProperties, ReactNode } from 'react';
import { Flex, Typography } from 'antd';
import { border, space } from '../../theme/tokens.js';

export function SettingsGroup(input: { readonly title: string; readonly meta?: string; readonly headingLevel?: 2 | 3; readonly children: ReactNode }) {
  return (
    <section className="workbench-surface" style={{ padding: 'var(--sw-card-inset, 16px)' }}>
      <Flex component="header" align="baseline" wrap gap={space[1]}
        style={{ marginBottom: space[2], paddingBottom: space[2], borderBottom: `1px solid ${border}` }}>
        <Typography.Title level={input.headingLevel ?? 2} style={{ margin: 0 }}>{input.title}</Typography.Title>
        {input.meta === undefined ? null : <Typography.Text type="secondary">{input.meta}</Typography.Text>}
      </Flex>
      {input.children}
    </section>
  );
}

export function formStyle(): CSSProperties {
  return { maxWidth: 560, width: '100%' };
}
export function rowStyle(): CSSProperties {
  return { padding: `${space[2]}px 0`, borderBottom: `1px solid ${border}` };
}

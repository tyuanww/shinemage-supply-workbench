import { fontSize, radius, space, statusColor } from '../../theme/tokens.js';

export function isAcceptanceEnvironment(): boolean {
  return typeof document !== 'undefined'
    && document.querySelector('meta[name="workbench-environment"][content="acceptance"]') !== null;
}

export function AcceptanceLabel() {
  if (!isAcceptanceEnvironment()) return null;
  const tone = statusColor.warning;
  return <span style={{
    alignSelf: 'center', flex: 'none', paddingInline: space[1], paddingBlock: space[0],
    border: `1px solid ${tone.border}`, borderRadius: radius, background: tone.bg, color: tone.text,
    fontSize: fontSize.meta, fontWeight: 600, lineHeight: 1.25, whiteSpace: 'nowrap',
  }}>测试环境</span>;
}

import { Tag, Tooltip } from 'antd';
import {
  ArrowDownOutlined,
  CalendarOutlined,
  CarryOutOutlined,
  CheckOutlined,
  ClockCircleOutlined,
  ContainerOutlined,
  FileOutlined,
  LockOutlined,
  MinusOutlined,
  QuestionCircleOutlined,
  StopOutlined,
  TruckOutlined,
  UserOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { missingText } from './missing.js';
import { STATUS_SPEC, type StatusKey } from './status.js';
import { statusColor } from '../../theme/tokens.js';
import type { MissingReason } from '@sw/domain';

export function MissingValue({ reason, raw }: { readonly reason: MissingReason; readonly raw?: string }) {
  const text = missingText(reason, raw);
  return (
    <Tooltip title={text} trigger={['hover', 'focus']}>
      <span className="missing-value" tabIndex={0} role="note" aria-label={`缺值：${text}`}>—</span>
    </Tooltip>
  );
}

export function presentRaw(raw: string | undefined): { readonly raw: string } | Record<string, never> {
  if (raw === undefined) return {};
  return { raw };
}

type StatusIconName = (typeof STATUS_SPEC)[StatusKey]['icon'];

const STATUS_GLYPH: Record<StatusIconName, typeof ClockCircleOutlined> = {
  'clock-alert': ClockCircleOutlined,
  'arrow-down-alert': ArrowDownOutlined,
  calendar: CalendarOutlined,
  'calendar-question': QuestionCircleOutlined,
  truck: TruckOutlined,
  'calendar-check': CarryOutOutlined,
  'box-half': ContainerOutlined,
  check: CheckOutlined,
  file: FileOutlined,
  'triangle-alert': WarningOutlined,
  lock: LockOutlined,
  'slash-circle': StopOutlined,
  question: QuestionCircleOutlined,
  user: UserOutlined,
  dashed: MinusOutlined,
  container: ContainerOutlined,
};

function statusGlyph({ icon }: { readonly icon: StatusIconName }): typeof ClockCircleOutlined {
  const Glyph = STATUS_GLYPH[icon];
  if (Glyph === undefined) throw new Error(icon);
  return Glyph;
}

export function StatusTag({ status, label }: { readonly status: StatusKey; readonly label?: string }) {
  const spec = STATUS_SPEC[status];
  const color = statusColor[spec.tone];
  const Glyph = statusGlyph({ icon: spec.icon });
  return (
    <Tag style={{ color: color.text, background: spec.fill === 'solid' ? color.bg : 'transparent', borderColor: spec.fill === 'solid' ? color.border : color.text, textDecoration: spec.strike ? 'line-through' : undefined }}>
      <Glyph aria-hidden /> {label ?? spec.label}
    </Tag>
  );
}

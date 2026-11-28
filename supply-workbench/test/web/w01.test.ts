import { describe, expect, it } from 'vitest';
import { BATCH_STATUSES, LINE_STAGES, MISSING_REASONS, TODO_REASONS } from '../../packages/domain/src/index.js';
import { antdThemes, paintedTheme, themePatchCss } from '../../apps/web/src/theme/antd.js';
import { resolvedPalette, type ColorMode } from '../../apps/web/src/theme/palette.js';
import { contrastPairs, darkContrastPairs, fontFamily, fontSize, type ContrastKind, type ContrastPair } from '../../apps/web/src/theme/tokens.js';
import { contrastRatio } from '../../apps/web/src/theme/contrast.js';
import { missingText } from '../../apps/web/src/shared/ui/missing.js';
import { sourceHover } from '../../apps/web/src/shared/ui/source.js';
import { dateStackLines } from '../../apps/web/src/shared/ui/dates.js';
import { STATUS_KEYS, STATUS_SPEC, normalizeStatusKey } from '../../apps/web/src/shared/ui/status.js';
import { batchStatusLabel, lineStageLabel, todoReasonLabel } from '../../packages/domain/src/index.js';
import { parseUrlState, writeUrlState } from '../../apps/web/src/shared/hooks/url-state.js';

const FLOOR: Record<ContrastKind, number> = { text: 4.5, border: 3 };

const REQUIRED_TEXT = [
  'text.tertiary/surface',
  'text.tertiary/page',
  'text.primary/brand.200',
  'text.primary/brand.300',
  'onBrand/brand.600',
  'onBrand/primaryHover',
  'brand.800/brand.200',
  'brand.600/muted',
  'primaryHover/muted',
  'navigation.foreground/background',
  'navigation.muted/background',
  'navigation.selectedText/selectedBg',
  'navigation.selectedText/page',
] as const;

const REQUIRED_BORDER = [
  'controlBorder/surface',
  'controlBorder/page',
  'controlBorder/brand.300',
  'focusRing/surface',
  'focusRing/page',
  'navigation.focus/background',
  'navigation.focus/selectedBg',
  'navigation.selectedBorder/background',
  'navigation.selectedBorder/selectedBg',
] as const;

const MODES: readonly ColorMode[] = ['light', 'dark'];

describe.each(MODES)('设计令牌对比度 (%s)', (mode) => {
  const colors = resolvedPalette[mode];
  const antdTheme = antdThemes[mode];

  it('文字至少 4.5，控件边框和键盘焦点至少 3', () => {
    const pairs = mode === 'light' ? contrastPairs : darkContrastPairs;
    for (const name of REQUIRED_TEXT) expect(kindOf({ pairs, name })).toBe('text');
    for (const name of REQUIRED_BORDER) expect(kindOf({ pairs, name })).toBe('border');
    for (const pair of pairs) {
      expect(contrastRatio(pair.foreground, pair.background), pair.name).toBeGreaterThanOrEqual(FLOOR[pair.kind]);
    }
  });

  it('实际的 antd 主题使用配色、字号和独立的业务状态', () => {
    const painted = paintedTheme(mode);
    expect(painted).toMatchObject({
      colorBgLayout: colors.bg.page, colorBgContainer: colors.bg.surface, colorBgElevated: colors.bg.surface,
      colorPrimary: colors.brand[600], colorPrimaryHover: colors.primaryHover, colorPrimaryBorder: colors.focusRing,
      colorLink: colors.brand[600], colorLinkHover: colors.primaryHover, controlOutline: colors.focusRing,
      colorText: colors.text.primary, colorTextSecondary: colors.text.secondary, colorTextTertiary: colors.text.tertiary,
      colorTextPlaceholder: colors.text.tertiary, colorBorder: colors.controlBorder, fontFamily,
      colorInfo: colors.statusColor.info.text, colorInfoText: colors.statusColor.info.text,
      colorInfoBg: colors.statusColor.info.bg, colorInfoBorder: colors.statusColor.info.border,
      colorError: colors.statusColor.danger.text, colorErrorText: colors.statusColor.danger.text,
      colorWarning: colors.statusColor.warning.text, colorWarningText: colors.statusColor.warning.text,
      colorSuccess: colors.statusColor.success.text, colorSuccessText: colors.statusColor.success.text,
    });
    expect(painted.colorInfo).not.toBe(painted.colorPrimary);
    expect(contrastRatio(painted.colorTextLightSolid, painted.colorPrimary)).toBeGreaterThanOrEqual(4.5);
    expect(fontFamily.startsWith('-apple-system')).toBe(true);
    const table = antdTheme.components?.Table;
    if (!isTableToken(table)) throw new Error('表格 token 缺失');
    expect(table).toMatchObject({
      rowSelectedBg: colors.brand[200], rowSelectedHoverBg: colors.brand[300], cellFontSize: fontSize.table,
    });
    expect(contrastRatio(painted.colorLink, table.rowHoverBg)).toBeGreaterThanOrEqual(4.5);
    expect(antdTheme.components?.Layout?.siderBg).toBe(colors.navigationColor.background);
  });
});

it('采用 Amethyst Haze 的页面、主次文字、品牌符号和侧栏色', () => {
  const { light, dark } = resolvedPalette;
  expect(light.bg.page).toBe('#F8F7FA');
  expect(light.text).toMatchObject({ primary: '#3D3C4F', tertiary: '#6B6880' });
  expect(light.brand[400]).toBe('#8A79AB');
  expect(contrastRatio(light.brand[400], light.bg.surface)).toBeGreaterThanOrEqual(3);
  expect(light.navigationColor).toMatchObject({
    background: '#F1EFF5', selectedBg: '#E6A5B8', selectedText: '#4B2E36',
  });
  expect(dark.bg).toMatchObject({ page: '#1A1823', surface: '#232030' });
  expect(dark.text).toMatchObject({ primary: '#E0DDEF', tertiary: '#A09AAD' });
  expect(dark.navigationColor).toMatchObject({
    background: '#16141E', selectedBg: '#372E3F', selectedText: '#F2B8C6',
  });
});

it('原生控件和表格补充样式使用随外观切换的变量', () => {
  expect(themePatchCss).toContain('--sw-color-control-border:#797287;');
  expect(themePatchCss).toContain('--sw-color-control-border:#9189A6;');
  expect(themePatchCss).toContain('border-color:var(--sw-color-control-border');
  expect(themePatchCss).toContain('.ant-table-row-selected>:is(td,th) :is(a,.ant-btn-variant-link');
  expect(themePatchCss).toContain('color:var(--sw-color-brand-800');
  expect(themePatchCss).toContain('.missing-value');
});

function kindOf({ pairs, name }: { readonly pairs: readonly ContrastPair[]; readonly name: string }): ContrastKind {
  const pair = pairs.find((item) => item.name === name);
  if (pair === undefined) throw new Error(name);
  return pair.kind;
}

function isTableToken(value: unknown): value is { readonly rowSelectedBg: string; readonly rowSelectedHoverBg: string; readonly rowHoverBg: string } {
  if (typeof value !== 'object' || value === null) return false;
  return 'rowSelectedBg' in value && 'rowSelectedHoverBg' in value && 'rowHoverBg' in value && typeof value.rowHoverBg === 'string';
}

describe('缺失和来源', () => {
  it('五种原因都有文案，认不出的原文带引号', () => {
    expect(MISSING_REASONS.map((reason) => missingText(reason, '9月3日'))).toEqual([
      '未填写',
      '原文无法识别：「9月3日」',
      '代工厂表无对应记录',
      '不适用',
      '暂无数据来源',
    ]);
  });

  it('来源悬停含批次、表、行号和时间', () => {
    expect(sourceHover({ kind: 'factory', batchId: 'b1', sheet: '在途订单汇总', rowNo: 12, at: '2026-10-11' })).toBe('b1 · 在途订单汇总 · 12 · 2026-10-11');
  });
});

describe('日期叠放和状态', () => {
  it('确认在第一行，缺的日期不出现', () => {
    const lines = dateStackLines({ confirmed: { text: '10-07', overdue: true }, required: { text: '10-05', source: '宜侬' } });
    expect(lines.map((line) => line.kind)).toEqual(['confirmed', 'required']);
    expect(lines[0]?.overdue).toBe(true);
  });

  it('每个状态都有图标和文字', () => {
    for (const key of STATUS_KEYS) {
      expect(STATUS_SPEC[key].icon.length).toBeGreaterThan(0);
      expect(STATUS_SPEC[key].label.length).toBeGreaterThan(0);
    }
  });

  it('状态键覆盖领域词表，文案直接用领域标签', () => {
    for (const reason of TODO_REASONS) {
      expect(STATUS_KEYS).toContain(reason);
      expect(STATUS_SPEC[reason].label).toBe(todoReasonLabel(reason));
    }
    for (const stage of LINE_STAGES) {
      expect(STATUS_KEYS).toContain(stage);
      expect(STATUS_SPEC[stage].label).toBe(lineStageLabel(stage));
    }
    for (const status of BATCH_STATUSES) {
      expect(STATUS_KEYS).toContain(status);
      expect(STATUS_SPEC[status].label).toBe(batchStatusLabel(status));
    }
  });

  it('旧界面键能读进来并换成领域键，写出用领域键', async () => {
    expect(normalizeStatusKey('required_before_confirmed')).toBe('demand_before_confirmed');
    expect(normalizeStatusKey('missing_confirmed')).toBe('missing_date');
    expect(normalizeStatusKey('shipped_waiting')).toBe('shipped_not_received');
    expect(normalizeStatusKey('done')).toBe('done');
    expect(normalizeStatusKey('nonsense')).toBeNull();
    const { readReasons } = await import('../../apps/web/src/features/today/model/query.js');
    expect(readReasons('?reasons=required_before_confirmed,overdue')).toEqual(['demand_before_confirmed', 'overdue']);
  });
});

describe('地址状态', () => {
  it('写入后再读回来一样，清空的条件消失', () => {
    const written = writeUrlState('', { q: '面膜', page: '2' });
    expect(parseUrlState(written)).toEqual({ q: '面膜', page: '2' });
    expect(parseUrlState(writeUrlState(written, { q: null }))).toEqual({ page: '2' });
  });
});

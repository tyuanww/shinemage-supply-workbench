import { theme, type ThemeConfig } from 'antd';
import { paletteCss, resolvedPalette, type ColorMode, type ColorPalette } from './palette.js';
import { brand, controlBorder, focusRing, fontFamily, fontSize, radius, radiusCard, space, text } from './tokens.js';

function actionTokens(palette: ColorPalette) {
  const { brand, focusRing, primaryHover, statusColor } = palette;
  return {
    colorPrimary: brand[600],
    colorPrimaryHover: primaryHover,
    colorPrimaryActive: brand[800],
    colorPrimaryBg: brand[100],
    colorPrimaryBgHover: brand[200],
    colorPrimaryBorder: focusRing,
    colorPrimaryBorderHover: primaryHover,
    controlOutline: focusRing,
    colorLink: brand[600],
    colorLinkHover: primaryHover,
    colorLinkActive: brand[800],
    controlItemBgActive: brand[100],
    colorInfo: statusColor.info.text,
    colorInfoText: statusColor.info.text,
    colorInfoBg: statusColor.info.bg,
    colorInfoBorder: statusColor.info.border,
    colorSuccess: statusColor.success.text,
    colorSuccessText: statusColor.success.text,
    colorSuccessBg: statusColor.success.bg,
    colorSuccessBorder: statusColor.success.border,
    colorWarning: statusColor.warning.text,
    colorWarningText: statusColor.warning.text,
    colorWarningBg: statusColor.warning.bg,
    colorWarningBorder: statusColor.warning.border,
    colorError: statusColor.danger.text,
    colorErrorText: statusColor.danger.text,
    colorErrorBg: statusColor.danger.bg,
    colorErrorBorder: statusColor.danger.border,
  };
}

function surfaceTokens(palette: ColorPalette) {
  const { bg, border, controlBorder, onBrand, text } = palette;
  return {
    colorText: text.primary,
    colorTextHeading: text.primary,
    colorTextSecondary: text.secondary,
    colorTextTertiary: text.tertiary,
    colorTextDescription: text.tertiary,
    colorTextPlaceholder: text.tertiary,
    colorTextLightSolid: onBrand.solid,
    colorIcon: text.tertiary,
    colorBorder: controlBorder,
    colorBorderSecondary: border,
    colorSplit: border,
    colorBgLayout: bg.page,
    colorBgContainer: bg.surface,
    colorBgElevated: bg.surface,
    colorBgSpotlight: text.primary,
  };
}

const layoutTokens = {
  fontFamily,
  fontSize: fontSize.body,
  fontSizeSM: fontSize.meta,
  fontSizeLG: fontSize.section,
  fontSizeHeading1: fontSize.page,
  fontSizeHeading2: fontSize.section,
  fontSizeHeading3: fontSize.body,
  fontSizeHeading4: fontSize.body,
  fontSizeHeading5: fontSize.body,
  lineHeightHeading1: 1.4,
  lineHeightHeading2: 1.5,
  borderRadius: radius,
  borderRadiusSM: 4,
  borderRadiusLG: radiusCard,
  controlHeight: 32,
  controlHeightSM: 24,
  controlHeightLG: 40,
};

const imageOverlayTokens = {
  colorTextLightSolid: '#fff',
  previewOperationColor: 'rgb(255 255 255 / 75%)',
  previewOperationHoverColor: '#fff',
  previewOperationColorDisabled: 'rgb(255 255 255 / 35%)',
};

function themeComponents(palette: ColorPalette): NonNullable<ThemeConfig['components']> {
  const { bg, border, brand, navigationColor, onBrand, statusColor, text } = palette;
  return {
    Layout: {
      siderBg: navigationColor.background,
      lightSiderBg: navigationColor.background,
      headerBg: bg.surface,
      headerHeight: 52,
      headerPadding: '0 16px',
      bodyBg: bg.page,
    },
    Table: {
      headerBg: bg.muted,
      headerColor: text.secondary,
      headerSplitColor: 'transparent',
      rowHoverBg: bg.muted,
      rowSelectedBg: brand[200],
      rowSelectedHoverBg: brand[300],
      borderColor: border,
      cellFontSize: fontSize.table,
      cellFontSizeMD: fontSize.table,
      cellFontSizeSM: fontSize.table,
      cellPaddingBlockSM: 8,
      cellPaddingInlineSM: 8,
      cellPaddingBlockMD: 12,
      cellPaddingInlineMD: 12,
    },
    Card: { bodyPadding: space[3], headerPadding: space[3], headerFontSizeSM: fontSize.section },
    Statistic: { contentFontSize: fontSize.metric, titleFontSize: fontSize.meta },
    Button: { primaryShadow: 'none', defaultShadow: 'none', dangerShadow: 'none' },
    Checkbox: { colorWhite: onBrand.solid },
    Radio: { colorWhite: onBrand.solid },
    Segmented: { trackBg: bg.muted, itemHoverBg: brand[100], itemSelectedBg: brand[200], itemSelectedColor: brand[800] },
    Tabs: { itemSelectedColor: brand[800], inkBarColor: brand[600] },
    Tag: { defaultBg: statusColor.neutral.bg, defaultColor: statusColor.neutral.text },
    Drawer: { footerPaddingBlock: 12, footerPaddingInline: 24 },
    Image: imageOverlayTokens,
  };
}

function createAntdTheme(mode: ColorMode): ThemeConfig {
  const palette = resolvedPalette[mode];
  const actions = actionTokens(palette);
  const derive = mode === 'light' ? theme.defaultAlgorithm : theme.darkAlgorithm;
  return {
    algorithm: (seed) => ({ ...derive(seed), ...actions }),
    token: { ...actions, ...surfaceTokens(palette), ...layoutTokens },
    components: themeComponents(palette),
  };
}

export const antdThemes = { light: createAntdTheme('light'), dark: createAntdTheme('dark') };
export const antdTheme = antdThemes.light;

const nativeControlBorder =
  `input:not([class^="ant-"]):not([class*=" ant-"]),select:not([class^="ant-"]):not([class*=" ant-"]),textarea:not([class^="ant-"]):not([class*=" ant-"]),button:not([class^="ant-"]):not([class*=" ant-"]){border-color:${controlBorder}}input:not([class^="ant-"])::placeholder,textarea:not([class^="ant-"])::placeholder{color:${text.tertiary};opacity:1}`;

const focusStyles = `
  a:any-link:focus-visible,
  :where(button, input, select, textarea):focus-visible {
    outline: 2px solid ${focusRing};
    outline-offset: 2px;
  }
  @media (forced-colors: active) {
    :is(.ant-input-outlined, .ant-select-outlined, .ant-picker-outlined):focus-within:not([disabled]) {
      outline: 2px solid Highlight;
      outline-offset: 1px;
    }
  }`;

const mobileSegmented =
  '@media (max-width:767px){.shell-page .ant-segmented{max-width:100%;overflow:visible}.shell-page .ant-segmented-group{flex-wrap:wrap}.shell-page .ant-segmented-thumb{display:none}}';

const selectedCell = '.ant-table-tbody>tr.ant-table-row-selected>:is(td,th)';
const selectedRowLink =
  `.missing-value{color:${text.tertiary}}${selectedCell} :is(a,.ant-btn-variant-link:not(:disabled,.ant-btn-dangerous)){color:${brand[800]}}${selectedCell} :is(.missing-value,.ant-typography-secondary){color:${text.primary}}`;

const hiddenMeasurementRows = '.ant-table-measure-row[aria-hidden="true"]{visibility:hidden}';

export const themePatchCss = `${paletteCss}${nativeControlBorder}${focusStyles}${selectedRowLink}${mobileSegmented}${hiddenMeasurementRows}`;

export function paintedTheme(mode: ColorMode = 'light') {
  return theme.getDesignToken(antdThemes[mode]);
}

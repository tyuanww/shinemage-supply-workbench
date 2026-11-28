export type ColorMode = 'light' | 'dark';

const colors = {
  'brand-100': { light: '#EAE7F0', dark: '#2A273A' },
  'brand-200': { light: '#E5E0EF', dark: '#39324B' },
  'brand-300': { light: '#DFD9EC', dark: '#42395A' },
  'brand-400': { light: '#8A79AB', dark: '#9181AC' },
  'brand-600': { light: '#766597', dark: '#A995C9' },
  'brand-800': { light: '#4C3E64', dark: '#DBCDF0' },
  'primary-hover': { light: '#695985', dark: '#C2B1E3' },
  'on-brand': { light: '#FFFFFF', dark: '#1A1823' },
  'text-primary': { light: '#3D3C4F', dark: '#E0DDEF' },
  'text-secondary': { light: '#615E75', dark: '#ADA7BD' },
  'text-tertiary': { light: '#6B6880', dark: '#A09AAD' },
  border: { light: '#CEC9D9', dark: '#302C40' },
  'control-border': { light: '#797287', dark: '#9189A6' },
  'background-page': { light: '#F8F7FA', dark: '#1A1823' },
  'background-surface': { light: '#FFFFFF', dark: '#232030' },
  'background-muted': { light: '#F3F1F6', dark: '#242031' },
  'navigation-background': { light: '#F1EFF5', dark: '#16141E' },
  'navigation-border': { light: '#D7D2E0', dark: '#2A273A' },
  'navigation-selected-background': { light: '#E6A5B8', dark: '#372E3F' },
  'navigation-selected-text': { light: '#4B2E36', dark: '#F2B8C6' },
  'navigation-selected-border': { light: '#7C5863', dark: '#A4859B' },
  'danger-text': { light: '#B42318', dark: '#FF9891' },
  'danger-bg': { light: '#FEF3F2', dark: '#41272D' },
  'danger-border': { light: '#ECBFBC', dark: '#885155' },
  'warning-text': { light: '#93370D', dark: '#F4C380' },
  'warning-bg': { light: '#FFFAEB', dark: '#3D3024' },
  'warning-border': { light: '#E4C9B4', dark: '#80613E' },
  'info-text': { light: '#1849A9', dark: '#A4C2FF' },
  'info-bg': { light: '#EFF8FF', dark: '#242F49' },
  'info-border': { light: '#B9CCEA', dark: '#4F6590' },
  'success-text': { light: '#067647', dark: '#8ADABB' },
  'success-bg': { light: '#ECFDF3', dark: '#203631' },
  'success-border': { light: '#B2DBC8', dark: '#4A7869' },
  'attention-text': { light: '#B93815', dark: '#FFB39A' },
  'attention-bg': { light: '#FEF6EE', dark: '#3C2B29' },
  'attention-border': { light: '#EDC6B8', dark: '#80574C' },
  'neutral-bg': { light: '#F2F0F4', dark: '#2A273A' },
  'neutral-border': { light: '#CCC9D0', dark: '#4D465F' },
};

type ColorKey = keyof typeof colors;
type ReadColor = (key: ColorKey) => string;
type StatusTone = 'danger' | 'warning' | 'info' | 'success' | 'attention';

function paletteOf(color: ReadColor) {
  const brand = {
    100: color('brand-100'),
    200: color('brand-200'),
    300: color('brand-300'),
    400: color('brand-400'),
    600: color('brand-600'),
    800: color('brand-800'),
  };
  const text = { primary: color('text-primary'), secondary: color('text-secondary'), tertiary: color('text-tertiary') };
  const primaryHover = color('primary-hover');
  const focusRing = primaryHover;
  return {
    brand, text, primaryHover, focusRing,
    dwellColor: { '0-3': brand[400], '4-7': brand[600], '8-14': primaryHover, '15+': brand[800] },
    border: color('border'),
    controlBorder: color('control-border'),
    bg: { page: color('background-page'), surface: color('background-surface'), muted: color('background-muted') },
    navigationColor: {
      background: color('navigation-background'),
      foreground: text.primary,
      muted: text.tertiary,
      border: color('navigation-border'),
      selectedBg: color('navigation-selected-background'),
      selectedText: color('navigation-selected-text'),
      selectedBorder: color('navigation-selected-border'),
      focus: focusRing,
    },
    onBrand: { solid: color('on-brand') },
    statusColor: statusColors(color),
  };
}

function statusColors(color: ReadColor) {
  const toneColors = (tone: StatusTone) => ({ text: color(`${tone}-text`), bg: color(`${tone}-bg`), border: color(`${tone}-border`) });
  return {
    danger: toneColors('danger'),
    warning: toneColors('warning'),
    info: toneColors('info'),
    success: toneColors('success'),
    attention: toneColors('attention'),
    neutral: { text: color('text-secondary'), bg: color('neutral-bg'), border: color('neutral-border') },
  };
}

export const resolvedPalette = {
  light: paletteOf((key) => colors[key].light),
  dark: paletteOf((key) => colors[key].dark),
};

export type ColorPalette = typeof resolvedPalette.light;

export const cssPalette = paletteOf((key) => `var(--sw-color-${key}, ${colors[key].light})`);

function colorDeclarations(mode: ColorMode): string {
  return Object.entries(colors).map(([key, value]) => `--sw-color-${key}:${value[mode]};`).join('');
}

export const paletteCss = `
  :root { color-scheme: light dark; ${colorDeclarations('light')} }
  :root[data-color-mode="light"] { color-scheme: light; }
  :root[data-color-mode="dark"] { color-scheme: dark; ${colorDeclarations('dark')} }
  :root, body { background: ${cssPalette.bg.page}; color: ${cssPalette.text.primary}; }
`;

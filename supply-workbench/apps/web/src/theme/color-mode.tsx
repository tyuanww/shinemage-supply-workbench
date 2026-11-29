import { createContext, useContext, useLayoutEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { ColorMode } from './palette.js';

const preferenceKey = 'shinemage-color-mode';
const systemDark = '(prefers-color-scheme: dark)';

export type ColorModePreference = ColorMode | 'system';

type ColorModeValue = {
  readonly preference: ColorModePreference;
  readonly setPreference: (preference: ColorModePreference) => void;
  readonly mode: ColorMode;
};

const ColorModeContext = createContext<ColorModeValue>({
  preference: 'system',
  setPreference: () => undefined,
  mode: 'light',
});

export function useColorMode(): ColorModeValue {
  return useContext(ColorModeContext);
}

export function ColorModeProvider({ children }: { readonly children: ReactNode }) {
  const [preference, setState] = useState(readPreference);
  const systemMode = useSyncExternalStore(subscribeToSystemMode, readSystemMode, readServerMode);
  const mode = preference === 'system' ? systemMode : preference;
  useLayoutEffect(() => {
    document.documentElement.dataset.colorMode = mode;
    const meta = document.querySelector('meta[name="color-scheme"]');
    meta?.setAttribute('content', preference === 'system' ? 'light dark' : preference);
  }, [mode, preference]);
  const setPreference = (next: ColorModePreference) => {
    setState(next);
    savePreference(next);
  };
  return <ColorModeContext.Provider value={{ preference, setPreference, mode }}>{children}</ColorModeContext.Provider>;
}

function readPreference(): ColorModePreference {
  try {
    const preference = window.localStorage.getItem(preferenceKey);
    return preference === 'light' || preference === 'dark' ? preference : 'system';
  } catch {
    return 'system';
  }
}

function savePreference(preference: ColorModePreference): void {
  try {
    if (preference === 'system') window.localStorage.removeItem(preferenceKey);
    else window.localStorage.setItem(preferenceKey, preference);
  } catch {
    // 浏览器禁用本地存储时，本次打开的页面仍可切换外观。
  }
}

function subscribeToSystemMode(onChange: () => void): () => void {
  const media = systemColorQuery();
  if (media === undefined) return () => undefined;
  if (typeof media.addEventListener === 'function') {
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }
  media.addListener?.(onChange);
  return () => media.removeListener?.(onChange);
}

function readSystemMode(): ColorMode {
  return systemColorQuery()?.matches ? 'dark' : 'light';
}

function systemColorQuery(): MediaQueryList | undefined {
  return typeof window.matchMedia === 'function' ? window.matchMedia(systemDark) : undefined;
}

function readServerMode(): ColorMode {
  return 'light';
}

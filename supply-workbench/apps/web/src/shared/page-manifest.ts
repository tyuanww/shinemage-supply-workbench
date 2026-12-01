export type PageGate = 'always' | 'oversight' | 'imports' | 'review' | 'admin' | 'product-maintenance';

export const SETTINGS_PATH = '/settings';

export type NavPath =
  | '/home'
  | '/progress'
  | '/today'
  | '/lines'
  | '/dashboard'
  | '/members'
  | '/products'
  | '/imports'
  | '/master';

export type NavRoute = {
  readonly to: NavPath;
  readonly label: string;
  readonly gate: PageGate;
  readonly matchPaths: readonly string[];
  readonly destinations?: readonly NavDestination[];
};

export type NavDestination = {
  readonly to: string;
  readonly label: string;
  readonly gate?: PageGate;
  readonly aliases?: readonly string[];
};

export type HomeShortcut = { readonly to: string; readonly label: string; readonly icon: NavPath };

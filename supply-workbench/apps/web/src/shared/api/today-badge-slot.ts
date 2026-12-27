import type { TodayBadge } from '@sw/contracts';

export type TodayBadgeSnapshot =
  | { readonly kind: 'pending' }
  | { readonly kind: 'failed' }
  | { readonly kind: 'ready'; readonly value: TodayBadge };

type Load = (signal: AbortSignal) => Promise<TodayBadge>;

const pending = { kind: 'pending' } as const;
const listeners = new Set<() => void>();
const REFRESH_MS = 30_000;
let snapshot: TodayBadgeSnapshot = pending;
let viewerId: string | undefined;
let loadBadge: Load | undefined;
let flight: AbortController | undefined;
let expiry: ReturnType<typeof setTimeout> | undefined;

export function todayBadgeSnapshot(userId: string | undefined): TodayBadgeSnapshot {
  return userId === viewerId ? snapshot : pending;
}

export function observeTodayBadge(userId: string, { onChange, load }: {
  readonly onChange: () => void;
  readonly load: Load;
}): () => void {
  if (userId !== viewerId) {
    invalidateTodayBadge(true);
    viewerId = userId;
  }
  listeners.add(onChange);
  loadBadge = load;
  if (expiry === undefined && flight === undefined) refresh(load);
  return () => {
    listeners.delete(onChange);
    if (listeners.size === 0) loadBadge = undefined;
  };
}

export function invalidateTodayBadge(isSessionEnd: boolean): void {
  clearTimeout(expiry);
  expiry = undefined;
  flight?.abort();
  flight = undefined;
  if (isSessionEnd) {
    viewerId = undefined;
    loadBadge = undefined;
  }
  if (loadBadge === undefined) publish(pending);
  else refresh(loadBadge);
  if (isSessionEnd) listeners.clear();
}

function refresh(load: Load): void {
  const controller = new AbortController();
  flight = controller;
  void load(controller.signal).then(
    (value) => settle(controller, { kind: 'ready', value }),
    () => settle(controller, { kind: 'failed' }),
  );
}

function settle(controller: AbortController, next: TodayBadgeSnapshot): void {
  if (flight !== controller) return;
  flight = undefined;
  expiry = setTimeout(() => { invalidateTodayBadge(false); }, REFRESH_MS);
  publish(next);
}

function publish(next: TodayBadgeSnapshot): void {
  if (snapshot.kind === next.kind) {
    if (snapshot.kind !== 'ready' || next.kind !== 'ready') return;
    if (snapshot.value.scope === next.value.scope && snapshot.value.urgent === next.value.urgent) return;
  }
  snapshot = next;
  listeners.forEach((onChange) => onChange());
}

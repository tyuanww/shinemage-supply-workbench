import type { MeResponse, TodayResponse } from '@sw/contracts';
import type { ReadFamily } from './drops.js';
import { invalidateTodayBadge } from './today-badge-slot.js';

export type TodayScope = 'mine' | 'all';
type TodaySlot = TodayScope | `${TodayScope}-pending`;
type RetainedSlot = 'me' | TodaySlot;

const RETAIN_MS = 30_000;
const generation: Record<'me' | 'lines' | 'plan', number> = { me: 0, lines: 0, plan: 0 };
const TODAY_SLOTS: readonly TodaySlot[] = ['mine', 'all', 'mine-pending', 'all-pending'];
const todayGeneration: Record<TodaySlot, number> = { mine: 0, all: 0, 'mine-pending': 0, 'all-pending': 0 };
const timers = new Map<RetainedSlot, ReturnType<typeof setTimeout>>();

export { RETAIN_MS };

let me: MeResponse | null = null;
const today = new Map<TodaySlot, TodayResponse>();

export function generationOf(family: 'me' | 'lines' | 'plan'): number {
  return generation[family];
}

export function todayGenerationOf(slot: TodaySlot): number {
  return todayGeneration[slot];
}

export function peekMe(): MeResponse | null {
  return me;
}

export function peekToday(slot: TodaySlot): TodayResponse | null {
  return today.get(slot) ?? null;
}

export function sessionId(): string | null {
  return me === null ? null : me.id;
}

export function storeMe(value: MeResponse): void {
  me = value;
  arm('me');
}

export function storeToday(slot: TodaySlot, value: TodayResponse): void {
  today.set(slot, value);
  arm(slot);
}

export function clearFamily(family: ReadFamily, isSessionEnd = false): void {
  if (family === 'today') {
    for (const slot of TODAY_SLOTS) {
      disarm(slot);
      bumpToday(slot);
    }
    today.clear();
    invalidateTodayBadge(isSessionEnd);
    return;
  }
  if (family === 'me') {
    disarm(family);
    me = null;
  }
  generation[family] += 1;
}

export function emptySlots(): void {
  disarm('me');
  generation.me += 1;
  generation.lines += 1;
  generation.plan += 1;
  me = null;
  today.clear();
  for (const slot of TODAY_SLOTS) {
    disarm(slot);
    bumpToday(slot);
  }
  invalidateTodayBadge(true);
}

function arm(slot: RetainedSlot): void {
  disarm(slot);
  timers.set(slot, setTimeout(() => { expire(slot); }, RETAIN_MS));
}

function disarm(slot: RetainedSlot): void {
  const timer = timers.get(slot);
  if (timer === undefined) return;
  clearTimeout(timer);
  timers.delete(slot);
}

function expire(slot: RetainedSlot): void {
  timers.delete(slot);
  if (slot === 'me') {
    clearFamily('me');
    return;
  }
  today.delete(slot);
  bumpToday(slot);
}

function bumpToday(slot: TodaySlot): void {
  todayGeneration[slot] += 1;
}

import type { DailyPlan, PlanBoard, PlanBoardGroup, PlanRow, WorkItem } from '../../features/today/index.js';

export type ScheduleFilter = 'overdue' | 'today' | 'blocked';

export function readScheduleFilter(params: URLSearchParams): ScheduleFilter | undefined {
  const value = params.get('planFilter');
  return value === 'overdue' || value === 'today' || value === 'blocked' ? value : undefined;
}

export function matchesScheduleFilter(row: PlanRow, filter: ScheduleFilter | undefined): boolean {
  if (row.status === 'done' || row.status === 'cancelled' || row.timing === null) return false;
  if (filter === undefined) return true;
  return filter === 'blocked' ? row.status === 'blocked' : row.timing === filter;
}

export function selectPlanItems(view: DailyPlan, include: (item: WorkItem) => boolean): DailyPlan {
  const selectGroups = (groups: DailyPlan['byOwner']) => groups
    .map((group) => ({ ...group, items: group.items.filter(include) }))
    .filter((group) => group.items.length > 0);
  const items = view.items.filter(include);
  return { ...view, items, total: items.length, overdueCount: items.filter((item) => item.overdueDays !== null).length,
    byOwner: selectGroups(view.byOwner), bySupplier: selectGroups(view.bySupplier), byFactory: selectGroups(view.byFactory) };
}

export const SCHEDULE_PAGE_SIZE = 10;

export function schedulePage(board: PlanBoard, { requested, focusId }: { readonly requested: number; readonly focusId: string | null }) {
  if (board.kind === 'empty') return { number: 1, total: 0, groups: [] };
  const focusIndex = board.rows.findIndex((row) => row.id === focusId);
  const total = board.rows.length;
  const number = focusIndex === -1
    ? Math.min(requested, Math.max(1, Math.ceil(total / SCHEDULE_PAGE_SIZE)))
    : Math.floor(focusIndex / SCHEDULE_PAGE_SIZE) + 1;
  const start = (number - 1) * SCHEDULE_PAGE_SIZE;
  const end = start + SCHEDULE_PAGE_SIZE;
  const groups: PlanBoardGroup[] = [];
  let offset = 0;
  for (const group of board.groups) {
    const rows = group.rows.slice(Math.max(0, start - offset), Math.max(0, end - offset));
    if (rows.length > 0) groups.push({ ...group, rows });
    offset += group.rows.length;
  }
  return { number, total, groups };
}

export function readSchedulePage(params: URLSearchParams): number {
  const page = Number(params.get('planPage'));
  return Number.isSafeInteger(page) && page > 0 ? page : 1;
}

export function withSchedulePage(params: URLSearchParams, number: number): URLSearchParams {
  const next = new URLSearchParams(params);
  if (number === 1) next.delete('planPage');
  else next.set('planPage', String(number));
  return next;
}

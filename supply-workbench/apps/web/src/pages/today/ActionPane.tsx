import type { TodayResponse } from '@sw/contracts';
import { useCallback, useState, type ReactNode } from 'react';
import { helpStyle, taskIdOf, type ReceiptWork } from '../../features/today/index.js';
import { ViewSwitch } from '../../shared/ui/view-switch.js';
import type { ActionPageControls } from './ActionControls.js';
import { ActionAssistant } from './ActionAssistant.js';
import { ActionBoard, isActionFiltered, isBusinessDay, type ActionBoardProps, type ActionLane } from './ActionBoard.js';
import { InternalWorkPagination, PENDING_BATCH_TARGET, pendingBatchCards, pendingBatchRowId, usePendingBatches } from './PendingBatches.js';
import { PLAN_TASK_TARGET, planTaskCards } from './TodayAgenda.js';
import { TodayActionSummary } from './TodayActionSummary.js';
import { TodayAgendaShortcuts, TodayLinks, useAgendaJump } from './TodayLinks.js';
import { WorkspaceCalendar, WorkspaceViewControls, type WorkspaceControls } from './WorkspaceViews.js';
import type { WorkspaceInbox } from './action-query.js';
import { focusSection } from './today-focus.js';
import type { CalendarBusinessDayPreview } from './use-calendar-business-day.js';
import type { MyPlan } from './use-today-plan.js';

type ActionPaneProps = Pick<ActionBoardProps, 'board' | 'asOf' | 'focus' | 'fading' | 'arrivalFocusId' | 'detailOf' | 'batchSeqOf' | 'onOpen' | 'onQuick' | 'onCopy' | 'onApplyFilters'> & {
  readonly actionPage?: ActionPageControls | undefined;
  readonly calendarBusinessDay?: CalendarBusinessDayPreview | undefined;
  readonly isInternalWorkVisible?: boolean;
  readonly myPlan?: MyPlan | undefined;
  readonly onOpenArrivals?: (path: string) => void;
  readonly onPendingBatchChanged?: () => Promise<boolean>;
  readonly onRetryPlan?: () => void;
  readonly pendingBatch?: TodayResponse['pendingBatch'];
  readonly pendingFocusId?: string | null;
  readonly receipts: ReadonlyMap<string, ReceiptWork>;
  readonly search?: string;
  readonly workspace?: WorkspaceControls;
};

export function ActionPane(props: ActionPaneProps): ReactNode {
  const { actionPage: page, workspace, receipts } = props;
  const summary = actionSummary(props);
  const inbox = workspaceInbox(props);
  const pending = usePendingBatches({
    rows: summary.pendingRows, tasks: summary.tasks, taskFocusId: internalTaskFocus(props.search),
    focusId: summary.pendingFocusId, canFocus: page?.isSettled !== false, onChanged: props.onPendingBatchChanged,
  });
  const hasActionRows = props.board.body.kind === 'groups';
  const internalScope = useActionScope({ hasActionRows, props, pending });
  const { navigation, jump } = useBoardNavigation({ props, inbox, showSection: (id) => {
    if (!pending.showSection(id)) return false;
    internalScope.select('internal');
    return true;
  } });
  const isCalendar = workspace?.view === 'calendar';
  const isInternalOnly = !isCalendar && internalScope.isInternal;
  const overview = actionOverview({ props, jump, receipts });
  return <>
    <div role="status" style={pending.notice === '' ? { position: 'absolute' } : helpStyle()}>{pending.notice}</div>
    <ActionBoard {...props} {...navigation} {...actionDisplay(props)} page={page} receiptOf={(id) => receipts.get(id)}
      internalCards={actionInternalCards({ props, pending, show: isCalendar || isInternalOnly })}
      internalOnly={isInternalOnly} internalTotal={pending.total} internalPagination={<InternalWorkPagination view={pending} />}
      resultScope={<ActionResultScope show={!isCalendar && hasActionRows} total={pending.total}
        isInternal={isInternalOnly} onSelect={internalScope.select} />}
      scopeControls={<ActionScopeLinks props={props} onRetryPlan={summary.onRetryPlan} inbox={inbox} />}
      summary={overview.metrics}
      shortcuts={isInternalOnly ? undefined : overview.shortcuts}
      utilityLinks={actionDestinations({ inbox, pendingCount: pending.pendingCount, page, myPlan: props.myPlan, jump,
        hasPlanShortcut: overview.shortcuts !== undefined, hasPendingSummary: overview.metrics !== undefined })} />
  </>;
}

function workspaceInbox({ workspace }: ActionPaneProps): WorkspaceInbox {
  return workspace?.inbox ?? 'today';
}

function actionInternalCards({ props, pending, show }: {
  readonly props: ActionPaneProps;
  readonly pending: ReturnType<typeof usePendingBatches>;
  readonly show: boolean;
}) {
  if (!show) return undefined;
  return [...planTaskCards({ tasks: pending.tasks, focus: props.focus, onOpen: props.onOpen }), ...pendingBatchCards(pending, props.focus)];
}

type ActionScope = 'action' | 'internal';

function ActionResultScope({ show, total, isInternal, onSelect }: {
  readonly show: boolean;
  readonly total: number;
  readonly isInternal: boolean;
  readonly onSelect: (scope: ActionScope) => void;
}) {
  if (!show || total === 0) return null;
  return <div className="today-action-scope today-touch">
    <ViewSwitch aria-label="行动板结果"
      options={[{ value: 'action', label: '行动待办' }, { value: 'internal', label: `待建批次与排期 ${total} 项` }]}
      value={isInternal ? 'internal' : 'action'} onChange={onSelect} />
  </div>;
}

function ActionScopeLinks({ props, onRetryPlan, inbox }: {
  readonly props: ActionPaneProps;
  readonly onRetryPlan: () => void;
  readonly inbox: WorkspaceInbox;
}) {
  const { actionPage: page, asOf, workspace, myPlan } = props;
  return <TodayLinks page={page} myPlan={page === undefined || isBusinessDay({ page, asOf }) ? myPlan : undefined}
    onRetryPlan={onRetryPlan} inbox={inbox} onInbox={workspace?.onInbox ?? noop} onBusinessDay={workspace?.onBusinessDay} />;
}

function internalTaskFocus(search: string | undefined): string | null {
  const params = new URLSearchParams(search);
  const id = params.get('drawer') ?? params.get('focusId');
  return taskIdOf(id) === null ? null : id;
}

function useActionScope({ hasActionRows, props, pending }: {
  readonly hasActionRows: boolean;
  readonly props: ActionPaneProps;
  readonly pending: ReturnType<typeof usePendingBatches>;
}) {
  const taskId = internalTaskFocus(props.search);
  const target = props.pendingFocusId ?? taskId;
  const [selection, setSelection] = useState<{ readonly scope: ActionScope; readonly target: string | null }>({ scope: 'action', target: null });
  const hasNewTarget = target !== null && pending.total > 0 && target !== selection.target;
  const scope = hasNewTarget ? 'internal' : selection.scope;
  if (hasNewTarget) setSelection({ scope, target });
  const select = (scope: ActionScope) => setSelection((current) => (
    current.scope === scope && current.target === target ? current : { scope, target }
  ));
  return { isInternal: pending.total > 0 && (!hasActionRows || scope === 'internal'), select };
}

function actionOverview({ props, jump, receipts }: { readonly props: ActionPaneProps; readonly jump: (id: string) => void; readonly receipts: ReadonlyMap<string, ReceiptWork> }) {
  const { actionPage: page, asOf, onOpenArrivals, search = '' } = props;
  if (page === undefined || !page.isSettled || !isBusinessDay({ page, asOf }) || onOpenArrivals === undefined) return {};
  return {
    metrics: <TodayActionSummary page={page} search={search} onArrivals={onOpenArrivals} onPending={() => jump(PENDING_BATCH_TARGET)} />,
    shortcuts: props.workspace?.view === 'list' && hasActionShortcuts(props)
      ? actionShortcuts({ props, page, jump, receipts }) : undefined,
  };
}

function hasActionShortcuts({ board, actionPage, isInternalWorkVisible, myPlan }: ActionPaneProps): boolean {
  const hasBatches = board.body.kind === 'groups' && board.body.rows.some((row) => row.id.startsWith('batch:'));
  return hasBatches || (actionPage?.isFiltered !== true && isInternalWorkVisible !== false && myPlan?.kind === 'ready' && myPlan.rows.length > 0);
}

function actionShortcuts({ props, page, jump, receipts }: { readonly props: ActionPaneProps; readonly page: ActionPageControls; readonly jump: (id: string) => void; readonly receipts: ReadonlyMap<string, ReceiptWork> }) {
  const { myPlan } = props;
  return <ActionAssistant board={props.board} page={page} receipts={receipts}
    planCount={!page.isFiltered && myPlan?.kind === 'ready' ? myPlan.rows.length : undefined}
    onOverdue={() => filterActionReason(props, 'overdue')} onFollowUp={() => filterActionReason(props, 'follow_up_due')}
    onPlan={() => jump(PLAN_TASK_TARGET)} />;
}

function filterActionReason(props: ActionPaneProps, reason: 'overdue' | 'follow_up_due') {
  props.onApplyFilters?.({ reasons: [reason], work: props.actionPage?.work, sort: props.actionPage?.sort ?? { kind: 'urgency' }, group: undefined });
  focusSection('today-chase');
}

function actionDestinations({ inbox, pendingCount, page, myPlan, jump, hasPlanShortcut, hasPendingSummary }: {
  readonly inbox: WorkspaceInbox;
  readonly pendingCount: number;
  readonly page: ActionPageControls | undefined;
  readonly myPlan: MyPlan | undefined;
  readonly jump: (id: string) => void;
  readonly hasPlanShortcut: boolean;
  readonly hasPendingSummary: boolean;
}): ActionBoardProps['utilityLinks'] {
  if (inbox !== 'today' || !hasAgendaDestinations(page)) return undefined;
  const planCount = !hasPlanShortcut && myPlan?.kind === 'ready' ? myPlan.rows.length : undefined;
  const pendingRows = hasPendingSummary ? 0 : agendaPendingCount({ page, pendingCount });
  if (!planCount && pendingRows === 0) return undefined;
  return (afterClose) => <TodayAgendaShortcuts pendingCount={pendingRows} planCount={planCount}
    jump={(id) => afterClose(() => jump(id))} />;
}

function agendaPendingCount({ page, pendingCount }: { readonly page: ActionPageControls | undefined; readonly pendingCount: number }): number {
  return page?.paging.pendingCount ?? pendingCount;
}

function hasAgendaDestinations(page: ActionPageControls | undefined): boolean {
  return page === undefined || (page.isSettled && page.calendar === undefined);
}

function useBoardNavigation({ props, inbox, showSection }: {
  readonly props: ActionPaneProps;
  readonly inbox: WorkspaceInbox;
  readonly showSection: (id: string) => boolean;
}) {
  const { workspace, actionPage } = props;
  const [laneSelection, setLaneSelection] = useState<{ readonly inbox: WorkspaceInbox; readonly lane: ActionLane }>();
  const selectLane = useCallback((lane: ActionLane) => setLaneSelection({ inbox, lane }), [inbox]);
  const showAgenda = useCallback(() => {
    if (workspace?.view === 'board') selectLane('internal');
  }, [selectLane, workspace?.view]);
  const { jump, jumpId } = useAgendaJump({ page: actionPage, onShow: showAgenda, onReveal: showSection, onReset: () => workspace?.onInbox('today') });
  const selectedLane = laneSelection?.inbox === inbox ? laneSelection.lane : undefined;
  return { jump, navigation: {
    boardFocusId: boardFocusId(props), selectedLane: jumpId === null ? selectedLane : 'internal' as const, onSelectLane: selectLane,
  } };
}

function boardFocusId({ pendingFocusId, arrivalFocusId, search, focus }: ActionPaneProps): string | null {
  if (pendingFocusId != null) return pendingBatchRowId(pendingFocusId);
  if (arrivalFocusId != null) return 'batch:' + arrivalFocusId;
  const params = new URLSearchParams(search);
  return params.get('drawer') ?? params.get('focusId') ?? focus;
}

function actionSummary({ isInternalWorkVisible, myPlan, pendingBatch, pendingFocusId, onRetryPlan, board, actionPage }: ActionPaneProps) {
  const canShowInternal = isInternalWorkVisible ?? !isActionFiltered({ board, page: actionPage });
  return {
    tasks: canShowInternal && myPlan?.kind === 'ready' ? myPlan.rows : [],
    pendingRows: canShowInternal ? pendingBatch ?? [] : [],
    pendingFocusId: pendingFocusId ?? null,
    onRetryPlan: onRetryPlan ?? noop,
  };
}

function actionDisplay({ workspace, actionPage, asOf, myPlan, calendarBusinessDay }: ActionPaneProps) {
  if (workspace === undefined) return {};
  const calendar = actionPage?.paging.calendar;
  const selectedDate = actionPage?.calendar;
  const date = selectedDate === 'today' ? asOf : selectedDate ?? asOf;
  const todayAdditions = workspace.view === 'calendar' && workspace.inbox === 'today' ? calendarAdditions({ actionPage, asOf, myPlan }) : undefined;
  return {
    viewControls: <WorkspaceViewControls view={workspace.view} onView={workspace.onView} />,
    calendar: workspace.view === 'calendar' && date !== undefined
      ? <WorkspaceCalendar calendar={calendar} date={date} inbox={workspace.inbox} onDay={workspace.onDay}
        todayAdditions={todayAdditions} businessDay={calendarBusinessDay} /> : undefined,
    calendarTodayAdditions: todayAdditions,
  };
}

function calendarAdditions({ actionPage, asOf, myPlan }: Pick<ActionPaneProps, 'actionPage' | 'asOf' | 'myPlan'>) {
  if (actionPage?.isFiltered !== false || asOf === undefined) return undefined;
  const pending = actionPage.paging.pendingCount;
  const isPartial = myPlan?.kind === 'error' && pending !== undefined;
  const count = pending === undefined ? undefined : myPlan?.kind === 'ready'
    ? pending + myPlan.rows.length : isPartial ? pending : undefined;
  return { day: asOf, count, isPartial };
}

function noop(): void {
  return undefined;
}

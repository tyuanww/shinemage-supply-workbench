import { Button, Modal, Result, Typography } from 'antd';
import type { ReactNode } from 'react';
import type { TodayResponse } from '@sw/contracts';
import type { BatchFulfillment } from '@sw/domain';
import {
  TodayDrawer, helpStyle, screenStyle, taskIdOf, taskParam, todayMotionCss, todayViewOf, type ArrivalsView,
  type ActionDetail, type GroupMode, type OpenForm, type PlanLoad, type QuickAction, type ReceiptWork, type TodayBoard,
} from '../../features/today/index.js';
import { TaskDrawer } from '../../features/plan/index.js';
import { batchCopy, type ActionPageControls } from './ActionControls.js';
import { ActionPane } from './ActionPane.js';
import { ScheduleView } from './ScheduleView.js';
import { PageHeader } from '../../shared/ui/page.js';
import { arrivalWork } from './TodayAgenda.js';
import { TodayLoadingCard } from './TodayLoadingCard.js';
import { TodaySectionNavigation } from './TodaySectionNavigation.js';
import { focusSection, focusWorkspaceRow, workspaceRowId } from './today-focus.js';
import type { CalendarBusinessDayPreview } from './use-calendar-business-day.js';
import type { MyPlan } from './use-today-plan.js';
import type { WorkspaceControls } from './WorkspaceViews.js';
import type { WorkspaceFilterSelection } from './action-query.js';
import { ArrivalsPane, arrivalsTitle } from './TodayArrivals.js';

const NAVIGATION_HELP = 'j k 或方向键移动，Enter 打开';
const ACTION_HELP = `${NAVIGATION_HELP}，d 改期，s 发货，r 收货，n 跟进，e 异常，? 帮助，Esc 关闭`;
const SCHEDULE_HELP = `${NAVIGATION_HELP}，? 帮助，Esc 关闭`;

export type TodayScreenProps = {
  readonly asOf?: TodayResponse['asOf'] | undefined;
  readonly board: TodayBoard;
  readonly workspace?: WorkspaceControls;
  readonly canRecord?: boolean;
  readonly isInternalWorkVisible?: boolean;
  readonly search?: string;
  readonly arrivalsView?: ArrivalsView | undefined;
  readonly arrivalMemos?: TodayResponse['arrivalMemos'];
  readonly hasMissingArrival?: boolean;
  readonly arrivalFocusId?: string | null;
  readonly pendingFocusId?: string | null;
  readonly pendingBatch?: TodayResponse['pendingBatch'];
  readonly onPendingBatchChanged?: () => Promise<boolean>;
  readonly actionBoard?: TodayBoard;
  readonly actionPage?: ActionPageControls | undefined;
  readonly calendarBusinessDay?: CalendarBusinessDayPreview | undefined;
  readonly batchSeqOf?: ((rowId: string) => number | undefined) | undefined;
  readonly fulfillmentOf?: ((rowId: string) => BatchFulfillment | undefined) | undefined;
  readonly detailOf?: (id: string) => ActionDetail | undefined;
  readonly myPlan?: MyPlan | undefined;
  readonly plan?: PlanLoad;
  readonly isMyPlan?: boolean;
  readonly onRetryPlan?: () => void;
  readonly onTaskChanged?: () => void;
  readonly focus: string | null;
  readonly fading: string | null;
  readonly drawerId: string | null;
  readonly draft: OpenForm | null;
  readonly hadDate: boolean;
  readonly lane: 'finished' | 'material';
  readonly isSaving: boolean;
  readonly notice: string;
  readonly saveError: string;
  readonly isHelpOpen: boolean;
  readonly onCloseHelp?: () => void;
  readonly isReady: boolean;
  readonly loadError: string;
  readonly onApplyFilters?: (selection: WorkspaceFilterSelection) => void;
  readonly onOpenArrivals?: (path: string) => void;
  readonly onGroup: (group: GroupMode) => void;
  readonly onOpen: (id: string) => void;
  readonly onQuick: (input: { readonly id: string; readonly kind: QuickAction['kind'] }) => void;
  readonly onCopy: (text: string) => void;
  readonly onCloseDrawer: () => void;
  readonly onDraft: (draft: OpenForm) => void;
  readonly onSubmit: () => void;
  readonly onRetry: () => void;
  readonly onBack: () => void;
};

export function TodayScreen(props: TodayScreenProps): ReactNode {
  const view = props.arrivalsView === undefined ? todayViewOf(props.board.group) : 'arrivals';
  const title = { action: '个人工作台', arrivals: arrivalsTitle(props.arrivalsView?.timing), schedule: '今日排期' }[view];
  return <section className="today-workspace-screen" style={screenStyle()}>
    <style>{todayMotionCss()}</style>
    <PageHeader title={title} />
    <TodaySectionNavigation view={view} search={props.search ?? ''}>
      <TodayContent {...props} />
    </TodaySectionNavigation>
  </section>;
}

function TodayContent(props: TodayScreenProps): ReactNode {
  if (props.arrivalsView === undefined) return <WorkspaceBody {...props} />;
  if (!props.isReady) return <TodayLoadingCard label="正在读取在途待收" />;
  if (props.loadError !== '') return <TodayError {...props} />;
  return <ArrivalsPane view={props.arrivalsView} memos={props.arrivalMemos ?? []} search={props.search ?? ''}
    drawerId={props.drawerId} hasMissingDrawer={props.hasMissingArrival === true} onOpen={props.onOpen} onClose={props.onCloseDrawer} />;
}

function TodayError(props: TodayScreenProps): ReactNode {
  return <Result
        status="error"
        title={props.arrivalsView === undefined ? '个人工作台没有读出来' : '在途待收没有读出来'}
        subTitle={props.loadError}
        extra={[
          <Button key="retry" type="primary" onClick={props.onRetry}>重试</Button>,
          <Button key="back" onClick={props.onBack}>返回</Button>,
        ]}
      />;
}

function WorkspaceBody(props: TodayScreenProps): ReactNode {
  const isSchedule = todayViewOf(props.board.group) === 'schedule';
  if (!isSchedule && !props.isReady) return <TodayLoadingCard label="正在读取个人工作台" />;
  if (!isSchedule && props.loadError !== '') return <TodayError {...props} />;
  const receipts = workspaceReceipts(props);
  return (
    <>
      {isSchedule ? <SchedulePane {...props} /> : <ActionPane {...props} receipts={receipts} />}
      <PageDrawers {...props} receipt={props.drawerId === null ? undefined : receipts.get(props.drawerId)} />
      <ShortcutHelp isOpen={props.isHelpOpen} isNavigationOnly={isSchedule || props.canRecord === false} onClose={props.onCloseHelp ?? noop} />
      <div role="status" style={helpStyle()}>{props.notice}</div>
    </>
  );
}

function workspaceReceipts({ board, arrivalMemos }: Pick<TodayScreenProps, 'board' | 'arrivalMemos'>) {
  return arrivalWork(arrivalMemos ?? [], board.body.kind === 'groups' ? board.body.rows : []);
}

function ShortcutHelp({ isOpen, isNavigationOnly, onClose }: { readonly isOpen: boolean; readonly isNavigationOnly: boolean; readonly onClose: () => void }) {
  return <Modal title="快捷键帮助" open={isOpen} onCancel={onClose} footer={null} centered destroyOnHidden closable={{ 'aria-label': '关闭快捷键帮助' }}>
    {isOpen ? <Typography.Paragraph>{isNavigationOnly ? SCHEDULE_HELP : ACTION_HELP}</Typography.Paragraph> : null}
  </Modal>;
}

function SchedulePane(props: TodayScreenProps): ReactNode {
  return (
    <ScheduleView
      isMine={props.isMyPlan === true}
      group={props.board.group}
      load={props.plan ?? { kind: 'idle' }}
      focus={props.focus}
      onGroup={props.onGroup}
      onOpen={props.onOpen}
      onRetry={props.onRetryPlan ?? noop}
    />
  );
}

function PageDrawers(props: TodayScreenProps & { readonly receipt: ReceiptWork | undefined }) {
  const id = props.drawerId;
  const taskId = taskIdOf(id);
  return <>
    <TodayDrawer {...actionContext(props, id)} drawerId={id} receipt={props.receipt}
      onQuick={(kind) => { if (id !== null) props.onQuick({ id, kind }); }}
      isOpen={id !== null && taskId === null}
      draft={props.draft}
      hadDate={props.hadDate}
      lane={props.lane}
      isSaving={props.isSaving}
      saveError={props.saveError}
      onClose={props.onCloseDrawer}
      onDraft={props.onDraft}
      onSubmit={props.onSubmit}
    />
    <TaskDrawer workItemId={taskId} isOpen={taskId !== null} showScheduleLink mode="execution" onClose={props.onCloseDrawer}
      onAfterClose={(workItemId) => {
        if (focusWorkspaceRow(taskParam(workItemId)) === null) {
          focusSection(todayViewOf(props.board.group) === 'schedule' ? 'today-schedule-results' : 'today-chase');
        }
      }} onChanged={props.onTaskChanged ?? noop} />
  </>;
}

function actionContext(props: TodayScreenProps, id: string | null) {
  if (id === null) return { row: null };
  const { body } = props.actionBoard ?? props.board;
  return {
    row: body.kind === 'groups' ? body.rows.find((row) => row.id === id) ?? null : null,
    detail: props.detailOf?.(id),
    batchSeq: props.batchSeqOf?.(id),
    fulfillment: props.fulfillmentOf?.(id),
    copy: batchCopy(props.actionPage, id),
    returnFocusId: workspaceRowId(id),
  };
}

function noop(): void {
  return undefined;
}

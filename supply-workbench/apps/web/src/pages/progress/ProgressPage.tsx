import type { ReactNode } from 'react';
import { Navigate, useLocation, useSearchParams } from 'react-router';
import { legacyProgressDeliveryAddress } from '../../features/follow-up/index.js';
import { planningLabels, planningSectionForEntry, progressViewOf, schedulePath, scheduleRiskPath, type ProgressView } from '../../features/progress/index.js';
import { ForbiddenPage } from '../../features/shell/index.js';
import { useCan } from '../../shared/actor.js';
import { WorkbenchPage } from '../../shared/ui/page.js';
import { ProcurementCutoff } from '../../shared/ui/procurement-cutoff.js';
import { ProgressSchedule } from './progress-schedule.js';
import { ScheduleRisk } from './schedule-risk.js';
import { progressStoreOf } from './store-query.js';
import { DirectorScheduleList } from '../director-home/DirectorScheduleList.js';
import { homeScopeOf } from '../director-home/home-location.js';

export { ArrivalTag, noteBatches, pagesFor } from './progress-current.js';

export function ProgressPage({ view: selectedView }: { readonly view?: ProgressView }): ReactNode {
  const [params] = useSearchParams();
  const { pathname, hash, state } = useLocation();
  const view = selectedView ?? progressViewOf(params.get('view'));
  if (view === 'current') return <Navigate to={legacyProgressDeliveryAddress(params) + hash} state={state} replace />;
  if (view === 'schedule' && params.get('lens') === 'risk') return <ScheduleRiskEntry pathname={pathname} params={params} />;
  if (view === 'development' && params.get('developmentSource') === 'home') return <HomeProjectsEntry params={params} />;
  const entry = view === 'schedule' ? 'orders' : 'development';
  const section = planningSectionForEntry(params, entry);
  return <WorkbenchPage title={planningLabels[section]} action={section === 'development' ? <ProcurementCutoff /> : null}>
    <ProgressSchedule store={progressStoreOf(params.get('store'))} entry={entry} />
  </WorkbenchPage>;
}

function ScheduleRiskEntry({ pathname, params }: { readonly pathname: string; readonly params: URLSearchParams }) {
  const canSeeRisk = useCan('dashboard.read');
  if (!canSeeRisk) return <ForbiddenPage />;
  return pathname === schedulePath ? <ScheduleRisk /> : <Navigate to={scheduleRiskPath(params)} replace />;
}

function HomeProjectsEntry({ params }: { readonly params: URLSearchParams }) {
  const canReadHome = useCan('dashboard.read');
  if (!canReadHome) return <ForbiddenPage />;
  const scope = homeScopeOf(params.get('homeStore') ?? params.get('store'));
  return <WorkbenchPage title={planningLabels.development} action={<ProcurementCutoff />}>
    <DirectorScheduleList key={scope} scope={scope} />
  </WorkbenchPage>;
}

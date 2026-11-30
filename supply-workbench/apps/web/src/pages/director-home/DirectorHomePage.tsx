import { ProcurementCutoff } from '../../shared/ui/procurement-cutoff.js';
import { ApartmentOutlined, TeamOutlined } from '@ant-design/icons';
import { Alert, Button, Flex, Skeleton } from 'antd';
import { DirectorBrandsSchema } from '@sw/contracts';
import { businessDay, type LocalDate } from '@sw/domain';
import { useId, useMemo, useState } from 'react';
import { apiGetWithSignal } from '../../shared/api/client.js';
import { businessTimeZone } from '../../shared/business-time-zone.js';
import { surfaceStyle, WorkbenchPage } from '../../shared/ui/page.js';
import { meetingStoreLabels } from '../../features/reporting/index.js';
import { space } from '../../theme/tokens.js';
import { projectStyles } from './director-projects.styles.js';
import { DirectorCard } from './DirectorCard.js';
import { DirectorWorkBoard, type WorkBoardRead } from './DirectorWorkBoard.js';
import { DirectorProjects } from './DirectorProjects.js';
import { homeScopeLabel, switchHomeScope } from './home-location.js';
import { brandIndex, hasUnassignedWork, type BrandScope } from './project-register.js';
import { readDirectorSchedule, useDirectorRead, type DirectorRead } from './director-schedule-read.js';
import { useHomeWorkLocation } from './use-home-work-location.js';
import { useWorkRegister } from './use-work-register.js';

const readBrands = (signal: AbortSignal) => apiGetWithSignal({ path: '/api/v1/dashboard/director/brands', schema: DirectorBrandsSchema, signal });

export function DirectorHomePage() {
  const [today] = useState(() => businessDay(new Date().toISOString(), businessTimeZone()));
  const reads = useHomeReads(today);
  const { brands, schedule, isPreparing, memberships, hasUnassigned } = reads;
  const { location, changeLocation } = useHomeWorkLocation(hasUnassigned);
  const { scope } = location;
  const work = workBoardRead({ reads, scope });
  const message = loadingMessage({ isPreparing, work, schedule });
  const brandWarning = !isPreparing && scope === 'all' ? brands.load?.error : undefined;
  return <WorkbenchPage title="首页"><Flex vertical gap={space[3]}>
    <style>{projectStyles}</style>
    <BrandButtons names={brandNames({ reads, scope })} scope={scope} isPreparing={isPreparing}
      includeUnassigned={scope === 'unassigned' || hasUnassigned === true} onChange={(nextScope) => {
        if (nextScope !== scope) changeLocation(switchHomeScope(location, nextScope));
      }} />
    {message !== null && <span role="status" className="director-visually-hidden">{message}</span>}
    {brandWarning !== undefined && <Alert type="error" title="采购店铺归属暂未读出"
      description={brandWarning} action={<Button onClick={brands.retry}>重试</Button>} />}
    <DirectorWorkBoard location={location} onLocationChange={changeLocation} today={today} memberships={memberships}
      hasUnassigned={hasUnassigned === true} work={work}>
      <HomeProjects state={schedule} scope={scope} today={today} isPreparing={isPreparing} />
    </DirectorWorkBoard>
  </Flex></WorkbenchPage>;
}

function useHomeReads(today: LocalDate) {
  const brands = useDirectorRead(readBrands);
  const schedule = useDirectorRead(readDirectorSchedule);
  const register = useWorkRegister(today);
  const isPreparing = brands.isInitialPending || schedule.isInitialPending || register.isInitialPending;
  const membershipRows = brands.load?.value;
  const memberships = useMemo(() => brandIndex(membershipRows ?? []), [membershipRows]);
  const hasUnassigned = !isPreparing && membershipRows !== undefined && register.load?.kind === 'ready'
    ? hasUnassignedWork(register.load.rows, memberships) : undefined;
  return { brands, schedule, register, isPreparing, memberships, hasUnassigned };
}

type HomeReads = ReturnType<typeof useHomeReads>;
type ScheduleRead = DirectorRead<Awaited<ReturnType<typeof readDirectorSchedule>>>;

function loadingMessage({ isPreparing, work, schedule }: {
  readonly isPreparing: boolean; readonly work: WorkBoardRead; readonly schedule: ScheduleRead;
}) {
  if (isPreparing) return '正在加载首页数据';
  if (work.kind === 'pending') return '正在加载事项清单';
  return schedule.load === undefined ? '正在加载新品开发排期' : null;
}

function workBoardRead({ reads, scope }: {
  readonly reads: HomeReads; readonly scope: BrandScope;
}): WorkBoardRead {
  const { register, brands, isPreparing } = reads;
  const { load } = register;
  if (isPreparing || load === undefined) return { kind: 'pending' };
  if (load.kind === 'error') return { ...load, title: '事项清单暂未读出', retry: register.retry };
  if (scope === 'all') return load;
  if (brands.load === undefined) return { kind: 'pending' };
  if (brands.load.error !== undefined) return { kind: 'error', title: '采购店铺归属暂未读出', message: brands.load.error, retry: brands.retry };
  return load;
}

function HomeProjects({ state, scope, today, isPreparing }: {
  readonly state: ScheduleRead; readonly scope: BrandScope; readonly today: string; readonly isPreparing: boolean;
}) {
  if (isPreparing || state.load === undefined) return <ProjectsSkeleton />;
  if (state.load.error !== undefined) return <DirectorCard sectionClass="director-development" title="新品开发进度" icon={<ApartmentOutlined />}>
    <Alert type="error" title="新品开发排期暂未读出" description={state.load.error} action={<Button onClick={state.retry}>重试</Button>} />
  </DirectorCard>;
  return <DirectorProjects key={scope} schedule={state.load.value} scope={scope} today={today} />;
}

function ProjectsSkeleton() {
  return <div className="director-projects-skeleton" aria-hidden="true">
    <DirectorCard sectionClass="director-development" title="新品开发进度" icon={<ApartmentOutlined />}><Skeleton /></DirectorCard>
    <DirectorCard sectionClass="director-staff" title="新品项目分工" icon={<TeamOutlined />}><Skeleton /></DirectorCard>
  </div>;
}

function brandNames({ reads, scope }: {
  readonly reads: HomeReads; readonly scope: BrandScope;
}) {
  const names = new Set([meetingStoreLabels.dafuyan, meetingStoreLabels.yiling]);
  if (!reads.isPreparing) {
    reads.schedule.load?.value?.brands.forEach((brand) => names.add(brand));
    reads.brands.load?.value?.forEach(({ brand }) => { if (brand) names.add(brand); });
  }
  if (scope !== 'all' && scope !== 'unassigned') names.add(homeScopeLabel(scope));
  return [...names];
}

function BrandButtons({ names, scope, includeUnassigned, isPreparing, onChange }: {
  readonly names: string[]; readonly scope: BrandScope; readonly includeUnassigned: boolean; readonly isPreparing: boolean; readonly onChange: (value: BrandScope) => void;
}) {
  const group = useId();
  const choices: [BrandScope, string][] = [['all', '全部店铺'], ...names.map((name): [BrandScope, string] => [`brand:${name}`, name])];
  if (includeUnassigned) choices.push(['unassigned', meetingStoreLabels.unassigned]);
  return <div className="director-store-filters" style={surfaceStyle()}>
    <fieldset className="director-store-choices" disabled={isPreparing}>
      <legend>店铺范围</legend>
      {choices.map(([value, label]) => <label key={value}>
        <input type="radio" name={group} value={value} checked={value === scope} onChange={() => onChange(value)} />
        <span>{label}</span>
      </label>)}
    </fieldset>
    <ProcurementCutoff />
  </div>;
}

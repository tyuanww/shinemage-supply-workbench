import { ProcurementCutoff } from '../../shared/ui/procurement-cutoff.js';
import { Alert, Button, Flex, Skeleton } from 'antd';
import { DirectorBrandsSchema } from '@sw/contracts';
import { businessDay } from '@sw/domain';
import { useId, useMemo, useState } from 'react';
import { apiGetWithSignal } from '../../shared/api/client.js';
import { businessTimeZone } from '../../shared/business-time-zone.js';
import { surfaceStyle, WorkbenchPage } from '../../shared/ui/page.js';
import { meetingStoreLabels } from '../../features/reporting/index.js';
import { space } from '../../theme/tokens.js';
import { projectStyles } from './director-projects.styles.js';
import { DirectorWorkBoard } from './DirectorWorkBoard.js';
import { DirectorProjects } from './DirectorProjects.js';
import { initialHomeWork } from './home-location.js';
import { brandIndex, hasUnassignedWork, type BrandScope } from './project-register.js';
import { readDirectorSchedule, useDirectorRead, type DirectorRead } from './director-schedule-read.js';
import { useHomeWorkLocation } from './use-home-work-location.js';
import { useWorkRegister } from './use-work-register.js';

const readBrands = (signal: AbortSignal) => apiGetWithSignal({ path: '/api/v1/dashboard/director/brands', schema: DirectorBrandsSchema, signal });

export function DirectorHomePage() {
  const [today] = useState(() => businessDay(new Date().toISOString(), businessTimeZone()));
  const brands = useDirectorRead(readBrands);
  const schedule = useDirectorRead(readDirectorSchedule);
  const register = useWorkRegister(today);
  const memberships = useMemo(() => brandIndex(brands.load?.value ?? []), [brands.load]);
  const isBrandsReady = brands.load?.value !== undefined;
  const hasUnassigned = isBrandsReady && register.load?.kind === 'ready'
    ? hasUnassignedWork(register.load.rows, memberships) : undefined;
  const { location, changeLocation } = useHomeWorkLocation(hasUnassigned);
  const { scope } = location;
  const names = brandNames(brands.load?.value, schedule.load?.value?.brands);
  return <WorkbenchPage title="首页"><Flex vertical gap={space[3]}>
    <style>{projectStyles}</style>
    <BrandButtons names={names} scope={scope} includeUnassigned={hasUnassigned === true} onChange={(nextScope) => {
      if (nextScope !== scope) changeLocation({ ...initialHomeWork, scope: nextScope });
    }} />
    {brands.load?.error ? <Alert type="error" title="采购店铺归属暂未读出" action={<Button onClick={brands.retry}>重试</Button>} /> : null}
    <DirectorWorkBoard location={location} onLocationChange={changeLocation} today={today} memberships={memberships} brandsReady={isBrandsReady} register={register}>
      <HomeProjects state={schedule} scope={scope} today={today} />
    </DirectorWorkBoard>
  </Flex></WorkbenchPage>;
}

function HomeProjects({ state, scope, today }: {
  readonly state: DirectorRead<Awaited<ReturnType<typeof readDirectorSchedule>>>;
  readonly scope: BrandScope; readonly today: string;
}) {
  if (state.load === undefined) return <Skeleton active />;
  if (state.load.error !== undefined) return <Alert type="error" title="新品开发排期暂未读出" description={state.load.error}
    action={<Button onClick={state.retry}>重试</Button>} />;
  return <DirectorProjects key={scope} schedule={state.load.value} scope={scope} today={today} />;
}

function brandNames(members: Awaited<ReturnType<typeof readBrands>> | undefined, sources: readonly string[] | undefined) {
  const names = new Set([meetingStoreLabels.dafuyan, meetingStoreLabels.yiling, ...(sources ?? [])]);
  for (const row of members ?? []) if (row.brand) names.add(row.brand);
  return [...names];
}

function BrandButtons({ names, scope, includeUnassigned, onChange }: {
  readonly names: string[]; readonly scope: BrandScope; readonly includeUnassigned: boolean; readonly onChange: (value: BrandScope) => void;
}) {
  const group = useId();
  const choices: [BrandScope, string][] = [['all', '全部店铺'], ...names.map((name): [BrandScope, string] => [`brand:${name}`, name])];
  if (includeUnassigned) choices.push(['unassigned', meetingStoreLabels.unassigned]);
  return <div className="director-store-filters" style={surfaceStyle()}>
    <fieldset className="director-store-choices">
      <legend>店铺范围</legend>
      {choices.map(([value, label]) => <label key={value}>
        <input type="radio" name={group} value={value} checked={value === scope} onChange={() => onChange(value)} />
        <span>{label}</span>
      </label>)}
    </fieldset>
    <ProcurementCutoff />
  </div>;
}

import { Alert, Button, Card, Flex, Skeleton } from 'antd';
import type { DirectorProject } from '@sw/contracts';
import { useState } from 'react';
import { Link } from 'react-router';
import { space } from '../../theme/tokens.js';
import { homeRiskStore, homeScopeLabel } from './home-location.js';
import { projectsInScope, type BrandScope } from './project-register.js';
import { ProjectDetail, ProjectListContent } from './ProjectList.js';
import { readDirectorSchedule, useDirectorRead } from './director-schedule-read.js';

export function DirectorScheduleList({ scope }: { readonly scope: BrandScope }) {
  const { load, retry } = useDirectorRead(readDirectorSchedule);
  const [detail, setDetail] = useState<DirectorProject>();
  const store = homeRiskStore(scope);
  const registered = '/progress/development' + (store === 'dafuyan' || store === 'yiling' ? '?store=' + store : '');
  const title = '首页新品排期 · ' + homeScopeLabel(scope);
  return <Card size="small" title={<h2 style={{ margin: 0, font: 'inherit' }}>{title}</h2>}
    extra={<Link to={registered} style={{ display: 'inline-block', paddingBlock: space[1] }}>查看登记项目</Link>}>
    {load === undefined ? <Skeleton active /> : load.error !== undefined
      ? <Alert type="error" showIcon title="新品开发排期暂未读出" description={load.error} action={<Button onClick={retry}>重试</Button>} />
      : <Flex vertical gap={space[2]}>
        <ProjectListContent group={{ label: title, projects: projectsInScope(load.value.projects, scope) }} searchLabel="搜索新品项目" onProject={setDetail} />
        {detail === undefined ? null : <ProjectDetail project={detail} onClose={() => setDetail(undefined)} />}
      </Flex>}
  </Card>;
}

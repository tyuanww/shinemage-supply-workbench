import { Button } from 'antd';
import { ChevronRight, FolderKanban } from 'lucide-react';
import type { ReactNode } from 'react';
import { type ProductDevelopment } from '@sw/contracts';
import { type IssuePerson } from './issue-map-record.js';
import { PlanningDashboardRail, type DashboardEvent } from './planning-dashboard-rail.js';
import { isDevelopmentPlanInPeriod } from './product-development-gantt.js';
import { needsDevelopmentReply } from './product-development-forecast.js';
import type { DevelopmentPeriod, DevelopmentProjectView } from './product-development-model.js';
import { DevelopmentProjectLink } from './product-development-project-links.js';
import { DevelopmentProjectStageTag } from './product-development-progress.js';
import { projectStage } from './product-development-workflow.js';
import { storeLabels } from './store-query.js';

function projectActivity(project: DevelopmentProjectView['project'], names: ReadonlyMap<string, string>): DashboardEvent[] {
  const events: DashboardEvent[] = [{ id: project.id, title: project.title, detail: `${names.get(project.createdBy) ?? '创建人待核对'} · 创建项目`, date: project.createdAt }];
  const followUp = project.progress?.followUp;
  if (followUp) events.push({ id: `follow-up:${project.id}`, title: project.title,
    detail: `${names.get(followUp.updatedBy) ?? '项目负责人'} · 更新项目跟进`, date: followUp.updatedAt });
  return events;
}

export function DevelopmentDashboardRail({ projects, users, period, children }: {
  readonly projects: readonly DevelopmentProjectView[]; readonly users: ProductDevelopment['users']; readonly period: DevelopmentPeriod;
  readonly children: ReactNode;
}) {
  const visible = projects.map(({ project, nodes }) => ({ project, nodes: nodes.filter(({ node, placement }) =>
    isDevelopmentPlanInPeriod(node, period) || placement === 'carry' || needsDevelopmentReply(node)) }));
  const names = new Map(users.map(({ id, name }) => [id, name]));
  const people: IssuePerson[] = [];
  const events: DashboardEvent[] = [];
  for (const { project, nodes } of visible) {
    people.push({ id: project.productLeadUserId, name: project.productLeadName });
    events.push(...projectActivity(project, names));
    for (const { node } of nodes) {
      if (node.ownerUserId !== null) people.push({ id: node.ownerUserId, name: node.ownerName });
      const reply = node.latestReply;
      if (reply !== null) events.push({ id: reply.id, title: node.title, detail: `${reply.actorName ?? '采购'} · 记录采购回复`, date: reply.recordedAt });
      if (node.followUp) events.push({ id: node.id, title: node.title, detail: `${names.get(node.followUp.updatedBy) ?? '负责人'} · 更新跟进`, date: node.followUp.updatedAt });
    }
  }
  return <PlanningDashboardRail eventTitle="项目动态" statusTitle="开发节点状态" people={people}
    events={events.sort((a, b) => Date.parse(b.date) - Date.parse(a.date))}
    statuses={visible.flatMap(({ nodes }) => nodes.map(({ node }) => node.status))}>
    {children}
  </PlanningDashboardRail>;
}

export function DashboardProjects({ projects, projectPath, showList }: {
  readonly projects: readonly DevelopmentProjectView[];
  readonly projectPath: (id: string) => { readonly search: string };
  readonly showList: () => void;
}) {
  if (projects.length === 0) return null;
  return <section className="workbench-surface dashboard-records" aria-label="项目速览">
    <header><h3>项目速览 <small>{projects.length} 个匹配</small></h3>{projects.length > 4 && <Button type="link" onClick={showList}>查看全部匹配项目</Button>}</header>
    <ul className="dashboard-record-list">{projects.slice(0, 4).map(({ project, next }) =>
      <li key={project.id}>
        <DevelopmentProjectLink kind="card" id={project.id} title={project.title} to={projectPath(project.id)}
          describedBy={`development-project-preview:${project.id}`}>
          <FolderKanban size={16} aria-hidden="true" /><strong>{project.title}</strong><ChevronRight size={16} aria-hidden="true" />
        </DevelopmentProjectLink>
        <div className="dashboard-record-meta" id={`development-project-preview:${project.id}`}>
          <DevelopmentProjectStageTag stage={projectStage(project)} />
          <span>{storeLabels[project.store]} · {project.productLeadName ?? '负责人待核对'}</span>
          {next && <span>下一节点 {next.node.title} · <time dateTime={next.node.plannedEnd}>{next.node.plannedEnd}</time></span>}
        </div>
      </li>)}</ul>
  </section>;
}

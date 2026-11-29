import { FolderKanban } from 'lucide-react';
import * as Avatar from '@radix-ui/react-avatar';
import { Button, Card, Table, type TableColumnsType } from 'antd';
import type { ProductDevelopmentProject } from '@sw/contracts';
import type { LocalDate } from '@sw/domain';
import { useShellViewport } from '../../features/shell/index.js';
import type { DevelopmentProjectView } from './product-development-model.js';
import type { OpenDevelopmentNode } from './product-development-nodes.js';
import { DevelopmentCoordinationTag, DevelopmentProjectStageTag } from './product-development-progress.js';
import { DevelopmentProjectLink } from './product-development-project-links.js';
import { developmentProjectCoordination, projectStage } from './product-development-workflow.js';
import { storeLabels } from './store-query.js';

type ProjectListProps = {
  readonly projects: readonly DevelopmentProjectView[];
  readonly projectPath: (id: string) => { readonly search: string };
  readonly open: OpenDevelopmentNode;
  readonly today: LocalDate;
};

function projectIdentityKey({ title, store, productLeadUserId }: ProductDevelopmentProject): string {
  return JSON.stringify([title, store, productLeadUserId]);
}

export function DevelopmentProjectList({ projects, projectPath, open, today }: ProjectListProps) {
  const isPhone = useShellViewport().band === 'phone';
  const identityCounts = new Map<string, number>();
  for (const { project } of projects) {
    const key = projectIdentityKey(project);
    identityCounts.set(key, (identityCounts.get(key) ?? 0) + 1);
  }
  const identity = ({ project }: DevelopmentProjectView) => <ProjectIdentity project={project} to={projectPath(project.id)}
    showReference={(identityCounts.get(projectIdentityKey(project)) ?? 0) > 1} />;
  const columns: TableColumnsType<DevelopmentProjectView> = isPhone ? [{ title: '项目清单', rowScope: 'row', key: 'project',
    render: (_, row) => <div className="development-project-list-compact">
      {identity(row)}
      <ProjectLead project={row.project} withLabel />
      <ProjectStatus row={row} today={today} />
      <div className="development-project-list-secondary">{row.next === undefined ? null : <span>下一节点</span>}
        <NextMilestone row={row} open={open} />
      </div>
      <ProjectDates project={row.project} />
    </div>,
  }] : [
    { title: '项目及店铺', rowScope: 'row', key: 'project', width: '25%', render: (_, row) => identity(row) },
    { title: '项目负责人', key: 'lead', width: '15%', render: (_, { project }) => <ProjectLead project={project} /> },
    { title: '阶段与风险', key: 'status', width: '21%', render: (_, row) => <ProjectStatus row={row} today={today} /> },
    { title: '下一节点及计划到期', key: 'next', width: '21%', render: (_, row) => <NextMilestone row={row} open={open} /> },
    { title: '项目交期', key: 'dates', width: '18%', render: (_, { project }) => <ProjectDates project={project} /> },
  ];
  return <Card size="small" className="development-project-list" classNames={{ body: 'development-project-list-body' }}>
    <Table<DevelopmentProjectView> size="small" rowKey={({ project }) => project.id} tableLayout="fixed"
      dataSource={projects} columns={columns} pagination={false} />
  </Card>;
}

function ProjectIdentity({ project, to, showReference }: {
  readonly project: ProductDevelopmentProject;
  readonly to: ReturnType<ProjectListProps['projectPath']>;
  readonly showReference: boolean;
}) {
  const { id, title, store } = project;
  const storeId = `development-project-store:${id}`;
  const referenceId = `development-project-reference:${id}`;
  const describedBy = `${storeId} development-project-lead:${id}${showReference ? ` ${referenceId}` : ''}`;
  return <div className="development-project-identity">
    <span className="development-project-symbol" aria-hidden="true"><FolderKanban size={17} /></span>
    <div className="development-project-list-stack">
      <DevelopmentProjectLink id={id} title={title} to={to} describedBy={describedBy}>{title}</DevelopmentProjectLink>
      <span id={storeId} className="development-project-list-secondary">{storeLabels[store]}</span>
      {showReference ? <span id={referenceId} className="development-project-list-secondary">项目编号 {id}</span> : null}
    </div>
  </div>;
}

function ProjectLead({ project, withLabel = false }: { readonly project: ProductDevelopmentProject; readonly withLabel?: boolean }) {
  const { productLeadName } = project;
  return <div className="development-project-list-lead" id={`development-project-lead:${project.id}`}>
    {productLeadName === null ? null : <Avatar.Root className="development-project-list-avatar" aria-hidden="true">
      <Avatar.Fallback>{Array.from(productLeadName)[0]}</Avatar.Fallback>
    </Avatar.Root>}
    <span>{withLabel ? '项目负责人 ' : ''}{productLeadName ?? '待核对'}</span>
  </div>;
}

function ProjectStatus({ row, today }: { readonly row: DevelopmentProjectView; readonly today: LocalDate }) {
  const coordination = developmentProjectCoordination(row.project, today);
  return <div className="development-project-list-stack">
    <DevelopmentProjectStageTag stage={projectStage(row.project)} />
    {coordination === null ? null : <DevelopmentCoordinationTag item={coordination} />}
    {row.riskCount === 0 ? null : <span className="development-project-list-secondary">{row.riskCount} 个风险节点</span>}
  </div>;
}

function NextMilestone({ row: { project, next }, open }: { readonly row: DevelopmentProjectView; readonly open: OpenDevelopmentNode }) {
  if (next === undefined) return <span className="development-project-list-secondary">
    {project.nodes.length === 0 ? '项目暂无开发节点' : '所选周期无后续节点'}
  </span>;
  const { node } = next;
  const triggerId = `development-project-next:${project.id}:${node.id}`;
  return <div className="development-project-list-stack">
    <Button type="link" id={triggerId} aria-haspopup="dialog" className="development-node-open" autoInsertSpace={false}
      onClick={() => open({ kind: 'development', project, node }, triggerId)}>{node.title}</Button>
    <time className="development-project-list-secondary" dateTime={node.plannedEnd}>{node.plannedEnd}</time>
  </div>;
}

function ProjectDates({ project }: { readonly project: ProductDevelopmentProject }) {
  const { requirement, forecast } = project.progress ?? {};
  if (requirement === undefined && forecast === undefined) return <span className="development-project-list-secondary">项目交期未填写</span>;
  return <div className="development-project-list-stack development-project-list-secondary">
    {requirement === undefined ? null : <ProjectDate label="项目要求" date={requirement.date} />}
    {forecast === undefined ? null : <ProjectDate label="项目预计" date={forecast.date} />}
  </div>;
}

function ProjectDate({ label, date }: { readonly label: string; readonly date: LocalDate | undefined }) {
  return <span>{label} {date === undefined ? '待核对原表' : <time dateTime={date}>{date}</time>}</span>;
}

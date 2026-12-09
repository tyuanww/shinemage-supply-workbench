import type { ProcurementStore, ProductDevelopment } from '@sw/contracts';

export function developmentAudience(data: ProductDevelopment | null, { actorId, canOversee, canLeadProduct }: {
  readonly actorId: string | undefined; readonly canOversee: boolean; readonly canLeadProduct?: boolean;
}) {
  if (canOversee) return 'management';
  return actorId !== undefined && (canLeadProduct || data?.projects.some((project) => project.productLeadUserId === actorId)) ? 'mine' : 'shared';
}

export function scopedDevelopment(data: ProductDevelopment | null, { store, actorId }: {
  readonly store: ProcurementStore; readonly actorId: string | undefined;
}): ProductDevelopment | null {
  if (data === null || store === 'unassigned') return null;
  if (store === 'all' && actorId === undefined) return data;
  return { ...data, projects: data.projects.filter((project) =>
    (store === 'all' || project.store === store) && (actorId === undefined || project.productLeadUserId === actorId
      || project.canManage || project.nodes.some((node) => node.canReply))) };
}

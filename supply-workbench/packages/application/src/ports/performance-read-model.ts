import type { EntityId, KpiFollowUp, KpiInput } from '@sw/domain';
import type { PeriodQuery } from '../performance/views.js';

export type BatchLabel = {
  readonly seq: number;
  readonly poRaw: string | null;
  readonly nameRaw: string | null;
  readonly orderLineId: string | null;
};

/** 读模型只给事实。K1–K9 由用例调 D04，不在适配器里再算一遍。 */
export type PerformanceFacts = {
  readonly kpi: KpiInput;
  readonly supplierIds: readonly EntityId[];
  readonly buyerIds: readonly EntityId[];
  readonly followUps: readonly KpiFollowUp[];
  readonly partyNames: Readonly<Record<string, string>>;
  readonly buyerNames: Readonly<Record<string, string>>;
  readonly batchLabels: Readonly<Record<string, BatchLabel>>;
};

export type PerformanceView = 'metrics' | 'buyers' | 'suppliers';

export interface PerformanceReadModel {
  load(query: PeriodQuery, view: PerformanceView): Promise<PerformanceFacts>;
}

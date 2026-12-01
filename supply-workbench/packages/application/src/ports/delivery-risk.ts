import type { LocalDate, ProcurementStore } from '@sw/domain';
import type { Actor } from '../shared/actor.js';

export type DeliveryRiskReason = 'overdue' | 'late';
export type DeliveryRiskQuery = {
  readonly store: ProcurementStore;
  readonly page: number;
  readonly reason?: DeliveryRiskReason | undefined;
};

export type DeliveryRiskBatch = {
  readonly lineId: string;
  readonly batchId: string;
  readonly sequence: number;
  readonly po: string | null;
  readonly name: string | null;
  readonly buyer: string | null;
  readonly confirmed: LocalDate;
  readonly required: LocalDate | null;
  readonly reasons: readonly DeliveryRiskReason[];
  readonly unshipped: number | null;
  readonly inTransit: number | null;
  readonly received: number | null;
  readonly unit: string | null;
};

export type DeliveryRiskPage = {
  readonly asOf: LocalDate;
  readonly items: readonly DeliveryRiskBatch[];
  readonly page: { readonly page: number; readonly pageSize: number; readonly total: number };
};

export type ListDeliveryRisks = (query: DeliveryRiskQuery, actor: Actor) => Promise<DeliveryRiskPage>;
export type DeliveryRiskRead = DeliveryRiskQuery & { readonly asOf: LocalDate; readonly buyerId?: string };

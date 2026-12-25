import type { BatchFulfillment, BatchStatus, LocalDate, NoteStatus } from '@sw/domain';
import type { StuckQuery } from '../performance/views.js';

export type StuckScope = Pick<StuckQuery, 'lane' | 'supplierPartyId'>;

export type StuckCandidate = {
  readonly batchId: string;
  readonly status: BatchStatus;
  readonly daysInStage: number;
  readonly dateBuyerConfirmed: LocalDate | null;
  readonly buyerUserId: string | null;
  readonly inTransit: boolean;
  readonly factoryLinked: boolean;
  readonly factoryUnlinked: boolean;
  readonly exceptionOpen: boolean;
  readonly supplierAliasPending: boolean;
  readonly bomMissing: boolean;
};

export type StuckDetail = {
  readonly orderLineId: string;
  readonly seq: number;
  readonly poRaw: string | null;
  readonly nameRaw: string | null;
  readonly buyerName: string | null;
  readonly supplierPartyId: string | null;
  readonly supplierName: string | null;
  readonly receiverPartyId: string;
  readonly receiverName: string | null;
  readonly fulfillment: BatchFulfillment;
  readonly noteStatus: NoteStatus;
  readonly isLineCancelled: boolean;
};

export type StuckSnapshot = {
  readonly today: LocalDate;
  readonly batches: readonly StuckCandidate[];
  details(batchIds: readonly string[]): Promise<ReadonlyMap<string, StuckDetail>>;
};

export interface StuckReadModel {
  withStuckSnapshot<T>(scope: StuckScope, read: (snapshot: StuckSnapshot) => Promise<T>): Promise<T>;
}

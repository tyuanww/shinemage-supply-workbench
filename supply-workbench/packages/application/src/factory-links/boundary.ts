
import type { Clock } from '../ports/clock.js';
import type { UnitOfWork, UnitOfWorkStores } from '../ports/unit-of-work.js';
import type { Actor } from '../shared/actor.js';
import type { ListResult } from '../shared/page.js';
import type { NoInput } from '../shared/refs.js';
import type { FactoryDiagnosticPageQuery, FactoryLinkCounts, FactoryLinkQueries, LineFactoryLinkView, RelinkFactoryRowsResult, SetLineFactoryLinkInput, UnmatchedFactoryRowView } from './views.js';

type Write<Stores extends object> = { readonly uow: UnitOfWork<Stores>; readonly clock: Clock };
type FactoryLinkStore = Required<Pick<UnitOfWorkStores, 'factoryLinks'>>;
export type FactoryReportStores = Pick<UnitOfWorkStores, 'factoryReports'>;

export type SetLineFactoryLinkDeps = Write<FactoryLinkStore & Pick<UnitOfWorkStores, 'audit' | 'orderLines' | 'parties'>>;
export type SetLineFactoryLink = (input: SetLineFactoryLinkInput, actor: Actor) => Promise<LineFactoryLinkView>;
export type RelinkFactoryRowsStores = FactoryLinkStore & FactoryReportStores;
export type RelinkFactoryRowsDeps = Write<RelinkFactoryRowsStores> & { readonly links: FactoryLinkQueries };
export type RelinkFactoryRows = (input: { readonly limit?: number | undefined }, actor: Actor) => Promise<RelinkFactoryRowsResult>;
export type RelinkScheduleCellsDeps = { readonly uow: UnitOfWork<FactoryReportStores>; readonly links: FactoryLinkQueries };
export type RelinkScheduleCells = (input: NoInput, actor: Actor) => Promise<{ readonly scheduleCells: number; readonly linked: number; readonly unlinked: number; readonly ambiguous: number; readonly manual: number; readonly review: number }>;
export type GetLineFactoryLinkDeps = { readonly links: FactoryLinkQueries };
export type GetLineFactoryLink = (input: { readonly orderLineId: string }, actor: Actor) => Promise<LineFactoryLinkView | undefined>;
export type ListUnmatchedFactoryRowsDeps = { readonly links: FactoryLinkQueries };
export type UnmatchedFactoryRowsInput =
  | { readonly limit?: number | undefined }
  | FactoryDiagnosticPageQuery;
export type ListUnmatchedFactoryRows = (input: UnmatchedFactoryRowsInput, actor: Actor) => Promise<
  { readonly items: readonly UnmatchedFactoryRowView[] } | ListResult<UnmatchedFactoryRowView>
>;
export type GetFactoryLinkCountsDeps = { readonly links: FactoryLinkQueries };
export type GetFactoryLinkCounts = (input: NoInput, actor: Actor) => Promise<FactoryLinkCounts>;
export type BackfillSupplierPartiesDeps = Write<Pick<UnitOfWorkStores, 'purchaseOrders'>> & { readonly links: FactoryLinkQueries };
export type BackfillSupplierParties = (input: NoInput, actor: Actor) => Promise<{ readonly updated: number }>;

export type * from './views.js';
export type { FactoryRef } from './views.js';
export type { LineFactoryLinkRepository } from './repository.js';

import type { ImportBatch, ImportRow, LocalDate, OrderLine, OrderLineId } from '@sw/domain';

export type PoMasterPresenceRow = Pick<OrderLine, 'latestImportPresence' | 'missingInLatestImport'> & {
  readonly id: string;
  readonly source: { readonly factoryPartyId: string | null } | null;
};

export type ImportRowDecision = { readonly rowId: string } & (
  | { readonly action: 'skip'; readonly skipReason: string }
  | { readonly action: 'create'; readonly targetId: null }
  | { readonly action: 'update'; readonly targetId: OrderLineId }
);

export interface ImportBatchRepository {
  /** 找不到就抛 NotFoundError。 */
  get(id: string): Promise<ImportBatch>;
  /** 找不到返回 undefined。 */
  find(id: string): Promise<ImportBatch | undefined>;
  /** 插入或按 id 覆盖。事务由 UnitOfWork.run 负责。 */
  save(entity: ImportBatch): Promise<void>;
  /** 按 revision 条件更新。返回 false 表示版本已被其他请求推进。旧内存适配器可省略。 */
  saveConditional?(entity: ImportBatch, expectedRevision: number): Promise<boolean>;
  lockRevision(id: string, revision: number): Promise<boolean>;
  list(status?: ImportBatch['status']): Promise<readonly ImportBatch[]>;
  /** 当前成品快照指向的已应用总表行。旧适配器可省略。 */
  listCurrentPoMasterRows?(candidateKeys: readonly string[]): Promise<readonly { readonly candidateKey: string; readonly parsed: unknown }[]>;
  /** 已实际应用的总表批次。旧适配器可省略。 */
  listAppliedPoMasterBatches?(): Promise<readonly ImportBatch[]>;
  /** 采购来源订单行当前的在册状态和最近实际应用的采购总表来源。 */
  listPoMasterPresence?(): Promise<readonly PoMasterPresenceRow[]>;
  /** 同来源、同业务日、同指纹的任意已提交快照，包括已退休快照。 */
  findFactorySnapshotReplay?(batch: ImportBatch): Promise<ImportBatch | undefined>;
  /** 同日最近已提交版本，或阻止启用日期序列的无来源旧快照。 */
  findFactoryPeriodHead?(batch: ImportBatch, reportDay: LocalDate): Promise<ImportBatch | undefined>;
  /** 同来源的活动前序快照。旧格式仍按代工厂查找已提交记录。 */
  listFactorySnapshotPredecessors?(batch: ImportBatch): Promise<readonly ImportBatch[]>;
  /** 这一批的行。没有就返回空数组。 */
  listRows(batchId: string): Promise<readonly ImportRow[]>;
  applyRowDecisions(batchId: string, decisions: readonly ImportRowDecision[]): Promise<void>;
  /** 插入或按 id 覆盖一行。 */
  saveRow(row: ImportRow): Promise<void>;
  saveRows(rows: readonly ImportRow[]): Promise<void>;
}

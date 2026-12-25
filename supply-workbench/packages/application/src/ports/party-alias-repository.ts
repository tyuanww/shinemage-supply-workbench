import type { PartyAlias } from '@sw/domain';

export interface PartyAliasRepository {
  /** 找不到就抛 NotFoundError。 */
  get(id: string): Promise<PartyAlias>;
  lock(id: string): Promise<PartyAlias>;
  /** 找不到返回 undefined。 */
  find(id: string): Promise<PartyAlias | undefined>;
  listByNormNames(normNames: readonly string[]): Promise<readonly PartyAlias[]>;
  /** 插入或按 id 覆盖。事务由 UnitOfWork.run 负责。 */
  save(entity: PartyAlias): Promise<void>;
  /** 每个规范名写入一份累计值。采购提交锁须覆盖读取、累计和写入全过程。 */
  saveObservations(aliases: readonly PartyAlias[]): Promise<void>;
}

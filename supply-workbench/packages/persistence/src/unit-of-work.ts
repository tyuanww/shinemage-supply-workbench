import type { UnitOfWork } from '../../application/src/ports/unit-of-work.js';

export type RollbackJournal = { undo(action: () => void): void };
export type StoreBuilder<TStores extends object> = (tx: unknown, journal: RollbackJournal) => TStores;

type Transactional = {
  transaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T>;
};

export function createUnitOfWork<TStores extends object>(db: Transactional, builder: StoreBuilder<TStores>): UnitOfWork<TStores> {
  return {
    async run(fn) {
      const undos: Array<() => void> = [];
      const journal = { undo(action: () => void) { undos.push(action); } };
      try {
        return await db.transaction(async (tx) => fn(builder(tx, journal)));
      } catch (error) {
        undos.reverse().forEach((undo) => undo());
        throw error;
      }
    },
  };
}

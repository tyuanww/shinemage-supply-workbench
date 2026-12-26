import { createDb } from '../../packages/persistence/src/client.js';
import { migrate } from '../../packages/persistence/src/migrate.js';
import { factoryLinkQueries } from '../../packages/persistence/src/queries/factory-links/index.js';
import { ownerQueries } from '../../packages/persistence/src/queries/owner/index.js';
import { requireDatabase } from '../../packages/persistence/src/require-database.js';
import { createUnitOfWork } from '../../packages/persistence/src/unit-of-work.js';
import { repositoryStores } from '../persistence/repository-stores.js';

export type PgFixture = Awaited<ReturnType<typeof createPgFixture>>;

export async function createPgFixture(options?: { readonly procurement?: boolean; readonly url?: string }) {
  const handle = await createDb(options?.url === undefined ? { driver: 'pglite' } : { driver: 'pg', url: options.url });
  await migrate(handle.exec);
  const uow = createUnitOfWork(handle.db, (tx) => {
    const { procurement, ...stores } = repositoryStores(requireDatabase(tx));
    return options?.procurement ? { ...stores, procurement } : stores;
  });
  return { handle, uow };
}

export function queriesOf(fixture: PgFixture) {
  return {
    owners: ownerQueries(fixture.handle.db),
    links: factoryLinkQueries(fixture.handle.db),
  };
}

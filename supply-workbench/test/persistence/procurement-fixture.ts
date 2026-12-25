import { withFixture } from './factory-demand-generation-fixture.js';

export async function withProcurementFixture(
  mode: 'allowOtherImports' | 'excludeOtherImports',
  run: Parameters<typeof withFixture>[0],
) {
  await withFixture(async (fixture) => {
    await fixture.main.db.transaction(async (guard) => {
      if (mode === 'excludeOtherImports') {
        await guard.execute("select pg_advisory_xact_lock(hashtext('test:procurement-fixtures'))");
      } else {
        await guard.execute("select pg_advisory_xact_lock_shared(hashtext('test:procurement-fixtures'))");
      }
      await run(fixture);
    });
  });
}

import { sql } from 'drizzle-orm';
import { STORE_EVIDENCE } from './scope.js';
import type { AppDatabase } from '../../client.js';

export async function directorBrands(db: AppDatabase) {
  const result = await db.execute<{ lineId: string; brand: string | null }>(sql`
    with ${STORE_EVIDENCE}
    select finished_id as "lineId", brand from finished_stores
    union
    select material_line_id as "lineId", brand from scoped_edges where material_line_id is not null
  `);
  return result.rows;
}

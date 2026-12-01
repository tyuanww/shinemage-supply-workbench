import { isNull, or, sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import type { ProcurementStore } from '@sw/domain';

export type ScopedStore = Exclude<ProcurementStore, 'all'>;

// Stable material links accumulate across imports. Each observation names
// precisely the finished lines that its own worksheet row confirmed.
export const OBSERVED_EDGES = sql`
  observed_edges as (
    select edge.finished_id, o.material_line_id, o.import_batch_id, o.sheet_name, o.row_no, source.brand,
      case source.brand
        when '达肤妍' then 'dafuyan'
        when '译龄' then 'yiling'
      end as store
    from procurement_observations o
    join import_batches b on b.id = o.import_batch_id and b.status = 'committed' and b.template = 'po-master-v1'
    cross join lateral unnest(o.finished_line_ids) as edge(finished_id)
    cross join lateral (
      select case when btrim(o.sheet_name) like '%项目进度表'
        then nullif(btrim(regexp_replace(btrim(o.sheet_name), '项目进度表$', '')), '') end as brand
    ) source
  )
`;

export const STORE_EVIDENCE = sql`
  ${OBSERVED_EDGES},
  finished_stores as (
    select finished_id, case when count(distinct brand) = 1 then min(brand) end as brand,
      case when count(distinct brand) = 1 then min(store) end as store
    from observed_edges
    group by finished_id
  ),
  scoped_edges as (
    select edge.finished_id, edge.material_line_id, edge.import_batch_id, edge.sheet_name, edge.row_no,
      finished.brand, case when finished.brand is null then 'unassigned' else finished.store end as store
    from observed_edges edge
    join finished_stores finished using (finished_id)
    where finished.brand is null or edge.brand = finished.brand
  )
`;

function storeMembers(store: ScopedStore, hasMaterialScope: boolean): SQL {
  const assignedFinished = store === 'unassigned' ? sql`brand is not null` : sql`store = ${store}`;
  const finished = sql`select finished_id from finished_stores where ${assignedFinished}`;
  const assignedMaterial = store === 'unassigned' ? sql`store is distinct from 'unassigned'` : sql`store = ${store}`;
  const material = hasMaterialScope
    ? sql`union select material_line_id from scoped_edges where material_line_id is not null and ${assignedMaterial}`
    : sql.empty();
  return sql`with ${STORE_EVIDENCE} ${finished} ${material}`;
}

export function storeFilter(input: { readonly store: ProcurementStore | undefined; readonly line: SQLWrapper; readonly hasMaterialScope: boolean }): SQL | undefined {
  const { store, line, hasMaterialScope } = input;
  if (store === undefined || store === 'all') return undefined;
  const members = storeMembers(store, hasMaterialScope);
  if (store !== 'unassigned') return sql`${line} in (${members})`;
  const unassignedMaterial = hasMaterialScope
    ? sql`${line} in (with ${STORE_EVIDENCE} select material_line_id from scoped_edges where store = 'unassigned')`
    : undefined;
  return or(isNull(line), sql`${line} not in (${members})`, unassignedMaterial);
}

export function scopedEdgeExists(input: {
  readonly store: ScopedStore;
  readonly edgeCondition: SQL;
}): SQL {
  return sql`exists (with ${STORE_EVIDENCE} select 1 from scoped_edges where store = ${input.store} and ${input.edgeCondition})`;
}

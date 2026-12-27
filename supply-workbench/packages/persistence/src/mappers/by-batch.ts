export function byBatch<T extends { readonly batchId: string }>(rows: readonly T[]): ReadonlyMap<string, readonly T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const group = groups.get(row.batchId);
    if (group === undefined) groups.set(row.batchId, [row]);
    else group.push(row);
  }
  return groups;
}

const IMPORT_WRITE_CHUNK = 500;

export function* importWriteChunks<T extends { readonly id: string }>(rows: readonly T[]) {
  const byId = new Map<string, T>();
  for (const row of rows) byId.set(row.id, row);
  const unique = [...byId.values()];
  for (let index = 0; index < unique.length; index += IMPORT_WRITE_CHUNK) {
    yield unique.slice(index, index + IMPORT_WRITE_CHUNK);
  }
}

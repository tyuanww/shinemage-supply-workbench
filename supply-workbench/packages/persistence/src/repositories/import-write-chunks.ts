const IMPORT_WRITE_CHUNK = 500;

export function* importWriteChunks<T extends { readonly id: string }>(rows: readonly T[]) {
  const byId = new Map<string, T>();
  for (const row of rows) byId.set(row.id, row);
  yield* importInsertChunks([...byId.values()]);
}

export function* importInsertChunks<T>(rows: readonly T[]) {
  for (let index = 0; index < rows.length; index += IMPORT_WRITE_CHUNK) {
    yield rows.slice(index, index + IMPORT_WRITE_CHUNK);
  }
}

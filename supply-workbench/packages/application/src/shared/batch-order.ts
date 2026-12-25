type BatchRef = { readonly batchId: string };

export function byBatchId(left: BatchRef, right: BatchRef): number {
  if (left.batchId === right.batchId) return 0;
  return left.batchId < right.batchId ? -1 : 1;
}

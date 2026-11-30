import { ApiError } from '../../shared/api/client.js';

export type TabNotice = {
  readonly kind: 'success' | 'info' | 'error';
  readonly text: string;
};

export function isForbidden(error: unknown): boolean {
  return error instanceof ApiError && error.code === 'FORBIDDEN';
}

export function reviewConflictMessage(error: unknown): string | undefined {
  if (!(error instanceof ApiError) || error.code !== 'STATE_CONFLICT') return undefined;
  const { details } = error;
  if (typeof details !== 'object' || details === null || !('state' in details)) return undefined;
  if (details.state === 'factory_review_batch_replaced') return '这份厂报已有新快照，请从最新批次回执重新审核。';
  if (details.state === 'factory_review_row_changed') return '这条厂报的关联已变化，请重新核对待处理列表。';
  return undefined;
}

import { canTransitionWorkItem, type WorkItemStatus } from '../../../../domain/src/entities/work-items.js';
import { StateConflictError } from '../../shared/errors.js';

export function assertWorkItemTransition(from: WorkItemStatus, to: WorkItemStatus): void {
  if (canTransitionWorkItem(from, to)) return;
  throw new StateConflictError(`${from}->${to}`);
}

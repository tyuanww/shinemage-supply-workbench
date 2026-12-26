import { scopedProcurementDates } from '../../queries/plan/procurement-schedule.js';
import type { PlanStores, PlanUnitOfWork } from '../../../../application/src/ports/plan.js';
import type { AppDatabase } from '../../client.js';
import { requireDatabase } from '../../require-database.js';
import { auditRepository } from '../audit-log.js';
import { deliveryBatchRepository } from '../delivery-batches.js';
import { orderLineRepository } from '../order-lines.js';
import { workItemDependencyRepository, workItemEventRepository, workItemRepository } from './work-items.js';
import { createUnitOfWork } from '../../unit-of-work.js';

export function planUnitOfWork(db: AppDatabase): PlanUnitOfWork {
  return createUnitOfWork<PlanStores>(db, (raw) => {
    const tx = requireDatabase(raw);
    return {
      procurementDates: (query) => scopedProcurementDates(tx, query),
      workItems: workItemRepository(tx),
      workItemEvents: workItemEventRepository(tx),
      workItemDependencies: workItemDependencyRepository(tx),
      batches: deliveryBatchRepository(tx),
      orderLines: orderLineRepository(tx),
      audit: auditRepository(tx),
    };
  });
}

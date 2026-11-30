import type { UnitOfWorkStores } from '../ports/unit-of-work.js';

export type ImportWriteStores = Pick<UnitOfWorkStores, 'audit' | 'imports'>;
export type StartImportStores = ImportWriteStores & Pick<UnitOfWorkStores, 'batches' | 'bomLines' | 'orderLines' | 'parties' | 'ownerAssignments' | 'purchaseOrders'>;
export type CommitImportStores = StartImportStores & Pick<UnitOfWorkStores,
  | 'aliases'
  | 'codeLinks'
  | 'factoryLinks'
  | 'factoryReports'
  | 'itemCodes'
  | 'procurement'
  | 'productContacts'
  | 'productImages'
  | 'products'
>;

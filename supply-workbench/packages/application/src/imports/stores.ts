import type { UnitOfWorkStores } from '../ports/unit-of-work.js';

export type ImportWriteStores = Pick<UnitOfWorkStores, 'audit' | 'imports'>;
export type StartImportStores = ImportWriteStores & Pick<UnitOfWorkStores, 'batches' | 'orderLines' | 'parties'>;
export type CommitImportStores = StartImportStores & Pick<UnitOfWorkStores,
  | 'aliases'
  | 'bomLines'
  | 'codeLinks'
  | 'factoryLinks'
  | 'factoryReports'
  | 'itemCodes'
  | 'ownerAssignments'
  | 'procurement'
  | 'productContacts'
  | 'productImages'
  | 'products'
  | 'purchaseOrders'
>;

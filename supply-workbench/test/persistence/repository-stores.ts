import type { UnitOfWorkStores } from '../../packages/application/src/ports/unit-of-work.js';
import {
  aliasRepository, auditRepository, bomLineRepository, codeLinkRepository, deliveryBatchRepository,
  exceptionRepository, factoryReportRepository, followUpRepository, importBatchRepository, itemCodeRepository,
  itemNameRepository, itemRepository, lineFactoryLinkRepository, orderLineRepository, ownerAssignmentRepository,
  partyRepository, procurementRepository, productContactRepository, productImageRepository, productRepository,
  purchaseOrderRepository, settingsRepository, userRepository, weeklyReportRepository, type AppDatabase,
} from '../../packages/persistence/src/index.js';

export function repositoryStores(db: AppDatabase): Required<UnitOfWorkStores> {
  return {
    users: userRepository(db),
    settings: settingsRepository(db),
    parties: partyRepository(db),
    aliases: aliasRepository(db),
    items: itemRepository(db),
    itemCodes: itemCodeRepository(db),
    itemNames: itemNameRepository(db),
    codeLinks: codeLinkRepository(db),
    purchaseOrders: purchaseOrderRepository(db),
    orderLines: orderLineRepository(db),
    batches: deliveryBatchRepository(db),
    exceptions: exceptionRepository(db),
    followUps: followUpRepository(db),
    factoryReports: factoryReportRepository(db),
    imports: importBatchRepository(db),
    procurement: procurementRepository(db),
    products: productRepository(db),
    productImages: productImageRepository(db),
    productContacts: productContactRepository(db),
    bomLines: bomLineRepository(db),
    weeklyReports: weeklyReportRepository(db),
    audit: auditRepository(db),
    ownerAssignments: ownerAssignmentRepository(db),
    factoryLinks: lineFactoryLinkRepository(db),
  };
}

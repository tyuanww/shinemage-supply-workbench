import { generateBlankPoMasterTemplate, importCommitExecutors, templates, workbookReader } from '@sw/importers';
import {
  makeCommitImport,
  type CommitImportDeps,
  type CommitImportStores,
  makeDetectImportFile,
  makeDiscardImport,
  makeGetImportBatch,
  makeGetImportTemplate,
  makeGetProcurementPreview,
  makeIdempotentImportCommand,
  makeListImportBatches,
  makeListImportRows,
  makeSaveImportDecisions,
  makeStartImport,
} from '@sw/application';
import {
  aliasRepository,
  auditRepository,
  createUnitOfWork,
  deliveryBatchRepository,
  codeLinkRepository,
  factoryReportRepository,
  fileStore,
  importBatchRepository,
  procurementRepository,
  lineFactoryLinkRepository,
  ownerAssignmentRepository,
  itemCodeRepository,
  importQueries,
  orderLineRepository,
  partyRepository,
  productContactRepository,
  productImageRepository,
  productRepository,
  bomLineRepository,
  purchaseOrderRepository,
  requireDatabase,
  rememberStoredFile,
  claimCommand,
  importCommandUnitOfWork,
  releaseCommand,
  type AppDatabase,
} from '@sw/persistence';
import { systemClock } from '../system/clock.js';
import { systemIds } from '../system/ids.js';
import type { ImportApi } from '../http/imports/routes.js';
import { generateBlankTemplate } from '../../../../packages/importers/src/templates/factory-progress-v1/generate.js';
import { parseFactoryProgress } from '../../../../packages/importers/src/templates/factory-progress-v1/parse.js';
import { discardStaleImportsTrigger } from '../jobs/discard-stale-imports.js';
import { hmacCoverageAttestation } from '../import-coverage-attestation.js';
import { withImportWorkbookValidation } from '../import-workbook-validation.js';

export function register(): never {
  throw new Error('导入路由由 buildHttpApp 挂载');
}

export function importTriggers(run: () => Promise<void>) {
  return [discardStaleImportsTrigger(run)];
}

export function composeImports(input: { readonly db: AppDatabase; readonly uploadDir: string; readonly timeZone: string; readonly coverageAttestationSecret?: string; readonly coverageAttestationIssuers?: readonly string[] }): ImportApi {
  const clock = systemClock(input.timeZone);
  const ids = systemIds();
  const files = fileStore(input.uploadDir);
  const workbooks = workbookReader();
  const uow = createUnitOfWork(input.db, (tx) => stores(tx));
  const parse = { uow, clock, ids, files, workbooks, templates, ...(input.coverageAttestationSecret === undefined || input.coverageAttestationIssuers === undefined ? {} : { coverageAttestation: hmacCoverageAttestation(input.coverageAttestationSecret, input.coverageAttestationIssuers) }) };
  const queries = importQueries(input.db);
  const executors = withImportWorkbookValidation(importCommitExecutors, { files, workbooks, verify: files.verify, parse: parseFactoryProgress });
  const commands = importCommands({ db: input.db, clock, uow, executors });
  return {
    detect: (file, actor) => rememberDetected({ db: input.db, parse, clock, file, actor }),
    start: makeStartImport(parse),
    ...commands,
    get: makeGetImportBatch({ imports: queries }),
    procurementPreview: makeGetProcurementPreview({ imports: queries }),
    list: makeListImportBatches({ imports: queries }),
    rows: makeListImportRows({ imports: queries }),
    template: (actor) => makeGetImportTemplate({ generate: generateBlankTemplate, fileName: 'factory-progress-v1.xlsx' })({}, actor),
    poMasterTemplate: (actor) => makeGetImportTemplate({ generate: generateBlankPoMasterTemplate, fileName: 'po-master-v1.xlsx' })({}, actor),
  };
}

type MutationResult = { readonly importBatchId: string };
async function rememberDetected(input: {
  readonly db: AppDatabase;
  readonly parse: Parameters<typeof makeDetectImportFile>[0];
  readonly clock: ReturnType<typeof systemClock>;
  readonly file: Parameters<ImportApi['detect']>[0];
  readonly actor: Parameters<ImportApi['detect']>[1];
}) {
  const detected = await makeDetectImportFile(input.parse)(input.file, input.actor);
  await rememberStoredFile(input.db, { sha256: detected.fileId, originalName: input.file.fileName, size: input.file.bytes.byteLength, mime: input.file.mime, uploadedBy: input.actor.id, at: input.clock.now() });
  return detected;
}

type ImportCommandWiring = {
  readonly db: AppDatabase;
  readonly clock: ReturnType<typeof systemClock>;
  readonly uow: ReturnType<typeof createUnitOfWork<Required<CommitImportStores>>>;
  readonly executors: CommitImportDeps['executors'];
};

function importCommands(input: ImportCommandWiring): Pick<ImportApi, 'commit' | 'discard' | 'decide'> {
  const { db, clock, uow, executors } = input;
  const runMutation = makeIdempotentImportCommand({
    claim: (command) => claimCommand({ db, ...command, at: clock.now() }),
    release: (id) => releaseCommand(db, id),
  });

  function onBatch(route: 'commit' | 'discard', [resourceId, actor, meta = {}]: Parameters<ImportApi['commit']>): Promise<MutationResult> {
    return runMutation({ route, resourceId, actorId: actor.id, key: meta.idempotencyKey, payload: meta, run: (claimId) => {
      const deps = mutationWrite(input, { claimId, resourceId });
      const execute = route === 'commit'
        ? makeCommitImport({ ...deps, waitUow: uow, executors })
        : makeDiscardImport(deps);
      return execute({ importBatchId: resourceId, expectedRevision: meta.expectedRevision }, actor);
    } });
  }

  return {
    commit: (...args) => onBatch('commit', args),
    discard: (...args) => onBatch('discard', args),
    decide: (body, actor) => runMutation({
      route: 'decide', resourceId: body.importBatchId, actorId: actor.id, key: body.idempotencyKey, payload: body,
      run: (claimId) => makeSaveImportDecisions(mutationWrite(input, { claimId, resourceId: body.importBatchId }))({
        importBatchId: body.importBatchId, decisions: body.decisions, expectedRevision: body.expectedRevision,
      }, actor),
    }),
  };
}

function mutationWrite({ db, clock, uow }: ImportCommandWiring, { claimId, resourceId }: { readonly claimId?: string | undefined; readonly resourceId: string }) {
  return { clock, uow: importCommandUnitOfWork({ db, uow, stores, now: () => clock.now() }, { claimId, result: { importBatchId: resourceId } }) };
}

function stores(tx: unknown): Required<CommitImportStores> {
  const db = requireDatabase(tx);
  return {
    parties: partyRepository(db),
    aliases: aliasRepository(db),
    itemCodes: itemCodeRepository(db),
    codeLinks: codeLinkRepository(db),
    purchaseOrders: purchaseOrderRepository(db),
    orderLines: orderLineRepository(db),
    batches: deliveryBatchRepository(db),
    imports: importBatchRepository(db),
    procurement: procurementRepository(db),
    factoryReports: factoryReportRepository(db),
    products: productRepository(db),
    productImages: productImageRepository(db),
    productContacts: productContactRepository(db),
    bomLines: bomLineRepository(db),
    audit: auditRepository(db),
    ownerAssignments: ownerAssignmentRepository(db),
    factoryLinks: lineFactoryLinkRepository(db),
  };
}

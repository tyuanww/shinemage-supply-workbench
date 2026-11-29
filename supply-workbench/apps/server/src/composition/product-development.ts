import { makeProductDevelopment, makeProductDevelopmentRead } from '@sw/application';
import { DEVELOPMENT_WORKBOOK_MAX_BYTES, previewDevelopmentWorkbook } from '@sw/importers';
import { developmentWorkbookSource, fileStore, productDevelopmentQueries, productDevelopmentUnitOfWork, type AppDatabase } from '@sw/persistence';
import { makeDevelopmentWorkbooks } from '../development-workbooks.js';
import { systemClock } from '../system/clock.js';
import { systemIds } from '../system/ids.js';

export const developmentWorkbookMaxBytes = DEVELOPMENT_WORKBOOK_MAX_BYTES;

export type ProductDevelopmentApi = ReturnType<typeof makeProductDevelopment> & ReturnType<typeof makeProductDevelopmentRead> & {
  readonly workbooks: ReturnType<typeof makeDevelopmentWorkbooks>;
};

export function composeProductDevelopment({ db, timeZone, uploadDir, workbookSecret, clock = systemClock(timeZone) }: {
  readonly db: AppDatabase; readonly timeZone: string; readonly clock?: ReturnType<typeof systemClock>;
  readonly uploadDir: string; readonly workbookSecret: string;
}): ProductDevelopmentApi {
  const commands = makeProductDevelopment({ uow: productDevelopmentUnitOfWork(db), clock, ids: systemIds() });
  return {
    ...makeProductDevelopmentRead({ queries: productDevelopmentQueries(db), clock }),
    ...commands,
    workbooks: makeDevelopmentWorkbooks({
      files: fileStore(uploadDir),
      parseWorkbook: previewDevelopmentWorkbook,
      findSource: (input) => developmentWorkbookSource(db, input),
      workbookSecret,
      createProject: commands.createProject,
    }),
  };
}

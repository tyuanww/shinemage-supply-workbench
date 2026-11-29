import { makeProductDevelopment, makeProductDevelopmentRead } from '@sw/application';
import { productDevelopmentQueries, productDevelopmentUnitOfWork, type AppDatabase } from '@sw/persistence';
import { systemClock } from '../system/clock.js';
import { systemIds } from '../system/ids.js';
import { composeDevelopmentWorkbooks } from './development-workbooks.js';

export type ProductDevelopmentApi = ReturnType<typeof makeProductDevelopment> & ReturnType<typeof makeProductDevelopmentRead> & {
  readonly workbooks: ReturnType<typeof composeDevelopmentWorkbooks>;
};

export function composeProductDevelopment({ db, timeZone, uploadDir, workbookSecret, clock = systemClock(timeZone) }: {
  readonly db: AppDatabase; readonly timeZone: string; readonly clock?: ReturnType<typeof systemClock>;
  readonly uploadDir: string; readonly workbookSecret: string;
}): ProductDevelopmentApi {
  const commands = makeProductDevelopment({ uow: productDevelopmentUnitOfWork(db), clock, ids: systemIds() });
  return {
    ...makeProductDevelopmentRead({ queries: productDevelopmentQueries(db), clock }),
    ...commands,
    workbooks: composeDevelopmentWorkbooks({ db, uploadDir, workbookSecret, createProject: commands.createProject }),
  };
}

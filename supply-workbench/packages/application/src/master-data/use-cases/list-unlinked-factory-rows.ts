import type { ListUnlinkedFactoryRows, ListUnlinkedFactoryRowsDeps } from '../boundary.js';
import { authorize } from '../../shared/authorize.js';

export const makeListUnlinkedFactoryRows =
  (deps: ListUnlinkedFactoryRowsDeps): ListUnlinkedFactoryRows =>
  async (input, actor) => {
    if (input.importBatchId !== undefined) {
      authorize(actor, 'master.review');
      authorize(actor, 'imports.read');
    }
    return deps.master.listUnlinked(input);
  };

import type { ListAliases, ListAliasesDeps } from '../boundary.js';
import { authorize } from '../../shared/authorize.js';

export const makeListAliases =
  (deps: ListAliasesDeps): ListAliases =>
  async (input, actor) => {
    if (input.importBatchId !== undefined) {
      authorize(actor, 'master.review');
      authorize(actor, 'imports.read');
    }
    return deps.master.listAliases(input);
  };

import { FIRST_ROUND_EXCEL_TEMPLATES } from '@sw/domain';
import { authorize } from '../../shared/authorize.js';
import type { ListDataSources, ListDataSourcesDeps } from '../boundary.js';

export const makeListDataSources =
  (deps: ListDataSourcesDeps): ListDataSources =>
  async (_input, actor) => {
    authorize(actor, 'admin');
    const publications = await deps.latestPublications(FIRST_ROUND_EXCEL_TEMPLATES);
    return { sources: FIRST_ROUND_EXCEL_TEMPLATES.map((template) => ({
      template,
      lastPublication: publications.get(template) ?? null,
    })) };
  };

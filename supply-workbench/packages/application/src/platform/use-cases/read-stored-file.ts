import { can } from '@sw/domain';
import type { ReadStoredFile, ReadStoredFileDeps } from '../boundary.js';

export const makeReadStoredFile = (deps: ReadStoredFileDeps): ReadStoredFile => async (id, actor) => {
  if (can(actor, 'products.read') && await deps.hasProductImage(id)) return deps.files.read(id);
  if (can(actor, 'reports.read') && await deps.hasWeeklyReport(id)) return deps.files.read(id);
  if (can(actor, 'data.read') && await deps.hasDeliveryNote(id)) return deps.files.read(id);
  return undefined;
};

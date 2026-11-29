import { makeCommitImport as applicationCommitImport, type CommitImportDeps } from '../../packages/application/src/imports/index.js';
import { importCommitExecutors } from '../../packages/importers/src/registry.js';

export function makeCommitImport(deps: Omit<CommitImportDeps, 'executors'>) {
  return applicationCommitImport({ ...deps, executors: importCommitExecutors });
}

import { createHash } from 'node:crypto';
import type { CommitImportDeps, StartImportDeps } from '@sw/application';
import { ValidationFailedError } from '@sw/application/errors';
import type { ImportBatch } from '@sw/domain';
import { parseFactoryProgress } from '../../../../packages/importers/src/templates/factory-progress-v1/parse.js';

type Executors = CommitImportDeps['executors'];
type FileAccess = Pick<StartImportDeps, 'files' | 'workbooks'>;

export function withFactoryWorkbookValidation(executors: Executors, fileAccess: FileAccess): Executors {
  return executors.map((executor) => executor.template !== 'factory-progress-v1' ? executor : {
    ...executor,
    async run(ctx) {
      await validateLegacyWorkbook({ batch: ctx.batch, ...fileAccess });
      return executor.run(ctx);
    },
  });
}

async function validateLegacyWorkbook({ batch, files, workbooks }: FileAccess & { readonly batch: ImportBatch }): Promise<void> {
  if (hasValidatedStructure(batch.fileMeta)) return;
  const bytes = await files.read(batch.fileId);
  if (bytes === undefined || createHash('sha256').update(bytes).digest('hex') !== batch.fileId) throw reuploadRequired();
  const book = await workbooks.read(bytes, 'factory-progress-v1.xlsx').catch(() => { throw reuploadRequired(); });
  const parsed = parseFactoryProgress(book, { factoryPartyId: batch.factoryPartyId, uploadedAt: batch.createdAt });
  if (parsed.requiredSheetIssues.length > 0) throw reuploadRequired();
}

function hasValidatedStructure(fileMeta: unknown): boolean {
  return typeof fileMeta === 'object' && fileMeta !== null
    && 'factoryRequiredSheetsValidated' in fileMeta && fileMeta.factoryRequiredSheetsValidated === true;
}

function reuploadRequired(): ValidationFailedError {
  return new ValidationFailedError('无法验证旧厂报的必需工作表及表头，请重新上传文件。', { reason: 'factory_workbook_unverified' });
}

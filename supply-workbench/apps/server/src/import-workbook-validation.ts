import type { CommitImportDeps, StartImportDeps, WorkbookLike } from '@sw/application';
import { ValidationFailedError } from '@sw/application/errors';
import type { ImportBatch } from '@sw/domain';
import type { FactoryProgressParsed, ImportParseContext } from '../../../packages/application/src/ports/parsed-rows.js';

type Executors = CommitImportDeps['executors'];
type WorkbookValidation = Pick<StartImportDeps, 'files' | 'workbooks'> & {
  readonly verify: (fileId: string) => Promise<boolean>;
  readonly parse: (book: WorkbookLike, context: ImportParseContext) => Pick<FactoryProgressParsed, 'requiredSheetIssues'>;
};

export function withImportWorkbookValidation(executors: Executors, validation: WorkbookValidation): Executors {
  return executors.map((executor) => ({
    ...executor,
    async run(ctx) {
      if (!hasVerifiedOriginal(ctx.batch)) {
        throw new ValidationFailedError('这份旧预览缺少原件校验记录，请重新上传并核对预览。', { reason: 'import_workbook_preview_unverified' });
      }
      if (ctx.batch.template === 'factory-progress-v1' && !hasValidatedStructure(ctx.batch.fileMeta)) {
        await validateLegacyWorkbook({ batch: ctx.batch, ...validation });
      } else if (!await validation.verify(ctx.batch.fileId)) {
        throw new ValidationFailedError('原始文件缺失或校验不一致，请重新上传同一份原文件再提交。', { reason: 'import_workbook_unverified' });
      }
      return executor.run(ctx);
    },
  }));
}

async function validateLegacyWorkbook({ batch, files, workbooks, parse }: Omit<WorkbookValidation, 'verify'> & { readonly batch: ImportBatch }): Promise<void> {
  const bytes = await files.read(batch.fileId);
  if (bytes === undefined) throw reuploadRequired();
  const book = await workbooks.read(bytes, 'factory-progress-v1.xlsx').catch(() => { throw reuploadRequired(); });
  const parsed = parse(book, { factoryPartyId: batch.factoryPartyId, uploadedAt: batch.createdAt });
  if (parsed.requiredSheetIssues.length > 0) throw reuploadRequired();
}

function hasVerifiedOriginal({ fileId, fileMeta }: ImportBatch): boolean {
  return typeof fileMeta === 'object' && fileMeta !== null
    && 'verifiedWorkbookSha256' in fileMeta && fileMeta.verifiedWorkbookSha256 === fileId;
}

function hasValidatedStructure(fileMeta: unknown): boolean {
  return typeof fileMeta === 'object' && fileMeta !== null
    && 'factoryRequiredSheetsValidated' in fileMeta && fileMeta.factoryRequiredSheetsValidated === true;
}

function reuploadRequired(): ValidationFailedError {
  return new ValidationFailedError('无法验证旧厂报的必需工作表及表头，请重新上传文件。', { reason: 'factory_workbook_unverified' });
}

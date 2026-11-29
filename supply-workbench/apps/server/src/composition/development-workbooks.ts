import { createHmac, hash, timingSafeEqual } from 'node:crypto';
import { can, type makeProductDevelopment } from '@sw/application';
import { ForbiddenError, NotFoundError, StateConflictError, ValidationFailedError } from '@sw/application/errors';
import { CreateDevelopmentProjectSchema, type ConfirmDevelopmentWorkbookSchema, type DevelopmentWorkbookCandidate, type DevelopmentWorkbookEvidence, type DevelopmentWorkbookPreview } from '@sw/contracts';
import { DEVELOPMENT_WORKBOOK_MAX_BYTES, previewDevelopmentWorkbook } from '@sw/importers';
import { developmentWorkbookSource, fileStore, type AppDatabase } from '@sw/persistence';
import type { output } from 'zod';

type Confirmation = output<typeof ConfirmDevelopmentWorkbookSchema>;
type WorkbookUpload = Parameters<typeof previewDevelopmentWorkbook>[0];
type ProofInput = Pick<Confirmation, 'store' | 'fileName' | 'fileId'>;
type CreateProject = ReturnType<typeof makeProductDevelopment>['createProject'];
type Actor = Parameters<CreateProject>[1];
type DevelopmentWorkbooks = {
  preview(input: WorkbookUpload, actor: Actor): Promise<DevelopmentWorkbookPreview>;
  confirm(input: Confirmation, actor: Actor): ReturnType<CreateProject>;
  original(projectId: string, actor: Actor): Promise<{ readonly bytes: Uint8Array; readonly fileName: string }>;
};

export const developmentWorkbookMime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export const developmentWorkbookMaxBytes = DEVELOPMENT_WORKBOOK_MAX_BYTES;

export function composeDevelopmentWorkbooks({ db, uploadDir, workbookSecret, createProject }: {
  readonly db: AppDatabase;
  readonly uploadDir: string;
  readonly workbookSecret: string;
  readonly createProject: CreateProject;
}): DevelopmentWorkbooks {
  const files = fileStore(uploadDir);
  const proofFor = ({ store, fileName, fileId }: ProofInput, actor: Actor) => createHmac('sha256', workbookSecret)
    .update(JSON.stringify(['development-workbook-v1', actor.id, store, fileName, fileId])).digest('hex');

  return {
    async preview(input: WorkbookUpload, actor: Actor) {
      requireWorkbookPermission(actor);
      const preview = previewDevelopmentWorkbook(input);
      const { sha256: fileId } = await files.put({ bytes: input.bytes, originalName: input.fileName, mime: developmentWorkbookMime });
      return { ...preview, artifact: { fileId, proof: proofFor({ ...input, fileId }, actor) } };
    },
    async confirm(input: Confirmation, actor: Actor) {
      requireWorkbookPermission(actor);
      if (!timingSafeEqual(Buffer.from(input.proof, 'hex'), Buffer.from(proofFor(input, actor), 'hex'))) {
        throw new ForbiddenError('product-development.workbook-preview');
      }
      const bytes = await files.read(input.fileId);
      if (bytes === undefined || hash('sha256', bytes, 'hex') !== input.fileId) throw new StateConflictError('development_workbook_original_missing');
      const { candidates } = previewDevelopmentWorkbook({ store: input.store, fileName: input.fileName, bytes });
      const candidate = candidates.find(({ id }) => id === input.candidateId);
      if (candidate === undefined) throw new ValidationFailedError('请在原工作簿中选择一行');
      if (candidate.conflicts.length > 0 && !input.acknowledgedConflicts) throw new ValidationFailedError('请先核对原表冲突');
      return createProject(projectOf(candidate, input), actor);
    },
    async original(projectId: string, actor: Actor) {
      requireWorkbookPermission(actor);
      const source = await developmentWorkbookSource(db, { projectId, uploaderId: actor.id });
      if (source?.fileId === undefined) throw new NotFoundError('新品工作簿原件');
      const bytes = await files.read(source.fileId);
      if (bytes === undefined || hash('sha256', bytes, 'hex') !== source.fileId) throw new NotFoundError('新品工作簿原件');
      return { bytes, fileName: source.fileName };
    },
  };
}

function projectOf(candidate: DevelopmentWorkbookCandidate, input: Confirmation) {
  const currentNote = textOf(candidate.currentNote);
  const contacts = textOf(candidate.contacts);
  const requirement = dateOf(candidate.required);
  const forecast = dateOf(candidate.forecast);
  const checked = CreateDevelopmentProjectSchema.safeParse({
    id: input.candidateId, store: candidate.store, title: candidate.title, productLeadUserId: input.productLeadUserId,
    progress: {
      confirmedStage: input.confirmedStage,
      ...(currentNote === undefined ? {} : { currentNote }),
      ...(contacts === undefined ? {} : { contacts }),
      ...(requirement === undefined ? {} : { requirement }),
      ...(forecast === undefined ? {} : { forecast }),
      source: {
        fileName: input.fileName, sheet: candidate.source.sheet, row: candidate.source.row,
        cells: candidate.evidence.map(({ cell, label, rawValue, displayText, formula }) => ({
          address: cell, label, raw: String(rawValue ?? ''),
          ...(displayText === String(rawValue ?? '') ? {} : { display: displayText }),
          ...(formula === undefined ? {} : { formula }),
        })),
      },
    },
  });
  const progress = checked.success ? checked.data.progress : undefined;
  if (!checked.success || progress?.source === undefined) throw new ValidationFailedError('这一行超出可保存的内容范围，请调整原表后重试');
  return { ...checked.data, progress: { ...progress, source: { ...progress.source, fileId: input.fileId } } };
}

function requireWorkbookPermission(actor: Actor): void {
  if (!can(actor, 'products.maintain')) throw new ForbiddenError('products.maintain');
}

function textOf(entry: DevelopmentWorkbookEvidence | null): string | undefined {
  return entry?.displayText.trim() ? entry.displayText : undefined;
}

function dateOf(entry: DevelopmentWorkbookEvidence | null) {
  const raw = textOf(entry);
  return raw === undefined ? undefined : { raw, ...(entry?.date === undefined ? {} : { date: entry.date }) };
}

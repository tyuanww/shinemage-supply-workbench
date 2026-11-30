import { ApiError, apiErrorMessage } from '../../shared/api/client.js';
import { bomCommitFailureText } from './BomImportPreview.js';

export type CommitFailure = { readonly kind: 'failed' | 'expired'; readonly message: string };

export const factoryPartialPublicationText = '这份工厂周报只涵盖部分范围，无法提交。请上传完整周报。';

const factoryPreviewConflicts = new Map([
  ['factory_snapshot_preview_changed', '这家工厂的生效周报已更新。请重新上传文件并核对差异。'],
  ['factory_snapshot_preview_required', '这份旧预览缺少核对依据。请重新上传工厂周报。'],
  ['factory_report_day_required', '这家工厂已按报表业务日发布。请核对并提供有业务日声明的周报。'],
  ['factory_report_day_baseline_required', '这家工厂的既有周报缺少已核对的业务日。请先核对基线。'],
  ['factory_report_period_revision_required', '该业务日已有已接收的周报。请确认同期修订权限和原批次。'],
  ['factory_report_revision_changed', '修订指向的厂报已变化或不属于本期。请核对该期最新批次并重新取得批准。'],
  ['factory_report_revision_no_change', '原件与被替代批次一致。可从原批次回查。'],
]);

const commitConflicts = new Map([
  ['ARRIVAL_CONFIRM_DATE_CHANGED', '工作台确认日已变更。请重新导出并核对后再提交。'],
  ['ARRIVAL_BATCH_RECEIVER_CHANGED', '该批次的收货方已变更。请重新导出并核对后再提交。'],
  ['ARRIVAL_BATCH_IDENTITY_CHANGED', '批次 ID 与订单行或批次序号不符。请重新导出并核对后再提交。'],
  ['ARRIVAL_BATCH_NOT_EDITABLE', '该批次已关闭或取消。请重新导出并核对。'],
  ['ARRIVAL_BATCH_NOT_FOUND', '要货批次已不存在。请重新导出并核对。'],
  ['po_master_preview', '成品来源已被另一批更新。请重新上传文件并核对后再提交。'],
  ['candidate_key', '候选键已被另一批提交占用。请重新比对后再提交。'],
  ['factory_partial_publication_unsupported', factoryPartialPublicationText],
]);

export function commitFailure(error: unknown): CommitFailure | undefined {
  const details = error instanceof ApiError ? error.details : undefined;
  const reason = detailCode(details, 'reason');
  if (reason === 'import_workbook_preview_unverified') {
    return { kind: 'expired', message: '这份旧预览缺少原件校验记录。请重新上传并核对预览。' };
  }
  if (reason === 'import_workbook_unverified') {
    return { kind: 'failed', message: '原始文件缺失或校验不一致。请重新上传同一份原文件，再确认导入。' };
  }
  const state = detailCode(details, 'state');
  const expired = state === undefined ? undefined : factoryPreviewConflicts.get(state);
  if (expired !== undefined) return { kind: 'expired', message: expired };
  const conflict = state === undefined ? undefined : commitConflicts.get(state);
  const message = conflict ?? bomCommitFailureText(state) ?? apiErrorMessage(error);
  return message === undefined ? undefined : { kind: 'failed', message };
}

function detailCode(details: unknown, field: 'state' | 'reason'): string | undefined {
  if (typeof details !== 'object' || details === null) return undefined;
  const value: unknown = Reflect.get(details, field);
  return typeof value === 'string' ? value : undefined;
}

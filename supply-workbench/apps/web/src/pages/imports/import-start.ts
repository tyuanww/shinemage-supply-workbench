import { ImportBatchSummarySchema, type DetectResponse } from '@sw/contracts';
import type { TemplateId } from '@sw/domain';
import { templateNeedsFactory } from '../../features/imports/index.js';
import { ApiError, apiErrorMessage, apiSend } from '../../shared/api/client.js';

export async function startImportPreview(input: {
  readonly detected: DetectResponse;
  readonly template: TemplateId;
  readonly factoryPartyId: string;
  readonly factoryAttestation: string;
  readonly navigate: (path: string) => void;
  readonly setError: (value: string) => void;
}) {
  const shouldSendFactory = templateNeedsFactory(input.template) && input.factoryPartyId !== '';
  const attestation = shouldSendFactory ? input.factoryAttestation.trim() : '';
  try {
    const created = await apiSend({
      path: '/api/v1/imports',
      method: 'POST',
      ...(attestation === '' ? {} : { headers: { 'x-import-coverage-attestation': attestation } }),
      body: {
        fileId: input.detected.fileId,
        template: input.template,
        ...(shouldSendFactory ? { factoryPartyId: input.factoryPartyId } : {}),
      },
      schema: ImportBatchSummarySchema,
    });
    input.navigate(`/imports/${created.id}`);
  } catch (error) {
    input.setError(factoryAttestationError(error, attestation) ?? importErrorMessage(error, '解析没有开始。请确认模板和代工厂后再试。'));
  }
}

function factoryAttestationError(error: unknown, attestation: string): string | undefined {
  if (attestation === '' || !(error instanceof ApiError) || error.code !== 'VALIDATION_FAILED') return undefined;
  const { details } = error;
  return typeof details === 'object' && details !== null && 'field' in details && details.field === 'coverage'
    ? '厂报签发声明未通过核验。请核对文件、代工厂和有效期，或联系签发人重新获取。'
    : undefined;
}

export function importErrorMessage(error: unknown, fallback: string): string {
  if (!(error instanceof ApiError)) return '网络或服务异常，请稍后重试。';
  const { details } = error;
  if (error.code === 'VALIDATION_FAILED' && typeof details === 'object' && details !== null && 'reason' in details && details.reason === 'file_unreadable') {
    return '无法解析文件。请更换文件，或从原系统重新导出 XLSX 后再上传。';
  }
  return apiErrorMessage(error) ?? fallback;
}

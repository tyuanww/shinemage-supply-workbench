import { createHmac, randomUUID } from 'node:crypto';
import { importSourceKey, type FactoryReportRevision } from '@sw/domain';
import { expect } from 'vitest';
import { SHEETS } from '../../../../packages/importers/src/templates/factory-progress-v1/spec/index.js';
import { write } from '../../../../packages/report-renderers/src/xlsx/writer.js';
import type { procurementImportClient } from './procurement-import.js';

export type FactoryImportClient = Awaited<ReturnType<typeof procurementImportClient>>;
export type WorkbookFault = 'missing-stock' | 'invalid-stock-header';
export const coverageAttestation = { secret: 'isolated-factory-coverage-test-secret', issuers: ['synthetic-test'] };

export function signCoverage({ fileId, template, factoryPartyId, day, revision }: {
  readonly fileId: string; readonly template: string; readonly factoryPartyId: string | null; readonly day?: string; readonly revision?: FactoryReportRevision;
}): string {
  const value = Buffer.from(JSON.stringify({
    attestationId: randomUUID(), template, factoryPartyId, sourceKey: importSourceKey({ template, factoryPartyId }),
    coverage: day === undefined ? 'partial' : 'full_snapshot', payloadSha256: fileId, issuer: coverageAttestation.issuers[0],
    ...(day === undefined ? {} : { factoryReportDay: day }),
    ...(revision === undefined ? {} : { factoryRevision: revision }),
    issuedAt: new Date(Date.now() - 60_000).toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
  })).toString('base64url');
  return value + '.' + createHmac('sha256', coverageAttestation.secret).update(value).digest('base64url');
}

export async function detect(api: FactoryImportClient, bytes: Uint8Array): Promise<string> {
  const boundary = '----sw-factory-structure';
  const detected = await api.app.inject({
    method: 'POST', url: '/api/v1/imports/detect',
    headers: { cookie: api.cookie, 'content-type': `multipart/form-data; boundary=${boundary}` },
    payload: Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="factory.xlsx"\r\nContent-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet\r\n\r\n`),
      bytes, Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
  });
  expect(detected.statusCode, detected.body).toBe(200);
  return detected.json<{ readonly fileId: string }>().fileId;
}

export function startFile(api: FactoryImportClient, { coverageAttestationToken, ...payload }: {
  readonly fileId: string; readonly template: string; readonly factoryPartyId?: string; readonly coverageAttestationToken?: string;
}) {
  return api.app.inject({
    method: 'POST', url: '/api/v1/imports', payload,
    headers: { cookie: api.cookie, ...(coverageAttestationToken === undefined ? {} : { 'x-import-coverage-attestation': coverageAttestationToken }) },
  });
}

export function factoryWorkbook(delivered: number, fault?: WorkbookFault): Uint8Array {
  const sheets = [SHEETS.inTransit, SHEETS.shipment];
  if (fault !== 'missing-stock') sheets.push(SHEETS.stock);
  return write({ sheets: sheets.map((sheet) => ({
    name: sheet.title,
    rows: [
      sheet === SHEETS.stock && fault === 'invalid-stock-header' ? ['订单号'] : sheet.columns.map((column) => column.name),
      ...(sheet === SHEETS.inTransit ? [['PO20260920000001', '合成商品', '', '6975853662700', '2026-09-20', 100, delivered, 0, 100 - delivered, '否', '70007018']] : []),
    ],
  })) });
}

import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { coverageIssuers } from '../apps/server/src/config.js';
import { issueCoverageAttestation } from '../apps/server/src/import-coverage-attestation.js';
import { FactoryAttestationApprovalSchema } from '../packages/contracts/src/factory-attestation-approval.js';
import { factorySourceKey } from '../packages/domain/src/imports.js';

const validityMs = 15 * 60_000;

async function main(args: readonly string[]) {
  const [approvalFile, workbookFile] = args;
  if (args.length !== 2 || approvalFile === undefined || workbookFile === undefined) {
    throw new Error('用法：issue-factory-report-attestation.ts <已签收审批 JSON> <厂报 XLSX>');
  }
  const secret = process.env.IMPORT_COVERAGE_HMAC_SECRET;
  if (secret === undefined || secret.length < 32) throw new Error('IMPORT_COVERAGE_HMAC_SECRET 至少 32 个字符');
  const approvedIssuers = coverageIssuers(process.env.IMPORT_COVERAGE_ALLOWED_ISSUERS);
  const { factoryRevision, ...approval } = await readApproval(approvalFile);
  if (!approvedIssuers.includes(approval.issuer)) throw new Error('签发人未列入当前环境的批准名单');
  await confirmWorkbook(workbookFile, approval.payloadSha256);
  const issued = Date.now();
  const token = issueCoverageAttestation({
    ...approval,
    template: 'factory-progress-v1',
    coverage: 'full_snapshot',
    sourceKey: factorySourceKey(approval.factoryPartyId),
    issuedAt: new Date(issued).toISOString(),
    expiresAt: new Date(issued + validityMs).toISOString(),
    ...(factoryRevision === undefined ? {} : { factoryRevision }),
  }, secret);
  process.stdout.write(token + '\n');
}

async function readApproval(file: string) {
  const parsed = FactoryAttestationApprovalSchema.safeParse(parseApprovalJson(await readFile(file, 'utf8')));
  if (!parsed.success) throw new Error(`审批文件字段不合规：${parsed.error.issues.map(issue => issue.path.join('.') || '根对象').join('、')}`);
  return parsed.data;
}

function parseApprovalJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('审批文件不是有效的 JSON');
  }
}

async function confirmWorkbook(file: string, expectedSha256: string): Promise<void> {
  if (!file.toLowerCase().endsWith('.xlsx')) throw new Error('仅支持完整厂报 XLSX 原件');
  const digest = createHash('sha256');
  for await (const block of createReadStream(file)) digest.update(block);
  if (digest.digest('hex') !== expectedSha256) throw new Error('厂报原件 SHA-256 与审批记录不一致');
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  process.stderr.write((error instanceof Error ? error.message : '厂报声明签发失败') + '\n');
  process.exitCode = 1;
}

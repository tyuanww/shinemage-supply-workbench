import { ProofPeriodSchema, pullProofPages } from './procurement-api-proof.ts';

const [endpoint, journal, expected] = process.argv.slice(2);
if (endpoint === undefined || journal === undefined || expected === undefined) throw new Error('缺少合成对账参数');
await pullProofPages({ endpoint: new URL(endpoint), journal, expected: ProofPeriodSchema.parse(JSON.parse(expected)), timeoutMs: 10_000 });

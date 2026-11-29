import { pullProofPages } from './procurement-api-proof.ts';

const [endpoint, journal, expected] = process.argv.slice(2);
await pullProofPages({ endpoint: new URL(endpoint), journal, expected: JSON.parse(expected), timeoutMs: 10_000 });

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createDb } from '../../packages/persistence/src/client.js';
import { fileStore } from '../../packages/persistence/src/files/local-disk.js';
import { MIGRATIONS, migrate } from '../../packages/persistence/src/migrate.js';

const LEGACY = '0035_product_version_workbook_receipt';
const workbook = await readFile(new URL('../../fixtures/synthetic/po-master-procurement.xlsx', import.meta.url));
// A 16 × 12 synthetic grayscale note image.
const note = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAMCAAAAABOjGJdAAAAGUlEQVR4nGNgwAD/UQBWARTlNFNBUAANAAAY5meZa65F+wAAAABJRU5ErkJggg==',
  'base64',
);
const samples = [
  { label: 'workbook', originalName: 'po-master-procurement.xlsx', bytes: workbook, mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
  { label: 'note', originalName: 'recovery-note.png', bytes: note, mime: 'image/png' },
  { label: 'orphan', originalName: 'unreferenced.txt', bytes: Buffer.from('synthetic published file without a database reference\n'), mime: 'text/plain' },
];

const [action, root, databaseUrl] = process.argv.slice(2);
assert(root, 'Missing uploads directory');
const files = fileStore(root);

if (action === 'prepare') {
  await migrateLegacy(databaseUrl);
  for (const { label, ...sample } of samples) {
    const stored = await files.put(sample);
    console.log(`${label}\t${stored.sha256}\t${stored.size}`);
  }
  const staging = path.join(root, '.file-store-pending');
  assert.deepEqual(await readdir(staging), [], 'File store left a temporary upload after publishing');
  await writeFile(path.join(staging, 'recovery-pending'), 'synthetic interrupted upload\n', { flag: 'wx' });
} else if (action === 'read') {
  for (const sample of samples) {
    const digest = createHash('sha256').update(sample.bytes).digest('hex');
    assert.deepEqual(await files.read(digest), new Uint8Array(sample.bytes), `${sample.label} bytes changed`);
    console.log(`fileStore.read ${sample.label} sha256=${digest} bytes=${sample.bytes.length}`);
  }
} else {
  throw new Error(`Unknown recovery fixture action: ${action}`);
}

async function migrateLegacy(url: string | undefined): Promise<void> {
  assert(url, 'Missing isolated PostgreSQL connection');
  const historical = MIGRATIONS.filter(({ id }) => id <= LEGACY);
  assert.equal(historical.at(-1)?.id, LEGACY);
  const handle = await createDb({ driver: 'pg', url });
  try {
    await migrate(handle, historical);
  } finally {
    await handle.close();
  }
}

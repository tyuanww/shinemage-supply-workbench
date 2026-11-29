import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { link, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { FileStore } from '../../../application/src/ports/file-store.js';

const SHA256 = /^[a-f0-9]{64}$/;
type LocalFileStore = FileStore & { readonly verify: (sha256: string) => Promise<boolean> };

export function fileStore(root: string): LocalFileStore {
  const directory = path.resolve(root);
  const pendingDirectory = path.join(directory, '.file-store-pending');
  const storedPath = (sha256: string) => path.join(directory, sha256.slice(0, 2), sha256);
  return {
    async put(input) {
      const sha256 = createHash('sha256').update(input.bytes).digest('hex');
      const stored = storedPath(sha256);
      await mkdir(path.dirname(stored), { recursive: true });
      await mkdir(pendingDirectory, { recursive: true });
      const pending = path.join(pendingDirectory, randomUUID());
      try {
        await writeFile(pending, input.bytes, { flag: 'wx', mode: 0o600 });
        await publish({ pending, stored, sha256 });
      } finally {
        await rm(pending, { force: true });
      }
      return { sha256, originalName: input.originalName, size: input.bytes.byteLength, mime: input.mime };
    },
    async read(sha256) {
      if (!SHA256.test(sha256)) return undefined;
      try {
        const bytes = await readFile(storedPath(sha256));
        return createHash('sha256').update(bytes).digest('hex') === sha256 ? new Uint8Array(bytes) : undefined;
      } catch (error) {
        if (hasCode(error, 'ENOENT')) return undefined;
        throw error;
      }
    },
    async verify(sha256) {
      return SHA256.test(sha256) && await matchesFile(storedPath(sha256), sha256);
    },
  };
}

async function publish({ pending, stored, sha256 }: {
  readonly pending: string;
  readonly stored: string;
  readonly sha256: string;
}): Promise<void> {
  try {
    await link(pending, stored);
  } catch (error) {
    if (!hasCode(error, 'EEXIST')) throw error;
    if (!await matchesFile(stored, sha256)) await rename(pending, stored);
  }
}

async function matchesFile(pathname: string, sha256: string): Promise<boolean> {
  const digest = createHash('sha256');
  try {
    for await (const chunk of createReadStream(pathname)) digest.update(chunk);
  } catch (error) {
    if (hasCode(error, 'ENOENT')) return false;
    throw error;
  }
  return digest.digest('hex') === sha256;
}

function hasCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code;
}

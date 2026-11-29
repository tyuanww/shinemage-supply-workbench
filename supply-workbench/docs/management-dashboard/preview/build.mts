import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const app = fileURLToPath(new URL('../../../apps/web/', import.meta.url));
const requireWeb = createRequire(join(app, 'package.json'));
const { build } = await import(pathToFileURL(requireWeb.resolve('vite')).href);
const source = join(app, 'src/pages/dashboard/StuckPanel.tsx');
const baseline = '16eb4d2:supply-workbench/apps/web/src/pages/dashboard/StuckPanel.tsx';
const patch = fileURLToPath(new URL('./layout.patch', import.meta.url));
const work = mkdtempSync(join(tmpdir(), 'management-layout-'));
try {
  const staged = join(work, 'StuckPanel.tsx');
  const original = join(work, 'baseline.tsx');
  writeFileSync(original, execFileSync('git', ['show', baseline], { cwd: app }));
  execFileSync('patch', ['-s', '-o', staged, original, patch]);
  const prototype = readFileSync(staged, 'utf8');
  await build({
    root: app,
    plugins: [{
      name: 'management-layout-preview',
      enforce: 'pre',
      transform(_code: string, id: string) {
        if (id === source) return prototype;
      },
    }],
    build: { outDir: fileURLToPath(new URL('../../../../local-data/management-preview/prototype-web', import.meta.url)), emptyOutDir: true },
  });
} finally {
  rmSync(work, { recursive: true, force: true });
}

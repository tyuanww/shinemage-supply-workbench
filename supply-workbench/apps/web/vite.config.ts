import { gzipSync } from 'node:zlib';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const MIN_GZIP_BYTES = 1024;

function gzipAssets(): Plugin {
  return {
    name: 'gzip-assets',
    apply: 'build',
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        for (const output of Object.values(bundle)) {
          if (!/^assets\/[^/]+-[\w-]{8}\.(?:js|css)$/u.test(output.fileName)) continue;
          const source = output.type === 'chunk' ? output.code : output.source;
          if (Buffer.byteLength(source) < MIN_GZIP_BYTES) continue;
          this.emitFile({
            type: 'asset',
            fileName: `${output.fileName}.gz`,
            source: gzipSync(source),
          });
        }
      },
    },
  };
}

export default defineConfig({
  plugins: [react(), gzipAssets()],
  build: {
    outDir: 'dist/app',
    emptyOutDir: true,
    reportCompressedSize: false,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'startup', tags: ['$initial'], priority: 1 },
            { name: 'workbench', test: /[\\/]src[\\/]app[\\/]routes\.tsx$/u },
          ],
        },
      },
    },
  },
  server: { port: 5173 },
});

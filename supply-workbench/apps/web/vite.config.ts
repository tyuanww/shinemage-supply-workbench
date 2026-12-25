import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  build: {
    outDir: 'dist/app',
    emptyOutDir: true,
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

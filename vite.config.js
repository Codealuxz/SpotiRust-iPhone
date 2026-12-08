import { defineConfig } from 'vite';

export default defineConfig({
  build: { target: 'safari16', outDir: 'dist', emptyOutDir: true },
});

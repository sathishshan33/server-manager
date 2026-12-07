import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm'],
  platform: 'node',
  target: 'node20',
  outDir: 'dist',
  outExtension: () => ({ js: '.mjs' }),
  clean: true,
  sourcemap: false,
  splitting: false,
  bundle: true,
  // Bundle zod and @server-manager/shared into a single root-deployable file
  // so /opt/server-manager-ufw/index.mjs needs zero node_modules at runtime.
  noExternal: [/.*/],
});

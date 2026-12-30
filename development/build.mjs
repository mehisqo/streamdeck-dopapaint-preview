import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

execFileSync('pwsh.exe', ['-NoProfile', '-NonInteractive', '-File',
  fileURLToPath(new URL('./build-paint-icons.ps1', import.meta.url))], { stdio: 'inherit' });

await build({
  entryPoints: ['src/plugin.ts'], bundle: true, platform: 'node', format: 'esm',
  target: 'node24', outfile: 'local.dopamemo.dopapaint.sdPlugin/bin/plugin.js',
  // ws contains CommonJS code that loads Node built-ins at runtime.
  banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' },
});

await build({
  entryPoints: ['src/catalog.mjs'], bundle: true, platform: 'browser', format: 'iife',
  globalName: 'DopaLayoutCatalog', target: 'chrome140',
  outfile: 'local.dopamemo.dopapaint.sdPlugin/ui/layout-catalog.js',
});

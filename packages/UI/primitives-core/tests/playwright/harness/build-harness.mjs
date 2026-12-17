import { build } from 'esbuild';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, '..', '..', '..');

async function bundleHarness(entryFileName, outFileName) {
  const outfile = resolve(here, 'dist', outFileName);
  await build({
    entryPoints: [resolve(here, entryFileName)],
    outfile,
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: ['es2022'],
    jsx: 'automatic',
    sourcemap: false,
    absWorkingDir: pkgRoot,
    define: {
      'process.env.NODE_ENV': '"production"',
    },
  });
  return outfile;
}

export async function buildG6HarnessBundle() {
  return bundleHarness('app.tsx', 'harness.bundle.js');
}

export async function buildFocusHarnessBundle() {
  return bundleHarness('focus-app.tsx', 'focus-harness.bundle.js');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await buildG6HarnessBundle();
}

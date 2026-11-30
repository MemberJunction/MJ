import { build } from 'esbuild';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, '..', '..', '..');

export async function buildG6HarnessBundle() {
  const outfile = resolve(here, 'dist', 'harness.bundle.js');
  await build({
    entryPoints: [resolve(here, 'app.tsx')],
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

if (import.meta.url === `file://${process.argv[1]}`) {
  await buildG6HarnessBundle();
}

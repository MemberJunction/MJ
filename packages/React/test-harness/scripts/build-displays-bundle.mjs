import { build } from 'esbuild';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, '..');
const entryJs = resolve(__dirname, 'displays-bundle-entry.ts');
const entryCss = resolve(__dirname, 'displays-bundle.css');
const distDir = resolve(pkgRoot, 'dist');

async function main() {
  const sharedJsOptions = {
    entryPoints: [entryJs],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: ['es2022'],
    mainFields: ['browser', 'module', 'main'],
    conditions: ['browser', 'import', 'default'],
    logLevel: 'warning',
  };

  await Promise.all([
    build({
      ...sharedJsOptions,
      outfile: resolve(distDir, 'displays-runtime.dev.bundle.js'),
      minify: false,
      define: {
        'process.env.NODE_ENV': '"development"',
      },
    }),
    build({
      ...sharedJsOptions,
      outfile: resolve(distDir, 'displays-runtime.prod.bundle.js'),
      minify: true,
      define: {
        'process.env.NODE_ENV': '"production"',
      },
    }),
    build({
      entryPoints: [entryCss],
      bundle: true,
      minify: false,
      outfile: resolve(distDir, 'displays-runtime.css'),
      external: ['/assets/*'],
      loader: {
        '.png': 'dataurl',
        '.svg': 'dataurl',
        '.woff': 'dataurl',
        '.woff2': 'dataurl',
      },
      logLevel: 'warning',
    }),
  ]);
}

main().catch((err) => {
  console.error('[build-displays-bundle] Failed:', err);
  process.exit(1);
});

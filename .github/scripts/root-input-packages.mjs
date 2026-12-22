#!/usr/bin/env node
/**
 * Finds the packages whose tests read a changed file that lies outside the package, so a PR run
 * tests them too.
 *
 * Turbo's `...[base]` filter selects packages by the files inside them. A test that reads repo-root
 * data such as `metadata/` is not selected when only that data changes, so the PR passes and `next`
 * fails after the merge (#8076 edited prompt templates that an ai-agents test compares with code).
 *
 * Those packages already declare the data as `$TURBO_ROOT$/...` test inputs in their turbo.json,
 * which check-turbo-root-inputs.mjs enforces. This script matches the changed files against them.
 *
 * Usage: git diff --name-only <base> HEAD | node .github/scripts/root-input-packages.mjs
 * Prints one `--filter=<package>` per line, or nothing.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readPackageTurbo } from './check-turbo-root-inputs.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'coverage', 'src']);

/** `**` crosses directories and `*` does not, as in turbo inputs. */
export function globToRegExp(glob) {
   const pattern = glob
      .split('**')
      .map(part => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replaceAll('*', '[^/]*'))
      .join('.*');
   return new RegExp(`^${pattern}$`);
}

/** Every package under `dir` that declares repo-root test inputs. */
export function packagesWithRootInputs(dir = join(REPO_ROOT, 'packages'), found = []) {
   if (existsSync(join(dir, 'package.json'))) {
      const turbo = readPackageTurbo(dir);
      if (turbo?.parseError) throw new Error(`${join(dir, 'turbo.json')}: ${turbo.parseError}`);
      if (turbo?.declared.size) {
         found.push({ name: JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).name, inputs: [...turbo.declared] });
      }
   }
   for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory() && !entry.name.startsWith('.') && !SKIP_DIRS.has(entry.name)) {
         packagesWithRootInputs(join(dir, entry.name), found);
      }
   }
   return found;
}

/** The names of the packages that declare any of the changed files as a test input. */
export function packagesReading(changedFiles, packages) {
   return packages
      .filter(({ inputs }) => inputs.map(globToRegExp).some(glob => changedFiles.some(file => glob.test(file))))
      .map(({ name }) => name)
      .sort();
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
   const changedFiles = readFileSync(0, 'utf8').split('\n').filter(Boolean);
   for (const name of packagesReading(changedFiles, packagesWithRootInputs())) console.log(`--filter=${name}`);
}

#!/usr/bin/env node
/**
 * Regenerates the committed class-registration manifests that a filtered PR build can affect, so
 * the freshness and browser-leakage gates in test.yml have something to compare on a PR.
 *
 * The full-suite path regenerates every manifest in the root `postbuild`. A filtered PR run calls
 * `turbo run build` directly and never reaches it, so both gates used to be skipped on PRs and a
 * stale manifest only failed after it had merged (#8062).
 *
 * A manifest changes when something its owning package depends on changes, or when the generator
 * does. Turbo's `...[base]` filter selects dependents, so the owner is in scope in the first case,
 * and building the owner builds everything the generator reads. Not every owner depends on the
 * generator, so a change to it runs the full suite instead (see "Determine test scope" in
 * test.yml). When no owner is in scope, there is nothing to check and nothing is built.
 *
 * Usage: node .github/scripts/regenerate-manifests-in-scope.mjs '--filter=...[<base sha>] --filter=<package>'
 * Writes `regenerated=true|false` to $GITHUB_OUTPUT.
 */

import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/**
 * Owning package -> root script, in the order `scripts/run-class-manifests.mjs` runs them.
 * They stay serial: each one may rewrite its package.json while the next walks the same tree.
 * `mj:manifest:explorer` also writes the committed `lazy-feature-config.ts`.
 */
export const MANIFEST_SCRIPTS = [
   ['@memberjunction/server-bootstrap', 'mj:manifest:server-bootstrap'],
   ['@memberjunction/server-bootstrap-lite', 'mj:manifest:server-bootstrap-lite'],
   ['@memberjunction/ng-bootstrap', 'mj:manifest:ng-bootstrap'],
   ['@memberjunction/ng-bootstrap-lite', 'mj:manifest:ng-bootstrap-lite'],
   ['mj_explorer', 'mj:manifest:explorer'],
];

/** The manifest scripts whose owning package is in scope. */
export function scriptsInScope(packages) {
   const scope = new Set(packages);
   return MANIFEST_SCRIPTS.filter(([owner]) => scope.has(owner)).map(([, script]) => script);
}

/** The in-scope package names from `turbo run --dry=json` output. */
export function packagesFromDryRun(stdout) {
   const start = stdout.indexOf('{');
   const parsed = start < 0 ? null : JSON.parse(stdout.slice(start));
   if (!Array.isArray(parsed?.packages)) {
      throw new Error('turbo --dry=json reported no package list');
   }
   return parsed.packages;
}

function run(command, args, options = {}) {
   const result = spawnSync(command, args, { stdio: 'inherit', ...options });
   if (result.error) throw result.error;
   if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed (${result.signal ?? result.status})`);
   return result;
}

function main(turboFilter = '') {
   const filters = turboFilter.split(/\s+/).filter(Boolean);
   if (filters.length === 0 || !filters.every(filter => filter.startsWith('--filter='))) {
      throw new Error('Expected the turbo filters for this PR, for example --filter=...[<base sha>]');
   }
   const dryRun = run('npx', ['turbo', 'run', 'build', ...filters, '--dry=json'], {
      stdio: ['ignore', 'pipe', 'inherit'],
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
   });
   const scripts = scriptsInScope(packagesFromDryRun(dryRun.stdout));
   if (scripts.length > 0) {
      // The scripts run the workspace CLI, which none of the manifest packages depends on.
      run('npx', ['turbo', 'run', 'build', '--log-order=stream', '--filter=@memberjunction/cli']);
      for (const script of scripts) run('pnpm', ['run', script]);
   } else {
      console.log('No package that owns a class-registration manifest is in scope.');
   }
   if (process.env.GITHUB_OUTPUT) {
      appendFileSync(process.env.GITHUB_OUTPUT, `regenerated=${scripts.length > 0}\n`);
   }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
   try {
      main(process.argv[2]);
   } catch (error) {
      console.error(`::error::Could not regenerate the class-registration manifests: ${error.message}`);
      process.exitCode = 1;
   }
}

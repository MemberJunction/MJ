import { readdirSync, readFileSync, statSync, existsSync } from 'fs';
import { join } from 'path';

/**
 * Vitest workspace package discovery helper for MemberJunction monorepo.
 * Automatically discovers all packages with vitest.config.ts by reading the
 * workspace package globs directly from `pnpm-workspace.yaml` so this list
 * cannot drift when new subsystems are added.
 *
 * Note: Vitest 4 removed `defineWorkspace` in favor of `test.projects` in the
 * root `vitest.config.ts` (which is used by `npm run test:coverage` and the
 * nightly coverage job). Exporting the plain array keeps this file importable
 * under Vitest 4 without runtime errors.
 */

function readWorkspacePackageGlobs(): string[] {
  if (!existsSync('pnpm-workspace.yaml')) return [];
  const lines = readFileSync('pnpm-workspace.yaml', 'utf8').split(/\r?\n/);
  const globs: string[] = [];
  let inPackages = false;
  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    if (/^packages:\s*$/.test(line)) {
      inPackages = true;
      continue;
    }
    if (inPackages && /^\S/.test(line) && line.length > 0) break;
    if (!inPackages) continue;
    const match = /^\s*-\s+(?:'([^']*)'|"([^"]*)"|([^\s#][^#]*?))\s*(?:#.*)?$/.exec(line);
    const value = match?.[1] ?? match?.[2] ?? match?.[3];
    if (value && !value.startsWith('!')) {
      globs.push(value.replace(/^\.\//, '').replace(/\/+$/, ''));
    }
  }
  return globs;
}

function findPackagesWithTests(): string[] {
  const found = new Set<string>();

  for (const glob of readWorkspacePackageGlobs()) {
    if (glob.endsWith('/*')) {
      const searchPath = glob.slice(0, -2);
      if (!existsSync(searchPath)) continue;
      for (const dir of readdirSync(searchPath)) {
        const packagePath = join(searchPath, dir);
        try {
          if (statSync(packagePath).isDirectory() && existsSync(join(packagePath, 'vitest.config.ts'))) {
            found.add(packagePath);
          }
        } catch {
          // Skip directories we can't read
        }
      }
    } else if (!glob.includes('*') && existsSync(join(glob, 'vitest.config.ts'))) {
      found.add(glob);
    }
  }

  return [...found].sort();
}

const packages = findPackagesWithTests();

console.log(`Found ${packages.length} packages with Vitest configs`);

export default packages;

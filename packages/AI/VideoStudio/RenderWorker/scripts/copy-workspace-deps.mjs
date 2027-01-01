/**
 * Copies built workspace dependencies of `@memberjunction/video-studio-render-worker` and their
 * lockfile-resolved transitive runtime dependencies into the deployed `/app/node_modules` tree
 * after `pnpm deploy --prod --legacy` (which leaves relative symlinks back to `/build/packages/*`).
 */
import fs from 'node:fs';
import path from 'node:path';

const buildRoot = process.argv[2] ?? '/build';
const appRoot = process.argv[3] ?? '/app';
const appNodeModules = path.join(appRoot, 'node_modules');

const workspacePackages = [
  ['@memberjunction/financial-math', path.join(buildRoot, 'packages/FinancialMath')],
  ['@memberjunction/markdown-core', path.join(buildRoot, 'packages/MarkdownCore')],
  ['@memberjunction/ui-primitives-core', path.join(buildRoot, 'packages/UI/primitives-core')],
  ['@memberjunction/diagram-core', path.join(buildRoot, 'packages/UI/diagram-core')],
  ['@memberjunction/workflow-studio-core', path.join(buildRoot, 'packages/UI/workflow-studio-core')],
  ['@memberjunction/artifacts-core', path.join(buildRoot, 'packages/UI/artifacts-core')],
  ['@memberjunction/video-studio-core', path.join(buildRoot, 'packages/AI/VideoStudio/Core')],
];

function findInstalledDepDir(fromDir, depName) {
  let current = fromDir;
  while (true) {
    const candidate = path.join(current, 'node_modules', ...depName.split('/'));
    if (fs.existsSync(path.join(candidate, 'package.json'))) {
      return fs.realpathSync(candidate);
    }
    const parent = path.dirname(current);
    if (parent === current) {
      throw new Error(`Could not resolve runtime dependency "${depName}" from "${fromDir}"`);
    }
    current = parent;
  }
}

const visited = new Set();
const queue = [];

for (const [pkgName, srcDir] of workspacePackages) {
  const destDir = path.join(appNodeModules, ...pkgName.split('/'));
  fs.rmSync(destDir, { recursive: true, force: true });
  fs.mkdirSync(destDir, { recursive: true });
  fs.cpSync(path.join(srcDir, 'package.json'), path.join(destDir, 'package.json'));
  fs.cpSync(path.join(srcDir, 'dist'), path.join(destDir, 'dist'), { recursive: true });
  visited.add(pkgName);
  queue.push(srcDir);
}

while (queue.length > 0) {
  const pkgDir = queue.shift();
  const pkgJsonPath = path.join(pkgDir, 'package.json');
  if (!fs.existsSync(pkgJsonPath)) {
    continue;
  }
  const pkgJson = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
  const runtimeDeps = Object.keys(pkgJson.dependencies ?? {});
  for (const depName of runtimeDeps) {
    if (visited.has(depName)) {
      continue;
    }
    const resolvedDir = findInstalledDepDir(pkgDir, depName);
    const destDir = path.join(appNodeModules, ...depName.split('/'));
    if (!fs.existsSync(destDir)) {
      fs.mkdirSync(path.dirname(destDir), { recursive: true });
      fs.cpSync(resolvedDir, destDir, { recursive: true, dereference: true });
    }
    visited.add(depName);
    queue.push(resolvedDir);
  }
}

console.log(`Copied ${workspacePackages.length} workspace packages and ${visited.size - workspacePackages.length} transitive runtime deps into ${appNodeModules}`);

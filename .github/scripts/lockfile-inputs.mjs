// A nonzero exit makes both frozen-install jobs expand their checkout before running pnpm.
// Keep this intentionally narrower than pnpm. Never try to evaluate a hook or resolve a
// local dependency here. The full checkout is the fallback for unfamiliar configurations.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

function expand(reason) {
    console.log(`Using the full checkout for lockfile validation (${reason}).`);
    process.exit(1);
}

// Accept only the simple workspace layout used here. In particular, no custom pnpmfile,
// patchedDependencies, includes, or workspace roots outside packages/.
let section;
for (const line of readFileSync('pnpm-workspace.yaml', 'utf8').split(/\r?\n/)) {
    if (/^(?:#.*|(?:linkWorkspacePackages|enablePrePostScripts): (?:true|false)|minimumReleaseAge: \d+)$/.test(line) || !line) continue;
    if (/^(?:minimumReleaseAgeExclude|onlyBuiltDependencies|packages):$/.test(line)) {
        section = line.slice(0, -1);
        continue;
    }
    if (section === 'packages' ? /^  - 'packages\/[\w/*-]+'$/.test(line) : /^  - (?:'[@\w./*-]+'|[\w.-]+)$/.test(line)) continue;
    expand('workspace configuration');
}

if (section !== 'packages') expand('workspace roots');

const local = /^(?:file:|link:|\.{1,2}\/|~?\/)|\.(?:tgz|tar|tar\.gz)$/;
const vendor = /^file:vendor\/[^/]+\.tgz$/;
function checkManifest(path) {
    const manifest = JSON.parse(readFileSync(path, 'utf8'));
    if (Object.keys(manifest.scripts ?? {}).some(name => /^(?:pnpm:devPreinstall|(?:pre|post)?(?:install|prepare))$/.test(name))) {
        expand('lifecycle scripts');
    }
    const config = manifest.pnpm ?? {};
    if (Object.keys(config).some(key => !['overrides', 'patchedDependencies', 'peerDependencyRules'].includes(key))) {
        expand('pnpm settings');
    }
    for (const patch of Object.values(config.patchedDependencies ?? {})) {
        if (path !== 'package.json' || !/^patches\/[^/]+\.patch$/.test(patch)) expand('external patch');
    }
    for (const group of [manifest.dependencies, manifest.devDependencies, manifest.peerDependencies, manifest.optionalDependencies, config.overrides]) {
        for (const spec of Object.values(group ?? {})) {
            if (/^https?:\/\//.test(spec)) continue;
            if (local.test(spec) && !(path === 'package.json' && vendor.test(spec))) expand('local dependency');
        }
    }
}

const tree = execFileSync('git', ['ls-tree', '-rz', 'HEAD'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
for (const entry of tree.split('\0').filter(Boolean)) {
    const path = entry.slice(entry.indexOf('\t') + 1);
    if (!entry.startsWith('100') || /(^|\/)(?:\.pnpmfile\..*|package\.json5|package\.yaml)$/.test(path)) expand('hook, link or alternate manifest');
    const project = path.startsWith('packages/') || !path.includes('/');
    if (project && /(^|\/)\.npmrc$/.test(path)) expand('npm configuration');
    if (!/(^|\/)package\.json$|^(?:patches|vendor)\/|^pnpm-(?:lock|workspace)\.yaml$/.test(path)) continue;
    if (!existsSync(path)) expand('missing sparse input');
    if (project && /(^|\/)package\.json$/.test(path)) checkManifest(path);
}

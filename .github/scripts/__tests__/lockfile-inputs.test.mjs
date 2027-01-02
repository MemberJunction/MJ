import { afterEach, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const guard = read('../../workflows/lockfile-guard.yml');
const preflight = read('../../workflows/integration.yml').split('\n  preflight:\n')[1].split('\n  ps-sidecar-pytest:')[0];
const checkout = guard.split('          sparse-checkout: |\n')[1].split('\n      - name:')[0];
const expand = guard.match(/run: (node \.github\/scripts\/lockfile-inputs\.mjs .*disable)/)[1];
const filter = guard.split('        run: |\n')[1].split('\n  lockfile-matches-manifests:')[0];

let dir;
afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
});
function fixture(extra = {}) {
    dir = mkdtempSync(join(tmpdir(), 'lockfile-inputs-'));
    const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com',
        '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8' }).trim();
    git('init', '-q', '-b', 'base');
    for (const [name, content] of Object.entries({
        'package.json': '{"pnpm":{"patchedDependencies":{"x":"patches/x.patch"},"overrides":{"x":"file:vendor/x.tgz"}}}',
        'packages/new/nested/package.json': '{"dependencies":{"x":"1"}}',
        'pnpm-workspace.yaml': "packages:\n  - 'packages/**'\n",
        'pnpm-lock.yaml': 'lockfileVersion: 9',
        'patches/x.patch': 'changed patch',
        'vendor/x.tgz': 'local file',
        'source.js': 'needed on full checkout only',
        '.github/scripts/lockfile-inputs.mjs': read('../lockfile-inputs.mjs'),
        ...extra,
    })) {
        mkdirSync(dirname(join(dir, name)), { recursive: true });
        writeFileSync(join(dir, name), content);
        git('add', name);
    }
    git('commit', '-qm', 'base');
    return git;
}

function checkInputs(extra, patterns = checkout) {
    const git = fixture(extra);
    git('sparse-checkout', 'set', '--no-cone', ...patterns.trim().split(/\s+/));
    expect(existsSync(join(dir, 'source.js'))).toBe(false);
    execFileSync('bash', ['-e', '-c', expand], { cwd: dir });
    return existsSync(join(dir, 'source.js'));
}

it('both checks retain nested manifests, patches and vendor files before running frozen pnpm', () => {
    expect(preflight).toContain(checkout);
    expect(preflight).toContain(expand);
    expect(checkInputs()).toBe(false);
    for (const path of ['packages/new/nested/package.json', 'patches/x.patch', 'vendor/x.tgz', 'pnpm-lock.yaml']) {
        expect(existsSync(join(dir, path))).toBe(true);
    }
});

it.each([
    ['.pnpmfile.cjs', 'require("./source.js")'],
    ['pnpm-workspace.yaml', "packages:\n  - 'other/*'"],
    ['package.json', '{"pnpm":{"patchedDependencies":{"x":"custom/x.patch"}}}'],
    ['packages/new/package.json', '{"scripts":{"preinstall":"node source.js"}}'],
    ['packages/new/package.json', '{"dependencies":{"x":"file:../x.tgz"}}'],
    ['packages/new/package.yaml', 'name: new'],
])('restores the full checkout for %s with %s', (name, value) => {
    expect(checkInputs({ [name]: value })).toBe(true);
});

it('restores a missing sparse input', () => {
    expect(checkInputs({}, checkout.replace('/patches/', '/other/'))).toBe(true);
    expect(existsSync(join(dir, 'patches/x.patch'))).toBe(true);
});

it('keeps sparse checkout for indented comments, unquoted @-pinned exclusions, and regular-file doc/source symlinks', () => {
    const workspaceYaml = [
        'minimumReleaseAge: 4320',
        'minimumReleaseAgeExclude:',
        "  - '@memberjunction/*'",
        '  # Renovate security update: yaml@2.8.3',
        '  - yaml@2.8.3',
        'onlyBuiltDependencies:',
        '  - esbuild',
        'packages:',
        "  - 'packages/**'",
        '',
    ].join('\n');
    const git = fixture({ 'pnpm-workspace.yaml': workspaceYaml, 'packages/new/README.md': '# hi\n' });
    mkdirSync(join(dir, 'packages/other'), { recursive: true });
    symlinkSync('../new/README.md', join(dir, 'packages/other/README.md'));
    git('add', 'packages/other/README.md');
    git('commit', '-qm', 'add doc symlink');
    git('sparse-checkout', 'set', '--no-cone', ...checkout.trim().split(/\s+/));
    expect(existsSync(join(dir, 'source.js'))).toBe(false);
    execFileSync('bash', ['-e', '-c', expand], { cwd: dir });
    expect(existsSync(join(dir, 'source.js'))).toBe(false);
});

it.each([
    ['directory symlink', 'packages/linked-dir', 'new'],
    ['manifest symlink', 'packages/linked-pkg/package.json', '../new/nested/package.json'],
])('restores the full checkout for a %s', (_, linkPath, target) => {
    const git = fixture();
    mkdirSync(dirname(join(dir, linkPath)), { recursive: true });
    symlinkSync(target, join(dir, linkPath));
    git('add', linkPath);
    git('commit', '-qm', 'add unsafe symlink');
    git('sparse-checkout', 'set', '--no-cone', ...checkout.trim().split(/\s+/));
    expect(existsSync(join(dir, 'source.js'))).toBe(false);
    execFileSync('bash', ['-e', '-c', expand], { cwd: dir });
    expect(existsSync(join(dir, 'source.js'))).toBe(true);
});

it('accepts the real repository tree without falling back to a full checkout', () => {
    execFileSync(process.execPath, ['.github/scripts/lockfile-inputs.mjs'], { cwd: REPO_ROOT });
});

it.each(['docs', 'rename', 'new manifest', 'wrong parent'])('runs the workflow diff for %s', mode => {
    const git = fixture();
    git('switch', '-qc', 'pr');
    if (mode === 'rename') git('mv', 'packages/new/nested/package.json', 'old.txt');
    else git('mv', 'source.js', mode === 'new manifest' ? 'packages/new/package.json' : 'README.md');
    git('commit', '-qm', 'pr');
    git('switch', '-q', 'base');
    git('merge', '--no-ff', '-qm', 'merge', 'pr');
    const output = join(dir, 'output');
    const env = { ...process.env, GITHUB_OUTPUT: output, GITHUB_SHA: git('rev-parse', 'HEAD'),
        PR_BASE_SHA: git('rev-parse', 'HEAD^1'), PR_HEAD_SHA: mode === 'wrong parent' ? 'unknown' : git('rev-parse', 'HEAD^2') };
    execFileSync('bash', ['-e', '-c', filter], { cwd: dir, env });
    expect(readFileSync(output, 'utf8').trim()).toBe('relevant=' + (mode !== 'docs'));
});

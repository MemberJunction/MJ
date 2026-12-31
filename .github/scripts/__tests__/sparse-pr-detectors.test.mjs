import { expect, it, onTestFinished } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const video = 'packages/AI/VideoStudio/worker.ts';
const note = 'releases/v7.0.0.md';
const lock = 'pnpm-lock.yaml';
const checker = '.github/scripts/check-release-notes-shape.mjs';

// Run the actual first shell step against a private sparse repository with two snapshots.
function detect(workflow, changes, event = 'pull_request', base = 'next') {
    const yaml = readFileSync(new URL(`../../workflows/${workflow}.yml`, import.meta.url), 'utf8');
    const [checkout, step] = yaml.split('        run: |');
    expect(checkout).toContain('fetch-depth: 0');
    const paths = checkout.match(/sparse-checkout: (?:\|\n)?((?: *[.\w-]+\n)+)/)[1].trim().split(/\s+/);
    const script = step.match(/^\n((?:          .*\n|\n)+)/)[1].replace(/^          /gm, '');
    const cwd = mkdtempSync(join(tmpdir(), 'sparse-detector-'));
    onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
    const git = (...args) => execFileSync('git', args, { cwd });
    git('init', '-q');
    git('config', 'user.name', 'Fixture');
    git('config', 'user.email', 'fixture@example.com');
    mkdirSync(join(cwd, dirname(checker)), { recursive: true });
    copyFileSync(new URL('../check-release-notes-shape.mjs', import.meta.url), join(cwd, checker));
    git('add', checker);
    function snapshot(files) {
        for (const [path, body] of Object.entries(files)) {
            mkdirSync(join(cwd, dirname(path)), { recursive: true });
            if (body === null) rmSync(join(cwd, path));
            else writeFileSync(join(cwd, path), body);
        }
        git('add', '--', ...Object.keys(files));
        git('-c', 'commit.gpgSign=false', 'commit', '-qm', 'fixture');
    }
    snapshot({ [video]: 'worker', [note]: 'old notes', [lock]: 'v1' });
    git('update-ref', 'refs/remotes/origin/next', 'HEAD');
    snapshot(changes);
    git('sparse-checkout', 'set', '--cone', ...paths);
    const output = join(cwd, 'output');
    writeFileSync(output, '');
    const result = spawnSync('bash', ['-e', '-c', script], {
        cwd, encoding: 'utf8',
        env: { ...process.env, EVENT_NAME: event, PR_BASE_REF: base, BASE_REF: base, GITHUB_OUTPUT: output },
    });
    return { status: result.status, stdout: result.stdout, output: readFileSync(output, 'utf8').trim() };
}

it.each([
    ['moved out', { [video]: null, 'other.ts': 'worker' }, true],
    ['workflow', { '.github/workflows/video-studio-render.yml': 'changed' }, true],
    ['renderer lock change', { [lock]: '@hyperframes/core' }, true],
    ['binary lock change', { [lock]: 'v2\0' }, true],
    ['unrelated lock change', { [lock]: 'v2' }, false],
    ['unrelated file', { 'other.ts': 'other' }, false],
])('video detection with %s', (_, changes, expected) => {
    const result = detect('video-studio-render', changes);
    expect(result.status).toBe(0);
    expect(result.output).toBe(`relevant=${expected}`);
});

// Read from the Dockerfile, so a package added there must also be added to the workflow's filter.
const dockerfile = readFileSync(new URL('../../../packages/AI/VideoStudio/RenderWorker/Dockerfile', import.meta.url), 'utf8');
const copiedPackages = [...dockerfile.matchAll(/^COPY (packages\/\S+) \.\/\1$/gm)]
    .map((match) => match[1])
    .filter((path) => existsSync(new URL(`../../../${path}/package.json`, import.meta.url)));

it('finds the packages the RenderWorker image copies', () => {
    expect(copiedPackages).toContain('packages/UI/artifacts-core');
});

it.each(copiedPackages)('runs the render check when %s changes its package.json', (path) => {
    expect(detect('video-studio-render', { [`${path}/package.json`]: '{}' }).output).toBe('relevant=true');
});

it('skips the render check when a copied package changes only its source', () => {
    expect(detect('video-studio-render', { 'packages/UI/artifacts-core/src/index.ts': 'changed' }).output).toBe('relevant=false');
});

it('keeps the scheduled render independent of PR history', () => {
    expect(detect('video-studio-render', { [lock]: 'v2' }, 'schedule', '').output).toBe('relevant=true');
});

it('fails both PR detectors when the base is missing', () => {
    for (const workflow of ['video-studio-render', 'check-release-notes-pr']) {
        expect(detect(workflow, { [lock]: 'v2' }, 'pull_request', 'missing').status).toBeGreaterThan(0);
    }
});

it('reports success when only unrelated files change', () => {
    const result = detect('check-release-notes-pr', { 'packages/file.ts': 'other' });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('No release-notes files changed');
});

it('rejects a note moved outside releases', () => {
    const result = detect('check-release-notes-pr', { [note]: null, 'docs/file.md': 'old notes' });
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('AND 1 other file');
});

it('shape-checks modified notes and permits actual deletions', () => {
    const invalid = detect('check-release-notes-pr', { [note]: 'malformed' });
    expect(invalid.status).toBe(1);
    expect(invalid.stdout).toContain('failed the shape check');
    expect(detect('check-release-notes-pr', { [note]: null }).status).toBe(0);
});

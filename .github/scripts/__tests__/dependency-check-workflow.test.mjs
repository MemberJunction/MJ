/**
 * Runs dependency-check.yml as shipped: each `run:` block is cut out of the YAML and executed under
 * `bash -e`, with a stubbed `npx` in place of knip. Steps follow their own `if:`, so a case checks
 * the verdict of the whole job and not of one step.
 */

import { describe, expect, it, onTestFinished } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';

const workflow = readFileSync(new URL('../../workflows/dependency-check.yml', import.meta.url), 'utf8');
const formatter = new URL('../../../scripts/format-knip-report.mjs', import.meta.url);

/** Knip prints this line to stdout on every run, so a report is never empty. */
const BANNER = 'echo "[dotenv@17.2.4] injecting env (0) from .env -- tip: prevent building .env in docker"';

function tempDir() {
    const dir = mkdtempSync(join(tmpdir(), 'dependency-check-'));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    return dir;
}

/** The steps of a job that run a script, with the `id`, `if:`, `env:` and script of each. */
function scriptSteps(job) {
    const block = workflow.split(`\n  ${job}:\n`)[1].split(/\n {2}[\w-]+:\n/)[0];
    return block.split(/^ {6}- /m).slice(1).flatMap((text) => {
        const script = /^ {8}run: \|\n((?: {10}.*\n?|\n)+)/m.exec(text)?.[1].replace(/^ {10}/gm, '') ?? /^ {8}run: (.+)$/m.exec(text)?.[1];
        if (!script) return [];
        const env = /^ {8}env:\n((?: {10}.*\n)+)/m.exec(text)?.[1] ?? '';
        return [{
            id: /^ {8}id: (.+)$/m.exec(text)?.[1],
            condition: /^ {8}if: (.+)$/m.exec(text)?.[1],
            env: Object.fromEntries([...env.matchAll(/^ {10}(\w+): (.+)$/gm)].map(([, name, value]) => [name, value])),
            script,
        }];
    });
}

/** Runs one script the way the runner does and returns its exit code, its log and its outputs. */
function runScript(script, cwd, env) {
    const outputFile = join(tempDir(), 'output');
    writeFileSync(outputFile, '');
    const result = spawnSync('bash', ['-e', '-c', script], { cwd, encoding: 'utf8', env: { ...process.env, ...env, GITHUB_OUTPUT: outputFile } });
    const outputs = Object.fromEntries(readFileSync(outputFile, 'utf8').trim().split('\n').map((line) => line.split('=')));
    return { status: result.status, log: result.stdout + result.stderr, outputs };
}

/** Runs the check-dependencies job with a `knip` that behaves like the given shell script. */
function runJob(knip) {
    const cwd = tempDir();
    mkdirSync(join(cwd, 'scripts'));
    mkdirSync(join(cwd, 'bin'));
    copyFileSync(formatter, join(cwd, 'scripts', 'format-knip-report.mjs'));
    writeFileSync(join(cwd, 'bin', 'npx'), `#!/bin/bash\n${BANNER}\n${knip}\n`, { mode: 0o755 });

    const outputs = {};
    const lookUp = (path) => outputs[path.replace(/^steps\.(.+)\.outputs\.(.+)$/, '$1.$2')] ?? '';
    const holds = (condition) => condition.split(' && ').every((term) => {
        const [, path, operator, value] = /^(\S+) (==|!=) '(.*)'$/.exec(term);
        return (lookUp(path) === value) === (operator === '==');
    });
    let log = '';
    for (const step of scriptSteps('check-dependencies')) {
        if (step.condition && !holds(step.condition)) continue;
        const env = Object.fromEntries(Object.entries(step.env).map(([name, value]) => [name, value.replace(/\$\{\{ (\S+) \}\}/g, (_, path) => lookUp(path))]));
        const result = runScript(step.script, cwd, { ...env, PATH: join(cwd, 'bin') + delimiter + process.env.PATH });
        log += result.log;
        if (result.status !== 0) return { passed: false, log };
        for (const [name, value] of Object.entries(result.outputs)) outputs[`${step.id}.${name}`] = value;
    }
    return { passed: true, log };
}

/** Runs the change filter for a pull request that only edits `file`. */
function isChecked(file) {
    const cwd = tempDir();
    const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgSign=false', ...args], { cwd });
    const commit = (content) => {
        mkdirSync(join(cwd, dirname(file)), { recursive: true });
        writeFileSync(join(cwd, file), content);
        git('add', '--', file);
        git('commit', '-qm', 'fixture');
    };
    git('init', '-q', '-b', 'next');
    git('remote', 'add', 'origin', cwd);
    commit('before');
    git('checkout', '-q', '-b', 'pull-request');
    commit('after');
    const { status, outputs } = runScript(scriptSteps('changes')[0].script, cwd, { PR_BASE_REF: 'next' });
    expect(status).toBe(0);
    return outputs.relevant === 'true';
}

describe('dependency-check.yml', () => {
    it.each([
        ['runs out of memory', 'exit 134', '::error::Knip crashed during analysis (exit code 134'],
        ['is killed by the kernel', 'exit 137', '::error::Knip crashed during analysis (exit code 137'],
        ['stops on an unexpected error, for which it exits with 1', 'echo "TypeError: boom" >&2; exit 1', '::error::Knip exited with 1'],
    ])('fails when knip %s', (_, knip, error) => {
        const { passed, log } = runJob(knip);
        expect(passed).toBe(false);
        expect(log).toContain(error);
    });

    it.each([
        '.github/workflows/dependency-check.yml',
        'knip.json',
        'scripts/format-knip-report.mjs',
        'packages/MobileApp/babel.config.js',
        'packages/MobileApp/src/config/metro-bundle-diet.cjs',
    ])('checks a pull request that only edits %s', (file) => {
        expect(isChecked(file)).toBe(true);
    });
});

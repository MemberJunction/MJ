// Experimental only. Use real Turbo dependency closure on both workers. Never
// pass a Turbo summary across jobs (it also contains environment metadata).
import { execFileSync } from 'node:child_process';
import { appendFileSync, copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { stage } from './integration-build.mjs';

const root = '@memberjunction*';
const ui = ['@memberjunction/ng-*', '@memberjunction/browser-extension-host', '@memberjunction/browser-extension-builder'];
export const filters = { full: [root], angular: ui, server: [root, ...ui.map(name => '!' + name)] };
const args = leg => ['run', 'build', ...filters[leg].map(name => '--filter=' + name)];
const turbo = 'node_modules/.bin/turbo';
const read = file => JSON.parse(readFileSync(file, 'utf8'));

export function graph(tasks) {
    // Turbo's dry run includes transit nodes without build scripts. Its actual
    // run summaries contain only executed or restored tasks.
    const result = tasks.filter(t => t.command !== '<NONEXISTENT>').map(t => {
        if (!t.taskId?.endsWith('#build') || typeof t.hash !== 'string' ||
            !/^[a-f0-9]{16}$/.test(t.hash) || !Array.isArray(t.dependencies)) {
            throw new Error('Invalid build task');
        }
        return { taskId: t.taskId, hash: t.hash, dependencies: [...t.dependencies].sort() };
    });
    if (!result.length || new Set(result.map(t => t.taskId)).size !== result.length) {
        throw new Error('Empty or duplicate build graph');
    }
    return result;
}

function dry(leg) {
    const json = execFileSync(turbo, [...args(leg), '--dry=json'], { maxBuffer: 128 * 1024 * 1024 });
    return graph(JSON.parse(json).tasks);
}

export function verify(full, ...parts) {
    const expected = new Map(full.map(t => [t.taskId, t]));
    const seen = new Set();
    for (const part of parts) {
        for (const task of part) {
            const ref = expected.get(task.taskId);
            if (!ref || task.hash !== ref.hash || JSON.stringify(task.dependencies) !== JSON.stringify(ref.dependencies)) {
                throw new Error('Unexpected or changed task ' + task.taskId);
            }
            seen.add(task.taskId);
        }
    }
    if (seen.size !== full.length) throw new Error('Incomplete build graph');
}

export function checkRun(tasks, warm) {
    for (const t of tasks) {
        const valid = warm ? t.cache?.status === 'HIT' && t.cache.source === 'LOCAL' : t.cache?.status === 'MISS';
        if (t.execution?.exitCode !== 0 || !valid) throw new Error('Unexpected execution or cache status for ' + t.taskId);
    }
    return graph(tasks);
}

function run(leg) {
    const { RUNNER_TEMP, TURBO_CACHE_DIR, STARTED, GITHUB_STEP_SUMMARY } = process.env;
    const dir = name => join(RUNNER_TEMP, 'ci-build-' + name);
    const aggregate = leg === 'aggregate';
    const arm = leg === 'server' || leg === 'angular';
    if (!arm && !aggregate && leg !== 'serial') throw new Error('Invalid trial leg');
    const started = [Number(STARTED)];
    const expected = dry(arm ? leg : 'full');
    if (aggregate) {
        const parts = ['server', 'angular'].map(name => {
            const plan = read(join(dir(name), 'plan.json'));
            started.push(plan.started);
            return graph(plan.tasks);
        });
        verify(expected, ...parts);
        // Copy only matching hashes from the two named artifacts. Angular owns
        // shared entries, so those archives cross the network exactly once.
        mkdirSync(TURBO_CACHE_DIR, { recursive: true });
        const angular = new Set(parts[1].map(t => t.taskId));
        for (const { taskId, hash } of expected) {
            for (const suffix of ['-meta.json', '.tar.zst']) {
                const file = hash + suffix;
                copyFileSync(join(dir(angular.has(taskId) ? 'angular' : 'server'), file), join(TURBO_CACHE_DIR, file));
            }
        }
        console.log('Shared tasks:', parts[0].length + parts[1].length - expected.length);
    }

    // Keep the original prebuild, manifest generation and postbuild unmodified.
    // Only the first phase should be fully warm. Regenerated manifest inputs
    // may legitimately change hashes in the separate postbuild invocation.
    const runs = '.turbo/runs';
    execFileSync(arm ? turbo : 'pnpm', arm ? args(leg) : ['run', 'build'], {
        stdio: 'inherit', env: { ...process.env, TURBO_RUN_SUMMARY: 'true' },
    });
    const finished = Date.now();
    const summaries = readdirSync(runs).filter(f => f.endsWith('.json')).map(f => read(join(runs, f)));
    const main = summaries.filter(s => arm || s.execution.command === 'turbo run build --filter=' + root);
    if (main.length !== 1 || summaries.length !== (arm ? 1 : 2)) throw new Error('Unexpected Turbo phases');
    const actual = checkRun(main[0].tasks, aggregate);
    verify(expected, actual);
    if (arm) {
        const omit = new Set(leg === 'server' ? dry('angular').map(t => t.taskId) : []);
        stage(actual.filter(t => !omit.has(t.taskId)), TURBO_CACHE_DIR, dir(leg));
        writeFileSync(join(dir(leg), 'plan.json'), JSON.stringify({ started: started[0], tasks: actual }));
    }
    if (started.some(t => !Number.isSafeInteger(t) || t <= 0 || t > finished)) throw new Error('Invalid trial timing');
    const seconds = Math.ceil((finished - Math.min(...started)) / 1000);
    appendFileSync(GITHUB_STEP_SUMMARY, `**${leg}** took ${seconds}s from first checkout through build. ` +
        `${actual.length} first-phase tasks verified (${aggregate ? 'local hits' : 'cold misses'}).\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) run(process.argv[2]);

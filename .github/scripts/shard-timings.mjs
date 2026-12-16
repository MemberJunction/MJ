// Turbo's --summarize files contain environment and input metadata. Only the
// allowlisted whole-test names and elapsed times may cross the runner boundary.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function wholeTestSeconds(tasks, whole) {
    const seen = new Set();
    const seconds = new Map();
    for (const task of tasks) {
        const name = task?.package;
        if (task?.task !== 'test' || !whole.has(name)) continue;
        if (seen.has(name)) {
            seconds.delete(name);
            continue;
        }
        seen.add(name);
        if (task.cache?.status !== 'MISS' || task.execution?.exitCode !== 0 ||
            !Array.isArray(task.cliArguments) || task.cliArguments.length) continue;
        const { startTime, endTime } = task.execution;
        if (Number.isSafeInteger(startTime) && startTime > 0 && Number.isSafeInteger(endTime) && endTime > startTime) {
            seconds.set(name, (endTime - startTime) / 1000);
        }
    }
    return Object.fromEntries(seconds);
}

// Median of up to five recent executions dampens contention on shared runners.
// Keep static estimates as anchors. A single noisy measurement can only shift a
// package's estimate by a quarter, and missing or stale estimates fall back.
const MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
export function applyTimings(weights, dir, now = Date.now()) {
    const samples = new Map();
    let files;
    try { files = readdirSync(dir); } catch { return weights; }
    for (const file of files) {
        if (!/^timing-\d+-\d+\.json$/.test(file)) continue;
        try {
            const { at, seconds } = JSON.parse(readFileSync(join(dir, file), 'utf8'));
            if (!Number.isSafeInteger(at) || at > now || now - at > MAX_AGE_MS) continue;
            for (const [name, value] of Object.entries(seconds)) {
                if (!Object.hasOwn(weights.packages, name) || !Number.isFinite(value) || value <= 0) continue;
                if (!samples.has(name)) samples.set(name, []);
                samples.get(name).push({ at, value });
            }
        } catch { /* A damaged sidecar must never prevent planning. */ }
    }
    const packages = { ...weights.packages };
    for (const [name, entries] of samples) {
        const recent = entries.sort((a, b) => b.at - a.at).slice(0, 5).map((e) => e.value).sort((a, b) => a - b);
        const middle = (recent.length - 1) / 2;
        const median = (recent[Math.floor(middle)] + recent[Math.ceil(middle)]) / 2;
        packages[name] = Math.max(packages[name] * 0.75, Math.min(packages[name] * 1.25, median));
    }
    console.log(`Applied recent next test timings for ${samples.size} packages.`);
    return { ...weights, packages };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const files = readdirSync('.turbo/runs').filter((file) => file.endsWith('.json'));
    // The workflow enables --summarize on just one invocation per fresh runner.
    if (files.length === 1) {
        const { tasks } = JSON.parse(readFileSync(join('.turbo/runs', files[0]), 'utf8'));
        const seconds = wholeTestSeconds(tasks, new Set(process.env.SHARD_PACKAGES.split(',')));
        if (Object.keys(seconds).length) writeFileSync(process.argv[2], JSON.stringify({ at: Date.now(), seconds }));
    }
}

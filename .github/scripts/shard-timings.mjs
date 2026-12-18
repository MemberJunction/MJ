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
// Match the one-minute drift used to refresh test-shard-weights.json.
const MIN_DRIFT_SECONDS = 60;
function readSamples(weights, selected, dir, now) {
    const samples = new Map();
    if (!dir) return samples;
    let files;
    try { files = readdirSync(dir); } catch { return samples; }
    for (const file of files) {
        const run = /^timing-(\d+)-\d+\.json$/.exec(file)?.[1];
        if (!run) continue;
        try {
            const { at, seconds } = JSON.parse(readFileSync(join(dir, file), 'utf8'));
            if (!Number.isSafeInteger(at) || at > now || now - at > MAX_AGE_MS) continue;
            if (!seconds || typeof seconds !== 'object' || Array.isArray(seconds)) continue;
            for (const [name, value] of Object.entries(seconds)) {
                if (!Object.hasOwn(weights.packages, name) && !selected.has(name)) continue;
                if (!Number.isFinite(value) || value <= 0) continue;
                if (!samples.has(name)) samples.set(name, new Map());
                const runs = samples.get(name);
                // Multiple shards claiming the same whole package make that run ambiguous.
                runs.set(run, runs.has(run) ? null : { at, value });
            }
        } catch { /* A damaged sidecar must never prevent planning. */ }
    }
    return samples;
}

export function analyzeTimings(weights, dir, { selected = new Set(), splitThresholdSeconds = 0, now = Date.now() } = {}) {
    const packages = { ...weights.packages };
    const packingHints = new Map();
    const reviews = [];
    for (const [name, runs] of readSamples(weights, selected, dir, now)) {
        const recent = [...runs.values()].filter(Boolean).sort((a, b) => b.at - a.at)
            .slice(0, 5).map((e) => e.value).sort((a, b) => a - b);
        if (!recent.length) continue;
        const middle = (recent.length - 1) / 2;
        const median = recent[Math.floor(middle)] / 2 + recent[Math.ceil(middle)] / 2;
        const anchor = Object.hasOwn(packages, name) ? packages[name] : null;
        if (anchor !== null) {
            packages[name] = Math.max(anchor * 0.75, Math.min(anchor * 1.25, median));
        }
        if (!selected.has(name) || recent.length < 3) continue;

        // Require a strict majority even for four samples, where averaging the
        // middle pair could promote a suite on the strength of just two runs.
        const sustained = recent[Math.floor(middle)];
        const grew = anchor === null ? sustained >= MIN_DRIFT_SECONDS
            : sustained > anchor * 1.25 && sustained - anchor >= MIN_DRIFT_SECONDS;
        const split = splitThresholdSeconds > 0 && sustained > splitThresholdSeconds;
        if (grew && anchor === null) packingHints.set(name, Math.min(median, splitThresholdSeconds || median));
        if (grew || split) reviews.push({ name, anchor, median, count: recent.length, grew, split });
    }
    return { weights: { ...weights, packages }, packingHints, reviews };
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

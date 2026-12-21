/**
 * Test-shard planner for the Unit Tests workflow.
 *
 * Balance the in-scope test tasks longest-first (LPT) against measured per-package durations
 * in test-shard-weights.json. A broad, cold run can opt into more runners, reserving some
 * for the longest Vitest halves plus a smaller share of short whole suites.
 *
 * The weights are a HINT, never a gate. An unlisted package (new, or renamed since the table
 * was recorded) gets `_defaultSeconds` until repeated measurements show it is slow.
 * Correctness never depends on them: every package runs once, whole or in disjoint parts, which
 * is the property the round-trip test in __tests__/plan-test-shards.test.mjs pins.
 */

import { readFileSync, writeFileSync, existsSync, appendFileSync, readdirSync, rmSync } from 'node:fs';
import { analyzeTimings } from './shard-timings.mjs';
import { execFileSync } from 'node:child_process';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_WEIGHTS_PATH = join(HERE, 'test-shard-weights.json');

/**
 * Per-task overhead the weight table does not capture: turbo's task spin-up plus node/vitest
 * process start, on top of vitest's self-reported suite duration. Without it a shard of 80
 * trivial 0.5s packages looks like 40s of work when it really costs ~4 minutes, and the packer
 * happily buries a shard under them. Measured at roughly 3s/task on the CI runner.
 */
const PER_TASK_OVERHEAD_SECONDS = 3;

/**
 * How much more a split sub-shard costs its shard than the same weight of whole packages.
 *
 * Whole packages run together in one `turbo run test --concurrency=4`, so a shard finishes its
 * aggregate weight in roughly aggregate / 3 of wall time (run 45512966433: 2220s of weight in
 * 615s). A split sub-shard runs ALONE, after that block, so its wall time is its own vitest
 * duration (ng-conversations --shard=2/2: 219s for a 388s share of the weight, ≈0.56×). In the
 * aggregate units the packer balances, that is ≈ 0.56 × 3 ≈ 1.8× its weight. Counting it at
 * face value put a split half on top of a full shard's work and made that shard the slowest of
 * the run (shard 6/6: 15m21s block + 8m40s split).
 */
export const SPLIT_SERIAL_COST_FACTOR = 1.8;

/**
 * A whole-package suite at or above this many seconds counts as HEAVY, and heavy suites are dealt
 * out evenly across shards before weight decides. (Split sub-shards do not count: they run alone,
 * after the shard's concurrent block, so they never compete with it for memory.) The heaviest suites are the
 * Angular DOM packages (ng-dashboards, ng-explorer-core, ng-bootstrap, …), each running jsdom +
 * AOT-compile workers, and weight balance alone can stack several in one shard: with the split
 * halves packed first, run 45521116368 put five of them in shard 5/6 and its runner was shut
 * down (exit 143) on both attempts while every other shard passed.
 */
export const HEAVY_SUITE_SECONDS = 200;

/**
 * Load the weight table. A missing or unparseable file is NOT fatal — the planner falls back
 * to a uniform weight, which still produces a correct (merely less balanced) plan. Shard
 * planning must never be the reason CI cannot start.
 */
export function loadWeights(weightsPath = DEFAULT_WEIGHTS_PATH) {
    const uniform = { packages: {}, defaultSeconds: PER_TASK_OVERHEAD_SECONDS };
    let parsed;
    try {
        parsed = readJsonIfPresent(weightsPath);
    } catch (e) {
        console.warn(`plan-test-shards: unreadable weight table ${weightsPath} (${e.message}) — falling back to uniform weights.`);
        return uniform;
    }
    if (parsed === null) {
        console.warn(`plan-test-shards: no weight table at ${weightsPath} — falling back to uniform weights.`);
        return uniform;
    }
    return {
        packages: parsed.packages ?? {},
        defaultSeconds: typeof parsed._defaultSeconds === 'number' ? parsed._defaultSeconds : PER_TASK_OVERHEAD_SECONDS,
    };
}

/**
 * Extract the package names that will actually run a `test` task, from `turbo run test --dry=json`.
 *
 * Two filters, both load-bearing:
 *  - `task === 'test'` — the dry run also lists every transitive `build` task (134 of them for a
 *    single leaf package), and those are not shardable units.
 *  - a real `command` — turbo emits entries for packages that have no `test` script; scheduling
 *    them would create shards that run nothing.
 */
/**
 * Extract the package names and their raw `test` commands from `turbo run test --dry=json`.
 * Knowing the exact command lets intra-package sharding split only pure `vitest run` packages
 * (never compound scripts like `vitest run && tsc ...` where forwarding `-- --shard=1/2`
 * would land on the second command).
 */
export function extractTestGraph(dryRunJson) {
    const tasks = dryRunJson?.tasks;
    if (!Array.isArray(tasks)) {
        throw new Error('plan-test-shards: turbo dry-run JSON has no `tasks` array — cannot plan shards.');
    }
    const commands = new Map();
    const splitBuilds = new Map();
    for (const t of tasks) {
        if (t?.task !== 'test') continue;
        if (!t.command || t.command === '<NONEXISTENT>') continue;
        if (typeof t.package !== 'string' || t.package.length === 0) continue;
        commands.set(t.package, String(t.command).trim());

        // --only bypasses test dependencies. A separate build can replay package#build
        // edges (including their transitive dependencies), but no other task or root edge.
        // Missing dependency data also leaves the package in the normal Turbo run.
        if (Array.isArray(t.dependencies) && t.dependencies.every((id) =>
            typeof id === 'string' && /^(?:@[a-z0-9._-]+\/)?[a-z0-9_][a-z0-9._-]*#build$/i.test(id))) {
            splitBuilds.set(t.package, t.dependencies.map((id) => id.split('#')[0]).filter((pkg) => pkg !== t.package));
        }
    }
    return { commands, splitBuilds };
}

export function extractTestPackageCommands(dryRunJson) {
    return extractTestGraph(dryRunJson).commands;
}

function splitFields(specs, splitBuilds) {
    if (!specs.length) return {};
    const extras = new Set(specs.flatMap((spec) => splitBuilds?.get(spec.split(':')[0]) ?? []));
    return {
        splitPackages: specs.slice().sort().join(','),
        ...(extras.size ? { splitBuildPackages: [...extras].sort().join(',') } : {}),
    };
}

export function extractTestPackages(dryRunJson) {
    // Sorted so a given input always produces byte-identical shards — a re-run of the same
    // commit must not reshuffle packages between shards (it would void turbo's cache hits).
    return [...extractTestPackageCommands(dryRunJson).keys()].sort();
}

// A test hashes its build dependencies. A build missing from the pre-build
// snapshot is evidence that its tests will miss the next seed too. This is
// only a scheduling hint: the two caches can be populated independently.
export function estimateColdTests(tasks, restored) {
    const cold = new Set();
    if (![...restored].some((file) => /^[a-f0-9]{16}\.tar\.zst$/.test(file))) return cold;
    const changed = new Set(tasks
        .filter((t) => t.task === 'build' && /^[a-f0-9]{16}$/.test(t.hash) && !restored.has(`${t.hash}.tar.zst`))
        .map((t) => t.taskId));
    for (const task of tasks) {
        if (task.task === 'test' && Array.isArray(task.dependencies) &&
            task.dependencies.some((id) => typeof id === 'string' && changed.has(id))) cold.add(task.package);
    }
    return cold;
}

// Require two thirds of the measured full suite to look cold before using
// the 18-runner pool. On runs 49651903997 and 49649539012 almost every
// affected build missed, leaving 365 and 325 test packages on eight runners.
// Weight by duration so many small changes alone don't trigger expansion.
export function broadScopeOptions(names, weights, coldTests, budget) {
    if (!budget || !coldTests?.size) return {};
    const full = Object.values(weights).reduce((sum, seconds) => sum + seconds, 0);
    const cold = names.reduce((sum, name) => sum + (coldTests.has(name) ? weights[name] ?? 0 : 0), 0);
    if (full <= 0 || cold < full * 2 / 3) return {};
    console.log(`Estimated cold tests cover ${Math.round(cold / full * 100)}% of measured suite time. Using ${budget} shards.`);
    // Preserve whole-task cache keys for likely hits, even the largest ones.
    return { broadShards: budget, coldTests };
}

/**
 * On a cold full run the mean aggregate weight hides the wall time of a single slow task:
 * two whole packages can run concurrently, but a split part runs serially after that block.
 * Reserve at most a third of the runners for halves (three pairs out of 18). Each half
 * still runs alone, after a shorter concurrent block that excludes heavy packages.
 */
function planBroadShards(names, count, options, weightOf, canSplit) {
    const { commands, splitThresholdSeconds } = options;
    const maxPairs = Math.floor(count / 6);
    const longest = names
        .filter((name) => splitThresholdSeconds > 0 && weightOf(name) > splitThresholdSeconds && commands && canSplit(name))
        .filter((name) => !options.coldTests || options.coldTests.has(name))
        .sort((a, b) => weightOf(b) - weightOf(a))
        .slice(0, maxPairs);

    const halves = longest.flatMap((name) => [1, 2].map((part) => ({
        spec: `${name}:${part}/2`,
        weight: weightOf(name) / 2 * SPLIT_SERIAL_COST_FACTOR,
    })));
    const whole = names.filter((name) => !longest.includes(name))
        .map((name) => wholeItem(name, weightOf(name), options.packingHints));
    return packItems(whole, count, options.splitBuilds, halves);
}

/**
 * Bin-pack `packages` into at most `shardCount` groups, heaviest-first onto the lightest bin.
 *
 * With `broadShards` set, use that runner budget for the cold full suite (see planBroadShards).
 * Otherwise, when `splitThresholdSeconds > 0` and `shardCount >= 2`, a package whose weight exceeds BOTH
 * `splitThresholdSeconds` AND the mean shard weight (`totalWeight / shardCount`) — and whose test
 * command is pure `vitest run`, when `commands` is supplied — is split into
 * `ceil(weight / splitThresholdSeconds)` Vitest `--shard=j/k` work items so no single
 * mega-package caps wall time on small/scoped PRs. Each sub-shard is packed at
 * `SPLIT_SERIAL_COST_FACTOR` × its share of the weight because it runs alone after the shard's
 * concurrent block. Requiring `weight > totalWeight / shardCount` keeps full-suite runs unsplit
 * (where every mega-package already fits inside a shard's concurrent block and serial post-block
 * splits only add wall time).
 *
 * Returns only NON-EMPTY shards: a matrix entry that runs zero packages still pays ~4 minutes
 * of checkout+install for nothing, so a 3-package scope produces 3 shards, not 6. The returned
 * `index`/`total` are display labels assigned after packing.
 */
export function planShards(
    packages,
    shardCount,
    options = {},
) {
    const { packages: weights = {}, defaultSeconds = PER_TASK_OVERHEAD_SECONDS, splitThresholdSeconds = 0, commands = null, broadShards } = options;
    if (!Number.isInteger(shardCount) || shardCount < 1) {
        throw new Error(`plan-test-shards: shard count must be a positive integer, got ${shardCount}`);
    }
    if (packages.length === 0) return [];

    const weightOf = (name) => (typeof weights[name] === 'number' ? weights[name] : defaultSeconds) + PER_TASK_OVERHEAD_SECONDS;
    const canSplit = (name) => (!commands || commands.get(name) === 'vitest run') &&
        (!options.splitBuilds || options.splitBuilds.has(name));

    const sortedPackages = [...packages].sort();
    if (broadShards !== undefined) {
        if (!Number.isInteger(broadShards) || broadShards < shardCount) {
            throw new Error(`plan-test-shards: --broad-shards must be an integer >= ${shardCount}, got ${broadShards}`);
        }
        return planBroadShards(sortedPackages, broadShards, options, weightOf, canSplit);
    }

    const totalWeight = sortedPackages.reduce((sum, name) => sum + weightOf(name), 0);
    const meanShardWeight = totalWeight / shardCount;

    const workItems = [];
    for (const name of sortedPackages) {
        const w = weightOf(name);
        if (
            splitThresholdSeconds > 0 &&
            shardCount >= 2 &&
            w > splitThresholdSeconds &&
            w > meanShardWeight &&
            canSplit(name)
        ) {
            const parts = Math.min(shardCount, Math.ceil(w / splitThresholdSeconds));
            const partWeight = (w / parts) * SPLIT_SERIAL_COST_FACTOR;
            for (let j = 1; j <= parts; j++) {
                workItems.push({ kind: 'split', name, spec: `${name}:${j}/${parts}`, weight: partWeight, heavy: false });
            }
        } else {
            // Unlisted suites can affect bin placement only. Keep the cold estimate,
            // mean and all split decisions independent of provisional measurements.
            workItems.push(wholeItem(name, w, options.packingHints));
        }
    }
    return packItems(workItems, shardCount, options.splitBuilds);
}

function wholeItem(name, seconds, hints) {
    const weight = hints?.has(name) ? hints.get(name) + PER_TASK_OVERHEAD_SECONDS : seconds;
    return { kind: 'whole', name, spec: name, weight, heavy: weight >= HEAVY_SUITE_SECONDS };
}

function packItems(workItems, shardCount, splitBuilds, halves = []) {
    const effective = Math.min(shardCount, workItems.length + halves.length);
    // In 12 broad runs, the median split worker finished ~400s ahead of the last
    // worker. Give each one up to 1/3 of a normal worker's whole-package load.
    // A virtual starting weight keeps the concurrent pool first in line.
    const share = 1 / 3;
    const capacity = effective - halves.length + halves.length * share;
    const targetWeight = workItems.reduce((sum, item) => sum + item.weight, 0) / capacity;
    const allowance = targetWeight * share;

    // Heaviest first; ties broken by spec so the plan is deterministic for a given input.
    workItems.sort((a, b) => b.weight - a.weight || a.spec.localeCompare(b.spec));

    const bins = Array.from({ length: effective }, (_, i) => ({
        packages: [], splitPackages: halves[i] ? [halves[i].spec] : [], weight: 0, heavy: 0,
        reserved: halves[i] ? targetWeight - allowance : 0,
    }));
    for (const item of workItems) {
        // A heavy item may only go to a bin holding the fewest heavy items so far; among the
        // eligible bins the lightest wins, ties to the lowest index for determinism.
        const fewestHeavy = item.heavy ? Math.min(...bins.slice(halves.length).map((b) => b.heavy)) : null;
        let target = null;
        for (const bin of bins) {
            if (bin.reserved && (item.heavy || bin.weight + item.weight > allowance)) continue;
            if (fewestHeavy !== null && bin.heavy !== fewestHeavy) continue;
            if (target === null || bin.weight + bin.reserved < target.weight + target.reserved) target = bin;
        }
        if (item.kind === 'split') target.splitPackages.push(item.spec);
        else target.packages.push(item.name);
        target.weight += item.weight;
        if (item.heavy) target.heavy++;
    }

    return bins
        .filter((b) => b.packages.length > 0 || b.splitPackages.length > 0)
        .map((b, i, arr) => ({
            index: i + 1,
            total: arr.length,
            // Sorted within the shard purely for readable logs; order does not affect turbo.
            packages: b.packages.slice().sort().join(','),
            ...splitFields(b.splitPackages, splitBuilds),
            weight: Math.round(b.weight + (halves[i]?.weight ?? 0)),
        }));
}

/**
 * Every forwarded token must be a turbo FLAG. Anything else would be read by turbo as a task
 * name, and `turbo run test <something>` does not fail the way you would hope — it reports
 * "Could not find task", which reads like a broken turbo.json rather than like a mangled
 * argument.
 *
 * The specific mangling this catches: passing the filter in the SPACE form,
 * `--turbo-args "--filter=...[base]"`. parseArgs sees a `--`-prefixed next token, treats
 * --turbo-args as a valueless boolean, then re-parses `--filter=...[base]` as its own
 * key=value pair — and the `--filter=` prefix silently disappears, leaving the bare
 * `...[base]`. Use the `=` form (`--turbo-args=...`), which has no such ambiguity.
 */
function assertTurboFlags(args) {
    const stray = args.filter((a) => !a.startsWith('-'));
    if (stray.length > 0) {
        throw new Error(
            `plan-test-shards: refusing to forward non-flag argument(s) to turbo: ${stray.join(' ')}\n` +
                `Turbo would read these as task names. Pass the filter with the "=" form, e.g.\n` +
                `  --turbo-args="--filter=...[origin/next]"`
        );
    }
}

export function compactBuildCache(tasks, cacheDir, restored) {
    // Turbo stores independent content-addressed entries. Never delete an archive
    // unless the dry run identifies the current build and type-check hashes.
    const builds = tasks.filter((task) => task.task === 'build' || task.task === 'test:types');
    if (!builds.length || !builds.every((task) => /^[a-f0-9]{16}$/.test(task.hash))) return;
    const current = new Set(builds.map((task) => task.hash));
    const files = readdirSync(cacheDir);
    const archives = files.filter((file) => /^[a-f0-9]{16}\.tar\.zst$/.test(file));
    if (!archives.some((file) => current.has(file.slice(0, 16)))) return;
    let removed = 0;
    for (const file of archives) {
        const hash = file.slice(0, 16);
        if (!restored.has(file) || current.has(hash)) continue;
        rmSync(join(cacheDir, file), { force: true });
        rmSync(join(cacheDir, hash + '-meta.json'), { force: true });
        removed++;
    }
    console.log(`Turbo handoff: dropped ${removed} of ${archives.length} archives outside this build graph.`);
}

/**
 * Ask turbo which packages have a `test` task in scope. `filterArgs` is the already-split
 * turbo argument list (e.g. ['--filter=...[origin/next]']) or [] for the full suite.
 *
 * maxBuffer is raised well past the default 1 MB: the full-repo dry run is ~3 MB of JSON and
 * the default would truncate it into a parse error — a silent "no packages" plan, which would
 * skip the entire test tier while reporting success.
 */
export function readTurboTestGraph(filterArgs = [], { cwd = process.cwd(), restoredBuilds } = {}) {
    assertTurboFlags(filterArgs);
    // Include the ESM guard's builds and next's type-check seed in the same dry run.
    const extraTasks = restoredBuilds ? ['build', 'test:types'] : [];
    const args = ['turbo', 'run', 'test', ...extraTasks, '--dry=json', ...filterArgs];
    const stdout = execFileSync('npx', args, {
        cwd,
        encoding: 'utf8',
        maxBuffer: 256 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'inherit'],
    });
    const dryRun = JSON.parse(stdout);
    const graph = extractTestGraph(dryRun);
    if (restoredBuilds) {
        try {
            const restored = new Set(readFileSync(restoredBuilds, 'utf8').split('\n'));
            graph.coldTests = estimateColdTests(dryRun.tasks, restored);
            compactBuildCache(dryRun.tasks, join(cwd, '.turbo/cache'), restored);
        } catch (error) {
            console.warn(`Could not compact Turbo handoff: ${error.message}`);
        }
    }
    return graph;
}

export function readTurboTestPackageCommands(filterArgs = [], options = {}) {
    return readTurboTestGraph(filterArgs, options).commands;
}

export function readTurboTestPackages(filterArgs = [], { cwd = process.cwd() } = {}) {
    return [...readTurboTestPackageCommands(filterArgs, { cwd }).keys()].sort();
}

/**
 * Parse a vitest duration as it appears in a run log: `1.23s`, `456ms`, `1m 30s`, `2m30.5s`.
 * Returns seconds, or null when the text is not a duration.
 */
export function parseDuration(text) {
    const m = /^(?:(\d+)m\s*)?([\d.]+)(ms|s)$/.exec(String(text).trim());
    if (!m) return null;
    const minutes = Number(m[1] ?? 0);
    const value = Number(m[2]);
    return minutes * 60 + (m[3] === 'ms' ? value / 1000 : value);
}

/**
 * Extract per-package `test` durations from a GitHub Actions job log.
 *
 * Accepts either log shape: `gh run view --job <id> --log` (which prefixes every line with
 * `<job>\t<step>\t<timestamp> `) and `gh api .../jobs/<id>/logs` (timestamp only). ANSI colour
 * codes are stripped first — turbo and vitest both emit them, and an unstripped `##[group]`
 * never matches.
 *
 * turbo's grouped output wraps each task's output in `##[group]<pkg>:<task>`, so a `Duration`
 * line belongs to the most recent group. Any intervening group (a build task, a step boundary)
 * clears the association, so a build's output can never be attributed to a test.
 */
export function extractDurationsFromLog(logText) {
    const durations = {};
    let current = null;
    for (const raw of String(logText).split('\n')) {
        const line = raw
            .replace(/\x1b\[[0-9;]*m/g, '')
            .replace(/^(?:[^\t]*\t){0,2}/, '')
            .replace(/^[0-9T:.\-]+Z\s*/, '');

        const group = /^##\[group\](\S+?):(\S+)\s*$/.exec(line);
        if (group) {
            current = group[2] === 'test' ? group[1] : null;
            continue;
        }
        if (/^##\[(endgroup|group)\]/.test(line)) {
            current = null;
            continue;
        }
        if (!current) continue;

        const dur = /\bDuration\s+((?:\d+m\s*)?[\d.]+(?:ms|s))\b/.exec(line);
        if (dur) {
            const seconds = parseDuration(dur[1]);
            if (seconds != null) {
                // Keep the longest reading if a package somehow reports twice (dual-preset
                // packages run two vitest projects); the shard pays the larger cost.
                durations[current] = Math.max(durations[current] ?? 0, Math.round(seconds * 10) / 10);
            }
            current = null;
        }
    }
    return durations;
}

/**
 * Rebuild the weight table from a job log and write it to disk. Packages absent from the log
 * keep their previous weight rather than being dropped: one log only covers the packages that
 * run in that shard/run, and discarding the rest would blank the table a shard at a time.
 */
export function recordWeights(logText, { weightsPath = DEFAULT_WEIGHTS_PATH, source = 'a job log' } = {}) {
    const measured = extractDurationsFromLog(logText);
    const previous = readJsonIfPresent(weightsPath) ?? {};
    const merged = { ...(previous.packages ?? {}), ...measured };

    const out = {
        _README: previous._README ?? 'Measured per-package vitest wall time (seconds), used ONLY to balance the CI test shards.',
        _generatedFrom: source,
        _defaultSeconds: previous._defaultSeconds ?? 4,
        packages: Object.fromEntries(Object.entries(merged).sort(([a], [b]) => a.localeCompare(b))),
    };
    writeFileSync(weightsPath, `${JSON.stringify(out, null, 2)}\n`);
    return { measured: Object.keys(measured).length, total: Object.keys(merged).length, weightsPath };
}

/**
 * Parse a JSON file that may not exist yet. Reading and catching ENOENT (rather than
 * existsSync then read) avoids the window in which the file changes between the two.
 */
function readJsonIfPresent(filePath) {
    try {
        return JSON.parse(readFileSync(filePath, 'utf8'));
    } catch (error) {
        if (error?.code === 'ENOENT') return null;
        throw error;
    }
}

/** Append a `name=value` line to GITHUB_OUTPUT, when running under Actions. */
function writeGithubOutput(name, value) {
    const target = process.env.GITHUB_OUTPUT;
    if (!target) return;
    appendFileSync(target, `${name}=${value}\n`);
}

/**
 * Minimal flag parser: `--key value` and `--key=value`.
 *
 * The empty-string value is the load-bearing case here, not an edge case: the workflow passes
 * the turbo filter straight through, and on a full-suite (backstop) run that filter is EMPTY.
 * Testing the next token for truthiness would treat `--filter ""` as a valueless boolean flag
 * and yield the literal string "true" — which then reaches turbo as a package filter named
 * `true` and selects nothing. Presence is therefore tested with `!== undefined`.
 */
export function parseArgs(argv) {
    const out = {};
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (!a.startsWith('--')) continue;
        const eq = a.indexOf('=');
        if (eq !== -1) {
            out[a.slice(2, eq)] = a.slice(eq + 1);
        } else {
            const next = argv[i + 1];
            out[a.slice(2)] = next !== undefined && !next.startsWith('--') ? (i++, next) : 'true';
        }
    }
    return out;
}

export function reportTimingReviews(reviews, summary = process.env.GITHUB_STEP_SUMMARY) {
    if (!reviews.length) return;
    const rows = reviews.sort((a, b) => b.median - a.median || a.name.localeCompare(b.name)).map(
        ({ name, anchor, median, count, grew, split }) => {
            const actions = [];
            if (grew) actions.push(anchor === null ? 'Add weight' : 'Refresh weight');
            if (split) actions.push('Review split');
            const label = name.replace(/[^a-z0-9@._/-]/gi, '_');
            return `| \`${label}\` | ${anchor ?? '—'} | ${median.toFixed(1)} | ${count} | ${actions.join(', ')} |`;
        });
    console.log(rows.join('\n'));
    if (!summary) return;
    const lines = [
        '### Unit test timing review',
        'Green `next` whole-package misses over 14 days. Review `test-shard-weights.json` and split eligibility.',
        '',
        '| Package | Static (s) | Median (s) | Runs | Action |',
        '|---|---:|---:|---:|---|',
        ...rows.slice(0, 10),
    ];
    if (rows.length > 10) lines.push('', `See the planner log for all ${rows.length} suites.`);
    try { appendFileSync(summary, lines.join('\n') + '\n'); }
    catch { console.warn('Could not write the unit test timing review.'); }
}

async function main() {
    const args = parseArgs(process.argv.slice(2));

    // Maintenance mode: rebuild the weight table from a saved run log instead of planning.
    if (args.record && args.record !== 'true') {
        const logPath = resolve(args.record);
        if (!existsSync(logPath)) {
            console.error(`plan-test-shards: no such log file: ${logPath}`);
            process.exit(2);
        }
        const result = recordWeights(readFileSync(logPath, 'utf8'), {
            weightsPath: args.weights ? resolve(args.weights) : DEFAULT_WEIGHTS_PATH,
            source: args.source ?? logPath,
        });
        if (result.measured === 0) {
            console.error(
                `plan-test-shards: found no per-package test durations in ${logPath}. ` +
                    `Expected turbo's grouped output (##[group]<pkg>:test) with a vitest "Duration" line. ` +
                    `Download one with: gh api repos/<owner>/<repo>/actions/jobs/<jobId>/logs > job.log`
            );
            process.exit(1);
        }
        console.log(`plan-test-shards: recorded ${result.measured} package duration(s); table now has ${result.total}.`);
        console.log(`plan-test-shards: wrote ${result.weightsPath}`);
        return;
    }

    const shardCount = Number.parseInt(args.shards ?? '6', 10);
    if (!Number.isInteger(shardCount) || shardCount < 1) {
        console.error(`plan-test-shards: --shards must be a positive integer, got "${args.shards}"`);
        process.exit(2);
    }

    // The turbo args arrive as ONE string (possibly empty) straight from the workflow's
    // TURBO_FILTER env — already in flag form, e.g. `--filter=...[origin/next]`. Split on
    // whitespace so an empty value yields no args at all. `--filter` is accepted as a legacy
    // alias so an operator running this by hand either way gets the same behaviour.
    const raw = args['turbo-args'] ?? args.filter ?? '';
    const filterArgs = String(raw).trim().split(/\s+/).filter(Boolean);

    const splitThresholdSeconds = Number.parseFloat(args['split-above'] ?? '0');
    if (!Number.isFinite(splitThresholdSeconds) || splitThresholdSeconds < 0) {
        console.error(`plan-test-shards: --split-above must be a non-negative number, got "${args['split-above']}"`);
        process.exit(2);
    }

    const { commands, splitBuilds, coldTests } = readTurboTestGraph(filterArgs, {
        cwd: resolve(args.cwd ?? process.cwd()),
        restoredBuilds: args['restored-builds'],
    });
    const packages = [...commands.keys()].sort();
    const staticWeights = loadWeights(args.weights ? resolve(args.weights) : DEFAULT_WEIGHTS_PATH);
    const { weights, packingHints, reviews } = analyzeTimings(staticWeights, args.timings, {
        selected: commands, splitThresholdSeconds,
    });
    reportTimingReviews(reviews);
    const broad = args['broad-shards'] === undefined
        ? broadScopeOptions(packages, weights.packages, coldTests, Number(args['broad-if-cold']))
        : { broadShards: Number(args['broad-shards']) };
    const shards = planShards(packages, shardCount, {
        ...weights, splitThresholdSeconds, commands, splitBuilds, ...broad, packingHints,
    });

    const unweighted = packages.filter((p) => typeof weights.packages[p] !== 'number' && !packingHints.has(p));
    console.log(`plan-test-shards: ${packages.length} package(s) with a test task → ${shards.length} shard(s)`);
    if (unweighted.length > 0) {
        console.log(`plan-test-shards: ${unweighted.length} package(s) had no recorded weight (using ${weights.defaultSeconds}s): ${unweighted.slice(0, 10).join(', ')}${unweighted.length > 10 ? ', …' : ''}`);
    }
    for (const s of shards) {
        const wholeCount = s.packages ? s.packages.split(',').length : 0;
        const splitCount = s.splitPackages ? s.splitPackages.split(',').length : 0;
        const splitSuffix = splitCount > 0 ? ` + ${splitCount} split sub-shard(s)` : '';
        console.log(`  shard ${s.index}/${s.total}: ${wholeCount} package(s)${splitSuffix}, ~${s.weight}s`);
    }

    writeGithubOutput('shards', JSON.stringify(shards));
    writeGithubOutput('has_tests', shards.length > 0 ? 'true' : 'false');
    writeGithubOutput('package_count', String(packages.length));

    if (shards.length === 0) {
        console.log('plan-test-shards: no packages in scope have a test task — the test matrix will be skipped.');
    }
}

// Run as a CLI only when invoked directly, so the unit tests can import the pure helpers.
if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
    await main();
}

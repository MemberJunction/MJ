// Read-only shadow replay from repo root (Node 24). Choose successful SQL matrices from the
// same suite revision. Only later runs with a green PostgreSQL job contribute to its holdout.
//   node .github/scripts/integration-shard-audit.mjs --collect RUN_ID ... > /tmp/shards.json
//   node .github/scripts/integration-shard-audit.mjs /tmp/shards.json FIRST_HOLDOUT_RUN_ID
// Collection requires gh. Only run IDs and ordered IT-number -> seconds maps are exported.
// Replay models max summed server bundle time, excluding setup, runner contention, client and
// isolated IT128. A win on both platforms is necessary but insufficient for a rollout.
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    AssignTestsToShard, EstimateTestWeightSeconds, FilterTestsByTransport,
    DEFAULT_TEST_WEIGHT_SECONDS,
} from '../../packages/TestingFramework/Engine/src/utils/suite-sharding.ts';

const root = new URL('../../metadata-optional/integration-test/', import.meta.url);
const read = path => JSON.parse(readFileSync(path, 'utf8'));

/** Matches both append-only universal IDs (e.g. `IT-MJ-0351`, `IT-COMMON-0001`) and legacy `IT\d+` IDs (e.g. `IT30`). */
export const INTEGRATION_TEST_ID_PATTERN = 'IT(?:-[A-Z0-9]+-\\d+|\\d+)';
const TEST_ID_PREFIX_RE = new RegExp(`^(${INTEGRATION_TEST_ID_PATTERN})\\b`);
const LOG_TEST_NAME_RE = new RegExp(`"testName": "(${INTEGRATION_TEST_ID_PATTERN})\\b`);

export function serverTests(metadataRoot = root) {
    const suites = read(new URL('test-suites/.integration-suite.json', metadataRoot));
    const suite = suites.find(row => row.fields.Name === 'Integration Tests — Deterministic');
    const dir = new URL('tests/integration/', metadataRoot);
    const files = readdirSync(dir);
    // Match TestEngine's canonical tie break before invoking the production partitioner.
    const tests = suite.relatedEntities['MJ: Test Suite Tests']
        .map(row => row.fields)
        .filter(row => (row.Status ?? 'Active') === 'Active')
        .map(row => {
            const Name = row.TestID.replace(/^@lookup:MJ: Tests.Name=/, '');
            const ID = TEST_ID_PREFIX_RE.exec(Name)?.[1];
            const file = ID && files.find(name => name.startsWith(`.${ID}-`));
            const test = file && [read(new URL(file, dir))].flat().find(t => t.fields.Name === Name);
            if (!test) throw new Error('Cannot resolve deterministic test metadata');
            return { Name, ID, Sequence: row.Sequence, Configuration: JSON.stringify(test.fields.Configuration) };
        })
        .sort((a, b) => a.Sequence - b.Sequence || a.Name.localeCompare(b.Name));
    if (new Set(tests.map(t => t.ID)).size !== tests.length) throw new Error('Ambiguous IT number');
    return FilterTestsByTransport(tests, 'server').filter(t => t.ID !== 'IT128');
}

function layout(tests, total) {
    const shards = Array.from({ length: total }, (_, i) =>
        AssignTestsToShard(tests, { index: i + 1, total }).map(t => t.ID));
    const ids = shards.flat();
    if (ids.length !== tests.length || new Set(ids).size !== tests.length) throw new Error('Coverage changed');
    return shards;
}

function median(values) {
    values.sort((a, b) => a - b);
    const mid = Math.floor(values.length / 2);
    return values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
}

const rounded = seconds => Number(seconds.toFixed(3));

function longest(shards, times) {
    return Math.max(...shards.map(ids => ids.reduce((s, id) => s + times[id], 0)));
}

function validate(times, shards, run) {
    if (!times || JSON.stringify(Object.keys(times)) !== JSON.stringify(shards.flat()) ||
        !Object.values(times).every(s => Number.isFinite(s) && s >= 0)) {
        throw new Error(`Timing, membership or shard order mismatch for run ${run}`);
    }
}

function validRun(run) {
    return typeof run === 'string' && /^[1-9]\d*$/.test(run) && Number.isSafeInteger(Number(run));
}

export function audit(rows, firstHoldout, tests = serverTests()) {
    if (!validRun(firstHoldout) || !rows.every(r => validRun(r.run)) ||
        new Set(rows.map(r => r.run)).size !== rows.length) throw new Error('Expected unique numeric run IDs');
    const training = rows.filter(r => Number(r.run) < Number(firstHoldout));
    const unseen = rows.filter(r => Number(r.run) >= Number(firstHoldout));
    if (!training.length || !unseen.some(r => r.pg)) throw new Error('Need training and unseen SQL and PG runs');
    const sql = layout(tests, 9);
    const pg = layout(tests, 3);
    for (const row of rows) {
        validate(row.sql, sql, row.run);
        if (row.pg != null) validate(row.pg, pg, row.run);
    }
    // Reapply the Engine table's >=10s median convention. Explicit estimates always win.
    const drift = [];
    const candidate = tests.map(test => {
        const config = JSON.parse(test.Configuration ?? '{}');
        if (Number.isFinite(config.estimatedDurationSeconds) && config.estimatedDurationSeconds > 0) return test;
        const seconds = median(training.map(r => r.sql[test.ID]));
        const proposed = seconds >= 10 ? Math.round(seconds) : DEFAULT_TEST_WEIGHT_SECONDS;
        const current = EstimateTestWeightSeconds(test);
        if (current !== proposed) drift.push({ id: test.ID, current, proposed });
        return { ...test, Configuration: JSON.stringify({ ...config, estimatedDurationSeconds: proposed }) };
    });
    function compare(platform, baseline) {
        const next = layout(candidate, baseline.length);
        const samples = unseen.filter(r => r[platform]).map(row => {
            const before = longest(baseline, row[platform]);
            const after = longest(next, row[platform]);
            return { run: row.run, before: rounded(before), after: rounded(after), saved: rounded(before - after) };
        });
        return { count: samples.length, medianSavedSeconds: rounded(median(samples.map(s => s.saved))), samples };
    }
    const sqlResults = compare('sql', sql);
    const pgResults = compare('pg', pg);
    return {
        serverTests: tests.length, trainingRuns: training.map(r => r.run), drift,
        fasterOnBoth: sqlResults.medianSavedSeconds > 0 && pgResults.medianSavedSeconds > 0,
        sql: sqlResults, pg: pgResults,
    };
}

// Never echo CLI logs, including on a gh failure. Read only test result timing fields.
export function timings(log, allowed) {
    const seconds = {};
    let id;
    for (const line of log.split('\n')) {
        const name = LOG_TEST_NAME_RE.exec(line);
        if (name) id = name[1];
        const duration = /"durationMs": (\d+)/.exec(line);
        if (id && duration) {
            if (allowed.has(id)) {
                if (Object.hasOwn(seconds, id)) throw new Error('Duplicate timing');
                seconds[id] = Number(duration[1]) / 1000;
            }
            id = undefined;
        }
    }
    return seconds;
}

function collect(runs) {
    if (!runs.length || !runs.every(validRun)) throw new Error('Provide numeric workflow run IDs');
    const allowed = new Set(serverTests().map(t => t.ID));
    return runs.map(run => {
        function view(...args) {
            try {
                return execFileSync('gh', ['run', 'view', run, ...args], {
                    encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 128 * 1024 * 1024,
                });
            } catch { throw new Error(`Cannot read run ${run} via gh`); }
        }
        const { jobs } = JSON.parse(view('--json', 'jobs'));
        function log(name) {
            const job = jobs.find(j => j.name === name && j.conclusion === 'success');
            return job && view('--job', String(job.databaseId), '--log');
        }
        const workers = [1, 2, 3].map(i => log(`SQL Server deterministic (${i})`));
        if (!workers.every(Boolean)) throw new Error(`Missing passing server worker for ${run}`);
        const pg = log('Integration (PostgreSQL, deterministic)');
        return { run, sql: timings(workers.join('\n'), allowed), pg: pg ? timings(pg, allowed) : undefined };
    });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const [source, ...args] = process.argv.slice(2);
    if (!source) throw new Error('Expected --collect RUN_ID ... or HISTORY.json FIRST_HOLDOUT_RUN_ID');
    const result = source === '--collect' ? collect(args) : audit(read(source), args[0]);
    console.log(JSON.stringify(result, null, 2));
}

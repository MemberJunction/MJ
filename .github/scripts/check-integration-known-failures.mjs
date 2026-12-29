#!/usr/bin/env node
/**
 * Ratchet for the PostgreSQL deterministic integration tier.
 *
 * integration.yml runs this on PRs, nightly, on demand and at release. pg-migrations.yml uses
 * it for the PostgreSQL 17 smoke subset. Each test name counts once across shards and repeats.
 *
 * - a failing check that is NOT on the known-failures list fails the job (a regression);
 * - a check on the list that now PASSES also fails the job, so the list is shortened in the same
 *   pull request that fixed it and can only shrink;
 * - a listed check that did not run (skipped, or its bundle was filtered out) is reported, not
 *   failed: absence is not evidence either way;
 * - a check on the separate `Flaky` list (one whose outcome follows runner speed, such as a timing
 *   ratio or a bundle that runs near its time budget) is reported but never fails the job in either
 *   direction, so the ratchet stays stable without hiding it in the backlog.
 *
 * A skip the suite's own skip gate does not allow (`details.SkipAllowed === false`) counts as a
 * failure, as it does for that gate.
 *
 * - with `--parity-gap=<file>` (written by prune-pg-parity-gap.mjs: `entity\t<entity>` and
 *   `field\t<entity>\t<column>` lines, for what is missing from PostgreSQL), an unlisted failure is
 *   attributed to that parity gap, reported and not failed, only when its message carries one of the
 *   errors a missing entity or column raises, naming that entity or column:
 *     `Entity <entity> not found in metadata`,
 *     `No record found in 'MJ: Entities' where Name='<entity>'`,
 *     `Field <column> does not exist on <entity>`,
 *     PostgreSQL's `column "<column>" does not exist` and `column <alias>.<column> does not exist`.
 *   A message that only mentions a missing name (a permission error, say) still fails the job, as
 *   does every other unlisted failure.
 *
 * Input: the JSON files `mj test suite --output` writes (one per shard), or `mj test run --output`. A failure is keyed by its
 * check ID (`bundle.CHECK`). A bundle that fails before any check runs reports one result whose ID
 * is not a check ID (`gate`, `setup`, ...); it is keyed as `<test name>#<id>` instead.
 *
 * An empty shard or run always fails. --require-mutation-active also rejects mutation-gated skips, even in
 * otherwise passing bundles. --min-passed-bundles=N optionally sets a floor on distinct passes.
 */
import { appendFileSync, readFileSync, existsSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const CHECK_ID = /^[a-z0-9][a-z0-9-]*\.[A-Za-z0-9_-]+$/;

/** The key a result is tracked under: its check ID, or the test name for a bundle-level result. */
export function resultKey(testName, oracleType) {
    return CHECK_ID.test(oracleType) ? oracleType : `${testName}#${oracleType}`;
}

function testsIn(resultFile) {
    // mj test run writes a top-level array when RepeatCount > 1.
    if (Array.isArray(resultFile)) return resultFile;
    return resultFile.testResults ?? (resultFile.testName ? [resultFile] : []);
}

/**
 * Every check outcome in one result file, as `{ Key, Outcome, Message }`. Reads a suite run
 * (`mj test suite --output`, a `testResults` array) or one or more iterations of `mj test run`.
 */
export function collectOutcomes(resultFile) {
    const outcomes = [];
    for (const test of testsIn(resultFile)) {
        const oracles = test.oracleResults ?? [];
        if (oracles.length === 0 && test.status !== 'Passed' && test.status !== 'Skipped') {
            outcomes.push({ Key: `${test.testName}#bundle`, Outcome: 'failed', Message: String(test.errorMessage ?? test.status) });
            continue;
        }
        for (const oracle of oracles) {
            const skipped = oracle.details?.Skipped === true;
            // The suite's skip gate fails a run on a skip not on its allowlist (`SkipAllowed: false`),
            // so a skip-as-pass cannot hide a check. Counting it as a failure here keeps that guard.
            const unexpectedSkip = skipped && oracle.details?.SkipAllowed === false;
            const outcome = oracle.passed === false || unexpectedSkip ? 'failed' : skipped ? 'skipped' : 'passed';
            outcomes.push({ Key: resultKey(test.testName, oracle.oracleType), Outcome: outcome, Message: String(oracle.message ?? '') });
        }
    }
    return outcomes;
}

/** Escapes a string for use inside a RegExp. */
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Reads a parity-gap file: `entity\t<entity>` and `field\t<entity>\t<column>` lines.
 * @returns {{ Entities: string[], Fields: { Entity: string, Field: string }[] }}
 */
export function readParityGap(text) {
    const gap = { Entities: [], Fields: [] };
    for (const line of text.split('\n').map((l) => l.replace(/\r$/, '')).filter((l) => l.trim() !== '')) {
        const [kind, ...rest] = line.split('\t');
        if (kind === 'entity' && rest.length === 1 && rest[0].trim()) gap.Entities.push(rest[0].trim());
        else if (kind === 'field' && rest.length === 2 && rest[0].trim() && rest[1].trim()) gap.Fields.push({ Entity: rest[0].trim(), Field: rest[1].trim() });
        else throw new Error(`Unreadable parity-gap line: "${line}"`);
    }
    return gap;
}

/**
 * The patterns of the errors a missing entity or column raises, each naming what is missing. Only
 * these attribute a failure to the gap: a message that merely mentions a missing name does not.
 */
export function parityGapPatterns(gap) {
    const quoted = (name) => `["']?${escapeRegExp(name)}["']?`;
    const patterns = [];
    for (const entity of gap?.Entities ?? []) {
        patterns.push(new RegExp(`\\bEntity ${quoted(entity)} not found in metadata`, 'i'));
        patterns.push(new RegExp(`No record found in 'MJ: Entities' where Name='${escapeRegExp(entity)}'`, 'i'));
    }
    for (const { Entity, Field } of gap?.Fields ?? []) {
        patterns.push(new RegExp(`\\bField ${quoted(Field)} does not exist on ${quoted(Entity)}`, 'i'));
        // PostgreSQL names the column, not the entity: `column "X"`, or `column alias.X` with no quotes.
        patterns.push(new RegExp(`\\bcolumn (?:"${escapeRegExp(Field)}"|[A-Za-z0-9_]+\\.${escapeRegExp(Field)}) does not exist`, 'i'));
    }
    return patterns;
}

/**
 * Compares a run with the known-failures list. A key that fails in any shard counts as failed; one
 * that passes in some shard and fails in none counts as passed.
 */
export function compareWithKnownFailures(outcomes, knownFailures, flaky = {}, gap = null) {
    const patterns = parityGapPatterns(gap);
    return compareChecks(outcomes, knownFailures, flaky, check => patterns.some(p => p.test(check.Message)));
}

function compareChecks(outcomes, knownFailures, flaky, causedByGap) {
    const byKey = new Map();
    for (const o of outcomes) {
        const prev = byKey.get(o.Key);
        if (!prev || o.Outcome === 'failed' || (o.Outcome === 'passed' && prev.Outcome === 'skipped')) {
            byKey.set(o.Key, o);
        }
    }
    const known = new Set(Object.keys(knownFailures));
    const flakyKeys = new Set(Object.keys(flaky));
    const newFailures = [];
    const fixed = [];
    const notRun = [];
    const flakyFailed = [];
    const gapFailures = [];
    for (const [key, o] of byKey) {
        if (flakyKeys.has(key)) {
            if (o.Outcome === 'failed') flakyFailed.push(key);
            continue;
        }
        if (o.Outcome === 'failed' && !known.has(key)) {
            if (causedByGap(o)) gapFailures.push(o);
            else newFailures.push(o);
        }
        if (o.Outcome === 'passed' && known.has(key)) fixed.push(key);
    }
    for (const key of known) {
        const o = byKey.get(key);
        if (!o || o.Outcome === 'skipped') notRun.push(key);
    }
    const stillFailing = [...known].filter((k) => byKey.get(k)?.Outcome === 'failed');
    return { NewFailures: newFailures, Fixed: fixed, NotRun: notRun, StillFailing: stillFailing, FlakyFailed: flakyFailed, GapFailures: gapFailures, Checked: byKey.size };
}

// Inspect the original oracles before reducing by check ID. A pass in another shard must
// never hide a mutation skip, including a whole-test "gate" result from an older driver.
function isMutationSkip(oracle) {
    // Older drivers only supplied a reason. Fixture errors can also mention RUN_MUTATION_TESTS.
    const gateMessage = /^(?:skipped:\s*)?(?:mutation-gated\b|(?:the )?mutation tier is off \(RUN_MUTATION_TESTS\)|RUN_MUTATION_TESTS not set\b)/i;
    return oracle.details?.SkipGate === 'mutation'
        || (oracle.details?.Skipped === true && gateMessage.test(oracle.message));
}

function collectBundle(test) {
    if (!test.testName) throw new Error('Missing testName in bundle result');
    const mutationSkips = [];
    const oracleResults = (test.oracleResults ?? []).map(oracle => {
        if (!isMutationSkip(oracle)) return oracle;
        mutationSkips.push(resultKey(test.testName, oracle.oracleType));
        // A structured mutation gate alone is enough evidence of a skip.
        return { ...oracle, details: { ...oracle.details, Skipped: true } };
    });
    const checks = collectOutcomes({ ...test, oracleResults });
    // A timeout or driver error can occur after some successful checks. Only synthesize a
    // failure when no check already explains the status (it may be a known failure).
    if (test.status && !['Passed', 'Skipped'].includes(test.status) && !checks.some(c => c.Outcome === 'failed')) {
        checks.push({ Key: `${test.testName}#bundle`, Outcome: 'failed', Message: String(test.errorMessage ?? test.status) });
    }
    return { Name: test.testName, Checks: checks, MutationSkips: mutationSkips };
}

/** Merge repeated test names. Any failure outranks a pass, and a pass outranks an allowed skip. */
function countBundles(bundles, isUnexpected) {
    const byName = new Map();
    for (const { Name, Checks } of bundles) {
        const bundle = byName.get(Name) ?? { Passed: false, Failed: false, Unexpected: false };
        // Only an executed check can earn a pass, even when the CLI reports status Passed.
        for (const check of Checks) {
            if (check.Outcome === 'passed') bundle.Passed = true;
            if (check.Outcome === 'failed') {
                bundle.Failed = true;
                if (isUnexpected(check)) bundle.Unexpected = true;
            }
        }
        byName.set(Name, bundle);
    }
    const counts = { Total: byName.size, Passed: 0, Failed: 0, Skipped: 0, Unexpected: 0, KnownOnly: 0 };
    for (const bundle of byName.values()) {
        if (bundle.Failed) {
            counts.Failed++;
            if (bundle.Unexpected) counts.Unexpected++;
            else counts.KnownOnly++;
        } else if (bundle.Passed) counts.Passed++;
        else counts.Skipped++;
    }
    return counts;
}

function mutationSkipCount(skips) {
    return `${skips.length} mutation-gated ${skips.length === 1 ? 'skip' : 'skips'}`;
}

// The check ratchet retains the last failing message per key. Put gap errors first so
// they can never mask an independent regression. Keep the individual occurrences for
// the shard rows, where the same key may legitimately have different failure causes.
function compareShards(checks, list, gap) {
    const patterns = parityGapPatterns(gap);
    const gapErrors = new Set(checks.filter(c => c.Outcome === 'failed' && patterns.some(p => p.test(c.Message))));
    const ordered = gapErrors.size ? [...gapErrors, ...checks.filter(c => !gapErrors.has(c))] : checks;
    const result = compareChecks(ordered, list.KnownFailures ?? {}, list.Flaky ?? {}, c => gapErrors.has(c));
    const unexpectedKeys = new Set(result.NewFailures.map(c => c.Key));
    return { result, isUnexpected: check => unexpectedKeys.has(check.Key) && !gapErrors.has(check) };
}

function summarizeRun(shards, { list, gap, requireMutation, minPassed }, problems) {
    const bundles = shards.flatMap(shard => shard.Bundles);
    const checks = bundles.flatMap(bundle => bundle.Checks);
    const { result, isUnexpected } = compareShards(checks, list, gap);
    const counts = countBundles(bundles, isUnexpected);
    const mutationSkips = bundles.flatMap(bundle => bundle.MutationSkips);
    if (counts.Total === 0) problems.push('No bundles were reported. The integration run is empty.');
    if (minPassed !== undefined && counts.Passed < minPassed) {
        problems.push(`Passing bundle count ${counts.Passed} is below the minimum of ${minPassed}.`);
    }
    if (requireMutation && mutationSkips.length) {
        problems.push(`Found ${mutationSkipCount(mutationSkips)} despite requiring RUN_MUTATION_TESTS=1.`);
    }
    return {
        ...result,
        Bundles: counts,
        Shards: shards.map(shard => ({ Name: shard.Name, ...countBundles(shard.Bundles, isUnexpected) })),
        MutationSkips: mutationSkips,
        RequireMutation: requireMutation,
        MinPassed: minPassed,
        Problems: problems,
    };
}

function mutationStatus(result) {
    const mode = result.RequireMutation ? 'required (RUN_MUTATION_TESTS=1)' : 'not required';
    return `Mutation tier ${mode} — ${mutationSkipCount(result.MutationSkips)}`;
}

/** Human-readable report; returns the process exit code. */
export function report(result, log = console.log) {
    if (result.Bundles) {
        const b = result.Bundles;
        log(`Bundles: ${b.Passed} passed, ${b.Failed} failed, ${b.Skipped} skipped (${b.Total} total). ` +
            `Failures: ${b.Unexpected} unexpected, ${b.KnownOnly} known/gap/flaky only.`);
        log(mutationStatus(result));
        for (const problem of result.Problems) log(`::error::${problem}`);
        if (result.RequireMutation) {
            for (const key of result.MutationSkips) log(`  ✗ ${key} (mutation-gated)`);
        }
    }
    log(`Checked ${result.Checked} results: ${result.StillFailing.length} known failures still failing, ${result.NewFailures.length} new, ${result.Fixed.length} fixed.`);
    if ((result.FlakyFailed ?? []).length > 0) {
        log(`\n${result.FlakyFailed.length} check(s) on the flaky list failed this time (not gating):`);
        for (const key of result.FlakyFailed) log(`  ~ ${key}`);
    }
    if ((result.GapFailures ?? []).length > 0) {
        log(`\n${result.GapFailures.length} check(s) failed with the error of an entity or column missing from PostgreSQL (the parity gap; not gating):`);
        for (const o of result.GapFailures) log(`  ~ ${o.Key}: ${o.Message.slice(0, 300)}`);
    }
    if (result.NotRun.length > 0) {
        log(`\n${result.NotRun.length} known failure(s) did not run this time (skipped or not selected):`);
        for (const key of result.NotRun) log(`  - ${key}`);
    }
    if (result.Fixed.length > 0) {
        log(`\n${result.Fixed.length} check(s) on the known-failures list now pass. Remove them from the list in this pull request:`);
        for (const key of result.Fixed) log(`  ✓ ${key}`);
    }
    if (result.NewFailures.length > 0) {
        log(`\n${result.NewFailures.length} check(s) failed that are not on the known-failures list:`);
        for (const o of result.NewFailures) log(`  ✗ ${o.Key}: ${o.Message.slice(0, 300)}`);
    }
    return result.NewFailures.length > 0 || result.Fixed.length > 0 || result.Problems?.length ? 1 : 0;
}

// Keep multi-line errors and test names inside their Markdown list item or table cell.
function markdown(text) {
    return text.replace(/\s+/g, ' ').replace(/[\\`*_[\]<>|]/g, '\\$&');
}

function bundleRow(name, counts) {
    return `| ${name} | ${counts.Total} | ${counts.Passed} | ${counts.Failed} | ${counts.Skipped} | ${counts.Unexpected} | ${counts.KnownOnly} |`;
}

function renderSummary(result, title, exitCode) {
    const lines = [
        `## ${markdown(title)}`,
        '',
        `**Ratchet ${exitCode ? 'failed' : 'passed'}** · ${mutationStatus(result)}`,
        '',
        '| Bundles | Total | Passed | Failed | Skipped | Unexpected failures | Known/gap/flaky only |',
        '|---|---:|---:|---:|---:|---:|---:|',
        bundleRow('**All shards**', result.Bundles),
        ...result.Shards.map(shard => bundleRow(markdown(shard.Name), shard)),
        '',
        '| Checks | New failures | Known failures | Fixed | Not run | Parity gap | Flaky failures |',
        '|---:|---:|---:|---:|---:|---:|---:|',
        `| ${result.Checked} | ${result.NewFailures.length} | ${result.StillFailing.length} | ${result.Fixed.length} | ${result.NotRun.length} | ${result.GapFailures.length} | ${result.FlakyFailed.length} |`,
    ];
    if (result.MinPassed !== undefined) lines.push('', `Minimum passing bundles: ${result.MinPassed}`);

    function details(label, items) {
        if (!items.length) return;
        lines.push('', `### ${label}`, '');
        for (const item of items) {
            const text = typeof item === 'string' ? item : `${item.Key} — ${item.Message.slice(0, 300)}`;
            lines.push(`- ${markdown(text)}`);
        }
    }
    details('Run errors', result.Problems);
    details('New failures', result.NewFailures);
    details('Fixed checks — remove from the baseline', result.Fixed);
    if (result.RequireMutation) details('Mutation-gated skips', result.MutationSkips);
    details('Known failures', result.StillFailing);
    details('Parity gap failures', result.GapFailures);
    details('Flaky failures', result.FlakyFailed);
    details('Known failures that did not run', result.NotRun);
    return lines.join('\n') + '\n';
}

function readOptions(argv) {
    const { values, positionals: [listPath, ...shardPaths] } = parseArgs({
        args: argv,
        allowPositionals: true,
        options: {
            'parity-gap': { type: 'string' },
            'failed-run': { type: 'string', multiple: true },
            summary: { type: 'string' },
            title: { type: 'string', default: 'PostgreSQL integration results' },
            'require-mutation-active': { type: 'boolean', default: false },
            'min-passed-bundles': { type: 'string' },
        },
    });
    if (!listPath || !shardPaths.length) {
        throw new Error('Usage: check-integration-known-failures.mjs [--parity-gap=<file>] [--failed-run=<file>] [--summary=<file>] [--title=<text>] ' +
            '[--require-mutation-active] [--min-passed-bundles=<N>] <known-failures.json> <shard.json>...');
    }
    const floor = values['min-passed-bundles'];
    if (floor !== undefined && (!/^\d+$/.test(floor) || !Number.isSafeInteger(Number(floor)))) {
        throw new Error('--min-passed-bundles must be an integer >= 0');
    }
    const gapPath = values['parity-gap'];
    if (gapPath !== undefined && !existsSync(gapPath)) throw new Error(`The parity-gap file ${gapPath} is missing.`);
    const gap = gapPath ? readParityGap(readFileSync(gapPath, 'utf8')) : null;
    const list = JSON.parse(readFileSync(listPath, 'utf8'));
    const overlap = Object.keys(list.Flaky ?? {}).filter(k => k in (list.KnownFailures ?? {}));
    if (overlap.length) {
        throw new Error(`These checks are on both the KnownFailures and Flaky lists; keep each on one: ${overlap.join(', ')}`);
    }
    return {
        list, gap, shardPaths, summary: values.summary, title: values.title,
        failedRuns: new Set(values['failed-run']),
        requireMutation: values['require-mutation-active'],
        minPassed: floor === undefined ? undefined : Number(floor),
    };
}

function main(argv) {
    let options;
    try {
        options = readOptions(argv);
    } catch (error) {
        console.error(error.message);
        return 2;
    }
    const { shardPaths, summary, title } = options;
    const shards = [];
    const problems = [];
    for (const path of shardPaths) {
        try {
            const file = JSON.parse(readFileSync(path, 'utf8'));
            const bundles = testsIn(file).map(collectBundle);
            shards.push({ Name: basename(path), Bundles: bundles });
            if (!bundles.length) {
                problems.push(`Shard result ${basename(path)} is empty. No bundles were reported.`);
            } else if (options.failedRuns.has(path) && !bundles.some(b => b.Checks.some(c => c.Outcome === 'failed'))) {
                // mj test run writes JSON before the CLI skip gate checks for missing results.
                // A recorded failure goes through the baseline, but an unexplained exit must block.
                problems.push(`mj test run failed for ${basename(path)} without a recorded failure. Check the CLI skip gate and logs.`);
            }
        } catch (error) {
            // Still publish the other shards' counts when a worker crashed.
            problems.push(`Shard result ${path} is missing or unreadable: ${error.message}`);
        }
    }
    const result = summarizeRun(shards, options, problems);
    const exitCode = report(result);
    if (summary?.trim()) appendFileSync(summary, renderSummary(result, title, exitCode));
    return exitCode;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    process.exit(main(process.argv.slice(2)));
}

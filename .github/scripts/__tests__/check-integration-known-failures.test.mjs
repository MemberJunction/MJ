import { afterAll, describe, it, expect } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { resultKey, collectOutcomes, compareWithKnownFailures, report, readParityGap, parityGapPatterns } from '../check-integration-known-failures.mjs';

const SCRIPT = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'check-integration-known-failures.mjs');

const oracle = (oracleType, passed, skipped = false, message = '', skipAllowed = true) => ({
    oracleType,
    passed,
    message,
    details: skipped ? { Skipped: true, SkipAllowed: skipAllowed } : {},
});
const suiteRun = (...tests) => ({ testResults: tests });
const test = (testName, status, ...oracleResults) => ({ testName, status, oracleResults });

describe('resultKey', () => {
    it('uses the check ID when the result is a check', () => {
        expect(resultKey('IT87 - Nested Transactions', 'nested-transactions.NT8b')).toBe('nested-transactions.NT8b');
    });

    it('prefixes the test name for a bundle-level result', () => {
        expect(resultKey('IT52 - Search', 'gate')).toBe('IT52 - Search#gate');
    });
});

describe('collectOutcomes', () => {
    it('classifies passed, failed and skipped checks', () => {
        const outcomes = collectOutcomes(suiteRun(
            test('IT1', 'Failed', oracle('a.A1', true), oracle('a.A2', false), oracle('a.A3', true, true)),
        ));
        expect(outcomes.map((o) => [o.Key, o.Outcome])).toEqual([
            ['a.A1', 'passed'],
            ['a.A2', 'failed'],
            ['a.A3', 'skipped'],
        ]);
    });

    it('counts a skip the skip gate does not allow as a failure', () => {
        const outcomes = collectOutcomes(suiteRun(test('IT1', 'Passed', oracle('a.A1', true, true, 'SKIPPED: no pool', false))));
        expect(outcomes.map((o) => o.Outcome)).toEqual(['failed']);
    });

    it('records a bundle that failed before any check ran', () => {
        const outcomes = collectOutcomes(suiteRun(test('IT9 - Broken', 'Error')));
        expect(outcomes).toEqual([{ Key: 'IT9 - Broken#bundle', Outcome: 'failed', Message: 'Error' }]);
    });

    it('reads a single test run as well as a suite run', () => {
        const outcomes = collectOutcomes(test('IT1', 'Failed', oracle('a.A1', false)));
        expect(outcomes.map((o) => [o.Key, o.Outcome])).toEqual([['a.A1', 'failed']]);
    });

    it('does not invent checks for passed or skipped bundles with zero oracles', () => {
        expect(collectOutcomes(suiteRun(test('IT9', 'Skipped'), test('IT10', 'Passed')))).toEqual([]);
    });
});

describe('compareWithKnownFailures', () => {
    const outcomes = [
        { Key: 'a.A1', Outcome: 'failed', Message: 'known' },
        { Key: 'a.A2', Outcome: 'failed', Message: 'new' },
        { Key: 'a.A3', Outcome: 'passed', Message: '' },
        { Key: 'a.A4', Outcome: 'skipped', Message: '' },
    ];
    const known = { 'a.A1': 'reason', 'a.A3': 'reason', 'a.A4': 'reason', 'a.A5': 'reason' };

    it('separates new failures, fixed checks and checks that did not run', () => {
        const result = compareWithKnownFailures(outcomes, known);
        expect(result.NewFailures.map((o) => o.Key)).toEqual(['a.A2']);
        expect(result.Fixed).toEqual(['a.A3']);
        expect(result.NotRun.sort()).toEqual(['a.A4', 'a.A5']);
        expect(result.StillFailing).toEqual(['a.A1']);
    });

    it('counts a check as failed when any shard failed it', () => {
        const result = compareWithKnownFailures(
            [{ Key: 'a.A1', Outcome: 'passed', Message: '' }, { Key: 'a.A1', Outcome: 'failed', Message: 'x' }],
            {},
        );
        expect(result.NewFailures.map((o) => o.Key)).toEqual(['a.A1']);
    });

    it('never gates on a flaky check, whether it fails or passes', () => {
        const result = compareWithKnownFailures(
            [{ Key: 'a.F1', Outcome: 'failed', Message: 'slow' }, { Key: 'a.F2', Outcome: 'passed', Message: '' }],
            {},
            { 'a.F1': 'timing', 'a.F2': 'timing' },
        );
        expect(result.NewFailures).toEqual([]);
        expect(result.Fixed).toEqual([]);
        expect(result.FlakyFailed).toEqual(['a.F1']);
        expect(report(result, () => {})).toBe(0);
    });

    const GAP = { Entities: ['MJ: Agent Channels'], Fields: [{ Entity: 'MJ: AI Agents', Field: 'BaseAgentID' }] };
    const failed = (Key, Message) => ({ Key, Outcome: 'failed', Message });

    it('attributes the errors a missing entity or column raises, naming one the gap holds, and does not gate on them', () => {
        const result = compareWithKnownFailures(
            [
                failed('a.E1', 'Open Agent Channel failed: Entity MJ: Agent Channels not found in metadata or could not be created'),
                failed('a.E2', `Lookup failed: No record found in 'MJ: Entities' where Name='MJ: Agent Channels'`),
                failed('a.F1', 'Field BaseAgentID does not exist on MJ: AI Agents'),
                failed('a.F2', 'column "BaseAgentID" does not exist'),
                failed('a.F3', 'column a.BaseAgentID does not exist'),
            ],
            {},
            {},
            GAP,
        );
        expect(result.NewFailures).toEqual([]);
        expect(result.GapFailures.map((o) => o.Key)).toEqual(['a.E1', 'a.E2', 'a.F1', 'a.F2', 'a.F3']);
        expect(report(result, () => {})).toBe(0);
    });

    it('still gates on an unrelated error that mentions a missing entity or column by name', () => {
        const result = compareWithKnownFailures(
            [
                failed('a.P1', 'Permission denied: user cannot read MJ: Agent Channels'),
                failed('a.P2', 'Save failed for MJ: AI Agents: BaseAgentID must reference an active agent'),
                failed('a.P3', 'Entity MJ: Agent Channels could not be saved: deadlock detected'),
            ],
            {},
            {},
            GAP,
        );
        expect(result.GapFailures).toEqual([]);
        expect(result.NewFailures.map((o) => o.Key)).toEqual(['a.P1', 'a.P2', 'a.P3']);
        expect(report(result, () => {})).toBe(1);
    });

    it('matches only the affected entity and column', () => {
        const result = compareWithKnownFailures(
            [
                failed('a.C1', 'column "BaseAgentIDs" does not exist'),
                failed('a.C4', 'column a.BaseAgentIDs does not exist'),
                failed('a.C5', 'column a."BaseAgentID" does not exist'),
                failed('a.C2', 'Field BaseAgentID does not exist on MJ: Actions'),
                failed('a.C3', 'Entity MJ: Agent Channel Participants not found in metadata'),
            ],
            {},
            {},
            GAP,
        );
        expect(result.GapFailures).toEqual([]);
        expect(result.NewFailures.map((o) => o.Key)).toEqual(['a.C1', 'a.C4', 'a.C5', 'a.C2', 'a.C3']);
    });

    it('attributes nothing to a gap when nothing is missing', () => {
        const result = compareWithKnownFailures([failed('a.R1', 'Entity MJ: Agent Channels not found in metadata')], {});
        expect(result.GapFailures).toEqual([]);
        expect(result.NewFailures.map((o) => o.Key)).toEqual(['a.R1']);
    });

    it('reads a parity-gap file, and refuses a line it does not understand', () => {
        expect(readParityGap('entity\tMJ: Agent Channels\nfield\tMJ: AI Agents\tBaseAgentID\n')).toEqual(GAP);
        expect(() => readParityGap('MJ: Agent Channels\n')).toThrow(/Unreadable parity-gap line/);
        expect(parityGapPatterns(null)).toEqual([]);
    });

    it('lets a pass in one shard outrank a skip in another', () => {
        const result = compareWithKnownFailures(
            [{ Key: 'a.A1', Outcome: 'skipped', Message: '' }, { Key: 'a.A1', Outcome: 'passed', Message: '' }],
            { 'a.A1': 'reason' },
        );
        expect(result.Fixed).toEqual(['a.A1']);
    });
});

describe('report', () => {
    const quiet = () => {};

    it('fails on a new failure', () => {
        expect(report({ NewFailures: [{ Key: 'a.A2', Message: 'x' }], Fixed: [], NotRun: [], StillFailing: [], Checked: 1 }, quiet)).toBe(1);
    });

    it('fails when a known failure now passes, so the list shrinks', () => {
        expect(report({ NewFailures: [], Fixed: ['a.A3'], NotRun: [], StillFailing: [], Checked: 1 }, quiet)).toBe(1);
    });

    it('passes when every failure is known, even if some did not run', () => {
        expect(report({ NewFailures: [], Fixed: [], NotRun: ['a.A4'], StillFailing: ['a.A1'], Checked: 2 }, quiet)).toBe(0);
    });
});

describe('CLI', () => {
    const dir = mkdtempSync(join(tmpdir(), 'known-failures-'));
    afterAll(() => rmSync(dir, { recursive: true, force: true }));
    const listPath = join(dir, 'list.json');
    const shardPath = join(dir, 'shard.json');
    writeFileSync(listPath, JSON.stringify({ KnownFailures: { 'a.A1': 'reason' } }));
    writeFileSync(shardPath, JSON.stringify(suiteRun(test('IT1', 'Failed', oracle('a.A1', false), oracle('a.A2', true)))));

    it('exits 0 when the only failure is known', () => {
        expect(spawnSync(process.execPath, [SCRIPT, listPath, shardPath]).status).toBe(0);
    });

    it('exits 1 when a shard result is missing, since the run cannot be judged', () => {
        expect(spawnSync(process.execPath, [SCRIPT, listPath, join(dir, 'missing.json')]).status).toBe(1);
    });

    it('exits 2 when a check is on both lists', () => {
        const both = join(dir, 'both.json');
        writeFileSync(both, JSON.stringify({ KnownFailures: { 'a.A1': 'r' }, Flaky: { 'a.A1': 'r' } }));
        expect(spawnSync(process.execPath, [SCRIPT, both, shardPath]).status).toBe(2);
    });

    it('exits 0 when the only unlisted failure is a gap error, and 1 without the gap file', () => {
        const gapShard = join(dir, 'gap-shard.json');
        const gapFile = join(dir, 'gap.txt');
        writeFileSync(gapShard, JSON.stringify(suiteRun(test('IT2', 'Failed', oracle('a.A3', false, false, 'Entity MJ: Agent Channels not found in metadata')))));
        writeFileSync(gapFile, 'entity\tMJ: Agent Channels\n');
        expect(spawnSync(process.execPath, [SCRIPT, `--parity-gap=${gapFile}`, listPath, gapShard]).status).toBe(0);
        expect(spawnSync(process.execPath, [SCRIPT, listPath, gapShard]).status).toBe(1);
    });

    it('exits 1 when the only unlisted failure merely mentions a missing entity', () => {
        const shard = join(dir, 'mention-shard.json');
        const gapFile = join(dir, 'gap-mention.txt');
        writeFileSync(shard, JSON.stringify(suiteRun(test('IT3', 'Failed', oracle('a.A4', false, false, 'Permission denied on MJ: Agent Channels')))));
        writeFileSync(gapFile, 'entity\tMJ: Agent Channels\n');
        expect(spawnSync(process.execPath, [SCRIPT, `--parity-gap=${gapFile}`, listPath, shard]).status).toBe(1);
    });

    it('exits 2 when the parity-gap file is missing or unreadable', () => {
        expect(spawnSync(process.execPath, [SCRIPT, `--parity-gap=${join(dir, 'nope.txt')}`, listPath, shardPath]).status).toBe(2);
        const bad = join(dir, 'bad-gap.txt');
        writeFileSync(bad, 'MJ: Agent Channels\n');
        expect(spawnSync(process.execPath, [SCRIPT, `--parity-gap=${bad}`, listPath, shardPath]).status).toBe(2);
    });

    it('exits 2 without arguments', () => {
        expect(spawnSync(process.execPath, [SCRIPT]).status).toBe(2);
    });
});

describe('bundle ratchet and step summary', () => {
    const root = mkdtempSync(join(tmpdir(), 'bundle-ratchet-'));
    afterAll(() => rmSync(root, { recursive: true, force: true }));

    function run(shards, { flags = [], list = {}, gap = '', summary = true } = {}) {
        const dir = mkdtempSync(join(root, 'run-'));
        const summaryPath = join(dir, 'step summary.md');
        const args = [SCRIPT, ...flags];
        if (summary) {
            writeFileSync(summaryPath, 'Earlier step output\n');
            args.push(`--summary=${summaryPath}`);
        }
        if (gap) {
            const gapFile = join(dir, 'gap.txt');
            writeFileSync(gapFile, gap);
            args.push(`--parity-gap=${gapFile}`);
        }
        writeFileSync(join(dir, 'list.json'), JSON.stringify(list));
        args.push(join(dir, 'list.json'));
        shards.forEach((shard, i) => {
            const path = join(dir, `shard-${i}.json`);
            if (shard !== undefined) writeFileSync(path, typeof shard === 'string' ? shard : JSON.stringify(shard));
            args.push(path);
        });
        const result = spawnSync(process.execPath, args, {
            encoding: 'utf8',
            env: { ...process.env, GITHUB_STEP_SUMMARY: summaryPath },
        });
        return { ...result, markdown: existsSync(summaryPath) ? readFileSync(summaryPath, 'utf8') : null };
    }

    it('distinguishes an executed pass, all skipped checks, and a zero-check status', () => {
        const result = run([suiteRun(
            test('IT1', 'Passed', oracle('a.P', true), oracle('a.S', true, true)),
            test('IT2', 'Passed', oracle('b.S', true, true)),
            test('IT3', 'Skipped'),
            test('IT4', 'Passed'),
        )], { flags: ['--title=Nightly PG'] });
        expect(result.status, result.stderr).toBe(0);
        expect(result.stdout).toContain('Bundles: 1 passed, 0 failed, 3 skipped (4 total)');
        expect(result.stdout).toContain('Checked 3 results:');
        expect(result.markdown).toContain('Earlier step output\n## Nightly PG');
        expect(result.markdown).toContain('**Ratchet passed**');
        expect(result.markdown).toContain('| **All shards** | 4 | 1 | 0 | 3 | 0 | 0 |');
    });

    it('does not let a zero-check pass satisfy the minimum', () => {
        const result = run([test('IT1', 'Passed')], { flags: ['--min-passed-bundles=1'] });
        expect(result.status).toBe(1);
        expect(result.markdown).toContain('Passing bundle count 0 is below the minimum of 1.');
        expect(result.markdown).toContain('| shard-0.json | 1 | 0 | 0 | 1 | 0 | 0 |');
    });

    it('judges every iteration in a test run array, counting the bundle once', () => {
        const pass = test('IT1', 'Passed', oracle('a.A', true));
        const result = run([[pass, test('IT1', 'Failed', oracle('a.A', false, false, 'second iteration')), pass]]);
        expect(result.status).toBe(1);
        expect(result.markdown).toContain('a.A — second iteration');
        expect(result.markdown).toContain('| shard-0.json | 1 | 0 | 1 | 0 | 1 | 0 |');
    });

    it('counts distinct bundles across suite and single-test shards with failure > pass > skip', () => {
        const result = run([
            suiteRun(test('IT1', 'Skipped'), test('IT2', 'Passed', oracle('b.B', true))),
            suiteRun(test('IT1', 'Passed', oracle('a.A', true)), test('IT2', 'Failed', oracle('b.B', false))),
            test('IT2', 'Passed', oracle('b.B', true)),
        ]);
        expect(result.status).toBe(1);
        expect(result.markdown).toContain('| **All shards** | 2 | 1 | 1 | 0 | 1 | 0 |');
        expect(result.markdown).toContain('| shard-0.json | 2 | 1 | 0 | 1 | 0 | 0 |');
        expect(result.markdown).toContain('| shard-1.json | 2 | 1 | 1 | 0 | 1 | 0 |');
        expect(result.markdown).toContain('| shard-2.json | 1 | 1 | 0 | 0 | 0 | 0 |');
        expect(result.stdout).toContain('Checked 2 results:');
    });

    const list = { KnownFailures: { 'a.A': 'known', 'b.B': 'pending' }, Flaky: { 'c.C': 'timing' } };
    const gap = 'field\tMJ: Agents\tMissingID\n';
    const baseline = suiteRun(
        test('IT1', 'Failed', oracle('a.A', false)),
        test('IT3', 'Failed', oracle('c.C', false)),
        test('IT4', 'Failed', oracle('d.D', false, false, 'column "MissingID" does not exist')),
    );

    it('reports known, flaky and parity failures as failed bundles without blocking', () => {
        const result = run([baseline], { list, gap });
        expect(result.status).toBe(0);
        expect(result.stdout).toContain('0 passed, 3 failed, 0 skipped');
        expect(result.stdout).toContain('0 unexpected, 3 known/gap/flaky only');
        expect(result.markdown).toContain('| **All shards** | 3 | 0 | 3 | 0 | 0 | 3 |');
        expect(result.markdown).toContain('| 3 | 0 | 1 | 0 | 1 | 1 | 1 |');
        expect(result.markdown).toContain('### Known failures\n\n- a.A');
        expect(result.markdown).toContain('### Known failures that did not run\n\n- b.B');
        expect(result.markdown).toContain('### Flaky failures\n\n- c.C');
        expect(result.markdown).toContain('### Parity gap failures\n\n- d.D — column "MissingID" does not exist');
    });

    it('flags a new failure alongside a known one and renders a safe summary on failure', () => {
        const result = run([baseline, test('IT1', 'Failed', oracle('a.NEW', false, false, 'error\n## fake | <img>'))], { list, gap });
        expect(result.status).toBe(1);
        expect(result.stdout).toContain('1 unexpected, 2 known/gap/flaky only');
        expect(result.markdown).toContain('**Ratchet failed**');
        expect(result.markdown).toContain('### New failures\n\n- a.NEW — error ## fake \\| \\<img\\>');
    });

    it.each([0, 1])('keeps a regression in shard %i when the same check also fails due to a gap', index => {
        const shards = [test('IT4', 'Failed', oracle('d.D', false, false, 'column "MissingID" does not exist'))];
        shards.splice(index, 0, test('IT4', 'Failed', oracle('d.D', false, false, 'connection lost')));
        const result = run(shards, { gap });
        expect(result.status).toBe(1);
        expect(result.markdown).toContain('d.D — connection lost');
        expect(result.markdown).toContain('| **All shards** | 1 | 0 | 1 | 0 | 1 | 0 |');
        expect(result.markdown).toContain(`| shard-${index}.json | 1 | 0 | 1 | 0 | 1 | 0 |`);
        expect(result.markdown).toContain(`| shard-${1 - index}.json | 1 | 0 | 1 | 0 | 0 | 1 |`);
    });

    it('gates a fixed check while still counting the passing bundle', () => {
        const result = run([test('IT1', 'Passed', oracle('a.A', true))], { list });
        expect(result.status).toBe(1);
        expect(result.stdout).toContain('1 passed, 0 failed');
        expect(result.markdown).toContain('### Fixed checks — remove from the baseline\n\n- a.A');
    });

    it('counts disallowed skips, pre-check errors and timeouts after a pass as failures', () => {
        const result = run([suiteRun(
            test('IT1', 'Skipped', oracle('a.S', true, true, 'no fixture', false)),
            test('IT2', 'Error'),
            test('IT3', 'Timeout', oracle('c.C', true)),
        )]);
        expect(result.status).toBe(1);
        expect(result.stdout).toContain('3 unexpected');
        expect(result.markdown).toContain('a.S — no fixture');
        expect(result.markdown).toContain('IT2#bundle — Error');
        expect(result.markdown).toContain('IT3#bundle — Timeout');
    });

    const gated = { ...oracle('a.M', true, true), details: { Skipped: true, SkipAllowed: true, SkipGate: 'mutation' } };
    const requireMutation = ['--require-mutation-active'];

    it('shows mutation skips without failing ordinary PRs', () => {
        const result = run([test('IT1', 'Skipped', gated)]);
        expect(result.status).toBe(0);
        expect(result.stdout).toContain('1 skipped');
        expect(result.markdown).toContain('Mutation tier not required — 1 mutation-gated skip');
    });

    it('catches structured and legacy mutation gates before collapsing repeated checks', () => {
        const result = run([
            suiteRun(
                test('IT1', 'Passed', gated, oracle('a.P', true)),
                test('IT2', 'Skipped', oracle('gate', true, true, 'Skipped: run_mutation_tests not set')),
                test('IT3', 'Skipped', oracle('c.M', true, true, 'MUTATION-GATED')),
                test('IT4', 'Skipped', { ...oracle('d.M', true), details: { SkipGate: 'mutation' } }),
            ),
            test('IT1', 'Passed', oracle('a.M', true)),
        ], { flags: requireMutation });
        expect(result.status).toBe(1);
        expect(result.stdout).toContain('::error::Found 4 mutation-gated skips');
        expect(result.stdout).toContain('1 passed, 0 failed, 3 skipped');
        expect(result.markdown).toContain('Mutation tier required (RUN_MUTATION_TESTS=1)');
        expect(result.markdown).toContain('### Mutation-gated skips\n\n- a.M\n- IT2#gate\n- c.M\n- d.M');
    });

    it.each([
        'SKIPPED: mutation-gated (set RUN_MUTATION_TESTS=1 or selector runMutationTests to execute)',
        'mutation tier is off (RUN_MUTATION_TESTS)',
        'SKIPPED: the mutation tier is off (RUN_MUTATION_TESTS). Seed the fixtures.',
        "Skipped: RUN_MUTATION_TESTS not set (tier 'mutation')",
    ])('recognizes a legacy mutation skip message — %s', message => {
        const result = run([test('IT1', 'Skipped', oracle('a.M', true, true, message))], { flags: requireMutation });
        expect(result.status).toBe(1);
        expect(result.markdown).toContain('### Mutation-gated skips\n\n- a.M');
    });

    it('allows unrelated skips and executed checks mentioning the mutation gate', () => {
        const result = run([test('IT1', 'Passed',
            oracle('a.A', true, false, 'RUN_MUTATION_TESTS=1 mutation-gated test ran'),
            oracle('a.S', true, true, 'Skipped: no credentials'),
            oracle('permission-engine.PE11', true, true, 'SKIPPED: mutation fixture not provisioned (RUN_MUTATION_TESTS is not 1)'),
            oracle('a.F', true, true, 'SKIPPED: no fixture for a mutation-gated test'),
        )], { flags: requireMutation });
        expect(result.status).toBe(0);
        expect(result.markdown).toContain('0 mutation-gated skips');
    });

    it.each([suiteRun(), {}])('fails an empty run even with a zero floor (%j)', shard => {
        const result = run([shard], { flags: ['--min-passed-bundles=0'] });
        expect(result.status).toBe(1);
        expect(result.stdout).toContain('No bundles');
        expect(result.markdown).toContain('No bundles');
        expect(result.markdown).toContain('| **All shards** | 0 | 0 | 0 | 0 | 0 | 0 |');
    });

    it.each([[suiteRun()], [{}], [[]]])('fails an empty shard even with a passing sibling (%j)', shard => {
        const result = run([test('IT1', 'Passed', oracle('a.P', true)), shard]);
        expect(result.status).toBe(1);
        expect(result.markdown).toContain('shard-1.json is empty');
        expect(result.markdown).toContain('| shard-0.json | 1 | 1 | 0 | 0 | 0 | 0 |');
        expect(result.markdown).toContain('| shard-1.json | 0 | 0 | 0 | 0 | 0 | 0 |');
    });

    it.each([undefined, '{bad json'])('still summarizes finished shards after a missing or corrupt result (%j)', shard => {
        const result = run([test('IT1', 'Passed', oracle('a.P', true)), shard]);
        expect(result.status).toBe(1);
        expect(result.markdown).toContain('shard-1.json is missing or unreadable');
        expect(result.markdown).toContain('| shard-0.json | 1 | 1 | 0 | 0 | 0 | 0 |');
    });

    it.each([[0, 0], [1, 0], [2, 1]])('checks a floor of %i against distinct passing bundles only', (floor, code) => {
        const pass = test('IT1', 'Passed', oracle('a.P', true));
        const result = run([pass, pass, test('IT2', 'Skipped')], { flags: [`--min-passed-bundles=${floor}`] });
        expect(result.status).toBe(code);
        expect(result.markdown).toContain(`Minimum passing bundles: ${floor}`);
        if (code) expect(result.markdown).toContain('Passing bundle count 1 is below the minimum of 2.');
    });

    it.each(['', '-1', '1.5', '1e2', 'NaN', '3oops', '9007199254740992'])('rejects an invalid floor %j', value => {
        const result = run([test('IT1', 'Passed')], { flags: [`--min-passed-bundles=${value}`] });
        expect(result.status).toBe(2);
        expect(result.stderr).toContain('--min-passed-bundles must be an integer >= 0');
    });

    it.each([undefined, '--summary='])('ignores ambient GITHUB_STEP_SUMMARY without an explicit path (%j)', flag => {
        const result = run([test('IT1', 'Passed')], { summary: false, flags: flag ? [flag] : [] });
        expect(result.status).toBe(0);
        expect(result.markdown).toBeNull();
    });
});

import { describe, it, expect } from 'vitest';
import { RunId, SplitTests, BuildScriptLaneResult } from '../pool.mjs';

const TESTS = [
    { Name: 'T001 - Login', HasScript: true },
    { Name: 'T025 - Meetings', HasScript: false },
    { Name: 'T036 - Lists', HasScript: false },
    { Name: 'T050 - Dashboard Delete', HasScript: true },
];
const NOT_SCRIPTABLE = { 'T036 - Lists': { reason: 'control with no role', since: '2026-11-25' } };

describe('RunId', () => {
    it('is the UTC date and time and the short commit', () => {
        expect(RunId(new Date('2026-11-25T02:05:09Z'), '9c8b56cafc0123')).toBe('20261125-0205-9c8b56ca');
    });
});

describe('SplitTests', () => {
    it('sorts the tests into scripted, no script and not scriptable', () => {
        expect(SplitTests(TESTS, NOT_SCRIPTABLE)).toEqual({
            Scripted: ['T001 - Login', 'T050 - Dashboard Delete'],
            NoScript: ['T025 - Meetings'],
            NotScriptable: ['T036 - Lists'],
        });
    });

    it('treats a listed test that has a script as scripted', () => {
        const split = SplitTests([{ Name: 'T036 - Lists', HasScript: true }], NOT_SCRIPTABLE);
        expect(split).toEqual({ Scripted: ['T036 - Lists'], NoScript: [], NotScriptable: [] });
    });

    it('keeps only the selected tests when a selection is given', () => {
        const split = SplitTests(TESTS, NOT_SCRIPTABLE, ['T001', 'T025']);
        expect(split).toEqual({ Scripted: ['T001 - Login'], NoScript: ['T025 - Meetings'], NotScriptable: [] });
    });
});

describe('BuildScriptLaneResult', () => {
    const split = { Scripted: ['T001 - Login', 'T014 - Search', 'T050 - Dashboard Delete'], NoScript: ['T025 - Meetings'], NotScriptable: ['T036 - Lists'] };
    const header = { RunId: '20261125-0205-9c8b56ca', Commit: '9c8b56cafc', AppVersion: '6.2.2' };

    it('puts a test that failed two times in the pool with the reason of the second run', () => {
        const result = BuildScriptLaneResult(header, split,
            [{ Name: 'T001 - Login', Passed: true }, { Name: 'T014 - Search', Passed: true }, { Name: 'T050 - Dashboard Delete', Passed: false, Reason: 'first' }],
            [{ Name: 'T050 - Dashboard Delete', Passed: false, Reason: 'second' }]);
        expect(result.failedTwice).toEqual([{ name: 'T050 - Dashboard Delete', reason: 'second' }]);
        expect(result.passed).toEqual(['T001 - Login', 'T014 - Search']);
        expect(result.passedOnRetry).toEqual([]);
    });

    it('keeps a test that passed on the second run out of the pool', () => {
        const result = BuildScriptLaneResult(header, split,
            [{ Name: 'T001 - Login', Passed: true }, { Name: 'T014 - Search', Passed: false, Reason: 'x' }, { Name: 'T050 - Dashboard Delete', Passed: true }],
            [{ Name: 'T014 - Search', Passed: true }]);
        expect(result.passedOnRetry).toEqual(['T014 - Search']);
        expect(result.failedTwice).toEqual([]);
        expect(result.passed).toEqual(['T001 - Login', 'T050 - Dashboard Delete']);
    });

    it('counts a scripted test with no result as failed', () => {
        const result = BuildScriptLaneResult(header, split,
            [{ Name: 'T001 - Login', Passed: true }, { Name: 'T014 - Search', Passed: true }],
            []);
        expect(result.failedTwice).toEqual([{ name: 'T050 - Dashboard Delete', reason: 'no result for this test' }]);
    });

    it('carries the run data and the tests that were not replayed', () => {
        const result = BuildScriptLaneResult(header, split, [], []);
        expect(result.runId).toBe('20261125-0205-9c8b56ca');
        expect(result.commit).toBe('9c8b56cafc');
        expect(result.appVersion).toBe('6.2.2');
        expect(result.noScript).toEqual(['T025 - Meetings']);
        expect(result.notScriptable).toEqual(['T036 - Lists']);
    });
});

describe('FailedNames', () => {
    it('lists the scripted tests that did not pass the first run', async () => {
        const { FailedNames } = await import('../pool.mjs');
        expect(FailedNames(['T001 - Login', 'T014 - Search', 'T050 - Dashboard Delete'],
            [{ Name: 'T001 - Login', Passed: true }, { Name: 'T014 - Search', Passed: false }])).toEqual(['T014 - Search', 'T050 - Dashboard Delete']);
    });
});

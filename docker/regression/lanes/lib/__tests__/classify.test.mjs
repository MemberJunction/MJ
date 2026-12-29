import { describe, it, expect } from 'vitest';
import { ParseRefusals, ClassifyLlmLane, CleanRunNames, UpdateNotScriptable, BuildScriptPrBody } from '../classify.mjs';

describe('ParseRefusals', () => {
    it('reads the reason the recorder gave for each test', () => {
        const log = [
            '[ComputerUseTestDriver] [T036] Not recording trace: step 4 click at (10, 20) matches no page element',
            '[ComputerUseTestDriver] [T001] Replay Completed: all steps hit',
            '2026-11-30 [ComputerUseTestDriver] [T154] Not recording trace: step 2 drag is not recordable',
        ].join('\n');
        expect(ParseRefusals(log)).toEqual({
            T036: 'step 4 click at (10, 20) matches no page element',
            T154: 'step 2 drag is not recordable',
        });
    });

    it('drops a detail in brackets that the log line cuts off', () => {
        const log = '[T036] Not recording trace: step 1 used a coordinate click that matches no element [click box 25x15; elements under the point: row "Name\nValue"]\n';
        expect(ParseRefusals(log)).toEqual({ T036: 'step 1 used a coordinate click that matches no element' });
    });

    it('keeps a detail in brackets that is complete', () => {
        expect(ParseRefusals('[T036] Not recording trace: step 2 drag [from 1,2]\n')).toEqual({ T036: 'step 2 drag [from 1,2]' });
    });

    it('keeps the last reason when a test ran more than one time', () => {
        const log = '[T036] Not recording trace: first\n[T036] Not recording trace: second\n';
        expect(ParseRefusals(log)).toEqual({ T036: 'second' });
    });
});

describe('ClassifyLlmLane', () => {
    const base = { Refusals: {}, ChangedScripts: [], HadScript: [] };

    it('puts a passed test with a changed script in newScript', () => {
        const result = ClassifyLlmLane({ ...base, Input: ['T050 - A'], FirstRun: [{ Name: 'T050 - A', Passed: true }], RetryRun: [], ChangedScripts: ['T050 - A'] });
        expect(result.newScript).toEqual(['T050 - A']);
        expect(result.passedNoScript).toEqual([]);
        expect(result.failedTwice).toEqual([]);
    });

    it('puts a passed test with no script in passedNoScript with the reason of the recorder', () => {
        const result = ClassifyLlmLane({ ...base, Input: ['T036 - B'], FirstRun: [{ Name: 'T036 - B', Passed: true }], RetryRun: [], Refusals: { T036: 'step 4 matches no page element' } });
        expect(result.passedNoScript).toEqual([{ name: 'T036 - B', reason: 'step 4 matches no page element' }]);
    });

    it('gives a default reason when the log has none', () => {
        const result = ClassifyLlmLane({ ...base, Input: ['T036 - B'], FirstRun: [{ Name: 'T036 - B', Passed: true }], RetryRun: [] });
        expect(result.passedNoScript).toEqual([{ name: 'T036 - B', reason: 'no script was recorded; the log gives no reason' }]);
    });

    it('puts a passed test whose script did not change in scriptKept', () => {
        const result = ClassifyLlmLane({ ...base, Input: ['T014 - C'], FirstRun: [{ Name: 'T014 - C', Passed: true }], RetryRun: [], HadScript: ['T014 - C'] });
        expect(result.scriptKept).toEqual(['T014 - C']);
        expect(result.passedNoScript).toEqual([]);
    });

    it('puts a test with a script that passed only with the model and was refused in staleScript', () => {
        const result = ClassifyLlmLane({
            ...base, Input: ['T050 - A'], HadScript: ['T050 - A'], Refusals: { T050: 'step 7 drag' },
            FirstRun: [{ Name: 'T050 - A', Passed: true }], RetryRun: [],
        });
        expect(result.staleScript).toEqual([{ name: 'T050 - A', reason: 'step 7 drag' }]);
        expect(result.scriptKept).toEqual([]);
    });

    it('puts a test that failed two times in failedTwice with the reason of the second run', () => {
        const result = ClassifyLlmLane({
            ...base, Input: ['T025 - D'],
            FirstRun: [{ Name: 'T025 - D', Passed: false, Reason: 'first' }],
            RetryRun: [{ Name: 'T025 - D', Passed: false, Reason: 'second' }],
        });
        expect(result.failedTwice).toEqual([{ name: 'T025 - D', reason: 'second' }]);
    });

    it('sorts a test that passed on the second run by its script and keeps its name in passedOnRetry', () => {
        const result = ClassifyLlmLane({
            ...base, Input: ['T100 - E'], ChangedScripts: ['T100 - E'],
            FirstRun: [{ Name: 'T100 - E', Passed: false, Reason: 'x' }],
            RetryRun: [{ Name: 'T100 - E', Passed: true }],
        });
        expect(result.passedOnRetry).toEqual(['T100 - E']);
        expect(result.newScript).toEqual(['T100 - E']);
        expect(result.failedTwice).toEqual([]);
    });

    it('counts an input test with no result as failed', () => {
        const result = ClassifyLlmLane({ ...base, Input: ['T025 - D'], FirstRun: [], RetryRun: [] });
        expect(result.failedTwice).toEqual([{ name: 'T025 - D', reason: 'no result for this test' }]);
    });

    it('removes the script of a test that passed only after a failed replay when the clean run with the model failed', () => {
        const result = ClassifyLlmLane({
            ...base, Input: ['T003 - F'], HadScript: ['T003 - F'], Refusals: { T003: AFTER_REPLAY },
            FirstRun: [{ Name: 'T003 - F', Passed: true }],
            RetryRun: [{ Name: 'T003 - F', Passed: false, Reason: 'goal not reached' }],
        });
        expect(result.staleScript).toEqual([{
            name: 'T003 - F',
            reason: 'the model passed only after the replay failed, and the clean run with the model failed (goal not reached)',
        }]);
        expect(result.failedTwice).toEqual([]);
    });
});

const AFTER_REPLAY = 'the model ran after a failed replay, so it did not start from a clean state; run the test with CU_FORCE_TIER=llm to record a new script';

describe('CleanRunNames', () => {
    it('gives the tests that failed and the tests that passed only after a failed replay, in input order', () => {
        const names = CleanRunNames(
            ['T001 - A', 'T003 - B', 'T021 - C', 'T036 - D'],
            [
                { Name: 'T001 - A', Passed: true },
                { Name: 'T003 - B', Passed: true },
                { Name: 'T021 - C', Passed: false, Reason: 'x' },
                { Name: 'T036 - D', Passed: true },
            ],
            { T003: AFTER_REPLAY, T036: 'step 4 matches no page element' },
        );
        expect(names).toEqual(['T003 - B', 'T021 - C']);
    });

    it('counts an input test with no result as failed', () => {
        expect(CleanRunNames(['T025 - A'], [], {})).toEqual(['T025 - A']);
    });
});

describe('UpdateNotScriptable', () => {
    const result = {
        newScript: ['T036 - B'],
        passedNoScript: [{ name: 'T057 - F', reason: 'control with no role' }],
        staleScript: [{ name: 'T050 - A', reason: 'step 7 drag' }],
    };

    it('adds the tests that passed with no script and removes the tests that got a script', () => {
        const list = { 'T036 - B': { reason: 'old', since: '2026-11-01' }, 'T154 - G': { reason: 'shift click', since: '2026-11-02' } };
        expect(UpdateNotScriptable(list, result, '2026-11-30')).toEqual({
            'T050 - A': { reason: 'step 7 drag', since: '2026-11-30' },
            'T057 - F': { reason: 'control with no role', since: '2026-11-30' },
            'T154 - G': { reason: 'shift click', since: '2026-11-02' },
        });
    });

    it('keeps the first date of a test that is already on the list and takes the new reason', () => {
        const list = { 'T057 - F': { reason: 'old reason', since: '2026-11-01' } };
        expect(UpdateNotScriptable(list, result, '2026-11-30')['T057 - F']).toEqual({ reason: 'control with no role', since: '2026-11-01' });
    });
});

describe('BuildScriptPrBody', () => {
    it('lists the script changes and the changes to the not-scriptable list', () => {
        const body = BuildScriptPrBody({
            runId: '20261130-0200-9c8b56ca', commit: '9c8b56cafc', appVersion: '6.2.2',
            newScript: ['T050 - A'], scriptKept: [], passedOnRetry: [],
            passedNoScript: [{ name: 'T057 - F', reason: 'control with no role' }],
            staleScript: [{ name: 'T096 - H', reason: 'ctrl click' }],
            failedTwice: [{ name: 'T025 - D', reason: 'record does not load' }],
        });
        expect(body).toContain('LLM lane run 20261130-0200-9c8b56ca');
        expect(body).toContain('- T050 - A');
        expect(body).toContain('- T057 - F — control with no role');
        expect(body).toContain('- T096 - H — ctrl click');
        expect(body).toContain('- T025 - D — record does not load');
        expect(body).not.toContain('claude.ai');
    });

    it('leaves out a section that has no test', () => {
        const body = BuildScriptPrBody({ runId: 'r', commit: 'c', appVersion: 'v', newScript: ['T050 - A'], scriptKept: [], passedOnRetry: [], passedNoScript: [], staleScript: [], failedTwice: [] });
        expect(body).not.toContain('Not scriptable');
        expect(body).not.toContain('Failed');
    });
});

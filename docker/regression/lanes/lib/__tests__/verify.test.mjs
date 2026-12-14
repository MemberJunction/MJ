import { describe, it, expect } from 'vitest';
import { NeedsVerify, BuildVerifyOverlay, VerifyOutcome, BuildVerifySection } from '../verify.mjs';

describe('NeedsVerify', () => {
    it('is true for a verdict that changed files', () => {
        expect(NeedsVerify({ verdict: 'product-defect' }, ' M packages/a.ts\n')).toBe(true);
        expect(NeedsVerify({ verdict: 'test-definition' }, ' M metadata-optional/x.json\n')).toBe(true);
    });

    it('is false when the agent changed nothing or gave another verdict', () => {
        expect(NeedsVerify({ verdict: 'product-defect' }, '')).toBe(false);
        expect(NeedsVerify({ verdict: 'not-in-repo' }, ' M packages/a.ts\n')).toBe(false);
        expect(NeedsVerify({ verdict: 'no-verdict' }, ' M packages/a.ts\n')).toBe(false);
    });
});

describe('BuildVerifyOverlay', () => {
    it('sets the three host ports of the verify stack', () => {
        const text = BuildVerifyOverlay({ Sql: 21533, Api: 34100, Explorer: 24300 });
        expect(text).toContain('- "127.0.0.1:21533:1433"');
        expect(text).toContain('- "34100:4000"');
        expect(text).toContain('- "24300:4200"');
        expect(text.match(/ports: !override/g)).toHaveLength(3);
    });
});

describe('VerifyOutcome', () => {
    const name = 'T162 - Banner';

    it('is verified when the test passed', () => {
        expect(VerifyOutcome([{ Name: name, Passed: true }], name)).toEqual({ Verified: true, Status: 'passed', Reason: '' });
    });

    it('is not verified when the test failed, with the reason', () => {
        expect(VerifyOutcome([{ Name: name, Passed: false, Reason: 'goal-completion: no' }], name))
            .toEqual({ Verified: false, Status: 'failed', Reason: 'goal-completion: no' });
    });

    it('is not verified when the run has no result for the test', () => {
        expect(VerifyOutcome([{ Name: 'T001 - Other', Passed: true }], name).Status).toBe('no-result');
        expect(VerifyOutcome(undefined, name)).toEqual({ Verified: false, Status: 'no-result', Reason: 'The verify run wrote no result for the test.' });
    });
});

describe('BuildVerifySection', () => {
    it('says that the test passed on a stack built from the fix branch', () => {
        const text = BuildVerifySection({ Verified: true, Status: 'passed', Reason: '' }, { testName: 'T162 - Banner', branch: 'CB-regression-fix-T162-banner', runDir: 'run-1' });
        expect(text).toContain('## Verify run');
        expect(text).toContain('`T162 - Banner` passed');
        expect(text).toContain('CB-regression-fix-T162-banner');
    });

    it('says that the fix is not verified, with the reason', () => {
        const text = BuildVerifySection({ Verified: false, Status: 'failed', Reason: 'goal-completion: no' }, { testName: 'T162 - Banner', branch: 'b', runDir: 'run-1' });
        expect(text).toContain('NOT verified');
        expect(text).toContain('goal-completion: no');
    });
});

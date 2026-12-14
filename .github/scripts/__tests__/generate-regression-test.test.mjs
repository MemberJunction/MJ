import { describe, it, expect } from 'vitest';
import { BuildGeneratePrompt } from '../generate-regression-test.mjs';

describe('BuildGeneratePrompt', () => {
    const prompt = BuildGeneratePrompt({ base: 'origin/next', maxTests: 2, reportPath: '/tmp/out/report.md' });

    it('names the skill, the base ref and the limit of tests', () => {
        expect(prompt).toContain('author-regression-test');
        expect(prompt).toContain('--base origin/next');
        expect(prompt).toContain('at most 2 tests');
    });

    it('tells the agent to decide with no questions and to skip the stack run', () => {
        expect(prompt).toContain('No person is available');
        expect(prompt).toContain('Skip step 6');
    });

    it('forbids a commit, a push, a database write and a hand copy of a test file', () => {
        expect(prompt).toContain('Do not run `git commit` or `git push`');
        expect(prompt).toContain('Do not run `mj sync push` or `mj test run`');
        expect(prompt).toContain('never copy a test file by hand');
    });

    it('requires the suite check and a report file', () => {
        expect(prompt).toContain('node .github/scripts/check-regression-suite.mjs');
        expect(prompt).toContain('/tmp/out/report.md');
    });
});

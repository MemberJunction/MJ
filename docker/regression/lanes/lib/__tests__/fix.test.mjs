import { describe, it, expect } from 'vitest';
import { FixBranchName, BuildFixPrompt, ReadVerdict, VERDICTS } from '../fix.mjs';

describe('FixBranchName', () => {
    it('starts with CB-regression-fix, then the test number and a short kebab name', () => {
        expect(FixBranchName('T025 - Discard Unsaved Edit')).toBe('CB-regression-fix-T025-discard-unsaved-edit');
    });

    it('keeps at most five words of the name', () => {
        expect(FixBranchName('T104 - Knowledge Hub: Duplicates (Group Card) Comparison Panel Toggle')).toBe('CB-regression-fix-T104-knowledge-hub-duplicates-group-card');
    });
});

describe('BuildFixPrompt', () => {
    const prompt = BuildFixPrompt({
        testName: 'T025 - Discard Unsaved Edit',
        packageDir: '/lanes/run/failures/T025',
        outputDir: '/lanes/run/fixes/T025',
        worktree: '/repo/.claude/worktrees/CB-regression-fix-T025-discard-unsaved-edit',
        sourceCheckout: '/repo/.claude/worktrees/source',
        sourceIsDirty: true,
    });

    it('tells the agent to run each command to its end, with no background command', () => {
        expect(prompt).toContain('Do not run a command in the background');
    });

    it('names the package, the output folder and the two output files', () => {
        expect(prompt).toContain('/lanes/run/failures/T025/issue.md');
        expect(prompt).toContain('/lanes/run/fixes/T025/pr-body.md');
        expect(prompt).toContain('/lanes/run/fixes/T025/verdict.json');
    });

    it('lists each allowed verdict', () => {
        for (const verdict of VERDICTS) expect(prompt).toContain(`\`${verdict}\``);
    });

    it('forbids a commit, a push and a link to a conversation', () => {
        expect(prompt).toContain('Do not run `git commit` or `git push`');
        expect(prompt).toContain('no link to a Claude conversation');
    });

    it('requires a failing unit test first for a product defect', () => {
        expect(prompt).toContain('write a unit test that fails because of the defect, see it fail, then write the fix');
    });

    it('says that the run had uncommitted changes when the source checkout is dirty', () => {
        expect(prompt).toContain('uncommitted changes');
        expect(prompt).toContain('/repo/.claude/worktrees/source');
    });

    it('does not mention uncommitted changes when the source checkout is clean', () => {
        const clean = BuildFixPrompt({ testName: 'T1 - A', packageDir: '/p', outputDir: '/o', worktree: '/w', sourceCheckout: '/s', sourceIsDirty: false });
        expect(clean).not.toContain('uncommitted changes');
    });
});

describe('ReadVerdict', () => {
    it('accepts a known verdict with a summary', () => {
        expect(ReadVerdict('{"verdict":"product-defect","summary":"x","filesChanged":["a.ts"]}')).toEqual({ verdict: 'product-defect', summary: 'x', filesChanged: ['a.ts'] });
    });

    it('gives no-verdict for text that is not JSON', () => {
        expect(ReadVerdict('not json').verdict).toBe('no-verdict');
    });

    it('gives no-verdict for an unknown verdict or missing file', () => {
        expect(ReadVerdict('{"verdict":"maybe"}').verdict).toBe('no-verdict');
        expect(ReadVerdict(undefined).verdict).toBe('no-verdict');
    });
});

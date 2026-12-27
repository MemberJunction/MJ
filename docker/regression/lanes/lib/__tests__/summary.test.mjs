import { describe, expect, it } from 'vitest';
import { ExitMeaning, LaneCounts, OverallExit, SummaryMarkdown, TargetExit } from '../summary.mjs';

const RECORD = {
    Target: 'next', Ref: 'origin/next', Commit: '0ea7d3496fb08bbe2b3fbadb77011ba8480e1180', Project: 'mj-regression-next',
    ScriptLaneRun: '20261203-0621-0ea7d349', ScriptLaneExit: 1, LlmLaneExit: 1,
};

const SCRIPT_LANE = {
    runId: '20261203-0621-0ea7d349',
    commit: '0ea7d3496fb08bbe2b3fbadb77011ba8480e1180',
    appVersion: '6.3.0-edge.2',
    passed: ['T001 - Login Smoke', 'T002 - Home', 'T004 - Search'],
    passedOnRetry: ['T135 - Run History Detail Drill-In'],
    failedTwice: [
        { name: 'T003 - Navigation and Tab Management', reason: 'goal-completion: Engine reported failure with status: Failed (replay stopped: 2 steps, 1 did not match)' },
        { name: 'T058 - Actions Overview KPI Cards and Card Navigation', reason: 'goal-completion: Failed (replay stopped: 2 steps, 1 did not match)' },
    ],
    noScript: ['T039 - Employees FK Field Search'],
    notScriptable: ['T036 - Employees Grid-Toolbar Actions'],
    notRun: [
        { Test: 'T156 - MoreCheese Competition Entry Form', App: 'more-cheese-demo', Reason: 'skipped: needs mj-committees' },
        { Test: 'T157 - People Form MoreCheese Membership Section', App: 'more-cheese-demo', Reason: 'skipped: needs mj-committees' },
        { Test: 'T158 - Committees Meeting Record', App: 'mj-committees', Reason: 'failed in the database step' },
    ],
};

const LLM_LANE = {
    runId: '20261203-0729-0ea7d349',
    commit: '0ea7d3496fb08bbe2b3fbadb77011ba8480e1180',
    appVersion: '6.3.0-edge.2',
    input: { fromScriptLane: '20261203-0621-0ea7d349', all: false },
    runs: { first: '/x/run-1/results.json', retry: '/x/run-2/results.json' },
    newScript: ['T003 - Navigation and Tab Management'],
    scriptKept: [],
    passedNoScript: [{ name: 'T039 - Employees FK Field Search', reason: 'step 8 used a coordinate click' }],
    staleScript: [],
    passedOnRetry: ['T039 - Employees FK Field Search'],
    failedTwice: [{ name: 'T058 - Actions Overview KPI Cards and Card Navigation', reason: `goal-completion: Impossible — ${'x'.repeat(300)}` }],
    notRun: [],
};

const APPS_STATUS = {
    MJVersion: '6.3.0-edge.2',
    Apps: [
        { Name: 'mj-bizapps-common', Version: '5.67.0', Status: 'installed' },
        { Name: 'mj-committees', Version: 'release', Status: 'failed', Step: 'database', Error: 'Migration failed' },
        { Name: 'more-cheese-demo', Version: '1.0.0', Status: 'skipped', NeededApp: 'mj-committees' },
    ],
};

const GAPS = {
    MJVersion: '6.3.0-edge.2', Commit: '0ea7d3496f', Apps: ['mj-committees', 'mj-bizapps-common'],
    Gaps: [
        { App: 'mj-committees', Rule: 'procedure-parameter', Object: 'spCreateMLModelScoringBinding', Detail: '@MLTrainingPipelineID' },
        { App: 'mj-committees', Rule: 'import', Object: 'Foo', Detail: '@memberjunction/core' },
    ],
};

function manifest(overrides = {}) {
    return { Target: 'next', Exit: 1, Record: 'targets/next/20261203-0621.json', ScriptLaneRun: RECORD.ScriptLaneRun, LlmLaneRun: LLM_LANE.runId, RunDirs: [], Missing: [], ...overrides };
}

function entry(overrides = {}) {
    return { Target: 'next', Manifest: manifest(), Record: RECORD, ScriptLane: SCRIPT_LANE, LlmLane: LLM_LANE, AppsStatus: APPS_STATUS, Gaps: GAPS, ErrorLine: null, ...overrides };
}

describe('TargetExit', () => {
    it('gives the exit code that run-target.sh returned', () => {
        expect(TargetExit(manifest({ Exit: 2 }), RECORD)).toBe(2);
        expect(TargetExit(manifest({ Exit: 0 }), RECORD)).toBe(0);
    });

    it('gives the exit code that the run record implies when no code was given', () => {
        expect(TargetExit(manifest({ Exit: null }), RECORD)).toBe(1);
        expect(TargetExit(manifest({ Exit: null }), { ...RECORD, ScriptLaneExit: 1, LlmLaneExit: 0 })).toBe(0);
        expect(TargetExit(manifest({ Exit: null }), { ...RECORD, ScriptLaneExit: 2, LlmLaneExit: 0 })).toBe(2);
        expect(TargetExit(manifest({ Exit: null }), { ...RECORD, ScriptLaneExit: 1, LlmLaneExit: null })).toBe(1);
        expect(TargetExit(manifest({ Exit: null }), { ...RECORD, ScriptLaneExit: null, LlmLaneExit: null })).toBe(0);
    });

    it('gives null with no exit code and no run record', () => {
        expect(TargetExit(manifest({ Exit: null, Record: null }), null)).toBeNull();
    });
});

describe('ExitMeaning', () => {
    it('says what each exit code of run-target.sh means', () => {
        expect(ExitMeaning(0)).toBe('no test failed two times');
        expect(ExitMeaning(1)).toBe('at least one test failed two times');
        expect(ExitMeaning(2)).toBe('the target could not run');
        expect(ExitMeaning(null)).toBe('not known: no exit code and no run record');
    });
});

describe('OverallExit', () => {
    it('gives 2 before 1 before 0', () => {
        expect(OverallExit([0, 1, 2])).toBe(2);
        expect(OverallExit([0, 1, 0])).toBe(1);
        expect(OverallExit([0, 0])).toBe(0);
        expect(OverallExit([0, null])).toBe(2);
        expect(OverallExit([])).toBe(0);
    });
});

describe('LaneCounts', () => {
    it('counts a script lane result', () => {
        expect(LaneCounts(SCRIPT_LANE, 'script')).toEqual({ Passed: 3, PassedOnRetry: 1, FailedTwice: 2, NotRun: 3 });
    });

    it('counts an LLM lane result: each passed group, less the tests that passed on retry', () => {
        expect(LaneCounts(LLM_LANE, 'llm')).toEqual({ Passed: 1, PassedOnRetry: 1, FailedTwice: 1, NotRun: 0 });
    });

    it('gives null for a lane that did not run', () => {
        expect(LaneCounts(null, 'script')).toBeNull();
    });
});

describe('SummaryMarkdown', () => {
    it('writes the counts, the tests that failed two times, the tests not run by app, the apps and the gaps', () => {
        const text = SummaryMarkdown('Regression run 20261208-140000', [entry()]);
        expect(text).toContain('# Regression run 20261208-140000');
        expect(text).toContain('Result: exit 1, at least one test failed two times.');
        expect(text).toContain('## next');
        expect(text).toContain('- Source: origin/next at 0ea7d3496f, MJ 6.3.0-edge.2');
        expect(text).toContain('| | Script lane | LLM lane |');
        expect(text).toContain('| Passed | 3 | 1 |');
        expect(text).toContain('| Passed on retry | 1 | 1 |');
        expect(text).toContain('| Failed two times | 2 | 1 |');
        expect(text).toContain('| Not run | 3 | 0 |');
        expect(text).toContain('Failed two times (LLM lane):');
        expect(text).toContain('- T058 - Actions Overview KPI Cards and Card Navigation — goal-completion: Impossible');
        expect(text).not.toContain('x'.repeat(200));
        expect(text).not.toContain('- T003 - Navigation and Tab Management —');
        expect(text).toContain('Not run, by app:');
        expect(text).toContain('- more-cheese-demo (skipped: needs mj-committees): 2 tests');
        expect(text).toContain('- mj-committees (failed in the database step): 1 test');
        expect(text).toContain('Open Apps: 1 of 3 installed. Not installed: mj-committees (failed in the database step), more-cheese-demo (skipped).');
        expect(text).toContain('App gaps: 2 in 1 of 2 apps (gaps.md).');
    });

    it('lists the script lane failures when the LLM lane did not run', () => {
        const text = SummaryMarkdown('Run', [entry({ LlmLane: null, Manifest: manifest({ LlmLaneRun: null }) })]);
        expect(text).toContain('| Passed | 3 | — |');
        expect(text).toContain('Failed two times (script lane):');
        expect(text).toContain('- T003 - Navigation and Tab Management — goal-completion');
    });

    it('says when there is no gap report and no app status', () => {
        const text = SummaryMarkdown('Run', [entry({ Gaps: null, AppsStatus: null })]);
        expect(text).toContain('App gaps: no gap report.');
        expect(text).toContain('Open Apps: no app status file.');
    });

    it('says why a target that could not run has no results', () => {
        const lts = entry({
            Target: 'lts', Manifest: manifest({ Target: 'lts', Exit: 2, Record: null, ScriptLaneRun: null, LlmLaneRun: null }),
            Record: null, ScriptLane: null, LlmLane: null, AppsStatus: null, Gaps: null, ErrorLine: 'ERROR: the image build failed',
        });
        const text = SummaryMarkdown('Run', [entry({ Manifest: manifest({ Exit: 0 }) }), lts]);
        expect(text).toContain('Result: exit 2, the target could not run.');
        expect(text).toContain('## lts');
        expect(text).toContain('- Result: exit 2, the target could not run.');
        expect(text).toContain('- No run record: the target stopped before its lanes ended.');
        expect(text).toContain('- Reason: ERROR: the image build failed');
    });

    it('says when no target was collected', () => {
        expect(SummaryMarkdown('Run', [])).toContain('No target results in this folder.');
    });

    it('renders GitHub alert banners, Mermaid breakdown chart, root-cause details groups, and artifact download instructions', () => {
        const text = SummaryMarkdown('Regression run 50245035112', [entry()], {
            RunId: '50245035112',
            Repo: 'MemberJunction/MJ',
            ArtifactName: 'regression-50245035112',
        });
        expect(text).toContain('> [!CAUTION]');
        expect(text).toContain('regression-50245035112');
        expect(text).toContain('gh run download 50245035112');
        expect(text).toContain('```mermaid');
        expect(text).toContain('pie showData');
        expect(text).toContain('<details');
        expect(text).toContain('<summary>');
    });

    it('sanitizes newlines and closing details tags inside failure reasons', () => {
        const hostile = entry({
            LlmLane: {
                ...LLM_LANE,
                failedTwice: [{ name: 'T099 - Hostile', reason: 'line1\n</details>\n<b>injected</b>' }],
            },
        });
        const text = SummaryMarkdown('Run', [hostile]);
        expect(text.match(/<\/details>/g)?.length).toBe(1);
        expect(text).not.toContain('line1\n</details>');
    });
});

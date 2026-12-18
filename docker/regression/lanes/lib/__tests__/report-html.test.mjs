import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { ClassifyFailure, ReadReportData, RenderReportHtml } from '../report-html.mjs';

function write(path, content) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
}

function writeJson(path, value) {
    write(path, `${JSON.stringify(value, null, 2)}\n`);
}

describe('ClassifyFailure', () => {
    it('classifies unauthorized nav, LiveKit, moved apps, timeouts, and browser errors', () => {
        expect(ClassifyFailure({
            name: 'T075 - Admin App Roles',
            reason: '0/3 checkpoints reached',
            browserErrors: [{ step: 1, messages: ['console.error: User is not authorized to open nav item Identity & Access in app Admin'] }],
        }).id).toBe('auth');

        expect(ClassifyFailure({
            name: 'T179 - MJ Meet Screen Share',
            reason: 'LiveKitTokenService is not configured',
            browserErrors: [],
        }).id).toBe('livekit');

        expect(ClassifyFailure({
            name: 'T021 - Lists Create and Populate',
            reason: 'Lists app does not exist in app switcher',
            browserErrors: [],
        }).id).toBe('moved-app');

        expect(ClassifyFailure({
            name: 'T079 - Admin Database Designer',
            reason: 'Engine reported failure with status: TimeBudgetExceeded',
            browserErrors: [],
        }).id).toBe('timeout');

        expect(ClassifyFailure({
            name: 'T181 - MJ Pages Draft Page And Domain Records',
            reason: '2/4 criteria met',
            browserErrors: [{ step: 8, messages: ['pageerror: NG0203: inject() must be called from an injection context'] }],
        }).id).toBe('browser-error');
    });
});

describe('ReadReportData and RenderReportHtml', () => {
    let root;

    beforeEach(() => {
        root = mkdtempSync(join(tmpdir(), 'mj-report-html-'));
        const laneId = '20261218-0950-d955b967';
        const scriptId = '20261218-0905-d955b967';
        write(join(root, 'times.tsv'), 'target\tstart\tend\tseconds\texit\nnext\t2026-12-18T07:05:57Z\t2026-12-18T11:56:58Z\t17461\t1\n');
        write(join(root, 'memory.tsv'), 'time\tused_mib\n2026-12-18T07:06:00Z\t4200\n2026-12-18T10:48:58Z\t16297\n');
        write(join(root, 'peak-memory.txt'), 'Peak used memory: 16297 MiB at 2026-12-18T10:48:58Z\n');
        writeJson(join(root, 'next/collect.json'), {
            Target: 'next', Exit: 1, Record: 'targets/next/20261218-0905.json',
            ScriptLaneRun: scriptId, LlmLaneRun: laneId, RunDirs: [], Missing: [],
        });
        writeJson(join(root, 'next/targets/next/20261218-0905.json'), {
            Target: 'next', Ref: 'origin/next', Commit: 'd955b967f3dfe3ab', ScriptLaneRun: scriptId, ScriptLaneExit: 1, LlmLaneExit: 1,
        });
        writeJson(join(root, 'next/lanes', scriptId, 'script-lane.json'), {
            runId: scriptId, commit: 'd955b967', appVersion: '6.3.0-edge.6',
            passed: ['T001 - Login Smoke'], passedOnRetry: [], failedTwice: [{ name: 'T181 - MJ Pages', reason: 'replay stopped' }],
            noScript: [], notScriptable: [], notRun: [{ Test: 'T171 - MJ Meet', App: 'suite:Skip', Reason: 'Requires LiveKit' }],
        });
        writeJson(join(root, 'next/lanes', laneId, 'llm-lane.json'), {
            runId: laneId, commit: 'd955b967', appVersion: '6.3.0-edge.6',
            newScript: ['T002 - Home'], scriptKept: [], passedNoScript: [], staleScript: [], passedOnRetry: [],
            failedTwice: [{ name: 'T181 - MJ Pages', reason: '2/4 criteria met; </script> injection check' }],
            notRun: [],
        });
        writeJson(join(root, 'next/apps-status.json'), {
            MJVersion: '6.3.0-edge.6',
            Apps: [
                { Name: 'mj-bizapps-common', Version: '7.0.2', Status: 'installed' },
                { Name: 'more-cheese-demo', Version: 'release', Status: 'failed', Step: 'database', Error: 'semver mismatch' },
            ],
        });
        const failDir = join(root, 'next/lanes', laneId, 'failures/T181');
        writeJson(join(failDir, 'test.json'), {
            name: 'T181 - MJ Pages', number: 'T181', goal: 'Create page and domain',
            startUrl: 'http://localhost:4200/app/data-explorer', criteria: ['Saved page', 'Linked domain'],
            tags: ['P2', 'regression'],
        });
        writeJson(join(failDir, 'browser-errors.json'), [
            { step: 8, messages: ['pageerror: NG0203: inject() failed'] },
        ]);
        writeJson(join(failDir, 'screenshots/run1/steps.json'), [
            { step: 8, file: 'step-08.png', url: 'http://localhost:4200/app/home/record/MJ:%20Page%20Domains/new', reasoning: 'Typed Northstar', actions: [{ type: 'Type', text: 'Northstar' }] },
        ]);
        write(join(failDir, 'screenshots/run1/step-08.png'), 'PNGDATA');
    });

    afterEach(() => {
        rmSync(root, { recursive: true, force: true });
    });

    it('reads run timing, memory telemetry, failure packages, and relative screenshot paths', () => {
        const data = ReadReportData(root, 'Regression run 50245035112');
        expect(data.Title).toBe('Regression run 50245035112');
        expect(data.PeakMemory).toContain('16297 MiB');
        expect(data.MemorySamples).toHaveLength(2);
        expect(data.Targets).toHaveLength(1);
        const next = data.Targets[0];
        expect(next.DurationSeconds).toBe(17461);
        expect(next.Failures).toHaveLength(1);
        expect(next.Failures[0].Cluster.id).toBe('browser-error');
        expect(next.Failures[0].Runs.run1[0].ImagePath).toBe('next/lanes/20261218-0950-d955b967/failures/T181/screenshots/run1/step-08.png');
    });

    it('renders a self-contained HTML report with escaped payload and zero external dependencies', () => {
        const html = RenderReportHtml(ReadReportData(root, 'Regression run 50245035112'));
        expect(html.startsWith('<!doctype html>')).toBe(true);
        expect(html).toContain('Regression run 50245035112');
        expect(html).toContain('next/lanes/20261218-0950-d955b967/failures/T181/screenshots/run1/step-08.png');
        expect(html).not.toContain('<script src=');
        expect(html).not.toContain('<link rel="stylesheet" href="http');
        expect(html).not.toContain('2/4 criteria met; </script>');
        expect(html).toContain('try {');
        expect(html).not.toContain("localStorage.getItem('mj-report-theme') || (matchMedia");
        expect(html).not.toContain("'Step ' + s.Step + '</button>'");
    });

    it('falls back to steps.md when screenshots/run1/steps.json is absent', () => {
        const failDir = join(root, 'next/lanes/20261218-0950-d955b967/failures/T181');
        rmSync(join(failDir, 'screenshots/run1/steps.json'));
        write(join(failDir, 'steps.md'), [
            '# Steps of T181',
            '',
            '## Run 1',
            '',
            '8. On `http://localhost:4200/app/home/record/MJ:%20Page%20Domains/new`: TypeIntoElement',
            '   Reasoning: LiveKitTokenService is not configured in this environment.',
        ].join('\n'));
        const data = ReadReportData(root, 'Regression run 50245035112');
        expect(data.Targets[0].Failures[0].Runs.run1[0].Reasoning).toContain('LiveKitTokenService is not configured');
        expect(data.Targets[0].Failures[0].Cluster.id).toBe('livekit');
    });
});

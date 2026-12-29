import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { CollectTarget, LaneRunOfLog, NewestRecord, ReadCollected, RunDirsOfLog } from '../collect.mjs';

const SCRIPT_RUN = '20261208-1405-0ea7d349';
const LLM_RUN = '20261208-1512-0ea7d349';

function write(path, text) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
}

function writeJson(path, value) {
    write(path, `${JSON.stringify(value, null, 2)}\n`);
}

function record(stamp, scriptRun, scriptExit, llmExit) {
    return {
        Target: 'next', Ref: 'origin/next', Commit: '0ea7d3496fb08bbe2b3fbadb77011ba8480e1180', Project: 'mj-regression-next',
        ScriptLaneRun: scriptRun, ScriptLaneExit: scriptExit, LlmLaneExit: llmExit,
    };
}

/** A source checkout with the files that run-target.sh and the lanes write for one target run. */
function makeSource(root) {
    const results = join(root, 'docker/regression/test-results');
    writeJson(join(results, 'apps-status.json'), { MJVersion: '6.3.0-edge.2', Apps: [{ Name: 'mj-bizapps-common', Version: '5.67.0', Status: 'installed' }] });
    writeJson(join(results, 'gaps.json'), { MJVersion: '6.3.0-edge.2', Commit: '0ea7d3496f', Apps: ['mj-committees'], Gaps: [] });
    write(join(results, 'gaps.md'), '# Open App gaps\n');
    write(join(results, 'targets/ports-next.override.yml'), 'services:\n');

    writeJson(join(results, 'targets/next/20261201-0900.json'), record('20261201-0900', null, null, null));
    writeJson(join(results, 'targets/next/20261208-1405.json'), record('20261208-1405', SCRIPT_RUN, 1, 1));
    write(join(results, 'targets/next/20261208-1405-script-lane.log'), `Script lane run ${SCRIPT_RUN}\nReplaying 151 tests...\n`);
    write(join(results, 'targets/next/20261208-1405-llm-lane.log'), `LLM lane run ${LLM_RUN}\nRunning 18 tests with the model...\n`);

    const scriptLane = join(results, 'lanes', SCRIPT_RUN);
    writeJson(join(scriptLane, 'plan.json'), { Header: { RunId: SCRIPT_RUN } });
    write(join(scriptLane, 'run1.log'), 'Run directory: /app/test-results/run-20261208T140600Z\n...\nRun directory: /app/test-results/run-20261208T140600Z\n');
    write(join(scriptLane, 'run2.log'), 'Run directory: /app/test-results/run-20261208T145000Z\n');
    writeJson(join(scriptLane, 'script-lane.json'), { runId: SCRIPT_RUN, passed: ['T001 - Login Smoke'], passedOnRetry: [], failedTwice: [], noScript: [], notScriptable: [], notRun: [] });

    const llmLane = join(results, 'lanes', LLM_RUN);
    writeJson(join(llmLane, 'llm-plan.json'), { Header: { RunId: LLM_RUN } });
    write(join(llmLane, 'llm-run1.log'), 'Run directory: /app/test-results/run-20261208T151300Z\n');
    write(join(llmLane, 'llm-run2.log'), 'Run directory: /app/test-results/run-20261208T154000Z\n');
    writeJson(join(llmLane, 'llm-lane.json'), { runId: LLM_RUN, failedTwice: [{ name: 'T058 - Actions Overview', reason: 'goal-completion: failed' }] });
    write(join(llmLane, 'failures/T058/issue.md'), '# T058\n');
    write(join(llmLane, 'failures/T058/screenshots/run1/step-01.png'), 'png');

    write(join(results, 'lanes/20261201-0900-11111111/script-lane.json'), '{}\n');
    for (const run of ['run-20261208T140600Z', 'run-20261208T145000Z', 'run-20261208T151300Z', 'run-20261208T154000Z', 'run-20261201T090000Z']) {
        writeJson(join(results, run, 'results.json'), { testResults: [] });
        write(join(results, run, 'report.md'), '# Report\n');
        write(join(results, run, 'report.html'), '<html></html>\n');
        write(join(results, run, 'screenshots/T001/step-01.png'), 'png');
    }
    return root;
}

describe('NewestRecord', () => {
    const names = ['20261201-0900.json', '20261208-1405.json', '20261208-1405-script-lane.log', '20261208-1405-llm-lane.log', 'notes.json'];

    it('gives the run record with the newest stamp', () => {
        expect(NewestRecord(names)).toBe('20261208-1405.json');
    });

    it('gives only a record whose stamp is not before the given stamp', () => {
        expect(NewestRecord(names, '20261208-1405')).toBe('20261208-1405.json');
        expect(NewestRecord(names, '20261208-1406')).toBeNull();
    });

    it('gives null when there is no run record', () => {
        expect(NewestRecord(['20261208-1405-script-lane.log'])).toBeNull();
    });
});

describe('RunDirsOfLog', () => {
    it('gives each run folder that a lane log names, one time each', () => {
        const log = 'Run directory: /app/test-results/run-20261208T140600Z\nother line\nRun directory: /app/test-results/run-20261208T140600Z\nRun directory: /app/test-results/run-20261208T145000Z\n';
        expect(RunDirsOfLog(log)).toEqual(['run-20261208T140600Z', 'run-20261208T145000Z']);
    });

    it('gives no folder for a log with no run directory line', () => {
        expect(RunDirsOfLog('ERROR: the stack is down\n')).toEqual([]);
    });
});

describe('LaneRunOfLog', () => {
    it('gives the run id that the lane printed first', () => {
        expect(LaneRunOfLog(`Script lane run ${SCRIPT_RUN}\n`, 'script')).toBe(SCRIPT_RUN);
        expect(LaneRunOfLog(`LLM lane run ${LLM_RUN}\nLLM lane run other\n`, 'llm')).toBe(LLM_RUN);
    });

    it('gives null when the lane printed no run id', () => {
        expect(LaneRunOfLog('ERROR: no docker\n', 'llm')).toBeNull();
    });
});

describe('CollectTarget', () => {
    let root;
    let source;
    let out;

    beforeEach(() => {
        root = mkdtempSync(join(tmpdir(), 'collect-test-'));
        source = makeSource(join(root, 'source'));
        out = join(root, 'out');
    });

    afterEach(() => {
        rmSync(root, { recursive: true, force: true });
    });

    it('copies the newest run record, its lane logs, the lane folders, the run folders and the shared files', () => {
        const manifest = CollectTarget({ Target: 'next', Source: source, Out: out, Exit: 1 });
        const dir = join(out, 'next');

        expect(manifest).toEqual({
            Target: 'next',
            Source: source,
            Since: null,
            Exit: 1,
            Record: 'targets/next/20261208-1405.json',
            ScriptLaneRun: SCRIPT_RUN,
            LlmLaneRun: LLM_RUN,
            RunDirs: ['run-20261208T140600Z', 'run-20261208T145000Z', 'run-20261208T151300Z', 'run-20261208T154000Z'],
            Missing: [],
        });
        for (const file of [
            'targets/next/20261208-1405.json', 'targets/next/20261208-1405-script-lane.log', 'targets/next/20261208-1405-llm-lane.log',
            `lanes/${SCRIPT_RUN}/script-lane.json`, `lanes/${SCRIPT_RUN}/run2.log`,
            `lanes/${LLM_RUN}/llm-lane.json`, `lanes/${LLM_RUN}/failures/T058/issue.md`, `lanes/${LLM_RUN}/failures/T058/screenshots/run1/step-01.png`,
            'run-20261208T140600Z/report.md', 'run-20261208T154000Z/report.html', 'run-20261208T151300Z/screenshots/T001/step-01.png',
            'apps-status.json', 'gaps.json', 'gaps.md', 'collect.json',
        ]) {
            expect(existsSync(join(dir, file)), file).toBe(true);
        }
        expect(JSON.parse(readFileSync(join(dir, 'collect.json'), 'utf8'))).toEqual(manifest);
    });

    it('does not copy older records, lane folders or run folders that the record does not name', () => {
        CollectTarget({ Target: 'next', Source: source, Out: out });
        const dir = join(out, 'next');
        expect(existsSync(join(dir, 'targets/next/20261201-0900.json'))).toBe(false);
        expect(existsSync(join(dir, 'lanes/20261201-0900-11111111'))).toBe(false);
        expect(existsSync(join(dir, 'run-20261201T090000Z'))).toBe(false);
    });

    it('names the shared files that the source does not have', () => {
        rmSync(join(source, 'docker/regression/test-results/gaps.json'));
        rmSync(join(source, 'docker/regression/test-results/gaps.md'));
        expect(CollectTarget({ Target: 'next', Source: source, Out: out }).Missing).toEqual(['gaps.json', 'gaps.md']);
    });

    it('copies only the manifest when no record is as new as the start of the run', () => {
        const manifest = CollectTarget({ Target: 'next', Source: source, Out: out, Since: '20261208-1500', Exit: 2 });
        expect(manifest).toMatchObject({ Record: null, ScriptLaneRun: null, LlmLaneRun: null, RunDirs: [], Exit: 2, Since: '20261208-1500' });
        expect(existsSync(join(out, 'next/collect.json'))).toBe(true);
        expect(existsSync(join(out, 'next/apps-status.json'))).toBe(false);
        expect(existsSync(join(out, 'next/targets'))).toBe(false);
    });

    it('copies only the script lane when the LLM lane did not run', () => {
        rmSync(join(source, 'docker/regression/test-results/targets/next/20261208-1405-llm-lane.log'));
        const manifest = CollectTarget({ Target: 'next', Source: source, Out: out });
        expect(manifest.LlmLaneRun).toBeNull();
        expect(manifest.RunDirs).toEqual(['run-20261208T140600Z', 'run-20261208T145000Z']);
        expect(existsSync(join(out, 'next/lanes', LLM_RUN))).toBe(false);
    });

    it('fails for a target name that is not a plain name', () => {
        expect(() => CollectTarget({ Target: '../next', Source: source, Out: out })).toThrow('Not a target name: ../next');
    });

    it('writes only the manifest when the source has no results folder, so the summary still names the target', () => {
        const manifest = CollectTarget({ Target: 'lts', Source: join(root, 'missing'), Out: out, Exit: 2 });
        expect(manifest).toMatchObject({ Target: 'lts', Exit: 2, Record: null, RunDirs: [] });
        expect(JSON.parse(readFileSync(join(out, 'lts/collect.json'), 'utf8'))).toEqual(manifest);
        expect(ReadCollected(out).map((entry) => entry.Target)).toEqual(['lts']);
    });
});

describe('ReadCollected', () => {
    let root;

    beforeEach(() => {
        root = mkdtempSync(join(tmpdir(), 'collect-read-test-'));
    });

    afterEach(() => {
        rmSync(root, { recursive: true, force: true });
    });

    it('reads each collected target, with next, edge and lts first', () => {
        const source = makeSource(join(root, 'source'));
        const out = join(root, 'out');
        CollectTarget({ Target: 'next', Source: source, Out: out, Exit: 1 });
        writeJson(join(out, 'lts/collect.json'), { Target: 'lts', Exit: 2, Record: null, ScriptLaneRun: null, LlmLaneRun: null, RunDirs: [], Missing: [] });
        write(join(out, 'lts/run-target.log'), 'Target lts: origin/lts/6.2\nERROR: the image build failed\nmore\n');
        writeJson(join(out, 'edge/collect.json'), { Target: 'edge', Exit: 0, Record: null, ScriptLaneRun: null, LlmLaneRun: null, RunDirs: [], Missing: [] });
        mkdirSync(join(out, 'not-a-target'));

        const entries = ReadCollected(out);

        expect(entries.map((entry) => entry.Target)).toEqual(['next', 'edge', 'lts']);
        const [next, , lts] = entries;
        expect(next.Record.ScriptLaneRun).toBe(SCRIPT_RUN);
        expect(next.ScriptLane.passed).toEqual(['T001 - Login Smoke']);
        expect(next.LlmLane.failedTwice[0].name).toBe('T058 - Actions Overview');
        expect(next.AppsStatus.Apps).toHaveLength(1);
        expect(next.Gaps.Gaps).toEqual([]);
        expect(next.ErrorLine).toBeNull();
        expect(lts.Record).toBeNull();
        expect(lts.ScriptLane).toBeNull();
        expect(lts.ErrorLine).toBe('ERROR: the image build failed');
    });
});

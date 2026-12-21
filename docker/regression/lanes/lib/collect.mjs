/**
 * Copies the results of one target run out of the source of the target, and reads collected
 * results back for the summary.
 *
 * The collected folder of a target keeps the layout of `docker/regression/test-results`:
 *   collect.json                                what was collected (see {@link CollectTarget})
 *   targets/<target>/<stamp>.json               the run record, with its -script-lane.log and -llm-lane.log
 *   lanes/<run id>/                             each lane folder that the run made, with the failure packages
 *   run-<time>/                                 each test-runner run folder that a lane log names
 *   apps-status.json, gaps.json, gaps.md        when the source has them
 *   run-target.log                              the output of run-target.sh, when the caller wrote it here
 */
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const RESULTS_DIR = 'docker/regression/test-results';
const RECORD_NAME = /^(\d{8}-\d{4})\.json$/;
const RECORD_PATH = /^targets\/[a-z0-9][a-z0-9-]*\/\d{8}-\d{4}\.json$/;
const STAMP = /^\d{8}-\d{4}$/;
const TARGET_NAME = /^[a-z0-9][a-z0-9-]*$/;
const RUN_ID = /^[\w.-]+$/;
const RUN_DIR_LINE = /^Run directory: \/app\/test-results\/(run-[\w.-]+)\s*$/gm;
const LANE_RUN_LINE = { script: /^Script lane run (\S+)\s*$/m, llm: /^LLM lane run (\S+)\s*$/m };
const SHARED_FILES = ['apps-status.json', 'gaps.json', 'gaps.md'];
const MANIFEST = 'collect.json';
const RUN_TARGET_LOG = 'run-target.log';
const KNOWN_ORDER = ['next', 'edge', 'lts'];

/**
 * The newest run record among the file names of a `targets/<target>` folder, or null. With
 * `since` (a `YYYYMMDD-HHMM` stamp), a record with an older stamp does not count.
 */
export function NewestRecord(names, since) {
    const stamps = names.map((name) => RECORD_NAME.exec(name)?.[1]).filter((stamp) => stamp && (!since || stamp >= since)).sort();
    return stamps.length > 0 ? `${stamps[stamps.length - 1]}.json` : null;
}

/** The run folders (`run-<time>`) that the lines `Run directory: /app/test-results/...` of a log name, one time each. */
export function RunDirsOfLog(text) {
    return [...new Set([...text.matchAll(RUN_DIR_LINE)].map((match) => match[1]))];
}

/** The run id that a lane printed first in its log (`lane`: `script` or `llm`), or null. */
export function LaneRunOfLog(text, lane) {
    const id = LANE_RUN_LINE[lane].exec(text)?.[1];
    return id && RUN_ID.test(id) ? id : null;
}

function readTextIfExists(path) {
    return existsSync(path) ? readFileSync(path, 'utf8') : '';
}

function readJsonIfExists(path) {
    return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null;
}

function copyInto(fromRoot, toRoot, relative) {
    cpSync(join(fromRoot, relative), join(toRoot, relative), { recursive: true });
}

/** The run folders that the logs of a lane folder name, in log name order. */
function runDirsOfLane(laneDir) {
    if (!existsSync(laneDir)) return [];
    const logs = readdirSync(laneDir).filter((name) => name.endsWith('.log')).sort();
    return logs.flatMap((name) => RunDirsOfLog(readFileSync(join(laneDir, name), 'utf8')));
}

/**
 * Copies the newest run record of a target and the results it points to into `<Out>/<Target>/`,
 * and writes `collect.json` there.
 *
 * `options`: `Target` (a plain name), `Source` (the checkout the lanes ran in), `Out`, and the
 * optional `Since` (a `YYYYMMDD-HHMM` stamp: older records do not count) and `Exit` (the exit
 * code of run-target.sh). With no record (or no results folder), only `collect.json` is written.
 * Returns its content.
 */
export function CollectTarget({ Target, Source, Out, Since = null, Exit = null }) {
    if (!TARGET_NAME.test(Target ?? '')) throw new Error(`Not a target name: ${Target}`);
    if (Since !== null && !STAMP.test(Since)) throw new Error(`Not a YYYYMMDD-HHMM stamp: ${Since}`);
    const results = join(Source, RESULTS_DIR);
    const dir = join(Out, Target);
    mkdirSync(dir, { recursive: true });

    // A target that stopped before its source had results still gets a manifest, so the summary names it.
    const recordsDir = join(results, 'targets', Target);
    const recordName = existsSync(recordsDir) ? NewestRecord(readdirSync(recordsDir), Since) : null;
    const manifest = { Target, Source, Since, Exit, Record: null, ScriptLaneRun: null, LlmLaneRun: null, RunDirs: [], Missing: [] };
    if (recordName) {
        const stamp = recordName.slice(0, -'.json'.length);
        const record = JSON.parse(readFileSync(join(recordsDir, recordName), 'utf8'));
        const logs = [recordName, `${stamp}-script-lane.log`, `${stamp}-llm-lane.log`].filter((name) => existsSync(join(recordsDir, name)));
        for (const name of logs) copyInto(results, dir, join('targets', Target, name));

        const scriptRun = record.ScriptLaneRun && RUN_ID.test(record.ScriptLaneRun)
            ? record.ScriptLaneRun
            : LaneRunOfLog(readTextIfExists(join(recordsDir, `${stamp}-script-lane.log`)), 'script');
        const llmRun = LaneRunOfLog(readTextIfExists(join(recordsDir, `${stamp}-llm-lane.log`)), 'llm');
        const lanes = [scriptRun, llmRun].filter((id) => id && existsSync(join(results, 'lanes', id)));
        for (const id of lanes) copyInto(results, dir, join('lanes', id));
        const runDirs = [...new Set(lanes.flatMap((id) => runDirsOfLane(join(results, 'lanes', id))))]
            .filter((name) => existsSync(join(results, name)));
        for (const name of runDirs) copyInto(results, dir, name);

        const shared = SHARED_FILES.filter((name) => existsSync(join(results, name)));
        for (const name of shared) copyInto(results, dir, name);
        Object.assign(manifest, {
            Record: `targets/${Target}/${recordName}`,
            ScriptLaneRun: lanes.includes(scriptRun) ? scriptRun : null,
            LlmLaneRun: lanes.includes(llmRun) ? llmRun : null,
            RunDirs: runDirs,
            Missing: SHARED_FILES.filter((name) => !shared.includes(name)),
        });
    }
    writeFileSync(join(dir, MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`);
    return manifest;
}

/** The last line of a run-target.sh log that starts with `ERROR:`, or null. */
function lastErrorLine(text) {
    const lines = text.split('\n').filter((line) => line.startsWith('ERROR:'));
    return lines.length > 0 ? lines[lines.length - 1] : null;
}

function targetOrder(a, b) {
    const rank = (name) => (KNOWN_ORDER.includes(name) ? KNOWN_ORDER.indexOf(name) : KNOWN_ORDER.length);
    return rank(a) - rank(b) || a.localeCompare(b);
}

/**
 * Reads each collected target of a results folder: `{ Target, Manifest, Record, ScriptLane,
 * LlmLane, AppsStatus, Gaps, ErrorLine }`, with `null` for each file that is not there. A folder
 * with no `collect.json` is not a target. `next`, `edge` and `lts` come first.
 */
export function ReadCollected(dir) {
    const targets = readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && existsSync(join(dir, entry.name, MANIFEST)))
        .map((entry) => entry.name)
        .sort(targetOrder);
    return targets.map((target) => {
        const home = join(dir, target);
        const manifest = JSON.parse(readFileSync(join(home, MANIFEST), 'utf8'));
        const lane = (id, file) => (id && RUN_ID.test(id) ? readJsonIfExists(join(home, 'lanes', id, file)) : null);
        const recordPath = manifest.Record && RECORD_PATH.test(manifest.Record) ? join(home, manifest.Record) : null;
        return {
            Target: target,
            Manifest: manifest,
            Record: recordPath ? readJsonIfExists(recordPath) : null,
            ScriptLane: lane(manifest.ScriptLaneRun, 'script-lane.json'),
            LlmLane: lane(manifest.LlmLaneRun, 'llm-lane.json'),
            AppsStatus: readJsonIfExists(join(home, 'apps-status.json')),
            Gaps: readJsonIfExists(join(home, 'gaps.json')),
            ErrorLine: lastErrorLine(readTextIfExists(join(home, RUN_TARGET_LOG))),
        };
    });
}

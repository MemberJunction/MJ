/**
 * Pure helpers for the Markdown summary of collected target runs (see collect.mjs). No file
 * access happens here.
 */
import { NotRunByApp } from './plan.mjs';

const MEANINGS = {
    0: 'no test failed two times',
    1: 'at least one test failed two times',
    2: 'the target could not run',
};
const OVERALL_MEANINGS = {
    0: 'no test failed two times',
    1: 'at least one test failed two times',
    2: 'at least one target could not run',
};
const UNKNOWN_EXIT = 'not known: no exit code and no run record';
const REASON_LENGTH = 160;
const NO_LANE = '—';

/**
 * The exit code of a target run: the code that run-target.sh gave (`manifest.Exit`), else the
 * code its run record implies (as run-target.sh computes it), else null.
 */
export function TargetExit(manifest, record) {
    if (Number.isInteger(manifest?.Exit)) return manifest.Exit;
    if (!record) return null;
    if (record.ScriptLaneExit === 2 || record.LlmLaneExit === 2) return 2;
    if (Number.isInteger(record.LlmLaneExit)) return record.LlmLaneExit;
    return Number.isInteger(record.ScriptLaneExit) ? record.ScriptLaneExit : 0;
}

/** What an exit code of run-target.sh means. */
export function ExitMeaning(code) {
    return MEANINGS[code] ?? UNKNOWN_EXIT;
}

/** The exit code of a run of several targets: 2 before 1 before 0. A code that is not known counts as 2. */
export function OverallExit(codes) {
    if (codes.some((code) => code === null || code === 2)) return 2;
    return codes.includes(1) ? 1 : 0;
}

/**
 * The counts of one lane result file (`kind`: `script` or `llm`): `{ Passed, PassedOnRetry,
 * FailedTwice, NotRun }`, or null when the lane did not run. `Passed` counts the tests that
 * passed in the first run.
 */
export function LaneCounts(lane, kind) {
    if (!lane) return null;
    const passedOnRetry = lane.passedOnRetry?.length ?? 0;
    const passedAll = kind === 'script'
        ? (lane.passed?.length ?? 0) + passedOnRetry
        : ['newScript', 'scriptKept', 'passedNoScript', 'staleScript'].reduce((sum, group) => sum + (lane[group]?.length ?? 0), 0);
    return { Passed: passedAll - passedOnRetry, PassedOnRetry: passedOnRetry, FailedTwice: lane.failedTwice?.length ?? 0, NotRun: lane.notRun?.length ?? 0 };
}

function cut(text) {
    return text.length > REASON_LENGTH ? `${text.slice(0, REASON_LENGTH)}…` : text;
}

function resultLine(code) {
    return code === null ? `${UNKNOWN_EXIT}.` : `exit ${code}, ${ExitMeaning(code)}.`;
}

function countsTable(script, llm) {
    if (!script && !llm) return ['No lane ran.', ''];
    const cell = (counts, key) => (counts ? String(counts[key]) : NO_LANE);
    const row = (label, key) => `| ${label} | ${cell(script, key)} | ${cell(llm, key)} |`;
    return [
        '| | Script lane | LLM lane |',
        '|---|---:|---:|',
        row('Passed', 'Passed'),
        row('Passed on retry', 'PassedOnRetry'),
        row('Failed two times', 'FailedTwice'),
        row('Not run', 'NotRun'),
        '',
    ];
}

/** The tests that failed two times for the target: those of the LLM lane when it ran, else those of the script lane. */
function failedLines(entry) {
    const [label, failed] = entry.LlmLane ? ['LLM lane', entry.LlmLane.failedTwice ?? []] : ['script lane', entry.ScriptLane?.failedTwice ?? []];
    if (failed.length === 0) return [];
    return [`Failed two times (${label}):`, ...failed.map(({ name, reason }) => `- ${name} — ${cut(reason ?? '')}`), ''];
}

function notRunLines(entry) {
    const seen = new Set();
    const notRun = [...(entry.ScriptLane?.notRun ?? []), ...(entry.LlmLane?.notRun ?? [])].filter((row) => !seen.has(row.Test) && seen.add(row.Test));
    if (notRun.length === 0) return [];
    const rows = NotRunByApp(notRun).map((row) => `- ${row.App} (${row.Reason}): ${row.Count} ${row.Count === 1 ? 'test' : 'tests'}`);
    return ['Not run, by app:', ...rows, ''];
}

function appsLine(appsStatus) {
    if (!appsStatus) return 'Open Apps: no app status file.';
    const apps = appsStatus.Apps ?? [];
    const absent = apps.filter((app) => app.Status !== 'installed');
    const text = `Open Apps: ${apps.length - absent.length} of ${apps.length} installed.`;
    if (absent.length === 0) return text;
    const names = absent.map((app) => `${app.Name} (${app.Status}${app.Step ? ` in the ${app.Step} step` : ''})`);
    return `${text} Not installed: ${names.join(', ')}.`;
}

function gapsLine(gaps) {
    if (!gaps) return 'App gaps: no gap report.';
    const count = gaps.Gaps?.length ?? 0;
    const apps = gaps.Apps?.length ?? 0;
    if (count === 0) return `App gaps: none in ${apps} apps (gaps.md).`;
    return `App gaps: ${count} in ${new Set(gaps.Gaps.map((gap) => gap.App)).size} of ${apps} apps (gaps.md).`;
}

function sourceLine(entry) {
    const version = entry.ScriptLane?.appVersion ?? entry.LlmLane?.appVersion ?? entry.AppsStatus?.MJVersion;
    const commit = String(entry.Record.Commit ?? '').slice(0, 10);
    return `- Source: ${entry.Record.Ref} at ${commit}${version ? `, MJ ${version}` : ''}`;
}

/** The Markdown section of one collected target (an entry of `ReadCollected`). */
function targetSection(entry) {
    const code = TargetExit(entry.Manifest, entry.Record);
    const lines = [`## ${entry.Target}`, ''];
    if (entry.Record) lines.push(sourceLine(entry));
    lines.push(`- Result: ${resultLine(code)}`);
    if (!entry.Record) {
        lines.push('- No run record: the target stopped before its lanes ended.');
        if (entry.ErrorLine) lines.push(`- Reason: ${entry.ErrorLine}`);
        return [...lines, ''];
    }
    if (code === 2 && entry.ErrorLine) lines.push(`- Reason: ${entry.ErrorLine}`);
    lines.push('');
    return [
        ...lines,
        ...countsTable(LaneCounts(entry.ScriptLane, 'script'), LaneCounts(entry.LlmLane, 'llm')),
        ...failedLines(entry),
        ...notRunLines(entry),
        appsLine(entry.AppsStatus),
        gapsLine(entry.Gaps),
        '',
    ];
}

/**
 * The Markdown summary of the collected targets of one run (the entries of `ReadCollected`):
 * the result of the run, then for each target the counts of each lane, the tests that failed two
 * times, the tests not run by app, the Open Apps that did not install and the app gaps.
 */
export function SummaryMarkdown(title, entries) {
    const lines = [`# ${title}`, ''];
    if (entries.length === 0) return [...lines, 'No target results in this folder.', ''].join('\n');
    const overall = OverallExit(entries.map((entry) => TargetExit(entry.Manifest, entry.Record)));
    lines.push(`Result: exit ${overall}, ${OVERALL_MEANINGS[overall]}.`, '');
    return [...lines, ...entries.flatMap(targetSection)].join('\n');
}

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

const FAILURE_CLUSTERS = [
    {
        id: 'auth',
        label: 'Unauthorized Navigation',
        tone: 'warn',
        match: (hay) => /not authorized to open nav item|access denied|unauthorized|unable to access the admin|redirects back to \/app\/home/i.test(hay),
    },
    {
        id: 'livekit',
        label: 'LiveKit Unconfigured',
        tone: 'warn',
        match: (hay) => /livekittokenservice|livekit_url|livekit_api_key|livekit is not configured/i.test(hay),
    },
    {
        id: 'moved-app',
        label: 'Moved / Deprecated App',
        tone: 'warn',
        match: (hay) =>
            /does not exist in (this environment|(the )?app(lication)? switcher)|not present (anywhere )?in (this environment|(the )?app(lication)? switcher)|no apps match|no (standalone )?(lists|file browser|permissions|credentials) app|app.*deprecated|cannot find (the )?(lists|file browser|permissions|credentials) app/i.test(hay),
    },
    {
        id: 'timeout',
        label: 'Timeout / Budget Exceeded',
        tone: 'warn',
        match: (hay) => /timebudgetexceeded|timed out|timeout/i.test(hay),
    },
    {
        id: 'browser-error',
        label: 'Browser / App Error',
        tone: 'err',
        match: (hay, cleanMessages) =>
            /ng\d{4}|pageerror:|typeerror:|referenceerror:|graphql.*error|cannot query field|500 internal server/i.test(hay)
            || cleanMessages.some((m) => m.trim() === '…'),
    },
];

const DEFAULT_CLUSTER = { id: 'goal-failure', label: 'Goal / Criteria Failure', tone: 'err' };

/** Classifies one failing test into a root-cause cluster from its verdict, browser errors, and step reasoning. */
export function ClassifyFailure({ name = '', reason = '', browserErrors = [], stepReasonings = [] }) {
    const cleanMessages = (browserErrors ?? [])
        .flatMap((entry) => entry?.messages ?? [])
        .filter((msg) => !/\[Auth\] Could not load the (provider catalog|login screen design)/i.test(msg));
    const haystack = `${cleanMessages.join('\n')}\n${(stepReasonings ?? []).join('\n')}\n${reason ?? ''}\n${name ?? ''}`;
    for (const rule of FAILURE_CLUSTERS) {
        if (rule.match(haystack, cleanMessages)) {
            return { id: rule.id, label: rule.label, tone: rule.tone };
        }
    }
    return { ...DEFAULT_CLUSTER };
}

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

function sanitizeInlineMarkdown(text) {
    return String(text ?? '')
        .replace(/[\r\n]+/g, ' ')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

function cut(text) {
    const clean = sanitizeInlineMarkdown(text);
    return clean.length > REASON_LENGTH ? `${clean.slice(0, REASON_LENGTH)}…` : clean;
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

/** The tests that failed two times for the target, grouped by root-cause cluster in collapsible details blocks. */
function failedLines(entry, errorsByTest) {
    const [label, failed] = entry.LlmLane ? ['LLM lane', entry.LlmLane.failedTwice ?? []] : ['script lane', entry.ScriptLane?.failedTwice ?? []];
    if (failed.length === 0) return [];

    const groups = new Map();
    for (const item of failed) {
        const extra = errorsByTest?.get(item.name);
        const browserErrors = Array.isArray(extra) ? extra : (extra?.browserErrors ?? []);
        const stepReasonings = Array.isArray(extra) ? [] : (extra?.stepReasonings ?? []);
        const cluster = ClassifyFailure({ name: item.name, reason: item.reason, browserErrors, stepReasonings });
        const bucket = groups.get(cluster.id) ?? { cluster, items: [] };
        bucket.items.push(item);
        groups.set(cluster.id, bucket);
    }

    const sorted = [...groups.values()].sort((a, b) => b.items.length - a.items.length);
    const out = [`Failed two times (${label}):`, ''];
    sorted.forEach(({ cluster, items }, index) => {
        const openAttr = index === 0 ? ' open' : '';
        out.push(`<details${openAttr}>`);
        out.push(`<summary><strong>${cluster.label}</strong> (${items.length} ${items.length === 1 ? 'test' : 'tests'})</summary>`);
        out.push('');
        for (const { name, reason } of items) {
            out.push(`- ${sanitizeInlineMarkdown(name)} — ${cut(reason ?? '')}`);
        }
        out.push('');
        out.push('</details>', '');
    });
    return out;
}

function mermaidOutcomeBlock(script, llm, notRunCount) {
    if (!script && !llm) return [];
    const scriptPassed = (script?.Passed ?? 0) + (script?.PassedOnRetry ?? 0);
    const llmRecovered = (llm?.Passed ?? 0) + (llm?.PassedOnRetry ?? 0);
    const failedTwice = llm ? llm.FailedTwice : (script?.FailedTwice ?? 0);
    const slices = [
        ['Script Passed', scriptPassed],
        ['LLM Recovered', llmRecovered],
        ['Failed Twice', failedTwice],
        ['Not Run', notRunCount],
    ].filter(([, value]) => value > 0);
    if (slices.length === 0) return [];
    return [
        '```mermaid',
        'pie showData',
        '    title Run Outcome Breakdown',
        ...slices.map(([label, value]) => `    "${label}" : ${value}`),
        '```',
        '',
    ];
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
function targetSection(entry, options) {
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
    const script = LaneCounts(entry.ScriptLane, 'script');
    const llm = LaneCounts(entry.LlmLane, 'llm');
    const notRunSeen = new Set();
    const notRunAll = [...(entry.ScriptLane?.notRun ?? []), ...(entry.LlmLane?.notRun ?? [])]
        .filter((row) => !notRunSeen.has(row.Test) && notRunSeen.add(row.Test));
    const errorsByTest = options?.FailureErrorsByTarget?.get(entry.Target);
    lines.push('');
    return [
        ...lines,
        ...countsTable(script, llm),
        ...mermaidOutcomeBlock(script, llm, notRunAll.length),
        ...failedLines(entry, errorsByTest),
        ...notRunLines(entry),
        appsLine(entry.AppsStatus),
        gapsLine(entry.Gaps),
        '',
    ];
}

function alertKind(overall) {
    if (overall === 0) return 'TIP';
    if (overall === 1) return 'CAUTION';
    return 'WARNING';
}

/**
 * The Markdown summary of the collected targets of one run (the entries of `ReadCollected`):
 * GitHub alert banner, artifact download instructions, Mermaid breakdown, lane counts,
 * root-cause-clustered failures, tests not run by app, Open Apps status and app gaps.
 */
export function SummaryMarkdown(title, entries, options = {}) {
    const lines = [`# ${title}`, ''];
    if (entries.length === 0) return [...lines, 'No target results in this folder.', ''].join('\n');
    const overall = OverallExit(entries.map((entry) => TargetExit(entry.Manifest, entry.Record)));
    lines.push(`> [!${alertKind(overall)}]`);
    lines.push(`> Result: exit ${overall}, ${OVERALL_MEANINGS[overall]}.`);
    if (options.ArtifactName) {
        lines.push(`> Download artifact \`${options.ArtifactName}\` and open \`index.html\` for interactive screenshots, failure clusters, and diagnostics.`);
    }
    if (options.RunId && options.ArtifactName) {
        const repo = options.Repo ?? 'MemberJunction/MJ';
        lines.push(`> Agent download: \`gh run download ${options.RunId} --repo ${repo} --name ${options.ArtifactName} -D /tmp/run-${options.RunId}\` (machine-readable summary at \`report.json\`).`);
    }
    lines.push('');
    return [...lines, ...entries.flatMap((entry) => targetSection(entry, options))].join('\n');
}

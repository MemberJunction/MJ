/**
 * Pure helpers for the LLM lane: sort the results into groups, keep the not-scriptable list,
 * and write the text of the script PR. No file access happens here.
 */

const NO_RESULT = 'no result for this test';
const NO_REFUSAL_REASON = 'no script was recorded; the log gives no reason';
const REFUSAL_LINE = /\[(T\d+)\] Not recording trace: (.*)$/gm;

function testNumber(name) {
    return name.split(' ')[0];
}

/** A reason with a bracket detail that the line end cut off loses that detail. */
function wholeReason(reason) {
    const open = reason.lastIndexOf(' [');
    return open >= 0 && !reason.includes(']', open) ? reason.slice(0, open) : reason;
}

/** Reads the reason the recorder gave for each refused run from a test-runner log (T number → reason). */
export function ParseRefusals(logText) {
    const refusals = {};
    for (const [, number, reason] of logText.matchAll(REFUSAL_LINE)) {
        refusals[number] = wholeReason(reason.trim());
    }
    return refusals;
}

function groupOfPassed(name, input) {
    const refusal = input.Refusals[testNumber(name)];
    if (input.ChangedScripts.includes(name)) return { Group: 'newScript', Entry: name };
    if (!input.HadScript.includes(name)) return { Group: 'passedNoScript', Entry: { name, reason: refusal ?? NO_REFUSAL_REASON } };
    return refusal ? { Group: 'staleScript', Entry: { name, reason: refusal } } : { Group: 'scriptKept', Entry: name };
}

/**
 * Sorts the tests of an LLM lane run into result groups.
 *
 * `input`: `Input` (test names), `FirstRun` and `RetryRun` (results), `ChangedScripts` (names whose
 * script in the stack differs from the file), `HadScript` (names that had a script before the
 * run) and `Refusals` (from {@link ParseRefusals}).
 */
export function ClassifyLlmLane(input) {
    const first = new Map(input.FirstRun.map((r) => [r.Name, r]));
    const retry = new Map(input.RetryRun.map((r) => [r.Name, r]));
    const result = { newScript: [], scriptKept: [], passedNoScript: [], staleScript: [], passedOnRetry: [], failedTwice: [] };
    for (const name of input.Input) {
        const passedFirst = first.get(name)?.Passed === true;
        const passedRetry = retry.get(name)?.Passed === true;
        if (!passedFirst && !passedRetry) {
            result.failedTwice.push({ name, reason: retry.get(name)?.Reason ?? first.get(name)?.Reason ?? NO_RESULT });
            continue;
        }
        if (!passedFirst) result.passedOnRetry.push(name);
        const { Group, Entry } = groupOfPassed(name, input);
        result[Group].push(Entry);
    }
    return result;
}

/**
 * Returns the not-scriptable list after a run: tests that passed with no usable script are added
 * (the first date is kept), tests that got a script are removed. Keys are sorted.
 */
export function UpdateNotScriptable(list, result, today) {
    const next = { ...list };
    for (const name of result.newScript) delete next[name];
    for (const { name, reason } of [...result.passedNoScript, ...result.staleScript]) {
        next[name] = { reason, since: list[name]?.since ?? today };
    }
    return Object.fromEntries(Object.keys(next).sort().map((name) => [name, next[name]]));
}

function section(title, lines) {
    return lines.length > 0 ? [`## ${title}`, '', ...lines.map((line) => `- ${line}`), ''] : [];
}

function withReason(entries) {
    return entries.map(({ name, reason }) => `${name} — ${reason}`);
}

/** The text of the script PR for one LLM lane run. */
export function BuildScriptPrBody(result) {
    return [
        `LLM lane run ${result.runId} on ${result.commit} (MJ ${result.appVersion}).`,
        '',
        ...section('New and renewed scripts', result.newScript),
        ...section('Not scriptable: passed with the model, no script recorded', withReason(result.passedNoScript)),
        ...section('Not scriptable: the old script was removed', withReason(result.staleScript)),
        ...section('Failed two times with the model (not in this change)', withReason(result.failedTwice)),
    ].join('\n');
}

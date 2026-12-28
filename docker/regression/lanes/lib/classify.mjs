/**
 * Pure helpers for the LLM lane: sort the results into groups, keep the not-scriptable list,
 * and write the text of the script PR. No file access happens here.
 */

import { TEST_ID_PATTERN } from '../../scripts/lib/test-names.cjs';

const NO_RESULT = 'no result for this test';
const NO_REFUSAL_REASON = 'no script was recorded; the log gives no reason';
const REFUSAL_LINE = new RegExp(`\\[(${TEST_ID_PATTERN})\\] Not recording trace: (.*)$`, 'gm');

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

/** First words of the reason the driver gives when it does not record a model run that followed a failed replay. */
const AFTER_FAILED_REPLAY = 'the model ran after a failed replay';

function isAfterFailedReplay(reason) {
    return reason?.startsWith(AFTER_FAILED_REPLAY) === true;
}

/**
 * The tests the second run of the LLM lane takes: the tests that did not pass, and the tests
 * that passed only after a failed replay (no script was recorded for them). In input order.
 */
export function CleanRunNames(input, firstRun, refusals) {
    const first = new Map(firstRun.map((r) => [r.Name, r]));
    return input.filter((name) => first.get(name)?.Passed !== true || isAfterFailedReplay(refusals[testNumber(name)]));
}

/**
 * The recorder's reason for a passed test. A test that passed only after a failed replay gets
 * the result of its clean run: no reason when that run passed, the failure when it did not.
 */
function refusalOf(name, input, retryResult) {
    const refusal = input.Refusals[testNumber(name)];
    if (!isAfterFailedReplay(refusal)) return refusal;
    if (retryResult?.Passed === true) return undefined;
    return `the model passed only after the replay failed, and the clean run with the model failed (${retryResult?.Reason ?? NO_RESULT})`;
}

function groupOfPassed(name, input, retryResult) {
    const refusal = refusalOf(name, input, retryResult);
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
        const { Group, Entry } = groupOfPassed(name, input, retry.get(name));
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

import { ApplyOutputMapping } from '@memberjunction/ai-core-plus';
import { LogError } from '@memberjunction/core';
import type { MJTaskEntity } from '@memberjunction/core-entities';

/** Deep-merges a prompt's JSON response into the payload, preserving what earlier steps established. */
export function DeepMergePayload(base: Record<string, unknown>, incoming: Record<string, unknown>): Record<string, unknown> {
    const out: Record<string, unknown> = { ...base };
    for (const [key, value] of Object.entries(incoming)) {
        const existing = out[key];
        const bothPlainObjects =
            existing &&
            typeof existing === 'object' &&
            !Array.isArray(existing) &&
            value &&
            typeof value === 'object' &&
            !Array.isArray(value);
        out[key] = bothPlainObjects ? DeepMergePayload(existing as Record<string, unknown>, value as Record<string, unknown>) : value;
    }
    return out;
}

/**
 * Files a step's result into the payload it hands downstream.
 *
 * **This is what makes a branch condition possible.** A workflow that branches on
 * `payload.stockPrice` has that value only because this step mapped `CurrentPrice -> stockPrice`.
 * Without it the condition reads `undefined` — merely falsy — so the workflow takes the other
 * branch, finishes, and reports success with nothing to indicate anything went wrong.
 *
 * The incoming payload is carried through as well as the update, so a value written three steps
 * back is still readable here. Returning only this step's own output is what used to limit a
 * condition's view to its immediate predecessor.
 */
export function ApplyStepOutputMapping(
    task: Pick<MJTaskEntity, 'ID' | 'Name'>,
    payload: Record<string, unknown>,
    output: unknown,
    outputMapping: string | undefined,
    report: (message: string) => void = LogError
): unknown {
    // No mapping: MERGE the step's output over the payload rather than replacing it.
    //
    // Replacing is what made the Content Pipeline's exclusive pair unreachable. A While loop's
    // own output is a SUMMARY — `{iterations, succeeded, failed, results}` — so returning it
    // discarded the payload the iterations had built, including the `brandOK` the reviewer had
    // just set to true. The edges read `payload.brandOK === true` and `!== true`; against a
    // summary the first is false and the second is true, so the give-up branch won on EVERY run
    // no matter what the reviewer decided. The approved branch was unreachable in practice while
    // being perfectly reachable on the canvas.
    //
    // This is the same rule the mapped path already follows two lines down, and the same rule
    // the doc comment above states. The no-mapping branch was simply not following it.
    if (!outputMapping) {
        return output && typeof output === 'object' && !Array.isArray(output)
            ? { ...payload, ...(output as Record<string, unknown>) }
            : (output ?? payload);
    }

    const source = output && typeof output === 'object' ? (output as Record<string, unknown>) : { value: output };
    const { updates, errors, unmapped } = ApplyOutputMapping(source, outputMapping);
    for (const e of errors) report(`[TaskGraphDispatcher] Task ${task.ID}: ${e}`);

    // A mapping that names an output the step never produced discards that step's work while
    // the step reports Complete. It is not fatal — an action may emit a parameter only on some
    // paths — but it must not be silent, and naming what WAS returned turns a multi-table
    // forensic exercise into one line. The Content Pipeline demo lost an entire research pass
    // this way, every run, because its mapping named another action's parameter.
    if (unmapped?.length) {
        report(
            `[TaskGraphDispatcher] '${task.Name}' mapped output(s) the step did not return: ` +
                `${unmapped.join(', ')}. The step returned: ${Object.keys(source).join(', ') || '(nothing)'}. ` +
                `Those payload values were NOT written, so anything downstream reading them sees nothing.`
        );
    }

    return { ...payload, ...updates };
}

/**
 * The payload a step sees: everything its prerequisites produced, plus its own declared input.
 *
 * **Why the outputs are merged rather than kept per-task.** A flow carried ONE payload that
 * accumulated as it went, so a condition on the edge into step C could read a value step A wrote.
 * Handing each task only its immediate predecessor's output would silently narrow that: the
 * condition reads `undefined`, which is falsy, and the workflow quietly takes a different route
 * than the flow it was compiled from. Merging in dependency order restores the accumulation.
 *
 * Later prerequisites win on a key collision, matching a flow's own last-write-wins behaviour.
 *
 * `inputPayload` arrives pre-narrowed: `runTaskBody`'s guard is the only place that decides
 * whether it is a name → value object, so this method trusts that decision rather than
 * re-checking it. `dependencyOutputs` is a separate input with no equivalent guard upstream, so
 * its per-entry object/array check stays here.
 */
export function MergedPayload(
    inputPayload: Record<string, unknown> | null,
    dependencyOutputs: Map<string, unknown>,
    byStep?: Map<string, string>
): Record<string, unknown> {
    const merged: Record<string, unknown> = {};
    for (const output of dependencyOutputs.values()) {
        if (output && typeof output === 'object' && !Array.isArray(output)) {
            for (const [key, value] of Object.entries(output)) {
                if (key !== '__proto__') merged[key] = value;
            }
        }
    }
    if (byStep) merged.byStep = Object.fromEntries([...dependencyOutputs].map(([id, value]) => [byStep.get(id) ?? id, value]));
    if (inputPayload) {
        const upstreamSnapshot = { ...merged };
        const resolvedInput = resolveInputValue(inputPayload, upstreamSnapshot, true) as Record<string, unknown>;
        return { ...merged, ...resolvedInput };
    }
    return merged;
}

/**
 * Resolves LLM-authored template references (such as `{{output.task3.handle}}`, `{{output.summary}}`,
 * or `@task1.output.rows`) inside `inputPayload` against the merged upstream dependency outputs so
 * literal placeholder strings do not clobber real upstream values.
 */
function resolveInputValue(
    val: unknown,
    upstream: Record<string, unknown>,
    isRootObject: boolean = false,
    topLevelKey?: string
): unknown {
    if (typeof val === 'string') {
        const singleMustache = val.match(/^\s*\{\{\s*([^{}]+?)\s*\}\}\s*$/);
        const singleAtRef = val.match(/^\s*@([a-zA-Z0-9_-]+\.(?:output|payload)(?:\..+?)?)\s*$/i);
        if (singleMustache || singleAtRef) {
            const expr = singleMustache ? singleMustache[1] : singleAtRef![1];
            if (isWholeUpstreamReference(expr, upstream)) {
                if (topLevelKey) {
                    const existing = lookupCaseInsensitive(upstream, topLevelKey);
                    if (existing !== undefined) {
                        return existing;
                    }
                }
                return { ...upstream };
            }
            const resolved = resolveUpstreamPath(expr, upstream);
            if (resolved !== undefined) {
                return resolved;
            }
            if (topLevelKey) {
                const existing = lookupCaseInsensitive(upstream, topLevelKey);
                if (existing !== undefined) {
                    return existing;
                }
            }
            return val;
        }
        if (val.includes('{{') && val.includes('}}')) {
            return val.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (fullMatch, expr: string) => {
                const resolved = resolveUpstreamPath(expr, upstream);
                if (resolved === undefined || resolved === null) {
                    return fullMatch;
                }
                return typeof resolved === 'object' ? JSON.stringify(resolved) : String(resolved);
            });
        }
        return val;
    }
    if (Array.isArray(val)) {
        return val.map((item) => resolveInputValue(item, upstream, false));
    }
    if (val && typeof val === 'object') {
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
            out[k] = resolveInputValue(v, upstream, false, isRootObject ? k : undefined);
        }
        return out;
    }
    return val;
}

/**
 * Returns true when `rawExpr` refers to an entire upstream task output object
 * (e.g. `@task1.output`, `{{query_sales.output}}`, `{{output.task1}}`, `{{output}}`)
 * rather than a specific property path within the output.
 */
function isWholeUpstreamReference(rawExpr: string, upstream: Record<string, unknown>): boolean {
    const normalized = rawExpr.trim().replace(/^@/, '');
    if (/^(?:[a-zA-Z0-9_-]+\.)?(?:output|outputs|outputFromTask|taskOutput|taskOutputs|payload)$/i.test(normalized)) {
        return true;
    }
    const m = normalized.match(/^(?:output|outputs|outputFromTask|taskOutput|taskOutputs|payload|result)\.([a-zA-Z0-9_-]+)$/i);
    if (m) {
        const key = m[1];
        if (
            lookupCaseInsensitive(upstream, key) === undefined &&
            !(
                upstream.results &&
                typeof upstream.results === 'object' &&
                !Array.isArray(upstream.results) &&
                lookupCaseInsensitive(upstream.results as Record<string, unknown>, key) !== undefined
            )
        ) {
            return true;
        }
    }
    return false;
}

function resolveUpstreamPath(rawExpr: string, upstream: Record<string, unknown>): unknown {
    let normalized = rawExpr.trim().replace(/^@/, '');
    if (isWholeUpstreamReference(normalized, upstream)) {
        return { ...upstream };
    }
    const taskOutputFieldMatch =
        normalized.match(
            /^(?:output|outputs|outputFromTask|taskOutput|taskOutputs|payload|result)\.[a-zA-Z0-9_-]+\.(?:output|payload)\.(.+)$/i
        ) ?? normalized.match(/^[a-zA-Z0-9_-]+\.(?:output|payload)\.(.+)$/i);
    if (taskOutputFieldMatch) {
        normalized = taskOutputFieldMatch[1];
    } else {
        normalized = normalized.replace(/^(?:output|outputs|outputFromTask|taskOutput|taskOutputs|payload|result)\./i, '');
    }

    const direct = walkObjectPath(upstream, normalized);
    if (direct !== undefined) {
        return direct;
    }
    if (upstream.results && typeof upstream.results === 'object' && !Array.isArray(upstream.results)) {
        const fromResults = walkObjectPath(upstream.results as Record<string, unknown>, normalized);
        if (fromResults !== undefined) {
            return fromResults;
        }
    }
    // Fallback when the first segment is a symbolic task ID (e.g. `output.create_report_doc.handle` or `outputFromTask.code1.summary`)
    const firstDot = normalized.indexOf('.');
    if (firstDot > 0) {
        const firstSeg = normalized.slice(0, firstDot);
        const rest = normalized.slice(firstDot + 1);
        if (lookupCaseInsensitive(upstream, firstSeg) === undefined) {
            const viaRest = walkObjectPath(upstream, rest);
            if (viaRest !== undefined) {
                return viaRest;
            }
            if (upstream.results && typeof upstream.results === 'object' && !Array.isArray(upstream.results)) {
                const viaResultsRest = walkObjectPath(upstream.results as Record<string, unknown>, rest);
                if (viaResultsRest !== undefined) {
                    return viaResultsRest;
                }
            }
        }
    }
    return undefined;
}

function walkObjectPath(root: Record<string, unknown>, dotPath: string): unknown {
    const segments = dotPath
        .split('.')
        .map((s) => s.trim())
        .filter(Boolean);
    let current: unknown = root;
    for (const seg of segments) {
        if (!current || typeof current !== 'object' || Array.isArray(current)) {
            return undefined;
        }
        const arrayMatch = seg.match(/^([^[\]]+)\[(\d+)\]$/);
        if (arrayMatch) {
            const arrVal = lookupCaseInsensitive(current as Record<string, unknown>, arrayMatch[1]);
            if (!Array.isArray(arrVal)) {
                return undefined;
            }
            current = arrVal[Number(arrayMatch[2])];
            continue;
        }
        current = lookupCaseInsensitive(current as Record<string, unknown>, seg);
    }
    return current;
}

function lookupCaseInsensitive(obj: Record<string, unknown>, key: string): unknown {
    if (Object.prototype.hasOwnProperty.call(obj, key)) {
        return obj[key];
    }
    const lower = key.toLowerCase();
    for (const [k, v] of Object.entries(obj)) {
        if (k.toLowerCase() === lower) {
            return v;
        }
    }
    return undefined;
}

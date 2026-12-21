/**
 * @fileoverview How a related sub-agent's payload is built from its parent's, and how its result is
 * filed back, following the `SubAgentInputMapping` and `SubAgentOutputMapping` of its
 * `MJ: AI Agent Relationships` row. Pure functions: the caller applies the change request with
 * `PayloadManager`.
 *
 * @module @memberjunction/ai-agents
 */
import { LogError } from '@memberjunction/core';
import {
    AgentPayloadChangeRequest,
    ParseSubAgentOutputTarget,
    ResolvedSubAgentOutputTarget,
    SetMappedValue,
    SubAgentOutputMergeMode,
} from '@memberjunction/ai-core-plus';
import { IsPlainObject } from '@memberjunction/global';
import { IsUnsafeObjectKey } from './unsafe-object-keys';

/** Reads the value at a dotted path, or undefined when there is none. */
export type PayloadPathGetter = (obj: unknown, path: string) => unknown;

/** The parent payload change an output mapping builds, one object per change bucket. */
interface SubAgentOutputChange {
    Update: Record<string, unknown>;
    New: Record<string, unknown>;
    Replace: Record<string, unknown>;
    Remove: Record<string, unknown>;
}

/** True when a dotted path names a prototype key in any segment (`[]` suffix ignored). */
function HasUnsafeSegment(pathParts: string[]): boolean {
    return pathParts.some((p) => IsUnsafeObjectKey(p.endsWith('[]') ? p.slice(0, -2) : p));
}

/**
 * True when a path read from a payload names a prototype key in any segment. A segment's
 * `[n]` index is ignored, since `name[0]` reads the property `name`.
 */
function IsUnsafeSourcePath(path: string): boolean {
    return path.split('.').some((part) => {
        const bracket = part.indexOf('[');
        return IsUnsafeObjectKey(bracket >= 0 ? part.slice(0, bracket) : part);
    });
}

/**
 * Turns a related sub-agent's result into a change request for the parent payload.
 *
 * Each mapping key is a path in the sub-agent's result (`*` for the whole result). Each value is a
 * parent path, or `{ "to": "<path>", "merge": "update" | "replace" }`:
 * - `update` (also every plain string) lands in `updateElements`, which merges objects key by key
 *   and arrays position by position, so it never removes anything.
 * - `replace` lands in `replaceElements` as a path key, which overwrites the value at exactly that
 *   path, so items and keys the sub-agent dropped are gone afterwards.
 * - A `to` of `*` applies an object result at the parent payload's root. With `replace`, parent
 *   keys the result doesn't have are removed, so the parent payload becomes the result.
 * - A `to` ending in `[]` appends the value to that list (`newElements`), creating it if needed.
 *
 * An entry that can't be read is logged and skipped; the others still apply. Returns null when
 * nothing was mapped or the mapping isn't valid JSON.
 */
export function BuildSubAgentOutputChangeRequest<P>(
    subAgentResult: Record<string, unknown>,
    parentPayload: Record<string, unknown>,
    mappingConfig: string,
    getPath: PayloadPathGetter
): AgentPayloadChangeRequest<P> | null {
    try {
        const mapping = JSON.parse(mappingConfig) as Record<string, unknown>;
        const change: SubAgentOutputChange = { Update: {}, New: {}, Replace: {}, Remove: {} };

        for (const [subAgentPath, entry] of Object.entries(mapping)) {
            const parsed = ParseSubAgentOutputTarget(entry);
            if (!parsed.Target) {
                LogError(`SubAgentOutputMapping entry '${subAgentPath}' skipped: ${parsed.Error}`);
                continue;
            }
            if (subAgentPath !== '*' && IsUnsafeSourcePath(subAgentPath)) {
                LogError(`SubAgentOutputMapping entry '${subAgentPath}' skipped: the path names a prototype key`);
                continue;
            }
            const value = subAgentPath === '*' ? subAgentResult : getPath(subAgentResult, subAgentPath);
            if (value !== undefined) {
                AddMappedOutput(change, parsed.Target, value, parentPayload);
            }
        }

        return ToPayloadChangeRequest<P>(change);
    } catch (error: unknown) {
        LogError(`Failed to parse SubAgentOutputMapping: ${error instanceof Error ? error.message : String(error)}`);
        return null;
    }
}

/** Files one mapped value into the bucket its target's merge mode calls for. */
function AddMappedOutput(
    change: SubAgentOutputChange,
    target: ResolvedSubAgentOutputTarget,
    value: unknown,
    parentPayload: Record<string, unknown>
): void {
    if (target.To === '*') {
        AddRootOutput(change, target.Merge, value, parentPayload);
        return;
    }
    const pathParts = target.To.split('.');
    if (HasUnsafeSegment(pathParts)) {
        return;
    }
    if (target.Merge === 'replace') {
        // A path key, not a nested object: a nested object in replaceElements would replace the
        // whole top-level property, siblings of the target included.
        change.Replace[target.To] = value;
        return;
    }
    // newElements appends to a list the parent already has; updateElements would merge into its
    // first item.
    const appends = pathParts[pathParts.length - 1].endsWith('[]');
    SetNestedValue(appends ? change.New : change.Update, pathParts, value, true);
}

/** Applies an object result at the parent payload's root, by merge or by replacement. */
function AddRootOutput(
    change: SubAgentOutputChange,
    merge: SubAgentOutputMergeMode,
    value: unknown,
    parentPayload: Record<string, unknown>
): void {
    if (!IsPlainObject(value)) {
        LogError(`SubAgentOutputMapping target '*' skipped: the mapped value is not an object`);
        return;
    }
    const bucket = merge === 'replace' ? change.Replace : change.Update;
    for (const [key, keyValue] of Object.entries(value)) {
        if (!IsUnsafeObjectKey(key)) {
            bucket[key] = keyValue;
        }
    }
    if (merge === 'replace' && IsPlainObject(parentPayload)) {
        for (const key of Object.keys(parentPayload)) {
            if (!Object.prototype.hasOwnProperty.call(value, key) && !IsUnsafeObjectKey(key)) {
                change.Remove[key] = '__DELETE__';
            }
        }
    }
}

/**
 * Writes `value` at `pathParts` inside `target`, creating the objects along the way. With
 * `appendSuffix`, a `[]` suffix on an intermediate segment is ignored and one on the last segment
 * appends to a list (`SetMappedValue`); without it the path is used as written.
 */
function SetNestedValue(target: Record<string, unknown>, pathParts: string[], value: unknown, appendSuffix: boolean): void {
    let current = target;
    for (let i = 0; i < pathParts.length - 1; i++) {
        const part = pathParts[i];
        const cleanPart = appendSuffix && part.endsWith('[]') ? part.slice(0, -2) : part;
        if (!Object.prototype.hasOwnProperty.call(current, cleanPart)) {
            current[cleanPart] = {};
        }
        current = current[cleanPart] as Record<string, unknown>;
    }
    const lastPart = pathParts[pathParts.length - 1];
    if (appendSuffix) {
        SetMappedValue(current, lastPart, value);
    } else {
        current[lastPart] = value;
    }
}

/** The change request for the filled buckets, or null when no entry mapped anything. */
function ToPayloadChangeRequest<P>(change: SubAgentOutputChange): AgentPayloadChangeRequest<P> | null {
    const request: AgentPayloadChangeRequest<P> = {};
    if (Object.keys(change.Update).length > 0) request.updateElements = change.Update as Partial<P>;
    if (Object.keys(change.New).length > 0) request.newElements = change.New as Partial<P>;
    if (Object.keys(change.Replace).length > 0) request.replaceElements = change.Replace as Partial<P>;
    if (Object.keys(change.Remove).length > 0) request.removeElements = change.Remove as Partial<P>;
    return Object.keys(request).length > 0 ? request : null;
}

/**
 * Builds a related sub-agent's starting payload from the parent payload (parent path → sub-agent
 * path).
 *
 * `*` as the parent path means the whole parent payload. `{"*": "*"}` starts the sub-agent with
 * every top-level key of the parent payload; `{"*": "someKey"}` puts the whole parent payload under
 * `someKey`. Returns null when nothing was mapped or the mapping isn't valid JSON.
 */
export function BuildSubAgentInputPayload(
    parentPayload: Record<string, unknown>,
    mappingConfig: string,
    getPath: PayloadPathGetter
): Record<string, unknown> | null {
    try {
        const mapping = JSON.parse(mappingConfig) as Record<string, string>;
        const subAgentPayload: Record<string, unknown> = {};

        for (const [parentPath, subAgentPath] of Object.entries(mapping)) {
            if (parentPath === '*' && subAgentPath === '*') {
                CopyRootInput(subAgentPayload, parentPayload);
                continue;
            }
            if (parentPath !== '*' && IsUnsafeSourcePath(parentPath)) {
                LogError(`SubAgentInputMapping entry '${parentPath}' skipped: the path names a prototype key`);
                continue;
            }
            const value = parentPath === '*' ? parentPayload : getPath(parentPayload, parentPath);
            const pathParts = subAgentPath.split('.');
            if (value !== undefined && !HasUnsafeSegment(pathParts)) {
                SetNestedValue(subAgentPayload, pathParts, value, false);
            }
        }

        return Object.keys(subAgentPayload).length > 0 ? subAgentPayload : null;
    } catch (error: unknown) {
        LogError(`Failed to parse SubAgentInputMapping: ${error instanceof Error ? error.message : String(error)}`);
        return null;
    }
}

/** Copies every top-level key of the parent payload into the sub-agent's starting payload. */
function CopyRootInput(subAgentPayload: Record<string, unknown>, parentPayload: unknown): void {
    if (!IsPlainObject(parentPayload)) {
        LogError(`SubAgentInputMapping entry '*' -> '*' skipped: the parent payload is not an object`);
        return;
    }
    for (const [key, value] of Object.entries(parentPayload)) {
        if (!IsUnsafeObjectKey(key)) {
            subAgentPayload[key] = value;
        }
    }
}

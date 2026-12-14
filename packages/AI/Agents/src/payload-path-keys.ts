/**
 * Path-style keys in an {@link AgentPayloadChangeRequest} bucket.
 *
 * A bucket key such as `"meta.title"`, `"dependencies[2].code"` or `"dependencies.[2].code"` names a
 * location inside the payload, not a top-level property. `PayloadManager.ApplyAgentChangeRequest`
 * resolves these keys against the payload before applying the change, so a tool or a model can write
 * one nested field without restating the objects and arrays around it.
 *
 * These helpers are pure: they parse a key, check it against a payload, and build the nested value
 * that the change-request merge already understands.
 *
 * @module payload-path-keys
 */

import { IsUnsafeObjectKey } from './unsafe-object-keys';
import type { PayloadOperation } from './types/payload-operations';

/** One step of a payload path: a property name, or an index into an array. */
export type PayloadPathSegment = string | number;

/** The result of checking a parsed path against a payload. */
export interface ResolvedPayloadPath {
    /** The path, with every step that lands on an array turned into a numeric index. */
    Segments: PayloadPathSegment[];
    /** True when a value is already present at the full path. */
    Exists: boolean;
    /** Why the path cannot be written, when it cannot. */
    Error?: string;
}

const PATH_TOKEN = /\[(\d+)\]|([^.[\]]+)/g;

/** True when a bucket key is written as a path (it contains `.` or `[`). */
export function IsPathKey(key: string): boolean {
    return key.includes('.') || key.includes('[');
}

/**
 * Splits a path key into segments. Bracketed numbers (`[2]`) become numeric indexes; every other
 * step stays a string, including a bare number such as the `2` in `"dependencies.2.code"`, which
 * {@link ResolvePayloadPath} turns into an index when it lands on an array.
 *
 * @returns The segments, or null when the key is malformed (for example `"a[b]"` or `"a[1"`).
 */
export function ParsePathKey(key: string): PayloadPathSegment[] | null {
    const segments: PayloadPathSegment[] = [];
    let leftover = key;
    for (const match of key.matchAll(PATH_TOKEN)) {
        segments.push(match[1] !== undefined ? Number(match[1]) : match[2]);
        leftover = leftover.replace(match[0], '');
    }
    const onlySeparatorsLeft = /^\.*$/.test(leftover);
    return segments.length > 0 && onlySeparatorsLeft ? segments : null;
}

/** Formats segments the way people write them: `dependencies[2].code`. */
export function FormatPayloadPath(segments: PayloadPathSegment[]): string {
    return segments.reduce<string>((text, segment) => {
        if (typeof segment === 'number') return `${text}[${segment}]`;
        return text ? `${text}.${segment}` : segment;
    }, '');
}

/** True for an object literal or `Object.create(null)` object: not an array, Date or class instance. */
export function IsPlainPayloadObject(value: unknown): value is Record<string, unknown> {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
}

/** True when `value` is a non-empty array or plain object holding at least one child entry. */
export function IsNonEmptyPayloadContainer(value: unknown): value is Record<string, unknown> | unknown[] {
    if (Array.isArray(value)) return value.length > 0;
    if (IsPlainPayloadObject(value)) return Object.keys(value).length > 0;
    return false;
}

/**
 * Returns true when `candidate` is an empty array or empty plain object replacing a non-empty
 * container of the same kind in `original`.
 */
export function IsEmptiedPayloadContainer(original: unknown, candidate: unknown): boolean {
    if (Array.isArray(candidate) && candidate.length === 0) {
        return Array.isArray(original) && original.length > 0;
    }
    if (IsPlainPayloadObject(candidate) && Object.keys(candidate).length === 0) {
        return IsPlainPayloadObject(original) && Object.keys(original).length > 0;
    }
    return false;
}

/**
 * Returns true when replacing non-empty container `original` with leaf/empty `candidate`
 * would collapse or wipe children (`{}`, `[]`, `null`, primitives, or opposite-kind containers),
 * so merges must evaluate per-child delete rules first instead of emitting one top-level update.
 */
export function ShouldDeferContainerReplacement(original: unknown, candidate: unknown): boolean {
    if (!IsNonEmptyPayloadContainer(original)) return false;
    if (Array.isArray(original)) {
        return !(Array.isArray(candidate) && candidate.length > 0);
    }
    return !(IsPlainPayloadObject(candidate) && Object.keys(candidate).length > 0);
}

/** Walks literal `segments` without splitting segment keys on `.` or `[` and rejects unsafe keys. */
export function GetAtPayloadSegments(root: unknown, segments: string[]): unknown {
    if (segments.length === 0) return root;
    let cur: unknown = root;
    for (const seg of segments) {
        if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
        if (Array.isArray(cur)) {
            const idx = /^\d+$/.test(seg) ? Number(seg) : -1;
            if (idx < 0 || idx >= cur.length) return undefined;
            cur = cur[idx];
        } else {
            if (IsUnsafeObjectKey(seg) || !Object.prototype.hasOwnProperty.call(cur, seg)) return undefined;
            cur = (cur as Record<string, unknown>)[seg];
        }
    }
    return cur;
}

/**
 * Returns the shallowest strict prefix of `segments` where `originalRoot` holds a non-empty
 * container whose container kind (`Array` vs plain object) changed in `candidateRoot`, or `undefined`.
 */
export function FindMismatchedContainerPrefix(
    originalRoot: unknown,
    candidateRoot: unknown,
    segments: string[]
): string[] | undefined {
    for (let depth = 1; depth < segments.length; depth++) {
        const prefix = segments.slice(0, depth);
        const origNode = GetAtPayloadSegments(originalRoot, prefix);
        if (!IsNonEmptyPayloadContainer(origNode)) continue;
        const candNode = GetAtPayloadSegments(candidateRoot, prefix);
        if (Array.isArray(origNode)) {
            if (!Array.isArray(candNode)) return prefix;
        } else if (!IsPlainPayloadObject(candNode)) {
            return prefix;
        }
    }
    return undefined;
}

/** True when no ancestor container along `segments` changed container kind between `originalRoot` and `candidateRoot`. */
export function HasCompatibleContainerPrefix(
    originalRoot: unknown,
    candidateRoot: unknown,
    segments: string[]
): boolean {
    return FindMismatchedContainerPrefix(originalRoot, candidateRoot, segments) === undefined;
}

/** Pending container-level collapse/swap deferred until descendant delete rules have run. */
export interface DeferredContainerReplacement {
    Path: string;
    Segments: string[];
    Value: unknown;
    IsEmptySameKind: boolean;
    LeafEntries: Array<{ path: string; segments: string[] }>;
}

/** Records a container-level collapse/swap entry when `entry` cannot merge safely via leaf update. Returns true when deferred. */
export function CollectDeferredContainerReplacement<P>(
    result: P,
    subAgentPayload: Partial<P>,
    entry: { path: string; segments: string[] },
    deferredReplacements: Map<string, DeferredContainerReplacement>
): boolean {
    const mismatchPrefix = FindMismatchedContainerPrefix(result, subAgentPayload, entry.segments);
    if (mismatchPrefix) {
        const key = JSON.stringify(mismatchPrefix);
        let pending = deferredReplacements.get(key);
        if (!pending) {
            pending = {
                Path: FormatPayloadPath(mismatchPrefix),
                Segments: mismatchPrefix,
                Value: GetAtPayloadSegments(subAgentPayload, mismatchPrefix),
                IsEmptySameKind: false,
                LeafEntries: [],
            };
            deferredReplacements.set(key, pending);
        }
        pending.LeafEntries.push(entry);
        return true;
    }

    const subAgentValue = GetAtPayloadSegments(subAgentPayload, entry.segments);
    const originalValue = GetAtPayloadSegments(result, entry.segments);
    if (ShouldDeferContainerReplacement(originalValue, subAgentValue)) {
        const key = JSON.stringify(entry.segments);
        if (!deferredReplacements.has(key)) {
            deferredReplacements.set(key, {
                Path: entry.path,
                Segments: entry.segments,
                Value: subAgentValue,
                IsEmptySameKind: IsEmptiedPayloadContainer(originalValue, subAgentValue),
                LeafEntries: [],
            });
        }
        return true;
    }
    return false;
}

/** Keys and parsed segment paths of non-empty-same-kind deferred container replacements. */
export interface ProtectedDeferredSlots {
    Keys: Set<string>;
    SegmentsList: string[][];
}

/** Collects non-empty-same-kind deferred container slots whose array positions must stay stable before overwrite. */
export function CollectProtectedDeferredSlots(
    deferredReplacements: Map<string, DeferredContainerReplacement>
): ProtectedDeferredSlots {
    const keys = new Set<string>();
    const segmentsList: string[][] = [];
    for (const [key, rep] of deferredReplacements.entries()) {
        if (!rep.IsEmptySameKind) {
            keys.add(key);
            segmentsList.push(rep.Segments);
        }
    }
    return { Keys: keys, SegmentsList: segmentsList };
}

/**
 * True when an array element at `slotSegments` must not be spliced yet:
 * always true for a deferred slot itself, and when `preserveFollowing` is true, also true for any
 * earlier index in the same array (so splicing it cannot shift a queued replacement's index).
 */
export function ShouldPreserveArraySlot(
    slotSegments: string[],
    protectedSlots: ProtectedDeferredSlots | undefined,
    preserveFollowing: boolean
): boolean {
    if (!protectedSlots || protectedSlots.Keys.size === 0) return false;
    if (protectedSlots.Keys.has(JSON.stringify(slotSegments))) return true;
    if (!preserveFollowing || slotSegments.length === 0) return false;
    const slotIdx = Number(slotSegments[slotSegments.length - 1]);
    if (Number.isNaN(slotIdx)) return false;
    const prefixDepth = slotSegments.length - 1;
    return protectedSlots.SegmentsList.some((target) => {
        if (target.length < slotSegments.length) return false;
        const targetIdx = /^\d+$/.test(target[prefixDepth]) ? Number(target[prefixDepth]) : -1;
        if (targetIdx < slotIdx) return false;
        for (let i = 0; i < prefixDepth; i++) {
            if (target[i] !== slotSegments[i]) return false;
        }
        return true;
    });
}

/** Operations injected by {@link PayloadManager} to finalize deferred container replacements after deletes run. */
export interface ContainerReplacementOps<P> {
    Result: P;
    SubAgentPayload: Partial<P>;
    IsOperationAllowed: (path: string, operation: PayloadOperation) => boolean;
    IsPathAllowed: (path: string) => boolean;
    SetAtSegments: (target: unknown, sourceTemplate: unknown, segments: string[], value: unknown) => void;
    CloneDeep: <T>(value: T) => T;
    Counts: { additions: number; updates: number; deletions: number };
    UnauthorizedChanges: Array<{ path: string; from: unknown; to: unknown; operation: string; reason: string }>;
}

/** Applies deferred container replacements only when all descendant properties/elements were allowed to delete. */
export function ApplyDeferredContainerReplacements<P>(
    deferredReplacements: Map<string, DeferredContainerReplacement>,
    ops: ContainerReplacementOps<P>
): void {
    const normalize = (p: string): string => p.replace(/\.?\[(\d+)\]/g, '.$1').replace(/^\./, '');
    for (const rep of deferredReplacements.values()) {
        // When the child only returned `{}` or `[]` matching the parent's container kind, per-child
        // deletion checks on every key the child actually received already succeeded or recorded `'delete'`
        // blocks; any remaining keys in `postDelete` are un-received parent siblings, not an overwrite.
        if (rep.IsEmptySameKind) {
            continue;
        }
        const postDelete = GetAtPayloadSegments(ops.Result, rep.Segments);
        if (IsNonEmptyPayloadContainer(postDelete)) {
            const normRep = normalize(rep.Path);
            const hasChildDeleteBlock = ops.UnauthorizedChanges.some((c) => {
                if (c.operation !== 'delete') return false;
                const normChild = normalize(c.path);
                return normChild === normRep || normChild.startsWith(`${normRep}.`);
            });
            if (!hasChildDeleteBlock) {
                ops.UnauthorizedChanges.push({
                    path: rep.Path,
                    from: postDelete,
                    to: rep.Value,
                    operation: 'update',
                    reason: "operation 'update' blocked: container holds un-received sibling properties",
                });
            }
            continue;
        }
        if (rep.LeafEntries.length === 0) {
            if (ops.IsOperationAllowed(rep.Path, 'update')) {
                ops.SetAtSegments(ops.Result, ops.SubAgentPayload, rep.Segments, ops.CloneDeep(rep.Value));
                ops.Counts.updates++;
            } else {
                ops.UnauthorizedChanges.push({
                    path: rep.Path,
                    from: postDelete,
                    to: rep.Value,
                    operation: 'update',
                    reason: ops.IsPathAllowed(rep.Path) ? "operation 'update' not allowed" : 'path not allowed',
                });
            }
            continue;
        }
        const allowedLeaves = rep.LeafEntries.filter((e) => ops.IsOperationAllowed(e.path, 'add'));
        for (const blocked of rep.LeafEntries) {
            if (!allowedLeaves.includes(blocked)) {
                ops.UnauthorizedChanges.push({
                    path: blocked.path,
                    from: undefined,
                    to: GetAtPayloadSegments(ops.SubAgentPayload, blocked.segments),
                    operation: 'add',
                    reason: ops.IsPathAllowed(blocked.path) ? "operation 'add' not allowed" : 'path not allowed',
                });
            }
        }
        if (allowedLeaves.length > 0) {
            ops.SetAtSegments(ops.Result, ops.SubAgentPayload, rep.Segments, Array.isArray(rep.Value) ? [] : {});
            for (const allowed of allowedLeaves) {
                ops.SetAtSegments(
                    ops.Result,
                    ops.SubAgentPayload,
                    allowed.segments,
                    ops.CloneDeep(GetAtPayloadSegments(ops.SubAgentPayload, allowed.segments))
                );
                ops.Counts.additions++;
            }
        }
    }
}

function toArrayIndex(segment: PayloadPathSegment): number {
    if (typeof segment === 'number') return segment;
    return /^\d+$/.test(segment) ? Number(segment) : NaN;
}

/**
 * Walks `segments` through `root` and reports whether the path can be written.
 *
 * - On an array, a step must be an index below the length. The index equal to the length is
 *   accepted only as the last step (an append).
 * - On an object, a step is a property name; a missing property is fine and makes the rest of the
 *   path new.
 * - Once the path has left the payload, an index is an error: there is no array to index into.
 * - A step through a string, number or other non-container value is an error.
 */
export function ResolvePayloadPath(root: unknown, segments: PayloadPathSegment[]): ResolvedPayloadPath {
    const resolved: PayloadPathSegment[] = [];
    let node: unknown = root;
    let exists = true;
    for (let i = 0; i < segments.length; i++) {
        const segment = segments[i];
        const isLast = i === segments.length - 1;
        const here = FormatPayloadPath(resolved) || 'the payload root';
        if (Array.isArray(node)) {
            const index = toArrayIndex(segment);
            if (Number.isNaN(index)) {
                return { Segments: resolved, Exists: false, Error: `'${here}' is an array, so '${segment}' must be an index` };
            }
            if (index > node.length || (index === node.length && !isLast)) {
                return { Segments: resolved, Exists: false, Error: `index ${index} is out of range for '${here}' (${node.length} items)` };
            }
            resolved.push(index);
            exists = index < node.length;
            node = exists ? node[index] : undefined;
        } else if (IsPlainPayloadObject(node)) {
            if (typeof segment === 'number') {
                return { Segments: resolved, Exists: false, Error: `'${here}' is an object, not an array, so it has no index ${segment}` };
            }
            resolved.push(segment);
            exists = segment in node;
            node = exists ? node[segment] : undefined;
        } else if (node === undefined) {
            if (typeof segment === 'number') {
                return { Segments: resolved, Exists: false, Error: `'${here}' does not exist, so it has no index ${segment}` };
            }
            resolved.push(segment);
            exists = false;
        } else {
            return { Segments: resolved, Exists: false, Error: `'${here}' is ${node === null ? 'null' : `a ${typeof node}`}, so it has no '${segment}'` };
        }
    }
    return { Segments: resolved, Exists: exists };
}

/**
 * Builds the nested change-request value for a path: `["dependencies", 2, "code"]` with `"X"`
 * becomes `{ dependencies: [ , , { code: "X" } ] }`. The array is sparse; the change-request merge
 * leaves the elements in the holes untouched.
 */
export function BuildNestedValue(segments: PayloadPathSegment[], leaf: unknown): unknown {
    let value: unknown = leaf;
    for (let i = segments.length - 1; i >= 0; i--) {
        const segment = segments[i];
        if (typeof segment === 'number') {
            const array: unknown[] = new Array(segment + 1);
            array[segment] = value;
            value = array;
        } else {
            value = { [segment]: value };
        }
    }
    return value;
}

/**
 * @fileoverview Bounded, non-recursive byte-based payload ceiling guard for AI agent runs.
 *
 * Prevents out-of-memory (OOM) heap exhaustion in the main Node.js process when
 * an agent action or prompt step returns or accumulates an unbounded payload.
 *
 * Uses a bounded iterative traversal with early exit at `limitBytes` rather than
 * calling `JSON.stringify()`, so oversized payloads never trigger a second giant
 * allocation just to discover they exceed the ceiling.
 *
 * @module @memberjunction/ai-agents
 * @since 6.2.0
 */

/**
 * System-wide default ceiling on agent payload size (16 MiB).
 * Overridable per run via `ExecuteAgentParams.maxPayloadBytes` or across an
 * execution tree via `ExecuteAgentParams.maxTreePayloadBytes` /
 * `AgentTreeBudget.maxTreePayloadBytes`.
 */
export const DEFAULT_ABSOLUTE_MAX_PAYLOAD_BYTES = 16 * 1024 * 1024;

/** Maximum container nesting depth tolerated before failing closed. */
const MAX_TRAVERSAL_DEPTH = 512;

/** Maximum visited nodes/entries tolerated before failing closed to prevent CPU/memory DoS. */
const MAX_TRAVERSAL_NODES = 500_000;

/**
 * Outcome of evaluating a payload against a byte ceiling.
 */
export interface PayloadSizeGuardResult {
    /** True when `currentBytes` reaches or exceeds `limitBytes` (or payload is unmeasurable). */
    exceeded: boolean;
    /** Guardrail category reported on `hasExceededAgentRunGuardrails`. */
    type?: 'payload';
    /** Configured byte ceiling that was evaluated. */
    limitBytes: number;
    /**
     * Measured UTF-8 byte size (or lower bound when early exit stopped at `limitBytes`).
     * `Infinity` when the payload cannot be safely measured (e.g. circular reference,
     * throwing/getter accessor, or excessive depth/node count).
     */
    currentBytes: number;
    /** True when measurement stopped early upon reaching the byte ceiling (currentBytes is a lower bound). */
    isLowerBound?: boolean;
    /** True when traversal failed closed because the payload could not be safely measured. */
    unmeasurable?: boolean;
    /** Human-readable diagnostic message when `exceeded` is true. */
    reason?: string;
}

/**
 * Detailed measurement result from bounded iterative traversal.
 */
export interface PayloadMeasurement {
    /** Byte count accumulated before completion or early termination (`Infinity` if unmeasurable). */
    readonly Bytes: number;
    /** True when the entire payload was traversed without hitting `stopAtBytes`. */
    readonly Complete: boolean;
    /** True when traversal failed closed (cycle, getter/throwing accessor, depth/node cap). */
    readonly Unmeasurable: boolean;
    /** Optional diagnostic detail explaining why measurement failed closed. */
    readonly UnmeasurableReason?: string;
}

type TraversalFrame =
    | { readonly Kind: 'value'; readonly Value: unknown; readonly TopLevel: boolean; readonly Depth: number }
    | { readonly Kind: 'array'; readonly Value: readonly unknown[]; Index: number; readonly Depth: number }
    | { readonly Kind: 'object'; readonly Value: Record<string, unknown>; readonly KeyIterator: Generator<{ readonly Key: string; readonly Own: boolean }, void, unknown>; HasWritten: boolean; readonly Depth: number }
    | { readonly Kind: 'map'; readonly Iterator: IterableIterator<[unknown, unknown]>; HasWritten: boolean; readonly Depth: number }
    | { readonly Kind: 'set'; readonly Iterator: IterableIterator<unknown>; HasWritten: boolean; readonly Depth: number }
    | { readonly Kind: 'leave'; readonly Value: object };

/**
 * Lazily yields own enumerable string keys one at a time without materializing
 * an eager `Object.keys()` array for huge objects.
 */
function* enumerableKeySteps(obj: object): Generator<{ readonly Key: string; readonly Own: boolean }, void, unknown> {
    for (const key in obj) {
        yield { Key: key, Own: Object.prototype.hasOwnProperty.call(obj, key) };
    }
}

function validateLimitBytes(limitBytes: number): void {
    if (typeof limitBytes !== 'number' || !Number.isFinite(limitBytes) || limitBytes < 0) {
        throw new RangeError(
            `PayloadSizeGuard: limitBytes must be a finite non-negative number, received ${String(limitBytes)}`
        );
    }
}

/**
 * Counts UTF-8 bytes of a string incrementally, stopping early as soon as `remaining` is reached.
 * When `jsonEscaped` is true, accounts for surrounding JSON quotes and JSON escape sequences
 * (`\"`, `\\`, `\b`, `\f`, `\n`, `\r`, `\t`, `\u00xx`, and lone surrogate `\udxxx`) without
 * allocating a serialized string copy.
 */
function measureStringBytes(str: string, jsonEscaped: boolean, remaining: number): { bytes: number; stopped: boolean } {
    if (remaining <= 0) {
        return { bytes: 0, stopped: true };
    }
    let bytes = jsonEscaped ? 2 : 0;
    if (bytes >= remaining) {
        return { bytes, stopped: true };
    }

    const len = str.length;
    for (let i = 0; i < len; i++) {
        const code = str.charCodeAt(i);
        if (code < 0x80) {
            if (jsonEscaped) {
                if (
                    code === 0x22 || // "
                    code === 0x5c || // \
                    code === 0x08 || // \b
                    code === 0x0c || // \f
                    code === 0x0a || // \n
                    code === 0x0d || // \r
                    code === 0x09    // \t
                ) {
                    bytes += 2;
                } else if (code < 0x20) {
                    bytes += 6; // \u00xx
                } else {
                    bytes += 1;
                }
            } else {
                bytes += 1;
            }
        } else if (code < 0x800) {
            bytes += 2;
        } else if (code >= 0xd800 && code <= 0xdbff) {
            if (i + 1 < len) {
                const next = str.charCodeAt(i + 1);
                if (next >= 0xdc00 && next <= 0xdfff) {
                    bytes += 4;
                    i++;
                } else {
                    bytes += jsonEscaped ? 6 : 3;
                }
            } else {
                bytes += jsonEscaped ? 6 : 3;
            }
        } else if (code >= 0xdc00 && code <= 0xdfff) {
            bytes += jsonEscaped ? 6 : 3;
        } else {
            bytes += 3;
        }

        if (bytes >= remaining) {
            return { bytes, stopped: true };
        }
    }

    return { bytes, stopped: false };
}

/**
 * Counts the decimal UTF-8 byte length of a BigInt without allocating an unbounded decimal string.
 * For small values (< 10^18) returns exact digit count; for arbitrarily large values uses
 * O(log log N) bit-length doubling and early-exits once `remaining` is reached.
 */
function measureBigIntBytes(value: bigint, remaining: number): { bytes: number; stopped: boolean } {
    if (remaining <= 0) {
        return { bytes: 0, stopped: true };
    }
    const signBytes = value < 0n ? 1 : 0;
    const absVal = value < 0n ? -value : value;
    if (absVal < 1_000_000_000_000_000_000n) {
        const bytes = signBytes + absVal.toString().length;
        return { bytes, stopped: bytes >= remaining };
    }

    const LOG10_2 = 0.3010299956639812;
    let lowBits = 60n;
    let highBits = 64n;
    while ((absVal >> highBits) > 0n) {
        lowBits = highBits;
        const lowerDigits = signBytes + Math.floor(Number(lowBits) * LOG10_2) + 1;
        if (lowerDigits >= remaining) {
            return { bytes: lowerDigits, stopped: true };
        }
        highBits <<= 1n;
    }

    let lo = lowBits;
    let hi = highBits;
    while (lo < hi) {
        const mid = (lo + hi + 1n) >> 1n;
        if ((absVal >> mid) > 0n) {
            lo = mid;
        } else {
            hi = mid - 1n;
        }
    }
    const bitLength = Number(lo) + 1;
    const approxDigits = signBytes + Math.max(1, Math.ceil(bitLength * LOG10_2));
    return { bytes: approxDigits, stopped: approxDigits >= remaining };
}

/**
 * Evaluates byte size of agent payloads against per-run and tree-wide byte ceilings
 * using a non-recursive, cycle-safe, bounded traversal.
 */
export class PayloadSizeGuard {
    /**
     * Bounded iterative measurement of an arbitrary payload value.
     *
     * Stops as soon as accumulated bytes reach `stopAtBytes` (returning `Complete: false`)
     * without allocating a serialized copy of the payload.
     */
    public static MeasureBounded<TPayload>(
        payload: TPayload,
        stopAtBytes: number = Number.POSITIVE_INFINITY
    ): PayloadMeasurement {
        if (stopAtBytes !== Number.POSITIVE_INFINITY) {
            validateLimitBytes(stopAtBytes);
        }

        if (payload === null || payload === undefined) {
            return { Bytes: 0, Complete: 0 < stopAtBytes, Unmeasurable: false };
        }

        if (stopAtBytes === 0) {
            return { Bytes: 0, Complete: false, Unmeasurable: false };
        }

        let bytes = 0;
        let visitedNodes = 0;
        const active = new WeakSet<object>();
        const stack: TraversalFrame[] = [
            { Kind: 'value', Value: payload, TopLevel: true, Depth: 0 },
        ];

        const failClosed = (reason: string): PayloadMeasurement => ({
            Bytes: Number.POSITIVE_INFINITY,
            Complete: false,
            Unmeasurable: true,
            UnmeasurableReason: reason,
        });

        while (stack.length > 0) {
            if (bytes >= stopAtBytes) {
                return { Bytes: bytes, Complete: false, Unmeasurable: false };
            }

            const frame = stack[stack.length - 1];

            if (frame.Kind === 'leave') {
                active.delete(frame.Value);
                stack.pop();
                continue;
            }

            if (frame.Kind === 'value') {
                stack.pop();
                visitedNodes++;
                if (visitedNodes > MAX_TRAVERSAL_NODES) {
                    return failClosed(`payload exceeded maximum traversal node limit (${MAX_TRAVERSAL_NODES})`);
                }
                if (frame.Depth > MAX_TRAVERSAL_DEPTH) {
                    return failClosed(`payload exceeded maximum nesting depth (${MAX_TRAVERSAL_DEPTH})`);
                }

                const v = frame.Value;
                if (v === null || v === undefined) {
                    if (!frame.TopLevel) {
                        bytes += 4;
                    }
                    continue;
                }

                const t = typeof v;
                if (t === 'string') {
                    const res = measureStringBytes(v as string, !frame.TopLevel, stopAtBytes - bytes);
                    bytes += res.bytes;
                    if (res.stopped) {
                        return { Bytes: bytes, Complete: false, Unmeasurable: false };
                    }
                    continue;
                }

                if (t === 'boolean') {
                    bytes += (v as boolean) ? 4 : 5;
                    continue;
                }

                if (t === 'number') {
                    const num = v as number;
                    bytes += Number.isFinite(num) ? String(num).length : 4;
                    continue;
                }

                if (t === 'bigint') {
                    const res = measureBigIntBytes(v as bigint, stopAtBytes - bytes);
                    bytes += res.bytes;
                    if (res.stopped) {
                        return { Bytes: bytes, Complete: false, Unmeasurable: false };
                    }
                    continue;
                }

                if (t === 'symbol' || t === 'function') {
                    if (!frame.TopLevel) {
                        bytes += 4;
                    }
                    continue;
                }

                const obj = v as object;

                // Binary types must be checked BEFORE generic object enumeration so Buffers / TypedArrays
                // are measured by raw `.byteLength` in O(1) instead of enumerating numeric indices.
                if (ArrayBuffer.isView(obj)) {
                    bytes += obj.byteLength;
                    continue;
                }
                if (
                    obj instanceof ArrayBuffer ||
                    (typeof SharedArrayBuffer !== 'undefined' && obj instanceof SharedArrayBuffer)
                ) {
                    bytes += obj.byteLength;
                    continue;
                }

                if (obj instanceof Date) {
                    const ts = obj.getTime();
                    bytes += Number.isNaN(ts) ? 4 : obj.toISOString().length + 2;
                    continue;
                }

                if (obj instanceof RegExp) {
                    bytes += 2;
                    continue;
                }

                if (active.has(obj)) {
                    return failClosed('payload contains a circular reference');
                }

                const nextDepth = frame.Depth + 1;
                if (nextDepth > MAX_TRAVERSAL_DEPTH) {
                    return failClosed(`payload exceeded maximum nesting depth (${MAX_TRAVERSAL_DEPTH})`);
                }

                if (Array.isArray(obj)) {
                    bytes += 2;
                    const minArrayBytes = obj.length > 0 ? obj.length * 2 - 1 : 0;
                    if (bytes + minArrayBytes >= stopAtBytes) {
                        return { Bytes: bytes + minArrayBytes, Complete: false, Unmeasurable: false };
                    }
                    active.add(obj);
                    stack.push({ Kind: 'leave', Value: obj });
                    stack.push({ Kind: 'array', Value: obj, Index: 0, Depth: nextDepth });
                    continue;
                }

                if (obj instanceof Map) {
                    bytes += 2;
                    active.add(obj);
                    stack.push({ Kind: 'leave', Value: obj });
                    stack.push({ Kind: 'map', Iterator: obj.entries(), HasWritten: false, Depth: nextDepth });
                    continue;
                }

                if (obj instanceof Set) {
                    bytes += 2;
                    active.add(obj);
                    stack.push({ Kind: 'leave', Value: obj });
                    stack.push({ Kind: 'set', Iterator: obj.values(), HasWritten: false, Depth: nextDepth });
                    continue;
                }

                bytes += 2;
                active.add(obj);
                stack.push({ Kind: 'leave', Value: obj });
                stack.push({
                    Kind: 'object',
                    Value: obj as Record<string, unknown>,
                    KeyIterator: enumerableKeySteps(obj),
                    HasWritten: false,
                    Depth: nextDepth,
                });
                continue;
            }

            if (frame.Kind === 'array') {
                const arr = frame.Value;
                if (frame.Index >= arr.length) {
                    stack.pop();
                    continue;
                }
                visitedNodes++;
                if (visitedNodes > MAX_TRAVERSAL_NODES) {
                    return failClosed(`payload exceeded maximum traversal work limit (${MAX_TRAVERSAL_NODES})`);
                }
                const idx = frame.Index++;
                if (idx > 0) {
                    bytes += 1;
                }
                if (!(idx in arr)) {
                    bytes += 4;
                    continue;
                }
                let desc: PropertyDescriptor | undefined;
                try {
                    desc = Object.getOwnPropertyDescriptor(arr, idx);
                } catch (err) {
                    const msg = err instanceof Error ? err.message : String(err);
                    return failClosed(`failed to inspect array element at index ${idx}: ${msg}`);
                }
                if (!desc) {
                    bytes += 4;
                    continue;
                }
                if (desc.get || desc.set) {
                    return failClosed(`array element at index ${idx} uses an accessor property`);
                }
                stack.push({ Kind: 'value', Value: desc.value, TopLevel: false, Depth: frame.Depth });
                continue;
            }

            if (frame.Kind === 'object') {
                let step: { readonly Key: string; readonly Own: boolean };
                try {
                    const nextKey = frame.KeyIterator.next();
                    if (nextKey.done === true) {
                        stack.pop();
                        continue;
                    }
                    step = nextKey.value as { readonly Key: string; readonly Own: boolean };
                } catch (err) {
                    const msg = err instanceof Error ? err.message : String(err);
                    return failClosed(`failed to enumerate object keys: ${msg}`);
                }
                visitedNodes++;
                if (visitedNodes > MAX_TRAVERSAL_NODES) {
                    return failClosed(`payload exceeded maximum traversal work limit (${MAX_TRAVERSAL_NODES})`);
                }
                if (!step.Own) {
                    continue;
                }
                const key = step.Key;
                let desc: PropertyDescriptor | undefined;
                try {
                    desc = Object.getOwnPropertyDescriptor(frame.Value, key);
                } catch (err) {
                    const msg = err instanceof Error ? err.message : String(err);
                    return failClosed(`failed to inspect property "${key}": ${msg}`);
                }
                if (!desc) {
                    continue;
                }
                if (desc.get || desc.set) {
                    return failClosed(`object property "${key}" uses an accessor property`);
                }
                const val = desc.value;
                if (val === undefined || typeof val === 'function' || typeof val === 'symbol') {
                    continue;
                }
                if (frame.HasWritten) {
                    bytes += 1;
                }
                frame.HasWritten = true;

                const keyRes = measureStringBytes(key, true, stopAtBytes - bytes);
                bytes += keyRes.bytes;
                if (keyRes.stopped) {
                    return { Bytes: bytes, Complete: false, Unmeasurable: false };
                }
                bytes += 1;
                stack.push({ Kind: 'value', Value: val, TopLevel: false, Depth: frame.Depth });
                continue;
            }

            if (frame.Kind === 'map') {
                const next = frame.Iterator.next();
                if (next.done) {
                    stack.pop();
                    continue;
                }
                if (frame.HasWritten) {
                    bytes += 1;
                }
                frame.HasWritten = true;
                bytes += 1;
                const [mapKey, mapVal] = next.value;
                stack.push({ Kind: 'value', Value: mapVal, TopLevel: false, Depth: frame.Depth });
                stack.push({ Kind: 'value', Value: mapKey, TopLevel: false, Depth: frame.Depth });
                continue;
            }

            if (frame.Kind === 'set') {
                const next = frame.Iterator.next();
                if (next.done) {
                    stack.pop();
                    continue;
                }
                if (frame.HasWritten) {
                    bytes += 1;
                }
                frame.HasWritten = true;
                stack.push({ Kind: 'value', Value: next.value, TopLevel: false, Depth: frame.Depth });
                continue;
            }
        }

        return {
            Bytes: bytes,
            Complete: bytes < stopAtBytes,
            Unmeasurable: false,
        };
    }

    /**
     * Measures the UTF-8 byte size of an arbitrary payload value using bounded iterative
     * traversal (no `JSON.stringify` copy allocation).
     *
     * Returns `Infinity` (fail-closed) when a payload cannot be safely measured (circular
     * reference, accessor getter, or depth/node cap overflow).
     */
    public static MeasureBytes<TPayload>(
        payload: TPayload,
        stopAtBytes: number = Number.POSITIVE_INFINITY
    ): number {
        const result = PayloadSizeGuard.MeasureBounded(payload, stopAtBytes);
        return result.Unmeasurable ? Number.POSITIVE_INFINITY : result.Bytes;
    }

    /**
     * Evaluates whether `payload` exceeds `limitBytes` (defaults to
     * {@link DEFAULT_ABSOLUTE_MAX_PAYLOAD_BYTES}).
     *
     * Uses bounded traversal with early exit at `limitBytes` so oversized payloads never
     * allocate a full serialized string. The ceiling trips when `currentBytes >= limitBytes`
     * or when the payload is unmeasurable (fail closed). A limit of `0` trips on every payload.
     */
    public static Evaluate<TPayload>(
        payload: TPayload,
        limitBytes: number = DEFAULT_ABSOLUTE_MAX_PAYLOAD_BYTES,
        scopeLabel: 'run' | 'tree' = 'run'
    ): PayloadSizeGuardResult {
        validateLimitBytes(limitBytes);
        const measurement = PayloadSizeGuard.MeasureBounded(payload, limitBytes);
        const currentBytes = measurement.Unmeasurable ? Number.POSITIVE_INFINITY : measurement.Bytes;

        if (measurement.Unmeasurable || currentBytes >= limitBytes) {
            const isLowerBound = !measurement.Unmeasurable && !measurement.Complete;
            const sizePrefix = isLowerBound ? '>= ' : '';
            let reason: string;
            if (measurement.Unmeasurable) {
                const detail = measurement.UnmeasurableReason ?? 'payload could not be safely measured';
                reason =
                    scopeLabel === 'tree'
                        ? `Agent tree payload byte budget exceeded (unmeasurable payload: ${detail}; limit ${PayloadSizeGuard.FormatBytes(limitBytes)})`
                        : `Maximum payload size limit of ${PayloadSizeGuard.FormatBytes(limitBytes)} (${limitBytes} bytes) exceeded: ${detail}.`;
            } else {
                const formattedCurrent = `${sizePrefix}${PayloadSizeGuard.FormatBytes(currentBytes)}`;
                reason =
                    scopeLabel === 'tree'
                        ? `Agent tree payload byte budget exceeded (${formattedCurrent}/${PayloadSizeGuard.FormatBytes(limitBytes)} peak payload across tree)`
                        : `Maximum payload size limit of ${PayloadSizeGuard.FormatBytes(limitBytes)} (${limitBytes} bytes) exceeded. Current payload size: ${formattedCurrent}${Number.isFinite(currentBytes) ? ` (${sizePrefix}${currentBytes} bytes)` : ''}.`;
            }
            return {
                exceeded: true,
                type: 'payload',
                limitBytes,
                currentBytes,
                ...(isLowerBound ? { isLowerBound: true } : {}),
                ...(measurement.Unmeasurable ? { unmeasurable: true } : {}),
                reason,
            };
        }

        return {
            exceeded: false,
            limitBytes,
            currentBytes,
        };
    }

    /**
     * Formats a byte count into a concise human-readable unit string (B / KiB / MiB).
     */
    public static FormatBytes(bytes: number): string {
        if (!Number.isFinite(bytes)) {
            return 'unbounded';
        }
        if (bytes < 1024) {
            return `${bytes} B`;
        }
        const kib = bytes / 1024;
        if (kib < 1024) {
            return `${kib.toFixed(1)} KiB`;
        }
        const mib = kib / 1024;
        return `${mib.toFixed(2)} MiB`;
    }
}

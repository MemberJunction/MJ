import { v4 } from 'uuid';
import _ from 'lodash';
import { ExtractJavaScriptFences, FindJsonFence } from './util/MarkdownFences';

/**
 * Type definition for the global object store that allows arbitrary string indexing.
 * Uses 'any' intentionally as this is a dynamic storage mechanism for cross-module state.
 */
export interface GlobalObjectStore {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    [key: string]: any;
}

/**
 * The Global Object Store is a place to store global objects that need to be shared across the application. Depending on the execution environment, this could be the window object in a browser, or the global object in a node environment, or something else in other contexts. The key here is that in some cases static variables are not truly shared
     * because it is possible that a given class might have copies of its code in multiple paths in a deployed application. This approach ensures that no matter how many code copies might exist, there is only one instance of the object in question by using the Global Object Store.
 * @returns
 */
let __globalObjectStore: GlobalObjectStore | null | undefined = undefined;

export function GetGlobalObjectStore(): GlobalObjectStore | null {
    /**
     * Memoised, and probed with `typeof`.
     *
     * The previous shape was `if (window)` inside a try/catch. In Node, `window` is an
     * UNDECLARED identifier, so that line THROWS a ReferenceError on every single call and the
     * catch falls through to `global` — correct answer, pathological path. This function sits
     * under ClassFactory and BaseEngine hot paths, and building + unwinding that exception was
     * measured at several percent of a busy server process. `typeof window` is the one probe
     * that is legal on an undeclared identifier, and the environment does not change after
     * startup, so the answer is computed once.
     *
     * The `&& window` is not redundant with the `typeof` guard: it keeps the one input where the
     * two differ. `typeof null === 'object'`, so a DECLARED-but-null `window` — which SSR shims
     * in the wild do produce — would pass a bare `typeof` check and get memoised as the store,
     * where `if (window)` had correctly fallen through to `global`. Nothing in this repo does
     * that today; the guard is here because MJ is embedded by callers whose environment we do
     * not control, and because memoising the wrong answer is unrecoverable for the process.
     */
    if (__globalObjectStore !== undefined) return __globalObjectStore;
    if (typeof window !== 'undefined' && window) {
        __globalObjectStore = window as unknown as GlobalObjectStore;
    } else if (typeof global !== 'undefined') {
        __globalObjectStore = global as unknown as GlobalObjectStore;
    } else {
        // neither browser nor node (e.g. an exotic test sandbox) — callers already handle null
        __globalObjectStore = null;
    }
    return __globalObjectStore;
}

/**
 * Returns `true` when executing in a browser environment (where the global `window` object is
 * defined and non-null), and `false` in Node.js or other non-browser runtimes.
 */
export function IsBrowser(): boolean {
    return typeof window !== 'undefined' && Boolean(window);
}


/**
 * This utility function will copy all scalar and array properties from an object to a new object and return the new object.
 * This function will NOT copy non-plain object instances (unless they implement `toJSON()` or `resolveCircularReferences` is true).
 *
 * The function respects the standard JavaScript `toJSON()` protocol: if a value exposes a `toJSON()` method
 * (as `Date`, `BaseInfo` subclasses, and user-defined classes can), the method is invoked and its return value
 * is processed in place of the original. This mirrors how `JSON.stringify()` handles serialization.
 *
 * Arrays are recursively processed — each item is copied/toJSON'd individually — so nested objects with
 * `toJSON()` are unwrapped to their serializable form.
 *
 * @param input - The object to copy
 * @param resolveCircularReferences - If true, handles circular references and complex objects for safe JSON serialization.
 *                                     When enabled, circular references are replaced with '[Circular Reference]',
 *                                     complex objects without `toJSON()` are replaced with their type names,
 *                                     Error objects are specially handled to extract name/message/stack,
 *                                     and Dates are converted to ISO strings. Default: false
 * @param maxDepth - Maximum recursion depth when resolveCircularReferences is true (default: 10)
 * @returns A new object with scalars and arrays copied
 */
/**
 * Type guard for a PLAIN JSON-ish object — a non-null `object` that is not an array.
 *
 * This is the predicate every deep-merge, tolerant-parse, and config-cascade routine needs before
 * recursing into a value, and it had been re-implemented locally in roughly a dozen packages. Use
 * this one instead of writing another.
 *
 * Deliberately structural rather than strict: it accepts class instances, `Date`, `Map`, etc.,
 * because the callers that need it are merging/walking JSON-shaped data where those either cannot
 * appear or should be treated as opaque leaves. If you need to exclude them, test for the specific
 * case at the call site — `IsPlainObject(x) && !(x instanceof Date)`.
 *
 * @param value - The value to test
 * @returns True when `value` is a non-null, non-array object
 *
 * @example
 * ```typescript
 * if (IsPlainObject(existing) && IsPlainObject(incoming)) {
 *     mergeInto(existing, incoming);   // both sides are objects — recurse
 * } else {
 *     target[key] = incoming;          // scalar / array / null — replace
 * }
 * ```
 */
export function IsPlainObject(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Deep-merges plain-object layers, EARLIEST first — later layers win per key — into a fresh object,
 * without prototype pollution.
 *
 * Merge rules (per key):
 * - plain object vs plain object → recursive per-key merge;
 * - a plain object over anything else → a deep copy of the incoming object REPLACES;
 * - arrays → a shallow copy (`slice()`) of the incoming array REPLACES;
 * - anything else (strings, numbers, booleans, `null`) → the incoming value REPLACES;
 * - `undefined` incoming values are skipped;
 * - `__proto__`, `constructor` and `prototype` keys are skipped at every depth, so untrusted JSON
 *   (e.g. a client-supplied override layer) cannot write into `Object.prototype`.
 *
 * Layers that are not plain objects (`null`, `undefined`, arrays, scalars) are skipped. Inputs are
 * never mutated.
 *
 * @param layers - The layers to merge, base first, most specific last
 * @returns The merged object (an empty object when no layer contributes)
 *
 * @example
 * ```typescript
 * SafeDeepMerge({ a: { x: 1, y: 2 } }, { a: { y: 3 } });   // { a: { x: 1, y: 3 } }
 * SafeDeepMerge({}, JSON.parse('{"__proto__":{"p":1}}'));   // {} — Object.prototype untouched
 * ```
 */
export function SafeDeepMerge(...layers: ReadonlyArray<unknown>): Record<string, unknown> {
    const result: Record<string, unknown> = {};
    for (const layer of layers) {
        if (IsPlainObject(layer)) {
            safeMergeInto(result, layer);
        }
    }
    return result;
}

/** Recursive worker for {@link SafeDeepMerge} — merges `source` into `target` in place. */
function safeMergeInto(target: Record<string, unknown>, source: Record<string, unknown>): void {
    for (const key of Object.keys(source)) {
        // Keys a deep merge must never write: assigning through them reaches `Object.prototype` (or a
        // constructor's prototype) instead of creating an own property. `JSON.parse('{"__proto__":{}}')`
        // produces an own `__proto__` key, so parsed input can carry them. Written as inline equality
        // checks, not a Set lookup, because CodeQL (js/prototype-pollution-utility) only recognizes
        // this form as a guard.
        if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
            continue;
        }
        const incoming = source[key];
        if (incoming === undefined) {
            continue;
        }
        const existing = target[key];
        if (IsPlainObject(existing) && IsPlainObject(incoming)) {
            safeMergeInto(existing, incoming);
        } else if (IsPlainObject(incoming)) {
            const copy: Record<string, unknown> = {};
            safeMergeInto(copy, incoming);
            target[key] = copy;
        } else if (Array.isArray(incoming)) {
            target[key] = incoming.slice();
        } else {
            target[key] = incoming;
        }
    }
}

export function CopyScalarsAndArrays<T extends object>(
    input: T,
    resolveCircularReferences: boolean = false,
    maxDepth: number = 10
): Partial<T> {
    if (resolveCircularReferences) {
        // Use the enhanced version with circular reference detection
        const seen = new WeakSet();

        const copy = (value: any, depth: number): any => {
            // Stop at max depth
            if (depth > maxDepth) {
                return '[Max Depth Reached]';
            }

            // Handle null/undefined
            if (value === null || value === undefined) {
                return value;
            }

            // Handle primitives (string, number, boolean)
            if (typeof value !== 'object' && typeof value !== 'function') {
                return value;
            }

            // Skip functions
            if (typeof value === 'function') {
                return '[Function]';
            }

            // Detect circular references
            if (seen.has(value)) {
                return '[Circular Reference]';
            }
            seen.add(value);

            // Handle arrays
            if (_.isArray(value)) {
                return value.map(item => copy(item, depth + 1));
            }

            // Handle Error objects specially to get their properties
            // (checked before toJSON so we always get name/message/stack, even if Error subclasses define toJSON)
            if (value instanceof Error) {
                return {
                    name: value.name,
                    message: value.message,
                    stack: value.stack,
                    // Spread any custom properties added to the error
                    ...copy(_.omit(value, ['name', 'message', 'stack']), depth + 1)
                };
            }

            // Respect the toJSON() protocol (covers Date, BaseInfo subclasses, and any class that implements it)
            if (typeof value.toJSON === 'function') {
                return copy(value.toJSON(), depth + 1);
            }

            // Handle plain objects (POJOs)
            if (_.isPlainObject(value)) {
                const result: any = {};
                for (const key in value) {
                    if (value.hasOwnProperty(key)) {
                        result[key] = copy(value[key], depth + 1);
                    }
                }
                return result;
            }

            // For complex objects without toJSON (Socket, Stream, Buffer, etc.), just use the type name
            const typeName = value.constructor?.name || 'Object';
            if (typeName !== 'Object') {
                return `[${typeName}]`;
            }

            return '[Complex Object]';
        };

        return copy(input, 0);
    } else {
        // Simple mode: preserves existing behavior (primitives/functions pass through, class instances
        // without toJSON get their keys dropped) while honoring the toJSON() protocol and recursing
        // into array items so nested objects with toJSON are unwrapped.
        const result: Partial<T> = {};
        Object.keys(input).forEach((key) => {
            const value = input[key as keyof T];
            // Primitives, null, functions — pass through
            if (value === null || typeof value !== 'object') {
                result[key as keyof T] = value;
                return;
            }
            // toJSON protocol — use the method's output
            const valueToJSON = (value as { toJSON?: unknown }).toJSON;
            if (typeof valueToJSON === 'function') {
                result[key as keyof T] = (valueToJSON as () => unknown).call(value) as T[keyof T];
                return;
            }
            // Arrays — process each item; items with toJSON are unwrapped, class instances without it are replaced with null to preserve array length
            if (Array.isArray(value)) {
                result[key as keyof T] = value.map(item => {
                    if (item === null || typeof item !== 'object') return item;
                    const itemToJSON = (item as { toJSON?: unknown }).toJSON;
                    if (typeof itemToJSON === 'function') return (itemToJSON as () => unknown).call(item);
                    if ((item as object).constructor === Object) return CopyScalarsAndArrays(item as object);
                    // Non-plain, non-toJSON class instances inside an array — can't drop without changing
                    // array length, so fall back to null (sanitized placeholder)
                    return null;
                }) as T[keyof T];
                return;
            }
            // Plain objects — recurse (key omitted for class instances without toJSON)
            if ((value as object).constructor === Object) {
                result[key as keyof T] = CopyScalarsAndArrays(value as object) as T[keyof T];
            }
            // else: non-plain class instance without toJSON → key is dropped entirely (matches legacy)
        });
        return result;
    }
}

/**
 * Combines CleanJSON and SafeJSONParse to clean, extract, and parse JSON in one operation.
 * This is a convenience function that first cleans the input string using CleanJSON to handle
 * various formats (double-escaped, markdown blocks, etc.), then safely parses the result.
 * 
 * @param inputString - The string to clean and parse, which may contain JSON in various formats
 * @param logErrors - If true, parsing errors will be logged to console (default: false)
 * @returns The parsed object of type T, or null if cleaning/parsing fails
 * 
 * @example
 * // Parse double-escaped JSON
 * const result = CleanAndParseJSON<{name: string}>('{\\"name\\": \\"test\\"}', true);
 * // Returns: {name: "test"}
 * 
 * @example
 * // Parse JSON from markdown
 * const data = CleanAndParseJSON<{id: number}>('```json\n{"id": 123}\n```', false);
 * // Returns: {id: 123}
 * 
 * @example
 * // Parse complex AI response with type safety
 * interface AIResponse {
 *   status: string;
 *   data: any;
 * }
 * const response = CleanAndParseJSON<AIResponse>(aiOutput, true);
 * // Returns typed object or null
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function CleanAndParseJSON<T = any>(inputString: string | null, logErrors: boolean = false): T | null {
    if (!inputString) {
        return null;
    }
    const cleaned = CleanJSON(inputString);
    if (!cleaned) {
        return null;
    }
    return SafeJSONParse<T>(cleaned, logErrors);
}

/**
 * Cleans and extracts valid JSON from various input formats including double-escaped strings, 
 * strings with embedded JSON, and markdown code blocks.
 * 
 * This function handles multiple scenarios in the following priority order:
 * 1. **Valid JSON**: If the input is already valid JSON, it returns it formatted
 * 2. **Double-escaped JSON**: Handles strings with escaped quotes (\\") and newlines (\\n)
 * 3. **Markdown blocks**: Extracts JSON from ```json code blocks (only as last resort)
 * 4. **Mixed content**: Extracts JSON objects/arrays from strings with surrounding text
 * 
 * @param inputString - The string to process, which may contain JSON in various formats
 * @returns A formatted JSON string if valid JSON is found, otherwise null
 * 
 * @example
 * // Simple JSON
 * CleanJSON('{"name": "test"}') 
 * // Returns: '{\n  "name": "test"\n}'
 * 
 * @example
 * // Double-escaped JSON
 * CleanJSON('{\\"name\\": \\"test\\", \\"value\\": 123}')
 * // Returns: '{\n  "name": "test",\n  "value": 123\n}'
 * 
 * @example
 * // JSON with embedded markdown (preserves the markdown in string values)
 * CleanJSON('{"text": "```json\\n{\\"inner\\": true}\\n```"}')
 * // Returns: '{\n  "text": "```json\\n{\\"inner\\": true}\\n```"\n}'
 * 
 * @example
 * // Markdown block extraction (only when not valid JSON)
 * CleanJSON('Some text ```json\n{"extracted": true}\n``` more text')
 * // Returns: '{\n  "extracted": true\n}'
 */
export function CleanJSON(inputString: string | null): string | null {
    if (!inputString)
        return null;

    let processedString = inputString.trim();
    let originalException: Error | null = null;
    
    // First, try to parse the string as-is
    // This preserves any embedded JSON or markdown blocks within string values
    try {
        const parsed = JSON.parse(processedString);
        // If successful, return formatted JSON
        return JSON.stringify(parsed, null, 2);
    } catch (e) {
        // save the original exception to throw later if we can't find a path to valid JSON
        originalException = e instanceof Error ? e : new Error(String(e));

        // common JSON patterns from LLM often have extra } or missing final
        // } so let's test those two patterns quickly here and if they fail
        // then we'll continue with the rest of the logic
        if (processedString.endsWith('}')) {
            // first try to remove the last }
            const newString = processedString.slice(0, -1);
            // now try to parse again
            const result = SafeJSONParse(newString);
            if (result) { 
                return JSON.stringify(result, null, 2);
            }

            // if we get here the above didn't work so try to add
            // an extra } at the end and see if that works
            const nextString = processedString + '}';
            const nextResult = SafeJSONParse(nextString);
            if (nextResult) {
                return JSON.stringify(nextResult, null, 2);
            }
        }
    }

    // Now proceed with the extraction logic only as a last resort
    // Remove formatting newlines/tabs but preserve \n and \t inside strings
    processedString = processedString.replace(/(?<!\\)\n/g, '').replace(/(?<!\\)\t/g, '');

    // Handle double-escaped characters
    // This converts \\n to actual \n, \\" to actual ", etc.
    if (processedString.includes('\\\\') || processedString.includes('\\"')) {
        try {
            // Try to parse it as a JSON string to unescape it
            // This handles cases where the entire string is a JSON-encoded string
            processedString = JSON.parse('"' + processedString + '"');
        } catch (e) {
            // If that doesn't work, manually replace common double-escaped sequences
            processedString = processedString
                .replace(/\\\\n/g, '\n')     // \\n -> \n
                .replace(/\\\\t/g, '\t')     // \\t -> \t
                .replace(/\\\\r/g, '\r')     // \\r -> \r
                .replace(/\\\\"/g, '"')      // \\" -> "
                .replace(/\\\\\\/g, '\\');   // \\\\ -> \\
        }
    }

    // Try to parse the processed string after unescaping
    try {
        const parsed = JSON.parse(processedString);
        // If successful, return formatted JSON
        return JSON.stringify(parsed, null, 2);
    } catch (e) {
        // If direct parsing still fails, continue with extraction logic
    }

    // Regular expression to match JavaScript code blocks within Markdown fences
    // This regex looks for ``` (including when the ` is escaped like \`)
    // optionally followed by js or javascript (case-insensitive), then captures until the closing ```
    const markdownRegex = /(?:```|\\`\\`\\`)(?:json|JSON)?\s*([\s\S]*?)(?:```|\\`\\`\\`)/gi;

    // Fence extraction is for responses that WRAP their JSON in a fence, or bury it in prose.
    // It must not run on something that is already shaped like a JSON envelope: a fence found
    // inside such a string belongs to a string VALUE, not to the response, and extracting it
    // throws the whole document away.
    //
    // This was not hypothetical. An agent response embedded a mermaid diagram in a markdown
    // string field and left one quote in the diagram unescaped. The top-level parse failed on
    // that quote, control reached here, the regex matched the ```mermaid fence inside the string
    // value, and CleanJSON returned the diagram's contents — discarding a 28KB response and
    // reporting "Unexpected token 'm'". The real defect (one quote, at a known offset) never
    // surfaced, so neither the JSON5 stage nor the AI repair stage that followed had any chance.
    //
    // A genuinely fence-wrapped response starts with the fence, and a prose-buried one starts
    // with prose, so neither is affected by this guard.
    const looksLikeJSONEnvelope = processedString.startsWith('{') || processedString.startsWith('[');

    // Check if the input contains Markdown code fences for JavaScript
    const matches = looksLikeJSONEnvelope ? [] : Array.from(processedString.matchAll(markdownRegex));

    if (matches.length > 0) {
        // If there are matches, concatenate all captured groups (in case there are multiple code blocks)
        const extracted = matches.map(match => match[1].trim()).join('\n');
        return CleanJSON(extracted); // Recursively clean the extracted JSON
    } else {
        // If there are no Markdown code fences, we could have a string that contains JSON, or is JUST JSON
        // Attempt to extract JSON from a mixed string
        const firstBracketIndex = processedString.indexOf('[');
        const firstBraceIndex = processedString.indexOf('{');
        let startIndex = -1;
        let endIndex = -1;
    
        // Determine the starting index based on the position of the first '[' and '{'
        if ((firstBracketIndex !== -1 && firstBracketIndex < firstBraceIndex) || firstBraceIndex === -1) {
            startIndex = firstBracketIndex;
            endIndex = processedString.lastIndexOf(']');
        } else if (firstBraceIndex !== -1) {
            startIndex = firstBraceIndex;
            endIndex = processedString.lastIndexOf('}');
        }
    
        if (startIndex === -1 || endIndex === -1 || endIndex < startIndex) {
            console.warn("No JSON found in the input.");
            return processedString; // Return the processed string instead of jsonString
        }
    
        const potentialJSON = processedString.substring(startIndex, endIndex + 1);
        try {
            // Parse and stringify to format the JSON nicely
            // and to validate it's indeed a valid JSON.
            const jsonObject = JSON.parse(potentialJSON);
            return JSON.stringify(jsonObject, null, 2);
        } catch (error) {
            // that was our last attempt and it failed so we need
            // to throw an exception here with the orignal exception
            //
            // `cause` carries the untouched top-level parse error. The message is a summary that
            // has been mangled by every transform above it; callers that need to act on the actual
            // syntax error (a repair pass needing the failure offset, for instance) must not have
            // to scrape it back out of this string.
            throw new Error(`Failed to find a path to CleanJSON\n\n${originalException?.message}`, {
                cause: originalException ?? undefined
            });
        }
    }
}

/**
 * Outcome of a {@link RepairJSONEscaping} attempt.
 */
export interface JSONEscapingRepairResult {
    /** True only when the input parsed after repair. */
    repaired: boolean;
    /** The repaired JSON text, present only when `repaired` is true. */
    text?: string;
    /** The parsed value, present only when `repaired` is true. */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    value?: any;
    /** Zero-based offsets that were escaped, in the order they were fixed. */
    repairedOffsets: number[];
    /** Why the repair stopped, when `repaired` is false. */
    reason?: string;
}

/** Upper bound on repair passes. Each pass fixes exactly one character. */
const MAX_JSON_ESCAPING_REPAIRS = 40;

/**
 * Deterministically repairs the single most common way an LLM breaks otherwise-valid JSON:
 * a double quote or raw control character left unescaped inside a string value.
 *
 * ## Why this exists
 *
 * Models embed rich markdown in string fields — mermaid diagrams, HTML mockups, code samples —
 * and reliably escape most of it. A single missed quote inside a 25KB response invalidates the
 * whole document. Nothing else in the repair chain recovers that: JSON5's leniency covers trailing
 * commas, comments and unquoted keys, but an unescaped `"` terminates a string in JSON5 exactly as
 * it does in JSON. The remaining fallback is an LLM round-trip on the full payload, which is slow,
 * costly, and itself unreliable at that size.
 *
 * ## How it works
 *
 * Purely error-driven, one character per pass:
 *
 * 1. `JSON.parse` the text and read the failure offset from the thrown error.
 * 2. Scan backwards from that offset for the character that ended the string early.
 * 3. Escape that one character.
 * 4. Re-parse. Repeat until it parses or a stopping condition trips.
 *
 * Every pass is validated by a real parse, so this never "pattern matches" its way to a wrong
 * answer the way a global regex rewrite would. It converges in one pass per offending character
 * (about two per quoted mermaid label) and gives up rather than guessing when it cannot make
 * progress.
 *
 * ## Safety
 *
 * This can, in principle, produce valid-but-wrong JSON: escaping a quote that legitimately ended a
 * string would merge two pieces of structure. Three properties keep that in check — it only runs
 * after a parse has already failed (so a correct document is never touched), it only ever *adds*
 * escapes and never deletes or reorders content, and it reports every offset it changed so callers
 * can log, audit, or schema-check the result before trusting it. Callers holding an expected shape
 * should validate against it; a wrong guess almost always fails shape validation.
 *
 * @param inputString - Raw model output, expected to be a JSON envelope
 * @param maxRepairs - Maximum characters to escape before giving up
 * @returns The repair outcome; `repaired` is false when the input could not be recovered
 *
 * @example
 * // A mermaid relationship label whose quotes were not escaped
 * RepairJSONEscaping('{"doc":"```mermaid\\nerDiagram\\n  A ||--o{ B : "has items"\\n```"}')
 * // => { repaired: true, repairedOffsets: [...], value: { doc: '...' } }
 */
export function RepairJSONEscaping(
    inputString: string | null,
    maxRepairs: number = MAX_JSON_ESCAPING_REPAIRS
): JSONEscapingRepairResult {
    if (!inputString) {
        return { repaired: false, repairedOffsets: [], reason: 'Input was empty.' };
    }

    let text = inputString;
    const repairedOffsets: number[] = [];

    for (let pass = 0; pass <= maxRepairs; pass++) {
        try {
            const value = JSON.parse(text);
            return { repaired: pass > 0, text, value, repairedOffsets };
        } catch (error: unknown) {
            if (pass === maxRepairs) {
                return {
                    repaired: false,
                    repairedOffsets,
                    reason: `Still unparseable after ${maxRepairs} repairs.`
                };
            }

            const message = error instanceof Error ? error.message : String(error);
            const offset = extractJSONErrorOffset(message);
            if (offset === null) {
                return { repaired: false, repairedOffsets, reason: `No failure offset in: ${message}` };
            }

            const target = findUnescapedStringTerminator(text, offset);
            if (target === null) {
                return {
                    repaired: false,
                    repairedOffsets,
                    reason: `No repairable character near offset ${offset}: ${message}`
                };
            }

            text = text.slice(0, target) + escapeJSONStringChar(text[target]) + text.slice(target + 1);
            repairedOffsets.push(target);
        }
    }

    return { repaired: false, repairedOffsets, reason: 'Repair loop exhausted.' };
}

/**
 * Reads the character offset out of a `JSON.parse` error message.
 *
 * Engines word these differently ("...at position 23011", "...at position 23011 (line 21 column
 * 512)"), so this matches the offset itself rather than any one phrasing.
 *
 * @param errorMessage - Message thrown by JSON.parse
 * @returns The offset, or null when the message carries none
 */
function extractJSONErrorOffset(errorMessage: string): number | null {
    const match = /position (\d+)/i.exec(errorMessage);
    if (!match) {
        return null;
    }
    const offset = Number.parseInt(match[1], 10);
    return Number.isFinite(offset) ? offset : null;
}

/**
 * Given the offset where parsing failed, finds the character that ended a string value early.
 *
 * The parser reports where it found something unexpected, which is at or just after the character
 * that actually broke the document. Scanning backwards from there finds the closing quote the model
 * should have escaped — or a raw control character, which is illegal inside a JSON string and is
 * reported at its own offset.
 *
 * @param text - The JSON text being repaired
 * @param errorOffset - Offset reported by JSON.parse
 * @returns Offset of the character to escape, or null when nothing nearby is repairable
 */
function findUnescapedStringTerminator(text: string, errorOffset: number): number | null {
    // A raw control character is illegal inside a string and is flagged where it sits.
    const atOffset = text[errorOffset];
    if (atOffset !== undefined && isJSONControlCharacter(atOffset)) {
        return errorOffset;
    }

    // Otherwise walk back to the quote that closed the string ahead of time. The scan is bounded:
    // the culprit is adjacent to the failure by construction, and an unbounded walk could reach
    // back into unrelated, correctly-formed structure.
    const lowestOffset = Math.max(0, errorOffset - 64);
    for (let i = Math.min(errorOffset, text.length - 1); i >= lowestOffset; i--) {
        const char = text[i];
        if (isJSONControlCharacter(char)) {
            return i;
        }
        if (char === '"' && !isEscaped(text, i)) {
            return i;
        }
    }

    return null;
}

/**
 * True when the character must be escaped to appear inside a JSON string literal.
 *
 * @param char - Character to test
 */
function isJSONControlCharacter(char: string): boolean {
    return char < ' ';
}

/**
 * True when the character at `index` is escaped, accounting for runs of backslashes — in `\\"` the
 * quote is NOT escaped, because the two backslashes escape each other.
 *
 * @param text - The text being inspected
 * @param index - Index of the character in question
 */
function isEscaped(text: string, index: number): boolean {
    let backslashes = 0;
    for (let i = index - 1; i >= 0 && text[i] === '\\'; i--) {
        backslashes++;
    }
    return backslashes % 2 === 1;
}

/**
 * Escapes one character for inclusion in a JSON string literal.
 *
 * @param char - Character to escape
 */
function escapeJSONStringChar(char: string): string {
    switch (char) {
        case '"': return '\\"';
        case '\n': return '\\n';
        case '\r': return '\\r';
        case '\t': return '\\t';
        case '\b': return '\\b';
        case '\f': return '\\f';
        default: return '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0');
    }
}

/**
 * This function takes in a string that may contain JavaScript code in a markdown code block and returns the JavaScript code without the code block.
 * @param javaScriptCode
 * @returns
 */
export function CleanJavaScript(javaScriptCode: string): string {
    const blocks = ExtractJavaScriptFences(javaScriptCode);

    if (blocks.length > 0) {
        // If there are fenced blocks, concatenate them (in case there are multiple code blocks)
        return blocks.join('\n');
    } else {
        // If there are no Markdown code fences, assume the input is plain JavaScript code
        return javaScriptCode.trim();
    }
}

/**
 * Simple wrapper method to JSON.parse that catches any errors and optionally logs them to the console. 
 * This method is useful when you want to parse JSON but don't want to crash the application if the JSON is invalid.
 * 
 * @param jsonString - The JSON string to parse
 * @param logErrors - If true, parsing errors will be logged to console (default: false)
 * @returns The parsed object of type T (default: any), or null if parsing fails or input is empty
 * 
 * @example
 * // Basic usage without type
 * const data = SafeJSONParse('{"name": "test"}');
 * 
 * @example
 * // With type parameter
 * interface User { name: string; age: number; }
 * const user = SafeJSONParse<User>('{"name": "John", "age": 30}', true);
 * 
 * @example
 * // Invalid JSON returns null
 * const result = SafeJSONParse('invalid json', true); // logs error, returns null
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function SafeJSONParse<T = any>(jsonString: string, logErrors: boolean = false): T | null {
    if (!jsonString) {
        return null;
    }

    try {
        return JSON.parse(jsonString) as T;
    } catch (e) {
        if (logErrors)
            console.error("Error parsing JSON string:", e);
        return null;
    }
}

/**
 * This function takes in a string of text(assuming markdown, or just newline formatted), and converts it to an HTML list. The list type can be either ordered or unordered.
 * @param htmlListType 
 * @param text 
 * @returns 
 */
export function ConvertMarkdownStringToHtmlList(htmlListType: 'Ordered' | 'Unordered', text: string): string | null {
    try {
        const listTag = htmlListType === 'Unordered' ? 'ul' : 'ol';
        if (!text.includes('\n')) {
            return text;
        }
        const listItems = text.split('\n').map(line => `<li>${line.trim().replace(/^-\s*/, '')}</li>`).join('');
        return `<${listTag}>${listItems}</${listTag}>`;
    }
    catch (e) {
        console.error("Error converting markdown string to HTML list:", e);
        return null;
    }
}






/**
 * Configuration options for entity and field name normalization.
 * These control how ALL CAPS database identifiers are converted to human-readable names.
 */
export interface EntityNamingOptions {
    /** Normalize ALL CAPS names to Title Case (e.g., PAYMENT -> Payment). Default: true */
    normalizeAllCaps?: boolean;
    /** Attempt to split compound ALL CAPS words using dictionary matching (e.g., INDIVIDUALDESIGNATION -> Individual Designation). Default: true */
    splitCompoundWords?: boolean;
    /** Additional domain-specific words for the compound word splitter */
    additionalDomainWords?: string[];
}

/**
 * Creates a human-readable display name from a database identifier. Handles:
 * - snake_case: "organization_email" -> "Organization Email"
 * - PascalCase/camelCase: "OrganizationEmail" -> "Organization Email"
 * - ALL CAPS: "PAYMENT" -> "Payment" (when normalizeAllCaps is true)
 * - ALL CAPS compound: "INDIVIDUALDESIGNATION" -> "Individual Designation" (when splitCompoundWords is true)
 *
 * Snake_case identifiers are split on underscores and title-cased first, then fed through
 * the existing camelCase logic to handle mixed conventions like "org_emailAddress" -> "Org Email Address".
 *
 * @param s - The database identifier to convert
 * @param options - Optional naming configuration. When omitted, ALL CAPS normalization and compound splitting are enabled by default.
 */
export function CreateDisplayName(s: string, options?: EntityNamingOptions): string {
    const normalizeAllCaps = options?.normalizeAllCaps ?? true;
    const splitCompoundWords = options?.splitCompoundWords ?? true;

    if (s.includes('_')) {
        // Split on underscores, process each segment individually, rejoin as PascalCase
        s = s.split('_')
             .filter(part => part.length > 0)
             .map(part => {
                 if (normalizeAllCaps && isAllCaps(part)) {
                     return normalizeAllCapsWord(part, splitCompoundWords, options?.additionalDomainWords);
                 }
                 return part.charAt(0).toUpperCase() + part.slice(1);
             })
             .join('');
    } else if (normalizeAllCaps && isAllCaps(s)) {
        // Entire string is ALL CAPS with no delimiters
        s = normalizeAllCapsWord(s, splitCompoundWords, options?.additionalDomainWords);
    }
    return ConvertCamelCaseToHaveSpaces(s);
}

/** @deprecated Use {@link CreateDisplayName}. */
export function createDisplayName(s: string, options?: EntityNamingOptions): string {
  return CreateDisplayName(s, options);
}

/**
 * Checks if a string is entirely uppercase letters (and digits).
 * Returns false for strings that already have mixed case (i.e., PascalCase/camelCase).
 */
function isAllCaps(s: string): boolean {
    if (s.length === 0) return false;
    // Must have at least one letter and all letters must be uppercase
    let hasLetter = false;
    for (let i = 0; i < s.length; i++) {
        const c = s[i];
        if (c >= 'a' && c <= 'z') return false; // has a lowercase letter, not ALL CAPS
        if (c >= 'A' && c <= 'Z') hasLetter = true;
    }
    return hasLetter;
}

/**
 * Normalizes an ALL CAPS word to PascalCase, optionally splitting compound words.
 * Examples:
 *   "PAYMENT" -> "Payment"
 *   "INDIVIDUALDESIGNATION" -> "IndividualDesignation" (with splitting)
 *   "ID" -> "ID" (known acronym preserved)
 */
function normalizeAllCapsWord(s: string, splitCompound: boolean, additionalWords?: string[]): string {
    // Check if it's a known acronym that should stay uppercase
    if (__knownAcronyms.has(s.toUpperCase())) {
        return s.toUpperCase();
    }

    if (splitCompound && s.length > 2) {
        const words = splitCompoundAllCapsWord(s, additionalWords);
        if (words.length > 1) {
            // Successfully split into multiple words — PascalCase each
            return words.map(w => titleCaseWord(w)).join('');
        }
    }

    // Single word or no split found — just title-case it
    return titleCaseWord(s);
}

/**
 * Title-cases a single word: first letter uppercase, rest lowercase.
 * Preserves known acronyms (e.g., "ID" stays "ID", not "Id").
 */
function titleCaseWord(word: string): string {
    const upper = word.toUpperCase();
    if (__knownAcronyms.has(upper)) {
        return upper;
    }
    return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
}

/**
 * Known acronyms that should remain ALL CAPS when normalizing.
 * These are common database and technical abbreviations.
 */
const __knownAcronyms = new Set([
    'ID', 'URL', 'API', 'SQL', 'CRM', 'AI', 'FK', 'PK', 'UUID',
    'SKU', 'UPC', 'VIN', 'MSRP', 'HR', 'ERP', 'ETL', 'SSO',
    'SSN', 'TIN', 'EIN', 'VAT', 'GL', 'AP', 'AR', 'PO', 'RFP',
    'HTML', 'CSS', 'JSON', 'XML', 'CSV', 'PDF', 'HTTP', 'HTTPS',
    'MJ', 'UI', 'UX', 'IP', 'OS', 'DB',
]);

/**
 * Splits a compound ALL CAPS word into individual words using recursive dictionary
 * lookup with backtracking. Falls back to the full word if no valid split is found.
 *
 * Uses a longest-match-first strategy, but backtracks to shorter matches when the
 * remaining string can't be fully consumed (e.g., "ORDERSCHEDULE" tries "orders" first,
 * but backtracks to "order" + "schedule" when "chedule" fails).
 *
 * Examples:
 *   "INDIVIDUALDESIGNATION" -> ["individual", "designation"]
 *   "CUSTOMFIELDVALUE" -> ["custom", "field", "value"]
 *   "CUSTOMERID" -> ["customer", "id"]
 *   "INVOICEORDERSCHEDULE" -> ["invoice", "order", "schedule"]
 *   "XYZABC" -> ["XYZABC"] (no match, returned as-is)
 */
function splitCompoundAllCapsWord(s: string, additionalWords?: string[]): string[] {
    const lower = s.toLowerCase();
    const dict = getCompoundWordDictionary(additionalWords);

    // Use memoized recursive approach with backtracking
    const memo = new Map<number, string[] | null>();
    const result = splitRecursive(lower, 0, dict, memo);

    if (!result || result.length <= 1) {
        return [s]; // No valid split found, return original
    }
    return result;
}

/**
 * Recursively attempts to split a string starting at `pos` into dictionary words.
 * Tries longest matches first and backtracks if the remaining string can't be consumed.
 * Returns null if no valid complete split exists from this position.
 */
function splitRecursive(
    s: string,
    pos: number,
    dict: Set<string>,
    memo: Map<number, string[] | null>
): string[] | null {
    if (pos >= s.length) return []; // Successfully consumed everything

    if (memo.has(pos)) return memo.get(pos)!;

    const maxLen = Math.min(s.length - pos, 30);
    // Try longest match first, minimum 2 chars to avoid single-letter splits
    for (let len = maxLen; len >= 2; len--) {
        const candidate = s.substring(pos, pos + len);
        if (dict.has(candidate)) {
            const rest = splitRecursive(s, pos + len, dict, memo);
            if (rest !== null) {
                const result = [candidate, ...rest];
                memo.set(pos, result);
                return result;
            }
            // This match didn't lead to a complete split — try shorter
        }
    }

    // No match at this position leads to a complete split
    memo.set(pos, null);
    return null;
}

/**
 * Lazily builds and caches the compound word dictionary.
 * Includes built-in common database/business words plus any user-provided domain words.
 */
let __compoundWordDictCache: Set<string> | null = null;
let __compoundWordDictAdditional: string[] | undefined = undefined;

function getCompoundWordDictionary(additionalWords?: string[]): Set<string> {
    // Return cache if additional words haven't changed
    if (__compoundWordDictCache && __compoundWordDictAdditional === additionalWords) {
        return __compoundWordDictCache;
    }

    const dict = new Set<string>();

    // Add all built-in words (lowercase)
    for (const word of __builtInDictionaryWords) {
        dict.add(word.toLowerCase());
    }

    // Add user-provided domain words
    if (additionalWords) {
        for (const word of additionalWords) {
            dict.add(word.toLowerCase());
        }
    }

    // Add known acronyms (lowercase for matching)
    for (const acronym of __knownAcronyms) {
        dict.add(acronym.toLowerCase());
    }

    __compoundWordDictCache = dict;
    __compoundWordDictAdditional = additionalWords;
    return dict;
}

/**
 * Built-in dictionary of common words found in database schemas.
 * Used by the compound word splitter to break apart ALL CAPS identifiers.
 * Words are stored in lowercase for case-insensitive matching.
 */
const __builtInDictionaryWords = [
    // Business/Entity words
    'account', 'accounts', 'action', 'actions', 'activity', 'address', 'adjustment',
    'admin', 'agent', 'agreement', 'alias', 'allocation', 'amount', 'analysis',
    'application', 'approval', 'archive', 'area', 'article', 'asset', 'assignment',
    'association', 'attachment', 'attribute', 'audit', 'authorization', 'available',
    'award', 'balance', 'bank', 'base', 'batch', 'benefit', 'bill', 'billing',
    'block', 'board', 'body', 'bonus', 'book', 'booth', 'branch', 'brand',
    'budget', 'building', 'bundle', 'business', 'buyer',
    'calendar', 'call', 'campaign', 'cancellation', 'candidate', 'capacity',
    'capital', 'card', 'cart', 'case', 'catalog', 'category', 'center', 'certificate',
    'certificant', 'certificants', 'chain', 'change', 'channel', 'chapter', 'charge',
    'chart', 'check', 'child', 'city', 'claim', 'class', 'client', 'close', 'club',
    'code', 'collection', 'color', 'column', 'comment', 'commerce', 'commission',
    'committee', 'communication', 'community', 'company', 'comparison', 'compensation',
    'compliance', 'component', 'condition', 'conference', 'config', 'configuration',
    'confirmation', 'connection', 'consent', 'constraint', 'contact', 'content',
    'context', 'contract', 'control', 'controls', 'conversion', 'copy', 'core',
    'corporate', 'correction', 'correspondence', 'cost', 'count', 'counter',
    'country', 'county', 'coupon', 'course', 'coverage', 'creation', 'creator',
    'credit', 'criteria', 'currency', 'current', 'custom', 'customer', 'cycle',
    'daily', 'dashboard', 'data', 'database', 'date', 'day', 'deal', 'debit',
    'default', 'definition', 'degree', 'delete', 'deleted', 'delivery', 'demand',
    'department', 'dependent', 'deposit', 'description', 'design', 'designation',
    'detail', 'details', 'development', 'device', 'dimension', 'direction',
    'directory', 'discount', 'discipline', 'display', 'distribution', 'district',
    'division', 'document', 'domain', 'donation', 'download', 'draft', 'driver',
    'due', 'duration', 'duty',
    'education', 'effective', 'effort', 'element', 'email', 'emergency',
    'employee', 'employer', 'encoding', 'end', 'engine', 'enrollment',
    'enterprise', 'entity', 'entry', 'environment', 'equipment', 'error',
    'estimate', 'evaluation', 'event', 'evidence', 'exam', 'examination',
    'exception', 'exchange', 'exclude', 'execution', 'exemption', 'exhibit',
    'exhibition', 'exhibitor', 'expansion', 'expenditure', 'expense', 'experience',
    'expertise', 'expiration', 'export', 'exposure', 'expression', 'extension',
    'external', 'extract',
    'facility', 'factor', 'family', 'favorite', 'feature', 'fee', 'feed',
    'feedback', 'field', 'file', 'filter', 'finance', 'financial', 'firm',
    'first', 'fiscal', 'flag', 'floor', 'flow', 'folder', 'follow', 'forecast',
    'foreign', 'form', 'format', 'formula', 'frequency', 'fulfillment',
    'function', 'fund', 'funding',
    'gateway', 'gender', 'general', 'generation', 'geographic', 'global',
    'goal', 'government', 'grade', 'grant', 'graph', 'grid', 'gross', 'group',
    'growth', 'guarantee', 'guardian', 'guest', 'guide',
    'header', 'health', 'hierarchy', 'high', 'history', 'hold', 'holder',
    'holding', 'holiday', 'home', 'host', 'hour', 'house',
    'image', 'impact', 'import', 'inactive', 'incident', 'include', 'income',
    'index', 'indicator', 'individual', 'industry', 'info', 'information',
    'initial', 'input', 'inquiry', 'insert', 'inspection', 'instance',
    'institution', 'instruction', 'insurance', 'integration', 'interest',
    'internal', 'international', 'interval', 'interview', 'inventory',
    'investment', 'invitation', 'invoice', 'issue', 'item',
    'job', 'journal', 'judge', 'jurisdiction',
    'key', 'keyword', 'kind', 'knowledge',
    'label', 'language', 'last', 'launch', 'layout', 'lead', 'leader',
    'learning', 'lease', 'leave', 'ledger', 'legal', 'length', 'letter',
    'level', 'liability', 'library', 'license', 'life', 'lifetime', 'limit',
    'line', 'link', 'list', 'load', 'loan', 'local', 'location', 'lock',
    'log', 'logic', 'login', 'lookup', 'loss', 'lot', 'low',
    'machine', 'mail', 'main', 'maintenance', 'major', 'management',
    'manager', 'manifest', 'manual', 'map', 'mapping', 'margin', 'mark',
    'market', 'marketing', 'master', 'match', 'material', 'matrix', 'max',
    'measure', 'media', 'medium', 'meeting', 'member', 'membership', 'memo',
    'menu', 'merchant', 'merge', 'merchandise', 'message', 'metadata', 'method',
    'metric', 'migration', 'min', 'minor', 'minute', 'miscellaneous', 'mobile',
    'mode', 'model', 'modification', 'module', 'monitor', 'month', 'monthly',
    'name', 'narrative', 'national', 'navigation', 'net', 'network', 'new',
    'news', 'next', 'node', 'nomination', 'nomination', 'note', 'notes',
    'notification', 'number',
    'object', 'objective', 'observation', 'offer', 'office', 'offset',
    'old', 'online', 'open', 'operation', 'operator', 'opportunity',
    'option', 'order', 'orders', 'organization', 'origin', 'original',
    'other', 'out', 'outcome', 'output', 'outstanding', 'overall', 'override',
    'overview', 'owner', 'ownership',
    'package', 'page', 'paid', 'panel', 'parameter', 'parent', 'part',
    'participant', 'partner', 'party', 'pass', 'password', 'path', 'pattern',
    'pay', 'payment', 'payroll', 'pending', 'people', 'percentage',
    'performance', 'period', 'permission', 'person', 'personal', 'phase',
    'phone', 'photo', 'physical', 'place', 'plan', 'planning', 'platform',
    'player', 'point', 'policy', 'pool', 'population', 'portal', 'portfolio',
    'position', 'post', 'postal', 'potential', 'practice', 'preference',
    'prefix', 'premium', 'preparation', 'presence', 'presentation', 'preset',
    'price', 'primary', 'principal', 'print', 'prior', 'priority', 'private',
    'privilege', 'problem', 'procedure', 'process', 'processor', 'product',
    'production', 'professional', 'profile', 'profit', 'program', 'progress',
    'project', 'promotion', 'proof', 'property', 'proposal', 'prospect',
    'protect', 'protocol', 'provider', 'province', 'provision', 'proxy',
    'public', 'publication', 'purchase', 'purpose', 'push',
    'qualification', 'quality', 'quantity', 'quarter', 'quarterly', 'query',
    'question', 'queue', 'quota', 'quote',
    'range', 'rank', 'ranking', 'rate', 'rating', 'ratio', 'raw', 'read',
    'reason', 'receipt', 'receive', 'recent', 'recognition', 'recognize',
    'recommendation', 'record', 'recovery', 'recurring', 'redemption',
    'reference', 'referral', 'refund', 'region', 'register', 'registration',
    'regular', 'regulation', 'reject', 'related', 'relation', 'relationship',
    'release', 'remaining', 'reminder', 'removal', 'renewal', 'rent', 'repair',
    'replacement', 'report', 'reporting', 'repository', 'representative',
    'request', 'requirement', 'research', 'reservation', 'reserve', 'reset',
    'resolution', 'resource', 'response', 'restriction', 'result', 'retail',
    'retention', 'retirement', 'return', 'revenue', 'review', 'revision',
    'reward', 'risk', 'role', 'rollup', 'room', 'root', 'rotation', 'route',
    'routing', 'row', 'rule', 'run',
    'salary', 'sale', 'sales', 'sample', 'satisfaction', 'savings', 'scale',
    'scan', 'scenario', 'schedule', 'schema', 'school', 'scope', 'score',
    'screen', 'script', 'search', 'season', 'seat', 'section', 'sector',
    'security', 'seed', 'segment', 'selection', 'send', 'sender', 'sequence',
    'serial', 'server', 'service', 'session', 'set', 'setting', 'settings',
    'setup', 'share', 'sheet', 'shelf', 'shift', 'ship', 'shipment',
    'shipping', 'shop', 'short', 'show', 'sign', 'signature', 'site', 'size',
    'skill', 'slot', 'snapshot', 'social', 'software', 'solicitation',
    'solution', 'sort', 'source', 'space', 'speaker', 'special', 'specification',
    'spend', 'split', 'sponsor', 'sponsorship', 'spot', 'stage', 'standard',
    'start', 'state', 'statement', 'static', 'station', 'status', 'step',
    'stock', 'stop', 'storage', 'store', 'strategy', 'stream', 'street',
    'structure', 'student', 'study', 'sub', 'subject', 'submission', 'submit',
    'subscriber', 'subscribers', 'subscription', 'substitute', 'success',
    'suffix', 'suggestion', 'summary', 'supplier', 'supply', 'support',
    'surcharge', 'survey', 'suspension', 'switch', 'sync', 'system',
    'table', 'tag', 'target', 'task', 'tax', 'team', 'technology',
    'telephone', 'template', 'temporary', 'tenant', 'tender', 'term',
    'terminal', 'terminate', 'territory', 'test', 'text', 'theme', 'ticket',
    'tier', 'time', 'timeline', 'timestamp', 'title', 'token', 'tool',
    'top', 'topic', 'total', 'track', 'tracking', 'trade', 'trading',
    'traffic', 'training', 'transaction', 'transfer', 'transformation',
    'translation', 'transport', 'travel', 'trend', 'trial', 'trigger',
    'trust', 'type',
    'unit', 'update', 'upgrade', 'upload', 'usage', 'use', 'user',
    'utility',
    'validation', 'value', 'values', 'variable', 'variance', 'variation',
    'vendor', 'venue', 'verification', 'version', 'view', 'virtual',
    'visibility', 'visit', 'visitor', 'volume', 'voucher',
    'wage', 'warning', 'warranty', 'wave', 'web', 'week', 'weekly',
    'weight', 'wide', 'window', 'withdrawal', 'work', 'worker',
    'workflow', 'workspace', 'world', 'write', 'writeoff',
    'year', 'yearly', 'yield',
    'zip', 'zone',
];

/**
* Converts a string that uses camel casing or contains consecutive uppercase letters to have spaces between words.
* For example:
* "DatabaseVersion" -> "Database Version"
* "AIAgentLearningCycle" -> "AI Agent Learning Cycle"
*/
export function ConvertCamelCaseToHaveSpaces(s: string): string {
    let result = '';
    for (let i = 0; i < s.length; ++i) {
       if (
          i > 0 && // Not the first character
          ((s[i] === s[i].toUpperCase() && s[i - 1] !== s[i - 1].toUpperCase()) || // Transition from lowercase to uppercase
             (s[i] === s[i].toUpperCase() && s[i - 1] === s[i - 1].toUpperCase() && // Transition within consecutive uppercase letters
             i + 1 < s.length && s[i + 1] !== s[i + 1].toUpperCase())) // Followed by a lowercase
       ) {
          result += ' ';
       }
       result += s[i];
    }
    return result;
}

/** @deprecated Use {@link ConvertCamelCaseToHaveSpaces}. */
export function convertCamelCaseToHaveSpaces(s: string): string {
  return ConvertCamelCaseToHaveSpaces(s);
}


/**
 * Removes all whitespace characters (spaces, tabs, newlines) from a given string.
 *
 * @param s - The input string from which to remove whitespace.
 * @returns A new string with all whitespace characters removed.
 *
 * @example
 * ```typescript
 * stripWhitespace("  Hello   World  "); // "HelloWorld"
 * stripWhitespace("\tExample\nString "); // "ExampleString"
 * stripWhitespace(""); // ""
 * ```
 */
export function StripWhitespace(s: string): string {
    if (!s) {
        // Return the original string if it is null, undefined, or empty
        return s;
    }
    return s.replace(/\s+/g, ''); // Use \s+ for efficiency in case of consecutive whitespace
}

/** @deprecated Use {@link StripWhitespace}. */
export function stripWhitespace(s: string): string {
  return StripWhitespace(s);
}

/**
 * Removes one pair of double quotes that wraps a whole search term: `"Steering Review"` and
 * `“Steering Review”` both become `Steering Review`.
 *
 * In full-text search syntax the quotes mark a phrase, and agents and people write searches that way.
 * A substring search (SQL `LIKE '%term%'`, or `includes`) has no phrase syntax: it looks for the quote
 * marks themselves and finds nothing, while the unquoted words, matched as one substring, already are
 * the phrase.
 *
 * Only a wrapping pair is removed, and only when it holds something besides whitespace. A quote inside
 * the term (`6" pipe`) stays, and `""` or `" "` come back unchanged, so the result is never an empty
 * pattern that matches everything. Straight and curly double quotes are accepted at either end; single
 * quotes are not, since they are apostrophes.
 *
 * @param term - The search term as typed.
 * @returns The term without its wrapping quotes, trimmed, or `term` unchanged.
 *
 * @example
 * ```typescript
 * UnwrapPhraseQuotes('"Executive Steering Review"'); // 'Executive Steering Review'
 * UnwrapPhraseQuotes('6" pipe');                     // '6" pipe'
 * UnwrapPhraseQuotes('""');                          // '""'
 * ```
 */
export function UnwrapPhraseQuotes(term: string): string {
    const inner = /^\s*["“”]([\s\S]*)["“”]\s*$/.exec(term)?.[1].trim();
    return inner ? inner : term;
}






const __irregularPlurals: Record<string, string> = {
    child: 'children',
    person: 'people',
    mouse: 'mice',
    foot: 'feet',
    tooth: 'teeth',
    goose: 'geese',
    man: 'men',
    woman: 'women',
    ox: 'oxen',
    cactus: 'cacti',
    focus: 'foci',
    fungus: 'fungi',
    nucleus: 'nuclei',
    syllabus: 'syllabi',
    analysis: 'analyses',
    diagnosis: 'diagnoses',
    thesis: 'theses',
    crisis: 'crises',
    phenomenon: 'phenomena',
    criterion: 'criteria',
    datum: 'data',
    appendix: 'appendices',
    index: 'indices',
    matrix: 'matrices',
    vertex: 'vertices',
    vortex: 'vortices',
    radius: 'radii',
    corpus: 'corpora',
    genus: 'genera',
    locus: 'loci',
    alga: 'algae',
    antenna: 'antennae',
    formula: 'formulae',
    nebula: 'nebulae',
    vertebra: 'vertebrae',
    memorandum: 'memoranda',
    medium: 'media',
    bacterium: 'bacteria',
    curriculum: 'curricula',
    referendum: 'referenda',
    stimulus: 'stimuli',
    automaton: 'automata',
    beau: 'beaux',
    bureau: 'bureaux',
    tableau: 'tableaux',
    cherub: 'cherubim',
    seraph: 'seraphim',
    elf: 'elves',
    calf: 'calves',
    half: 'halves',
    knife: 'knives',
    leaf: 'leaves',
    life: 'lives',
    loaf: 'loaves',
    scarf: 'scarves',
    self: 'selves',
    sheaf: 'sheaves',
    shelf: 'shelves',
    thief: 'thieves',
    wife: 'wives',
    wolf: 'wolves',
};

/**
 * Retrieves the plural form of a word if it is an irregular plural.
 * 
 * @param singularName - The singular form of the word to check.
 * @returns The irregular plural form if found, or `null` if not found.
 * 
 * @example
 * ```typescript
 * getIrregularPlural('child'); // returns 'children'
 * getIrregularPlural('dog'); // returns null
 * ```
 */
export function GetIrregularPlural(singularName: string): string | null {
    return __irregularPlurals[singularName.toLowerCase()] || null;
}

/** @deprecated Use {@link GetIrregularPlural}. */
export function getIrregularPlural(singularName: string): string | null {
  return GetIrregularPlural(singularName);
}

/**
 * Attempts to return a singular form of a given word, assuming it is already plural by reversing common pluralization rules.
 * 
 * @param word - The word to check.
 * @returns The singular form if detected, otherwise the original word since it would be assumed the original word is in fact singular
 */
function getSingularForm(word: string): string | null {
    const lowerWord = word.toLowerCase();

    // Reverse lookup from __irregularPlurals values to keys
    const singularFromIrregular = Object.entries(__irregularPlurals).find(
        ([singular, plural]) => plural === lowerWord
    );
    if (singularFromIrregular) {
        return singularFromIrregular[0]; // Return the singular form
    }

    // Detect regular plural forms
    if (lowerWord.endsWith('ies')) {
        return lowerWord.slice(0, -3) + 'y'; // "parties" -> "party"
    }

    if (/(s|ch|sh|x|z)es$/.test(lowerWord)) { // checks to see if the word ends with 'es'
        return lowerWord.slice(0, -2); // "boxes" -> "box"
    }

    if (lowerWord.endsWith('s') && !lowerWord.endsWith('ss')) {
        return lowerWord.slice(0, -1); // "dogs" -> "dog"
    }

    // if we get here, we return the word itself, because none of the reversals we
    // did above yielded anything, so it means that to best of this simplistic
    // algo's ability, we believe word is ALREADY plural
    return word;
}


/**
 * Converts a plural name to its singular form, the reverse of {@link GeneratePluralName}.
 * The head of the name is kept verbatim and only the tail word is singularized, keeping its
 * case. A name the rules do not recognize as plural is returned unchanged (trimmed), so the
 * result is always usable as a label.
 *
 * Built on the same rules {@link GeneratePluralName} uses to detect a plural, with three
 * guards those rules lack: a word ending in "us", "is" or "ss" is already singular
 * ("Status", "Analysis", "Address"), and "-ses" drops only the "s" unless the word ends in
 * "sses" or a consonant + "uses" ("Licenses" -> "License", "Classes" -> "Class",
 * "Statuses" -> "Status").
 *
 * @param pluralName - The plural form of the name, e.g. an entity name.
 * @returns The singular form, or the input when no singular form is found.
 *
 * @example
 * ```typescript
 * GenerateSingularName('Deals'); // returns 'Deal'
 * GenerateSingularName('Contact People'); // returns 'Contact Person'
 * GenerateSingularName('Companies'); // returns 'Company'
 * GenerateSingularName('Status'); // returns 'Status'
 * ```
 */
export function GenerateSingularName(pluralName: string): string {
    const name = pluralName.trim();
    if (name.length === 0) return name;
    const { head, tail } = splitPluralTail(name);
    if (tail.length === 0) return name;
    return head + singularizeOneWord(tail);
}

/** Unchanging singular/plural nouns and Latin/Greek/English exceptions that regular suffix rules mangle. */
const SINGULAR_EXCEPTIONS: Readonly<Record<string, string>> = {
    news: 'news',
    series: 'series',
    species: 'species',
    data: 'data',
    metadata: 'metadata',
    caches: 'cache',
    movies: 'movie',
    cookies: 'cookie',
    zombies: 'zombie',
    calories: 'calorie',
    brownies: 'brownie',
    analyses: 'analysis',
    diagnoses: 'diagnosis',
    crises: 'crisis',
    theses: 'thesis',
    hypotheses: 'hypothesis',
    parentheses: 'parenthesis',
    synopses: 'synopsis',
};

function singularizeOneWord(word: string): string {
    const lower = word.toLowerCase();
    const exception = SINGULAR_EXCEPTIONS[lower];
    if (exception) {
        return exception === lower ? word : matchTailCase(word, exception);
    }
    if (/(us|is|ss)$/.test(lower)) return word;
    if (/(sses|[^aeiou]uses)$/.test(lower)) return word.slice(0, -2);
    if (lower.endsWith('ses')) return word.slice(0, -1);
    const singular = getSingularForm(word);
    if (!singular || singular.toLowerCase() === lower) return word;
    return matchTailCase(word, singular.toLowerCase());
}

/**
 * Converts a singular name to its plural form. The head of the name is kept
 * verbatim, including the separator that ends it, and only the tail is pluralized.
 * The tail keeps its own case. A linear scan finds the tail: the last space,
 * underscore, or hyphen, or else the last Unicode capital that starts a word.
 * A regex over ASCII letters is not used, because it drops a leading character
 * such as Ä and it erases the underscore that distinguishes user_profile from
 * userProfile.
 *
 * @param singularName - The singular form of the name to pluralize.
 * @returns The plural form of the name.
 *
 * @example
 * ```typescript
 * GeneratePluralName('child'); // returns 'children'
 * GeneratePluralName('box'); // returns 'boxes'
 * GeneratePluralName('party'); // returns 'parties'
 * GeneratePluralName('dog'); // returns 'dogs'
 * GeneratePluralName('Contact Person'); // returns 'Contact People'
 * GeneratePluralName('user_profile', { capitalizeFirstLetterOnly: true }); // returns 'user_Profiles'
 * ```
 */
export function GeneratePluralName(singularName: string, options? : { capitalizeFirstLetterOnly?: boolean, capitalizeEntireWord?: boolean }): string {
    const name = singularName.trim();
    if (name.length === 0) return name;
    const { head, tail } = splitPluralTail(name);
    if (tail.length === 0) {
        return options?.capitalizeEntireWord ? name.toUpperCase() : name;
    }
    // capitalizeEntireWord applies to the whole name, not only the tail.
    const tailOptions = options?.capitalizeEntireWord
        ? { ...options, capitalizeEntireWord: false }
        : options;
    const joined = head + pluralizeOneWord(tail, tailOptions);
    return options?.capitalizeEntireWord ? joined.toUpperCase() : joined;
}

function isUnicodeLetter(ch: string): boolean {
    return ch.toLowerCase() !== ch.toUpperCase();
}

function isUnicodeUpper(ch: string): boolean {
    return isUnicodeLetter(ch) && ch === ch.toUpperCase();
}

function isUnicodeLower(ch: string): boolean {
    return isUnicodeLetter(ch) && ch === ch.toLowerCase();
}

/**
 * Head is everything through the last separator, kept verbatim. With no
 * separator, the tail starts at the last capital that begins a new word
 * (a capital after a lowercase letter, or a capital whose next letter is
 * lowercase, so an acronym stays on the head).
 */
function splitPluralTail(name: string): { head: string; tail: string } {
    for (let i = name.length - 1; i >= 0; i--) {
        const ch = name[i];
        if (ch === ' ' || ch === '_' || ch === '-' || ch === '\t') {
            return { head: name.slice(0, i + 1), tail: name.slice(i + 1) };
        }
    }
    let tailStart = 0;
    for (let i = 1; i < name.length; i++) {
        const current = name[i];
        if (!isUnicodeUpper(current)) continue;
        const next = i + 1 < name.length ? name[i + 1] : '';
        if (isUnicodeLower(name[i - 1]) || isUnicodeLower(next)) tailStart = i;
    }
    if (tailStart > 0) return { head: name.slice(0, tailStart), tail: name.slice(tailStart) };
    return { head: '', tail: name };
}

function matchTailCase(source: string, pluralLower: string): string {
    const letters = [...source].filter(isUnicodeLetter);
    if (letters.length > 0 && letters.every(isUnicodeUpper)) return pluralLower.toUpperCase();
    const first = source.charAt(0);
    if (first && isUnicodeUpper(first)) {
        return pluralLower.charAt(0).toUpperCase() + pluralLower.slice(1);
    }
    return pluralLower;
}

function pluralizeOneWord(singularName: string, options? : { capitalizeFirstLetterOnly?: boolean, capitalizeEntireWord?: boolean }): string {
    // Check if it's already plural
    const detectedSingular = getSingularForm(singularName);
    if (!detectedSingular) {
        // if we did NOT find a singular, assume it is already plural
        return AdjustCasing(singularName, options); 
    }
    else if (detectedSingular.trim().toLowerCase() !== singularName.trim().toLowerCase()) {
        // here we did detect a singular form. Check to see if it is DIFFERENT from
        // the provided value. Because we're supposed to be provided a singular to this
        // function if we are given a plural - like Customers - we want to just throw it back
        // but if we were passed a true singular, then we keep on going
        return AdjustCasing(singularName, options);
    }

    // The irregular map stores lowercase values. Restore the tail's case so
    // "Person" becomes "People" and "PERSON" becomes "PEOPLE".
    const irregularPlural = GetIrregularPlural(singularName);
    if (irregularPlural) {
        return AdjustCasing(matchTailCase(singularName, irregularPlural), options);
    }

    // Handle common pluralization rules
    if (singularName.endsWith('y') && singularName.length > 1) {
        const secondLastChar = singularName[singularName.length - 2].toLowerCase();
        if ('aeiou'.includes(secondLastChar)) {
            // Ends with a vowel + y, just add 's'
            return AdjustCasing(singularName + 's', options);
        } else {
            // Ends with a consonant + y, replace 'y' with 'ies'
            return AdjustCasing(singularName.slice(0, -1) + 'ies', options);
        }
    }

    if (/(s|ch|sh|x|z)$/.test(singularName)) {
        // Ends with 's', 'ch', 'sh', 'x', or 'z', add 'es'
        return AdjustCasing(singularName + 'es', options);
    }

    // Default case: Add 's' to the singular name
    return AdjustCasing(singularName + 's', options);
}

/** @deprecated Use {@link GeneratePluralName}. */
export function generatePluralName(singularName: string, options? : { capitalizeFirstLetterOnly?: boolean, capitalizeEntireWord?: boolean }): string {
  return GeneratePluralName(singularName, options);
}

/**
 * Utility method that will adjust the casing of a word based on the options provided. The options object can have two properties:
 * * capitalizeFirstLetterOnly: If true, only the first letter of the word will be capitalized, and the rest will be lower case.
 * * capitalizeEntireWord: If true, the entire word will be capitalized.
 * @param word 
 * @param options 
 * @returns 
 */
export function AdjustCasing(word: string, options?: { 
    capitalizeFirstLetterOnly?: boolean, 
    capitalizeEntireWord?: boolean
    forceRestOfWordLowerCase?: boolean }): string {
    if (word && word.length > 0 && options) {
        if (options.capitalizeEntireWord) {
            return word.toUpperCase();
        }
        else if (options.capitalizeFirstLetterOnly) {   
            if (options.forceRestOfWordLowerCase) {
                // make the first character upper case and rest lower case
                return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
            }
            else {
                // make the first character upper case and leave the rest as is
                return word.charAt(0).toUpperCase() + word.slice(1);
            }
        }
        else {
            // no changes requested, do nothing
            return word;
        }
    }
    else {
        return word; //return whatever it is, blank string, null, or undefined, but no changes
    }
}

/** @deprecated Use {@link AdjustCasing}. */
export function adjustCasing(word: string, options?: { 
    capitalizeFirstLetterOnly?: boolean, 
    capitalizeEntireWord?: boolean
    forceRestOfWordLowerCase?: boolean }): string {
  return AdjustCasing(word, options);
}



/**
 * Removes trailing characters from a string if they match the specified substring.
 *
 * @param s - The input string from which trailing characters should be stripped.
 * @param charsToStrip - The substring to remove if it appears at the end of the input string.
 * @param skipIfExactMatch - If `true`, does not strip the trailing characters when the string is exactly equal to `charsToStrip`.
 * @returns The modified string with trailing characters stripped, or the original string if no match is found.
 *
 * @example
 * ```typescript
 * stripTrailingChars("example.txt", ".txt", false); // "example"
 * stripTrailingChars("example.txt", ".txt", true);  // "example"
 * stripTrailingChars("file.txt", "txt", false);     // "file.txt" (no match)
 * stripTrailingChars(".txt", ".txt", true);         // ".txt" (exact match, not stripped)
 * ```
 */
export function StripTrailingChars(s: string, charsToStrip: string, skipIfExactMatch: boolean): string {
    if (!s || !charsToStrip) {
        // Return the original string if either input is empty
        return s;
    }

    const shouldStrip =
        s.endsWith(charsToStrip) &&
        (!skipIfExactMatch || s !== charsToStrip);

    if (shouldStrip) {
        return s.substring(0, s.length - charsToStrip.length);
    }

    return s;
}

/** @deprecated Use {@link StripTrailingChars}. */
export function stripTrailingChars(s: string, charsToStrip: string, skipIfExactMatch: boolean): string {
  return StripTrailingChars(s, charsToStrip, skipIfExactMatch);
}

/**
 * Removes every trailing `/` from a string, typically a base URL before a path is joined onto it.
 *
 * Linear in the length of the input. The regex `/\/+$/` is not: on a string holding many slashes that
 * are NOT at the end, it backtracks quadratically, which makes it a denial-of-service vector on any
 * caller-supplied URL.
 *
 * @example
 * ```typescript
 * TrimTrailingSlashes('http://localhost:4000///'); // 'http://localhost:4000'
 * TrimTrailingSlashes('/');                        // ''
 * ```
 */
export function TrimTrailingSlashes(s: string): string {
    return TrimTrailingChars(s, '/');
}

/**
 * Removes every trailing character that appears in `chars`, the linear-time replacement for an
 * end-anchored run such as `/=+$/`, `/ +$/` or `/[-_]+$/`.
 *
 * Those regexes backtrack quadratically on a string holding many of the characters that are NOT
 * at the end: the engine retries the run from each one. This walks back from the end once.
 *
 * @param s - The string to trim.
 * @param chars - Every character to strip; `'='` strips `=` only, `'-_'` strips both.
 *
 * @example
 * ```typescript
 * TrimTrailingChars('abc===', '=');   // 'abc'
 * TrimTrailingChars('a-b-_-', '-_');  // 'a-b'
 * ```
 */
export function TrimTrailingChars(s: string, chars: string): string {
    let end = s.length;
    while (end > 0 && chars.includes(s[end - 1])) {
        end--;
    }
    return end === s.length ? s : s.substring(0, end);
}

/**
 * Removes every leading character that appears in `chars`. The start-anchored counterpart of
 * {@link TrimTrailingChars}.
 *
 * @example
 * ```typescript
 * TrimLeadingChars('//a/b', '/'); // 'a/b'
 * ```
 */
export function TrimLeadingChars(s: string, chars: string): string {
    let start = 0;
    while (start < s.length && chars.includes(s[start])) {
        start++;
    }
    return start === 0 ? s : s.substring(start);
}

/**
 * Removes every leading and trailing character that appears in `chars`, the linear-time
 * replacement for `/^x+|x+$/g`.
 *
 * @example
 * ```typescript
 * TrimChars('//a/b//', '/');  // 'a/b'
 * TrimChars('--a-b--', '-');  // 'a-b'
 * ```
 */
export function TrimChars(s: string, chars: string): string {
    return TrimTrailingChars(TrimLeadingChars(s, chars), chars);
}

/**
 * Whether a string has the loose `local@domain.tld` shape: no whitespace, exactly one `@`, a
 * non-empty local part, and a domain with a `.` that is neither its first nor its last character.
 * Not RFC validation.
 *
 * Accepts exactly what `/^[^\s@]+@[^\s@]+\.[^\s@]+$/` accepts, but checks by index: that regex's
 * overlapping classes make a crafted value cost quadratic time.
 *
 * @example
 * ```typescript
 * IsEmailShaped('a@b.co');   // true
 * IsEmailShaped('a@b.');     // false
 * IsEmailShaped('a b@c.co'); // false
 * ```
 */
export function IsEmailShaped(value: string): boolean {
    if (/\s/.test(value)) return false;
    const at = value.indexOf('@');
    if (at <= 0 || value.indexOf('@', at + 1) !== -1) return false;
    const domain = value.substring(at + 1);
    const dot = domain.indexOf('.', 1);
    return dot > 0 && dot < domain.length - 1;
}

/**
 * Prepares a caller-supplied string for a log line: caps its length, then strips every CR and LF
 * so the value cannot start a forged log entry.
 *
 * @param value - The string to log.
 * @param maxLength - Characters kept before the value is cut off. Default 10,000.
 * @returns The value on one line, with `…[truncated]` appended when it was cut off.
 *
 * @example
 * ```typescript
 * SanitizeForLog('bob\n[ERROR] forged'); // 'bob[ERROR] forged'
 * ```
 */
export function SanitizeForLog(value: string, maxLength: number = 10_000): string {
    const capped = value.length > maxLength ? `${value.substring(0, maxLength)}…[truncated]` : value;
    return capped.replace(/[\r\n]/g, '');
}


/**
 * Recursively removes all spaces from a given string.
 *
 * @param s - The input string from which to remove all spaces.
 * @returns A new string with all spaces removed.
 *
 * @example
 * ```typescript
 * replaceAllSpaces("Hello World");       // "HelloWorld"
 * replaceAllSpaces("  Leading spaces"); // "Leadingspaces"
 * replaceAllSpaces("Trailing spaces  "); // "Trailingspaces"
 * replaceAllSpaces("NoSpacesHere");     // "NoSpacesHere"
 * replaceAllSpaces("");                 // ""
 * ```
 */
export function ReplaceAllSpaces(s: string): string {
    if (!s) {
        // Handle null, undefined, or empty string cases
        return s;
    }

    if (s.includes(' ')) {
        // Recursive case: Replace a single space and call the function again
        return ReplaceAllSpaces(s.replace(' ', ''));
    }

    // Base case: No spaces left to replace
    return s;
}

/** @deprecated Use {@link ReplaceAllSpaces}. */
export function replaceAllSpaces(s: string): string {
  return ReplaceAllSpaces(s);
}
 

/**
 * Generates a version 4 UUID (Universally Unique Identifier) using the uuid library.
 * @returns the generated UUID as a string.
 */
export function Uuidv4(): string {
    return v4();
}

/** @deprecated Use {@link Uuidv4}. */
export function uuidv4(): string {
  return Uuidv4();
}


/**
 * Compares two strings line by line and logs the differences to the console.
 * This function is useful for debugging purposes to identify discrepancies between two text inputs.
 * It will print the total number of lines in each string, and for each line that differs,
 * it will log the line number, the content of each line, and the first character difference
 * along with its position and character codes.
 * @param str1 
 * @param str2 
 * @returns An array of strings representing the differences found between the two input strings. If array is empty, it means no differences were found.
 */
export function CompareStringsByLine(str1: string, str2: string, logToConsole: boolean = true): string[] {
    const lines1 = str1.split('\n');
    const lines2 = str2.split('\n');
    const maxLines = Math.max(lines1.length, lines2.length);
    const returnArray: string[] = [];
    function emit (message: string) {
        if (logToConsole) {
            console.log(message);
        }
        returnArray.push(message);
    }

    if (lines1.length !== lines2.length) {
        emit(`Total lines: ${lines1.length} vs ${lines2.length}`);
    }

    for (let i = 0; i < maxLines; i++) {
        const line1 = lines1[i] || '';
        const line2 = lines2[i] || '';

        if (line1 !== line2) {
            emit(`\n🔴 Difference at line ${i + 1}:`);
            emit(`Line 1: "${line1}"`);
            emit(`Line 2: "${line2}"`);

            // Find exact character difference within the line
            for (let j = 0; j < Math.max(line1.length, line2.length); j++) {
                if (line1[j] !== line2[j]) {
                    emit(`  First diff at column ${j + 1}:`);
                    emit(`  Char 1: "${line1[j]}" (code: ${line1.charCodeAt(j) || 'undefined'})`);
                    emit(`  Char 2: "${line2[j]}" (code: ${line2.charCodeAt(j) || 'undefined'})`);
                    emit(`  Context: "${line1.substring(Math.max(0, j - 10), j + 10)}"`);
                    break;
                }
            }

            // Show first few differences only to avoid spam
            if (i > 5) {
                emit(`\n... and ${maxLines - i - 1} more lines with differences`);
                break;
            }
        }
    }
    return returnArray;
}

/** @deprecated Use {@link CompareStringsByLine}. */
export function compareStringsByLine(str1: string, str2: string, logToConsole: boolean = true): string[] {
  return CompareStringsByLine(str1, str2, logToConsole);
}







 
/**
 * Options for the ParseJSONRecursive function
 */
export interface ParseJSONOptions {
  /** Maximum recursion depth to prevent infinite loops (default: 100) */
  maxDepth?: number;
  /** If true, extracts embedded JSON from strings and places it in a separate key with '_' suffix (default: false) */
  extractInlineJson?: boolean;
  /** If true, enables debug logging to console (default: false) */
  debug?: boolean;
}

/**
 * Internal options for the ParseJSONRecursive function
 * This interface extends the public options with internal tracking fields
 */
interface InternalParseJSONOptions {
  /** Public options */
  options: ParseJSONOptions;
  /** Current depth level (used for recursion tracking) */
  currentDepth: number;
  /** Set to track objects we've already processed to prevent circular references */
  processedObjects: WeakSet<object>;
  /** Set to track JSON strings we've already parsed to prevent infinite loops */
  processedStrings: Set<string>;
  /** Current path for debugging */
  currentPath: string;
}

/**
 * Recursively parse JSON strings within an object/array structure.
 * This function will traverse through objects and arrays, attempting to parse
 * any string values as JSON. If parsing succeeds, it continues recursively.
 * This is particularly useful for handling deeply nested JSON structures
 * where JSON is stored as strings within other JSON objects.
 * 
 * The function makes no assumptions about property names - it will attempt
 * to parse any string value it encounters, regardless of the key name.
 * 
 * @param obj The object to process
 * @param options Configuration options for parsing
 * @returns The object with all JSON strings parsed
 * 
 * @example
 * const input = {
 *   data: '{"nested": "{\\"deeply\\": \\"nested\\"}"}',
 *   payload: '{"foo": "bar"}',
 *   someOtherProp: '["a", "b", "c"]'
 * };
 * const output = ParseJSONRecursive(input);
 * // Returns: { 
 * //   data: { nested: { deeply: "nested" } },
 * //   payload: { foo: "bar" },
 * //   someOtherProp: ["a", "b", "c"]
 * // }
 * 
 * @example with options
 * const input = {
 *   content: 'Action results:\n[{"action": "test"}]'
 * };
 * const output = ParseJSONRecursive(input, { extractInlineJson: true, maxDepth: 50 });
 * // Returns: {
 * //   content: "Action results:",
 * //   content_: [{ action: "test" }]
 * // }
 */ 
export function ParseJSONRecursive(obj: any, options: ParseJSONOptions = {}): any {
  // Set default options with more conservative depth limit for performance
  const opts: Required<ParseJSONOptions> = {
    maxDepth: options.maxDepth ?? 100,
    extractInlineJson: options.extractInlineJson ?? false,
    debug: options.debug ?? false
  };

  // Start recursive parsing with depth 0
  return parseJSONRecursiveWithDepth(obj, opts, 0, 'root');
}

function parseJSONRecursiveWithDepth(obj: any, options: Required<ParseJSONOptions>, depth: number, path: string): any {
  // Check depth limit
  if (depth >= options.maxDepth) {
    if (options.debug) {
      console.warn(`[ParseJSONRecursive] Maximum depth of ${options.maxDepth} reached at path: ${path}`);
    }
    return obj;
  }

  // Handle null/undefined
  if (obj === null || obj === undefined) {
    return obj;
  }

  // Handle non-objects
  if (typeof obj !== 'object') {
    return obj;
  }

  // Use recursiveReplaceKey which handles all types
  return recursiveReplaceKey(obj, options, depth, path);
}

function recursiveReplaceKey(value: any, options: Required<ParseJSONOptions>, depth: number, path: string): any {
  if (options.debug) {
    console.log(`[ParseJSONRecursive] Depth: ${depth}, Path: ${path}, Type: ${typeof value}${Array.isArray(value) ? ' (array)' : ''}`);
  }

  if (typeof value === 'string') {
    return recursiveReplaceString(value, options, depth, path);
  }
  else if (Array.isArray(value)) {
    // Create a new array instead of modifying the original
    const newArray = new Array(value.length);
    for (let i = 0; i < value.length; i++) {
      newArray[i] = recursiveReplaceKey(value[i], options, depth + 1, `${path}[${i}]`);
    }
    return newArray;
  }
  else if (typeof value === 'object' && value !== null) {
    // Create a new object instead of modifying the original
    const result: any = {};
    const keys = Object.keys(value);
    
    for (const key of keys) {
      if (options.debug) {
        console.log(`[ParseJSONRecursive] Processing key: ${key} at path: ${path}.${key}`);
      }
      result[key] = recursiveReplaceKey(value[key], options, depth + 1, `${path}.${key}`);
    }
    return result;
  }
  else {
    return value; // return as-is for non-string, non-array, and non-object types
  }
}

/**
 * Escape HTML entities in a string to prevent Cross-Site Scripting (XSS) attacks.
 * This is particularly important when rendering un-sanitized user input via mechanisms
 * like Angular's `[innerHTML]`.
 *
 * @param text - The string to escape.
 * @returns The escaped HTML string.
 */
export function EscapeHTML(text: string): string {
  if (!text) return text;
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

/**
 * Safely escapes a string literal for use inside single-quoted SQL statements, clauses, or `ExtraFilter` predicates.
 *
 * Replaces each single quote with doubled single quotes (`''`) per ANSI SQL standard — the escaping
 * mechanism supported by both SQL Server and PostgreSQL — and removes null bytes (`\0`), which cannot
 * appear in any legitimate value and invite parser-level surprises when left in a predicate.
 *
 * **This escapes string literals and nothing else.** Three cases it does NOT cover:
 *
 * - **`LIKE` patterns** — `%`, `_` and `[` remain live wildcards after quote doubling, so a user
 *   searching for `%` still matches every row. A LIKE value must additionally escape those
 *   metacharacters and pair the clause with `ESCAPE '\'`. See `escapeLikeValue()` in
 *   `@memberjunction/core` (`generic/runQuerySQLFilterImplementations.ts`) or
 *   `GenericDatabaseProvider.escapeLikeTerm()`.
 * - **Identifier names** (table/column/schema) — those require bracket or double-quote quoting, and
 *   are handled by SchemaEngine's `ValidateIdentifier()`.
 * - **Values that must not be missing** — `null`/`undefined` map to `''`, so a predicate built from a
 *   missing value silently becomes `Field = ''` rather than throwing. Validate before interpolating
 *   when absence is a bug.
 *
 * @param value - The raw string value to escape. If null or undefined, returns empty string.
 * @returns Safely escaped string value (without surrounding quotes).
 *
 * @example
 * ```typescript
 * const filter = `Email = '${EscapeSQLString(userEmail)}'`;
 * ```
 */
export function EscapeSQLString(value: string | null | undefined): string {
  if (value == null) return '';
  const text = String(value);
  // Large IN filters often contain only IDs. Avoid two RegExp allocations per clean value.
  if (!text.includes('\0') && !text.includes("'")) return text;
  return text.replace(/\0/g, '').replace(/'/g, "''");
}

/**
 * The format a piece of text appears to be authored in, as classified by
 * {@link detectRichTextFormat}.
 */
export type RichTextFormat = 'markdown' | 'html' | 'plain';

/** Default number of leading characters {@link detectRichTextFormat} inspects. */
export const DEFAULT_RICH_TEXT_SCAN_LENGTH = 500;

/**
 * Structural / inline HTML tags that, when present in sufficient number, indicate real HTML
 * markup rather than an incidental angle bracket.
 */
const RICH_TEXT_HTML_TAG_REGEX =
    /<\/?(?:p|div|span|br|hr|h[1-6]|ul|ol|li|table|thead|tbody|tr|td|th|a|img|strong|em|b|i|u|blockquote|pre|code|section|article|header|footer|nav|figure|figcaption|small|sub|sup|mark|dl|dt|dd)\b[^>]*>/gi;

/** Markdown signals that are strong on their own (a single match is enough to classify). */
const STRONG_MARKDOWN_PATTERNS: readonly RegExp[] = [
    /^#{1,6}\s+\S/m,                 // ATX heading:  "# Title"
    /^```/m,                          // fenced code block
    /^~~~/m,                          // alternative fenced code block
    /\[[^\]]+\]\([^)]+\)/,            // link:  [text](url)
    /!\[[^\]]*\]\([^)]+\)/,           // image: ![alt](url)
    /^\s*\|.+\|\s*$[\r\n]+^\s*\|?[\s:]*-{2,}/m, // table header + delimiter row
];

/** Weaker Markdown signals — need at least two distinct ones to classify as Markdown. */
const WEAK_MARKDOWN_PATTERNS: readonly RegExp[] = [
    /^\s*[-*+]\s+\S/m,                // unordered list item
    /^\s*\d+\.\s+\S/m,                // ordered list item
    /\*\*[^*\s][^*]*\*\*/,            // **bold**
    /(?:^|\s)__[^_\s][^_]*__(?:\s|$)/,// __bold__
    /(?:^|\s)`[^`\s][^`]*`/,          // `inline code`
    /^>\s+\S/m,                       // > blockquote
    /^\s*([-*_])(?:\s*\1){2,}\s*$/m,  // thematic break: ---, ***, ___
];

/**
 * Lightweight, dependency-free detection of the likely format of a string — Markdown, HTML,
 * or plain text. Useful for deciding how to render free-text content (e.g. a long entity
 * field) without requiring callers to declare the format up front.
 *
 * The detection is intentionally **conservative**: it requires reasonably strong signals
 * before classifying content as Markdown or HTML, so ordinary prose (which may contain the
 * odd `<` or `*`) stays `'plain'`. Markdown is treated as the safe **superset** — content
 * showing Markdown signals is classified `'markdown'` even when it also contains inline HTML,
 * because Markdown renderers handle embedded HTML.
 *
 * Only the leading `maxScanLength` characters are inspected — format signals, when present,
 * appear early, so a small window keeps the regex work cheap on large values and slower
 * machines. If nothing matches within that window, the content is assumed `'plain'`.
 *
 * NOTE: this classifies; it does NOT sanitize. Anything rendered as HTML must still be passed
 * through an HTML sanitizer (e.g. Angular's `[innerHTML]` binding, which sanitizes in HTML
 * context) before being injected into the DOM.
 *
 * @param value - The text to classify (null/undefined/blank → `'plain'`).
 * @param maxScanLength - Leading characters to inspect. Defaults to {@link DEFAULT_RICH_TEXT_SCAN_LENGTH} (500).
 * @returns `'markdown'`, `'html'`, or `'plain'`.
 */
export function DetectRichTextFormat(
    value: string | null | undefined,
    maxScanLength: number = DEFAULT_RICH_TEXT_SCAN_LENGTH
): RichTextFormat {
    if (!value) return 'plain';

    const limit = maxScanLength > 0 ? maxScanLength : DEFAULT_RICH_TEXT_SCAN_LENGTH;
    const sample = value.length > limit ? value.slice(0, limit) : value;
    if (sample.trim().length === 0) return 'plain';

    // Markdown wins when present — its renderer also handles embedded HTML.
    if (hasMarkdownSignals(sample)) return 'markdown';

    // Otherwise, treat as HTML only when there are at least two real tags.
    if (countHtmlTags(sample) >= 2) return 'html';

    return 'plain';
}

/** @deprecated Use {@link DetectRichTextFormat}. */
export function detectRichTextFormat(
    value: string | null | undefined,
    maxScanLength: number = DEFAULT_RICH_TEXT_SCAN_LENGTH
): RichTextFormat {
  return DetectRichTextFormat(value, maxScanLength);
}

/** True when the sample shows a strong Markdown signal, or two or more weak signals. */
function hasMarkdownSignals(sample: string): boolean {
    if (STRONG_MARKDOWN_PATTERNS.some((re) => re.test(sample))) return true;

    let weak = 0;
    for (const re of WEAK_MARKDOWN_PATTERNS) {
        if (re.test(sample)) {
            weak++;
            if (weak >= 2) return true;
        }
    }
    return false;
}

/** Count HTML-like tag matches (capped — we only care whether there are at least two). */
function countHtmlTags(sample: string): number {
    RICH_TEXT_HTML_TAG_REGEX.lastIndex = 0;
    let count = 0;
    while (RICH_TEXT_HTML_TAG_REGEX.exec(sample) !== null) {
        count++;
        if (count >= 2) break;
    }
    return count;
}

/**
 * Build an HTML-safe string with every case-insensitive occurrence of `query` inside
 * `text` wrapped in the supplied `<mark>` tag. Designed for search-result UIs whose
 * output is bound to Angular's `[innerHTML]` (or any equivalent that trusts raw HTML).
 *
 * SECURITY: The result IS raw HTML. Each text segment (before / match / after) is
 * HTML-escaped *individually* before concatenation. Callers must pass plain text,
 * not pre-escaped HTML — escaping the input up-front would corrupt entity codes
 * when the search term overlaps an entity (e.g. searching "amp" inside `&amp;`)
 * and is the exact failure mode this helper is built to prevent.
 *
 * Behavior notes:
 *  - Case-insensitive match; original casing of `text` is preserved in the output.
 *  - All occurrences are highlighted (matches the behavior of a `/.../gi` regex).
 *  - `query` is treated as a literal string — no regex semantics, so search terms
 *    like `.` or `$10` work as users expect.
 *  - Empty/falsy `query` returns `EscapeHTML(text)` so the result is always
 *    `[innerHTML]`-safe.
 *
 * @param text - The plain text to search and render.
 * @param query - The substring to highlight (literal match, case-insensitive).
 * @param markClass - Optional CSS class to apply to the `<mark>` element.
 * @returns An HTML string safe for `[innerHTML]` binding.
 */
export function HighlightSearchMatches(text: string, query: string, markClass?: string): string {
  if (!text) return text;
  const trimmed = query?.trim() ?? '';
  if (!trimmed) return EscapeHTML(text);

  const queryLower = trimmed.toLowerCase();
  const queryLen = trimmed.length;
  const textLower = text.toLowerCase();

  let cursor = 0;
  let result = '';
  let matchIndex = textLower.indexOf(queryLower, cursor);

  if (matchIndex === -1) return EscapeHTML(text);

  const openTag = markClass ? `<mark class="${EscapeHTML(markClass)}">` : '<mark>';

  while (matchIndex !== -1) {
    const before = text.substring(cursor, matchIndex);
    const match = text.substring(matchIndex, matchIndex + queryLen);
    result += `${EscapeHTML(before)}${openTag}${EscapeHTML(match)}</mark>`;
    cursor = matchIndex + queryLen;
    matchIndex = textLower.indexOf(queryLower, cursor);
  }

  result += EscapeHTML(text.substring(cursor));
  return result;
}

/**
 * Checks if two dates differ only by a timezone-like shift.
 * Returns true if the difference is EXACTLY a whole number of hours
 * (no variance in minutes/seconds/milliseconds) and within 23 hours.
 * This helps detect timezone interpretation issues with datetime/datetime2 fields
 * that don't store timezone information.
 *
 * @param date1 - The first date to compare
 * @param date2 - The second date to compare
 * @returns true if the dates differ only by a whole-hour timezone shift (1-23 hours)
 *
 * @example
 * // 6-hour timezone shift - returns true
 * IsOnlyTimezoneShift(new Date('2025-12-25T10:30:45.123Z'), new Date('2025-12-25T16:30:45.123Z'));
 *
 * @example
 * // Different by 1ms - returns false (real change)
 * IsOnlyTimezoneShift(new Date('2025-12-25T10:30:45.123Z'), new Date('2025-12-25T16:30:45.124Z'));
 */
export function IsOnlyTimezoneShift(date1: Date, date2: Date): boolean {
  const diffMs = Math.abs(date1.getTime() - date2.getTime());

  // Check if difference is exactly a whole number of hours
  const msPerHour = 1000 * 60 * 60;
  const isExactHours = diffMs % msPerHour === 0;

  if (!isExactHours) return false;

  // Check if within reasonable timezone range (1-23 hours)
  const hoursDiff = diffMs / msPerHour;
  return hoursDiff >= 1 && hoursDiff <= 23;
}

function recursiveReplaceString(str: string, options: Required<ParseJSONOptions>, depth: number, path: string): any {
  if (options.debug) {
    console.log(`[ParseJSONRecursive] String preview: ${str.substring(0, 100)}${str.length > 100 ? '...' : ''}`);
  }

  // PERFORMANCE OPTIMIZATION: Early exit for non-JSON strings
  // Check if the first non-whitespace character is { or [ - if not, it's definitely not JSON
  const trimmed = str.trim();
  if (trimmed.length === 0 || (trimmed[0] !== '{' && trimmed[0] !== '[' && trimmed[0] !== '"')) {
    // Not JSON-like, skip expensive JSON.parse() attempt unless extractInlineJson is enabled
    if (!options.extractInlineJson) {
      return str;
    }
    // With extractInlineJson, we still need to check for embedded JSON, but skip the initial parse
  } else {
    // Looks JSON-like, attempt to parse
    try {
      const parsed = JSON.parse(str);
      
      // Check if parsing returned the same value (e.g., JSON.parse('"user"') === "user")
      if (parsed === str) {
        if (options.debug) {
          console.log(`[ParseJSONRecursive] JSON.parse returned same value at path: ${path}, stopping`);
        }
        return str;
      }

      if (parsed && typeof parsed === 'object') {
        if (options.debug) {
          console.log(`[ParseJSONRecursive] Successfully parsed JSON at path: ${path}`);
        }
        return parseJSONRecursiveWithDepth(parsed, options, depth + 1, `${path}[parsed-json]`);
      } else {
        return parsed; // Keep simple values as-is
      }
    } catch (e) {
      // JSON.parse failed, continue to inline extraction if enabled
    }
  }

  // Handle extractInlineJson or return original string
  if (options?.extractInlineJson) {
      // Look for JSON patterns within the string
      // First try ```json blocks
      const codeBlock = FindJsonFence(str);
      if (codeBlock) {
        try {
          const parsedJson = JSON.parse(codeBlock.Body);
          return {
            text: str.replace(codeBlock.Whole, '').trim(),
            json: parseJSONRecursiveWithDepth(parsedJson, options, depth + 1, `${path}[embedded-json]`)
          };
        } catch (e) {
          // If parsing fails, continue
        }
      }

      // Simple approach: find first { or [ and try to parse from there
      const jsonStartIndex = str.search(/[{\[]/);
      if (jsonStartIndex !== -1) {
        // Try to parse from the JSON start to the end of string
        const possibleJson = str.substring(jsonStartIndex);
        try {
          const parsedJson = JSON.parse(possibleJson);
          const textBefore = str.substring(0, jsonStartIndex).trim();
          return {
            text: textBefore || undefined,
            json: parseJSONRecursiveWithDepth(parsedJson, options, depth + 1, `${path}[embedded-json]`)
          };
        } catch (e) {
          // JSON.parse failed, the string doesn't contain valid JSON
        }
      }
  }
  
  // If we get here, return the original string
  return str;
}


/**
 * Epoch milliseconds for a value that may be a Date, an ISO/parseable string, a numeric
 * timestamp, or absent. Returns 0 for null/undefined/unparseable input so it is safe to use
 * directly in a sort comparator.
 *
 * Framework date fields such as `__mj_CreatedAt` are typed as `Date` but can hold a raw string
 * at runtime when rows arrive from a serialized source (cache payloads, wire JSON) rather than
 * through BaseEntity's coercing accessors. Optional chaining does not protect a `.getTime()`
 * call in that case — `"…"?.getTime` is `undefined`, and calling it throws.
 */
export function ToEpochMs(value: Date | string | number | null | undefined): number {
    if (value == null) return 0;
    const ms = value instanceof Date ? value.getTime() : new Date(value).getTime();
    return Number.isNaN(ms) ? 0 : ms;
}

/**
 * Compares two values for equality, including cross-representation `Date` comparisons
 * where one or both values may be `Date` instances, ISO date strings, or numeric epoch
 * timestamps (e.g., comparing in-memory entity field values before and after database or
 * JSON wire serialization).
 *
 * Returns `true` when:
 * - `a === b` (strict identity for primitives and references)
 * - Both `a` and `b` are `Date` instances with identical `.getTime()` epoch milliseconds
 * - One side is a `Date` and the other is a `string` or `number` that parses to the same
 *   epoch milliseconds as the `Date`
 *
 * @param a - First value to compare
 * @param b - Second value to compare
 * @returns `true` if the values are equal, `false` otherwise
 *
 * @example
 * ```typescript
 * ValuesEqual(42, 42); // true
 * ValuesEqual(new Date('2026-08-01T00:00:00.000Z'), new Date('2026-08-01T00:00:00.000Z')); // true
 * ValuesEqual(new Date('2026-08-01T00:00:00.000Z'), '2026-08-01T00:00:00.000Z'); // true
 * ValuesEqual('a', 'b'); // false
 * ```
 */
export function ValuesEqual(a: unknown, b: unknown): boolean {
    if (a === b) return true;
    if (a instanceof Date && b instanceof Date) {
        return a.getTime() === b.getTime();
    }
    if (a instanceof Date && (typeof b === 'string' || typeof b === 'number')) {
        return a.getTime() === new Date(b).getTime();
    }
    if (b instanceof Date && (typeof a === 'string' || typeof a === 'number')) {
        return new Date(a).getTime() === b.getTime();
    }
    return false;
}

/**
 * Locale-independent total order on strings (UTF-16 code units). Use for every sort whose
 * result is EMITTED (generated code, SQL, file names, migration captures). Not for UI display —
 * users expect locale collation there. `localeCompare` without a locale argument follows the
 * process ICU default and is not reproducible across machines.
 */
export function OrdinalCompare(a: string | null | undefined, b: string | null | undefined): number {
    const sa = a ?? '';
    const sb = b ?? '';
    return sa < sb ? -1 : sa > sb ? 1 : 0;
}

/** @deprecated Use {@link OrdinalCompare}. */
export function ordinalCompare(a: string | null | undefined, b: string | null | undefined): number {
  return OrdinalCompare(a, b);
}

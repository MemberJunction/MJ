/**
 * @fileoverview Structured JSON helpers for page specs: safe parsing, type guards, and deep cloning
 * without ever widening to `any`/`unknown`.
 * @module @memberjunction/public-pages-core
 */
import type { PageJsonArray, PageJsonObject, PageJsonValue } from './types.js';

/** Outcome of {@link ParsePageJson}. */
export type ParsePageJsonResult = { Ok: true; Value: PageJsonValue } | { Ok: false; Error: string };

/** Keys that could pollute prototypes when a parsed object is later merged; always dropped. */
const FORBIDDEN_OBJECT_KEYS = new Set<string>(['__proto__', 'constructor', 'prototype']);

/**
 * Parses JSON text into a {@link PageJsonValue}. Never throws; prototype-polluting keys are dropped.
 */
export function ParsePageJson(text: string): ParsePageJsonResult {
    try {
        const parsed: PageJsonValue = JSON.parse(text, (key: string, value: PageJsonValue) =>
            FORBIDDEN_OBJECT_KEYS.has(key) ? undefined : value,
        );
        return { Ok: true, Value: parsed };
    } catch (error) {
        return { Ok: false, Error: error instanceof Error ? error.message : String(error) };
    }
}

/** True when the value is a plain JSON object (not an array, not null). */
export function IsPageJsonObject(value: PageJsonValue | undefined): value is PageJsonObject {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** True when the value is a JSON array. */
export function IsPageJsonArray(value: PageJsonValue | undefined): value is PageJsonArray {
    return Array.isArray(value);
}

/** Reads a string property, or `undefined` when absent or not a string. */
export function ReadJsonString(obj: PageJsonObject, key: string): string | undefined {
    const value = obj[key];
    return typeof value === 'string' ? value : undefined;
}

/** Reads a finite number property, or `undefined`. */
export function ReadJsonNumber(obj: PageJsonObject, key: string): number | undefined {
    const value = obj[key];
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** Reads a boolean property, or `undefined`. */
export function ReadJsonBoolean(obj: PageJsonObject, key: string): boolean | undefined {
    const value = obj[key];
    return typeof value === 'boolean' ? value : undefined;
}

/** Reads an array of JSON objects (non-object items are skipped). */
export function ReadJsonObjectArray(obj: PageJsonObject, key: string): PageJsonObject[] {
    const value = obj[key];
    if (!Array.isArray(value)) {
        return [];
    }
    return value.filter((item): item is PageJsonObject => IsPageJsonObject(item));
}

/** Deep-clones a JSON value (drops prototype-polluting keys). */
export function ClonePageJson<T extends PageJsonValue>(value: T): T {
    if (Array.isArray(value)) {
        return value.map((item) => ClonePageJson(item)) as T;
    }
    if (IsPageJsonObject(value)) {
        const out: PageJsonObject = {};
        for (const [key, item] of Object.entries(value)) {
            if (!FORBIDDEN_OBJECT_KEYS.has(key) && item !== undefined) {
                out[key] = ClonePageJson(item);
            }
        }
        return out as T;
    }
    return value;
}

/** Shallow-merges an override object onto a base object (override wins), dropping unsafe keys. */
export function MergePageJsonObjects(base: PageJsonObject, override: PageJsonObject): PageJsonObject {
    const merged: PageJsonObject = ClonePageJson(base);
    for (const [key, value] of Object.entries(override)) {
        if (!FORBIDDEN_OBJECT_KEYS.has(key) && value !== undefined) {
            merged[key] = ClonePageJson(value);
        }
    }
    return merged;
}

/** True when a key could pollute prototypes on merge. */
export function IsForbiddenJsonKey(key: string): boolean {
    return FORBIDDEN_OBJECT_KEYS.has(key);
}

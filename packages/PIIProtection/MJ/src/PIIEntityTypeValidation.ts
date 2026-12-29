/**
 * Shared validation and case-normalization helpers for `PIIEntityType` inputs across
 * Core Actions, `ScrubPIIStage`, and Feature Pipelines.
 *
 * Ensures callers (including AI agents invoking auto-activated PII skills) never silently
 * disable redaction by passing unrecognized shorthand names like `'SSN'` or `'EMAIL'` or
 * mismatched casing like `'us_ssn'`.
 */

import {
    type PIIEntityType,
    STAGE1_ENTITY_TYPES,
    STAGE2_SEMANTIC_ENTITY_TYPES,
} from '@memberjunction/pii-protection';

/** Complete ordered list of all built-in Stage-1 and Stage-2 `PIIEntityType` names. */
export const VALID_BUILT_IN_PII_ENTITY_TYPES: readonly PIIEntityType[] = [
    ...STAGE1_ENTITY_TYPES,
    ...STAGE2_SEMANTIC_ENTITY_TYPES,
];

const BUILT_IN_ENTITY_TYPE_SET: ReadonlySet<string> = new Set(VALID_BUILT_IN_PII_ENTITY_TYPES);
const CUSTOM_PREFIX = 'CUSTOM:';

/** Validation outcome for a list of raw entity-type strings. */
export interface PIIEntityTypeValidationResult {
    Valid: PIIEntityType[];
    Invalid: string[];
}

/**
 * Normalizes and validates a single raw entity-type string against built-in Stage-1/Stage-2 types,
 * `CUSTOM:<NAME>`, and any custom recognizer entity types registered on the active engine.
 *
 * Returns the canonical `PIIEntityType` when valid, or `null` when unrecognized.
 */
export function NormalizeAndValidatePIIEntityType(
    raw: string,
    registeredTypes?: ReadonlySet<string>
): PIIEntityType | null {
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
        return null;
    }

    // 1. Check registered custom recognizers first (case-insensitive, preserving exact registered casing)
    if (registeredTypes && registeredTypes.size > 0) {
        if (registeredTypes.has(trimmed)) {
            return trimmed as PIIEntityType;
        }
        const lower = trimmed.toLowerCase();
        for (const registered of registeredTypes) {
            if (registered.toLowerCase() === lower) {
                return registered as PIIEntityType;
            }
        }
    }

    // 2. Built-in Stage-1 & Stage-2 types (case-normalized to canonical UPPER_SNAKE_CASE)
    const upper = trimmed.toUpperCase();
    if (BUILT_IN_ENTITY_TYPE_SET.has(upper)) {
        return upper as PIIEntityType;
    }

    // 3. Extensible CUSTOM:<non-empty> namespace
    if (upper.startsWith(CUSTOM_PREFIX)) {
        const suffix = upper.slice(CUSTOM_PREFIX.length).trim();
        if (suffix.length > 0) {
            return `${CUSTOM_PREFIX}${suffix}` as PIIEntityType;
        }
        return null;
    }

    return null;
}

/**
 * Normalizes and validates an array of raw entity-type strings, deduplicating valid entries while
 * collecting every unrecognized entry in `Invalid`.
 */
export function NormalizeAndValidatePIIEntityTypes(
    rawValues: readonly string[],
    registeredTypes?: ReadonlySet<string>
): PIIEntityTypeValidationResult {
    const valid: PIIEntityType[] = [];
    const seenValid = new Set<string>();
    const invalid: string[] = [];

    for (const raw of rawValues) {
        if (typeof raw !== 'string') {
            invalid.push(String(raw));
            continue;
        }
        const normalized = NormalizeAndValidatePIIEntityType(raw, registeredTypes);
        if (normalized === null) {
            invalid.push(raw);
        } else if (!seenValid.has(normalized)) {
            seenValid.add(normalized);
            valid.push(normalized);
        }
    }

    return { Valid: valid, Invalid: invalid };
}

/** Formats a concise error message naming the invalid values and all valid built-in entity types. */
export function FormatInvalidPIIEntityTypesMessage(paramName: string, invalidValues: readonly string[]): string {
    return (
        `Invalid ${paramName} value(s): ${invalidValues.map((v) => `'${v}'`).join(', ')}. ` +
        `Expected built-in PIIEntityType names (${VALID_BUILT_IN_PII_ENTITY_TYPES.join(', ')}), ` +
        `'CUSTOM:<NAME>', or a registered custom recognizer type.`
    );
}

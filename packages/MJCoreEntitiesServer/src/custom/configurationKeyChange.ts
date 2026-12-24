/**
 * Whether a save changes one top-level key of a `Configuration` JSON column, for the server rules
 * that restrict who may write that key. Values are compared parsed, so reformatting is not a change.
 */
import { isDeepStrictEqual } from 'node:util';

/** `Unreadable` means the new value is not a JSON object, so the key cannot be checked. */
export type ConfigurationKeyChange = 'Unchanged' | 'Changed' | 'Unreadable';

type ParsedConfiguration = { Readable: true; Value: Record<string, unknown> } | { Readable: false };

function isJsonObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A blank or JSON `null` column is an empty configuration. */
function parseConfiguration(raw: string | null): ParsedConfiguration {
    if (!raw || raw.trim().length === 0) {
        return { Readable: true, Value: {} };
    }
    try {
        const parsed: unknown = JSON.parse(raw);
        if (parsed === null) {
            return { Readable: true, Value: {} };
        }
        return isJsonObject(parsed) ? { Readable: true, Value: parsed } : { Readable: false };
    } catch (error) {
        if (!(error instanceof SyntaxError)) {
            throw error;
        }
        return { Readable: false };
    }
}

/**
 * Compares `key` between the stored and the new raw column value. A stored value that cannot be
 * parsed counts as holding the key when its text names it, so it cannot be removed unnoticed.
 */
export function CompareConfigurationKey(stored: string | null, next: string | null, key: string): ConfigurationKeyChange {
    if ((stored ?? null) === (next ?? null)) {
        return 'Unchanged';
    }
    const after = parseConfiguration(next);
    if (!after.Readable) {
        return 'Unreadable';
    }
    const before = parseConfiguration(stored);
    if (!before.Readable) {
        const storedNamesKey = stored?.includes(`"${key}"`) ?? false;
        return storedNamesKey || key in after.Value ? 'Changed' : 'Unchanged';
    }
    return isDeepStrictEqual(before.Value[key], after.Value[key]) ? 'Unchanged' : 'Changed';
}

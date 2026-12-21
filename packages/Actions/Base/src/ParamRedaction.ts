import { BaseEntity } from '@memberjunction/core';
import { ActionParam } from './ActionEngine-Base';

/** The marker written in place of a secret value in an Action Execution Log. */
export const REDACTED_SECRET_VALUE = '[redacted]';

/**
 * Name endings that mark a value as a secret. Names are compared lower-case with every character
 * that is not a letter or digit removed, so `X-API-Key`, `api_key` and `ApiKey` all match `apikey`.
 * Names that only contain a token word (`NextPageToken`, `MaxTokens`) do not match.
 */
const SECRET_NAME_PATTERN = /(password|passwd|passphrase|secret|apikey|privatekey|accesstoken|refreshtoken|idtoken|authtoken|bearertoken|sessiontoken|authorization|authentication|webhookurl|cookie)$/;

/** Whole names that mark a value as a secret, such as the keys of an authentication object. */
const SECRET_EXACT_NAMES: ReadonlySet<string> = new Set(['token', 'bearer']);

/** True when a parameter or object key name marks its value as a secret. */
export function IsSecretParamName(name: string | null | undefined): boolean {
    if (!name) return false;
    const normalized = name.toLowerCase().replace(/[^a-z0-9]/g, '');
    return SECRET_EXACT_NAMES.has(normalized) || SECRET_NAME_PATTERN.test(normalized);
}

/**
 * The log form of action parameters: a secret-named parameter's value and the secret-named
 * top-level keys of a plain object value are replaced with {@link REDACTED_SECRET_VALUE}.
 * Used for logs only; the parameters the action runs with keep their values.
 */
export function MaskSecretParams(params: ActionParam[]): ActionParam[] {
    return params.map(p => {
        if (IsSecretParamName(p.Name)) {
            return { ...p, Value: p.Value === null || p.Value === undefined ? p.Value : REDACTED_SECRET_VALUE };
        }
        const masked = maskSecretKeys(p.Value);
        return masked === p.Value ? p : { ...p, Value: masked };
    });
}

/** The JSON an Action Execution Log stores for `params`, with secret values masked. */
export function SecretMaskedParamsToJSON(params: ActionParam[] | undefined | null): string {
    return JSON.stringify(params ? MaskSecretParams(params) : params);
}

/** A copy of a plain object with its secret-named top-level keys masked, or `value` itself when nothing matches. */
function maskSecretKeys(value: unknown): unknown {
    if (value === null || typeof value !== 'object' || Array.isArray(value) || value instanceof BaseEntity) {
        return value;
    }
    const entries = Object.entries(value as Record<string, unknown>);
    if (!entries.some(([k]) => IsSecretParamName(k))) {
        return value;
    }
    const masked: Record<string, unknown> = {};
    for (const [k, v] of entries) {
        masked[k] = IsSecretParamName(k) && v !== null && v !== undefined ? REDACTED_SECRET_VALUE : v;
    }
    return masked;
}

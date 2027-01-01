import { z } from 'zod';

const TRUTHY_LITERALS = new Set(['true', '1', 'yes', 'y', 'on']);
const FALSY_LITERALS = new Set(['false', '0', 'no', 'n', 'off']);

const ACCEPTED_LITERALS_MSG =
  "Expected a boolean or accepted literal ('true', 'false', '1', '0', 'yes', 'no', 'y', 'n', 'on', 'off').";

/**
 * Parses a configuration value strictly as a boolean without JavaScript truthiness coercion.
 *
 * - `undefined`, `null`, `""`, and whitespace-only strings return `undefined` so callers
 *   and Zod `.default(...)` schemas fall through to their configured default.
 * - Booleans pass through as-is.
 * - Numbers `1` and `0` map to `true` and `false`; any other number throws.
 * - Case-insensitive trimmed strings `'true' | '1' | 'yes' | 'y' | 'on'` map to `true`
 *   and `'false' | '0' | 'no' | 'n' | 'off'` map to `false`; any other string throws.
 */
export function ParseStrictBoolean(value: unknown, keyName?: string): boolean | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'number') {
    if (value === 1) return true;
    if (value === 0) return false;
    const prefix = keyName ? `Invalid boolean value for '${keyName}': ` : 'Invalid boolean value: ';
    throw new Error(`${prefix}${String(value)}. ${ACCEPTED_LITERALS_MSG}`);
  }
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === '') {
      return undefined;
    }
    if (TRUTHY_LITERALS.has(normalized)) {
      return true;
    }
    if (FALSY_LITERALS.has(normalized)) {
      return false;
    }
    const prefix = keyName ? `Invalid boolean value for '${keyName}': ` : 'Invalid boolean value: ';
    throw new Error(`${prefix}'${value}'. ${ACCEPTED_LITERALS_MSG}`);
  }
  const prefix = keyName ? `Invalid boolean value for '${keyName}': ` : 'Invalid boolean value: ';
  throw new Error(`${prefix}${typeof value}. ${ACCEPTED_LITERALS_MSG}`);
}

/**
 * Normalizes a raw input value for Zod strict-boolean validation.
 * Valid inputs normalize to `boolean | undefined`; invalid values pass through
 * unchanged so Zod emits a schema validation issue with the field path.
 */
function preprocessStrictBoolean(value: unknown): unknown {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'number') {
    if (value === 1) return true;
    if (value === 0) return false;
    return value;
  }
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === '') return undefined;
    if (TRUTHY_LITERALS.has(normalized)) return true;
    if (FALSY_LITERALS.has(normalized)) return false;
    return value;
  }
  return value;
}

/**
 * Zod schema for configuration booleans that rejects JavaScript truthiness coercion
 * (unlike `z.coerce.boolean()`, which coerces `"false"`, `"0"`, and `"N"` to `true`).
 *
 * Empty or whitespace-only strings normalize to `undefined` so the optional `defaultValue`
 * applies cleanly when environment variables are unset or blank.
 */
export function StrictBoolean(defaultValue: boolean): z.ZodEffects<z.ZodDefault<z.ZodBoolean>, boolean, unknown>;
export function StrictBoolean(): z.ZodEffects<z.ZodOptional<z.ZodBoolean>, boolean | undefined, unknown>;
export function StrictBoolean(defaultValue?: boolean) {
  const inner = defaultValue !== undefined
    ? z.boolean({ invalid_type_error: ACCEPTED_LITERALS_MSG }).default(defaultValue)
    : z.boolean({ invalid_type_error: ACCEPTED_LITERALS_MSG }).optional();
  return z.preprocess(preprocessStrictBoolean, inner);
}

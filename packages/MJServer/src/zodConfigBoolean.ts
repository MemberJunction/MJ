import { StrictBoolean } from '@memberjunction/config';

/**
 * Zod field accepting a boolean, string, or number config value and normalizing it to a boolean
 * using strict boolean parsing (rejecting JavaScript truthiness coercion of `"false"` / `"0"` / `"N"`).
 * Absent or empty-string values parse as `false`.
 */
export function ZodBooleanWithTransforms() {
  return StrictBoolean(false);
}

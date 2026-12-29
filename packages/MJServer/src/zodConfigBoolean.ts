import { z } from 'zod';

/**
 * Zod field accepting a boolean, string, or number config value and normalizing it to a boolean
 * (`'1'` / `'true'` (any case) / `1` / `true` → `true`; anything else → `false`). Absent values parse
 * as `false` unless the caller chains its own `.default(...)`.
 *
 * Lives outside `config.ts` so config-unit modules (and their tests) can build schemas with the exact
 * same coercion without importing `config.ts`'s full dependency graph.
 */
export function ZodBooleanWithTransforms() {
  return z
    .union([z.boolean(), z.string(), z.number()])
    .optional()
    .default(false)
    .transform((v) => {
      if (typeof v === 'string') {
        return v === '1' || v.toLowerCase() === 'true';
      }
      if (typeof v === 'number') {
        return v === 1;
      }
      return v === true;
    });
}

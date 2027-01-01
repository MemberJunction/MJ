import { z } from 'zod';
import { ZodBooleanWithTransforms as zodBooleanWithTransforms } from './zodConfigBoolean.js';

/** Default maximum serialized input body size in bytes for external operation surfaces (64 KiB). */
export const DEFAULT_EXTERNAL_OPS_MAX_INPUT_BYTES = 65_536; // ResourceGuard: 64 KiB external payload cap

function externalOpsEnabledDefault(): boolean {
    const raw = process.env.MJ_EXTERNAL_OPS_ENABLED?.trim().toLowerCase();
    return raw === 'true' || raw === '1';
}

function externalOpsAllowedOriginsDefault(): string[] {
    const raw = process.env.MJ_EXTERNAL_OPS_ALLOWED_ORIGINS?.trim();
    if (!raw) {
        return [];
    }
    return raw
        .split(',')
        .map((origin) => origin.trim())
        .filter((origin) => origin.length > 0);
}

/**
 * Configuration schema for the isolated external Remote Operations surfaces
 * (`/graphql/ops` and `/api/v1/ops/:opName`). Disabled by default (`enabled: false`).
 */
export const ExternalOpsSurfaceConfigSchema = z.object({
    enabled: z
        .union([z.boolean(), z.string(), z.number()])
        .optional()
        .default(externalOpsEnabledDefault)
        .transform((v) => {
            if (typeof v === 'string') return v === '1' || v.toLowerCase() === 'true';
            if (typeof v === 'number') return v === 1;
            return v === true;
        }),
    graphqlPath: z
        .string()
        .trim()
        .min(1)
        .optional()
        .default(() => process.env.MJ_EXTERNAL_OPS_GRAPHQL_PATH?.trim() || '/graphql/ops'),
    restPath: z
        .string()
        .trim()
        .min(1)
        .optional()
        .default(() => process.env.MJ_EXTERNAL_OPS_REST_PATH?.trim() || '/api/v1/ops'),
    defaultMaxInputBytes: z
        .number()
        .int()
        .positive()
        .optional()
        .default(DEFAULT_EXTERNAL_OPS_MAX_INPUT_BYTES),
    allowedOrigins: z
        .array(z.string().trim().min(1))
        .optional()
        .default(externalOpsAllowedOriginsDefault),
    enforceOriginCheck: z
        .union([z.boolean(), z.string(), z.number()])
        .optional()
        .default(true)
        .transform((v) => {
            if (typeof v === 'string') return v === '1' || v.toLowerCase() === 'true';
            if (typeof v === 'number') return v === 1;
            return v === true;
        }),
});

/** Validated configuration for the external Remote Operations surfaces. */
export type ExternalOpsSurfaceConfig = z.infer<typeof ExternalOpsSurfaceConfigSchema>;
void zodBooleanWithTransforms;

import { z } from 'zod';

/**
 * Supported native client platforms accepted by `GET /client-version-policy?platform=...`.
 */
export const SUPPORTED_CLIENT_PLATFORMS = ['ios', 'android', 'macos', 'windows', 'linux'] as const;

/** Native client platform identifier for client version policy checks. */
export type ClientVersionPlatform = (typeof SUPPORTED_CLIENT_PLATFORMS)[number];

/** Single client version policy rule (applicable globally, per-platform, or per-appSlug). */
export const ClientVersionPolicyRuleSchema = z.object({
  minSupportedVersion: z.string().trim().min(1).optional(),
  recommendedVersion: z.string().trim().min(1).optional(),
  updateUrl: z.string().trim().min(1).optional(),
  releaseNotesUrl: z.string().trim().min(1).optional(),
  message: z.string().trim().min(1).optional(),
  recommendedMessage: z.string().trim().min(1).optional(),
});

/** Type of a single client version policy rule. */
export type ClientVersionPolicyRule = z.infer<typeof ClientVersionPolicyRuleSchema>;

/** Per-app policy scope containing optional app default and per-platform overrides. */
export const ClientVersionPolicyScopeSchema = z.object({
  default: ClientVersionPolicyRuleSchema.optional(),
  platforms: z
    .object({
      ios: ClientVersionPolicyRuleSchema.optional(),
      android: ClientVersionPolicyRuleSchema.optional(),
      macos: ClientVersionPolicyRuleSchema.optional(),
      windows: ClientVersionPolicyRuleSchema.optional(),
      linux: ClientVersionPolicyRuleSchema.optional(),
    })
    .optional(),
});

/** Type of a scoped (global or per-app) policy block. */
export type ClientVersionPolicyScopeConfig = z.infer<typeof ClientVersionPolicyScopeSchema>;

/**
 * Top-level `clientVersionPolicy` configuration section for `mj.config.cjs`.
 *
 * All fields are optional so unconfigured deployments serve a safe non-forcing default.
 */
export const ClientVersionPolicyConfigSchema = ClientVersionPolicyScopeSchema.extend({
  apps: z.record(z.string(), ClientVersionPolicyScopeSchema).optional(),
});

/** Validated server configuration for `GET /client-version-policy`. */
export type ClientVersionPolicyConfig = z.infer<typeof ClientVersionPolicyConfigSchema>;

/**
 * Parses `MJ_CLIENT_VERSION_POLICY_JSON` and flat `MJ_CLIENT_*` environment variables into a
 * validated {@link ClientVersionPolicyConfig} overlay. Invalid JSON is safely ignored so a
 * malformed env var never blocks server boot or triggers false hard-updates.
 */
export function ParseClientVersionPolicyFromEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
): ClientVersionPolicyConfig {
  let base: ClientVersionPolicyConfig = {};
  const rawJson = env['MJ_CLIENT_VERSION_POLICY_JSON']?.trim();
  if (rawJson) {
    try {
      const parsed: unknown = JSON.parse(rawJson);
      const checked = ClientVersionPolicyConfigSchema.safeParse(parsed);
      if (checked.success) {
        base = checked.data;
      }
    } catch {
      // Fail-safe: ignore malformed env JSON so clients receive a non-forcing policy.
    }
  }

  const globalRule = readRuleFromFlatEnv(env, '');
  const platforms: Partial<Record<ClientVersionPlatform, ClientVersionPolicyRule>> = {
    ...(base.platforms ?? {}),
  };
  for (const platform of SUPPORTED_CLIENT_PLATFORMS) {
    const platformRule = readRuleFromFlatEnv(env, `_${platform.toUpperCase()}`);
    if (hasAnyRuleField(platformRule)) {
      platforms[platform] = {
        ...(platforms[platform] ?? {}),
        ...platformRule,
      };
    }
  }

  const mergedDefault: ClientVersionPolicyRule | undefined =
    base.default || hasAnyRuleField(globalRule)
      ? { ...(base.default ?? {}), ...globalRule }
      : undefined;

  return {
    ...(mergedDefault ? { default: mergedDefault } : {}),
    ...(Object.keys(platforms).length > 0 ? { platforms } : {}),
    ...(base.apps ? { apps: base.apps } : {}),
  };
}

function readTrimmedEnv(env: Readonly<Record<string, string | undefined>>, key: string): string | undefined {
  const value = env[key]?.trim();
  return value && value.length > 0 ? value : undefined;
}

function readRuleFromFlatEnv(
  env: Readonly<Record<string, string | undefined>>,
  suffix: string,
): ClientVersionPolicyRule {
  const minSupportedVersion = readTrimmedEnv(env, `MJ_CLIENT_MIN_VERSION${suffix}`);
  const recommendedVersion = readTrimmedEnv(env, `MJ_CLIENT_RECOMMENDED_VERSION${suffix}`);
  const updateUrl = readTrimmedEnv(env, `MJ_CLIENT_UPDATE_URL${suffix}`);
  const releaseNotesUrl = readTrimmedEnv(env, `MJ_CLIENT_RELEASE_NOTES_URL${suffix}`);
  const message = readTrimmedEnv(env, `MJ_CLIENT_UPDATE_MESSAGE${suffix}`);
  const recommendedMessage = readTrimmedEnv(env, `MJ_CLIENT_RECOMMENDED_MESSAGE${suffix}`);
  return {
    ...(minSupportedVersion ? { minSupportedVersion } : {}),
    ...(recommendedVersion ? { recommendedVersion } : {}),
    ...(updateUrl ? { updateUrl } : {}),
    ...(releaseNotesUrl ? { releaseNotesUrl } : {}),
    ...(message ? { message } : {}),
    ...(recommendedMessage ? { recommendedMessage } : {}),
  };
}

function hasAnyRuleField(rule: ClientVersionPolicyRule): boolean {
  return Boolean(
    rule.minSupportedVersion ||
      rule.recommendedVersion ||
      rule.updateUrl ||
      rule.releaseNotesUrl ||
      rule.message ||
      rule.recommendedMessage,
  );
}

import { z } from 'zod';
import { ParseBooleanEnv } from '@memberjunction/config';
import { ZodBooleanWithTransforms } from './zodConfigBoolean.js';

/**
 * Resolves the shipped default for `engagementBeacon.enabled` from the `MJ_ENGAGEMENT_BEACON_ENABLED`
 * env var. Kept out of `config.ts` so it is unit-testable without that module's dependency graph.
 *
 * The public engagement beacon (`/engagement/*`) is **on by default** — every request is still gated
 * fail-closed by an Active `MJ: Public Endpoints` row. An unset or blank variable leaves it on; anything
 * {@link ParseBooleanEnv} reads as false (`'false'`, `'0'`, `'no'`, `'off'`) turns it off. Blank is
 * treated as unset so an empty variable exported by a deployment script cannot silently disable it.
 *
 * @param rawEnvValue - the raw `process.env.MJ_ENGAGEMENT_BEACON_ENABLED` value
 * @returns whether the engagement beacon routes should be mounted by default
 */
export function EngagementBeaconEnabledDefault(rawEnvValue: string | undefined | null): boolean {
  return rawEnvValue?.trim() ? ParseBooleanEnv(rawEnvValue) : true;
}

/**
 * `engagementBeacon` config section: the public anonymous-visitor engagement beacon (`/engagement/events`,
 * `/beacon`, `/consent`, `/forget`). Every request is still gated fail-closed by an Active
 * `MJ: Public Endpoints` row (PublicEdgeGuard). An explicit `mj.config.cjs` value always wins over the
 * `MJ_ENGAGEMENT_BEACON_ENABLED` env default (a Zod `.default()` only fires when the key is absent).
 */
export const EngagementBeaconSchema = z.object({
  /** Master switch. When false, the `/engagement` routes are not mounted. Default true unless MJ_ENGAGEMENT_BEACON_ENABLED is set falsy. */
  enabled: ZodBooleanWithTransforms().default(() => EngagementBeaconEnabledDefault(process.env.MJ_ENGAGEMENT_BEACON_ENABLED)),
  /** Treat an undetectable edge jurisdiction (no trusted country header) as opt-in: no `mj_vid` minted, and no event persisted, without an explicit grant. Default true. */
  requireOptInWhenJurisdictionUnknown: ZodBooleanWithTransforms().default(true),
  /** `SameSite` attribute for the `mj_vid` cookie. Use 'None' for cross-site embeds ('None' always forces Secure). Default 'Lax'. */
  cookieSameSite: z.enum(['Lax', 'Strict', 'None']).optional().default('Lax'),
  /** Whether the `mj_vid` cookie carries the `Secure` attribute (forced true when cookieSameSite is 'None'). Default true. */
  secureCookies: ZodBooleanWithTransforms().default(true),
  /** Optional `Domain` attribute for the `mj_vid` cookie (e.g. `.example.com`). */
  cookieDomain: z.string().optional(),
  /**
   * Echo a newly minted `mj_vid` as `visitorKey` in beacon / consent JSON responses. Default false: the cookie is
   * HttpOnly, so exposing the same value to script is an explicit opt-in for cross-site deployments only.
   */
  returnVisitorKeyInResponse: ZodBooleanWithTransforms().default(false),
  /** Trust reverse-proxy forwarding and non-Cloudflare geo headers from 1 upstream proxy hop (default false, fail-closed). */
  trustProxyHeaders: ZodBooleanWithTransforms().default(false),
  /** Trust Cloudflare headers (`CF-Connecting-IP` and `CF-IPCountry`) when behind a trusted Cloudflare proxy (default false, fail-closed). */
  trustCloudflareHeaders: ZodBooleanWithTransforms().default(false),
  /** Optional explicit origin allowlist used for header-keyed cross-origin `OPTIONS` preflight negotiation on `/engagement/*`. */
  preflightAllowedOrigins: z.array(z.string()).optional(),
}).passthrough();

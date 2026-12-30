/**
 * Decides which email address of a signature-checked IdP token the user lookup may use.
 *
 * - A token whose `email_verified` or Entra ID `xms_edov` claim normalizes to false is always refused.
 * - A provider configured with `requireVerifiedEmail: true` requires a verified claim (`email_verified`
 *   or `xms_edov` normalizing to true, or an MJ magic-link token when claims are omitted), and only its
 *   `email` claim is used: `preferred_username`, `cognito:username` and similar fallbacks are ignored.
 */
import type { JwtPayload } from 'jsonwebtoken';
import { LogError, type AuthProviderConfig } from '@memberjunction/core';
import { AuthProviderFactory, type IAuthProvider } from '@memberjunction/auth-providers';
import { NormalizeEmailVerifiedClaim, ReadTokenEmailVerifiedStatus } from './inviteOnlyPolicy.js';
import { EmailsMatch, type LoginIdentityClaims } from './loginEmailResolution.js';
import { GetMagicLinkIssuer, MAGIC_LINK_PROVIDER_NAME } from './magicLink/magicLinkIssuerState.js';

export { NormalizeEmailVerifiedClaim, ReadTokenEmailVerifiedStatus };

/** Reserved JWT claim keys that are ONLY valid on tokens minted by MJ's own `magic-link` auth provider. */
export const RESERVED_MAGIC_LINK_CLAIM_KEYS: readonly string[] = [
  'mj_magic_link',
  'mj_anon',
  'mj_role',
  'mj_scopes',
  'mj_sid',
  'mj_widget_id',
  'mj_visitor_key',
];

function normalizeIssuerForCompare(issuer: string | undefined): string {
  if (!issuer) return '';
  let s = issuer.trim().toLowerCase();
  while (s.endsWith('/')) {
    s = s.slice(0, -1);
  }
  return s;
}

/** Returns true when `payload` carries any reserved MJ magic-link claim (`mj_magic_link`, `mj_anon`, `mj_role`, `mj_scopes`, etc.). */
export function HasReservedMagicLinkClaims(payload: JwtPayload | Record<string, unknown>): boolean {
  return RESERVED_MAGIC_LINK_CLAIM_KEYS.some((key) => payload[key] !== undefined && payload[key] !== null);
}

/**
 * Returns true ONLY when the verified token legitimately originated from MJ's `magic-link`
 * auth provider (`providerName === MAGIC_LINK_PROVIDER_NAME` and `payload.iss` matches the
 * registered magic-link issuer). Prevents any federated IdP (Auth0, WorkOS, Entra, Okta, etc.)
 * from forging `mj_magic_link`, `mj_anon`, `mj_role`, or `mj_scopes` claims.
 */
export function IsVerifiedMagicLinkToken(
  payload: JwtPayload | Record<string, unknown>,
  providerName?: string,
  expectedIssuer?: string
): boolean {
  if (payload['mj_magic_link'] !== true) {
    return false;
  }
  if (providerName !== MAGIC_LINK_PROVIDER_NAME) {
    return false;
  }
  const tokenIssuer = typeof payload['iss'] === 'string' ? normalizeIssuerForCompare(payload['iss']) : '';
  if (!tokenIssuer) {
    return false;
  }
  const resolvedExpected = normalizeIssuerForCompare(expectedIssuer ?? GetMagicLinkIssuer());
  if (!resolvedExpected) {
    return false;
  }
  return tokenIssuer === resolvedExpected;
}

const providersRequiringVerifiedEmail = new WeakSet<IAuthProvider>();

/** The result of {@link ScreenTokenEmailClaims}. `Claims` is null when the token is refused. */
export interface TokenEmailScreenResult {
  Claims: LoginIdentityClaims | null;
  /** Why the token is refused. Contains no claim values. */
  Reason?: string;
}

/**
 * Stores the `requireVerifiedEmail` setting of a provider when it is registered.
 * Only a missing value or the boolean `false` turns the rule off. Any other value that is not the
 * boolean `true` (for example the text "true" from a JSON column) turns it on and logs an error.
 */
export function RecordRequireVerifiedEmailSetting(provider: IAuthProvider, config: AuthProviderConfig): void {
  const raw: unknown = config.requireVerifiedEmail;
  if (raw === undefined || raw === null || raw === false) {
    providersRequiringVerifiedEmail.delete(provider);
    return;
  }
  if (raw !== true) {
    LogError(
      `[Auth] Provider '${config.name}': requireVerifiedEmail must be true or false, but it is a ${typeof raw}. ` +
        `The provider requires verified email addresses until the setting is corrected.`
    );
  }
  providersRequiringVerifiedEmail.add(provider);
}

/** True when any registered provider for this issuer has `requireVerifiedEmail: true`. */
export function IssuerRequiresVerifiedEmail(issuer: string | undefined): boolean {
  if (!issuer) {
    return false;
  }
  return AuthProviderFactory.Instance.getAllByIssuer(issuer).some((p) => providersRequiringVerifiedEmail.has(p));
}

/** Reads the combined `email_verified` / `xms_edov` status using the shared claim normalizer. */
export function ReadEmailVerifiedClaim(payload: JwtPayload): boolean | undefined {
  return ReadTokenEmailVerifiedStatus(payload);
}

/**
 * Returns the identity claims the user lookup may use, or null claims when the token's email
 * address cannot be accepted.
 *
 * @param payload the signature-checked token payload
 * @param claims the identity the provider extracted from the payload
 * @param requireVerifiedEmail the provider's `requireVerifiedEmail` setting
 */
export function ScreenTokenEmailClaims(
  payload: JwtPayload,
  claims: LoginIdentityClaims,
  requireVerifiedEmail: boolean,
  providerName?: string,
  expectedMagicLinkIssuer?: string
): TokenEmailScreenResult {
  const emailVerified = ReadTokenEmailVerifiedStatus(payload);
  if (emailVerified === false) {
    return { Claims: null, Reason: 'the identity provider marks the email address as not verified' };
  }
  if (!requireVerifiedEmail) {
    return { Claims: claims };
  }
  const verifiedMagicLink = IsVerifiedMagicLinkToken(payload, providerName, expectedMagicLinkIssuer);
  if (emailVerified !== true && !verifiedMagicLink) {
    return { Claims: null, Reason: 'the provider requires email_verified to be true (or xms_edov) and the token does not assert it' };
  }
  const emailClaim = typeof payload.email === 'string' ? payload.email : undefined;
  if (!claims.email || !EmailsMatch(claims.email, emailClaim)) {
    return { Claims: null, Reason: 'the provider requires a verified email claim and the token has none' };
  }
  return { Claims: { email: claims.email } };
}

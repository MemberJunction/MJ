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

/** The identity claims a provider extracts from a token that the user lookup reads. */
export interface LoginIdentityClaims {
  email?: string; // case-violation-ok-legacy-back-compat: mirrors the provider's extracted user info shape
  preferredUsername?: string; // case-violation-ok-legacy-back-compat: mirrors the provider's extracted user info shape
}

/** Case- and whitespace-insensitive comparison of two email addresses. False when either is missing. */
function EmailsMatch(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) {
    return false;
  }
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

const providersRequiringVerifiedEmail = new WeakSet<IAuthProvider>();

/** The result of {@link ScreenTokenEmailClaims}. `Claims` is null when the token is refused. */
export interface TokenEmailScreenResult {
  Claims: LoginIdentityClaims | null;
  /** Why the token is refused. Contains no claim values. */
  Reason?: string;
}

/**
 * Normalizes an email-verification claim (`email_verified` or Entra ID `xms_edov`).
 *
 * - `undefined`, `null`, or blank string -> `undefined` (omitted)
 * - `true`, `1`, `"true"`, `"1"` (trimmed, case-insensitive) -> `true`
 * - `false`, any other number (including `0`), `"false"`, `"0"`, any other non-empty string, or any other type -> `false`
 */
export function NormalizeEmailVerifiedClaim(value: unknown): boolean | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'number') {
    return value === 1;
  }
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized.length === 0) {
      return undefined;
    }
    if (normalized === 'true' || normalized === '1') {
      return true;
    }
    return false;
  }
  return false;
}

/**
 * Reads the combined email-verification status from `email_verified` and Entra ID `xms_edov`.
 * Returns `false` if either claim normalizes to `false`, `true` if either normalizes to `true`,
 * and `undefined` when both are omitted.
 */
export function ReadTokenEmailVerifiedStatus(payload: JwtPayload | Record<string, unknown>): boolean | undefined {
  const emailVerified = NormalizeEmailVerifiedClaim(payload['email_verified']);
  const entraVerified = NormalizeEmailVerifiedClaim(payload['xms_edov']);
  if (emailVerified === false || entraVerified === false) {
    return false;
  }
  if (emailVerified === true || entraVerified === true) {
    return true;
  }
  return undefined;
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

/**
 * Returns the identity claims the user lookup may use, or null claims when the token's email
 * address cannot be accepted.
 *
 * @param payload the signature-checked token payload
 * @param claims the identity the provider extracted from the payload
 * @param requireVerifiedEmail the provider's `requireVerifiedEmail` setting
 */
export interface VerifiedEmailPolicy {
  readonly Required: boolean;
  readonly AllowMissingClaim: boolean;
  readonly VerifiedInternalIdentity: boolean;
}

export interface VerifiedEmailUserHandlingConfig {
  readonly requireVerifiedEmail?: boolean;
  readonly verifiedEmailOptionalProviders?: readonly string[];
}

export function IsVerifiedEmailRequired(userHandling?: VerifiedEmailUserHandlingConfig): boolean {
  return userHandling?.requireVerifiedEmail !== false;
}

export function IsOptionalVerifiedProvider(
  userHandling: VerifiedEmailUserHandlingConfig | undefined,
  providerName?: string,
  issuer?: string
): boolean {
  const allowed = userHandling?.verifiedEmailOptionalProviders ?? [];
  if (!allowed.length) return false;
  const targets = [providerName, issuer]
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .map(v => v.trim().toLowerCase());
  return allowed.some(entry => targets.includes(entry.trim().toLowerCase()));
}

export function ScreenTokenEmailClaims(payload: JwtPayload, claims: LoginIdentityClaims, requireVerifiedEmail = true): TokenEmailScreenResult {
  return EvaluateTokenEmailPolicy(payload, claims, {
    Required: requireVerifiedEmail,
    AllowMissingClaim: false,
    VerifiedInternalIdentity: false,
  });
}

export function EvaluateTokenEmailPolicy(payload: JwtPayload, claims: LoginIdentityClaims, policy: VerifiedEmailPolicy): TokenEmailScreenResult {
  const emailVerified = ReadTokenEmailVerifiedStatus(payload);
  if (emailVerified === false) {
    return { Claims: null, Reason: 'the identity provider marks the email address as not verified' };
  }
  if (!policy.Required) {
    return { Claims: claims };
  }
  if (emailVerified !== true && !policy.AllowMissingClaim && !policy.VerifiedInternalIdentity) {
    return { Claims: null, Reason: 'the provider requires email_verified to be true (or xms_edov) and the token does not assert it' };
  }
  const emailClaim = typeof payload.email === 'string' ? payload.email : undefined;
  if (!claims.email || !EmailsMatch(claims.email, emailClaim)) {
    return { Claims: null, Reason: 'the provider requires a verified email claim and the token has none' };
  }
  return { Claims: { email: claims.email } };
}

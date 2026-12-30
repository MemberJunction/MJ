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

export { NormalizeEmailVerifiedClaim, ReadTokenEmailVerifiedStatus };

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
export function ScreenTokenEmailClaims(payload: JwtPayload, claims: LoginIdentityClaims, requireVerifiedEmail = true): TokenEmailScreenResult {
  return EvaluateTokenEmailPolicy(payload, claims, { Required: requireVerifiedEmail, AllowMissingClaim: false, VerifiedInternalIdentity: false });
}

export interface VerifiedEmailPolicy {
  readonly Required: boolean;
  readonly AllowMissingClaim: boolean;
  readonly VerifiedInternalIdentity: boolean;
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
    return {
      Claims: null,
      Reason: 'requireVerifiedEmail requires email_verified to be true (or xms_edov) and the token does not assert it (add the provider to userHandling.verifiedEmailOptionalProviders if it omits verification claims)',
    };
  }
  // Providers explicitly exempted via verifiedEmailOptionalProviders (such as Entra ID tenants) may omit
  // both email_verified/xms_edov and the `email` claim, supplying `preferred_username` instead.
  if (policy.AllowMissingClaim && emailVerified === undefined) {
    return claims.email ? { Claims: { email: claims.email } } : { Claims: null, Reason: 'the token has no email address' };
  }
  const emailClaim = typeof payload.email === 'string' ? payload.email : undefined;
  if (!claims.email || !EmailsMatch(claims.email, emailClaim)) {
    return { Claims: null, Reason: 'requireVerifiedEmail requires a verified email claim and the token has none' };
  }
  return { Claims: { email: claims.email } };
}

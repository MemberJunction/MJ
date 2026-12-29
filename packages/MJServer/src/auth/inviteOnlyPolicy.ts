import type { JwtPayload } from 'jsonwebtoken';
import type { UserHandlingInfo } from '../config.js';
import { GetMagicLinkIssuer, MAGIC_LINK_PROVIDER_NAME } from './magicLink/magicLinkIssuerState.js';

/** Canonical prefix on invite-only authentication refusal messages for bundler-safe error classification. */
export const INVITE_ONLY_AUTH_ERROR_PREFIX = 'Invite-only sign-in refused:';

/** Canonical prefix when `requireVerifiedEmail` rejects sign-in in non-invite-only deployments. */
export const EMAIL_VERIFICATION_AUTH_ERROR_PREFIX = 'Sign-in refused:';

/** Input to {@link EvaluateExternalEmailVerification}. */
export interface ExternalEmailVerificationInput {
  /** Verified JWT payload from the identity provider. */
  Payload: JwtPayload | Record<string, unknown>;
  /** Active `userHandling` configuration block. */
  UserHandling: Partial<UserHandlingInfo> | undefined;
  /** Registered MJ auth provider name (e.g. `'azure'`, `'auth0'`), if known. */
  ProviderName?: string;
  /** Token issuer (`iss` claim). */
  Issuer?: string;
}

/** Result of {@link EvaluateExternalEmailVerification}. */
export type ExternalEmailVerificationResult =
  | { readonly Allowed: true }
  | { readonly Allowed: false; readonly Reason: string };

/** Returns true when deployment is configured for invite-only external user access. */
export function IsInviteOnlyMode(userHandling: Partial<UserHandlingInfo> | undefined): boolean {
  return userHandling?.inviteOnly === true;
}

/** Returns true when external sign-ins must present a verified email assertion (always true in invite-only mode). */
export function IsVerifiedEmailRequired(userHandling: Partial<UserHandlingInfo> | undefined): boolean {
  return userHandling?.inviteOnly === true || userHandling?.requireVerifiedEmail === true;
}

/**
 * Returns the effective role list for newly provisioned users.
 * In invite-only mode, auto-granting `'UI'` (or any configured `newUserRoles`) is unconditionally disabled.
 */
export function ResolveEffectiveNewUserRoles(userHandling: Partial<UserHandlingInfo> | undefined): string[] {
  if (IsInviteOnlyMode(userHandling)) {
    return [];
  }
  return Array.isArray(userHandling?.newUserRoles) ? [...userHandling.newUserRoles] : [];
}

/**
 * Normalizes `userHandling` when `inviteOnly: true` so inherited defaults (`autoCreateNewUsers: true`,
 * `newUserRoles: ['UI']`) from `DEFAULT_SERVER_CONFIG` can never leak into runtime behavior.
 */
export function NormalizeInviteOnlyUserHandling<T extends Partial<UserHandlingInfo>>(userHandling: T): T {
  if (!IsInviteOnlyMode(userHandling)) {
    return userHandling;
  }
  return {
    ...userHandling,
    autoCreateNewUsers: false,
    requireVerifiedEmail: true,
    newUserRoles: [],
  };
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
 * Evaluates whether a verified JWT satisfies external email-verification requirements.
 *
 * - An unverified claim (`email_verified` or `xms_edov` normalizing to `false`) is ALWAYS refused,
 *   even when `inviteOnly` and `requireVerifiedEmail` are both off.
 * - When neither `inviteOnly` nor `requireVerifiedEmail` is enabled, omitted and `true` claims are allowed.
 * - When `inviteOnly: true` or `requireVerifiedEmail: true`:
 *   1. `email_verified` or `xms_edov` normalizing to `true` is allowed.
 *   2. MJ-issued magic-link tokens (`mj_magic_link === true`) are allowed when claims are omitted.
 *   3. Providers listed in `userHandling.verifiedEmailOptionalProviders` are allowed when claims are omitted.
 *   4. Otherwise fails closed.
 */
export function EvaluateExternalEmailVerification(input: ExternalEmailVerificationInput): ExternalEmailVerificationResult {
  const prefix = IsInviteOnlyMode(input.UserHandling)
    ? INVITE_ONLY_AUTH_ERROR_PREFIX
    : EMAIL_VERIFICATION_AUTH_ERROR_PREFIX;
  const verifiedStatus = ReadTokenEmailVerifiedStatus(input.Payload);

  if (verifiedStatus === false) {
    return {
      Allowed: false,
      Reason: `${prefix} external identity provider reports an unverified email claim.`,
    };
  }

  if (!IsVerifiedEmailRequired(input.UserHandling)) {
    return { Allowed: true };
  }

  if (verifiedStatus === true) {
    return { Allowed: true };
  }

  if (input.Payload['mj_magic_link'] === true && input.ProviderName === MAGIC_LINK_PROVIDER_NAME) {
    const expectedIssuer = GetMagicLinkIssuer();
    if (
      typeof input.Issuer === 'string' &&
      input.Issuer.trim().length > 0 &&
      typeof expectedIssuer === 'string' &&
      expectedIssuer.trim().length > 0 &&
      normalizeProviderIdentifier(input.Issuer) === normalizeProviderIdentifier(expectedIssuer)
    ) {
      return { Allowed: true };
    }
  }

  if (isOptionalVerifiedProvider(input.UserHandling, input.ProviderName, input.Issuer)) {
    return { Allowed: true };
  }

  return {
    Allowed: false,
    Reason: `${prefix} external identity provider token is missing a verified email claim (email_verified: true).`,
  };
}

/**
 * Evaluates external email verification only when `userHandling` requires it
 * (`requireVerifiedEmail: true` or `inviteOnly: true`). Returns `{ Allowed: true }`
 * when neither global policy flag is enabled.
 */
export function EvaluateRequiredExternalEmailVerification(
  input: ExternalEmailVerificationInput,
): ExternalEmailVerificationResult {
  if (!IsVerifiedEmailRequired(input.UserHandling)) {
    return { Allowed: true };
  }
  return EvaluateExternalEmailVerification(input);
}

function isOptionalVerifiedProvider(
  userHandling: Partial<UserHandlingInfo> | undefined,
  providerName: string | undefined,
  issuer: string | undefined,
): boolean {
  const allowList = userHandling?.verifiedEmailOptionalProviders;
  if (!Array.isArray(allowList) || allowList.length === 0) {
    return false;
  }
  const normalizedAllowList = new Set(
    allowList
      .filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
      .map(normalizeProviderIdentifier),
  );
  if (providerName && normalizedAllowList.has(normalizeProviderIdentifier(providerName))) {
    return true;
  }
  if (issuer && normalizedAllowList.has(normalizeProviderIdentifier(issuer))) {
    return true;
  }
  return false;
}

function normalizeProviderIdentifier(value: string): string {
  const trimmed = value.trim().toLowerCase();
  let end = trimmed.length;
  while (end > 0 && trimmed[end - 1] === '/') {
    end--;
  }
  return end === trimmed.length ? trimmed : trimmed.slice(0, end);
}

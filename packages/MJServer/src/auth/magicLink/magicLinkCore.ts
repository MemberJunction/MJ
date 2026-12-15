/**
 * @fileoverview Pure functional core for magic links — no DB, no email, no MJ
 * runtime imports. Everything here is deterministic given its inputs (modulo
 * crypto randomness) and unit-testable with plain assertions.
 *
 * @module @memberjunction/server/auth/magicLink
 */

import { randomBytes, createHash } from 'node:crypto';
import type { MagicLinkJWTClaims, MagicLinkScopeEntry, RedeemErrorCode } from './types.js';

/** Token prefix, mirroring the API-key convention (`mj_sk_`). */
export const MAGIC_LINK_TOKEN_PREFIX = 'mj_ml_';

/** Generates a cryptographically random raw magic-link token. */
export function GenerateRawToken(): string {
  return MAGIC_LINK_TOKEN_PREFIX + randomBytes(32).toString('hex');
}

/** @deprecated Use {@link GenerateRawToken}. */
export function generateRawToken(): string {
  return GenerateRawToken();
}

/** Generates an opaque per-session id (anonymous-session forensics correlation). */
export function GenerateSessionId(): string {
  return randomBytes(16).toString('base64url');
}

/** @deprecated Use {@link GenerateSessionId}. */
export function generateSessionId(): string {
  return GenerateSessionId();
}

/**
 * SHA-256 hash of a raw token, base64url-encoded — only the hash is ever
 * persisted. base64url (43 chars) is shorter than hex (64 chars), URL-safe, and
 * carries the full 256 bits. Both write (CreateInvite) and read (RedeemInvite)
 * paths call this, so the encoding stays internally consistent.
 */
export function HashToken(rawToken: string): string {
  return createHash('sha256').update(rawToken).digest('base64url');
}

/** @deprecated Use {@link HashToken}. */
export function hashToken(rawToken: string): string {
  return HashToken(rawToken);
}

/** Minimal shape of an invite needed for redemption eligibility. */
export interface InviteEvaluationInput {
  Status: string;
  ExpiresAt: Date | string;
  MaxUses: number;
  UseCount: number;
}

/** Normalizes a role/name for case- and whitespace-insensitive comparison. */
function normalizeName(name: string): string {
  return name.trim().toLowerCase();
}

/**
 * Pure authorization check for WHO may issue magic-link invites.
 *
 * Owners are always allowed (Owner is MJ's superuser type). Otherwise the caller
 * must be a member of one of `issuerRoleNames`. An empty `issuerRoleNames` means
 * Owner-only — the secure default. This is what stops any authenticated user
 * (including an external user already holding a restricted magic-link session)
 * from minting invites.
 */
export function CanIssueInvites(
  userType: string | null | undefined,
  userRoleNames: readonly string[],
  issuerRoleNames: readonly string[],
): boolean {
  if (normalizeName(userType ?? '') === 'owner') {
    return true;
  }
  const allowed = new Set(issuerRoleNames.map(normalizeName));
  if (allowed.size === 0) {
    return false;
  }
  return userRoleNames.some((r) => allowed.has(normalizeName(r)));
}

/** @deprecated Use {@link CanIssueInvites}. */
export function canIssueInvites(
  userType: string | null | undefined,
  userRoleNames: readonly string[],
  issuerRoleNames: readonly string[],
): boolean {
  return CanIssueInvites(userType, userRoleNames, issuerRoleNames);
}

/**
 * Pure check for WHAT role an invite may grant. The restricted role is always
 * grantable; any other role must be explicitly listed in `grantableRoleNames`.
 * Applied to every caller (Owners included) so a privileged role can never be
 * attached to an external magic-link user unless the deployment opts in.
 */
export function IsRoleGrantable(
  roleName: string | null | undefined,
  restrictedRoleName: string,
  grantableRoleNames: readonly string[],
): boolean {
  const target = normalizeName(roleName ?? '');
  if (!target) {
    return false;
  }
  const allowed = new Set<string>([normalizeName(restrictedRoleName), ...grantableRoleNames.map(normalizeName)]);
  return allowed.has(target);
}

/** @deprecated Use {@link IsRoleGrantable}. */
export function isRoleGrantable(
  roleName: string | null | undefined,
  restrictedRoleName: string,
  grantableRoleNames: readonly string[],
): boolean {
  return IsRoleGrantable(roleName, restrictedRoleName, grantableRoleNames);
}

/** Pure redemption-eligibility check. Returns ok + an error code when not. */
export function EvaluateInvite(invite: InviteEvaluationInput, nowMs: number): { ok: boolean; errorCode?: RedeemErrorCode } {
  if (invite.Status === 'Revoked') {
    return { ok: false, errorCode: 'revoked' };
  }
  const expiresMs = new Date(invite.ExpiresAt).getTime();
  if (Number.isFinite(expiresMs) && expiresMs <= nowMs) {
    return { ok: false, errorCode: 'expired' };
  }
  if (invite.Status === 'Consumed' || invite.UseCount >= invite.MaxUses) {
    return { ok: false, errorCode: 'consumed' };
  }
  if (invite.Status !== 'Active') {
    return { ok: false, errorCode: 'invalid' };
  }
  return { ok: true };
}

/** @deprecated Use {@link EvaluateInvite}. */
export function evaluateInvite(invite: InviteEvaluationInput, nowMs: number): { ok: boolean; errorCode?: RedeemErrorCode } {
  return EvaluateInvite(invite, nowMs);
}

/** PostgreSQL table identifier — `schema.table` (word chars only); auto-quoted downstream. */
const QUALIFIED_TABLE_PATTERN_PG = /^\w+\.\w+$/;

/**
 * Builds the PostgreSQL atomic compare-and-swap UPDATE that consumes one use of an invite.
 *
 * PostgreSQL only. SQL Server consumes through the granted `spConsumeMagicLinkInvite` procedure,
 * because its runtime roles are never granted table DML (#4753). PostgreSQL needs neither: its
 * runtime roles hold INSERT/UPDATE/DELETE on every `__mj` table
 * (V202605040300__v5.33.x__Unblock_PostgreSQL_End_To_End.pg-only.sql), and no PG counterpart of
 * the procedure exists — the release-time converter leaves `CREATE PROCEDURE` unhandled.
 *
 * The WHERE re-checks every eligibility condition (the same predicate as the procedure), so the
 * increment and the guard are one atomic statement: concurrent redemptions of a single-use link
 * serialize on the row lock and exactly one matches. `RETURNING ID` yields the row iff the guard
 * matched. The invite ID MUST be bound by the caller as `$1` — it is never interpolated.
 *
 * `qualifiedTable` is `schema.table` unquoted (PostgreSQLDataProvider.ExecuteSQL auto-quotes the
 * PascalCase identifiers) and is asserted against a whitelist before interpolation — the caller
 * never passes user input, so this is defense-in-depth.
 */
export function BuildConsumeInvitePostgresSQL(qualifiedTable: string): string {
  if (!QUALIFIED_TABLE_PATTERN_PG.test(qualifiedTable)) {
    throw new Error(`BuildConsumeInvitePostgresSQL: refusing to build SQL for non-whitelisted table identifier '${qualifiedTable}'.`);
  }
  return (
    `UPDATE ${qualifiedTable} ` +
    `SET UseCount = UseCount + 1, ` +
    `ConsumedAt = COALESCE(ConsumedAt, (now() AT TIME ZONE 'utc')), ` +
    `Status = CASE WHEN UseCount + 1 >= MaxUses THEN 'Consumed' ELSE Status END ` +
    `WHERE ID = $1 AND Status = 'Active' AND UseCount < MaxUses AND ExpiresAt > (now() AT TIME ZONE 'utc') ` +
    `RETURNING ID;`
  );
}

/**
 * Pure scope-union: appends `next` to `prior` unless an entry from the same invite
 * is already present (dedup by inviteId). This is how a session accumulates the union
 * of scopes across multiple redeemed links — carried in the re-minted JWT, never as
 * roles on a shared user, so anonymous sessions can't accrete into a superuser.
 */
export function UnionScopes(prior: readonly MagicLinkScopeEntry[] | undefined, next: MagicLinkScopeEntry): MagicLinkScopeEntry[] {
  const result = [...(prior ?? [])];
  if (!result.some((s) => s.inviteId === next.inviteId)) {
    result.push(next);
  }
  return result;
}

/** @deprecated Use {@link UnionScopes}. */
export function unionScopes(prior: readonly MagicLinkScopeEntry[] | undefined, next: MagicLinkScopeEntry): MagicLinkScopeEntry[] {
  return UnionScopes(prior, next);
}

/** Builds the session-token claims (pure). */
export function BuildSessionClaims(args: {
  issuer: string;
  audience: string;
  inviteId: string;
  email: string;
  firstName?: string;
  lastName?: string;
  applicationId: string;
  roleName: string;
  invitedByUserId?: string;
  /** True for anonymous sessions — the server enforces scope from mj_scopes, not roles. */
  anonymous?: boolean;
  /** Opaque per-session id (anonymous forensics correlation). */
  sessionId?: string;
  /** Prior session's scope union to carry forward (multi-link anonymous sessions). */
  priorScopes?: readonly MagicLinkScopeEntry[];
  /** Resource-share/embed scope for this link's entry. */
  resourceType?: string;
  resourceId?: string;
  nowSeconds: number;
  ttlSeconds: number;
}): MagicLinkJWTClaims {
  const name = [args.firstName, args.lastName].filter(Boolean).join(' ') || undefined;
  const scopeEntry: MagicLinkScopeEntry = {
    inviteId: args.inviteId,
    appId: args.applicationId,
    role: args.roleName,
    resourceType: args.resourceType,
    resourceId: args.resourceId,
  };
  return {
    iss: args.issuer,
    aud: args.audience,
    sub: `magic-link|${args.inviteId}`,
    iat: args.nowSeconds,
    exp: args.nowSeconds + args.ttlSeconds,
    email: args.email,
    given_name: args.firstName,
    family_name: args.lastName,
    name,
    mj_app_id: args.applicationId,
    mj_role: args.roleName,
    mj_invited_by: args.invitedByUserId,
    mj_scopes: UnionScopes(args.priorScopes, scopeEntry),
    mj_anon: args.anonymous ? true : undefined,
    mj_sid: args.sessionId,
    mj_magic_link: true,
  };
}

/** @deprecated Use {@link BuildSessionClaims}. */
export function buildSessionClaims(args: {
  issuer: string;
  audience: string;
  inviteId: string;
  email: string;
  firstName?: string;
  lastName?: string;
  applicationId: string;
  roleName: string;
  invitedByUserId?: string;
  /** True for anonymous sessions — the server enforces scope from mj_scopes, not roles. */
  anonymous?: boolean;
  /** Opaque per-session id (anonymous forensics correlation). */
  sessionId?: string;
  /** Prior session's scope union to carry forward (multi-link anonymous sessions). */
  priorScopes?: readonly MagicLinkScopeEntry[];
  /** Resource-share/embed scope for this link's entry. */
  resourceType?: string;
  resourceId?: string;
  nowSeconds: number;
  ttlSeconds: number;
}): MagicLinkJWTClaims {
  return BuildSessionClaims(args);
}

/** Maximum permitted length for `MagicLinkInvite.RedirectPathTemplate` (matches NVARCHAR(500)). */
const MAX_REDIRECT_PATH_TEMPLATE_LENGTH = 500; // ProtocolLimit: matches SQL column RedirectPathTemplate NVARCHAR(500)

/** Maximum percent-decoding passes used to detect multi-encoded path traversal (`%252e%252e`). */
const MAX_REDIRECT_DECODE_PASSES = 3; // Tuning: bounds iterative percent-decoding passes to detect double-encoded traversal

/** Minimum non-wildcard DNS labels required after `*.` in embed framing domains (rejects `https://*.com`). */
const MIN_EMBED_WILDCARD_DOMAIN_LABELS = 2; // ProtocolLimit: wildcard subdomain requires at least two labels (rejects TLD wildcards)

const ALLOWED_REDIRECT_TEMPLATE_PLACEHOLDERS = new Set<string>([
  'resourceType',
  'resourceId',
  'inviteId',
  'appPath',
]);

/**
 * Normalizes one allowed embed framing domain/origin for `MJ: Magic Link Invite Allowed Domains`.
 * Accepts explicit `http(s)://host[:port]` origins or subdomain wildcards (`https://*.example.com`).
 * Rejects bare `'*'`, non-http schemes, paths/queries, and CSP injection characters.
 */
export function NormalizeEmbedAllowedDomain(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '*' || /[;\r\n\t\s'"]/.test(trimmed)) {
    return null;
  }
  const lower = trimmed.toLowerCase();
  if (!lower.startsWith('http://') && !lower.startsWith('https://')) {
    return null;
  }

  // Wildcard subdomain form: `https://*.example.com`
  const schemeIdx = lower.indexOf('://');
  const scheme = lower.slice(0, schemeIdx);
  let afterScheme = lower.slice(schemeIdx + 3);
  while (afterScheme.endsWith('/')) {
    afterScheme = afterScheme.slice(0, -1);
  }
  if (afterScheme.startsWith('*.')) {
    const rest = afterScheme.slice(2);
    if (!rest || rest.includes('*') || rest.includes('/') || rest.includes('?') || rest.includes('#')) {
      return null;
    }
    try {
      const parsed = new URL(`${scheme}://${rest}`);
      if (
        !parsed.hostname ||
        parsed.username ||
        parsed.password ||
        parsed.hostname.split('.').filter(Boolean).length < MIN_EMBED_WILDCARD_DOMAIN_LABELS
      ) {
        return null;
      }
      const portPart = parsed.port ? `:${parsed.port}` : '';
      return `${scheme}://*.${parsed.hostname.toLowerCase()}${portPart}`;
    } catch {
      return null;
    }
  }

  try {
    const parsed = new URL(trimmed);
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.username || parsed.password) {
      return null;
    }
    return parsed.origin.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Validates and normalizes an array of external embed framing domains.
 * Rejects empty lists (when required), invalid schemes/URLs, and bare `'*'` wildcards.
 */
export function ValidateAllowedEmbedDomains(
  domains: readonly string[] | undefined,
): { Ok: true; Domains: string[] } | { Ok: false; Error: string } {
  if (!domains || domains.length === 0) {
    return { Ok: false, Error: "An 'anonymous-embed' invite requires at least one entry in AllowedDomains." };
  }
  const normalized: string[] = [];
  for (const raw of domains) {
    const clean = NormalizeEmbedAllowedDomain(raw);
    if (!clean) {
      return {
        Ok: false,
        Error: `AllowedDomains entry '${String(raw)}' is invalid. Provide explicit http(s) origins (wildcard '*' is prohibited).`,
      };
    }
    if (!normalized.includes(clean)) {
      normalized.push(clean);
    }
  }
  return { Ok: true, Domains: normalized };
}

/**
 * Checks whether an HTTP `Origin` or `Referer` URL belongs to one of `allowedDomains`.
 * Supports exact normalized origin matches and `https://*.domain` subdomain matches.
 */
export function DoesEmbedOriginMatchAllowedDomains(
  candidateOriginOrUrl: string | null | undefined,
  allowedDomains: readonly string[],
): boolean {
  if (typeof candidateOriginOrUrl !== 'string' || !candidateOriginOrUrl.trim() || allowedDomains.length === 0) {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(candidateOriginOrUrl.trim());
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false;
  }
  const candidateOrigin = parsed.origin.toLowerCase();
  const candidateProtocol = parsed.protocol.toLowerCase().replace(/:$/, '');
  const candidateHost = parsed.hostname.toLowerCase();
  const candidatePort = parsed.port;

  for (const rawAllowed of allowedDomains) {
    const normalized = NormalizeEmbedAllowedDomain(rawAllowed);
    if (!normalized) {
      continue;
    }
    if (normalized === candidateOrigin) {
      return true;
    }
    const schemeSep = normalized.indexOf('://');
    const allowedScheme = normalized.slice(0, schemeSep);
    const allowedAuthority = normalized.slice(schemeSep + 3);
    if (allowedAuthority.startsWith('*.')) {
      const [allowedDomain, allowedPort = ''] = allowedAuthority.slice(2).split(':');
      if (
        allowedScheme === candidateProtocol &&
        allowedPort === candidatePort &&
        candidateHost.endsWith(`.${allowedDomain}`) &&
        candidateHost.length > allowedDomain.length + 1
      ) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Builds the `Content-Security-Policy` `frame-ancestors` directive string for embed responses.
 * Fails closed to `frame-ancestors 'none'` when no valid allowed domains exist.
 */
export function BuildEmbedFrameAncestorsCsp(allowedDomains: readonly string[]): string {
  const clean: string[] = [];
  for (const domain of allowedDomains) {
    const normalized = NormalizeEmbedAllowedDomain(domain);
    if (normalized && !clean.includes(normalized)) {
      clean.push(normalized);
    }
  }
  if (clean.length === 0) {
    return "frame-ancestors 'none'";
  }
  return `frame-ancestors ${clean.join(' ')}`;
}

/**
 * Validates `RedirectPathTemplate`: must be a relative path starting with `/` (never `//`, `/\`,
 * or an absolute URL/scheme), contain no backslashes, traversal (`..` or percent-encoded `%2e%2e`),
 * or control chars, and use only supported placeholders (`{resourceType}`, `{resourceId}`,
 * `{inviteId}`, `{appPath}`).
 */
export function ValidateRedirectPathTemplate(
  template: string | null | undefined,
): { Ok: true; Template: string | null } | { Ok: false; Error: string } {
  if (template === undefined || template === null) {
    return { Ok: true, Template: null };
  }
  const trimmed = template.trim();
  if (!trimmed) {
    return { Ok: true, Template: null };
  }
  if (trimmed.length > MAX_REDIRECT_PATH_TEMPLATE_LENGTH) {
    return { Ok: false, Error: `RedirectPathTemplate exceeds maximum length of ${MAX_REDIRECT_PATH_TEMPLATE_LENGTH} characters.` };
  }
  const unsafeError = validateRelativeRedirectPathSafety(trimmed);
  if (unsafeError) {
    return { Ok: false, Error: unsafeError };
  }
  const placeholderMatches = trimmed.matchAll(/\{([^}]+)\}/g);
  for (const match of placeholderMatches) {
    if (!ALLOWED_REDIRECT_TEMPLATE_PLACEHOLDERS.has(match[1])) {
      return {
        Ok: false,
        Error: `Unsupported RedirectPathTemplate placeholder '{${match[1]}}'. Allowed: ${Array.from(ALLOWED_REDIRECT_TEMPLATE_PLACEHOLDERS).join(', ')}.`,
      };
    }
  }
  return { Ok: true, Template: trimmed };
}

/**
 * Substitutes URL-encoded template variables into a validated `RedirectPathTemplate`
 * and verifies the resolved relative path remains safe against open redirects,
 * backslashes, control characters, and raw or percent-encoded path traversal.
 */
export function ResolveRedirectPathTemplate(
  template: string | null | undefined,
  vars: {
    resourceType?: string;
    resourceId?: string;
    inviteId?: string;
    appPath?: string;
  },
): string | null {
  const checked = ValidateRedirectPathTemplate(template);
  if (!checked.Ok || !checked.Template) {
    return null;
  }
  const replacements: Record<string, string> = {
    resourceType: encodeURIComponent(vars.resourceType ?? ''),
    resourceId: encodeURIComponent(vars.resourceId ?? ''),
    inviteId: encodeURIComponent(vars.inviteId ?? ''),
    appPath: encodeURIComponent(vars.appPath ?? ''),
  };
  const resolved = checked.Template.replace(/\{([a-zA-Z]+)\}/g, (_full, key: string) => replacements[key] ?? '');
  if (validateRelativeRedirectPathSafety(resolved) !== null) {
    return null;
  }
  return resolved;
}

function validateRelativeRedirectPathSafety(candidate: string): string | null {
  if (!candidate.startsWith('/') || candidate.startsWith('//') || candidate.startsWith('/\\')) {
    return "RedirectPathTemplate must be a relative path starting with a single '/'.";
  }
  if (candidate.includes('\\') || /%5c/i.test(candidate)) {
    return 'RedirectPathTemplate cannot contain backslashes.';
  }
  if (/[\x00-\x1F\x7F\s]/.test(candidate) || /%0(?:0|a|d)/i.test(candidate)) {
    return 'RedirectPathTemplate cannot contain whitespace or control characters.';
  }

  const pathPart = candidate.split('?')[0]?.split('#')[0] ?? candidate;
  if (pathPart.split('/').some((seg) => seg === '..')) {
    return "RedirectPathTemplate cannot contain '..' path traversal segments.";
  }

  // Iteratively percent-decode to block %2e%2e, %252e%252e, %5c, and encoded control chars
  let decoded = pathPart;
  for (let pass = 0; pass < MAX_REDIRECT_DECODE_PASSES; pass++) {
    let next: string;
    try {
      next = decodeURIComponent(decoded);
    } catch {
      return 'RedirectPathTemplate contains malformed percent-encoding.';
    }
    if (next.includes('\\') || next.startsWith('//') || next.startsWith('/\\')) {
      return 'RedirectPathTemplate cannot contain encoded backslashes or protocol-relative paths.';
    }
    if (/[\x00-\x1F\x7F]/.test(next)) {
      return 'RedirectPathTemplate cannot contain encoded control characters.';
    }
    if (next.split('/').some((seg) => seg === '..')) {
      return "RedirectPathTemplate cannot contain encoded '..' path traversal segments.";
    }
    if (next === decoded) {
      break;
    }
    decoded = next;
  }

  return null;
}

/**
 * @fileoverview Short-lived HS256 token manager for authenticated media streaming.
 *
 * Media-access tokens are minted by the `CreateMediaAccessToken` GraphQL mutation
 * (after a per-user permission check on the `MJ: Files` row) and verified by the
 * `/media/:fileId` streaming route. The token IS the capability: access is checked
 * once at mint time, and the route trusts a valid, unexpired, file-matching token.
 *
 * This is intentionally a SEPARATE, self-contained mechanism from the magic-link
 * RS256 manager: media streaming must work on EVERY deployment, whereas the
 * magic-link keypair is only initialized when `magicLink.enabled` is configured.
 * We sign HS256 with the deployment's symmetric secret (`MJ_BASE_ENCRYPTION_KEY`),
 * falling back to an ephemeral per-process secret (with a warning) when unset —
 * the same degradation MagicLinkKeyManager uses for its ephemeral keypair.
 *
 * @module @memberjunction/server/rest/MediaAccessKeys
 */

import { BaseSingleton, IsPlainObject, IsValidUUID, NormalizeUUID } from '@memberjunction/global';
import {
  APIKeyActingContext,
  APIKeyRowFilterBinding,
  ImpersonationScopeMode,
  LogStatus,
  TenantContext,
  UserInfo,
} from '@memberjunction/core';
import { createHmac, randomBytes } from 'node:crypto';
import jwt from 'jsonwebtoken';

/** The token's `typ` claim — the route rejects any token whose `typ` differs. */
export const MEDIA_ACCESS_TOKEN_TYPE = 'media-access';

/** The upload staging token's `typ` claim. */
export const MEDIA_UPLOAD_ACCESS_TOKEN_TYPE = 'media-upload';

/** Default media-access token lifetime (hours). Long enough to cover a full playback session. */
export const MEDIA_ACCESS_DEFAULT_TTL_HOURS = 4;

/** Synthesized role assignment carried inside a signed media-access token for anonymous magic-link sessions. */
export interface MediaAccessRoleClaim {
  /** Role UUID from `MJ: Roles`. */
  RoleID: string;
  /** Optional role display name carried for diagnostics and mock-provider fallback. */
  Role?: string;
}

/** Per-session magic-link resource scope carried inside a signed media-access token. */
export interface MediaAccessScopeClaim {
  /** Primary-key value of the shared resource (`{{ScopeResourceID}}`). */
  ResourceID?: string;
  /** Resource type name/id of the shared resource (`{{ScopeResourceType}}`). */
  ResourceType?: string;
}

/** Impersonation metadata carried inside a signed media-access token when minted during an impersonated session. */
export interface MediaAccessImpersonationClaim {
  /** Authenticated actor user ID who initiated the impersonation session (null for legacy keys). */
  ActorUserID: string | null;
  /** Target user ID being impersonated. */
  TargetUserID: string;
  /** `MJ: API Keys.ID` of the temporary impersonation key. */
  APIKeyID: string;
  /** Impersonation execution mode (`'ViewAs'` or `'ActAs'`). */
  Mode: 'ViewAs' | 'ActAs';
  /** Effective RLS scope ceiling mode (`'target'` or `'targetWithinActor'`). */
  ScopeMode?: ImpersonationScopeMode;
}

/**
 * Signed per-session principal context captured at `CreateMediaAccessToken` mint time so
 * `GET /media/:fileId` reconstructs the identical effective principal for initial and 60s
 * permission re-checks and isolates permission-cache entries across sessions sharing one user ID.
 */
export interface MediaAccessSessionContext {
  GuestShare?: { InviteID: string; LinkID: string; ArtifactVersionID: string };
  /** True when the token was minted by an anonymous magic-link or public widget guest session. */
  IsMagicLinkAnonymous?: boolean;
  /** Per-session opaque anonymous visitor id (`mj_sid`). */
  AnonymousVisitorID?: string;
  /** Synthesized in-memory roles for anonymous sessions (never set for named users, whose roles load live from DB). */
  SynthesizedRoles?: MediaAccessRoleClaim[];
  /** Per-session magic-link resource scope (`{{ScopeResourceID}}` / `{{ScopeResourceType}}`). */
  MagicLinkScope?: MediaAccessScopeClaim;
  /** Public web-widget instance id (`mj_widget_id`) when minted for a widget guest session. */
  WidgetID?: string;
  /** Multi-tenant isolation context stamped by server middleware, if active. */
  TenantContext?: TenantContext;
  /** Per-request API-key acting context (`{{Acting*}}` RLS tokens), if active. */
  APIKeyActingContext?: APIKeyActingContext;
  /** Per-request API-key row-filter ceiling bindings, if active. */
  APIKeyRowFilters?: APIKeyRowFilterBinding[];
  /** Impersonation attribution and scope mode, if active. */
  Impersonation?: MediaAccessImpersonationClaim;
}

/** The claims carried by a media-access token. */
export interface MediaAccessTokenClaims {
  /** The `MJ: Files` id this token grants streaming access to. */
  fileId: string;
  ExpiresAtMs?: number;
  /** The id of the user the token was minted for. */
  userId: string;
  /** Discriminator — always {@link MEDIA_ACCESS_TOKEN_TYPE}. */
  typ: typeof MEDIA_ACCESS_TOKEN_TYPE;
  /** Optional signed per-session principal context (anonymous roles, magic-link scope, etc.). */
  SessionContext?: MediaAccessSessionContext;
}

const ALLOWED_SESSION_CONTEXT_KEYS = new Set<string>([
  'GuestShare',
  'IsMagicLinkAnonymous',
  'AnonymousVisitorID',
  'SynthesizedRoles',
  'MagicLinkScope',
  'WidgetID',
  'TenantContext',
  'APIKeyActingContext',
  'APIKeyRowFilters',
  'Impersonation',
]);
const ALLOWED_ROLE_CLAIM_KEYS = new Set<string>(['RoleID', 'Role']);
const ALLOWED_SCOPE_CLAIM_KEYS = new Set<string>(['ResourceID', 'ResourceType']);
const ALLOWED_TENANT_KEYS = new Set<string>(['TenantID', 'Source']);
const ALLOWED_ACTING_KEYS = new Set<string>(['ActingOrganizationID', 'ActingPersonID', 'ActingScopeID', 'ActingCompanyIDs']);
const ALLOWED_ROW_FILTER_KEYS = new Set<string>(['EntityID', 'PermissionType', 'FilterID']);
const ALLOWED_IMPERSONATION_KEYS = new Set<string>(['ActorUserID', 'TargetUserID', 'APIKeyID', 'Mode', 'ScopeMode']);
const VALID_TENANT_SOURCES = new Set<TenantContext['Source']>(['header', 'linkedEntity', 'custom']);
const VALID_ROW_FILTER_PERMS = new Set<APIKeyRowFilterBinding['PermissionType']>(['Read', 'Create', 'Update', 'Delete']);
const VALID_IMPERSONATION_MODES = new Set<MediaAccessImpersonationClaim['Mode']>(['ViewAs', 'ActAs']);
const VALID_IMPERSONATION_SCOPES = new Set<ImpersonationScopeMode>(['target', 'targetWithinActor']);

function hasOnlyKeys(obj: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  return Object.keys(obj).every((k) => allowed.has(k));
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function normalizeIdOrLower(value: string): string {
  const trimmed = value.trim();
  return IsValidUUID(trimmed) ? NormalizeUUID(trimmed) : trimmed.toLowerCase();
}

function extractSynthesizedRoles(user: UserInfo): MediaAccessRoleClaim[] {
  const deduped = new Map<string, MediaAccessRoleClaim>();
  for (const ur of user.UserRoles ?? []) {
    const roleId = nonEmptyString(ur?.RoleID);
    if (!roleId) {
      continue;
    }
    const key = normalizeIdOrLower(roleId);
    if (!deduped.has(key)) {
      const roleName = nonEmptyString(ur?.Role);
      deduped.set(key, roleName ? { RoleID: roleId, Role: roleName } : { RoleID: roleId });
    }
  }
  return [...deduped.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, claim]) => claim);
}

function extractMagicLinkScope(user: UserInfo): MediaAccessScopeClaim | undefined {
  const resourceId = nonEmptyString(user.MagicLinkScope?.ResourceID);
  const resourceType = nonEmptyString(user.MagicLinkScope?.ResourceType);
  if (!resourceId && !resourceType) {
    return undefined;
  }
  return {
    ...(resourceId ? { ResourceID: resourceId } : {}),
    ...(resourceType ? { ResourceType: resourceType } : {}),
  };
}

function extractAPIKeyActingContext(user: UserInfo): APIKeyActingContext | undefined {
  const ak = user.APIKeyActingContext;
  if (!ak) {
    return undefined;
  }
  const orgId = nonEmptyString(ak.ActingOrganizationID);
  const personId = nonEmptyString(ak.ActingPersonID);
  const scopeId = nonEmptyString(ak.ActingScopeID);
  const companies = Array.isArray(ak.ActingCompanyIDs)
    ? [...new Set(ak.ActingCompanyIDs.map((c) => nonEmptyString(c)).filter((c): c is string => Boolean(c)))].sort((a, b) =>
        normalizeIdOrLower(a).localeCompare(normalizeIdOrLower(b))
      )
    : undefined;
  if (!orgId && !personId && !scopeId && (!companies || companies.length === 0)) {
    return undefined;
  }
  return {
    ...(orgId ? { ActingOrganizationID: orgId } : {}),
    ...(personId ? { ActingPersonID: personId } : {}),
    ...(scopeId ? { ActingScopeID: scopeId } : {}),
    ...(companies && companies.length > 0 ? { ActingCompanyIDs: companies } : {}),
  };
}

function extractAPIKeyRowFilters(user: UserInfo): APIKeyRowFilterBinding[] | undefined {
  if (!Array.isArray(user.APIKeyRowFilters) || user.APIKeyRowFilters.length === 0) {
    return undefined;
  }
  const out: APIKeyRowFilterBinding[] = [];
  for (const f of user.APIKeyRowFilters) {
    const entityId = nonEmptyString(f?.EntityID);
    const filterId = nonEmptyString(f?.FilterID);
    if (entityId && filterId && VALID_ROW_FILTER_PERMS.has(f.PermissionType)) {
      out.push({ EntityID: entityId, PermissionType: f.PermissionType, FilterID: filterId });
    }
  }
  if (out.length === 0) {
    return undefined;
  }
  out.sort((a, b) =>
    `${normalizeIdOrLower(a.EntityID)}:${a.PermissionType}:${normalizeIdOrLower(a.FilterID)}`.localeCompare(
      `${normalizeIdOrLower(b.EntityID)}:${b.PermissionType}:${normalizeIdOrLower(b.FilterID)}`
    )
  );
  return out;
}

/**
 * Extracts per-session principal context from `user` that differs from a plain DB-loaded user.
 * Returns `undefined` for ordinary non-scoped authenticated users so their tokens remain compact
 * and always rely strictly on live DB roles/state during `/media/:fileId` permission re-checks.
 */
export function ExtractMediaAccessSessionContext(user: UserInfo): MediaAccessSessionContext | undefined {
  const ctx: MediaAccessSessionContext = {};
  let hasAny = false;

  if (user.IsMagicLinkAnonymous === true) {
    ctx.IsMagicLinkAnonymous = true;
    const visitorId = nonEmptyString(user.AnonymousVisitorID);
    if (visitorId) {
      ctx.AnonymousVisitorID = visitorId;
    }
    ctx.SynthesizedRoles = extractSynthesizedRoles(user);
    hasAny = true;
  }

  const mlScope = extractMagicLinkScope(user);
  if (mlScope) {
    ctx.MagicLinkScope = mlScope;
    hasAny = true;
  }

  const widgetId = nonEmptyString(user.WidgetGuestContext?.WidgetID);
  if (widgetId) {
    ctx.WidgetID = widgetId;
    hasAny = true;
  }

  const tenantId = nonEmptyString(user.TenantContext?.TenantID);
  if (tenantId && user.TenantContext && VALID_TENANT_SOURCES.has(user.TenantContext.Source)) {
    ctx.TenantContext = { TenantID: tenantId, Source: user.TenantContext.Source };
    hasAny = true;
  }

  const actingCtx = extractAPIKeyActingContext(user);
  if (actingCtx) {
    ctx.APIKeyActingContext = actingCtx;
    hasAny = true;
  }

  const rowFilters = extractAPIKeyRowFilters(user);
  if (rowFilters) {
    ctx.APIKeyRowFilters = rowFilters;
    hasAny = true;
  }

  const imp = user.ImpersonationContext;
  if (imp && nonEmptyString(imp.TargetUserID) && nonEmptyString(imp.APIKeyID) && VALID_IMPERSONATION_MODES.has(imp.Mode)) {
    ctx.Impersonation = {
      ActorUserID: imp.ActorUserID ? nonEmptyString(imp.ActorUserID) ?? null : null,
      TargetUserID: imp.TargetUserID.trim(),
      APIKeyID: imp.APIKeyID.trim(),
      Mode: imp.Mode,
      ...(imp.ScopeMode && VALID_IMPERSONATION_SCOPES.has(imp.ScopeMode) ? { ScopeMode: imp.ScopeMode } : {}),
    };
    hasAny = true;
  }

  return hasAny ? ctx : undefined;
}

/**
 * Produces a deterministic, case-normalized cache-partitioning key for a {@link MediaAccessSessionContext}
 * (or `''` when absent) so sessions sharing the same `userId` (such as anonymous magic-link guests or
 * differently scoped sessions) never share cached permission decisions.
 */
export function ComputeMediaSessionContextKey(sessionContext?: MediaAccessSessionContext): string {
  if (!sessionContext) {
    return '';
  }
  const segments: string[] = [];
  if (sessionContext.GuestShare) {
    const guest = sessionContext.GuestShare;
    segments.push('guest:' + [guest.InviteID, guest.LinkID, guest.ArtifactVersionID].map(normalizeIdOrLower).join(':'));
  }
  if (sessionContext.IsMagicLinkAnonymous) {
    const roles = (sessionContext.SynthesizedRoles ?? [])
      .map((r) => normalizeIdOrLower(r.RoleID))
      .sort()
      .join(',');
    const vid = sessionContext.AnonymousVisitorID ? sessionContext.AnonymousVisitorID.trim().toLowerCase() : '';
    segments.push(`anon:1:${vid}:${roles}`);
  }
  if (sessionContext.MagicLinkScope) {
    const rt = (sessionContext.MagicLinkScope.ResourceType ?? '').trim().toLowerCase();
    const rid = sessionContext.MagicLinkScope.ResourceID ? normalizeIdOrLower(sessionContext.MagicLinkScope.ResourceID) : '';
    segments.push(`ml:${rt}:${rid}`);
  }
  if (sessionContext.WidgetID) {
    segments.push(`wg:${normalizeIdOrLower(sessionContext.WidgetID)}`);
  }
  if (sessionContext.TenantContext) {
    segments.push(`tc:${normalizeIdOrLower(sessionContext.TenantContext.TenantID)}:${sessionContext.TenantContext.Source}`);
  }
  if (sessionContext.APIKeyActingContext) {
    const ak = sessionContext.APIKeyActingContext;
    const org = ak.ActingOrganizationID ? normalizeIdOrLower(ak.ActingOrganizationID) : '';
    const person = ak.ActingPersonID ? normalizeIdOrLower(ak.ActingPersonID) : '';
    const scope = (ak.ActingScopeID ?? '').trim().toLowerCase();
    const companies = (ak.ActingCompanyIDs ?? []).map(normalizeIdOrLower).sort().join(',');
    segments.push(`ak:${org}:${person}:${scope}:${companies}`);
  }
  if (sessionContext.APIKeyRowFilters && sessionContext.APIKeyRowFilters.length > 0) {
    const filters = sessionContext.APIKeyRowFilters
      .map((f) => `${normalizeIdOrLower(f.EntityID)}:${f.PermissionType}:${normalizeIdOrLower(f.FilterID)}`)
      .sort()
      .join(',');
    segments.push(`akf:${filters}`);
  }
  if (sessionContext.Impersonation) {
    const imp = sessionContext.Impersonation;
    const actor = imp.ActorUserID ? normalizeIdOrLower(imp.ActorUserID) : '';
    segments.push(`imp:${actor}:${imp.Mode}:${imp.ScopeMode ?? 'target'}`);
  }
  return segments.join('|');
}

function validateRoleClaims(raw: unknown): MediaAccessRoleClaim[] | null {
  if (!Array.isArray(raw)) {
    return null;
  }
  const roles: MediaAccessRoleClaim[] = [];
  for (const item of raw) {
    if (!IsPlainObject(item) || !hasOnlyKeys(item, ALLOWED_ROLE_CLAIM_KEYS)) {
      return null;
    }
    const roleId = nonEmptyString(item.RoleID);
    if (!roleId) {
      return null;
    }
    if ('Role' in item && item.Role !== undefined && !nonEmptyString(item.Role)) {
      return null;
    }
    roles.push(item.Role ? { RoleID: roleId, Role: (item.Role as string).trim() } : { RoleID: roleId });
  }
  return roles;
}

function validateScopeClaim(raw: unknown): MediaAccessScopeClaim | null {
  if (!IsPlainObject(raw) || !hasOnlyKeys(raw, ALLOWED_SCOPE_CLAIM_KEYS)) {
    return null;
  }
  if ('ResourceID' in raw && raw.ResourceID !== undefined && !nonEmptyString(raw.ResourceID)) {
    return null;
  }
  if ('ResourceType' in raw && raw.ResourceType !== undefined && !nonEmptyString(raw.ResourceType)) {
    return null;
  }
  const resourceId = nonEmptyString(raw.ResourceID);
  const resourceType = nonEmptyString(raw.ResourceType);
  if (!resourceId && !resourceType) {
    return null;
  }
  return {
    ...(resourceId ? { ResourceID: resourceId } : {}),
    ...(resourceType ? { ResourceType: resourceType } : {}),
  };
}

function validateTenantClaim(raw: unknown): TenantContext | null {
  if (!IsPlainObject(raw) || !hasOnlyKeys(raw, ALLOWED_TENANT_KEYS)) {
    return null;
  }
  const tenantId = nonEmptyString(raw.TenantID);
  if (!tenantId || typeof raw.Source !== 'string' || !VALID_TENANT_SOURCES.has(raw.Source as TenantContext['Source'])) {
    return null;
  }
  return { TenantID: tenantId, Source: raw.Source as TenantContext['Source'] };
}

function validateActingClaim(raw: unknown): APIKeyActingContext | null {
  if (!IsPlainObject(raw) || !hasOnlyKeys(raw, ALLOWED_ACTING_KEYS)) {
    return null;
  }
  for (const key of ['ActingOrganizationID', 'ActingPersonID', 'ActingScopeID'] as const) {
    if (key in raw && raw[key] !== undefined && !nonEmptyString(raw[key])) {
      return null;
    }
  }
  let companies: string[] | undefined;
  if ('ActingCompanyIDs' in raw && raw.ActingCompanyIDs !== undefined) {
    if (!Array.isArray(raw.ActingCompanyIDs)) {
      return null;
    }
    companies = [];
    for (const c of raw.ActingCompanyIDs) {
      const normalized = nonEmptyString(c);
      if (!normalized) {
        return null;
      }
      companies.push(normalized);
    }
  }
  return {
    ...(nonEmptyString(raw.ActingOrganizationID) ? { ActingOrganizationID: nonEmptyString(raw.ActingOrganizationID) } : {}),
    ...(nonEmptyString(raw.ActingPersonID) ? { ActingPersonID: nonEmptyString(raw.ActingPersonID) } : {}),
    ...(nonEmptyString(raw.ActingScopeID) ? { ActingScopeID: nonEmptyString(raw.ActingScopeID) } : {}),
    ...(companies !== undefined ? { ActingCompanyIDs: companies } : {}),
  };
}

function validateRowFiltersClaim(raw: unknown): APIKeyRowFilterBinding[] | null {
  if (!Array.isArray(raw)) {
    return null;
  }
  const out: APIKeyRowFilterBinding[] = [];
  for (const item of raw) {
    if (!IsPlainObject(item) || !hasOnlyKeys(item, ALLOWED_ROW_FILTER_KEYS)) {
      return null;
    }
    const entityId = nonEmptyString(item.EntityID);
    const filterId = nonEmptyString(item.FilterID);
    if (
      !entityId ||
      !filterId ||
      typeof item.PermissionType !== 'string' ||
      !VALID_ROW_FILTER_PERMS.has(item.PermissionType as APIKeyRowFilterBinding['PermissionType'])
    ) {
      return null;
    }
    out.push({
      EntityID: entityId,
      PermissionType: item.PermissionType as APIKeyRowFilterBinding['PermissionType'],
      FilterID: filterId,
    });
  }
  return out;
}

function validateImpersonationClaim(raw: unknown): MediaAccessImpersonationClaim | null {
  if (!IsPlainObject(raw) || !hasOnlyKeys(raw, ALLOWED_IMPERSONATION_KEYS)) {
    return null;
  }
  const targetUserId = nonEmptyString(raw.TargetUserID);
  const apiKeyId = nonEmptyString(raw.APIKeyID);
  if (
    !targetUserId ||
    !apiKeyId ||
    typeof raw.Mode !== 'string' ||
    !VALID_IMPERSONATION_MODES.has(raw.Mode as MediaAccessImpersonationClaim['Mode'])
  ) {
    return null;
  }
  if (raw.ActorUserID !== null && raw.ActorUserID !== undefined && !nonEmptyString(raw.ActorUserID)) {
    return null;
  }
  if (
    'ScopeMode' in raw &&
    raw.ScopeMode !== undefined &&
    (typeof raw.ScopeMode !== 'string' || !VALID_IMPERSONATION_SCOPES.has(raw.ScopeMode as ImpersonationScopeMode))
  ) {
    return null;
  }
  return {
    ActorUserID: typeof raw.ActorUserID === 'string' ? raw.ActorUserID.trim() : null,
    TargetUserID: targetUserId,
    APIKeyID: apiKeyId,
    Mode: raw.Mode as MediaAccessImpersonationClaim['Mode'],
    ...(typeof raw.ScopeMode === 'string' ? { ScopeMode: raw.ScopeMode as ImpersonationScopeMode } : {}),
  };
}

function validateMediaSessionContext(raw: unknown): { Valid: boolean; Value?: MediaAccessSessionContext } {
  if (raw === undefined) {
    return { Valid: true };
  }
  if (!IsPlainObject(raw) || !hasOnlyKeys(raw, ALLOWED_SESSION_CONTEXT_KEYS)) {
    return { Valid: false };
  }
  const out: MediaAccessSessionContext = {};
  if ('IsMagicLinkAnonymous' in raw && raw.IsMagicLinkAnonymous !== undefined) {
    if (typeof raw.IsMagicLinkAnonymous !== 'boolean') {
      return { Valid: false };
    }
    out.IsMagicLinkAnonymous = raw.IsMagicLinkAnonymous;
  }
  if ('AnonymousVisitorID' in raw && raw.AnonymousVisitorID !== undefined) {
    const vid = nonEmptyString(raw.AnonymousVisitorID);
    if (!vid) {
      return { Valid: false };
    }
    out.AnonymousVisitorID = vid;
  }
  if ('SynthesizedRoles' in raw && raw.SynthesizedRoles !== undefined) {
    // Synthesized roles are valid ONLY for anonymous magic-link sessions; reject on named tokens.
    if (out.IsMagicLinkAnonymous !== true) {
      return { Valid: false };
    }
    const roles = validateRoleClaims(raw.SynthesizedRoles);
    if (!roles) {
      return { Valid: false };
    }
    out.SynthesizedRoles = roles;
  }
  if ('MagicLinkScope' in raw && raw.MagicLinkScope !== undefined) {
    const scope = validateScopeClaim(raw.MagicLinkScope);
    if (!scope) {
      return { Valid: false };
    }
    out.MagicLinkScope = scope;
  }
  if ('WidgetID' in raw && raw.WidgetID !== undefined) {
    const widgetId = nonEmptyString(raw.WidgetID);
    if (!widgetId) {
      return { Valid: false };
    }
    out.WidgetID = widgetId;
  }
  if ('TenantContext' in raw && raw.TenantContext !== undefined) {
    const tc = validateTenantClaim(raw.TenantContext);
    if (!tc) {
      return { Valid: false };
    }
    out.TenantContext = tc;
  }
  if ('APIKeyActingContext' in raw && raw.APIKeyActingContext !== undefined) {
    const ak = validateActingClaim(raw.APIKeyActingContext);
    if (!ak) {
      return { Valid: false };
    }
    out.APIKeyActingContext = ak;
  }
  if ('APIKeyRowFilters' in raw && raw.APIKeyRowFilters !== undefined) {
    const akf = validateRowFiltersClaim(raw.APIKeyRowFilters);
    if (!akf) {
      return { Valid: false };
    }
    out.APIKeyRowFilters = akf;
  }
  if ('Impersonation' in raw && raw.Impersonation !== undefined) {
    const imp = validateImpersonationClaim(raw.Impersonation);
    if (!imp) {
      return { Valid: false };
    }
    out.Impersonation = imp;
  }
  if ('GuestShare' in raw) {
    const guest = raw.GuestShare;
    if (!IsPlainObject(guest) || !hasOnlyKeys(guest, new Set(['InviteID', 'LinkID', 'ArtifactVersionID'])) ||
        out.IsMagicLinkAnonymous !== true || out.MagicLinkScope?.ResourceType !== 'Artifacts' ||
        !IsValidUUID(out.MagicLinkScope.ResourceID ?? '') || out.WidgetID || out.Impersonation || out.APIKeyActingContext || out.APIKeyRowFilters ||
        typeof guest.InviteID !== 'string' || !IsValidUUID(guest.InviteID) ||
        typeof guest.LinkID !== 'string' || !IsValidUUID(guest.LinkID) ||
        typeof guest.ArtifactVersionID !== 'string' || !IsValidUUID(guest.ArtifactVersionID)) return { Valid: false };
    out.GuestShare = { InviteID: guest.InviteID, LinkID: guest.LinkID, ArtifactVersionID: guest.ArtifactVersionID };
  }
  return { Valid: true, Value: out };
}

/** Outcome of verifying a media-access token. */
export type MediaTokenVerifyResult =
  | { Valid: true; Claims: MediaAccessTokenClaims }
  | { Valid: false };

/**
 * Signs and verifies short-lived HS256 media-access tokens. Singleton so the
 * signing secret is stable for the process lifetime. The secret is resolved
 * lazily on first use from `MJ_BASE_ENCRYPTION_KEY`; if unset, an ephemeral
 * 32-byte secret is generated (outstanding tokens die on restart — acceptable
 * for a 4h-TTL streaming credential).
 */
export class MediaAccessKeyManager extends BaseSingleton<MediaAccessKeyManager> {
  private secret = '';
  private _initialized = false;

  // Public to satisfy BaseSingleton.getInstance's `this: new () => T` constraint.
  public constructor() {
    super();
  }

  public static get Instance(): MediaAccessKeyManager {
    return MediaAccessKeyManager.getInstance<MediaAccessKeyManager>();
  }

  /** Resolves the signing secret once, preferring the deployment's symmetric key. */
  private ensureSecret(): void {
    if (this._initialized && this.secret) {
      return;
    }
    const store = this.GetGlobalObjectStore();
    if (store && typeof store['___MEDIA_ACCESS_SECRET___'] === 'string') {
      this.secret = store['___MEDIA_ACCESS_SECRET___'];
      this._initialized = true;
      return;
    }
    const configured = process.env.MJ_BASE_ENCRYPTION_KEY?.trim();
    if (configured) {
      // Key separation: never sign tokens with the field-encryption master key itself. Derive a
      // dedicated HS256 signing key (HKDF-style HMAC expand) so a token-signing compromise and the
      // data-at-rest key stay decoupled. Tokens are short-lived, so changing the derivation only
      // invalidates in-flight URLs, exactly like a restart on the ephemeral path below.
      this.secret = createHmac('sha256', configured).update('mj-media-access-token-signing-v1').digest('base64');
    } else {
      this.secret = randomBytes(32).toString('base64');
      LogStatus(
        '[MediaAccess] No MJ_BASE_ENCRYPTION_KEY configured — generated an EPHEMERAL HS256 secret for ' +
        'media-access tokens. Outstanding media URLs will be invalidated on restart. Set ' +
        'MJ_BASE_ENCRYPTION_KEY for stable signing.',
      );
    }
    if (store) {
      store['___MEDIA_ACCESS_SECRET___'] = this.secret;
    }
    this._initialized = true;
  }

  /**
   * Mints a signed media-access token for a file + user (plus optional per-session principal
   * context such as anonymous magic-link roles or `MagicLinkScope`), expiring after `ttlHours`.
   *
   * @returns `{ Token, ExpiresAt }` — the compact JWT and its absolute expiry.
   */
  public Sign(
    fileId: string,
    userId: string,
    ttlHours: number = MEDIA_ACCESS_DEFAULT_TTL_HOURS,
    sessionContext?: MediaAccessSessionContext,
    absoluteExpiryMs?: number,
  ): { Token: string; ExpiresAt: Date } {
    this.ensureSecret();
    const claims: MediaAccessTokenClaims = {
      fileId,
      userId,
      typ: MEDIA_ACCESS_TOKEN_TYPE,
      ...(sessionContext && Object.keys(sessionContext).length > 0 ? { SessionContext: sessionContext } : {}),
    };
    if (absoluteExpiryMs !== undefined) {
      const exp = Math.floor(absoluteExpiryMs / 1000);
      if (!Number.isSafeInteger(exp) || exp * 1000 <= Date.now()) throw new Error('Invalid grant expiry.');
      return { Token: jwt.sign({ ...claims, exp }, this.secret, { algorithm: 'HS256' }), ExpiresAt: new Date(exp * 1000) };
    }
    const expiresInSeconds = Math.floor(ttlHours * 3600);
    const token = jwt.sign(claims, this.secret, { algorithm: 'HS256', expiresIn: expiresInSeconds });
    const expiresAt = new Date(Date.now() + expiresInSeconds * 1000);
    return { Token: token, ExpiresAt: expiresAt };
  }

  /**
   * Mints a signed upload staging token for a user, expiring after `ttlMinutes` (default 10 minutes).
   * When `maxBytes` is provided, the upload-stage route enforces that ceiling before and during body read.
   */
  public SignUpload(
    userId: string,
    ttlMinutes: number = 10,
    maxBytes?: number,
  ): { Token: string; ExpiresAt: Date } {
    this.ensureSecret();
    const claims: { fileId: string; userId: string; typ: typeof MEDIA_UPLOAD_ACCESS_TOKEN_TYPE; maxBytes?: number } = {
      fileId: '*',
      userId,
      typ: MEDIA_UPLOAD_ACCESS_TOKEN_TYPE,
    };
    if (maxBytes !== undefined) {
      if (!Number.isFinite(maxBytes) || maxBytes <= 0) {
        throw new Error('maxBytes must be a positive finite number');
      }
      claims.maxBytes = Math.floor(maxBytes);
    }
    const expiresInSeconds = Math.floor(ttlMinutes * 60);
    const token = jwt.sign(claims, this.secret, { algorithm: 'HS256', expiresIn: expiresInSeconds });
    const expiresAt = new Date(Date.now() + expiresInSeconds * 1000);
    return { Token: token, ExpiresAt: expiresAt };
  }

  /**
   * Verifies an upload staging token, returning its bound `MaxBytes` cap when present.
   */
  public VerifyUpload(token: string): { Valid: boolean; UserId?: string; MaxBytes?: number; Error?: string } {
    this.ensureSecret();
    try {
      const decoded = jwt.verify(token, this.secret, { algorithms: ['HS256'] });
      if (
        typeof decoded === 'object' && decoded !== null &&
        (decoded as { typ?: unknown }).typ === MEDIA_UPLOAD_ACCESS_TOKEN_TYPE &&
        typeof (decoded as { userId?: unknown }).userId === 'string'
      ) {
        const rawMaxBytes = (decoded as { maxBytes?: unknown }).maxBytes;
        if (rawMaxBytes !== undefined) {
          if (typeof rawMaxBytes !== 'number' || !Number.isFinite(rawMaxBytes) || rawMaxBytes <= 0) {
            return { Valid: false, Error: 'Invalid maxBytes claim in upload token' };
          }
          return {
            Valid: true,
            UserId: (decoded as { userId: string }).userId,
            MaxBytes: Math.floor(rawMaxBytes),
          };
        }
        return { Valid: true, UserId: (decoded as { userId: string }).userId };
      }
      return { Valid: false, Error: 'Invalid token payload format or claim mismatch' };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { Valid: false, Error: msg };
    }
  }

  /**
   * Verifies a token's signature, expiry, `typ`, and optional `SessionContext`. Returns the typed
   * claims on success. Never throws — an invalid/expired/malformed token returns `{ Valid: false }`.
   */
  public Verify(token: string): MediaTokenVerifyResult {
    this.ensureSecret();
    try {
      const decoded = jwt.verify(token, this.secret, { algorithms: ['HS256'] });
      if (
        typeof decoded === 'object' && decoded !== null &&
        (decoded as { typ?: unknown }).typ === MEDIA_ACCESS_TOKEN_TYPE &&
        typeof (decoded as { fileId?: unknown }).fileId === 'string' &&
        typeof (decoded as { userId?: unknown }).userId === 'string'
      ) {
        const d = decoded as { fileId: string; userId: string; SessionContext?: unknown };
        const validatedCtx = validateMediaSessionContext(d.SessionContext);
        if (!validatedCtx.Valid) {
          return { Valid: false };
        }
        return {
          Valid: true,
          Claims: {
            fileId: d.fileId,
            ...(validatedCtx.Value?.GuestShare && decoded.exp ? { ExpiresAtMs: decoded.exp * 1000 } : {}),
            userId: d.userId,
            typ: MEDIA_ACCESS_TOKEN_TYPE,
            ...(validatedCtx.Value ? { SessionContext: validatedCtx.Value } : {}),
          },
        };
      }
      return { Valid: false };
    } catch {
      // Signature mismatch, expiry, or malformed token — all map to "not valid".
      return { Valid: false };
    }
  }
}


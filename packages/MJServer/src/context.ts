import { IncomingMessage } from 'http';
import { createHash, timingSafeEqual } from 'crypto';
import { default as jwt } from 'jsonwebtoken';
import 'reflect-metadata';
import { Subject, firstValueFrom } from 'rxjs';
import { AuthenticationError, AuthorizationError } from 'type-graphql';
import sql from 'mssql';
import { GetSigningKeys, GetSystemUser, GetValidationOptions, VerifyUserRecord, ExtractUserInfoFromPayload } from './auth/index.js';
import { CloneUserForSessionContext } from './auth/sessionUserClone.js';
import {
  EvaluateImpersonationActorActive,
  EvaluateTargetImpersonationEligibility,
  ParseImpersonationKeyLabel,
  RunWithImpersonationSession,
  StampImpersonationSession,
} from './auth/impersonationGuard.js';
import {
  BuildImpersonationPolicyActor,
  EvaluateImpersonationTargetPolicy,
  ResolveImpersonationScopeModeByPolicy,
  ResolveImpersonationTargetPolicy,
} from './auth/impersonationTargetPolicy.js';
import { ResolveUserImpersonationConfig } from './userImpersonationConfigUnits.js';
import { EmailsMatch, ResolveUserLookupEmail, type LoginEmailResolution } from './auth/loginEmailResolution.js';
import {
  InspectPublicGuestMeetingGraphQLBody,
  IsMarkedPublicGuestMeetingRequest,
  MarkPublicGuestMeetingRequest,
  NormalizeGraphQLRoutePath,
} from './auth/publicGuestMeetingGate.js';
import { IssuerRequiresVerifiedEmail, EvaluateTokenEmailPolicy } from './auth/tokenEmailScreen.js';
import { GetAPIKeyActingContextResolver } from './auth/actingContextResolver.js';
import {
  EvaluateExternalEmailVerification,
  IsInviteOnlyMode,
  IsVerifiedEmailRequired,
  IsOptionalVerifiedProvider,
  ReadTokenEmailVerifiedStatus,
} from './auth/inviteOnlyPolicy.js';
import {
  InviteOnlyAuthenticationError,
  IsInviteOnlyAuthenticationError,
} from './auth/inviteOnlyAuthError.js';
import { TokenExpiredError, AuthProviderFactory, LocalDevProvider, MagicLinkProvider } from '@memberjunction/auth-providers';
import { AuthCache, HashAuthToken } from './cache.js';
import { userEmailMap, apiKey, mj_core_schema, configInfo } from './config.js';
import { BuildPostgreSQLConnectionConfig, PostgreSQLReadOnlyPool, ResolvePostgreSQLEndpoint, ResolvePostgreSQLReadOnlyCredentials, ResolvePostgreSQLReadOnlyEndpoints } from './postgresqlPoolSettings.js';
import { BuildBoundaryLogPayload } from './logging/boundaryLogPayload.js';
import { ServerPoolVerification } from './services/PoolVerification.js';
import { StartupLogger } from './logging/StartupLogger.js';
import { DataSourceInfo, ProviderInfo, UserPayload } from './types.js';
import type { MagicLinkScopeEntry } from './auth/magicLink/types.js';
import { ReadRequestOrigin } from './requestOrigin.js';
import { FindReadOnlyDataSource, GetReadOnlyDataSource, GetReadWriteDataSource } from './util.js';
import { ArtifactSnapshotSigner } from './artifactHosting/ArtifactSnapshotSigner.js';
import { RunWithRequestSessionId, StampProviderOriginSessionId } from './requestSessionContext.js';
import { v4 as uuidv4 } from 'uuid';
import e from 'express';
import type { RequestHandler, Request, Response, NextFunction } from 'express';
import { DatabaseProviderBase, IsAnonymousUserIdentity, IsSystemUserIdentity, UserInfo, GetDiagnosticContext, RLSSessionContext, type IMetadataProvider, type MagicLinkScope, type RemoteOpPrincipalClass, type ReturningVisitorContext, type WidgetGuestContext } from '@memberjunction/core';
import { SQLServerDataProvider, SQLServerProviderConfigData } from '@memberjunction/sqlserver-dataprovider';
import { PostgreSQLDataProvider, PostgreSQLProviderConfigData } from '@memberjunction/postgresql-dataprovider';
import { GenericDatabaseProvider, RunWithServerRequestCache } from '@memberjunction/generic-database-provider';
import { Metadata, IsValidTimeZone, TIME_ZONE_HEADER } from '@memberjunction/core';
import { IdentityClaimEngineServer } from '@memberjunction/core-entities-server';
import { NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import { UserCache, resolveDbPlatformFromEnv } from '@memberjunction/generic-database-provider';
import { GetAPIKeyEngine } from '@memberjunction/api-keys';

// ── Session / login audit (Phase 3) ───────────────────────────────────────────
// Writes one `MJ: Audit Logs` row per session establishment (and per auth failure),
// across EVERY provider, hooked at token validation below. Deduped by (iss, sub, iat)
// in a bounded, no-TTL map so a given issued token logs ONCE per process — not per
// request. (We deliberately do NOT reuse authCache for this: its 1h TTL would re-log
// long-lived sessions every hour.) Reviewers asked to audit all user access with
// timestamp/IP/browser — that payload lives in the Details JSON; the table has no
// dedicated columns. Best-effort throughout: an audit failure NEVER blocks auth.
/**
 * Memoized "is the server log level `debug`?" check for the per-request log
 * gates below. Resolved once from `telemetry.level` (the single log-level knob)
 * — config is immutable after boot, so caching is safe and keeps the hot request
 * path free of repeated config reads.
 */
let isDebugLevelCache: boolean | undefined;
function isDebugLogLevel(): boolean {
  if (isDebugLevelCache === undefined) {
    isDebugLevelCache = StartupLogger.resolveLevelFromConfig() === 'debug';
  }
  return isDebugLevelCache || GetDiagnosticContext()?.sessionId != null;
}

const SESSION_AUDIT_TYPE = 'Session Established';
const LOGIN_FAILED_AUDIT_TYPE = 'Login Failed';
const SESSION_AUDIT_CACHE_MAX = 50_000;
const sessionAuditSeen = new Map<string, number>(); // insertion-ordered → evict oldest

function sessionAuditKey(prefix: string, payload: jwt.JwtPayload | null): string {
  return `${prefix}|${payload?.iss ?? 'unknown'}|${payload?.sub ?? 'nosub'}|${payload?.iat ?? 0}`;
}

/** First-seen guard: true the first time a key is seen this process; bounds the map. */
function markSessionAuditSeen(key: string): boolean {
  if (sessionAuditSeen.has(key)) {
    return false;
  }
  if (sessionAuditSeen.size >= SESSION_AUDIT_CACHE_MAX) {
    const oldest = sessionAuditSeen.keys().next().value;
    if (oldest !== undefined) {
      sessionAuditSeen.delete(oldest);
    }
  }
  sessionAuditSeen.set(key, Date.now());
  return true;
}

let _usersEntityId: string | null | undefined; // resolved lazily; null once known-missing
function resolveUsersEntityId(): string | null {
  if (_usersEntityId === undefined) {
    const md = Metadata.Provider; // global-provider-ok: server auth path; Users entity ID is process-global metadata
    _usersEntityId = md?.EntityByName('Users')?.ID ?? md?.EntityByName('MJ: Users')?.ID ?? null;
  }
  return _usersEntityId;
}

/**
 * Writes one session/login audit row via the provider's CreateAuditLogRecord helper
 * (resolves the audit-log type by name from the in-memory cache, fire-and-forget save).
 * EntityID points at the Users entity + the user's ID as RecordID — a session event
 * is "about" the user. Full IP/UA/origin go in Details (per reviewer request); a
 * deployment may later truncate/hash them via an audit-policy knob.
 */
async function writeSessionAudit(args: {
  user: UserInfo;
  auditTypeName: string;
  status: 'Success' | 'Failed';
  payload: jwt.JwtPayload | null;
  requestContext: RequestContext | undefined;
  requestDomain: string | undefined;
  description: string;
  extraDetails?: Record<string, unknown>;
}): Promise<void> {
  try {
    // global-provider-ok: pre-context auth path; the audit-log-type cache is process-global metadata.
    const provider = Metadata.Provider as unknown as DatabaseProviderBase; // global-provider-ok: server auth audit path; runs under the server's single default provider
    const usersEntityId = resolveUsersEntityId();
    if (!provider || !usersEntityId) {
      return;
    }
    // Audit rows MUST be saved under a PRIVILEGED context. The session user may be a
    // permission-less magic-link guest with no create rights on MJ: Audit Logs — saving
    // as them silently fails the permission check (this is exactly why the built-in
    // CreateAuditLogRecord, which saves as `user`, drops guest session rows). We record
    // the real session user in UserID but write the row as the system user.
    const writer = await GetSystemUser();
    const auditType = provider.AuditLogTypes?.find(
      (t) => t?.Name?.trim().toLowerCase() === args.auditTypeName.trim().toLowerCase(),
    );
    if (!writer || !auditType) {
      return;
    }
    const details = JSON.stringify({
      provider: args.payload?.iss ?? null,
      sub: args.payload?.sub ?? null,
      iat: args.payload?.iat ?? null,
      ipAddress: args.requestContext?.ipAddress ?? null,
      userAgent: args.requestContext?.userAgent ?? null,
      origin: args.requestDomain ?? null,
      endpoint: args.requestContext?.endpoint ?? null,
      ...(args.extraDetails ?? {}),
    });
    const row = await provider.GetEntityObject('MJ: Audit Logs', writer);
    row.NewRecord();
    row.Set('UserID', args.user.ID);
    row.Set('AuditLogTypeID', auditType.ID);
    row.Set('Status', args.status);
    row.Set('EntityID', usersEntityId);
    row.Set('RecordID', args.user.ID);
    row.Set('Details', details);
    row.Set('Description', args.description);
    if (!(await row.Save())) {
      console.warn('[SessionAudit] audit row save returned false:', row.LatestResult?.CompleteMessage ?? 'unknown');
    }
  } catch (e) {
    console.warn('[SessionAudit] failed to write audit row:', e instanceof Error ? e.message : String(e));
  }
}

/**
 * Logs a session whose User record is not the identity its token carries, and returns whether that
 * is the case. Runs once per issued token (inside the session-audit dedup). A `USER_EMAIL_MAP`
 * rewrite is reported as such; any other difference means the lookup reached another person's
 * record. Anonymous magic-link sessions run as a synthetic principal by design and are skipped.
 */
function reportIdentityMismatch(loginEmail: LoginEmailResolution, sessionUser: UserInfo): boolean {
  if (sessionUser.IsMagicLinkAnonymous || EmailsMatch(loginEmail.TokenEmail, sessionUser.Email)) {
    return false;
  }
  if (loginEmail.Remapped) {
    console.warn(
      `[Auth] USER_EMAIL_MAP remapped login '${loginEmail.TokenEmail}' to '${loginEmail.LookupEmail}'; the session runs as user ${sessionUser.ID} (${sessionUser.Email})`,
    );
  } else {
    console.warn(
      `[Auth] Login identity '${loginEmail.TokenEmail ?? ''}' resolved to user ${sessionUser.ID} with a different email (${sessionUser.Email}); check the User records for this address`,
    );
  }
  return true;
}

/** Best-effort failure audit: decodes the attempted identity, dedupes, attributes to the system user. */
async function auditLoginFailure(
  bearerToken: string | undefined,
  error: unknown,
  requestContext: RequestContext | undefined,
  requestDomain: string | undefined,
): Promise<void> {
  try {
    const token = bearerToken ? bearerToken.replace('Bearer ', '') : '';
    if (!token) {
      // No credential was presented — a public/unauthenticated request (favicon, health
      // checks, anonymous GraphQL), NOT a failed login. Auditing these is pure noise.
      return;
    }
    let payload: jwt.JwtPayload | null = null;
    const decoded = jwt.decode(token);
    if (decoded && typeof decoded !== 'string') {
      payload = decoded;
    }
    // Dedup by (iss,sub,iat) when the token decodes; otherwise by the token tail so that
    // a scan presenting many DIFFERENT garbage tokens doesn't collapse into a single row.
    const key = payload ? sessionAuditKey('fail', payload) : `fail|raw|${token.slice(-24)}`;
    if (!markSessionAuditSeen(key)) {
      return; // already logged this failing identity/token — don't let a retry loop spam
    }
    // No-arg: getSystemUser pulls from the process-global UserCache (no ConnectionPool needed here).
    const systemUser = await GetSystemUser();
    if (!systemUser) {
      return;
    }
    await writeSessionAudit({
      user: systemUser,
      auditTypeName: LOGIN_FAILED_AUDIT_TYPE,
      status: 'Failed',
      payload,
      requestContext,
      requestDomain,
      description: 'Authentication failed during token validation',
      extraDetails: {
        attemptedEmail: payload && typeof payload === 'object' ? (payload as Record<string, unknown>)['email'] ?? null : null,
        reason: error instanceof Error ? error.message : String(error),
      },
    });
  } catch (e) {
    console.warn('[SessionAudit] failed to write login-failure row:', e instanceof Error ? e.message : String(e));
  }
}

// ── Phase 5: magic-link session scoping (resource scope + anonymous role synthesis) ──
// Builds the per-request UserInfo for a magic-link session, carrying:
//   • a per-session RESOURCE scope (ResourceID/ResourceType from the verified claims) so
//     resource-pinned RLS (`{{ScopeResourceID}}`) confines a share to one resource + its
//     FK-reachable dependents — the granted role stays narrow. Applies to named AND anon.
//   • for ANONYMOUS sessions only, the claimed role(s) synthesized in memory (the shared
//     Anonymous principal holds no DB roles, by design — so anon sessions can't accrete).
// Always returns a FRESH UserInfo when it sets per-session state, because the resolved
// userRecord may be a SHARED cached instance (e.g. multiple recruiters on one per-company
// link) — mutating it would leak one session's scope to another. Non-magic-link sessions,
// and named sessions with no resource scope, are returned untouched.
export function BuildMagicLinkSessionUser(userRecord: UserInfo, payload: jwt.JwtPayload): UserInfo {
  if (payload['mj_magic_link'] !== true) {
    return userRecord;
  }
  const md = Metadata.Provider; // global-provider-ok: server-side magic-link session built under the server's single default provider
  const isAnon = payload['mj_anon'] === true;
  const rawSid = payload['mj_sid'];
  const mjSid = typeof rawSid === 'string' ? rawSid.trim() : '';
  if (isAnon && !mjSid) {
    throw new AuthenticationError('Anonymous magic-link session token is missing required mj_sid claim');
  }
  const scopes = payload['mj_scopes'];

  // Per-session resource scope (single-resource share; multi-resource union is a follow-on).
  let scope: MagicLinkScope | undefined;
  if (Array.isArray(scopes)) {
    const withResource = scopes.find((s) => s && typeof s.resourceId === 'string' && s.resourceId);
    if (withResource) {
      scope = {
        ResourceID: withResource.resourceId,
        ResourceType: typeof withResource.resourceType === 'string' ? withResource.resourceType : undefined,
      };
    }
  }

  // Anonymous: synthesize the claimed role(s) (persisted nowhere). Named: keep real DB roles.
  let synthesizedRoles: { UserID: string; RoleID: string; RoleName: string }[] | undefined;
  if (isAnon) {
    const roleNames = new Set<string>();
    if (Array.isArray(scopes)) {
      for (const s of scopes) {
        if (s && typeof s.role === 'string') {
          roleNames.add(s.role);
        }
      }
    }
    if (typeof payload['mj_role'] === 'string') {
      roleNames.add(payload['mj_role'] as string);
    }
    synthesizedRoles = [];
    for (const rn of roleNames) {
      const role = md?.Roles.find((r) => r.Name?.trim().toLowerCase() === rn.trim().toLowerCase());
      if (role) {
        synthesizedRoles.push({ UserID: userRecord.ID, RoleID: role.ID, RoleName: role.Name });
      }
    }
  }

  // Returning-visitor context (RV1/RV2/RV4): carried on a widget guest token so the voice path
  // (server-created conversation) stamps the same returning-visitor anchor + resolved identity.
  const visitorContext = extractReturningVisitorContext(payload);

  // Widget-instance identity (mj_widget_id): present on every public web-widget guest token. The
  // privileged agent-dispatch path reads it to resolve the AUTHORITATIVE pinned agent for the guest
  // (so a guest can never run an arbitrary agent under the elevated server principal).
  const widgetGuestContext = extractWidgetGuestContext(payload);

  // Always clone magic-link sessions so per-session AuthMethod ('MagicLink') and optional
  // scope/visitor/widget state never mutate a shared cached UserInfo instance.
  const sessionUser = new UserInfo(md, {
    ...userRecord,
    _UserRoles: undefined,
    UserRoles: isAnon ? synthesizedRoles : userRecord.UserRoles,
  });
  sessionUser.AuthMethod = 'MagicLink';
  if (scope) {
    sessionUser.MagicLinkScope = scope;
  }
  if (visitorContext) {
    sessionUser.ReturningVisitorContext = visitorContext;
  }
  if (widgetGuestContext) {
    sessionUser.WidgetGuestContext = widgetGuestContext;
  }
  if (isAnon) {
    // Mark the session so the CurrentUser field resolver serves these synthesized roles
    // (the shared Anonymous principal holds none in the DB). See UserInfo.IsMagicLinkAnonymous.
    sessionUser.IsMagicLinkAnonymous = true;
    sessionUser.AnonymousVisitorID = mjSid;
  }
  return sessionUser;
}

/**
 * Extracts the returning-visitor context (RV1/RV2/RV4) from a widget guest token's claims, or
 * undefined when the token carries no VisitorKey (the default, remembering-off case). Used so the
 * voice path can stamp the conversation with the same anchor/identity the text path stamps client-side.
 */
function extractReturningVisitorContext(payload: jwt.JwtPayload): ReturningVisitorContext | undefined {
  const visitorKey = payload['mj_visitor_key'];
  if (typeof visitorKey !== 'string' || !visitorKey) {
    return undefined;
  }
  const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
  return {
    VisitorKey: visitorKey,
    LastConversationID: str(payload['mj_last_conversation_id']),
    LinkedEntityID: str(payload['mj_linked_entity_id']),
    LinkedRecordID: str(payload['mj_linked_record_id']),
  };
}

/**
 * Extracts the widget-instance identity (`mj_widget_id`) from a public web-widget guest token, or
 * undefined when the token carries none (every non-widget session). Carried so the privileged
 * agent-dispatch path can resolve the authoritative pinned agent for the guest from the trusted token.
 */
function extractWidgetGuestContext(payload: jwt.JwtPayload): WidgetGuestContext | undefined {
  const widgetId = payload['mj_widget_id'];
  if (typeof widgetId !== 'string' || !widgetId) {
    return undefined;
  }
  return { WidgetID: widgetId };
}

const verifyAsync = async (issuer: string, token: string): Promise<jwt.JwtPayload> =>
  new Promise((resolve, reject) => {
    const options = GetValidationOptions(issuer);
    
    if (!options) {
      reject(new Error(`No validation options found for issuer ${issuer}`));
      return;
    }

    const verifyOptions: jwt.VerifyOptions = {
      // SECURITY: explicitly pin the accepted signature algorithms to the asymmetric family.
      // The signing key here comes from the issuer's JWKS (an RSA/EC public key), so without an
      // explicit allow-list a future key-format change or library regression could reintroduce
      // classic `alg=none` / RS256->HS256 confusion attacks. Pinning fails such tokens closed.
      algorithms: ['RS256', 'RS384', 'RS512', 'ES256', 'ES384', 'ES512', 'PS256'],
    };
    if (Array.isArray(options.audience)) {
      verifyOptions.audience = options.audience as [string, ...string[]];
    } else {
      verifyOptions.audience = options.audience;
    }

    jwt.verify(token, GetSigningKeys(issuer), verifyOptions, (err, jwt) => {
      if (jwt && typeof jwt !== 'string' && !err) {
        const payload = jwt.payload ?? jwt;
        resolve(payload);
      } else {
        console.warn('Invalid token');
        reject(err);
      }
    });
  });

/**
 * Request context for API key usage logging.
 */
export interface RequestContext {
  /** The API endpoint path (e.g., '/graphql', '/mcp') */
  endpoint: string;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
  /** HTTP method (e.g., 'POST', 'GET') */
  method: string;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
  /** GraphQL operation name if available */
  operationName?: string;  // case-violation-ok-legacy-back-compat: optional, and the old name is also read off a value the checker cannot type; renaming it stays assignable and silently yields undefined
  /** Client IP address */
  ipAddress?: string;  // case-violation-ok-legacy-back-compat: optional, and the old name is also read off a value the checker cannot type; renaming it stays assignable and silently yields undefined
  /** User-Agent header */
  userAgent?: string;  // case-violation-ok-legacy-back-compat: optional, and the old name is also read off a value the checker cannot type; renaming it stays assignable and silently yields undefined
}

export const GetUserPayload = async (
  bearerToken: string,
  sessionId = 'default',
  dataSources: DataSourceInfo[],
  requestDomain?: string,
  systemApiKey?: string,
  userApiKey?: string,
  requestContext?: RequestContext,
  req?: IncomingMessage
): Promise<UserPayload> => {
  try {
    const readOnlyDataSource = GetReadOnlyDataSource(dataSources, { allowFallbackToReadWrite: true });
    const readWriteDataSource = GetReadWriteDataSource(dataSources);

    // Check for user API key first (X-API-Key header with mj_sk_* format)
    // This authenticates as the specific user who owns the API key
    if (userApiKey && userApiKey !== String(undefined)) {
      // Use system user as context for validation operations
      const systemUser = await GetSystemUser(readOnlyDataSource);
      const apiKeyEngine = GetAPIKeyEngine();
      const validationResult = await apiKeyEngine.ValidateAPIKey(
        {
          RawKey: userApiKey,
          ApplicationName: 'MJAPI', // Check if key is bound to this application
          Endpoint: requestContext?.endpoint ?? '/api',
          Method: requestContext?.method ?? 'POST',
          Operation: requestContext?.operationName ?? null,
          StatusCode: 200, // Auth succeeded if we get here
          ResponseTimeMs: undefined, // Not available at auth time
          IPAddress: requestContext?.ipAddress ?? null,
          UserAgent: requestContext?.userAgent ?? null,
        },
        systemUser
      );

      if (validationResult.IsValid && validationResult.User && validationResult.APIKeyId) {
        // Get the user from UserCache in O(1) to ensure UserRoles is properly populated
        // The validationResult.User from APIKeyEngine doesn't include UserRoles
        const cachedUser = UserCache.Instance.UserByID(validationResult.User.ID);

        // Use cached user if available, otherwise fall back to the validation result
        const resolvedUser = cachedUser || validationResult.User;

        // Built-in System, Anonymous, and inactive accounts cannot authenticate via user API keys (mj_sk_*).
        // Server-to-server system calls must use the deployment x-mj-api-key header.
        const scheduledSystemEmails = configInfo.scheduledJobs?.systemUserEmail
          ? [configInfo.scheduledJobs.systemUserEmail]
          : [];
        if (
          !resolvedUser.IsActive ||
          IsSystemUserIdentity(resolvedUser, scheduledSystemEmails) ||
          IsAnonymousUserIdentity(resolvedUser)
        ) {
          throw new AuthenticationError('Invalid API key');
        }

        // ALWAYS clone before stamping per-session state: the resolved user is
        // very often the SHARED UserCache instance, and stamping it in place
        // leaks one session's row-filter bindings / acting context to every
        // concurrent session of the same user (same pattern as
        // BuildMagicLinkSessionUser — see sessionUserClone.ts).
        const userRecord = CloneUserForSessionContext(resolvedUser);

        // Inspect the validated MJ: API Keys record directly from ValidateAPIKey (single lookup),
        // falling back to ValidateKeyByHash ONLY when a mock/older engine omits APIKey — and
        // strictly FAIL CLOSED when the key record cannot be read so an impersonation key can
        // NEVER fall through as an unguarded regular API key on a revoke race or failed RunView.
        let keyEntity = validationResult.APIKey;
        if (!keyEntity) {
          if (!validationResult.APIKeyHash) {
            throw new AuthenticationError('Invalid API key');
          }
          const keyLookup = await apiKeyEngine.ValidateKeyByHash(validationResult.APIKeyHash, systemUser);
          if (!keyLookup?.Valid || !keyLookup.APIKey) {
            throw new AuthenticationError('Invalid API key');
          }
          keyEntity = keyLookup.APIKey;
        }
        const rawKeyExpiryMs = keyEntity.ExpiresAt ? new Date(keyEntity.ExpiresAt).getTime() : NaN;
        const apiKeyExpiresAtMs = Number.isFinite(rawKeyExpiryMs) ? rawKeyExpiryMs : undefined;

        const parsedImpersonation = ParseImpersonationKeyLabel(keyEntity.Label);
        let impersonationSession: UserPayload['impersonationSession'] | undefined;
        if (parsedImpersonation) {
          if (
            parsedImpersonation.format === 'v1' &&
            parsedImpersonation.targetUserId &&
            !UUIDsEqual(parsedImpersonation.targetUserId, userRecord.ID)
          ) {
            throw new AuthenticationError('Invalid API key');
          }

          // Mid-session TOCTOU protection: re-verify on every request that the target user has NOT
          // been promoted to Owner, Administrator, Developer, Integration, or User Impersonation.
          const md = Metadata.Provider; // global-provider-ok: pre-context auth path
          const targetRoleNames = (userRecord.UserRoles ?? [])
            .map((ur) => (ur.Role ?? '').trim())
            .filter(Boolean);
          const targetRoleIds = new Set(
            (userRecord.UserRoles ?? [])
              .map((ur) => (ur.RoleID ? NormalizeUUID(ur.RoleID) : ''))
              .filter(Boolean)
          );
          const eligibility = EvaluateTargetImpersonationEligibility(
            {
              ID: userRecord.ID,
              Name: userRecord.Name,
              Email: userRecord.Email,
              Type: userRecord.Type,
              IsActive: userRecord.IsActive,
              RoleNames: targetRoleNames,
              RoleIDs: targetRoleIds,
            },
            {
              actorUserId: parsedImpersonation.actorUserId,
              systemUserId: systemUser?.ID ?? null,
              authorizations: md?.Authorizations ?? [],
              authorizationRoles: md?.AuthorizationRoles ?? [],
            }
          );
          if (!eligibility.Eligible) {
            throw new AuthenticationError('Impersonated target user is no longer eligible for impersonation');
          }

          // Evaluate host-registered eligibility policy and scopeMode ceiling on every request.
          const impConfig = ResolveUserImpersonationConfig();
          const { policy: targetPolicy, isCustomPolicy } = ResolveImpersonationTargetPolicy();
          let effectiveScopeMode = impConfig.scopeMode;
          let actorForCeiling: ReturnType<typeof CloneUserForSessionContext> | undefined;

          let cachedActor = parsedImpersonation.actorUserId
            ? UserCache.Instance.UserByID(parsedImpersonation.actorUserId)
            : undefined;
          // Always re-verify the impersonating operator still holds User Impersonation authorization
          // (and direct ActAs write auth when readOnly is false) on every v1 impersonated request.
          if (parsedImpersonation.format === 'v1') {
            const actorStatus = EvaluateImpersonationActorActive(
              parsedImpersonation.actorUserId ? cachedActor : undefined,
              parsedImpersonation.readOnly,
              md,
              { requireConfiguredAuthorizations: true }
            );
            if (!actorStatus.allowed) {
              throw new AuthenticationError(actorStatus.reason ?? 'Impersonating operator is not authorized');
            }
          }

          if (isCustomPolicy || impConfig.scopeMode === 'targetWithinActor') {
            if (!parsedImpersonation.actorUserId) {
              throw new AuthenticationError(
                'Impersonation key lacks actor identity required by policy or scopeMode'
              );
            }
            if (!cachedActor || cachedActor.IsActive === false) {
              throw new AuthenticationError(
                'Impersonating operator account is missing or inactive'
              );
            }
            const clonedActor = CloneUserForSessionContext(cachedActor);
            if (isCustomPolicy) {
              const policyActor = BuildImpersonationPolicyActor(clonedActor);
              const policyTarget = {
                ID: userRecord.ID,
                Email: userRecord.Email ?? null,
                Name: userRecord.Name ?? null,
                Type: userRecord.Type ?? null,
                RoleNames: targetRoleNames,
                RoleIDs: targetRoleIds,
              };
              const policyContext = {
                Provider: readOnlyDataSource,
                PrivilegedUser: systemUser,
              };
              const policyDecision = await EvaluateImpersonationTargetPolicy(
                targetPolicy,
                policyActor,
                policyTarget,
                policyContext
              );
              if (!policyDecision.allowed) {
                throw new AuthenticationError(
                  'Impersonated target user is no longer permitted by the configured target policy'
                );
              }
              effectiveScopeMode = await ResolveImpersonationScopeModeByPolicy(
                targetPolicy,
                policyActor,
                policyTarget,
                impConfig.scopeMode,
                policyContext
              );
            }
            if (effectiveScopeMode === 'targetWithinActor') {
              actorForCeiling = clonedActor;
            }
          }

          impersonationSession = StampImpersonationSession(userRecord, {
            apiKeyId: validationResult.APIKeyId,
            mode: parsedImpersonation.mode,
            readOnly: parsedImpersonation.readOnly,
            actorUserId: parsedImpersonation.actorUserId,
            targetUserId: userRecord.ID,
            expiresAtMs: apiKeyExpiresAtMs,
            scopeMode: effectiveScopeMode,
            ...(actorForCeiling ? { actorUser: actorForCeiling } : {}),
          });
        }

        // Row-filter bindings for this key, rebuilt PER REQUEST from the
        // APIKeysEngineBase cache (staleness envelope = scopeCacheTTLMs, same
        // as scope enforcement). Consumed by
        // EntityInfo.GetEffectiveRowFilterWhereClause at every RLS enforcement
        // point — outside the role-RLS exemption. Throws (fail closed) if the
        // engine's base cache has not loaded yet.
        userRecord.APIKeyRowFilters = apiKeyEngine.GetRowFilterBindingsForKey(validationResult.APIKeyId);

        // Acting context: values are deployment-supplied via the registered
        // resolver (plan §5.8) — server-derived only, never client input. No
        // resolver (the default) means no acting context, and any filter
        // requiring {{Acting*}} tokens fails closed.
        const actingResolver = GetAPIKeyActingContextResolver();
        if (actingResolver) {
          userRecord.APIKeyActingContext =
            (await actingResolver(req, userRecord, validationResult.APIKeyId)) ?? undefined;
        }

        userRecord.AuthMethod = 'APIKey';
        return {
          userRecord,
          email: userRecord.Email,
          sessionId,
          AuthMethod: 'APIKey',
          apiKeyId: validationResult.APIKeyId,
          apiKeyHash: validationResult.APIKeyHash,
          ...(apiKeyExpiresAtMs !== undefined ? { apiKeyExpiresAtMs } : {}),
          ...(impersonationSession ? { impersonationSession } : {}),
        };
      }

      // MJ API key validation failed - use generic message to prevent enumeration
      throw new AuthenticationError('Invalid API key');
    }

    // Check for system API key (x-mj-api-key header)
    // This authenticates as the system user for system-level operations
    if (systemApiKey && systemApiKey != String(undefined)) {
      // SECURITY: compare the superadmin system API key in constant time. A plain `===`
      // short-circuits on the first differing byte, leaking a timing side-channel that could
      // be used to recover the key byte-by-byte. Hash both sides to fixed-length digests so
      // timingSafeEqual never throws on length mismatch and the comparison is length-agnostic.
      const systemKeyDigest = createHash('sha256').update(String(systemApiKey)).digest();
      const providedKeyDigest = createHash('sha256').update(String(apiKey)).digest();
      if (timingSafeEqual(systemKeyDigest, providedKeyDigest)) {
        const resolvedSystemUser = await GetSystemUser(readOnlyDataSource);
        const systemUser = CloneUserForSessionContext(resolvedSystemUser);
        systemUser.AuthMethod = 'System';
        return {
          userRecord: systemUser,
          email: systemUser.Email,
          sessionId,
          isSystemUser: true,
          AuthMethod: 'System',
          apiKey,
        };
      }
      throw new AuthenticationError('Invalid system API key');
    }

    const token = bearerToken.replace('Bearer ', '');

    if (!token) {
      // No log here — an anonymous/unauthenticated request is routine (a health check, a
      // CORS preflight-adjacent probe, a client that hasn't finished its auth handshake
      // yet), not exceptional. `createUnifiedAuthMiddleware`'s catch block below is the
      // single place that decides how (and whether) to log this — same as `TokenExpiredError`.
      throw new AuthenticationError('Missing token');
    }

    const authCacheKey = HashAuthToken(token);
    const cachedAuth = AuthCache.get(authCacheKey);
    const payload =
      cachedAuth && typeof cachedAuth === 'object'
        ? cachedAuth
        : jwt.decode(token);
    if (!payload || typeof payload === 'string') {
      throw new AuthenticationError('Invalid token payload');
    }

    const expiryDate = new Date((payload.exp ?? 0) * 1000);
    if (expiryDate.getTime() <= Date.now()) {
      // Log at warn level since token expiration is expected behavior (long-lived browser sessions)
      console.warn(`Token expired at ${expiryDate.toISOString()} - client should refresh`);
      throw new TokenExpiredError(expiryDate);
    }

    if (!cachedAuth) {
      const issuer = payload.iss;
      if (!issuer) {
        console.warn('No issuer claim on token');
        throw new AuthenticationError('Missing issuer claim on token');
      }

      // Verify issuer is supported
      const factory = AuthProviderFactory.Instance;
      if (!factory.getByIssuer(issuer)) {
        console.warn(`Unsupported issuer: ${issuer}`);
        throw new AuthenticationError(`Unsupported authentication provider: ${issuer}`);
      }

      await verifyAsync(issuer, token);
      AuthCache.set(authCacheKey, payload);
    }

    // Enforce global invite-only / verified-email gate before user lookup/provisioning.
    const issuer = typeof payload.iss === 'string' ? payload.iss : undefined;
    const matchedProvider = issuer ? AuthProviderFactory.Instance.getByIssuer(issuer) : undefined;
    const allProvidersForIssuer = issuer ? AuthProviderFactory.Instance.getAllByIssuer(issuer) : [];
    const isMagicLink = payload['mj_magic_link'] === true &&
      typeof MagicLinkProvider === 'function' && matchedProvider instanceof MagicLinkProvider &&
      allProvidersForIssuer.length > 0 && allProvidersForIssuer.every(provider => provider instanceof MagicLinkProvider);
    const isLocalDev = payload.aud === 'mj-local-dev' && !!issuer?.endsWith('/local-dev') &&
      typeof LocalDevProvider === 'function' && matchedProvider instanceof LocalDevProvider &&
      allProvidersForIssuer.length > 0 && allProvidersForIssuer.every(provider => provider instanceof LocalDevProvider);
    const internal = isMagicLink || isLocalDev;
    const globalRequired = IsVerifiedEmailRequired(configInfo.userHandling);
    if (globalRequired) {
      const emailVerification = EvaluateExternalEmailVerification({
        Payload: payload,
        UserHandling: configInfo.userHandling,
        ProviderName: matchedProvider?.name,
        VerifiedInternalIdentity: internal,
        Issuer: issuer,
      });
      if (emailVerification.Allowed === false && 'Reason' in emailVerification) {
        const activeSetting = IsInviteOnlyMode(configInfo.userHandling)
          ? 'userHandling.inviteOnly'
          : 'userHandling.requireVerifiedEmail';
        console.warn(`Token refused by ${activeSetting} (provider '${matchedProvider?.name ?? 'unknown'}'): ${emailVerification.Reason}`);
        throw new InviteOnlyAuthenticationError(emailVerification.Reason);
      }
    }

    // Use provider to extract user information
    const userInfo = ExtractUserInfoFromPayload(payload);
    // Refuses an email the IdP marks as not verified, before the user lookup and auto-create.
    const providerRequired = IssuerRequiresVerifiedEmail(issuer);
    const screened = EvaluateTokenEmailPolicy(payload, userInfo, {
      Required: globalRequired || providerRequired,
      AllowMissingClaim: !providerRequired && IsOptionalVerifiedProvider(configInfo.userHandling, matchedProvider?.name, issuer),
      VerifiedInternalIdentity: internal,
    });
    if (!screened.Claims) {
      const activeSetting = providerRequired
        ? `authProvider '${matchedProvider?.name ?? 'unknown'}' requireVerifiedEmail`
        : (globalRequired ? 'userHandling.requireVerifiedEmail' : 'email verification policy');
      console.warn(`Token refused by ${activeSetting}: ${screened.Reason}`);
      throw new AuthenticationError('Email address not verified');
    }
    const loginEmail = ResolveUserLookupEmail(screened.Claims, userEmailMap);
    const email = loginEmail.LookupEmail;

    const scheduledSystemEmails = configInfo.scheduledJobs?.systemUserEmail
      ? [configInfo.scheduledJobs.systemUserEmail]
      : [];
    const isValidAnonymousMagicLink = isMagicLink === true && payload['mj_anon'] === true;
    if (IsSystemUserIdentity(email, scheduledSystemEmails)) {
      throw new AuthenticationError('System principal cannot authenticate via bearer token');
    }
    if (IsAnonymousUserIdentity(email) && !isValidAnonymousMagicLink) {
      throw new AuthenticationError('Anonymous principal requires a valid anonymous magic-link session');
    }

    const userRecord = await VerifyUserRecord(
      email, 
      userInfo.firstName, 
      userInfo.lastName, 
      requestDomain, 
      readWriteDataSource
    );

    if (userRecord) {
      if (IsSystemUserIdentity(userRecord, scheduledSystemEmails)) {
        throw new AuthenticationError('System principal cannot authenticate via bearer token');
      }
      if (IsAnonymousUserIdentity(userRecord) && !isValidAnonymousMagicLink) {
        throw new AuthenticationError('Anonymous principal requires a valid anonymous magic-link session');
      }
    }

    if (!userRecord) {
      if (IsInviteOnlyMode(configInfo.userHandling)) {
        throw new InviteOnlyAuthenticationError('Invite-only sign-in refused: no invited user account exists for this email.');
      }
      console.error(`User ${email} not found`);
      throw new AuthorizationError();
    } else if (!userRecord.IsActive) {
      if (IsInviteOnlyMode(configInfo.userHandling)) {
        throw new InviteOnlyAuthenticationError('Invite-only sign-in refused: the invited user account is inactive.');
      }
      console.error(`User ${email} found but inactive`);
      throw new AuthorizationError();
    }

    // Claims authorizer: for anonymous magic-link sessions, replace the role-less
    // Anonymous principal with an in-memory UserInfo carrying the claimed role(s), so
    // the session enforces exactly the link's granted scope (no DB accretion). No-op
    // for everything else.
    const sessionUser = isMagicLink ? BuildMagicLinkSessionUser(userRecord, payload) : userRecord;

    // Debug-only confirmation of a freshly verified token. It names the user by ID only.
    if (!cachedAuth && isDebugLogLevel()) {
      console.log(`Valid token: user ${sessionUser.ID}`);
    }

    // Session-established audit — once per issued token (deduped), fire-and-forget so
    // it never adds latency to the request. The dedup mark is set synchronously here.
    if (markSessionAuditSeen(sessionAuditKey('sess', payload))) {
      const identityMismatch = reportIdentityMismatch(loginEmail, sessionUser);
      void writeSessionAudit({
        user: sessionUser,
        auditTypeName: SESSION_AUDIT_TYPE,
        status: 'Success',
        payload,
        requestContext,
        requestDomain,
        description: identityMismatch
          ? `Session established via ${payload.iss ?? 'unknown provider'}: token identity '${loginEmail.TokenEmail ?? ''}' runs as user '${sessionUser.Email}'`
          : `Session established via ${payload.iss ?? 'unknown provider'}`,
        extraDetails: {
          tokenEmail: loginEmail.TokenEmail ?? null,
          lookupEmail: loginEmail.LookupEmail ?? null,
          resolvedUserEmail: sessionUser.Email ?? null,
          remappedByUserEmailMap: loginEmail.Remapped,
          identityMismatch,
        },
      });
    }

    // Normalized verification status from the verified payload (`email_verified` or Entra ID `xms_edov`).
    const emailVerified = ReadTokenEmailVerifiedStatus(payload);

    // Automatic claim-on-login — once per issued token (deduped, own prefix so it can't eat the
    // audit's first-seen slot), fire-and-forget so it never adds latency. Discovers pending
    // MJ: Identity Claims addressed to this user's email and redeems each through the FULL
    // RedeemClaim gate (email/verification rules, atomic CAS, driver error handling), passing
    // the IdP's email_verified assertion so an unverified email can never auto-claim.
    // Anonymous magic-link guests are skipped: their principal is synthetic and per-session.
    if (sessionUser.Email && !sessionUser.IsMagicLinkAnonymous && markSessionAuditSeen(sessionAuditKey('claims', payload))) {
      // Pre-context auth path: per-request providers do not exist yet here, so the global is the
      // only provider available — same posture as every other pre-context call on this path.
      // The allowlist marker has to sit on the reference line itself; MultiProviderCompliance
      // matches per-line, so a marker on its own line above is invisible to the scanner.
      const claimProvider = Metadata.Provider as unknown as IMetadataProvider; // global-provider-ok: pre-context auth path
      if (claimProvider) {
        void IdentityClaimEngineServer.Instance.AutoClaimForUser(sessionUser, claimProvider, { EmailVerified: emailVerified }).catch(
          (err) => console.warn(`Auto-claim on login failed for ${sessionUser.Email}: ${err instanceof Error ? err.message : err}`),
        );
      }
    }

    const tokenExpiresAtMs =
      typeof payload.exp === 'number' && Number.isFinite(payload.exp) ? payload.exp * 1000 : undefined;
    const magicLinkScopes =
      internal && Array.isArray(payload['mj_scopes'])
        ? (payload['mj_scopes'] as MagicLinkScopeEntry[])
        : undefined;

    const authMethod: RemoteOpPrincipalClass = payload['mj_magic_link'] === true ? 'MagicLink' : 'UserJWT';
    const stampedSessionUser =
      authMethod === 'MagicLink' ? sessionUser : CloneUserForSessionContext(sessionUser);
    stampedSessionUser.AuthMethod = authMethod;

    return {
      userRecord: stampedSessionUser,
      email: stampedSessionUser.Email,
      sessionId,
      AuthMethod: authMethod,
      emailVerified,
      ...(tokenExpiresAtMs !== undefined ? { tokenExpiresAtMs } : {}),
      ...(magicLinkScopes ? { magicLinkScopes } : {}),
    };
  } catch (error) {
    // An anonymous request presenting no credentials at all (a health check, a CORS
    // preflight-adjacent probe, a client mid-handshake) is routine, same as an expired
    // long-lived session — neither is a bug worth a raw console dump here. Both still
    // propagate (audited below, in the "missing token" case) so the single call site
    // that actually decides final logging/response policy — createUnifiedAuthMiddleware's
    // catch block — sees the real error instead of a generic, indistinguishable one.
    const isMissingToken = error instanceof Error && error.message === 'Missing token';
    if (!(error instanceof TokenExpiredError) && !isMissingToken) {
      console.error(error);
    }
    if (error instanceof TokenExpiredError) {
      throw error; // expected for long-lived sessions; not a failure worth auditing
    }
    // Best-effort failure audit (token scanning / brute-force signal). Never blocks auth.
    void auditLoginFailure(bearerToken, error, requestContext, requestDomain);
    if (isMissingToken || IsInviteOnlyAuthenticationError(error)) {
      throw error; // preserve explicit missing-token and invite-only refusal messages
    }
    throw new AuthenticationError('Unable to authenticate user');
  }
};

/** @deprecated Use {@link GetUserPayload}. */
export const getUserPayload = GetUserPayload;

/**
 * Extracts auth headers and builds a RequestContext from an Express request.
 * Shared by both the unified auth middleware and the WebSocket context.
 */
/**
 * Extracts the hostname from a request `Origin` header using the WHATWG `URL` API (replacing the
 * deprecated, security-flagged `url.parse()` — Node DEP0169). Returns `undefined` for a missing,
 * empty, or unparseable origin, matching the prior `url.parse().hostname ?? undefined` semantics.
 */
function parseRequestHostname(origin: string | undefined): string | undefined {
  if (!origin) {
    return undefined;
  }
  try {
    return new URL(origin).hostname || undefined;
  } catch {
    return undefined;
  }
}

/**
 * The caller's IANA time zone from the `x-mj-timezone` header, or undefined when the header is
 * absent, repeated, or names no zone this runtime knows (callers then use UTC).
 */
function readTimeZoneHeader(req: IncomingMessage): string | undefined {
  const value = req.headers[TIME_ZONE_HEADER];
  return typeof value === 'string' && IsValidTimeZone(value) ? value : undefined;
}

function readSingleAuthHeader(req: IncomingMessage, headerName: string): string {
  const raw = req.headers[headerName];
  if (raw === undefined) {
    return '';
  }
  if (Array.isArray(raw)) {
    const distinct = Array.from(new Set(raw.map((v) => v.trim()).filter(Boolean)));
    if (distinct.length > 1) {
      throw new AuthenticationError(`Conflicting duplicate '${headerName}' headers`);
    }
    return distinct[0] ?? '';
  }
  return raw.trim();
}

function extractAuthInputs(req: IncomingMessage): {
  bearerToken: string;
  sessionId: string;
  requestDomain: string | undefined;
  systemApiKey: string;
  userApiKey: string;
  requestContext: RequestContext;
  timeZone: string | undefined;
} {
  const sessionIdRaw = req.headers['x-session-id'];
  const requestDomain = parseRequestHostname(req.headers.origin);
  const sessionId = sessionIdRaw ? sessionIdRaw.toString() : '';
  const bearerToken = readSingleAuthHeader(req, 'authorization');
  const systemApiKey = readSingleAuthHeader(req, 'x-mj-api-key');
  const primaryUserApiKey = readSingleAuthHeader(req, 'x-api-key');
  const altUserApiKey = readSingleAuthHeader(req, 'x-mj-user-api-key');
  if (primaryUserApiKey && altUserApiKey && primaryUserApiKey !== altUserApiKey) {
    throw new AuthenticationError('Conflicting user API key headers');
  }
  const userApiKey = primaryUserApiKey || altUserApiKey;
  const expressReq = req as e.Request;

  const requestContext: RequestContext = {
    endpoint: expressReq.path || expressReq.url || '/api',
    method: expressReq.method || 'POST',
    operationName: undefined,
    ipAddress: expressReq.ip || expressReq.socket?.remoteAddress || undefined,
    userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : undefined,
  };

  return {
    bearerToken,
    sessionId,
    requestDomain,
    systemApiKey,
    userApiKey,
    requestContext,
    timeZone: readTimeZoneHeader(req),
  };
}

/**
 * Creates a single Express middleware that authenticates ALL routes.
 *
 * On success, attaches `req.userPayload` (UserPayload) and `req['mjUser']` (UserInfo)
 * so downstream middleware and route handlers can read the authenticated user without
 * re-authenticating. On failure, returns 401.
 *
 * Register OAuth callback routes BEFORE this middleware so they remain unauthenticated.
 */
/**
 * Resolves whether an unauthenticated Express request targets the public guest meeting GraphQL
 * subset (`ResolveGuestMeetingPreview`, `StartGuestMeetingSession`, `RequestWaitingRoomAdmission`,
 * `PollGuestAdmissionStatus`, `PostWaitingRoomLobbyMessage`) without presenting any auth headers.
 */
async function tryAllowAnonymousGuestMeetingGraphQL(
  req: Request,
  res: Response,
  normalizedGraphqlPath: string,
): Promise<boolean> {
  if (req.method !== 'POST') {
    return false;
  }
  const expressReq = req as e.Request;
  if (NormalizeGraphQLRoutePath(expressReq.path || expressReq.url) !== normalizedGraphqlPath) {
    return false;
  }
  const contentTypeRaw = req.headers?.['content-type'];
  const contentType = typeof contentTypeRaw === 'string' ? contentTypeRaw.toLowerCase() : '';
  if (expressReq.body === undefined) {
    if (!contentType.includes('application/json') || typeof (expressReq as { on?: unknown }).on !== 'function') {
      return false;
    }
    try {
      await new Promise<void>((resolve, reject) => {
        e.json({ limit: '50mb' })(expressReq, res, (err?: unknown) => (err ? reject(err) : resolve()));
      });
    } catch {
      return false;
    }
  }
  const enabled = configInfo?.magicLink?.meetingGuestSharing?.enabled ?? true;
  if (!InspectPublicGuestMeetingGraphQLBody(expressReq.body, Boolean(enabled))) {
    return false;
  }
  MarkPublicGuestMeetingRequest(expressReq);
  return true;
}

export function CreateUnifiedAuthMiddleware(
  dataSources: DataSourceInfo[],
  options?: { graphqlRootPath?: string }
): RequestHandler {
  const normalizedGraphqlPath = NormalizeGraphQLRoutePath(options?.graphqlRootPath ?? '/');
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    // Skip CORS preflight requests — OPTIONS requests never carry credentials
    // and must pass through to the downstream cors() middleware to get proper headers.
    if (req.method === 'OPTIONS') {
      next();
      return;
    }

    try {
      const { bearerToken, sessionId, requestDomain, systemApiKey, userApiKey, requestContext, timeZone } =
        extractAuthInputs(req);

      // Allow strictly unauthenticated requests ONLY for the 5 AST-verified public guest meeting operations.
      // Any caller supplying a bearer token, session ID, or API key is ALWAYS verified normally so invalid
      // credentials are never downgraded to an anonymous session.
      if (!bearerToken && !sessionId && !systemApiKey && !userApiKey) {
        if (await tryAllowAnonymousGuestMeetingGraphQL(req, res, normalizedGraphqlPath)) {
          next();
          return;
        }
      }

      const userPayload = await GetUserPayload(
        bearerToken,
        sessionId,
        dataSources,
        requestDomain,
        systemApiKey,
        userApiKey,
        requestContext,
        req
      );

      if (!userPayload) {
        res.status(401).json({ error: 'Invalid token' });
        return;
      }
      if (timeZone) {
        userPayload.TimeZone = timeZone;
      }

      // Attach to request for downstream consumers
      req.userPayload = userPayload;
      // Standard Express convention and MJ REST convention
      (req as unknown as Record<string, unknown>)['user'] = userPayload;
      (req as unknown as Record<string, unknown>)['mjUser'] = userPayload.userRecord;

      const proceed = (): void => {
        const invokeNext = (): void => {
          if (typeof RunWithRequestSessionId === 'function') {
            RunWithRequestSessionId(userPayload.sessionId, () => next());
          } else {
            next();
          }
        };
        RLSSessionContext.Instance.RunWithUser(userPayload.userRecord, () =>
          typeof RunWithServerRequestCache === 'function'
            ? RunWithServerRequestCache(invokeNext)
            : invokeNext()
        );
      };
      RunWithImpersonationSession(userPayload.impersonationSession, proceed);
    } catch (error) {
      if (error instanceof TokenExpiredError) {
        res.status(401).json({
          errors: [{
            message: 'Token expired',
            extensions: { code: 'JWT_EXPIRED' }
          }]
        });
        return;
      }
      // An unauthenticated request presenting no credentials at all is routine (health
      // checks, CORS preflight-adjacent probes, a client mid-handshake) — same category as
      // TokenExpiredError above, not a bug to surface with a full stack trace. Anything else
      // (a malformed/tampered token, an invalid system API key) is still logged in full below,
      // since those ARE worth a human's attention. Checked by message rather than
      // `instanceof AuthenticationError` — `type-graphql`'s class can resolve to a distinct
      // copy across module/bundler boundaries, where `instanceof` silently never matches.
      if (error instanceof Error && error.message === 'Missing token') {
        res.status(401).json({ error: 'Authentication required' });
        return;
      }
      if (IsInviteOnlyAuthenticationError(error)) {
        res.status(401).json({ error: error.message });
        return;
      }
      console.error('Auth error:', error);
      res.status(401).json({ error: 'Authentication failed' });
    }
  };
}

/** @deprecated Use {@link CreateUnifiedAuthMiddleware}. */
export function createUnifiedAuthMiddleware(
  dataSources: DataSourceInfo[]
): RequestHandler {
  return CreateUnifiedAuthMiddleware(dataSources);
}

/**
 * Creates the GraphQL context from an already-authenticated request.
 *
 * The unified auth middleware has already resolved `req.userPayload` before this runs.
 * This function reads the payload and creates per-request database providers.
 */
export const ContextFunction =
  ({ setupComplete$, dataSource, dataSources }: { setupComplete$: Subject<unknown>; dataSource: sql.ConnectionPool, dataSources: DataSourceInfo[] }) => {
    let isSetupComplete = false;
    let setupSub: { unsubscribe(): void } | undefined;
    setupSub = setupComplete$.subscribe({
      next: () => {
        isSetupComplete = true;
        setupSub?.unsubscribe();
      },
    });
    if (isSetupComplete) {
      setupSub.unsubscribe();
    }

    return async ({ req }: { req: IncomingMessage }) => {
      if (!isSetupComplete) {
        await firstValueFrom(setupComplete$); // wait for setup to complete before processing the request
        isSetupComplete = true;
      }

      // Log the GraphQL operation for debugging (skip introspection noise)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const reqAny = req as any;
      const operationName: string | undefined = reqAny.body?.operationName;
      // Per-request GraphQL boundary line — debug-only. Kept (not deleted) so the
      // data is available when an operator opts into debug, but off by default.
      if (operationName !== 'IntrospectionQuery' && isDebugLogLevel()) {
        console.dir(BuildBoundaryLogPayload(operationName), { depth: null, breakLength: 200 });
      }

      // Auth already happened in the unified auth middleware — just read the result
      const expressReq = req as e.Request;
      let userPayload = expressReq.userPayload;
      if (!userPayload) {
        const guestEnabled = Boolean(configInfo?.magicLink?.meetingGuestSharing?.enabled ?? true);
        if (
          IsMarkedPublicGuestMeetingRequest(expressReq) &&
          InspectPublicGuestMeetingGraphQLBody(reqAny.body, guestEnabled)
        ) {
          userPayload = {
            email: '',
            userRecord: undefined,
            sessionId: `public-guest-meeting-${uuidv4()}`,
            isAnonymousGuestMeeting: true,
            AuthMethod: 'PublicAnonymous',
          };
        } else {
          throw new AuthenticationError('No user payload — auth middleware may not have run');
        }
      }

      if (Metadata.Provider.Entities.length === 0 ) { // global-provider-ok: diagnostic warning about global provider state
        console.warn('WARNING: No entities found in global/shared metadata, this can often be due to the use of **global** Metadata/RunView/DB Providers in a multi-user environment. Check your code to make sure you are using the providers passed to you in AppContext by MJServer and not calling new Metadata() new RunView() new RunQuery() and similar patterns as those are unstable at times in multi-user server environments!!!'); // global-provider-ok: diagnostic warning text mentions the anti-pattern by name
      }

      const materializedProviders: DatabaseProviderBase[] = [];
      const providers = await createLazyOrEagerPerRequestProviders(
        dataSource,
        dataSources,
        userPayload.sessionId,
        materializedProviders,
      );

      const responseEmitter = expressReq.res as { once?: (event: string, listener: () => void) => void } | undefined;
      responseEmitter?.once?.('close', () => {
        for (const provider of materializedProviders) {
          provider.DetachInvalidationListeners();
        }
        materializedProviders.length = 0;
      });

      const hasRawApiKeyHeader = Boolean(
        (typeof req.headers['x-api-key'] === 'string' && req.headers['x-api-key'].trim()) ||
        (Array.isArray(req.headers['x-api-key']) && req.headers['x-api-key'].length > 0) ||
        (typeof req.headers['x-mj-user-api-key'] === 'string' && req.headers['x-mj-user-api-key'].trim()) ||
        (Array.isArray(req.headers['x-mj-user-api-key']) && req.headers['x-mj-user-api-key'].length > 0)
      );

      return {
        dataSource,
        dataSources,
        userPayload,
        providers,
        ClientIp: expressReq.ip,
        RequestOrigin: ReadRequestOrigin(req.headers.origin),
        UserAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : undefined,
        HasRawApiKeyHeader: hasRawApiKeyHeader,
      };
    };
  };

/**
 * Propagates process-wide native RLS session-stamping configuration from `Metadata.Provider`
 * onto a newly created per-request or read-only provider so per-request GraphQL providers
 * sharing the same database pool never silently run unstamped when stamping is enabled.
 */
function inheritRLSSessionStampingConfig(provider: DatabaseProviderBase): void {
  const globalProvider = Metadata.Provider; // global-provider-ok: per-request providers inherit process-wide RLS stamping configuration
  if (globalProvider instanceof GenericDatabaseProvider && provider instanceof GenericDatabaseProvider) {
    provider.CopyRLSSessionStampingConfigFrom(globalProvider);
  }
}

function stampAndTrackMaterializedProvider(
  provider: DatabaseProviderBase,
  sessionId: string | undefined,
  materializedProviders: DatabaseProviderBase[],
): DatabaseProviderBase {
  inheritRLSSessionStampingConfig(provider);
  if (typeof StampProviderOriginSessionId === 'function') {
    StampProviderOriginSessionId(provider, sessionId);
  }
  new ArtifactSnapshotSigner().Register(provider);
  materializedProviders.push(provider);
  return provider;
}

/**
 * Builds lazy per-request `ProviderInfo[]` descriptors for PostgreSQL when global metadata,
 * `LocalCacheManager`, and the shared PG pool(s) are warm in memory, deferring provider
 * instantiation until a resolver actually accesses a given provider type.
 */
export function TryBuildLazyPostgresProviders(
  sessionId: string | undefined,
  materializedProviders: DatabaseProviderBase[],
): ProviderInfo[] | null {
  const primaryProvider = Metadata.Provider as unknown as { DatabaseConnection?: import('pg').Pool }; // global-provider-ok: bootstrap (per-connection PG pool sharing)
  const primaryPool = primaryProvider?.DatabaseConnection;
  if (
    typeof PostgreSQLDataProvider.CanConfigureFromGlobalSync !== 'function' ||
    !PostgreSQLDataProvider.CanConfigureFromGlobalSync(primaryPool)
  ) {
    return null;
  }

  const readOnlyPool = PostgreSQLReadOnlyPool.Instance.Pool;
  const adhocReadOnlyPool = PostgreSQLReadOnlyPool.Instance.AdhocPool;
  const credentials = ResolvePostgreSQLReadOnlyCredentials(configInfo);
  if (readOnlyPool && credentials && !PostgreSQLDataProvider.CanConfigureFromGlobalSync(readOnlyPool)) {
    return null;
  }
  if (adhocReadOnlyPool && credentials && !PostgreSQLDataProvider.CanConfigureFromGlobalSync(adhocReadOnlyPool)) {
    return null;
  }

  const endpoint = ResolvePostgreSQLEndpoint();

  const buildRwSync = (): DatabaseProviderBase => {
    const pgConfig = new PostgreSQLProviderConfigData(
      BuildPostgreSQLConnectionConfig(endpoint, configInfo.databaseSettings, 'api'),
      mj_core_schema,
      0,
      undefined,
      undefined,
      false,
    );
    pgConfig.ConcurrencyCheck = configInfo.databaseSettings?.concurrencyCheck ?? 'off';
    pgConfig.DeltaUpdates = configInfo.databaseSettings?.deltaUpdates ?? true;
    pgConfig.LoadQueryMetadata = configInfo.databaseSettings?.loadQueryMetadata ?? false;
    const pgProvider = new PostgreSQLDataProvider();
    if (!pgProvider.ConfigureFromGlobalSync(pgConfig, primaryPool!)) {
      throw new Error('PostgreSQLDataProvider.ConfigureFromGlobalSync failed after readiness check');
    }
    return stampAndTrackMaterializedProvider(pgProvider, sessionId, materializedProviders);
  };

  const buildRoSync = (pool: import('pg').Pool, purpose: 'read-only' | 'adhoc-read-only'): DatabaseProviderBase => {
    const roConfig = new PostgreSQLProviderConfigData(
      readOnlyConnectionConfig(purpose),
      mj_core_schema,
      0,
      undefined,
      undefined,
      false,
    );
    const roProvider = new PostgreSQLDataProvider();
    if (!roProvider.ConfigureFromGlobalSync(roConfig, pool)) {
      throw new Error(`PostgreSQLDataProvider.ConfigureFromGlobalSync (${purpose}) failed after readiness check`);
    }
    ServerPoolVerification.Apply({ Provider: roProvider, Pool: pool, Purpose: purpose === 'read-only' ? 'ReadOnly' : 'AdhocReadOnly' });
    return stampAndTrackMaterializedProvider(roProvider, sessionId, materializedProviders);
  };

  let rwInstance: DatabaseProviderBase | null = null;
  let roInstance: DatabaseProviderBase | null = null;
  let adhocRoInstance: DatabaseProviderBase | null = null;

  const lazyProviders: ProviderInfo[] = [
    {
      type: 'Read-Write',
      get provider(): DatabaseProviderBase {
        if (!rwInstance) {
          rwInstance = buildRwSync();
        }
        return rwInstance;
      },
    },
  ];

  if (readOnlyPool && credentials) {
    lazyProviders.push({
      type: 'Read-Only',
      get provider(): DatabaseProviderBase {
        if (!roInstance) {
          roInstance = buildRoSync(readOnlyPool, 'read-only');
        }
        return roInstance;
      },
    });
  }

  if (adhocReadOnlyPool && credentials) {
    lazyProviders.push({
      type: 'Adhoc-Read-Only',
      get provider(): DatabaseProviderBase {
        if (!adhocRoInstance) {
          adhocRoInstance = buildRoSync(adhocReadOnlyPool, 'adhoc-read-only');
        }
        return adhocRoInstance;
      },
    });
  }

  return lazyProviders;
}

function tryBuildLazySqlServerProviders(
  dataSource: sql.ConnectionPool,
  dataSources: DataSourceInfo[],
  sessionId: string | undefined,
  materializedProviders: DatabaseProviderBase[],
): ProviderInfo[] | null {
  if (resolveDbPlatformFromEnv() === 'postgresql') {
    return TryBuildLazyPostgresProviders(sessionId, materializedProviders);
  }

  const buildRwSync = (): DatabaseProviderBase | null => {
    const config = new SQLServerProviderConfigData(dataSource, mj_core_schema, 0, undefined, undefined, false);
    config.ConcurrencyCheck = configInfo.databaseSettings?.concurrencyCheck ?? 'off';
    config.DeltaUpdates = configInfo.databaseSettings?.deltaUpdates ?? true;
    config.LoadQueryMetadata = configInfo.databaseSettings?.loadQueryMetadata ?? false;
    const sqlProvider = new SQLServerDataProvider();
    if (!sqlProvider.ConfigureFromGlobalSync(config)) {
      return null;
    }
    return stampAndTrackMaterializedProvider(sqlProvider, sessionId, materializedProviders);
  };

  let readOnlyPool: sql.ConnectionPool | null = null;
  try {
    readOnlyPool = FindReadOnlyDataSource(dataSources);
  } catch {
    readOnlyPool = null;
  }

  if (
    typeof SQLServerDataProvider.CanConfigureFromGlobalSync !== 'function' ||
    !SQLServerDataProvider.CanConfigureFromGlobalSync(dataSource)
  ) {
    return null;
  }
  if (readOnlyPool && !SQLServerDataProvider.CanConfigureFromGlobalSync(readOnlyPool)) {
    return null;
  }

  const buildRoSync = (): DatabaseProviderBase | null => {
    if (!readOnlyPool) {
      return null;
    }
    const rConfig = new SQLServerProviderConfigData(readOnlyPool, mj_core_schema, 0, undefined, undefined, false);
    const roProvider = new SQLServerDataProvider();
    if (!roProvider.ConfigureFromGlobalSync(rConfig)) {
      return null;
    }
    ServerPoolVerification.Apply({ Provider: roProvider, Pool: readOnlyPool, Purpose: 'ReadOnly' });
    return stampAndTrackMaterializedProvider(roProvider, sessionId, materializedProviders);
  };

  let rwInstance: DatabaseProviderBase | null = null;
  let roInstance: DatabaseProviderBase | null = null;

  const lazyProviders: ProviderInfo[] = [
    {
      type: 'Read-Write',
      get provider(): DatabaseProviderBase {
        if (!rwInstance) {
          rwInstance = buildRwSync() as DatabaseProviderBase;
        }
        return rwInstance;
      },
    },
  ];

  if (readOnlyPool) {
    lazyProviders.push({
      type: 'Read-Only',
      get provider(): DatabaseProviderBase {
        if (!roInstance) {
          roInstance = buildRoSync() as DatabaseProviderBase;
        }
        return roInstance;
      },
    });
  }

  return lazyProviders;
}

async function createLazyOrEagerPerRequestProviders(
  dataSource: sql.ConnectionPool,
  dataSources: DataSourceInfo[],
  sessionId: string | undefined,
  materializedProviders: DatabaseProviderBase[],
): Promise<ProviderInfo[]> {
  const lazy = tryBuildLazySqlServerProviders(dataSource, dataSources, sessionId, materializedProviders);
  if (lazy) {
    return lazy;
  }
  const eager = await createPerRequestProviders(dataSource, dataSources);
  for (const entry of eager) {
    stampAndTrackMaterializedProvider(entry.provider, sessionId, materializedProviders);
  }
  return eager;
}

/** @deprecated Use {@link ContextFunction}. */
export const contextFunction = ContextFunction;

/**
 * Creates per-request DatabaseProviderBase instances for the GraphQL context.
 * Handles both SQL Server and PostgreSQL paths.
 */
async function createPerRequestProviders(
  dataSource: sql.ConnectionPool,
  dataSources: DataSourceInfo[]
): Promise<Array<{ provider: DatabaseProviderBase; type: 'Read-Write' | 'Read-Only' | 'Adhoc-Read-Only' }>> {
  const isPostgres = resolveDbPlatformFromEnv() === 'postgresql';

  let p: DatabaseProviderBase;
  if (isPostgres) {
    p = await createPostgresProvider();
  } else {
    const config = new SQLServerProviderConfigData(dataSource, mj_core_schema, 0, undefined, undefined, false);
    config.ConcurrencyCheck = configInfo.databaseSettings?.concurrencyCheck ?? 'off';
    config.DeltaUpdates = configInfo.databaseSettings?.deltaUpdates ?? true;
    config.LoadQueryMetadata = configInfo.databaseSettings?.loadQueryMetadata ?? false;
    const sqlProvider = new SQLServerDataProvider();
    await sqlProvider.Config(config);
    p = sqlProvider as unknown as DatabaseProviderBase;
  }

  inheritRLSSessionStampingConfig(p);
  const providers: Array<{ provider: DatabaseProviderBase; type: 'Read-Write' | 'Read-Only' | 'Adhoc-Read-Only' }> = [
    { provider: p, type: 'Read-Write' }
  ];

  const rp = await CreateReadOnlyProvider(dataSources);
  if (rp) {
    providers.push({ provider: rp, type: 'Read-Only' });
  }

  if (isPostgres) {
    const adhocRo = await tryCreatePostgresReadOnlyProvider(PostgreSQLReadOnlyPool.Instance.AdhocPool, 'adhoc-read-only');
    if (adhocRo) {
      inheritRLSSessionStampingConfig(adhocRo);
      providers.push({ provider: adhocRo, type: 'Adhoc-Read-Only' });
    }
  }

  return providers;
}

/**
 * Opens a provider on the read-only database login, for the current platform. Resolves null when no
 * read-only login is configured; it never falls back to the read-write pool.
 * @param dataSources the data sources MJAPI opened at startup
 */
export async function CreateReadOnlyProvider(dataSources: DataSourceInfo[]): Promise<DatabaseProviderBase | null> {
  const roProvider = resolveDbPlatformFromEnv() === 'postgresql'
    ? await tryCreatePostgresReadOnlyProvider(PostgreSQLReadOnlyPool.Instance.Pool, 'read-only')
    : await tryCreateReadOnlyProvider(dataSources);
  if (roProvider) {
    inheritRLSSessionStampingConfig(roProvider);
  }
  return roProvider;
}

/**
 * Creates a PostgreSQL per-request provider, sharing the connection pool
 * from the primary provider to avoid pool exhaustion.
 */
async function createPostgresProvider(): Promise<DatabaseProviderBase> {
  const pgProvider = new PostgreSQLDataProvider();
  const pgConfig = new PostgreSQLProviderConfigData(
    BuildPostgreSQLConnectionConfig(ResolvePostgreSQLEndpoint(), configInfo.databaseSettings, 'api'),
    mj_core_schema,
    0,
    undefined,
    undefined,
    false, // use existing metadata from global provider
  );
  pgConfig.ConcurrencyCheck = configInfo.databaseSettings?.concurrencyCheck ?? 'off';
  pgConfig.DeltaUpdates = configInfo.databaseSettings?.deltaUpdates ?? true;
  pgConfig.LoadQueryMetadata = configInfo.databaseSettings?.loadQueryMetadata ?? false;

  // Share the connection pool from the primary provider to avoid pool exhaustion
  const primaryProvider = Metadata.Provider as unknown as { DatabaseConnection?: import('pg').Pool }; // global-provider-ok: bootstrap (per-connection PG pool sharing)
  if (primaryProvider?.DatabaseConnection) {
    await pgProvider.ConfigWithSharedPool(pgConfig, primaryProvider.DatabaseConnection);
  } else {
    await pgProvider.Config(pgConfig);
  }

  return pgProvider;
}

/**
 * Creates a read-only PostgreSQL per-request provider on one of the read-only pools MJAPI opened
 * at startup with the read-only login. Returns null when no read-only pool/login is configured, so
 * the caller never falls back to the read-write pool.
 */
async function tryCreatePostgresReadOnlyProvider(
  readOnlyPool: import('pg').Pool | null,
  purpose: 'read-only' | 'adhoc-read-only',
): Promise<DatabaseProviderBase | null> {
  const credentials = ResolvePostgreSQLReadOnlyCredentials(configInfo);
  if (!readOnlyPool || !credentials) {
    return null;
  }

  const provider = await createPgReadProvider(readOnlyPool, purpose);
  ServerPoolVerification.Apply({ Provider: provider, Pool: readOnlyPool, Purpose: purpose === 'read-only' ? 'ReadOnly' : 'AdhocReadOnly' });
  return provider;
}

function readOnlyConnectionConfig(purpose: 'read-only' | 'adhoc-read-only') {
  const credentials = ResolvePostgreSQLReadOnlyCredentials(configInfo);
  if (!credentials) throw new Error('Missing read-only credentials.');
  const endpoints = ResolvePostgreSQLReadOnlyEndpoints({ ...ResolvePostgreSQLEndpoint(), ...credentials }, configInfo.databaseSettings);
  return BuildPostgreSQLConnectionConfig(purpose === 'read-only' ? endpoints.Application : endpoints.Adhoc, configInfo.databaseSettings, purpose);
}

async function createPgReadProvider(pool: import('pg').Pool, purpose: 'read-only' | 'adhoc-read-only') {
  const provider = new PostgreSQLDataProvider();
  const config = new PostgreSQLProviderConfigData(readOnlyConnectionConfig(purpose), mj_core_schema, 0, undefined, undefined, false);
  if (!await provider.ConfigWithSharedPool(config, pool)) throw new Error('Read-only provider configuration failed.');
  inheritRLSSessionStampingConfig(provider);
  return provider;
}

async function createSqlReadProvider(pool: sql.ConnectionPool) {
  const provider = new SQLServerDataProvider();
  const config = new SQLServerProviderConfigData(pool, mj_core_schema, 0, undefined, undefined, false);
  if (!await provider.Config(config)) throw new Error('Read-only provider configuration failed.');
  inheritRLSSessionStampingConfig(provider);
  return provider;
}

async function tryCreateReadOnlyProvider(dataSources: DataSourceInfo[]): Promise<DatabaseProviderBase | null> {
  const pool = FindReadOnlyDataSource(dataSources);
  if (!pool) return null;
  const provider = await createSqlReadProvider(pool);
  ServerPoolVerification.Apply({ Provider: provider, Pool: pool, Purpose: 'ReadOnly' });
  return provider;
}

/** Probe dedicated login and replica pools before exposing request factories. */
export async function VerifyReadOnlyPools(dataSources: DataSourceInfo[]): Promise<void> {
  if (resolveDbPlatformFromEnv() === 'postgresql') {
    const pools = PostgreSQLReadOnlyPool.Instance;
    await Promise.all([pools.Pool, pools.AdhocPool].map(async (pool, index) => {
      if (!pool) return;
      const provider = await createPgReadProvider(pool, index === 0 ? 'read-only' : 'adhoc-read-only');
      await ServerPoolVerification.Verify({
        Provider: provider, Pool: pool, Purpose: index === 0 ? 'ReadOnly' : 'AdhocReadOnly',
      }, configInfo.rlsEnforcement);
    }));
  } else {
    const pool = FindReadOnlyDataSource(dataSources);
    if (pool) {
      const provider = await createSqlReadProvider(pool);
      await ServerPoolVerification.Verify({ Provider: provider, Pool: pool, Purpose: 'ReadOnly' }, configInfo.rlsEnforcement);
    }
  }
}

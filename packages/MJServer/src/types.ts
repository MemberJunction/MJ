import { AggregateExpression, CompositeKey, DatabaseProviderBase, RunViewParameters, UserInfo, ViewPropertyValues } from '@memberjunction/core';
import { MJUserViewEntityExtended } from '@memberjunction/core-entities';
import { GraphQLSchema } from 'graphql';
import sql from 'mssql';
import { GetSystemUser } from './auth/index.js';
import type { ImpersonationSessionInfo } from './auth/impersonationGuard.js';
import type { MagicLinkScopeEntry } from './auth/magicLink/types.js';
import { MJEvent, MJEventType, MJGlobal } from '@memberjunction/global';

/**
 * Augment Express Request to include MJ auth properties set by the unified auth middleware.
 */
declare module 'express' {
  interface Request {
    /** Set by the unified auth middleware after successful authentication */
    userPayload?: UserPayload;
  }
}

export type UserPayload = {
  email: string;
  userRecord: any;
  sessionId: string;
  isSystemUser?: boolean;
  /**
   * True only for unauthenticated guest requests verified by the AST allowlist for public
   * meeting guest operations (`ResolveGuestMeetingPreview`, `StartGuestMeetingSession`,
   * `RequestWaitingRoomAdmission`, `PollGuestAdmissionStatus`, `PostWaitingRoomLobbyMessage`).
   * Carries no `userRecord`, no email, and is rejected by `@RefuseScopeLimitedPrincipals()`.
   */
  isAnonymousGuestMeeting?: boolean;
  apiKey?: string;
  /** ID of the MJ API key used for authentication (when using mj_sk_* format keys) */
  apiKeyId?: string;
  /** SHA-256 hash of the MJ API key (used for scope authorization) */
  apiKeyHash?: string;
  /** Expiration timestamp in epoch milliseconds (`APIKey.ExpiresAt.getTime()`) when authenticated via an expiring MJ API key. */
  apiKeyExpiresAtMs?: number;
  /**
   * Immutable server-stamped impersonation session metadata when authenticated via a temporary
   * `MJ-Impersonation:` API key. Never populated from client input.
   */
  impersonationSession?: ImpersonationSessionInfo;
  /**
   * The IdP's OIDC `email_verified` assertion from the verified JWT, when present.
   * Three-state: `true` (IdP vouched for the email), `false` (IdP explicitly says the email is
   * unverified — security-sensitive flows must not trust an email match), `undefined` (the IdP
   * omits the claim, or auth was via API key / magic link). Consumed by identity-claim
   * redemption; do not treat `undefined` as `false`.
   */
  emailVerified?: boolean;
  /** Verified JWT expiration timestamp in epoch milliseconds (`payload.exp * 1000`), when authenticated by JWT. */
  tokenExpiresAtMs?: number;
  /** Raw Magic Link scopes (`mj_scopes` claim) carried on Magic Link session JWTs. */
  magicLinkScopes?: MagicLinkScopeEntry[];
  /**
   * Deeply frozen copy of the verified JWT claims (`iss`, `sub`, `org_id`, `tid`, `hd`, etc.)
   * from the signature-verified bearer token presented on the request. Populated ONLY on the
   * verified JWT authentication path (never on API-key or system-key paths) so downstream
   * middleware and identity-directory policy checks can inspect verified tenant claims without
   * re-parsing raw headers.
   *
   * Describes the presented bearer token rather than `userRecord` after elevation (for example,
   * a payload elevated by `ElevateUserPayload` still carries the guest's presented token claims
   * while `userRecord` is the elevated principal).
   */
  jwtClaims?: Readonly<Record<string, unknown>>;
  /**
   * Set only on a payload elevated by `ElevateUserPayload`: the principal the elevated user stands in for (a public
   * widget guest). The run's own records are written as `userRecord`, but the guest's conversation is written as
   * this user, because only a conversation's owner (or a grantee) may write its messages (MJ#4791).
   */
  ElevatedFrom?: UserInfo;
  /**
   * The caller's IANA time zone, from the request's `x-mj-timezone` header, when it names a zone
   * this runtime knows. Undefined when the header is absent or invalid; callers then use UTC. The
   * view and query resolvers pass it on as `RunViewParams.TimeZone` / `RunQueryParams.TimeZone`.
   */
  TimeZone?: string;
};

/**
 * AppContext is the context object that is passed to all resolvers.
 */
export type AppContext = {
  /**
   * The default and backwards compatible connection pool.
   */
  dataSource: sql.ConnectionPool;
  userPayload: UserPayload;
  queryRunner?: sql.Request;
  /**
   * Array of connection pools that have additional information about their intended use e.g. Admin, Read-Write, Read-Only.
   */
  dataSources: DataSourceInfo[];

  /**
   * Per-request DatabaseProviderBase instances  
   */
  providers: Array<ProviderInfo>;

  /**
   * The caller's network address as Express resolved it (`req.ip`, which honours the app's
   * `trust proxy` setting). Present for HTTP requests; absent on WebSocket (subscription) contexts.
   * Used only to key abuse limits (e.g. realtime verification sends) — never as an identity.
   */
  ClientIp?: string;

  /**
   * The request's `Origin` header as a normalized origin — scheme, host and port, lowercased, no
   * trailing slash (e.g. `https://app.example.com:8443`). Normalized by `NormalizeOrigin`, the same
   * helper the realtime widget allowlist uses, so it compares to allowlist entries normalized the
   * same way with plain string equality. Ports are kept as sent; browsers omit default ports.
   *
   * Undefined when the request sent no `Origin` (server-to-server calls, many same-origin GETs),
   * sent the opaque `null` origin, or sent a value that is not an http(s) origin. Always absent on
   * WebSocket (subscription) contexts. Treat undefined as "origin unknown": an allowlist check
   * must fail closed on it.
   */
  RequestOrigin?: string;

  /**
   * Caller `User-Agent` HTTP header when available (HTTP requests only; absent on WebSocket contexts).
   * Recorded in security audit logs (e.g., `User Impersonation Started` / `Denied`).
   */
  UserAgent?: string;

  /**
   * True when the raw HTTP request included an `x-api-key` or `x-mj-user-api-key` header.
   * Used as a defense-in-depth anti-smuggling check on control-plane resolvers so dual-header
   * requests (`Authorization: Bearer ...` + `x-api-key: ...`) can never reach impersonation APIs.
   */
  HasRawApiKeyHeader?: boolean;
};

export class ProviderInfo {
  provider: DatabaseProviderBase;  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
  type: 'Admin' | 'Read-Write' | 'Read-Only' | 'Adhoc-Read-Only' | 'Other';  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
}

export class DataSourceInfo  {
  dataSource: sql.ConnectionPool;  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
  host: string;  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
  port: number;  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
  instance?: string;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member
  database: string;  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
  userName: string;  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
  type: "Admin" | "Read-Write" | "Read-Only" | "Other";  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply

  constructor(init: {dataSource: sql.ConnectionPool, type: "Admin" | "Read-Write" | "Read-Only" | "Other", host: string, port: number, database: string, userName: string} ) {
    this.dataSource = init.dataSource;
    this.host = init.host;
    this.port = init.port;
    this.database = init.database;
    this.userName = init.userName;
    this.type = init.type;
  }
};

export type DirectiveBuilder = {
  typeDefs: string;
  transformer: (schema: GraphQLSchema) => GraphQLSchema;
};

export type RunViewGenericParams = {
  viewInfo: MJUserViewEntityExtended;
  provider: DatabaseProviderBase;
  extraFilter: string;
  orderBy: string;
  userSearchString: string;
  excludeUserViewRunID?: string;
  overrideExcludeFilter?: string;
  saveViewResults?: boolean;
  fields?: string[];
  ignoreMaxRows?: boolean;
  maxRows?: number;
  startRow?: number;
  /**
   * Keyset (seek) pagination cursor — see {@link RunViewParams.AfterKey}.
   * When set, the entity must have a single-column PK; throws AfterKeyNotSupportedError otherwise.
   */
  afterKey?: CompositeKey;
  excludeDataFromAllPriorViewRuns?: boolean;
  forceAuditLog?: boolean;
  auditLogDescription?: string;
  resultType?: string;
  userPayload?: UserPayload;
  aggregates?: AggregateExpression[];
  /**
   * When true, the server-side cache layer is bypassed for this view run —
   * neither the pre-check cache lookup nor the post-query cache write
   * happens. Propagated to `RunViewParams.BypassCache`.
   */
  bypassCache?: boolean;
  /**
   * Optional source-of-truth selector for entities that have a base-view materialization.
   * 'Materialized' routes the read to the entity's materialized wrapper view; defaults to 'Live'.
   * Propagated to `RunViewParams.DataSource`.
   */
  dataSource?: 'Live' | 'Materialized';
  /**
   * When true, binary fields (`varbinary` / `bytea`, as base64 strings) are returned.
   * Propagated to `RunViewParams.IncludeBinaryFields`.
   */
  includeBinaryFields?: boolean;
  /**
   * When true, no count runs to populate `TotalRowCount`, which comes back undefined.
   * Propagated to `RunViewParams.SkipTotalRowCount`.
   */
  skipTotalRowCount?: boolean;
  /**
   * Optional registered Alternate Base View logical Name (from `EntityAlternateBaseView.Name`)
   * for this entity. Propagated to `RunViewParams.AlternateBaseView`.
   */
  alternateBaseView?: string;
  /**
   * The client's values for a stored view's properties. Propagated to `RunViewParams.Properties`.
   * There is deliberately no server-properties field: those are set only by server code.
   */
  properties?: ViewPropertyValues;
  /**
   * Named parameter values referenced as `@paramName` in `ExtraFilter`.
   * Propagated to `RunViewParams.Parameters`.
   */
  parameters?: RunViewParameters;
  /**
   * Optional JSON-encoded `CompositeFilterDescriptor` for structured filtering.
   * Parsed into `RunViewParams.Filter`.
   */
  filter?: string;
};


export class MJServerEvent {
  type: 'setupComplete' | 'requestReceived' | 'requestCompleted' | 'requestFailed';  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
  dataSources: DataSourceInfo[];  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
  userPayload: UserPayload;  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
  systemUser: UserInfo;  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
}

export const MJ_SERVER_EVENT_CODE = 'MJ_SERVER_EVENT';

export async function RaiseEvent(type: MJServerEvent['type'], dataSources: DataSourceInfo[], userPayload: UserPayload, component?: any) {
  const event = new MJServerEvent();
  event.type = type;
  event.dataSources = dataSources;
  event.userPayload = userPayload;
  event.systemUser = await GetSystemUser();

  const mje = new MJEvent();
  mje.args = event;
  mje.component = component;
  mje.event = MJEventType.ComponentEvent;
  mje.eventCode = MJ_SERVER_EVENT_CODE;
  MJGlobal.Instance.RaiseEvent(mje);
}

/** @deprecated Use {@link RaiseEvent}. */
export async function raiseEvent(type: MJServerEvent['type'], dataSources: DataSourceInfo[], userPayload: UserPayload, component?: any) {
  return RaiseEvent(type, dataSources, userPayload, component);
}
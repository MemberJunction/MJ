/**
 * API Key Authorization Interfaces
 * @module @memberjunction/api-keys
 */

import type { APIKeyActingContext, APIKeyRowFilterBinding } from '@memberjunction/core';
import type { MJAPIKeyEntity } from '@memberjunction/core-entities';

// =========================================================================
// API KEY GENERATION AND MANAGEMENT INTERFACES
// =========================================================================

/**
 * Result of generating a new API key
 */
export interface GeneratedAPIKey {
    /** The raw API key (show to user once, never store) */
    Raw: string;
    /** SHA-256 hash of the key (store in database) */
    Hash: string;
}

/**
 * Parameters for creating a new API key
 */
export interface CreateAPIKeyParams {
    /** User ID the key belongs to */
    UserId: string;
    /** Label for identifying the key */
    Label: string;
    /** Optional description */
    Description?: string;
    /** Optional expiration date */
    ExpiresAt?: Date;
}

/**
 * Result of creating a new API key
 */
export interface CreateAPIKeyResult {
    /** Whether creation succeeded */
    Success: boolean;
    /** The raw API key (only returned on success, show to user once) */
    RawKey?: string;
    /** The database ID of the created API key */
    APIKeyId?: string;
    /** Error message if creation failed */
    Error?: string;
}

/**
 * Options for validating an API key
 */
export interface APIKeyValidationOptions {
    /** The raw API key to validate */
    RawKey: string;
    /**
     * Optional application ID to check binding.
     * If provided, validation will check if the key is authorized for this specific application.
     * Keys bound to specific apps will fail validation if used with a different app.
     * Keys with no app bindings (global keys) will pass validation for any app.
     */
    ApplicationId?: string;
    /**
     * Optional application name (alternative to ApplicationId).
     * Will be looked up to get the ApplicationId.
     */
    ApplicationName?: string;
    /** Optional endpoint for logging */
    Endpoint?: string;
    /** Optional HTTP method for logging */
    Method?: string;
    /** Optional operation name for logging */
    Operation?: string;
    /** Optional status code for logging */
    StatusCode?: number;
    /** Optional response time in ms for logging */
    ResponseTimeMs?: number;
    /** Optional client IP address for logging */
    IPAddress?: string;
    /** Optional client user agent for logging */
    UserAgent?: string;
}

/**
 * Result of validating an API key
 */
export interface APIKeyValidationResult {
    /** Whether the key is valid */
    IsValid: boolean;
    /** The user context if valid */
    User?: import('@memberjunction/core').UserInfo;
    /** The API key ID if valid */
    APIKeyId?: string;
    /** The SHA-256 hash of the validated API key.
     * Provided so callers can use it for subsequent Authorize() calls
     * without re-hashing the raw key.
     */
    APIKeyHash?: string;
    /**
     * The validated `MJ: API Keys` entity record returned from the single hash lookup
     * performed during `ValidateAPIKey`. Callers can inspect `Label`, `ExpiresAt`, etc.
     * directly without a second lookup or TOCTOU race.
     */
    APIKey?: MJAPIKeyEntity;
    /** Error message if invalid */
    Error?: string;
}

// =========================================================================
// AUTHORIZATION INTERFACES
// =========================================================================

/**
 * Request for authorization evaluation
 */
export interface AuthorizationRequest {
    /** The API key ID (from validated key) */
    APIKeyId: string;
    /** The user ID associated with the API key */
    UserId: string;
    /** The application ID making the request */
    ApplicationId: string;
    /** The scope path being requested (e.g., 'view:run', 'agent:execute') */
    ScopePath: string;
    /** The specific resource being accessed (e.g., entity name, agent name) */
    Resource: string;
    /** Optional additional context */
    Context?: Record<string, unknown>;
    /**
     * Server-derived acting context for this request. Consumed when a matching
     * allow rule carries a RowFilterID whose filter references {{Acting*}} tokens:
     * every required token must be supplied here with a type-valid value or the
     * request is DENIED (fail closed, reason names the token).
     *
     * TRUST BOUNDARY: values must originate server-side (a verified session token,
     * a server-side lookup, a trusted upstream assertion) — never from a
     * client-supplied header, argument, or GraphQL variable.
     */
    ActingContext?: APIKeyActingContext;
}

/**
 * One entry of the effective row filter recorded on an {@link AuthorizationResult}
 * for observability. Enforcement happens at the data layer via
 * `EntityInfo.GetEffectiveRowFilterWhereClause` — this is the audit-trail answer
 * to "what could this request actually see", never the enforcement contract.
 */
export interface EffectiveFilterEntry {
    /** Name of the entity the filter constrains (the rule's exact ResourcePattern). */
    EntityName: string;
    /** ID of the referenced Row Level Security Filter. */
    FilterID: string;
    /** The filter's template text (principal-independent — tokens unresolved). */
    FilterText: string;
}

/**
 * Result of authorization evaluation
 */
export interface AuthorizationResult {
    /** Whether access is allowed */
    Allowed: boolean;
    /** Human-readable reason for the decision */
    Reason: string;
    /** The app-level rule that matched (if any) */
    MatchedAppRule?: ScopeRuleMatch;
    /** The key-level rule that matched (if any). For compatibility this remains the
     *  HIGHEST-PRIORITY matching allow rule even though evaluation no longer stops there. */
    MatchedKeyRule?: ScopeRuleMatch;
    /** All rules evaluated during the check */
    EvaluatedRules: EvaluatedRule[];
    /**
     * RowFilterIDs carried by EVERY matching key-level allow rule (deduped, sorted
     * for determinism). A higher-priority unfiltered allow rule cannot shadow a
     * lower-priority filtered one — most-restrictive-wins, so all matching allow
     * rules' filters are collected. Empty/absent when no matching allow rule
     * carries a filter.
     */
    MatchedRowFilterIDs?: string[];
    /**
     * Row-filter bindings resolved from the matching filtered allow rules
     * (entity + permission type + filter). Populated only on an Allowed result
     * for a key whose matching rules carry row filters. These are the same
     * bindings `context.ts` stamps onto the per-request UserInfo for data-layer
     * enforcement.
     */
    RowFilterBindings?: APIKeyRowFilterBinding[];
    /**
     * Observability record of the effective row filter for this authorization —
     * what the usage log records and what a consumer inspects when debugging.
     * NOT the enforcement contract: enforcement is the data layer
     * (`EntityInfo.GetEffectiveRowFilterWhereClause`).
     */
    EffectiveFilter?: EffectiveFilterEntry[];
}

/**
 * A matched scope rule
 */
export interface ScopeRuleMatch {
    /** Rule ID */
    Id: string;
    /** Scope ID */
    ScopeId: string;
    /** Scope full path */
    ScopePath: string;
    /** Resource pattern that matched */
    Pattern: string | null;
    /** Pattern type */
    PatternType: 'Include' | 'Exclude';
    /** Whether this is a deny rule */
    IsDeny: boolean;
    /** Rule priority */
    Priority: number;
    /** Row filter carried by this rule (null = unfiltered, the pre-existing behavior) */
    RowFilterID: string | null;
}

/**
 * Details of a rule evaluation
 */
export interface EvaluatedRule {
    /** Which level this rule came from */
    Level: 'application' | 'key';
    /** The rule that was evaluated */
    Rule: ScopeRuleMatch;
    /** Whether the pattern matched the resource */
    Matched: boolean;
    /** The specific pattern that matched (from comma-separated list) */
    PatternMatched: string | null;
    /** Result of this rule evaluation */
    Result: 'Allowed' | 'Denied' | 'NoMatch';
}

/**
 * Scope rule from database (app or key level)
 */
export interface ScopeRule {
    /** Rule ID */
    ID: string;
    /** Scope ID */
    ScopeID: string;
    /** Scope full path */
    FullPath: string;
    /** Resource pattern (glob) */
    ResourcePattern: string | null;
    /** Pattern type */
    PatternType: 'Include' | 'Exclude';
    /** Is this a deny rule */
    IsDeny: boolean;
    /** Priority (higher = evaluated first) */
    Priority: number;
    /** Optional FK into the RowLevelSecurityFilter catalog — the row restriction this grant carries */
    RowFilterID: string | null;
}

/**
 * Application scope ceiling rule
 */
export interface ApplicationScopeRule extends ScopeRule {
    /** Application ID */
    ApplicationID: string;
}

/**
 * API key scope rule
 */
export interface KeyScopeRule extends ScopeRule {
    /** API Key ID */
    APIKeyID: string;
}

// =========================================================================
// USAGE LOGGING INTERFACES
// =========================================================================

/**
 * Usage log entry for audit trail
 */
export interface UsageLogEntry {
    /** API Key ID */
    APIKeyId: string;
    /** Application ID */
    ApplicationId: string | null;
    /** Endpoint accessed */
    Endpoint: string;
    /** Operation performed */
    Operation: string | null;
    /** HTTP method */
    Method: string;
    /** HTTP status code */
    StatusCode: number;
    /** Response time in ms */
    ResponseTimeMs: number | null;
    /** Client IP address */
    IPAddress: string | null;
    /** Client user agent */
    UserAgent: string | null;
    /** Resource that was requested */
    RequestedResource: string | null;
    /** Scopes that were evaluated */
    ScopesEvaluated: EvaluatedRule[];
    /** Authorization result */
    AuthorizationResult: 'Allowed' | 'Denied' | 'NoScopesRequired';
    /** Reason for denial (if denied) */
    DeniedReason: string | null;
    /**
     * Effective row filter for the authorization (observability — serialized into
     * the ScopesEvaluated column alongside the evaluated rules).
     */
    EffectiveFilter?: EffectiveFilterEntry[];
}

// =========================================================================
// CONFIGURATION INTERFACES
// =========================================================================

/**
 * Supported encoding formats for the random portion of API keys.
 * - `hex`: lowercase hexadecimal (e.g., `a1b2c3...`) — 2 chars per byte
 * - `base64url`: URL-safe Base64 without padding (e.g., `QEi8czPK...`) — ~1.33 chars per byte
 */
export type APIKeyEncoding = 'hex' | 'base64url';

/**
 * Configuration for API key generation parameters.
 *
 * **WARNING**: Changing these values after API keys have been created will invalidate
 * all existing keys. They will fail format validation and/or hash comparison.
 * Only change these before issuing any keys, or be prepared to rotate all keys.
 *
 * All properties are optional — omitted values use the defaults shown below.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface APIKeyGenerationConfig {
    /**
     * Prefix prepended to generated API keys (e.g., `'mj_sk_'`, `'skip-'`).
     * Used for key format detection and identification.
     * @default 'mj_sk_'
     */
    prefix?: string;
    /**
     * Number of cryptographically secure random bytes used for key entropy.
     * The resulting encoded string length depends on the encoding:
     * - hex: entropyBytes * 2 characters
     * - base64url: Math.ceil(entropyBytes * 4/3) characters
     * @default 32
     */
    entropyBytes?: number;
    /**
     * Encoding format for the random portion of the key body.
     * Does NOT affect the hash stored in the database (always hex).
     * @default 'hex'
     */
    encoding?: APIKeyEncoding;
    /**
     * Hash algorithm used for key storage and comparison.
     * Must be a valid Node.js `crypto.createHash()` algorithm name
     * (e.g., `'sha256'`, `'sha512'`, `'sha384'`).
     * The hash is always output as a hex string regardless of the key encoding.
     * @default 'sha256'
     */
    hashAlgorithm?: string;
}

/**
 * Configuration for the API Key Engine
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface APIKeyEngineConfig {
    /** Whether scope enforcement is enabled (default: true) */
    enforcementEnabled?: boolean;
    /** Whether to log all requests (default: true) */
    loggingEnabled?: boolean;
    /** Default behavior when key has no scopes (default: 'allow') */
    defaultBehaviorNoScopes?: 'allow' | 'deny';
    /**
     * Cache TTL in milliseconds (default: 60000). Bounds the key and user validation caches and
     * the timed re-read of the scope, application and key-binding tables. 0 disables both.
     */
    scopeCacheTTLMs?: number;
    /**
     * API key generation parameters (prefix, entropy, encoding, hash algorithm).
     * WARNING: Changing these after keys exist will invalidate all existing keys.
     */
    keyGeneration?: APIKeyGenerationConfig;
}

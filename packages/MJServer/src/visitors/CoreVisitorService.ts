/**
 * @fileoverview Unified first-party anonymous visitor identity service (`MJ: Visitors`).
 *
 * Unifies visitor identity across MJ Pages, Forms, Orders, and Realtime Widgets:
 * - Hashes opaque `mj_vid` first-party cookies with SHA-256 into `Visitor.VisitorKeyHash`
 *   (raw cookie secrets are never persisted in the database or queue payloads).
 * - Enforces conservative identity resolution (`Anonymous | Enrichment Inferred | Self Asserted | Verified`):
 *   third-party enrichment stays strictly isolated inside `Visitor.EnrichmentProfile` until verified.
 * - Enforces jurisdiction-aware tracking consent (`TrackingConsentState` + `JurisdictionID` + `Sec-GPC`).
 * - Merges anonymous/device visitor trails via `MergeVisitorIdentity` (setting `MergedIntoVisitorID`
 *   while preserving earliest first-touch and latest last-touch attribution).
 * - Implements GDPR right-to-be-forgotten erasure via `ForgetVisitor` (wiping PII/enrichment/attribution
 *   fields, setting `IsErased = true`, and archiving/clearing linked widget trails).
 *
 * @module @memberjunction/server/visitors
 */

import crypto from 'node:crypto';
import {
    BaseEntity,
    CompositeKey,
    DatabaseProviderBase,
    LocalCacheManager,
    LogError,
    LogStatus,
    Metadata,
    ProviderBase,
    RunInEntityTransaction,
    RunView,
    type BaseEntityEvent,
    type EntityInfo,
    type EntityTransactionScope,
    type IMetadataProvider,
    type IRunViewProvider,
    type PostCommitTask,
    type PostCommitToken,
    type UserInfo,
} from '@memberjunction/core';
import type {
    MJAIAgentNoteEntity,
    MJConversationEntity,
    MJEngagementEventEntity,
    MJJurisdictionEntity,
    MJVisitorEntity,
    MJVisitorEntity_IVisitorAttributionSnapshot,
    MJVisitorEntity_IVisitorConfiguration,
    MJVisitorEntity_IVisitorEnrichmentProfile,
} from '@memberjunction/core-entities';
import {
    BaseSingleton,
    EscapeSQLString,
    GetGlobalObjectStore,
    IsValidUUID,
    MJEventType,
    MJGlobal,
    NormalizeUUID,
    UUIDMap,
    UUIDSet,
    UUIDsEqual,
} from '@memberjunction/global';

const VISITORS_ENTITY = 'MJ: Visitors';
const ENGAGEMENT_EVENTS_ENTITY = 'MJ: Engagement Events';
const JURISDICTIONS_ENTITY = 'MJ: Jurisdictions';
const CONVERSATIONS_ENTITY = 'MJ: Conversations';
const AGENT_NOTES_ENTITY = 'MJ: AI Agent Notes';

/** Parameter batch ceiling per IN-clause during GDPR event anonymization (well below SQL Server's 2100-parameter limit). */
const ENGAGEMENT_EVENT_ERASURE_BATCH_SIZE = 200;

/** Canonical lock resource prefix shared with `SplitTestEngine` to serialize visitor erasure and exposure transactions. */
export const VISITOR_PRIVACY_LOCK_KEY_PREFIX = 'mj:visitor-privacy:';

/** Bounded lock acquisition timeout (ms) for transaction-scoped visitor privacy locks on PostgreSQL and SQL Server. */
export const VISITOR_PRIVACY_LOCK_TIMEOUT_MS = 30_000;

/** `sp_getapplock` return codes indicating the lock was granted (0 = immediate, 1 = after waiting). */
const APP_LOCK_GRANTED_CODES: ReadonlyArray<number> = [0, 1];

/** Standard first-party visitor cookie name hashed into `Visitor.VisitorKeyHash`. */
export const VISITOR_COOKIE_NAME = 'mj_vid';

/** 24 random bytes (192 bits of entropy) encoded as 32 base64url characters for newly minted `mj_vid` cookies. */
export const VISITOR_KEY_RANDOM_BYTES = 24;

/** Maximum length accepted for a raw client-supplied visitor cookie token before hashing. */
export const MAX_VISITOR_KEY_LENGTH = 256;

/** Upper hop bound when walking `Visitor.MergedIntoVisitorID` chains to prevent pathological cycles. */
export const MAX_VISITOR_MERGE_CHAIN_HOPS = 16;

/** Default cookie lifetime of 365 days in seconds for first-party `mj_vid` persistence. */
export const DEFAULT_VISITOR_COOKIE_MAX_AGE_SECONDS = 365 * 24 * 60 * 60;

/**
 * ISO 3166-1 / group jurisdiction codes that require explicit opt-in tracking consent
 * (`TrackingConsentState === 'Granted'`) before persistent tracking or enrichment.
 */
export const OPT_IN_TRACKING_JURISDICTION_CODES: ReadonlySet<string> = new Set([
    'EU', 'EEA', 'GB', 'UK', 'CH', 'BR',
    'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR',
    'DE', 'GR', 'HU', 'IS', 'IE', 'IT', 'LV', 'LI', 'LT', 'LU',
    'MT', 'NL', 'NO', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE',
]);

/** Derived entity value-list type for `Visitor.IdentityConfidence`. */
export type VisitorIdentityConfidence = MJVisitorEntity['IdentityConfidence'];

/** Derived entity value-list type for `Visitor.ResolutionSource`. */
export type VisitorResolutionSource = NonNullable<MJVisitorEntity['ResolutionSource']>;

/** Derived entity value-list type for `Visitor.TrackingConsentState`. */
export type VisitorTrackingConsentState = MJVisitorEntity['TrackingConsentState'];

/** Typed JSON shape for `Visitor.EnrichmentProfile`. */
export type VisitorEnrichmentProfile = MJVisitorEntity_IVisitorEnrichmentProfile;

/** Typed JSON shape for `Visitor.FirstTouchAttribution` and `Visitor.LastTouchAttribution`. */
export type VisitorAttributionSnapshot = MJVisitorEntity_IVisitorAttributionSnapshot;

/** Typed JSON shape for `Visitor.Configuration`. */
export type VisitorConfiguration = MJVisitorEntity_IVisitorConfiguration;

/** Ordered strength ranks for conservative identity confidence promotion. */
const IDENTITY_CONFIDENCE_RANK: Readonly<Record<VisitorIdentityConfidence, number>> = {
    Anonymous: 0,
    'Enrichment Inferred': 1,
    'Self Asserted': 2,
    Verified: 3,
};

/** Polymorphic principal reference (`MJ: Entities.ID` + compact primary-key segment). */
export interface ResolvedVisitorPrincipal {
    EntityID: string;
    RecordID: string;
}

/** Deployment-configurable target entity and email column for email-based identity lookup. */
export interface VisitorIdentityResolutionTarget {
    EntityName?: string;
    EmailField?: string;
}

/** Cookie serialization options for {@link BuildVisitorSetCookieHeader}. */
export interface VisitorCookieOptions {
    CookieName?: string;
    MaxAgeSeconds?: number;
    Path?: string;
    Domain?: string;
    Secure?: boolean;
    HttpOnly?: boolean;
    SameSite?: 'Lax' | 'Strict' | 'None';
}

/** Reason explaining why tracking or enrichment is allowed or blocked for a visitor. */
export type VisitorConsentReason =
    | 'allowed'
    | 'visitor_erased'
    | 'consent_denied'
    | 'global_privacy_control'
    | 'opt_in_jurisdiction_requires_consent'
    | 'category_denied';

/** Input for pure jurisdiction-aware consent evaluation. */
export interface VisitorConsentEvaluationInput {
    TrackingConsentState: VisitorTrackingConsentState;
    JurisdictionCode?: string | null;
    RequireOptIn?: boolean;
    GlobalPrivacyControl?: boolean;
    IsErased?: boolean;
    ConsentCategories?: Record<string, boolean> | null;
}

/** Result of evaluating tracking and enrichment consent policy for a visitor. */
export interface VisitorConsentDecision {
    TrackingAllowed: boolean;
    EnrichmentAllowed: boolean;
    Reason: VisitorConsentReason;
}

/** Options for single-visitor lookups ({@link CoreVisitorService.FindVisitorByHash} / `FindVisitorByID`). */
export interface VisitorLookupOptions {
    /** Walk `MergedIntoVisitorID` to the canonical surviving visitor. */
    FollowMergeChain?: boolean;
    /** Skip the server RunView cache (use for erasure / consent re-checks that must see committed DB state). */
    BypassCache?: boolean;
}

/** Input for {@link CoreVisitorService.GetOrCreateVisitor}. */
export interface GetOrCreateVisitorInput {
    /** Raw opaque `mj_vid` cookie secret. Hashed via SHA-256; never persisted. */
    RawVisitorKey?: string | null;
    /** Pre-hashed 64-character lowercase SHA-256 hex digest (alternative to `RawVisitorKey`). */
    VisitorKeyHash?: string | null;
    /** When true and neither key nor hash is supplied, mints a fresh opaque key. */
    GenerateKeyIfMissing?: boolean;
    /** Optional `MJ: Jurisdictions` ID. */
    JurisdictionID?: string | null;
    /** Optional ISO jurisdiction code (resolved to `JurisdictionID` if `JurisdictionID` is omitted). */
    JurisdictionCode?: string | null;
    /** Optional consent state to initialize on creation or update. */
    TrackingConsentState?: VisitorTrackingConsentState;
    /** Whether the client presented `Sec-GPC: 1`. */
    GlobalPrivacyControl?: boolean;
    /**
     * Treat the interaction as an opt-in jurisdiction regardless of `JurisdictionCode` (e.g. the public edge
     * could not determine the caller's country and `RequireOptInWhenJurisdictionUnknown` is on). Tracking is
     * then allowed only for an explicit `Granted` consent state. Defaults to `false`.
     */
    RequireOptIn?: boolean;
    /** Optional attribution snapshot from the current interaction. */
    Attribution?: VisitorAttributionSnapshot | null;
    /** Optional configuration hints (locale, timezone, consent categories). */
    Configuration?: VisitorConfiguration | null;
    /** Timestamp of the interaction (defaults to now). */
    SeenAt?: Date;
}

/** Result returned by {@link CoreVisitorService.GetOrCreateVisitor}. */
export interface GetOrCreateVisitorResult {
    Visitor: MJVisitorEntity;
    Created: boolean;
    /** Newly generated raw `mj_vid` token (only populated when `GenerateKeyIfMissing` minted a key). */
    GeneratedRawVisitorKey?: string;
    VisitorKeyHash: string;
    IsErased: boolean;
    ConsentDecision: VisitorConsentDecision;
}

/** Parameter options for {@link CoreVisitorService.ApplyTouchAttributionIfNotErased}. */
export interface ApplyTouchAttributionOptions {
    JurisdictionCode?: string | null;
    RequireOptIn?: boolean;
}

/** Input for updating a visitor's jurisdiction and tracking consent state. */
export interface UpdateVisitorConsentInput {
    VisitorID?: string;
    RawVisitorKey?: string;
    VisitorKeyHash?: string;
    TrackingConsentState: VisitorTrackingConsentState;
    JurisdictionID?: string | null;
    JurisdictionCode?: string | null;
    GlobalPrivacyControl?: boolean;
    ConsentCategories?: Record<string, boolean>;
    /** When true, preserves any concurrent stricter opt-out (`Denied`, GPC, or denied categories) on the reloaded row. */
    PreserveConcurrentOptOut?: boolean;
}

/** Input for recording isolated 3P enrichment onto `Visitor.EnrichmentProfile`. */
export interface RecordVisitorEnrichmentInput {
    VisitorID?: string;
    RawVisitorKey?: string;
    VisitorKeyHash?: string;
    EnrichmentProfile: VisitorEnrichmentProfile;
    /** Optional override of jurisdiction code if already resolved by caller. */
    JurisdictionCode?: string | null;
}

/** Result of {@link CoreVisitorService.RecordEnrichment}. */
export interface RecordVisitorEnrichmentResult {
    Success: boolean;
    Visitor: MJVisitorEntity | null;
    Reason?: string;
    ConsentDecision?: VisitorConsentDecision;
}

/** Input for recording a self-asserted identity (e.g., unverified form submission). */
export interface RecordSelfAssertedIdentityInput {
    VisitorID?: string;
    RawVisitorKey?: string;
    VisitorKeyHash?: string;
    ResolutionSource?: VisitorResolutionSource;
    Principal?: ResolvedVisitorPrincipal;
}

/** Input for promoting a visitor to `Verified` identity confidence. */
export interface PromoteVerifiedIdentityInput {
    VisitorID?: string;
    RawVisitorKey?: string;
    VisitorKeyHash?: string;
    Principal: ResolvedVisitorPrincipal;
    ResolutionSource: VisitorResolutionSource;
    /** Optional timestamp of verification (defaults to now). */
    ResolvedAt?: Date;
}

/** Result of promoting a visitor to a verified principal. */
export interface PromoteVerifiedIdentityResult {
    Success: boolean;
    CanonicalVisitor: MJVisitorEntity | null;
    MergedSourceVisitorID?: string;
    Reason?: string;
}

/** Input for merging one visitor record into another canonical visitor record. */
export interface MergeVisitorRecordsInput {
    SourceVisitorID: string;
    TargetVisitorID: string;
    /** Optional verified principal to stamp onto the canonical target during merge. */
    Principal?: ResolvedVisitorPrincipal;
    /** Optional confidence level to promote onto the canonical target during merge. */
    IdentityConfidence?: VisitorIdentityConfidence;
    /** Optional resolution source to stamp when promoting identity during merge. */
    ResolutionSource?: VisitorResolutionSource;
}

/** Result of merging two visitor records. */
export interface MergeVisitorRecordsResult {
    Success: boolean;
    CanonicalVisitor: MJVisitorEntity | null;
    SourceVisitorID: string;
    TargetVisitorID: string;
    Reason?: string;
}

/** Input for unifying Realtime Widget identity promotion with `MJ: Visitors`. */
export interface MergeWidgetVisitorIdentityInput {
    RawVisitorKey: string;
    ApplicationID: string;
    Principal: ResolvedVisitorPrincipal;
    ResolutionSource?: VisitorResolutionSource;
    IdentityConfidence?: VisitorIdentityConfidence;
}

/** Result of merging a widget visitor trail onto a resolved principal. */
export interface MergeWidgetVisitorIdentityResult {
    StampedConversations: number;
    CanonicalVisitorID: string | null;
    MergedIntoExistingVisitor: boolean;
}

/** Input for GDPR right-to-be-forgotten erasure. */
export interface ForgetVisitorInput {
    VisitorID?: string;
    RawVisitorKey?: string;
    VisitorKeyHash?: string;
    /** Optional widget application ID to also archive auto-generated notes and clear conversation links. */
    ApplicationID?: string;
}

/** Result summary returned by {@link CoreVisitorService.ForgetVisitor}. */
export interface ForgetVisitorResult {
    /** True only when cluster lookup, visitor erasure saves, event anonymization, and widget cleanup all succeeded. */
    Success: boolean;
    /** Error messages captured when erasure fails; empty when `Success` is `true`. */
    Errors: string[];
    VisitorsErased: number;
    ErasedVisitorIDs: string[];
    EventsAnonymized: number;
    NotesArchived: number;
    ConversationsCleared: number;
}

const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/;

/**
 * Computes the canonical 64-character lowercase SHA-256 hex digest for an opaque `mj_vid` cookie token.
 * Raw cookie secrets must always pass through this function before lookup or persistence.
 */
export function HashVisitorKey(rawVisitorKey: string): string {
    const trimmed = typeof rawVisitorKey === 'string' ? rawVisitorKey.trim() : '';
    if (!trimmed) {
        throw new Error('Visitor key must be a non-empty string.');
    }
    if (trimmed.length > MAX_VISITOR_KEY_LENGTH) {
        throw new Error(`Visitor key exceeds maximum length of ${MAX_VISITOR_KEY_LENGTH} characters.`);
    }
    return crypto.createHash('sha256').update(trimmed, 'utf8').digest('hex');
}

/** Returns true when `candidate` is a valid 64-character lowercase SHA-256 hex digest. */
export function IsValidVisitorKeyHash(candidate: string | null | undefined): boolean {
    return typeof candidate === 'string' && SHA256_HEX_REGEX.test(candidate);
}

/** Generates a cryptographically random opaque `mj_vid` cookie token (base64url, 192 bits entropy). */
export function GenerateVisitorKey(): string {
    return crypto.randomBytes(VISITOR_KEY_RANDOM_BYTES).toString('base64url');
}

/**
 * Extracts the raw `mj_vid` visitor token from an HTTP `Cookie` header string, or returns `undefined`
 * when absent or malformed.
 */
export function ExtractVisitorKeyFromCookieHeader(
    cookieHeader: string | string[] | undefined,
    cookieName: string = VISITOR_COOKIE_NAME,
): string | undefined {
    const rawHeader = Array.isArray(cookieHeader) ? cookieHeader.join('; ') : cookieHeader;
    if (!rawHeader) {
        return undefined;
    }
    const target = `${cookieName}=`;
    const parts = rawHeader.split(';');
    for (const part of parts) {
        const trimmed = part.trim();
        if (!trimmed.startsWith(target)) {
            continue;
        }
        const encodedValue = trimmed.slice(target.length).trim();
        if (!encodedValue) {
            return undefined;
        }
        try {
            const decoded = decodeURIComponent(encodedValue).trim();
            if (!decoded || decoded.length > MAX_VISITOR_KEY_LENGTH) {
                return undefined;
            }
            return decoded;
        } catch {
            return undefined;
        }
    }
    return undefined;
}

/**
 * Builds a hardened `Set-Cookie` header value for the first-party `mj_vid` cookie.
 * Set `MaxAgeSeconds: 0` to instruct the browser to clear the cookie (e.g., after GDPR erasure).
 * `SameSite=None` always forces the `Secure` attribute (browsers reject `SameSite=None` cookies
 * without `Secure`), regardless of `options.Secure`.
 */
export function BuildVisitorSetCookieHeader(
    rawVisitorKey: string,
    options: VisitorCookieOptions = {},
): string {
    const name = options.CookieName ?? VISITOR_COOKIE_NAME;
    const maxAge = options.MaxAgeSeconds ?? DEFAULT_VISITOR_COOKIE_MAX_AGE_SECONDS;
    const path = options.Path ?? '/';
    const sameSite = options.SameSite ?? 'Lax';
    const secure = sameSite === 'None' ? true : options.Secure ?? true;
    const httpOnly = options.HttpOnly ?? true;

    const segments = [
        `${name}=${encodeURIComponent(rawVisitorKey)}`,
        `Path=${path}`,
        `Max-Age=${Math.max(0, Math.floor(maxAge))}`,
        `SameSite=${sameSite}`,
    ];
    if (options.Domain) {
        segments.push(`Domain=${options.Domain}`);
    }
    if (httpOnly) {
        segments.push('HttpOnly');
    }
    if (secure) {
        segments.push('Secure');
    }
    return segments.join('; ');
}

/**
 * Returns true when `jurisdictionCode` belongs to an explicit opt-in tracking jurisdiction
 * (e.g., EU/EEA member states, GB/UK, CH, BR).
 */
export function IsOptInTrackingJurisdiction(jurisdictionCode: string | null | undefined): boolean {
    const normalized = jurisdictionCode?.trim().toUpperCase() ?? '';
    return normalized.length > 0 && OPT_IN_TRACKING_JURISDICTION_CODES.has(normalized);
}

/**
 * Fails closed for any defined own consent category whose value is not strict boolean `true`
 * (or for a malformed non-object `ConsentCategories` container), while leaving omitted/`undefined`
 * categories governed by `TrackingConsentState`.
 */
function isConsentCategoryDenied(
    categories: Record<string, boolean> | null,
    categoryKey: 'analytics' | 'enrichment',
): boolean {
    if (categories === null) {
        return false;
    }
    if (typeof categories !== 'object' || Array.isArray(categories)) {
        return true;
    }
    if (!Object.prototype.hasOwnProperty.call(categories, categoryKey)) {
        return false;
    }
    const value: unknown = categories[categoryKey];
    return value !== undefined && value !== true;
}

/**
 * Pure policy evaluator determining whether behavioral tracking and 3P enrichment are allowed
 * given consent state, jurisdiction opt-in rules, `Sec-GPC`, granular categories, and erasure status.
 */
export function EvaluateVisitorConsent(input: VisitorConsentEvaluationInput): VisitorConsentDecision {
    if (input.IsErased) {
        return { TrackingAllowed: false, EnrichmentAllowed: false, Reason: 'visitor_erased' };
    }
    if (input.TrackingConsentState === 'Denied') {
        return { TrackingAllowed: false, EnrichmentAllowed: false, Reason: 'consent_denied' };
    }
    if (input.GlobalPrivacyControl === true) {
        return { TrackingAllowed: false, EnrichmentAllowed: false, Reason: 'global_privacy_control' };
    }
    const isOptInJurisdiction =
        input.RequireOptIn === true || IsOptInTrackingJurisdiction(input.JurisdictionCode);
    if (isOptInJurisdiction && input.TrackingConsentState !== 'Granted') {
        return {
            TrackingAllowed: false,
            EnrichmentAllowed: false,
            Reason: 'opt_in_jurisdiction_requires_consent',
        };
    }
    const categories = input.ConsentCategories ?? null;
    const analyticsDenied = isConsentCategoryDenied(categories, 'analytics');
    const enrichmentDenied = isConsentCategoryDenied(categories, 'enrichment');
    if (analyticsDenied && enrichmentDenied) {
        return { TrackingAllowed: false, EnrichmentAllowed: false, Reason: 'category_denied' };
    }
    return {
        TrackingAllowed: !analyticsDenied,
        EnrichmentAllowed: !enrichmentDenied,
        Reason: analyticsDenied || enrichmentDenied ? 'category_denied' : 'allowed',
    };
}

function hasRunViewProvider(provider: IMetadataProvider): provider is IMetadataProvider & IRunViewProvider {
    return (
        typeof provider === 'object' &&
        provider !== null &&
        'RunView' in provider &&
        typeof provider.RunView === 'function'
    );
}

interface DirectSqlUpdateProvider {
    PlatformKey?: string;
    ConfigData?: { MJCoreSchemaName?: string };
    QuoteSchemaAndView(schemaName: string, objectName: string): string;
    QuoteIdentifier(name: string): string;
    BuildParameterPlaceholder(index: number): string;
    ExecuteSQL<T = Record<string, unknown>>(
        query: string,
        parameters?: unknown[],
        options?: { isMutation?: boolean },
        contextUser?: UserInfo,
    ): Promise<T[]>;
}

interface VisitorPrivacyLockSqlProvider {
    PlatformKey?: string;
    BuildParameterPlaceholder(index: number): string;
    ExecuteSQL<T = Record<string, unknown>>(
        query: string,
        parameters?: unknown[],
        options?: { isMutation?: boolean },
        contextUser?: UserInfo,
    ): Promise<T[]>;
}

function hasVisitorPrivacyLockSqlProvider(
    provider: IMetadataProvider,
): provider is IMetadataProvider & VisitorPrivacyLockSqlProvider {
    return (
        typeof provider === 'object' &&
        provider !== null &&
        'ExecuteSQL' in provider &&
        typeof provider.ExecuteSQL === 'function' &&
        'BuildParameterPlaceholder' in provider &&
        typeof provider.BuildParameterPlaceholder === 'function'
    );
}

function parseAppLockResult(raw: number | string | boolean | Date | null | undefined): number | null {
    if (raw === null || raw === undefined || typeof raw === 'boolean' || raw instanceof Date) {
        return null;
    }
    if (typeof raw === 'string' && raw.trim() === '') {
        return null;
    }
    const code = Number(raw);
    if (!Number.isInteger(code)) {
        return null;
    }
    return APP_LOCK_GRANTED_CODES.includes(code) ? code : code < 0 ? code : -code;
}

function hasDirectSqlUpdateProvider(provider: IMetadataProvider): provider is IMetadataProvider & DirectSqlUpdateProvider {
    return (
        typeof provider === 'object' &&
        provider !== null &&
        'ExecuteSQL' in provider &&
        typeof provider.ExecuteSQL === 'function' &&
        'QuoteSchemaAndView' in provider &&
        typeof provider.QuoteSchemaAndView === 'function' &&
        'QuoteIdentifier' in provider &&
        typeof provider.QuoteIdentifier === 'function' &&
        'BuildParameterPlaceholder' in provider &&
        typeof provider.BuildParameterPlaceholder === 'function'
    );
}

function stripPageUrlQueryAndFragment(pageUrl: string | null | undefined): string | null {
    if (typeof pageUrl !== 'string') {
        return null;
    }
    const queryIdx = pageUrl.indexOf('?');
    const hashIdx = pageUrl.indexOf('#');
    if (queryIdx >= 0 && hashIdx >= 0) {
        return pageUrl.slice(0, Math.min(queryIdx, hashIdx));
    }
    if (queryIdx >= 0) {
        return pageUrl.slice(0, queryIdx);
    }
    if (hashIdx >= 0) {
        return pageUrl.slice(0, hashIdx);
    }
    return pageUrl;
}

/** `MJ: Engagement Events` key column an anonymization pass filters on (all events of erased visitors, or specific events). */
type EngagementEventAnonymizationKey = 'VisitorID' | 'ID';

function buildAnonymizeEngagementEventsSQL(
    provider: DirectSqlUpdateProvider,
    tableRef: string,
    keyCount: number,
    keyColumn: EngagementEventAnonymizationKey,
    clearVisitorLink: boolean = false,
): string {
    const q = (col: string): string => provider.QuoteIdentifier(col);
    const visitorIdSetClause = clearVisitorLink ? `${q('VisitorID')} = NULL, ` : '';
    const principalEntityCol = q('PrincipalEntityID');
    const principalRecordCol = q('PrincipalRecordID');
    const propertiesCol = q('Properties');
    const sessionCol = q('SessionID');
    const clickCol = q('ClickID');
    const pageUrlCol = q('PageURL');
    const keyCol = q(keyColumn);
    const updatedCountCol = q('UpdatedCount');
    const placeholders = Array.from({ length: keyCount }, (_, idx) =>
        provider.BuildParameterPlaceholder(idx),
    ).join(', ');
    const isPg =
        provider.PlatformKey === 'postgresql' || provider.BuildParameterPlaceholder(0).startsWith('$');

    if (isPg) {
        // Use CHR(63) ('?') and CHR(35) ('#') instead of literal '?' so placeholder rewriters never corrupt the SQL.
        const qPos = `POSITION(CHR(63) IN ${pageUrlCol})`;
        const hPos = `POSITION(CHR(35) IN ${pageUrlCol})`;
        const scrubbedPageUrl =
            `CASE ` +
            `WHEN ${qPos} > 0 AND ${hPos} > 0 THEN LEFT(${pageUrlCol}, LEAST(${qPos}, ${hPos}) - 1) ` +
            `WHEN ${qPos} > 0 THEN LEFT(${pageUrlCol}, ${qPos} - 1) ` +
            `WHEN ${hPos} > 0 THEN LEFT(${pageUrlCol}, ${hPos} - 1) ` +
            `ELSE ${pageUrlCol} END`;
        return (
            `WITH updated AS (` +
            `UPDATE ${tableRef} ` +
            `SET ${visitorIdSetClause}${principalEntityCol} = NULL, ` +
            `${principalRecordCol} = NULL, ` +
            `${propertiesCol} = NULL, ` +
            `${sessionCol} = NULL, ` +
            `${clickCol} = NULL, ` +
            `${pageUrlCol} = ${scrubbedPageUrl} ` +
            `WHERE ${keyCol} IN (${placeholders}) ` +
            `RETURNING 1) ` +
            `SELECT COUNT(*)::int AS ${updatedCountCol} FROM updated`
        );
    }

    // Use CHAR(63) ('?') and CHAR(35) ('#') because SQLServerDataProvider rewrites bare '?' tokens into @pN placeholders.
    const qIdx = `CHARINDEX(CHAR(63), ${pageUrlCol})`;
    const hIdx = `CHARINDEX(CHAR(35), ${pageUrlCol})`;
    const earliestIdx = `(CASE WHEN ${qIdx} < ${hIdx} THEN ${qIdx} ELSE ${hIdx} END)`;
    const scrubbedPageUrl =
        `CASE ` +
        `WHEN ${qIdx} > 0 AND ${hIdx} > 0 THEN LEFT(${pageUrlCol}, ${earliestIdx} - 1) ` +
        `WHEN ${qIdx} > 0 THEN LEFT(${pageUrlCol}, ${qIdx} - 1) ` +
        `WHEN ${hIdx} > 0 THEN LEFT(${pageUrlCol}, ${hIdx} - 1) ` +
        `ELSE ${pageUrlCol} END`;
    return (
        `UPDATE ${tableRef} ` +
        `SET ${visitorIdSetClause}${principalEntityCol} = NULL, ` +
        `${principalRecordCol} = NULL, ` +
        `${propertiesCol} = NULL, ` +
        `${sessionCol} = NULL, ` +
        `${clickCol} = NULL, ` +
        `${pageUrlCol} = ${scrubbedPageUrl} ` +
        `WHERE ${keyCol} IN (${placeholders}); ` +
        `SELECT @@ROWCOUNT AS ${updatedCountCol};`
    );
}

interface EntityTransactionCapableProvider {
    SupportsEntityTransactions?: boolean;
    BeginEntityTransaction(): Promise<EntityTransactionScope>;
}

interface AmbientTransactionCapableProvider {
    CapturePostCommitToken?: () => PostCommitToken | undefined;
    RunAfterCommit?: (task: PostCommitTask, description?: string, token?: PostCommitToken) => void;
}

interface RunViewDedupInvalidatableProvider {
    InvalidateRunViewDedupCache?: (entityNames?: readonly string[]) => void;
}

interface IndependentInstanceCapableProvider {
    CreateIndependentInstance?: () => Promise<IMetadataProvider>;
    ReleaseIndependentInstance?: () => Promise<void>;
    DetachInvalidationListeners?: () => void;
}

const ownedIsolatedProviders = new WeakSet<IMetadataProvider>();
const isolatedParentProviders = new WeakMap<IMetadataProvider, IMetadataProvider>();

/**
 * Registers a caller-owned isolated provider (e.g. a per-request provider created by
 * {@link EngagementBeaconRouter}) so transactional `CoreVisitorService` methods reuse it without
 * double-cloning and {@link InvalidateDirectSqlEntityCaches} walks any `parentProvider` link to
 * invalidate shared-provider `RunView` dedup caches after direct-SQL mutations.
 */
export function RegisterOwnedIsolatedProvider(
    isolated: IMetadataProvider,
    parentProvider?: IMetadataProvider | null,
): void {
    ownedIsolatedProviders.add(isolated);
    if (parentProvider && parentProvider !== isolated) {
        isolatedParentProviders.set(isolated, parentProvider);
    }
}

/**
 * Unregisters a caller-owned isolated provider previously registered via
 * {@link RegisterOwnedIsolatedProvider}.
 */
export function UnregisterOwnedIsolatedProvider(isolated: IMetadataProvider): void {
    ownedIsolatedProviders.delete(isolated);
    isolatedParentProviders.delete(isolated);
}

/**
 * Unregisters and tears down a caller-owned isolated provider by invoking
 * `ReleaseIndependentInstance()` and `DetachInvalidationListeners()` (when present).
 */
export async function ReleaseOwnedIsolatedProvider(isolated: IMetadataProvider): Promise<void> {
    UnregisterOwnedIsolatedProvider(isolated);
    await releaseIsolatedProvider(isolated);
}

function collectProviderAndAncestors(provider: IMetadataProvider): IMetadataProvider[] {
    const chain: IMetadataProvider[] = [];
    const visited = new Set<IMetadataProvider>();
    let current: IMetadataProvider | undefined = provider;
    while (current && !visited.has(current)) {
        visited.add(current);
        chain.push(current);
        current = isolatedParentProviders.get(current);
    }
    return chain;
}

function invalidateProviderRunViewDedupCache(
    provider: IMetadataProvider,
    entityNames: readonly string[],
): void {
    if (typeof provider !== 'object' || provider === null || !('InvalidateRunViewDedupCache' in provider)) {
        return;
    }
    const candidate = provider as IMetadataProvider & RunViewDedupInvalidatableProvider;
    if (typeof candidate.InvalidateRunViewDedupCache === 'function') {
        candidate.InvalidateRunViewDedupCache(entityNames);
    }
}

function mergeGlobalProviderForInvalidation(targets: readonly IMetadataProvider[]): IMetadataProvider[] {
    const globalProvider = Metadata.Provider; // global-provider-ok: invalidate shared global provider RunView dedup cache after direct-SQL mutation on isolated child
    if (globalProvider && !targets.includes(globalProvider)) {
        return [...targets, globalProvider];
    }
    return [...targets];
}

async function runDirectSqlEntityCacheInvalidation(
    entityName: string,
    provider: IMetadataProvider,
    providersToInvalidate: readonly IMetadataProvider[],
    rootProvider: IMetadataProvider,
): Promise<void> {
    for (const target of providersToInvalidate) {
        invalidateProviderRunViewDedupCache(target, [entityName]);
    }
    MJGlobal.Instance.RaiseEvent({
        event: MJEventType.ComponentEvent,
        eventCode: BaseEntity.BaseEventCode,
        component: null,
        args: {
            type: 'remote-invalidate',
            baseEntity: null,
            entityName,
            provider,
            payload: { action: 'removed', primaryKeyValues: null },
        } satisfies BaseEntityEvent,
    });
    if (LocalCacheManager.Instance.IsInitialized) {
        await LocalCacheManager.Instance.InvalidateEntityCaches(entityName, rootProvider);
    }
}

/**
 * Invalidates server-side `RunView` dedup-linger caches and `LocalCacheManager` entity slots after a
 * successful direct `ExecuteSQL(..., { isMutation: true })` write that bypasses `BaseEntity.Save()`.
 *
 * Walks any registered `isolatedParentProviders` ancestor chain plus the active `Metadata.Provider`
 * (when distinct), raises a `remote-invalidate` `BaseEntityEvent` on `MJGlobal` so `ProviderBase`'s
 * static write-invalidation bus fans out `invalidateInflightViewsForEntity(entityName)` across every
 * live `ProviderBase` instance, and awaits `LocalCacheManager.Instance.InvalidateEntityCaches` when
 * initialized. When invoked inside an open transaction (`CapturePostCommitToken()?.Epoch != null`),
 * also registers a post-commit `RunAfterCommit` invalidation so any slot re-warmed from the pool
 * before the outer `COMMIT` lands is invalidated again once the mutation commits.
 */
export async function InvalidateDirectSqlEntityCaches(
    entityName: string,
    provider: IMetadataProvider,
): Promise<void> {
    const postCommitToken = captureActivePostCommitToken(provider);
    const ancestorChain = collectProviderAndAncestors(provider);
    const rootProvider = ancestorChain[ancestorChain.length - 1] ?? provider;
    const providersToInvalidate = mergeGlobalProviderForInvalidation(ancestorChain);

    await runDirectSqlEntityCacheInvalidation(entityName, provider, providersToInvalidate, rootProvider);

    if (postCommitToken !== undefined) {
        const txProvider = provider as IMetadataProvider & AmbientTransactionCapableProvider;
        if (typeof txProvider.RunAfterCommit === 'function') {
            txProvider.RunAfterCommit(
                async () => {
                    const postCommitProviders = mergeGlobalProviderForInvalidation(providersToInvalidate);
                    await runDirectSqlEntityCacheInvalidation(entityName, provider, postCommitProviders, rootProvider);
                },
                `Invalidate direct-SQL caches for ${entityName}`,
                postCommitToken,
            );
        }
    }
}

function captureActivePostCommitToken(provider: IMetadataProvider): PostCommitToken | undefined {
    if (typeof provider !== 'object' || provider === null || !('CapturePostCommitToken' in provider)) {
        return undefined;
    }
    const candidate = provider as IMetadataProvider & AmbientTransactionCapableProvider;
    if (typeof candidate.CapturePostCommitToken !== 'function') {
        return undefined;
    }
    const token = candidate.CapturePostCommitToken();
    return token?.Epoch != null ? token : undefined;
}

function hasIndependentInstanceFactory(
    provider: IMetadataProvider,
): provider is IMetadataProvider & { CreateIndependentInstance(): Promise<IMetadataProvider> } {
    if (typeof provider !== 'object' || provider === null || !('CreateIndependentInstance' in provider)) {
        return false;
    }
    const candidate = provider as IMetadataProvider & IndependentInstanceCapableProvider;
    return (
        typeof candidate.CreateIndependentInstance === 'function' &&
        candidate.CreateIndependentInstance !== DatabaseProviderBase.prototype.CreateIndependentInstance
    );
}

async function releaseIsolatedProvider(isolated: IMetadataProvider): Promise<void> {
    const candidate = isolated as IMetadataProvider & IndependentInstanceCapableProvider;
    try {
        if (typeof candidate.ReleaseIndependentInstance === 'function') {
            await candidate.ReleaseIndependentInstance();
        }
    } catch (err) {
        LogError(
            `[CoreVisitorService] Failed releasing isolated provider instance: ${
                err instanceof Error ? err.message : String(err)
            }`,
        );
    } finally {
        if (typeof candidate.DetachInvalidationListeners === 'function') {
            try {
                candidate.DetachInvalidationListeners();
            } catch (err) {
                LogError(
                    `[CoreVisitorService] Failed detaching invalidation listeners on isolated provider: ${
                        err instanceof Error ? err.message : String(err)
                    }`,
                );
            }
        }
    }
}

function isEntityTransactionCapable(provider: IMetadataProvider): provider is IMetadataProvider & EntityTransactionCapableProvider {
    if (typeof provider !== 'object' || provider === null || !('BeginEntityTransaction' in provider)) {
        return false;
    }
    const candidate = provider as {
        BeginEntityTransaction?: unknown;
        BeginTransaction?: unknown;
    };
    if (typeof candidate.BeginEntityTransaction !== 'function') {
        return false;
    }
    if (candidate.BeginEntityTransaction === DatabaseProviderBase.prototype.BeginEntityTransaction) {
        return typeof candidate.BeginTransaction === 'function';
    }
    return true;
}

/** Builds a zero-count {@link ForgetVisitorResult} (no-op success or failure with `errors`). */
function buildEmptyForgetVisitorResult(success: boolean, errors: string[]): ForgetVisitorResult {
    return {
        Success: success,
        Errors: errors,
        VisitorsErased: 0,
        ErasedVisitorIDs: [],
        EventsAnonymized: 0,
        NotesArchived: 0,
        ConversationsCleared: 0,
    };
}

/**
 * Binds a {@link RunView} to the caller-supplied provider. Throws instead of silently falling back to the
 * process-global provider when `provider` cannot run views, so visitor reads never cross provider boundaries.
 */
function createRunViewForProvider(provider: IMetadataProvider): RunView {
    if (!hasRunViewProvider(provider)) {
        throw new Error('[CoreVisitorService] The supplied metadata provider does not implement RunView.');
    }
    return RunView.FromMetadataProvider(provider);
}

/** Merges persisted and incoming granular consent categories (incoming wins per key), or `null` when neither exists. */
function mergeConsentCategories(
    existingConfig: VisitorConfiguration | null,
    incoming: VisitorConfiguration | null | undefined,
): Record<string, boolean> | null {
    if (!existingConfig?.ConsentCategories && !incoming?.ConsentCategories) {
        return null;
    }
    return { ...(existingConfig?.ConsentCategories ?? {}), ...(incoming?.ConsentCategories ?? {}) };
}

/**
 * Conservatively merges persisted and incoming consent categories: any defined non-`true` value
 * (including `false`, `null`, strings, or numbers) on EITHER side is normalized to strict `false`,
 * and any malformed non-object `ConsentCategories` container fails closed on `analytics` and `enrichment`.
 */
function mergeConsentCategoriesConservatively(
    persisted: Record<string, boolean> | null | undefined,
    incoming: Record<string, boolean> | null | undefined,
): Record<string, boolean> | null {
    if (persisted == null && incoming == null) {
        return null;
    }
    const persistedIsMalformed = persisted != null && (typeof persisted !== 'object' || Array.isArray(persisted));
    const incomingIsMalformed = incoming != null && (typeof incoming !== 'object' || Array.isArray(incoming));
    if (persistedIsMalformed || incomingIsMalformed) {
        return { analytics: false, enrichment: false };
    }
    const merged = new Map<string, boolean>();
    const applyEntries = (source: Record<string, boolean> | null | undefined): void => {
        if (!source) {
            return;
        }
        for (const [category, rawAllowed] of Object.entries(source)) {
            if (rawAllowed === undefined || category === '__proto__' || category === 'constructor' || category === 'prototype') {
                continue;
            }
            const normalized = rawAllowed === true;
            const prev = merged.get(category);
            merged.set(category, prev === false || !normalized ? false : true);
        }
    };
    applyEntries(persisted);
    applyEntries(incoming);
    return Object.fromEntries(merged);
}

/**
 * Builds a strict JSON-type-aware, fail-closed SQL privacy predicate for `Configuration` across
 * PostgreSQL (`jsonb_typeof` + `'true'::jsonb`) and SQL Server (`ISJSON` + `OPENJSON` type checks),
 * matching {@link EvaluateVisitorConsent} by rejecting any defined `categoryKey` whose JSON value is
 * not strict boolean `true` as well as any malformed non-object `Configuration` or `ConsentCategories`.
 */
function buildStrictCategoryPrivacySqlPredicate(
    q: (col: string) => string,
    isPg: boolean,
    consentPredicate: string,
    categoryKey: 'analytics' | 'enrichment',
): string {
    const cfg = q('Configuration');
    if (isPg) {
        const cfgJson = `${cfg}::jsonb`;
        const ccJson = `${cfgJson}->'ConsentCategories'`;
        const catJson = `${ccJson}->'${categoryKey}'`;
        return (
            `AND ${consentPredicate} ` +
            `AND (${cfg} IS NULL OR (` +
            `jsonb_typeof(${cfgJson}) = 'object' ` +
            `AND COALESCE(${cfgJson}->'GlobalPrivacyControl', 'false'::jsonb) <> 'true'::jsonb ` +
            `AND (` +
            `(${ccJson}) IS NULL ` +
            `OR jsonb_typeof(${ccJson}) = 'null' ` +
            `OR (jsonb_typeof(${ccJson}) = 'object' AND ((${catJson}) IS NULL OR (${catJson}) = 'true'::jsonb))` +
            `)))`
        );
    }
    return (
        `AND ${consentPredicate} ` +
        `AND (${cfg} IS NULL OR (` +
        `ISJSON(${cfg}) = 1 ` +
        `AND LEFT(LTRIM(${cfg}), 1) = '{' ` +
        `AND NOT EXISTS (SELECT 1 FROM OPENJSON(${cfg}) WHERE [key] = 'GlobalPrivacyControl' AND [type] = 3 AND [value] = 'true') ` +
        `AND NOT EXISTS (SELECT 1 FROM OPENJSON(${cfg}) WHERE [key] = 'ConsentCategories' AND [type] NOT IN (0, 5)) ` +
        `AND (` +
        `NOT EXISTS (SELECT 1 FROM OPENJSON(${cfg}) WHERE [key] = 'ConsentCategories' AND [type] = 5) ` +
        `OR NOT EXISTS (SELECT 1 FROM OPENJSON(${cfg}, '$.ConsentCategories') WHERE [key] = '${categoryKey}' AND NOT ([type] = 3 AND [value] = 'true'))` +
        `)))`
    );
}

/** Erased-visitor consent decision (tracking and enrichment always blocked). */
function buildErasedConsentDecision(): VisitorConsentDecision {
    return EvaluateVisitorConsent({ TrackingConsentState: 'Denied', IsErased: true });
}

function higherIdentityConfidence(
    left: VisitorIdentityConfidence,
    right: VisitorIdentityConfidence,
): VisitorIdentityConfidence {
    return IDENTITY_CONFIDENCE_RANK[right] > IDENTITY_CONFIDENCE_RANK[left] ? right : left;
}

/** Minimal metadata provider slice needed to inspect principal entity primary-key definitions. */
export type PrincipalMetadataProvider = Partial<Pick<IMetadataProvider, 'Entities' | 'EntityByID'>>;

/**
 * Returns `true` when `entityInfo` declares a single-column UUID primary key (`uniqueidentifier`
 * on SQL Server or `uuid` on PostgreSQL). Returns `false` for composite keys or non-UUID PKs.
 */
export function IsSingleUuidPrimaryKeyEntity(
    entityInfo: Pick<EntityInfo, 'PrimaryKeys'> | undefined,
): boolean {
    if (!entityInfo || !Array.isArray(entityInfo.PrimaryKeys) || entityInfo.PrimaryKeys.length !== 1) {
        return false;
    }
    return entityInfo.PrimaryKeys.every((pkField) => {
        if (typeof pkField.Type === 'string') {
            const typeName = pkField.Type.trim().toLowerCase();
            return typeName === 'uniqueidentifier' || typeName === 'uuid';
        }
        return false;
    });
}

function resolvePrincipalEntityInfo(
    entityID: string | null | undefined,
    provider?: PrincipalMetadataProvider,
): EntityInfo | undefined {
    if (!entityID) {
        return undefined;
    }
    const md: PrincipalMetadataProvider | undefined = provider ?? Metadata.Provider;
    if (!md) {
        return undefined;
    }
    if (typeof md.EntityByID === 'function') {
        const found = md.EntityByID(entityID);
        if (found) {
            return found;
        }
    }
    return md.Entities?.find((e) => UUIDsEqual(e.ID, entityID));
}

/**
 * Returns `true` when `(entityID, recordID)` refers to a single-column UUID primary key
 * (or when `EntityInfo` is unavailable and `recordID` is a valid UUID string).
 */
export function IsCanonicalUuidPrincipalRecord(
    entityID: string | null | undefined,
    recordID: string,
    provider?: PrincipalMetadataProvider,
): boolean {
    if (typeof recordID !== 'string' || !IsValidUUID(recordID)) {
        return false;
    }
    const entityInfo = resolvePrincipalEntityInfo(entityID, provider);
    if (entityInfo) {
        return IsSingleUuidPrimaryKeyEntity(entityInfo);
    }
    return true;
}

/**
 * Canonicalizes a principal `RecordID` via `NormalizeUUID` when the target entity has a
 * single-column UUID primary key (or when `EntityInfo` is unavailable and `recordID` is a valid UUID),
 * while preserving exact case for non-UUID and composite primary keys.
 */
export function NormalizeVisitorPrincipalRecordID(
    entityID: string | null | undefined,
    recordID: string,
    provider?: PrincipalMetadataProvider,
): string {
    return IsCanonicalUuidPrincipalRecord(entityID, recordID, provider)
        ? NormalizeUUID(recordID)
        : recordID;
}

/**
 * Compares two principal `RecordID` values for `entityID`: case-insensitive via `UUIDsEqual`
 * for single-column UUID PKs (or valid UUIDs when `EntityInfo` is unavailable), and exact
 * case-sensitive equality for non-UUID and composite primary keys.
 */
export function VisitorPrincipalRecordIdsEqual(
    entityID: string | null | undefined,
    a: string | null | undefined,
    b: string | null | undefined,
    provider?: PrincipalMetadataProvider,
): boolean {
    if (a == null && b == null) {
        return true;
    }
    if (a == null || b == null) {
        return false;
    }
    if (a === b) {
        return true;
    }
    if (
        IsCanonicalUuidPrincipalRecord(entityID, a, provider) &&
        IsCanonicalUuidPrincipalRecord(entityID, b, provider)
    ) {
        return UUIDsEqual(a, b);
    }
    return false;
}

/**
 * Expands a single-UUID principal `RecordID` into `[lowercase, UPPERCASE]` SQL variants so
 * case-sensitive PostgreSQL `VARCHAR(450)` filters match either stored casing, while preserving
 * exact `[recordID]` for non-UUID and composite primary keys.
 */
export function ExpandVisitorPrincipalRecordIdSqlVariants(
    entityID: string | null | undefined,
    recordID: string,
    provider?: PrincipalMetadataProvider,
): string[] {
    if (!IsCanonicalUuidPrincipalRecord(entityID, recordID, provider)) {
        return [recordID];
    }
    const lower = NormalizeUUID(recordID);
    const upper = lower.toUpperCase();
    return lower === upper ? [lower] : [lower, upper];
}

/**
 * Builds a SQL `=` or `IN ('<lower>', '<UPPER>')` predicate on `column` matching `recordID`.
 */
export function BuildVisitorPrincipalRecordIdSqlFilter(
    column: string,
    entityID: string | null | undefined,
    recordID: string,
    provider?: PrincipalMetadataProvider,
): string {
    const variants = ExpandVisitorPrincipalRecordIdSqlVariants(entityID, recordID, provider);
    if (variants.length === 1) {
        return `${column} = '${EscapeSQLString(variants[0])}'`;
    }
    const quoted = variants.map((v) => `'${EscapeSQLString(v)}'`).join(', ');
    return `${column} IN (${quoted})`;
}

function normalizePrincipalInput(
    principal: ResolvedVisitorPrincipal | null | undefined,
    provider?: PrincipalMetadataProvider,
): ResolvedVisitorPrincipal | null {
    const entityID = principal?.EntityID?.trim();
    const rawRecordID = principal?.RecordID?.trim();
    if (!entityID || !rawRecordID) {
        return null;
    }
    return {
        EntityID: entityID,
        RecordID: NormalizeVisitorPrincipalRecordID(entityID, rawRecordID, provider),
    };
}

function extractVisitorPrincipal(
    visitor: Pick<MJVisitorEntity, 'PrincipalEntityID' | 'PrincipalRecordID'>,
    provider?: PrincipalMetadataProvider,
): ResolvedVisitorPrincipal | null {
    const entityID = visitor.PrincipalEntityID?.trim();
    const rawRecordID = visitor.PrincipalRecordID?.trim();
    if (!entityID || !rawRecordID) {
        return null;
    }
    return {
        EntityID: entityID,
        RecordID: NormalizeVisitorPrincipalRecordID(entityID, rawRecordID, provider),
    };
}

/** Compares two principals: `EntityID` via `UUIDsEqual`, `RecordID` case-insensitively for single-UUID PKs and exact case-sensitively for non-UUID/composite PKs. */
function principalsEqual(
    a: ResolvedVisitorPrincipal,
    b: ResolvedVisitorPrincipal,
    provider?: PrincipalMetadataProvider,
): boolean {
    return (
        UUIDsEqual(a.EntityID, b.EntityID) &&
        VisitorPrincipalRecordIdsEqual(a.EntityID, a.RecordID, b.RecordID, provider)
    );
}

function hasConflictingMergePrincipals(
    source: MJVisitorEntity,
    target: MJVisitorEntity,
    inputPrincipal: ResolvedVisitorPrincipal | null,
    provider?: PrincipalMetadataProvider,
): boolean {
    const sourcePrincipal = extractVisitorPrincipal(source, provider);
    const targetPrincipal = extractVisitorPrincipal(target, provider);
    if (sourcePrincipal && targetPrincipal && !principalsEqual(sourcePrincipal, targetPrincipal, provider)) {
        return true;
    }
    if (inputPrincipal && source.IdentityConfidence === 'Verified' && sourcePrincipal && !principalsEqual(sourcePrincipal, inputPrincipal, provider)) {
        return true;
    }
    if (inputPrincipal && target.IdentityConfidence === 'Verified' && targetPrincipal && !principalsEqual(targetPrincipal, inputPrincipal, provider)) {
        return true;
    }
    return false;
}

function toTimestampMs(value: Date | string | null | undefined): number | null {
    if (!value) {
        return null;
    }
    const ms = value instanceof Date ? value.getTime() : Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
}

function parseJsonObject<T>(raw: string | null | undefined): T | null {
    if (!raw) {
        return null;
    }
    try {
        const parsed: unknown = JSON.parse(raw);
        return typeof parsed === 'object' && parsed !== null ? (parsed as T) : null;
    } catch {
        return null;
    }
}

function readVisitorConfiguration(visitor: MJVisitorEntity): VisitorConfiguration | null {
    return visitor.ConfigurationObject ?? parseJsonObject<VisitorConfiguration>(visitor.Configuration);
}

function readVisitorAttribution(
    objectValue: VisitorAttributionSnapshot | null | undefined,
    rawValue: string | null | undefined,
): VisitorAttributionSnapshot | null {
    return objectValue ?? parseJsonObject<VisitorAttributionSnapshot>(rawValue);
}

/**
 * Applies chronological `FirstTouchAttribution`, `LastTouchAttribution`, `FirstSeenAt`, and
 * `LastSeenAt` updates to a visitor record so out-of-order events are commutative:
 * - `FirstTouchAttribution` is set when absent or when `eventDate` is strictly earlier than
 *   the stored first-touch `CapturedAt` (or `FirstSeenAt`).
 * - `LastTouchAttribution` is set when absent or when `eventDate` is at or after the stored
 *   last-touch `CapturedAt` (or `LastSeenAt`).
 *
 * Returns `true` if at least one column on `visitor` was modified.
 */
export function ApplyVisitorTouchAttribution(
    visitor: MJVisitorEntity,
    snapshot: VisitorAttributionSnapshot,
    eventDate: Date,
): boolean {
    const eventMs = eventDate.getTime();
    if (!Number.isFinite(eventMs)) {
        return false;
    }
    let dirty = false;

    const existingFirstSeenMs = toTimestampMs(visitor.FirstSeenAt);
    if (existingFirstSeenMs == null || eventMs < existingFirstSeenMs) {
        visitor.FirstSeenAt = eventDate;
        dirty = true;
    }

    const existingLastSeenMs = toTimestampMs(visitor.LastSeenAt);
    if (existingLastSeenMs == null || eventMs > existingLastSeenMs) {
        visitor.LastSeenAt = eventDate;
        dirty = true;
    }

    const existingFirstAttr = readVisitorAttribution(
        visitor.FirstTouchAttributionObject,
        visitor.FirstTouchAttribution,
    );
    const existingFirstAttrMs = toTimestampMs(existingFirstAttr?.CapturedAt) ?? existingFirstSeenMs;
    if (!existingFirstAttr || existingFirstAttrMs == null || eventMs < existingFirstAttrMs) {
        visitor.FirstTouchAttribution = JSON.stringify(snapshot);
        dirty = true;
    }

    const existingLastAttr = readVisitorAttribution(
        visitor.LastTouchAttributionObject,
        visitor.LastTouchAttribution,
    );
    const existingLastAttrMs = toTimestampMs(existingLastAttr?.CapturedAt) ?? existingLastSeenMs;
    if (!existingLastAttr || existingLastAttrMs == null || eventMs >= existingLastAttrMs) {
        visitor.LastTouchAttribution = JSON.stringify(snapshot);
        dirty = true;
    }

    return dirty;
}

/**
 * Unified first-party visitor identity service (`MJ: Visitors`).
 *
 * All data access is explicitly parameterized by `contextUser` and `provider` (`IMetadataProvider`)
 * to guarantee multi-provider and per-request transaction safety.
 */
interface InFlightMutationState {
    Count: number;
    ErasedConcurrently: boolean;
    GpcSetConcurrently: boolean;
    ConsentDeniedConcurrently: boolean;
    ConsentResetToUnknownConcurrently: boolean;
    DeniedCategories: Set<string>;
}

/** Internal sentinel error thrown inside a merge transaction when any participating visitor was concurrently erased. */
class VisitorConcurrentlyErasedError extends Error {
    public constructor(message: string) {
        super(message);
        this.name = 'VisitorConcurrentlyErasedError';
    }
}

interface ClusterMutationTracker {
    Track: (visitorID: string) => void;
    StateFor: (visitorID: string) => InFlightMutationState | undefined;
    HasConcurrentErasure: () => boolean;
    ReleaseAll: () => void;
}

const IN_FLIGHT_VISITOR_MUTATIONS_KEY = '___MJ_CORE_VISITOR_IN_FLIGHT_MUTATIONS';

function getSharedInFlightVisitorMutations(): UUIDMap<InFlightMutationState> {
    const store = GetGlobalObjectStore();
    const existing = store[IN_FLIGHT_VISITOR_MUTATIONS_KEY] as UUIDMap<InFlightMutationState> | undefined;
    if (existing) {
        return existing;
    }
    const created = new UUIDMap<InFlightMutationState>();
    store[IN_FLIGHT_VISITOR_MUTATIONS_KEY] = created;
    return created;
}

function collectDeniedCategoryKeys(categories?: Record<string, boolean> | null): string[] {
    if (!categories || typeof categories !== 'object' || Array.isArray(categories)) {
        return [];
    }
    return Object.entries(categories)
        .filter(([, allowed]) => allowed !== undefined && allowed !== true)
        .map(([category]) => category);
}

export class CoreVisitorService extends BaseSingleton<CoreVisitorService> {
    private get inFlightVisitorMutations(): UUIDMap<InFlightMutationState> {
        return getSharedInFlightVisitorMutations();
    }

    public constructor() {
        super();
    }

    /** Tracks an active visitor mutation (`ApplyTouchAttributionIfNotErased` / `updateExistingVisitorVisit`) with deterministic `finally` cleanup. */
    private trackInFlightMutation(visitorID: string): { State: InFlightMutationState; Release: () => void } {
        const existing = this.inFlightVisitorMutations.Get(visitorID);
        const state: InFlightMutationState = existing ?? {
            Count: 0,
            ErasedConcurrently: false,
            GpcSetConcurrently: false,
            ConsentDeniedConcurrently: false,
            ConsentResetToUnknownConcurrently: false,
            DeniedCategories: new Set<string>(),
        };
        state.Count++;
        this.inFlightVisitorMutations.Set(visitorID, state);
        return {
            State: state,
            Release: () => {
                state.Count--;
                if (state.Count <= 0) {
                    this.inFlightVisitorMutations.Delete(visitorID);
                }
            },
        };
    }

    /** Tracks a set of participating visitor IDs and reports whether any saw a concurrent erasure. */
    private createClusterMutationTracker(): ClusterMutationTracker {
        const tracked = new UUIDMap<{ State: InFlightMutationState; Release: () => void }>();
        return {
            Track: (visitorID: string): void => {
                if (!visitorID || tracked.Has(visitorID)) {
                    return;
                }
                tracked.Set(visitorID, this.trackInFlightMutation(visitorID));
            },
            StateFor: (visitorID: string): InFlightMutationState | undefined => tracked.Get(visitorID)?.State,
            HasConcurrentErasure: (): boolean => {
                for (const entry of tracked.Values()) {
                    if (entry.State.ErasedConcurrently) {
                        return true;
                    }
                }
                return false;
            },
            ReleaseAll: (): void => {
                for (const entry of tracked.Values()) {
                    entry.Release();
                }
                tracked.Clear();
            },
        };
    }

    /** Flags any in-flight mutation for `visitorID` so it cannot overwrite concurrent erasure, GPC, Denied, Unknown reset, or denied categories. */
    private notifyVisitorPrivacyInFlight(
        visitorID: string,
        flags: {
            Erased?: boolean;
            Gpc?: boolean;
            Denied?: boolean;
            ResetToUnknown?: boolean;
            DeniedCategories?: ReadonlyArray<string>;
        },
    ): void {
        const state = this.inFlightVisitorMutations.Get(visitorID);
        if (!state) {
            return;
        }
        if (flags.Erased) {
            state.ErasedConcurrently = true;
        }
        if (flags.Gpc) {
            state.GpcSetConcurrently = true;
        }
        if (flags.Denied) {
            state.ConsentDeniedConcurrently = true;
        }
        if (flags.ResetToUnknown) {
            state.ConsentResetToUnknownConcurrently = true;
        }
        for (const cat of flags.DeniedCategories ?? []) {
            state.DeniedCategories.add(cat);
        }
    }

    /** Returns the process-global singleton instance backed by `BaseSingleton`. */
    public static get Instance(): CoreVisitorService {
        return CoreVisitorService.getInstance<CoreVisitorService>();
    }

    /** Computes the SHA-256 hex digest of an opaque `mj_vid` cookie token. */
    public HashVisitorKey(rawVisitorKey: string): string {
        return HashVisitorKey(rawVisitorKey);
    }

    /** Generates a cryptographically random opaque `mj_vid` cookie token. */
    public GenerateVisitorKey(): string {
        return GenerateVisitorKey();
    }

    /** Evaluates jurisdiction-aware tracking & enrichment consent rules. */
    public EvaluateConsent(input: VisitorConsentEvaluationInput): VisitorConsentDecision {
        return EvaluateVisitorConsent(input);
    }

    /**
     * Resolves a verified email address to a polymorphic `(EntityID, RecordID)` pair using the
     * deployment-configured target entity (defaults to `MJ: Users` keyed by `Email`, falling back
     * to legacy unprefixed `Users` when `MJ: Users` is absent).
     * Supports arbitrary single-column and composite primary keys via `CompositeKey.FromEntityRecord`.
     */
    public async ResolveIdentityByEmail(
        email: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
        target?: VisitorIdentityResolutionTarget,
    ): Promise<ResolvedVisitorPrincipal | undefined> {
        try {
            const trimmed = (email ?? '').trim();
            if (!trimmed) {
                return undefined;
            }
            const explicitEntityName = target?.EntityName?.trim();
            const emailField = target?.EmailField?.trim() || 'Email';
            if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(emailField)) {
                LogError(`[CoreVisitorService] invalid identity-resolution EmailField identifier '${emailField}'.`);
                return undefined;
            }
            const entityInfo = explicitEntityName
                ? provider.EntityByName(explicitEntityName)
                : provider.EntityByName('MJ: Users') ?? provider.EntityByName('Users');
            if (!entityInfo) {
                LogError(
                    `[CoreVisitorService] identity-resolution entity '${explicitEntityName ?? 'MJ: Users'}' not found in metadata.`,
                );
                return undefined;
            }
            const entityName = entityInfo.Name || explicitEntityName || 'MJ: Users';
            const pkNames = entityInfo.PrimaryKeys.map((pk) => pk.Name);
            const rv = createRunViewForProvider(provider);
            const result = await rv.RunView<Record<string, unknown>>(
                {
                    EntityName: entityName,
                    ExtraFilter: `${emailField} = '${EscapeSQLString(trimmed)}'`,
                    Fields: pkNames,
                    MaxRows: 1,
                    SkipTotalRowCount: true,
                    ResultType: 'simple',
                },
                contextUser,
            );
            if (!result.Success) {
                LogError(`[CoreVisitorService] identity lookup failed for '${entityName}.${emailField}': ${result.ErrorMessage}`);
                return undefined;
            }
            const row = result.Results?.[0];
            if (!row) {
                return undefined;
            }
            const key = CompositeKey.FromEntityRecord(entityInfo, row);
            if (key.KeyValuePairs.length === 0 || key.KeyValuePairs.some((kv) => kv.Value == null)) {
                return undefined;
            }
            const rawRecordId = key.ToCompactURLSegment();
            if (!rawRecordId) {
                return undefined;
            }
            const recordId =
                IsSingleUuidPrimaryKeyEntity(entityInfo) && IsValidUUID(rawRecordId)
                    ? NormalizeUUID(rawRecordId)
                    : rawRecordId;
            return { EntityID: entityInfo.ID, RecordID: recordId };
        } catch (err) {
            LogError(`[CoreVisitorService] ResolveIdentityByEmail failed: ${err instanceof Error ? err.message : String(err)}`);
            return undefined;
        }
    }

    /**
     * Loads a visitor by its raw `mj_vid` cookie token (hashed via SHA-256 before querying).
     * Optionally walks `MergedIntoVisitorID` to return the canonical root visitor.
     */
    public async FindVisitorByRawKey(
        rawVisitorKey: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
        options?: VisitorLookupOptions,
    ): Promise<MJVisitorEntity | null> {
        const hash = HashVisitorKey(rawVisitorKey);
        return this.FindVisitorByHash(hash, contextUser, provider, options);
    }

    /**
     * Loads a visitor by its 64-character SHA-256 `VisitorKeyHash`.
     * Optionally walks `MergedIntoVisitorID` to return the canonical root visitor.
     */
    public async FindVisitorByHash(
        visitorKeyHash: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
        options?: VisitorLookupOptions,
    ): Promise<MJVisitorEntity | null> {
        const normalizedHash = visitorKeyHash.trim().toLowerCase();
        if (!IsValidVisitorKeyHash(normalizedHash)) {
            return null;
        }
        return this.findSingleVisitor(`VisitorKeyHash = '${EscapeSQLString(normalizedHash)}'`, contextUser, provider, options);
    }

    /** Loads a visitor record by primary key ID. */
    public async FindVisitorByID(
        visitorID: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
        options?: VisitorLookupOptions,
    ): Promise<MJVisitorEntity | null> {
        const trimmed = visitorID.trim();
        if (!trimmed) {
            return null;
        }
        return this.findSingleVisitor(`ID = '${EscapeSQLString(trimmed)}'`, contextUser, provider, options);
    }

    /**
     * Loads at most one visitor matching `extraFilter`. A failed lookup throws (fail closed) rather than returning
     * `null`, so callers never mistake a database error for "no visitor" and skip an erasure / consent check.
     */
    private async findSingleVisitor(
        extraFilter: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
        options: VisitorLookupOptions | undefined,
    ): Promise<MJVisitorEntity | null> {
        const rv = createRunViewForProvider(provider);
        const result = await rv.RunView<MJVisitorEntity>(
            {
                EntityName: VISITORS_ENTITY,
                ExtraFilter: extraFilter,
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'entity_object',
                ...(options?.BypassCache ? { BypassCache: true } : {}),
            },
            contextUser,
        );
        if (!result.Success) {
            throw new Error(`[CoreVisitorService] visitor lookup failed: ${result.ErrorMessage ?? 'unknown error'}`);
        }
        const visitor = result.Results?.[0];
        if (!visitor) {
            return null;
        }
        if (options?.FollowMergeChain) {
            return this.ResolveCanonicalVisitor(visitor, contextUser, provider, { BypassCache: options.BypassCache });
        }
        return visitor;
    }

    /**
     * Follows `Visitor.MergedIntoVisitorID` pointers to the canonical surviving visitor with cycle
     * detection and a hop ceiling of {@link MAX_VISITOR_MERGE_CHAIN_HOPS}.
     */
    public async ResolveCanonicalVisitor(
        visitor: MJVisitorEntity,
        contextUser: UserInfo,
        provider: IMetadataProvider,
        options?: Pick<VisitorLookupOptions, 'BypassCache'>,
    ): Promise<MJVisitorEntity> {
        let current = visitor;
        const visited = new UUIDSet();
        visited.Add(current.ID);

        for (let hop = 0; hop < MAX_VISITOR_MERGE_CHAIN_HOPS; hop++) {
            const nextID = current.MergedIntoVisitorID;
            if (!nextID || visited.Has(nextID)) {
                break;
            }
            const nextVisitor = await this.FindVisitorByID(nextID, contextUser, provider, {
                BypassCache: options?.BypassCache,
            });
            if (!nextVisitor) {
                break;
            }
            visited.Add(nextVisitor.ID);
            current = nextVisitor;
        }
        return current;
    }

    /**
     * Batch-loads visitors for a set of SHA-256 `VisitorKeyHash` values in a single query,
     * returning a map keyed by lowercase `VisitorKeyHash`.
     */
    public async FindVisitorsByHashes(
        visitorKeyHashes: ReadonlyArray<string>,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<Map<string, MJVisitorEntity>> {
        const uniqueHashes = Array.from(
            new Set(
                visitorKeyHashes
                    .map((h) => h.trim().toLowerCase())
                    .filter((h) => IsValidVisitorKeyHash(h)),
            ),
        );
        const byHash = new Map<string, MJVisitorEntity>();
        if (uniqueHashes.length === 0) {
            return byHash;
        }
        const inList = uniqueHashes.map((h) => `'${EscapeSQLString(h)}'`).join(', ');
        const rv = createRunViewForProvider(provider);
        const result = await rv.RunView<MJVisitorEntity>(
            {
                EntityName: VISITORS_ENTITY,
                ExtraFilter: `VisitorKeyHash IN (${inList})`,
                ResultType: 'entity_object',
                // Erasure / consent state must never be served from a cache a concurrent `/forget` or `/consent` raced.
                BypassCache: true,
            },
            contextUser,
        );
        if (!result.Success) {
            // Fail closed: an empty map would let erased / GPC / denied visitors be treated as unknown.
            throw new Error(`[CoreVisitorService] batch visitor lookup failed: ${result.ErrorMessage ?? 'unknown error'}`);
        }
        for (const row of result.Results ?? []) {
            if (row.VisitorKeyHash) {
                byHash.set(row.VisitorKeyHash.toLowerCase(), row);
            }
        }
        return byHash;
    }

    /**
     * Resolves an active `MJ: Jurisdictions` record by `JurisdictionID` or ISO `JurisdictionCode`.
     * Both lookup paths require `Status = 'Active'`.
     */
    public async FindActiveJurisdiction(
        jurisdictionID: string | null | undefined,
        jurisdictionCode: string | null | undefined,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<MJJurisdictionEntity | null> {
        return this.resolveJurisdiction(jurisdictionID, jurisdictionCode, contextUser, provider);
    }

    /**
     * Resolves an existing visitor by SHA-256 `VisitorKeyHash` or creates a new anonymous `MJ: Visitors`
     * record without ever storing the raw cookie token. Enforces jurisdiction-aware consent and
     * respects `IsErased = true` (never re-hydrating erased PII or attribution).
     */
    public async GetOrCreateVisitor(
        input: GetOrCreateVisitorInput,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<GetOrCreateVisitorResult> {
        const keyResolution = this.resolveInputVisitorHash(input);
        const inputJurisdiction =
            input.JurisdictionID || input.JurisdictionCode
                ? await this.resolveJurisdiction(input.JurisdictionID, input.JurisdictionCode, contextUser, provider)
                : null;
        const existing = await this.FindVisitorByHash(keyResolution.Hash, contextUser, provider, {
            FollowMergeChain: true,
            BypassCache: true,
        });
        const jurisdiction =
            inputJurisdiction ??
            (existing?.JurisdictionID
                ? await this.resolveJurisdiction(existing.JurisdictionID, null, contextUser, provider)
                : null);
        const seenAt = input.SeenAt ?? new Date();

        if (existing) {
            return this.updateExistingVisitorVisit(existing, input, keyResolution.Hash, jurisdiction, seenAt, contextUser, provider);
        }

        return this.createNewVisitor(input, keyResolution, jurisdiction, seenAt, contextUser, provider);
    }

    /**
     * Updates a visitor's `TrackingConsentState`, optional `JurisdictionID`, `GlobalPrivacyControl`,
     * and granular consent categories in `Visitor.Configuration`.
     */
    public async UpdateConsentState(
        input: UpdateVisitorConsentInput,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<MJVisitorEntity | null> {
        const visitor = await this.resolveVisitorLocator(input, contextUser, provider, true);
        if (!visitor || visitor.IsErased) {
            return visitor;
        }
        // Start tracking BEFORE resolveJurisdiction so concurrent ForgetVisitor / opt-out during lookup is observed.
        const tracker = this.trackInFlightMutation(visitor.ID);
        try {
            const jurisdiction = await this.resolveJurisdiction(
                input.JurisdictionID ?? (input.JurisdictionCode ? null : visitor.JurisdictionID),
                input.JurisdictionCode ?? null,
                contextUser,
                provider,
            );
            return await this.commitConsentStateUpdate(visitor, input, jurisdiction, tracker.State, contextUser, provider);
        } finally {
            tracker.Release();
        }
    }

    /** Re-applies erasure PII scrubbing if a concurrent `ForgetVisitor` occurred during an in-flight `Save()`. */
    private async reapplyConcurrentErasureIfNeeded(
        visitor: MJVisitorEntity,
        state: InFlightMutationState,
    ): Promise<boolean> {
        if (!state.ErasedConcurrently) {
            return false;
        }
        this.clearVisitorPiiFields(visitor);
        if (!(await visitor.Save())) {
            throw new Error(
                `Failed re-erasing visitor ${visitor.ID} after concurrent erasure: ${
                    visitor.LatestResult?.CompleteMessage ?? 'unknown error'
                }`,
            );
        }
        return true;
    }

    /** Persists a consent-state update while honoring concurrent erasure, opt-out, and denied category signals. */
    private async commitConsentStateUpdate(
        initialVisitor: MJVisitorEntity,
        input: UpdateVisitorConsentInput,
        jurisdiction: MJJurisdictionEntity | null,
        state: InFlightMutationState,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<MJVisitorEntity> {
        const current =
            (await this.FindVisitorByID(initialVisitor.ID, contextUser, provider, { BypassCache: true })) ??
            initialVisitor;
        if (current.IsErased || state.ErasedConcurrently) {
            return current;
        }
        const deniedCategories = collectDeniedCategoryKeys(input.ConsentCategories);
        const privacyFlags = {
            Gpc: input.GlobalPrivacyControl === true,
            Denied: input.TrackingConsentState === 'Denied',
            ResetToUnknown: input.TrackingConsentState === 'Unknown',
            DeniedCategories: deniedCategories,
        };
        if (privacyFlags.Gpc || privacyFlags.Denied || privacyFlags.ResetToUnknown || deniedCategories.length > 0) {
            this.notifyVisitorPrivacyInFlight(current.ID, privacyFlags);
        }
        const prevConsentState = current.TrackingConsentState;
        const prevConfigRaw = current.Configuration;
        const currentCfg = readVisitorConfiguration(current);
        let mergedInput: UpdateVisitorConsentInput = input;
        if (input.PreserveConcurrentOptOut) {
            this.mergeStrictConsentOverFreshRow(current, input, jurisdiction, true);
        } else {
            const effectiveGpc =
                input.GlobalPrivacyControl === true ||
                (input.GlobalPrivacyControl === undefined && currentCfg?.GlobalPrivacyControl === true);
            mergedInput = effectiveGpc ? { ...input, GlobalPrivacyControl: true } : input;
            current.TrackingConsentState = input.TrackingConsentState;
            this.applyConsentJurisdiction(current, mergedInput, jurisdiction);
            this.assignConfiguration(current, this.buildConsentConfiguration(current, mergedInput));
        }

        if (hasDirectSqlUpdateProvider(provider)) {
            return await this.commitConsentViaConditionalSql(
                current,
                mergedInput,
                jurisdiction,
                prevConsentState,
                prevConfigRaw,
                privacyFlags,
                state,
                contextUser,
                provider,
            );
        }
        if (!(await current.Save())) {
            throw new Error(
                `Failed to update visitor consent state: ${current.LatestResult?.CompleteMessage ?? 'unknown error'}`,
            );
        }
        if (privacyFlags.Gpc || privacyFlags.Denied || privacyFlags.ResetToUnknown || deniedCategories.length > 0) {
            this.notifyVisitorPrivacyInFlight(current.ID, privacyFlags);
        }
        if (await this.reapplyConcurrentErasureIfNeeded(current, state)) {
            return current;
        }
        await this.reconcileConcurrentConsentOptOut(current, state);
        return current;
    }

    /** Executes cross-process CAS update retries on SQL providers so concurrent opt-outs/erasures across workers are never overwritten. */
    private async commitConsentViaConditionalSql(
        current: MJVisitorEntity,
        mergedInput: UpdateVisitorConsentInput,
        jurisdiction: MJJurisdictionEntity | null,
        prevConsentState: MJVisitorEntity['TrackingConsentState'],
        prevConfigRaw: string | null,
        privacyFlags: { Gpc: boolean; Denied: boolean; ResetToUnknown: boolean; DeniedCategories: string[] },
        state: InFlightMutationState,
        contextUser: UserInfo,
        provider: IMetadataProvider & DirectSqlUpdateProvider,
    ): Promise<MJVisitorEntity> {
        const shouldNotify =
            privacyFlags.Gpc ||
            privacyFlags.Denied ||
            privacyFlags.ResetToUnknown ||
            privacyFlags.DeniedCategories.length > 0;
        // Bounded CAS retries on concurrent row updates before failing closed rather than writing blind.
        const maxCasAttempts = 3;
        let candidate = current;
        let expectedConsentState = prevConsentState;
        let expectedConfigRaw = prevConfigRaw;

        for (let attempt = 1; attempt <= maxCasAttempts; attempt++) {
            if (await this.updateVisitorConsentCasSql(candidate, expectedConsentState, expectedConfigRaw, contextUser, provider)) {
                if (shouldNotify) {
                    this.notifyVisitorPrivacyInFlight(candidate.ID, privacyFlags);
                }
                return candidate;
            }
            const reloaded = await this.FindVisitorByID(candidate.ID, contextUser, provider, { BypassCache: true });
            if (!reloaded || reloaded.IsErased || state.ErasedConcurrently) {
                return reloaded ?? candidate;
            }
            expectedConsentState = reloaded.TrackingConsentState;
            expectedConfigRaw = reloaded.Configuration;
            candidate = this.mergeStrictConsentOverFreshRow(
                reloaded,
                mergedInput,
                jurisdiction,
                Boolean(mergedInput.PreserveConcurrentOptOut) || expectedConsentState !== prevConsentState,
            );
        }
        throw new Error(
            `Failed saving visitor consent state for ${candidate.ID} after ${maxCasAttempts} CAS attempts due to concurrent modifications.`,
        );
    }

    /**
     * Applies `input` onto `reloaded` conservatively so any concurrent opt-out (`Denied`, GPC, denied category) wins;
     * when `concurrentConsentReset` is true (`Granted` raced a concurrent `-> Unknown` reset), `'Unknown'` also wins.
     */
    private mergeStrictConsentOverFreshRow(
        reloaded: MJVisitorEntity,
        input: UpdateVisitorConsentInput,
        jurisdiction: MJJurisdictionEntity | null,
        concurrentConsentReset: boolean = false,
    ): MJVisitorEntity {
        const freshCfg = readVisitorConfiguration(reloaded) ?? {};
        const conservativeCategories = mergeConsentCategoriesConservatively(
            freshCfg.ConsentCategories,
            input.ConsentCategories,
        );
        const effectiveGpc = freshCfg.GlobalPrivacyControl === true || input.GlobalPrivacyControl === true;
        reloaded.TrackingConsentState =
            reloaded.TrackingConsentState === 'Denied' || input.TrackingConsentState === 'Denied'
                ? 'Denied'
                : concurrentConsentReset && reloaded.TrackingConsentState === 'Unknown' && input.TrackingConsentState === 'Granted'
                  ? 'Unknown'
                  : input.TrackingConsentState;
        this.applyConsentJurisdiction(reloaded, input, jurisdiction);
        this.assignConfiguration(reloaded, {
            ...freshCfg,
            ...(conservativeCategories ? { ConsentCategories: conservativeCategories } : {}),
            ...(effectiveGpc ? { GlobalPrivacyControl: true } : {}),
        });
        return reloaded;
    }

    private async updateVisitorConsentCasSql(
        visitor: MJVisitorEntity,
        prevConsentState: MJVisitorEntity['TrackingConsentState'],
        prevConfigRaw: string | null,
        contextUser: UserInfo,
        provider: IMetadataProvider & DirectSqlUpdateProvider,
    ): Promise<boolean> {
        const entityInfo = provider.EntityByName(VISITORS_ENTITY);
        const schema = entityInfo?.SchemaName ?? provider.ConfigData?.MJCoreSchemaName ?? '__mj';
        const tableRef = provider.QuoteSchemaAndView(schema, entityInfo?.BaseTable ?? 'Visitor');
        const q = (col: string): string => provider.QuoteIdentifier(col);
        const p = (idx: number): string => provider.BuildParameterPlaceholder(idx);
        const isPg = provider.PlatformKey === 'postgresql' || provider.BuildParameterPlaceholder(0).startsWith('$');
        const setClause = `SET ${q('TrackingConsentState')} = ${p(0)}, ${q('JurisdictionID')} = ${p(1)}, ${q('Configuration')} = ${p(2)}`;
        const whereClause =
            `WHERE ${q('ID')} = ${p(3)} AND ${q('IsErased')} = ${isPg ? 'FALSE' : '0'} ` +
            `AND ${q('TrackingConsentState')} = ${p(4)} AND COALESCE(${q('Configuration')}, '') = ${p(5)}`;
        const sql = isPg
            ? `WITH updated AS (UPDATE ${tableRef} ${setClause} ${whereClause} RETURNING 1) SELECT COUNT(*)::int AS ${q('UpdatedCount')} FROM updated`
            : `UPDATE ${tableRef} ${setClause} ${whereClause}; SELECT @@ROWCOUNT AS ${q('UpdatedCount')};`;
        const rows = await provider.ExecuteSQL<{ UpdatedCount?: number }>(
            sql,
            [visitor.TrackingConsentState, visitor.JurisdictionID, visitor.Configuration, visitor.ID, prevConsentState, prevConfigRaw ?? ''],
            { isMutation: true },
            contextUser,
        );
        const updated = Number(rows?.[0]?.UpdatedCount ?? 0) > 0;
        if (updated) {
            await InvalidateDirectSqlEntityCaches(VISITORS_ENTITY, provider);
        }
        return updated;
    }

    /** Ensures a concurrent `Denied`, `Unknown` reset, `GlobalPrivacyControl`, or denied category is never overwritten by a stale write. */
    private async reconcileConcurrentConsentOptOut(
        visitor: MJVisitorEntity,
        state: InFlightMutationState,
    ): Promise<void> {
        await this.applyConcurrentPrivacyReconcileLoop(
            visitor,
            state,
            'Failed reconciling concurrent consent opt-out on visitor',
        );
    }

    /**
     * Re-applies in-flight opt-out/reset privacy signals across bounded Save() passes so signals
     * arriving *during* a compensating Save() are also preserved; returns true when concurrently erased.
     */
    private async applyConcurrentPrivacyReconcileLoop(
        visitor: MJVisitorEntity,
        state: InFlightMutationState,
        errorPrefix: string,
        priorAttribution: { FirstTouch: string | null; LastTouch: string | null; FirstSeen: Date; LastSeen: Date } | null = null,
    ): Promise<boolean> {
        // Bounded reconciliation passes when new opt-outs/resets race a compensating Save().
        const maxReconcilePasses = 3;
        let attributionRestored = false;
        for (let pass = 1; pass <= maxReconcilePasses; pass++) {
            const cfg = readVisitorConfiguration(visitor) ?? {};
            const needsGpc = state.GpcSetConcurrently && cfg.GlobalPrivacyControl !== true;
            const needsDenied = state.ConsentDeniedConcurrently && visitor.TrackingConsentState !== 'Denied';
            const needsUnknownReset =
                !needsDenied && state.ConsentResetToUnknownConcurrently && visitor.TrackingConsentState === 'Granted';
            const missingDeniedCategories = Array.from(state.DeniedCategories).filter(
                (cat) => cfg.ConsentCategories?.[cat] !== false,
            );
            const needsAttributionRestore = priorAttribution !== null && !attributionRestored;
            if (!needsGpc && !needsDenied && !needsUnknownReset && missingDeniedCategories.length === 0 && !needsAttributionRestore) {
                break;
            }
            const nextCategories = { ...(cfg.ConsentCategories ?? {}) };
            for (const cat of missingDeniedCategories) {
                nextCategories[cat] = false;
            }
            if (needsGpc || missingDeniedCategories.length > 0) {
                this.assignConfiguration(visitor, {
                    ...cfg,
                    ...(missingDeniedCategories.length > 0 ? { ConsentCategories: nextCategories } : {}),
                    ...(needsGpc ? { GlobalPrivacyControl: true } : {}),
                });
            }
            if (needsDenied) {
                visitor.TrackingConsentState = 'Denied';
            } else if (needsUnknownReset) {
                visitor.TrackingConsentState = 'Unknown';
            }
            if (needsAttributionRestore && priorAttribution) {
                visitor.FirstTouchAttribution = priorAttribution.FirstTouch;
                visitor.LastTouchAttribution = priorAttribution.LastTouch;
                visitor.FirstSeenAt = priorAttribution.FirstSeen;
                visitor.LastSeenAt = priorAttribution.LastSeen;
                attributionRestored = true;
            }
            if (!(await visitor.Save())) {
                throw new Error(
                    `${errorPrefix} ${visitor.ID}: ${visitor.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                );
            }
            if (await this.reapplyConcurrentErasureIfNeeded(visitor, state)) {
                return true;
            }
        }
        return await this.reapplyConcurrentErasureIfNeeded(visitor, state);
    }

    /**
     * Records a third-party enrichment payload strictly inside `Visitor.EnrichmentProfile`.
     * Never writes inferred third-party attributes onto `PrincipalEntityID` / `PrincipalRecordID`
     * and never downgrades `Self Asserted` or `Verified` confidence levels. Enforces jurisdiction consent.
     */
    public async RecordEnrichment(
        input: RecordVisitorEnrichmentInput,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<RecordVisitorEnrichmentResult> {
        const visitor = await this.resolveVisitorLocator(input, contextUser, provider, true);
        if (!visitor) {
            return { Success: false, Visitor: null, Reason: 'visitor_not_found' };
        }
        // Track BEFORE resolveJurisdictionCodeForVisitor so concurrent ForgetVisitor / opt-out during lookup is observed.
        const tracker = this.trackInFlightMutation(visitor.ID);
        try {
            const jurisdictionCode = await this.resolveJurisdictionCodeForVisitor(
                visitor,
                input.JurisdictionCode ?? null,
                contextUser,
                provider,
            );
            return await this.commitEnrichmentUpdate(visitor, input, jurisdictionCode, tracker.State, contextUser, provider);
        } finally {
            tracker.Release();
        }
    }

    private hasConcurrentEnrichmentOptOut(state: InFlightMutationState, requireOptIn: boolean): boolean {
        return (
            state.ConsentDeniedConcurrently ||
            state.GpcSetConcurrently ||
            (requireOptIn && state.ConsentResetToUnknownConcurrently) ||
            state.DeniedCategories.has('enrichment')
        );
    }

    private async commitEnrichmentUpdate(
        initialVisitor: MJVisitorEntity,
        input: RecordVisitorEnrichmentInput,
        jurisdictionCode: string | null,
        state: InFlightMutationState,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<RecordVisitorEnrichmentResult> {
        const current =
            (await this.FindVisitorByID(initialVisitor.ID, contextUser, provider, { BypassCache: true })) ??
            initialVisitor;
        const requireOptIn = IsOptInTrackingJurisdiction(jurisdictionCode);
        const config = readVisitorConfiguration(current);
        const decision = EvaluateVisitorConsent({
            TrackingConsentState: current.TrackingConsentState,
            JurisdictionCode: jurisdictionCode,
            GlobalPrivacyControl: config?.GlobalPrivacyControl === true,
            IsErased: current.IsErased || state.ErasedConcurrently,
            ConsentCategories: config?.ConsentCategories ?? null,
        });
        if (!decision.EnrichmentAllowed || this.hasConcurrentEnrichmentOptOut(state, requireOptIn)) {
            const reason = !decision.EnrichmentAllowed ? decision.Reason : 'enrichment_opt_out';
            return { Success: false, Visitor: current, Reason: reason, ConsentDecision: decision };
        }

        const prevConfidence = current.IdentityConfidence;
        const prevResolutionSource = current.ResolutionSource;
        // Third-party enrichment is strictly isolated inside Visitor.EnrichmentProfile;
        // PrincipalEntityID / PrincipalRecordID remain untouched until explicitly verified.
        this.assignEnrichmentProfile(current, input.EnrichmentProfile);
        if (current.IdentityConfidence === 'Anonymous') {
            current.IdentityConfidence = 'Enrichment Inferred';
            if (!current.ResolutionSource) {
                current.ResolutionSource = 'Enrichment Webhook';
            }
        }

        if (hasDirectSqlUpdateProvider(provider)) {
            return await this.commitEnrichmentViaConditionalSql(current, requireOptIn, decision, contextUser, provider);
        }
        return await this.commitEnrichmentViaEntitySave(
            current,
            state,
            requireOptIn,
            prevConfidence,
            prevResolutionSource,
            decision,
        );
    }

    private async commitEnrichmentViaConditionalSql(
        current: MJVisitorEntity,
        requireOptIn: boolean,
        decision: VisitorConsentDecision,
        contextUser: UserInfo,
        provider: IMetadataProvider & DirectSqlUpdateProvider,
    ): Promise<RecordVisitorEnrichmentResult> {
        const updated = await this.updateVisitorEnrichmentConditionalSql(current, requireOptIn, contextUser, provider);
        if (updated) {
            return { Success: true, Visitor: current, ConsentDecision: decision };
        }
        current.EnrichmentProfile = null;
        const latest = await this.FindVisitorByID(current.ID, contextUser, provider, { BypassCache: true });
        const reason = latest?.IsErased ? 'visitor_erased' : 'enrichment_opt_out';
        return { Success: false, Visitor: latest ?? current, Reason: reason, ConsentDecision: decision };
    }

    private async commitEnrichmentViaEntitySave(
        current: MJVisitorEntity,
        state: InFlightMutationState,
        requireOptIn: boolean,
        prevConfidence: VisitorIdentityConfidence,
        prevResolutionSource: MJVisitorEntity['ResolutionSource'],
        decision: VisitorConsentDecision,
    ): Promise<RecordVisitorEnrichmentResult> {
        if (!(await current.Save())) {
            return {
                Success: false,
                Visitor: current,
                Reason: current.LatestResult?.CompleteMessage ?? 'save_failed',
                ConsentDecision: decision,
            };
        }
        if (await this.reapplyConcurrentErasureIfNeeded(current, state)) {
            return {
                Success: false,
                Visitor: current,
                Reason: 'visitor_erased',
                ConsentDecision: buildErasedConsentDecision(),
            };
        }
        if (this.hasConcurrentEnrichmentOptOut(state, requireOptIn)) {
            const erased = await this.reconcileConcurrentEnrichmentOptOut(
                current,
                state,
                prevConfidence,
                prevResolutionSource,
                requireOptIn,
            );
            return {
                Success: false,
                Visitor: current,
                Reason: erased ? 'visitor_erased' : 'enrichment_opt_out',
                ConsentDecision: erased ? buildErasedConsentDecision() : decision,
            };
        }
        if (state.DeniedCategories.size > 0 || state.ConsentResetToUnknownConcurrently) {
            await this.reconcileConcurrentConsentOptOut(current, state);
            if (state.ErasedConcurrently) {
                return {
                    Success: false,
                    Visitor: current,
                    Reason: 'visitor_erased',
                    ConsentDecision: buildErasedConsentDecision(),
                };
            }
        }
        return { Success: true, Visitor: current, ConsentDecision: decision };
    }

    private async reconcileConcurrentEnrichmentOptOut(
        visitor: MJVisitorEntity,
        state: InFlightMutationState,
        prevConfidence: VisitorIdentityConfidence,
        prevResolutionSource: MJVisitorEntity['ResolutionSource'],
        requireOptIn: boolean,
    ): Promise<boolean> {
        const cfg = readVisitorConfiguration(visitor) ?? {};
        const nextCategories = { ...(cfg.ConsentCategories ?? {}) };
        for (const cat of state.DeniedCategories) {
            nextCategories[cat] = false;
        }
        if (state.GpcSetConcurrently || state.DeniedCategories.size > 0) {
            this.assignConfiguration(visitor, {
                ...cfg,
                ...(state.DeniedCategories.size > 0 ? { ConsentCategories: nextCategories } : {}),
                ...(state.GpcSetConcurrently ? { GlobalPrivacyControl: true } : {}),
            });
        }
        if (state.ConsentDeniedConcurrently) {
            visitor.TrackingConsentState = 'Denied';
        } else if (requireOptIn && state.ConsentResetToUnknownConcurrently && visitor.TrackingConsentState === 'Granted') {
            visitor.TrackingConsentState = 'Unknown';
        }
        visitor.EnrichmentProfile = null;
        visitor.IdentityConfidence = prevConfidence;
        visitor.ResolutionSource = prevResolutionSource;
        if (!(await visitor.Save())) {
            throw new Error(
                `Failed reconciling concurrent enrichment opt-out on visitor ${visitor.ID}: ${
                    visitor.LatestResult?.CompleteMessage ?? 'unknown error'
                }`,
            );
        }
        return await this.reapplyConcurrentErasureIfNeeded(visitor, state);
    }

    private async updateVisitorEnrichmentConditionalSql(
        visitor: MJVisitorEntity,
        requireOptIn: boolean,
        contextUser: UserInfo,
        provider: IMetadataProvider & DirectSqlUpdateProvider,
    ): Promise<boolean> {
        const entityInfo = provider.EntityByName(VISITORS_ENTITY);
        const schema = entityInfo?.SchemaName ?? provider.ConfigData?.MJCoreSchemaName ?? '__mj';
        const tableRef = provider.QuoteSchemaAndView(schema, entityInfo?.BaseTable ?? 'Visitor');
        const q = (col: string): string => provider.QuoteIdentifier(col);
        const p = (idx: number): string => provider.BuildParameterPlaceholder(idx);
        const isPg = provider.PlatformKey === 'postgresql' || provider.BuildParameterPlaceholder(0).startsWith('$');
        const setClause =
            `SET ${q('EnrichmentProfile')} = ${p(0)}, ${q('IdentityConfidence')} = ${p(1)}, ` +
            `${q('ResolutionSource')} = ${p(2)}`;
        const consentPredicate = requireOptIn
            ? `${q('TrackingConsentState')} = 'Granted'`
            : `${q('TrackingConsentState')} <> 'Denied'`;
        const privacyPredicate = buildStrictCategoryPrivacySqlPredicate(q, isPg, consentPredicate, 'enrichment');
        const whereClause = `WHERE ${q('ID')} = ${p(3)} AND ${q('IsErased')} = ${isPg ? 'FALSE' : '0'} ${privacyPredicate}`;
        const sql = isPg
            ? `WITH updated AS (UPDATE ${tableRef} ${setClause} ${whereClause} RETURNING 1) SELECT COUNT(*)::int AS ${q('UpdatedCount')} FROM updated`
            : `UPDATE ${tableRef} ${setClause} ${whereClause}; SELECT @@ROWCOUNT AS ${q('UpdatedCount')};`;
        const rows = await provider.ExecuteSQL<{ UpdatedCount?: number }>(
            sql,
            [visitor.EnrichmentProfile, visitor.IdentityConfidence, visitor.ResolutionSource, visitor.ID],
            { isMutation: true },
            contextUser,
        );
        const updated = Number(rows?.[0]?.UpdatedCount ?? 0) > 0;
        if (updated) {
            await InvalidateDirectSqlEntityCaches(VISITORS_ENTITY, provider);
        }
        return updated;
    }

    /**
     * Advances a visitor to `Self Asserted` confidence (never downgrading `Verified`).
     * Optionally binds a principal pair when explicitly provided by the caller.
     * Protected against concurrent GDPR erasure on both SQL and entity-only providers.
     */
    public async RecordSelfAssertedIdentity(
        input: RecordSelfAssertedIdentityInput,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<MJVisitorEntity | null> {
        const visitor = await this.resolveVisitorLocator(input, contextUser, provider, true);
        if (!visitor || visitor.IsErased) {
            return null;
        }
        const tracker = this.createClusterMutationTracker();
        tracker.Track(visitor.ID);
        try {
            const normalizedPrincipal = normalizePrincipalInput(input.Principal, provider);
            const descendants = normalizedPrincipal
                ? await this.loadTransitiveMergedDescendants(visitor.ID, [], contextUser, provider)
                : [];
            for (const child of descendants) {
                if (!child.IsErased) {
                    tracker.Track(child.ID);
                }
            }
            const fresh = await this.FindVisitorByID(visitor.ID, contextUser, provider, { BypassCache: true });
            if (!fresh || fresh.IsErased || tracker.HasConcurrentErasure()) {
                return null;
            }
            fresh.IdentityConfidence = higherIdentityConfidence(fresh.IdentityConfidence, 'Self Asserted');
            if (!fresh.ResolutionSource) {
                fresh.ResolutionSource = input.ResolutionSource ?? 'Form Submit';
            }
            if (normalizedPrincipal && !fresh.PrincipalEntityID) {
                fresh.PrincipalEntityID = normalizedPrincipal.EntityID;
                fresh.PrincipalRecordID = normalizedPrincipal.RecordID;
                fresh.ResolvedAt = fresh.ResolvedAt ?? new Date();
            }
            const descendantsToStamp =
                fresh.PrincipalEntityID && fresh.PrincipalRecordID
                    ? descendants.filter((child) => this.needsDescendantPropagation(child, fresh, provider))
                    : [];
            return await this.persistSelfAssertedIdentity(fresh, descendantsToStamp, tracker, contextUser, provider);
        } finally {
            tracker.ReleaseAll();
        }
    }

    private async persistSelfAssertedIdentity(
        visitor: MJVisitorEntity,
        descendantsToStamp: MJVisitorEntity[],
        tracker: ClusterMutationTracker,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<MJVisitorEntity | null> {
        try {
            await this.persistIdentityWithDescendants(
                visitor,
                descendantsToStamp,
                tracker,
                'Failed to record self-asserted identity',
                contextUser,
                provider,
            );
            return visitor;
        } catch (err) {
            if (err instanceof VisitorConcurrentlyErasedError) {
                return null;
            }
            throw err;
        }
    }

    /**
     * Promotes a visitor to `Verified` identity confidence bound to `(PrincipalEntityID, PrincipalRecordID)`.
     * If another canonical visitor already exists for the same principal, merges the anonymous visitor
     * into that canonical visitor via {@link MergeVisitorIdentity} while preserving attribution.
     * Propagates the canonical principal and flattened `MergedIntoVisitorID` onto all transitive merged
     * descendants so single-join retroactive attribution SQL and `vwSplitTestExposures` resolve pre-signup
     * events regardless of merge-vs-promotion ordering.
     * Protected against concurrent GDPR erasure on both SQL and entity-only providers.
     */
    public async PromoteVerifiedIdentity(
        input: PromoteVerifiedIdentityInput,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<PromoteVerifiedIdentityResult> {
        const normalizedPrincipal = normalizePrincipalInput(input.Principal, provider);
        if (!normalizedPrincipal) {
            return { Success: false, CanonicalVisitor: null, Reason: 'invalid_principal_pair' };
        }
        const visitor = await this.resolveVisitorLocator(input, contextUser, provider, true);
        if (!visitor) {
            return { Success: false, CanonicalVisitor: null, Reason: 'visitor_not_found' };
        }
        if (visitor.IsErased) {
            return { Success: false, CanonicalVisitor: null, Reason: 'visitor_erased' };
        }
        const tracker = this.createClusterMutationTracker();
        tracker.Track(visitor.ID);
        try {
            return await this.executePromoteVerifiedIdentity(
                visitor,
                normalizedPrincipal,
                input,
                tracker,
                contextUser,
                provider,
            );
        } finally {
            tracker.ReleaseAll();
        }
    }

    private async executePromoteVerifiedIdentity(
        visitor: MJVisitorEntity,
        normalizedPrincipal: ResolvedVisitorPrincipal,
        input: PromoteVerifiedIdentityInput,
        tracker: ClusterMutationTracker,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<PromoteVerifiedIdentityResult> {
        const existingVisitorPrincipal = extractVisitorPrincipal(visitor, provider);
        if (
            visitor.IdentityConfidence === 'Verified' &&
            existingVisitorPrincipal &&
            !principalsEqual(existingVisitorPrincipal, normalizedPrincipal, provider)
        ) {
            return { Success: false, CanonicalVisitor: null, Reason: 'conflicting_verified_principal' };
        }

        const existingPrincipalVisitor = await this.findCanonicalVisitorForPrincipal(
            normalizedPrincipal,
            contextUser,
            provider,
        );
        if (tracker.HasConcurrentErasure()) {
            return { Success: false, CanonicalVisitor: null, Reason: 'visitor_erased' };
        }
        if (existingPrincipalVisitor && !UUIDsEqual(existingPrincipalVisitor.ID, visitor.ID)) {
            const merged = await this.MergeVisitorIdentity(
                {
                    SourceVisitorID: visitor.ID,
                    TargetVisitorID: existingPrincipalVisitor.ID,
                    Principal: normalizedPrincipal,
                    IdentityConfidence: 'Verified',
                    ResolutionSource: input.ResolutionSource,
                },
                contextUser,
                provider,
            );
            return {
                Success: merged.Success,
                CanonicalVisitor: merged.CanonicalVisitor,
                MergedSourceVisitorID: merged.Success ? visitor.ID : undefined,
                Reason: merged.Reason,
            };
        }

        const descendants = await this.loadTransitiveMergedDescendants(visitor.ID, [], contextUser, provider);
        for (const child of descendants) {
            if (!child.IsErased) {
                tracker.Track(child.ID);
            }
        }
        if (this.hasConflictingDescendantPrincipal(descendants, normalizedPrincipal, provider)) {
            return { Success: false, CanonicalVisitor: null, Reason: 'conflicting_verified_principal' };
        }

        const fresh = await this.FindVisitorByID(visitor.ID, contextUser, provider, { BypassCache: true });
        if (!fresh || fresh.IsErased || tracker.HasConcurrentErasure()) {
            return { Success: false, CanonicalVisitor: null, Reason: 'visitor_erased' };
        }
        const freshPrincipal = extractVisitorPrincipal(fresh, provider);
        if (
            fresh.IdentityConfidence === 'Verified' &&
            freshPrincipal &&
            !principalsEqual(freshPrincipal, normalizedPrincipal, provider)
        ) {
            return { Success: false, CanonicalVisitor: null, Reason: 'conflicting_verified_principal' };
        }

        fresh.PrincipalEntityID = normalizedPrincipal.EntityID;
        fresh.PrincipalRecordID = normalizedPrincipal.RecordID;
        fresh.IdentityConfidence = 'Verified';
        fresh.ResolutionSource = input.ResolutionSource;
        fresh.ResolvedAt = fresh.ResolvedAt ?? input.ResolvedAt ?? new Date();
        const descendantsToStamp = descendants.filter((child) =>
            this.needsDescendantPropagation(child, fresh, provider),
        );
        return this.persistPromotedVerifiedIdentity(fresh, descendantsToStamp, tracker, contextUser, provider);
    }

    private async persistPromotedVerifiedIdentity(
        visitor: MJVisitorEntity,
        descendantsToStamp: MJVisitorEntity[],
        tracker: ClusterMutationTracker,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<PromoteVerifiedIdentityResult> {
        try {
            await this.persistIdentityWithDescendants(
                visitor,
                descendantsToStamp,
                tracker,
                'save_failed',
                contextUser,
                provider,
            );
            return { Success: true, CanonicalVisitor: visitor };
        } catch (err) {
            if (err instanceof VisitorConcurrentlyErasedError) {
                return { Success: false, CanonicalVisitor: null, Reason: 'visitor_erased' };
            }
            return {
                Success: false,
                CanonicalVisitor: null,
                Reason: err instanceof Error ? err.message : 'save_failed',
            };
        }
    }

    private async persistIdentityWithDescendants(
        canonical: MJVisitorEntity,
        descendantsToStamp: MJVisitorEntity[],
        tracker: ClusterMutationTracker,
        errorPrefix: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<void> {
        if (descendantsToStamp.length === 0) {
            await this.persistSingleIdentityRow(canonical, tracker, errorPrefix, contextUser, provider);
            return;
        }
        await this.withIsolatedTransactionalProvider(provider, async (effectiveProvider) => {
            await this.runOptionalTransaction(effectiveProvider, async () => {
                if (hasDirectSqlUpdateProvider(effectiveProvider)) {
                    await this.persistIdentityClusterViaConditionalSql(
                        canonical,
                        descendantsToStamp,
                        tracker,
                        contextUser,
                        effectiveProvider,
                    );
                } else {
                    await this.persistIdentityClusterViaEntitySaves(
                        canonical,
                        descendantsToStamp,
                        tracker,
                        errorPrefix,
                        effectiveProvider,
                    );
                }
            });
        });
    }

    private async persistSingleIdentityRow(
        visitor: MJVisitorEntity,
        tracker: ClusterMutationTracker,
        errorPrefix: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<void> {
        const state = tracker.StateFor(visitor.ID);
        if (hasDirectSqlUpdateProvider(provider)) {
            if (tracker.HasConcurrentErasure()) {
                throw new VisitorConcurrentlyErasedError(`Visitor ${visitor.ID} was concurrently erased.`);
            }
            const updated = await this.updateVisitorIdentityConditionalSql(visitor, contextUser, provider);
            if (!updated) {
                throw new VisitorConcurrentlyErasedError(`Visitor ${visitor.ID} was concurrently erased.`);
            }
            if (tracker.HasConcurrentErasure()) {
                const latest = await this.FindVisitorByID(visitor.ID, contextUser, provider, { BypassCache: true });
                if (!latest || latest.IsErased) {
                    throw new VisitorConcurrentlyErasedError(`Visitor ${visitor.ID} was concurrently erased.`);
                }
            }
            return;
        }
        if (tracker.HasConcurrentErasure()) {
            throw new VisitorConcurrentlyErasedError(`Visitor ${visitor.ID} was concurrently erased.`);
        }
        if (!(await visitor.Save())) {
            if (tracker.HasConcurrentErasure()) {
                throw new VisitorConcurrentlyErasedError(`Visitor ${visitor.ID} was concurrently erased.`);
            }
            const detail = visitor.LatestResult?.CompleteMessage ?? 'unknown error';
            throw new Error(errorPrefix === 'save_failed' ? (visitor.LatestResult?.CompleteMessage ?? 'save_failed') : `${errorPrefix}: ${detail}`);
        }
        if (state && (await this.reapplyConcurrentErasureIfNeeded(visitor, state))) {
            throw new VisitorConcurrentlyErasedError(`Visitor ${visitor.ID} was concurrently erased.`);
        }
    }

    private async persistIdentityClusterViaConditionalSql(
        canonical: MJVisitorEntity,
        descendantsToStamp: MJVisitorEntity[],
        tracker: ClusterMutationTracker,
        contextUser: UserInfo,
        provider: IMetadataProvider & DirectSqlUpdateProvider,
    ): Promise<void> {
        if (tracker.HasConcurrentErasure()) {
            throw new VisitorConcurrentlyErasedError('Identity update aborted due to concurrent visitor erasure.');
        }
        if (!(await this.updateVisitorIdentityConditionalSql(canonical, contextUser, provider))) {
            throw new VisitorConcurrentlyErasedError(`Canonical visitor ${canonical.ID} was concurrently erased.`);
        }
        for (const child of descendantsToStamp) {
            this.applyMergedSourceFields(child, canonical, provider);
            if (tracker.HasConcurrentErasure()) {
                throw new VisitorConcurrentlyErasedError('Identity update aborted due to concurrent descendant erasure.');
            }
            if (!(await this.updateVisitorMergeSourceConditionalSql(child, contextUser, provider))) {
                throw new VisitorConcurrentlyErasedError(`Merged descendant ${child.ID} was concurrently erased.`);
            }
        }
        if (tracker.HasConcurrentErasure()) {
            throw new VisitorConcurrentlyErasedError('Identity update aborted due to concurrent erasure before commit.');
        }
    }

    private async persistIdentityClusterViaEntitySaves(
        canonical: MJVisitorEntity,
        descendantsToStamp: MJVisitorEntity[],
        tracker: ClusterMutationTracker,
        errorPrefix: string,
        provider: IMetadataProvider,
    ): Promise<void> {
        const savedEntities: MJVisitorEntity[] = [];
        const reapplyErasedSavedEntities = async (): Promise<void> => {
            for (const entity of savedEntities) {
                const state = tracker.StateFor(entity.ID);
                if (state?.ErasedConcurrently) {
                    await this.reapplyConcurrentErasureIfNeeded(entity, state);
                }
            }
        };
        const saveOne = async (entity: MJVisitorEntity): Promise<void> => {
            if (tracker.HasConcurrentErasure()) {
                await reapplyErasedSavedEntities();
                throw new VisitorConcurrentlyErasedError(`Identity update aborted before saving ${entity.ID}.`);
            }
            if (!(await entity.Save())) {
                if (tracker.HasConcurrentErasure()) {
                    await reapplyErasedSavedEntities();
                    throw new VisitorConcurrentlyErasedError(`Identity update aborted on ${entity.ID} erasure.`);
                }
                const detail = entity.LatestResult?.CompleteMessage ?? 'unknown error';
                throw new Error(errorPrefix === 'save_failed' ? (entity.LatestResult?.CompleteMessage ?? 'save_failed') : `${errorPrefix}: ${detail}`);
            }
            savedEntities.push(entity);
            if (tracker.HasConcurrentErasure()) {
                await reapplyErasedSavedEntities();
                throw new VisitorConcurrentlyErasedError(`Identity update rolled back after concurrent erasure during ${entity.ID}.`);
            }
        };

        await saveOne(canonical);
        for (const child of descendantsToStamp) {
            this.applyMergedSourceFields(child, canonical, provider);
            await saveOne(child);
        }
    }

    /**
     * Merges `SourceVisitorID` into `TargetVisitorID` by setting `source.MergedIntoVisitorID` to the
     * canonical root of `TargetVisitorID` while preserving earliest first-touch attribution, latest
     * last-touch attribution, highest identity confidence, and principal bindings.
     * Protected against concurrent GDPR erasure across all participating cluster members.
     */
    public async MergeVisitorIdentity(
        input: MergeVisitorRecordsInput,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<MergeVisitorRecordsResult> {
        return this.withIsolatedTransactionalProvider(provider, async (effectiveProvider) => {
            const source = await this.FindVisitorByID(input.SourceVisitorID, contextUser, effectiveProvider, { BypassCache: true });
            const rawTarget = await this.FindVisitorByID(input.TargetVisitorID, contextUser, effectiveProvider, { BypassCache: true });
            if (!source || !rawTarget) {
                return {
                    Success: false,
                    CanonicalVisitor: null,
                    SourceVisitorID: input.SourceVisitorID,
                    TargetVisitorID: input.TargetVisitorID,
                    Reason: !source ? 'source_visitor_not_found' : 'target_visitor_not_found',
                };
            }

            const tracker = this.createClusterMutationTracker();
            tracker.Track(source.ID);
            tracker.Track(rawTarget.ID);
            try {
                return await this.executeMergeVisitorIdentity(
                    source,
                    rawTarget,
                    input,
                    tracker,
                    contextUser,
                    effectiveProvider,
                );
            } finally {
                tracker.ReleaseAll();
            }
        });
    }

    private async executeMergeVisitorIdentity(
        source: MJVisitorEntity,
        rawTarget: MJVisitorEntity,
        input: MergeVisitorRecordsInput,
        tracker: ClusterMutationTracker,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<MergeVisitorRecordsResult> {
        const canonicalTarget = await this.ResolveCanonicalVisitor(rawTarget, contextUser, provider, { BypassCache: true });
        tracker.Track(canonicalTarget.ID);
        const fail = (reason: string, canonical: MJVisitorEntity | null = null): MergeVisitorRecordsResult => ({
            Success: false,
            CanonicalVisitor: canonical,
            SourceVisitorID: source.ID,
            TargetVisitorID: canonicalTarget.ID,
            Reason: reason,
        });

        if (source.IsErased || rawTarget.IsErased || canonicalTarget.IsErased || tracker.HasConcurrentErasure()) {
            return fail('visitor_erased');
        }
        if (UUIDsEqual(source.ID, canonicalTarget.ID)) {
            return fail('cannot_merge_visitor_into_itself', canonicalTarget);
        }
        if (await this.wouldCreateMergeCycle(source.ID, canonicalTarget.ID, contextUser, provider)) {
            return fail('merge_cycle_detected');
        }
        const normalizedPrincipal = normalizePrincipalInput(input.Principal, provider);
        if (hasConflictingMergePrincipals(source, canonicalTarget, normalizedPrincipal, provider)) {
            return fail('conflicting_verified_principal');
        }

        const sourceDescendants = await this.loadTransitiveMergedDescendants(
            source.ID,
            [canonicalTarget.ID],
            contextUser,
            provider,
        );
        const targetDescendants = await this.loadTransitiveMergedDescendants(
            canonicalTarget.ID,
            [source.ID],
            contextUser,
            provider,
        );
        const descendantMap = new UUIDMap<MJVisitorEntity>();
        for (const child of [...sourceDescendants, ...targetDescendants]) {
            if (!descendantMap.Has(child.ID)) {
                descendantMap.Set(child.ID, child);
            }
        }
        const allDescendants = Array.from(descendantMap.Values());
        for (const child of allDescendants) {
            if (!child.IsErased) {
                tracker.Track(child.ID);
            }
        }

        // Re-verify fresh committed state (BypassCache: true) right before consolidating and persisting.
        const freshSource = await this.FindVisitorByID(source.ID, contextUser, provider, { BypassCache: true });
        const freshTarget = await this.FindVisitorByID(canonicalTarget.ID, contextUser, provider, { BypassCache: true });
        if (
            !freshSource ||
            !freshTarget ||
            freshSource.IsErased ||
            freshTarget.IsErased ||
            tracker.HasConcurrentErasure()
        ) {
            return fail('visitor_erased');
        }
        if (hasConflictingMergePrincipals(freshSource, freshTarget, normalizedPrincipal, provider)) {
            return fail('conflicting_verified_principal');
        }

        this.consolidateVisitorAttributesOntoTarget(freshSource, freshTarget, input, provider);
        const finalTargetPrincipal = extractVisitorPrincipal(freshTarget, provider);
        if (
            finalTargetPrincipal &&
            this.hasConflictingDescendantPrincipal(allDescendants, finalTargetPrincipal, provider)
        ) {
            return fail('conflicting_verified_principal');
        }
        this.applyMergedSourceFields(freshSource, freshTarget, provider);
        const descendantsToStamp = allDescendants.filter((child) =>
            this.needsDescendantPropagation(child, freshTarget, provider),
        );

        try {
            await this.runOptionalTransaction(provider, async () => {
                if (hasDirectSqlUpdateProvider(provider)) {
                    await this.persistMergeViaConditionalSql(freshSource, freshTarget, descendantsToStamp, tracker, contextUser, provider);
                } else {
                    await this.persistMergeViaEntitySaves(freshSource, freshTarget, descendantsToStamp, tracker, provider);
                }
            });
        } catch (err) {
            if (err instanceof VisitorConcurrentlyErasedError) {
                return fail('visitor_erased');
            }
            LogError(
                `[CoreVisitorService] MergeVisitorIdentity transaction failed and rolled back: ${
                    err instanceof Error ? err.message : String(err)
                }`,
            );
            return fail('merge_save_failed');
        }

        return {
            Success: true,
            CanonicalVisitor: freshTarget,
            SourceVisitorID: freshSource.ID,
            TargetVisitorID: freshTarget.ID,
        };
    }

    private applyMergedSourceFields(
        member: MJVisitorEntity,
        canonicalTarget: MJVisitorEntity,
        provider?: IMetadataProvider,
    ): void {
        member.MergedIntoVisitorID = canonicalTarget.ID;
        const canonicalPrincipal = extractVisitorPrincipal(canonicalTarget, provider);
        if (canonicalPrincipal) {
            member.PrincipalEntityID = canonicalPrincipal.EntityID;
            member.PrincipalRecordID = canonicalPrincipal.RecordID;
            member.IdentityConfidence = higherIdentityConfidence(
                member.IdentityConfidence,
                canonicalTarget.IdentityConfidence,
            );
            member.ResolvedAt = member.ResolvedAt ?? canonicalTarget.ResolvedAt;
            if (!member.ResolutionSource && canonicalTarget.ResolutionSource) {
                member.ResolutionSource = canonicalTarget.ResolutionSource;
            }
        }
    }

    private async persistMergeViaConditionalSql(
        source: MJVisitorEntity,
        target: MJVisitorEntity,
        priorChildren: MJVisitorEntity[],
        tracker: ClusterMutationTracker,
        contextUser: UserInfo,
        provider: IMetadataProvider & DirectSqlUpdateProvider,
    ): Promise<void> {
        if (tracker.HasConcurrentErasure()) {
            throw new VisitorConcurrentlyErasedError('Merge aborted due to concurrent visitor erasure.');
        }
        if (!(await this.updateVisitorMergeTargetConditionalSql(target, contextUser, provider))) {
            throw new VisitorConcurrentlyErasedError(`Target visitor ${target.ID} was concurrently erased during merge.`);
        }
        if (!(await this.updateVisitorMergeSourceConditionalSql(source, contextUser, provider))) {
            throw new VisitorConcurrentlyErasedError(`Source visitor ${source.ID} was concurrently erased during merge.`);
        }
        for (const child of priorChildren) {
            if (child.IsErased || UUIDsEqual(child.ID, target.ID)) {
                continue;
            }
            this.applyMergedSourceFields(child, target, provider);
            if (tracker.HasConcurrentErasure()) {
                throw new VisitorConcurrentlyErasedError('Merge aborted due to concurrent visitor erasure.');
            }
            if (!(await this.updateVisitorMergeSourceConditionalSql(child, contextUser, provider))) {
                throw new VisitorConcurrentlyErasedError(`Merged child ${child.ID} was concurrently erased during merge.`);
            }
        }
        if (tracker.HasConcurrentErasure()) {
            throw new VisitorConcurrentlyErasedError('Merge aborted due to concurrent visitor erasure before commit.');
        }
    }

    private async persistMergeViaEntitySaves(
        source: MJVisitorEntity,
        target: MJVisitorEntity,
        priorChildren: MJVisitorEntity[],
        tracker: ClusterMutationTracker,
        provider?: IMetadataProvider,
    ): Promise<void> {
        const savedEntities: MJVisitorEntity[] = [];
        const reapplyErasedSavedEntities = async (): Promise<void> => {
            for (const entity of savedEntities) {
                const state = tracker.StateFor(entity.ID);
                if (state?.ErasedConcurrently) {
                    await this.reapplyConcurrentErasureIfNeeded(entity, state);
                }
            }
        };
        const saveOne = async (entity: MJVisitorEntity, label: string): Promise<void> => {
            if (tracker.HasConcurrentErasure()) {
                await reapplyErasedSavedEntities();
                throw new VisitorConcurrentlyErasedError(`Merge aborted before saving ${label} ${entity.ID}.`);
            }
            if (!(await entity.Save())) {
                if (tracker.HasConcurrentErasure()) {
                    await reapplyErasedSavedEntities();
                    throw new VisitorConcurrentlyErasedError(`Merge aborted on ${label} ${entity.ID} erasure.`);
                }
                const msg = `MergeVisitorIdentity failed ${label} ${entity.ID}: ${
                    entity.LatestResult?.CompleteMessage ?? 'unknown'
                }`;
                LogError(`[CoreVisitorService] ${msg}`);
                throw new Error(msg);
            }
            savedEntities.push(entity);
            if (tracker.HasConcurrentErasure()) {
                await reapplyErasedSavedEntities();
                throw new VisitorConcurrentlyErasedError(`Merge rolled back after concurrent erasure during ${label} ${entity.ID}.`);
            }
        };

        await saveOne(target, 'saving target');
        await saveOne(source, 'saving source');
        for (const child of priorChildren) {
            if (child.IsErased || UUIDsEqual(child.ID, target.ID)) {
                continue;
            }
            this.applyMergedSourceFields(child, target, provider);
            await saveOne(child, 'repointing child');
        }
    }

    private buildVisitorNotErasedUpdateSql(
        provider: IMetadataProvider & DirectSqlUpdateProvider,
        columns: ReadonlyArray<string>,
    ): string {
        const entityInfo = provider.EntityByName(VISITORS_ENTITY);
        const schema = entityInfo?.SchemaName ?? provider.ConfigData?.MJCoreSchemaName ?? '__mj';
        const tableRef = provider.QuoteSchemaAndView(schema, entityInfo?.BaseTable ?? 'Visitor');
        const q = (col: string): string => provider.QuoteIdentifier(col);
        const p = (idx: number): string => provider.BuildParameterPlaceholder(idx);
        const isPg = provider.PlatformKey === 'postgresql' || provider.BuildParameterPlaceholder(0).startsWith('$');
        const setClause = columns.map((col, idx) => `${q(col)} = ${p(idx)}`).join(', ');
        const whereClause = `WHERE ${q('ID')} = ${p(columns.length)} AND ${q('IsErased')} = ${isPg ? 'FALSE' : '0'}`;
        return isPg
            ? `WITH updated AS (UPDATE ${tableRef} SET ${setClause} ${whereClause} RETURNING 1) SELECT COUNT(*)::int AS ${q('UpdatedCount')} FROM updated`
            : `UPDATE ${tableRef} SET ${setClause} ${whereClause}; SELECT @@ROWCOUNT AS ${q('UpdatedCount')};`;
    }

    private async updateVisitorIdentityConditionalSql(
        visitor: MJVisitorEntity,
        contextUser: UserInfo,
        provider: IMetadataProvider & DirectSqlUpdateProvider,
    ): Promise<boolean> {
        const sql = this.buildVisitorNotErasedUpdateSql(provider, [
            'IdentityConfidence',
            'ResolutionSource',
            'PrincipalEntityID',
            'PrincipalRecordID',
            'ResolvedAt',
        ]);
        const rows = await provider.ExecuteSQL<{ UpdatedCount?: number }>(
            sql,
            [
                visitor.IdentityConfidence,
                visitor.ResolutionSource,
                visitor.PrincipalEntityID,
                visitor.PrincipalRecordID,
                visitor.ResolvedAt,
                visitor.ID,
            ],
            { isMutation: true },
            contextUser,
        );
        const updated = Number(rows?.[0]?.UpdatedCount ?? 0) > 0;
        if (updated) {
            await InvalidateDirectSqlEntityCaches(VISITORS_ENTITY, provider);
        }
        return updated;
    }

    private async updateVisitorMergeTargetConditionalSql(
        target: MJVisitorEntity,
        contextUser: UserInfo,
        provider: IMetadataProvider & DirectSqlUpdateProvider,
    ): Promise<boolean> {
        const sql = this.buildVisitorNotErasedUpdateSql(provider, [
            'FirstSeenAt',
            'LastSeenAt',
            'FirstTouchAttribution',
            'LastTouchAttribution',
            'IdentityConfidence',
            'PrincipalEntityID',
            'PrincipalRecordID',
            'ResolvedAt',
            'ResolutionSource',
            'EnrichmentProfile',
            'JurisdictionID',
            'TrackingConsentState',
            'Configuration',
        ]);
        const rows = await provider.ExecuteSQL<{ UpdatedCount?: number }>(
            sql,
            [
                target.FirstSeenAt,
                target.LastSeenAt,
                target.FirstTouchAttribution,
                target.LastTouchAttribution,
                target.IdentityConfidence,
                target.PrincipalEntityID,
                target.PrincipalRecordID,
                target.ResolvedAt,
                target.ResolutionSource,
                target.EnrichmentProfile,
                target.JurisdictionID,
                target.TrackingConsentState,
                target.Configuration,
                target.ID,
            ],
            { isMutation: true },
            contextUser,
        );
        const updated = Number(rows?.[0]?.UpdatedCount ?? 0) > 0;
        if (updated) {
            await InvalidateDirectSqlEntityCaches(VISITORS_ENTITY, provider);
        }
        return updated;
    }

    private async updateVisitorMergeSourceConditionalSql(
        source: MJVisitorEntity,
        contextUser: UserInfo,
        provider: IMetadataProvider & DirectSqlUpdateProvider,
    ): Promise<boolean> {
        const sql = this.buildVisitorNotErasedUpdateSql(provider, [
            'MergedIntoVisitorID',
            'PrincipalEntityID',
            'PrincipalRecordID',
            'IdentityConfidence',
            'ResolvedAt',
            'ResolutionSource',
        ]);
        const rows = await provider.ExecuteSQL<{ UpdatedCount?: number }>(
            sql,
            [
                source.MergedIntoVisitorID,
                source.PrincipalEntityID,
                source.PrincipalRecordID,
                source.IdentityConfidence,
                source.ResolvedAt,
                source.ResolutionSource,
                source.ID,
            ],
            { isMutation: true },
            contextUser,
        );
        const updated = Number(rows?.[0]?.UpdatedCount ?? 0) > 0;
        if (updated) {
            await InvalidateDirectSqlEntityCaches(VISITORS_ENTITY, provider);
        }
        return updated;
    }

    /**
     * Unified promotion entrypoint used by `realtimeWidget/visitorIdentity.ts`:
     * hashes `RawVisitorKey` via SHA-256 into `MJ: Visitors`, promotes/merges the visitor record onto
     * `Principal`, stamps `LinkedEntityID`/`LinkedRecordID` on matching `MJ: Conversations`, and
     * re-keys anonymous `MJ: AI Agent Notes` onto the resolved principal.
     * Refuses to link conversations or notes when the visitor is erased (including concurrent erasure).
     */
    public async MergeWidgetVisitorIdentity(
        input: MergeWidgetVisitorIdentityInput,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<MergeWidgetVisitorIdentityResult> {
        return this.withIsolatedTransactionalProvider(provider, (effectiveProvider) =>
            this.executeMergeWidgetVisitorIdentity(input, contextUser, effectiveProvider),
        );
    }

    private async executeMergeWidgetVisitorIdentity(
        input: MergeWidgetVisitorIdentityInput,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<MergeWidgetVisitorIdentityResult> {
        let canonicalVisitorID: string | null = null;
        let mergedIntoExistingVisitor = false;
        let resolvedVisitorID: string | null = null;
        const emptyResult: MergeWidgetVisitorIdentityResult = {
            StampedConversations: 0,
            CanonicalVisitorID: null,
            MergedIntoExistingVisitor: false,
        };

        try {
            const visitorResult = await this.GetOrCreateVisitor(
                { RawVisitorKey: input.RawVisitorKey },
                contextUser,
                provider,
            );
            if (visitorResult.IsErased) {
                return emptyResult;
            }
            resolvedVisitorID = visitorResult.Visitor.ID;
            const promoted = await this.PromoteVerifiedIdentity(
                {
                    VisitorID: visitorResult.Visitor.ID,
                    Principal: input.Principal,
                    ResolutionSource: input.ResolutionSource ?? 'Widget Upgrade',
                },
                contextUser,
                provider,
            );
            if (!promoted.Success && promoted.Reason === 'visitor_erased') {
                return emptyResult;
            }
            canonicalVisitorID = promoted.Success ? (promoted.CanonicalVisitor?.ID ?? visitorResult.Visitor.ID) : null;
            mergedIntoExistingVisitor = promoted.Success && Boolean(promoted.MergedSourceVisitorID);
        } catch (err) {
            LogError(
                `[CoreVisitorService] Visitor promotion skipped during widget merge: ${
                    err instanceof Error ? err.message : String(err)
                }`,
            );
        }

        const activeVisitorID = canonicalVisitorID ?? resolvedVisitorID;
        if (activeVisitorID) {
            const latestVisitor = await this.FindVisitorByID(activeVisitorID, contextUser, provider, { BypassCache: true });
            if (latestVisitor?.IsErased) {
                return emptyResult;
            }
        }

        const stampedConversations = await this.promoteWidgetConversationsAndNotes(
            input.RawVisitorKey,
            input.ApplicationID,
            input.Principal,
            contextUser,
            provider,
        );

        return {
            StampedConversations: stampedConversations,
            CanonicalVisitorID: canonicalVisitorID,
            MergedIntoExistingVisitor: mergedIntoExistingVisitor,
        };
    }

    /**
     * GDPR right-to-be-forgotten erasure:
     * - Clears PII, enrichment (`EnrichmentProfile`), attribution (`FirstTouchAttribution`,
     *   `LastTouchAttribution`), `Configuration`, and principal links (`PrincipalEntityID`,
     *   `PrincipalRecordID`) across the visitor and any source visitors merged into it.
     * - Sets `IsErased = true`, `IdentityConfidence = 'Anonymous'`, and `TrackingConsentState = 'Denied'`.
     * - Anonymizes PII columns on linked `MJ: Engagement Events` rows.
     * - When `ApplicationID` is supplied, also archives auto-generated widget `MJ: AI Agent Notes`
     *   and clears `VisitorKey` on `MJ: Conversations` across the entire erased cluster (matching
     *   every cluster member's `VisitorKeyHash` plus any supplied `RawVisitorKey`).
     * - Executes cluster saves, event anonymization, and widget cleanup inside `RunInEntityTransaction`
     *   when supported by `provider`, returning `Success: false` with `Errors` if any step fails.
     * - When no visitor matches a supplied key, persists a durable erased tombstone row for that key hash
     *   (`IsErased = true`, `TrackingConsentState = 'Denied'`) so buffered / queued / cross-replica events for
     *   the key can never auto-create an active visitor afterwards. `VisitorsErased` stays `0` in that case.
     * - When no visitor matches and no tombstone can be written (no key, or a provider without
     *   `GetEntityObject`) and no `ApplicationID` cleanup is requested, returns a zero-count success
     *   immediately WITHOUT opening a transaction.
     */
    public async ForgetVisitor(
        input: ForgetVisitorInput,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<ForgetVisitorResult> {
        const rawAppID = input.ApplicationID;
        let normalizedAppID: string | undefined;
        if (rawAppID !== undefined && rawAppID !== null) {
            if (typeof rawAppID !== 'string') {
                return buildEmptyForgetVisitorResult(false, ['ApplicationID must be a valid UUID.']);
            }
            const trimmedAppID = rawAppID.trim();
            if (trimmedAppID) {
                if (!IsValidUUID(trimmedAppID)) {
                    return buildEmptyForgetVisitorResult(false, ['ApplicationID must be a valid UUID.']);
                }
                normalizedAppID = trimmedAppID;
            }
        }
        const effectiveInput: ForgetVisitorInput =
            normalizedAppID === input.ApplicationID ? input : { ...input, ApplicationID: normalizedAppID };
        try {
            return await this.withIsolatedTransactionalProvider(provider, (effectiveProvider) =>
                this.executeForgetVisitor(effectiveInput, contextUser, effectiveProvider),
            );
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            LogError(`[CoreVisitorService] ForgetVisitor failed: ${message}`);
            return buildEmptyForgetVisitorResult(false, [message]);
        }
    }

    private async executeForgetVisitor(
        effectiveInput: ForgetVisitorInput,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<ForgetVisitorResult> {
        const visitorsToErase = await this.collectVisitorClusterForErasure(effectiveInput, contextUser, provider);
        const tombstoneHash =
            visitorsToErase.length === 0 ? this.resolveErasureTombstoneHash(effectiveInput, provider) : null;
        if (visitorsToErase.length === 0 && !tombstoneHash && !effectiveInput.ApplicationID) {
            // Nothing to erase, no tombstone possible, no widget cleanup: never open a transaction for a no-op.
            return buildEmptyForgetVisitorResult(true, []);
        }
        const txResult = await this.executeForgetVisitorTransaction(
            visitorsToErase,
            tombstoneHash,
            effectiveInput,
            contextUser,
            provider,
        );
        for (const erasedID of txResult.ErasedVisitorIDs) {
            this.notifyVisitorPrivacyInFlight(erasedID, { Erased: true });
        }
        return {
            Success: true,
            Errors: [],
            VisitorsErased: txResult.ErasedVisitorIDs.length,
            ErasedVisitorIDs: txResult.ErasedVisitorIDs,
            EventsAnonymized: txResult.EventsAnonymized,
            NotesArchived: txResult.NotesArchived,
            ConversationsCleared: txResult.ConversationsCleared,
        };
    }

    /**
     * Loads all `MJ: Visitors` records associated with a principal `(EntityID, RecordID)`,
     * including any source visitors merged into those records (for retroactive attribution).
     */
    public async FindVisitorsForPrincipal(
        principal: ResolvedVisitorPrincipal,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<MJVisitorEntity[]> {
        const normalizedPrincipal = normalizePrincipalInput(principal, provider);
        if (!normalizedPrincipal || !IsValidUUID(normalizedPrincipal.EntityID)) {
            return [];
        }
        const rv = createRunViewForProvider(provider);
        const recordIdFilter = BuildVisitorPrincipalRecordIdSqlFilter(
            'PrincipalRecordID',
            normalizedPrincipal.EntityID,
            normalizedPrincipal.RecordID,
            provider,
        );
        const directResult = await rv.RunView<MJVisitorEntity>(
            {
                EntityName: VISITORS_ENTITY,
                ExtraFilter: `PrincipalEntityID = '${EscapeSQLString(normalizedPrincipal.EntityID)}' AND ${recordIdFilter}`,
                ResultType: 'entity_object',
            },
            contextUser,
        );
        if (!directResult.Success || !directResult.Results || directResult.Results.length === 0) {
            return [];
        }

        const collected = new UUIDMap<MJVisitorEntity>();
        const frontier: string[] = [];
        for (const visitor of directResult.Results) {
            // Re-verify principal equality so case-insensitive SQL collations never leak distinct non-UUID PKs
            // while single-UUID PKs match case-insensitively across SQL Server and PostgreSQL.
            const rowPrincipal = extractVisitorPrincipal(visitor, provider);
            if (!rowPrincipal || !principalsEqual(rowPrincipal, normalizedPrincipal, provider)) {
                continue;
            }
            if (!collected.Has(visitor.ID)) {
                collected.Set(visitor.ID, visitor);
                frontier.push(visitor.ID);
            }
        }

        for (let hop = 0; hop < MAX_VISITOR_MERGE_CHAIN_HOPS && frontier.length > 0; hop++) {
            const batch = frontier.splice(0, frontier.length);
            const inList = batch.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
            const childResult = await rv.RunView<MJVisitorEntity>(
                {
                    EntityName: VISITORS_ENTITY,
                    ExtraFilter: `MergedIntoVisitorID IN (${inList})`,
                    ResultType: 'entity_object',
                },
                contextUser,
            );
            if (!childResult.Success || !childResult.Results) {
                break;
            }
            for (const child of childResult.Results) {
                if (!collected.Has(child.ID)) {
                    collected.Set(child.ID, child);
                    frontier.push(child.ID);
                }
            }
        }

        return Array.from(collected.Values());
    }

    /** Applies a resolved jurisdiction (or an explicit `JurisdictionID: null` clear) during a consent update. */
    private applyConsentJurisdiction(
        visitor: MJVisitorEntity,
        input: UpdateVisitorConsentInput,
        jurisdiction: MJJurisdictionEntity | null,
    ): void {
        if (jurisdiction) {
            visitor.JurisdictionID = jurisdiction.ID;
        } else if (input.JurisdictionID === null) {
            visitor.JurisdictionID = null;
        }
    }

    /** Merges `Sec-GPC` and granular consent categories from a consent update onto the visitor configuration. */
    private buildConsentConfiguration(visitor: MJVisitorEntity, input: UpdateVisitorConsentInput): VisitorConfiguration {
        const existingConfig = readVisitorConfiguration(visitor) ?? {};
        return {
            ...existingConfig,
            ...(input.GlobalPrivacyControl !== undefined
                ? { GlobalPrivacyControl: input.GlobalPrivacyControl }
                : {}),
            ...(input.ConsentCategories
                ? {
                    ConsentCategories: {
                        ...(existingConfig.ConsentCategories ?? {}),
                        ...input.ConsentCategories,
                    },
                }
                : {}),
        };
    }

    private resolveInputVisitorHash(input: GetOrCreateVisitorInput): {
        Hash: string;
        GeneratedRawVisitorKey?: string;
    } {
        if (input.RawVisitorKey?.trim()) {
            return { Hash: HashVisitorKey(input.RawVisitorKey) };
        }
        if (input.VisitorKeyHash?.trim()) {
            const normalized = input.VisitorKeyHash.trim().toLowerCase();
            if (!IsValidVisitorKeyHash(normalized)) {
                throw new Error('VisitorKeyHash must be a valid 64-character lowercase SHA-256 hex string.');
            }
            return { Hash: normalized };
        }
        if (input.GenerateKeyIfMissing) {
            const generated = GenerateVisitorKey();
            return { Hash: HashVisitorKey(generated), GeneratedRawVisitorKey: generated };
        }
        throw new Error('Either RawVisitorKey, VisitorKeyHash, or GenerateKeyIfMissing=true is required.');
    }

    private async updateExistingVisitorVisit(
        existing: MJVisitorEntity,
        input: GetOrCreateVisitorInput,
        hash: string,
        jurisdiction: MJJurisdictionEntity | null,
        seenAt: Date,
        contextUser?: UserInfo,
        provider?: IMetadataProvider,
    ): Promise<GetOrCreateVisitorResult> {
        const tracker = this.trackInFlightMutation(existing.ID);
        try {
            // Re-read committed state right before merging Configuration/Consent so a concurrent GPC/Denied/Forget
            // during resolveJurisdiction is never overwritten by a stale snapshot.
            const target =
                contextUser && provider
                    ? (await this.FindVisitorByID(existing.ID, contextUser, provider, { BypassCache: true })) ?? existing
                    : existing;
            const existingConfig = readVisitorConfiguration(target);
            const mergedConsentCategories = mergeConsentCategories(existingConfig, input.Configuration);
            const effectiveGpc = existingConfig?.GlobalPrivacyControl === true || input.GlobalPrivacyControl === true;
            const downgradedDuringLookup =
                (existing.TrackingConsentState === 'Granted' && target.TrackingConsentState === 'Unknown') ||
                (existing.TrackingConsentState !== 'Denied' && target.TrackingConsentState === 'Denied');
            const effectiveConsentState: VisitorTrackingConsentState =
                downgradedDuringLookup && input.TrackingConsentState === 'Granted'
                    ? target.TrackingConsentState
                    : target.TrackingConsentState === 'Denied' && input.TrackingConsentState !== 'Granted'
                      ? 'Denied'
                      : (input.TrackingConsentState ?? target.TrackingConsentState);
            const decision = EvaluateVisitorConsent({
                TrackingConsentState: effectiveConsentState,
                JurisdictionCode: jurisdiction?.Code ?? input.JurisdictionCode ?? null,
                RequireOptIn: input.RequireOptIn === true,
                GlobalPrivacyControl: effectiveGpc,
                IsErased: target.IsErased,
                ConsentCategories: mergedConsentCategories,
            });
            if (target.IsErased) {
                // Erased visitors (including `/forget` tombstones) are never re-hydrated or touched.
                return { Visitor: target, Created: false, VisitorKeyHash: hash, IsErased: true, ConsentDecision: decision };
            }
            const deniedCats = collectDeniedCategoryKeys(mergedConsentCategories);
            const privacyNotify = {
                Gpc: effectiveGpc,
                Denied: effectiveConsentState === 'Denied',
                ResetToUnknown: input.TrackingConsentState === 'Unknown',
                DeniedCategories: deniedCats,
            };
            if (privacyNotify.Gpc || privacyNotify.Denied || privacyNotify.ResetToUnknown || deniedCats.length > 0) {
                this.notifyVisitorPrivacyInFlight(target.ID, privacyNotify);
            }
            const prevFirstTouch = target.FirstTouchAttribution;
            const prevLastTouch = target.LastTouchAttribution;
            const prevFirstSeen = target.FirstSeenAt;
            const prevLastSeen = target.LastSeenAt;
            const prevConsentState = target.TrackingConsentState;
            const prevConfigRaw = target.Configuration;
            const stateChanged = this.applyVisitStateUpdates(
                target,
                input,
                jurisdiction,
                existingConfig,
                mergedConsentCategories,
                effectiveGpc,
                downgradedDuringLookup,
            );
            const touched = decision.TrackingAllowed && this.applyVisitTouch(target, input.Attribution ?? null, seenAt);
            if (stateChanged || touched) {
                if (contextUser && provider && hasDirectSqlUpdateProvider(provider)) {
                    return await this.commitVisitViaConditionalSql(
                        target,
                        decision,
                        prevConsentState,
                        prevConfigRaw,
                        downgradedDuringLookup,
                        input,
                        hash,
                        jurisdiction,
                        seenAt,
                        contextUser,
                        provider,
                    );
                } else if (!(await target.Save())) {
                    throw new Error(
                        `Failed to update visitor ${target.ID}: ${target.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                    );
                }
            }
            if (privacyNotify.Gpc || privacyNotify.Denied || privacyNotify.ResetToUnknown || deniedCats.length > 0) {
                this.notifyVisitorPrivacyInFlight(target.ID, privacyNotify);
            }
            if (await this.reapplyConcurrentErasureIfNeeded(target, tracker.State)) {
                return {
                    Visitor: target,
                    Created: false,
                    VisitorKeyHash: hash,
                    IsErased: true,
                    ConsentDecision: buildErasedConsentDecision(),
                };
            }
            if (
                tracker.State.GpcSetConcurrently ||
                tracker.State.ConsentDeniedConcurrently ||
                (tracker.State.ConsentResetToUnknownConcurrently && target.TrackingConsentState === 'Granted') ||
                tracker.State.DeniedCategories.size > 0
            ) {
                return await this.reconcileConcurrentPrivacySignal(
                    target,
                    hash,
                    jurisdiction,
                    input,
                    tracker.State,
                    touched
                        ? {
                              FirstTouch: prevFirstTouch,
                              LastTouch: prevLastTouch,
                              FirstSeen: prevFirstSeen,
                              LastSeen: prevLastSeen,
                          }
                        : null,
                );
            }
            return { Visitor: target, Created: false, VisitorKeyHash: hash, IsErased: false, ConsentDecision: decision };
        } finally {
            tracker.Release();
        }
    }

    /** Bounded SQL CAS visit update so concurrent cross-process opt-outs/erasures never lose to an older visit snapshot. */
    private async commitVisitViaConditionalSql(
        target: MJVisitorEntity,
        initialDecision: VisitorConsentDecision,
        prevConsentState: MJVisitorEntity['TrackingConsentState'],
        prevConfigRaw: string | null,
        downgradedDuringLookup: boolean,
        input: GetOrCreateVisitorInput,
        hash: string,
        jurisdiction: MJJurisdictionEntity | null,
        seenAt: Date,
        contextUser: UserInfo,
        provider: IMetadataProvider & DirectSqlUpdateProvider,
    ): Promise<GetOrCreateVisitorResult> {
        // Bounded CAS retries before failing closed under extreme write contention.
        const maxCasAttempts = 3;
        let candidate = target;
        let candidateDecision: VisitorConsentDecision = initialDecision;
        let expectedConsent = prevConsentState;
        let expectedConfig = prevConfigRaw;
        let sawDowngradeToUnknown = downgradedDuringLookup;

        for (let attempt = 1; attempt <= maxCasAttempts; attempt++) {
            if (await this.updateVisitorVisitCasSql(candidate, expectedConsent, expectedConfig, contextUser, provider)) {
                const candidateCfg = readVisitorConfiguration(candidate);
                const candidateDenied = collectDeniedCategoryKeys(candidateCfg?.ConsentCategories);
                if (candidateCfg?.GlobalPrivacyControl === true || candidate.TrackingConsentState === 'Denied' || candidateDenied.length > 0) {
                    this.notifyVisitorPrivacyInFlight(candidate.ID, {
                        Gpc: candidateCfg?.GlobalPrivacyControl === true,
                        Denied: candidate.TrackingConsentState === 'Denied',
                        DeniedCategories: candidateDenied,
                    });
                }
                return {
                    Visitor: candidate,
                    Created: false,
                    VisitorKeyHash: hash,
                    IsErased: false,
                    ConsentDecision: candidateDecision,
                };
            }
            const reloaded = await this.FindVisitorByID(candidate.ID, contextUser, provider, { BypassCache: true });
            if (!reloaded || reloaded.IsErased) {
                return {
                    Visitor: reloaded ?? candidate,
                    Created: false,
                    VisitorKeyHash: hash,
                    IsErased: true,
                    ConsentDecision: buildErasedConsentDecision(),
                };
            }
            if (prevConsentState !== 'Unknown' && reloaded.TrackingConsentState === 'Unknown') {
                sawDowngradeToUnknown = true;
            }
            expectedConsent = reloaded.TrackingConsentState;
            expectedConfig = reloaded.Configuration;
            const reloadedCfg = readVisitorConfiguration(reloaded);
            const strictCats = mergeConsentCategoriesConservatively(
                reloadedCfg?.ConsentCategories,
                input.Configuration?.ConsentCategories,
            );
            const effectiveGpc = reloadedCfg?.GlobalPrivacyControl === true || input.GlobalPrivacyControl === true;
            const strictConsent: VisitorTrackingConsentState =
                reloaded.TrackingConsentState === 'Denied' || input.TrackingConsentState === 'Denied'
                    ? 'Denied'
                    : reloaded.TrackingConsentState === 'Unknown' && input.TrackingConsentState === 'Granted' && sawDowngradeToUnknown
                      ? 'Unknown'
                      : (input.TrackingConsentState ?? reloaded.TrackingConsentState);
            candidateDecision = EvaluateVisitorConsent({
                TrackingConsentState: strictConsent,
                JurisdictionCode: jurisdiction?.Code ?? input.JurisdictionCode ?? null,
                RequireOptIn: input.RequireOptIn === true,
                GlobalPrivacyControl: effectiveGpc,
                IsErased: false,
                ConsentCategories: strictCats,
            });
            reloaded.TrackingConsentState = strictConsent;
            this.applyConsentJurisdiction(reloaded, { TrackingConsentState: strictConsent, JurisdictionID: jurisdiction?.ID }, jurisdiction);
            this.assignConfiguration(reloaded, {
                ...(reloadedCfg ?? {}),
                ...(input.Configuration ?? {}),
                ...(strictCats ? { ConsentCategories: strictCats } : {}),
                ...(effectiveGpc ? { GlobalPrivacyControl: true } : {}),
            });
            if (candidateDecision.TrackingAllowed) {
                this.applyVisitTouch(reloaded, input.Attribution ?? null, seenAt);
            }
            candidate = reloaded;
        }
        throw new Error(`Failed updating visitor visit ${candidate.ID} after ${maxCasAttempts} CAS attempts.`);
    }

    private async updateVisitorVisitCasSql(
        visitor: MJVisitorEntity,
        prevConsentState: MJVisitorEntity['TrackingConsentState'],
        prevConfigRaw: string | null,
        contextUser: UserInfo,
        provider: IMetadataProvider & DirectSqlUpdateProvider,
    ): Promise<boolean> {
        const entityInfo = provider.EntityByName(VISITORS_ENTITY);
        const schema = entityInfo?.SchemaName ?? provider.ConfigData?.MJCoreSchemaName ?? '__mj';
        const tableRef = provider.QuoteSchemaAndView(schema, entityInfo?.BaseTable ?? 'Visitor');
        const q = (col: string): string => provider.QuoteIdentifier(col);
        const p = (idx: number): string => provider.BuildParameterPlaceholder(idx);
        const isPg = provider.PlatformKey === 'postgresql' || provider.BuildParameterPlaceholder(0).startsWith('$');
        const setClause =
            `SET ${q('TrackingConsentState')} = ${p(0)}, ${q('JurisdictionID')} = ${p(1)}, ${q('Configuration')} = ${p(2)}, ` +
            `${q('FirstSeenAt')} = ${p(3)}, ${q('LastSeenAt')} = ${p(4)}, ` +
            `${q('FirstTouchAttribution')} = ${p(5)}, ${q('LastTouchAttribution')} = ${p(6)}`;
        const whereClause =
            `WHERE ${q('ID')} = ${p(7)} AND ${q('IsErased')} = ${isPg ? 'FALSE' : '0'} ` +
            `AND ${q('TrackingConsentState')} = ${p(8)} AND COALESCE(${q('Configuration')}, '') = ${p(9)}`;
        const sql = isPg
            ? `WITH updated AS (UPDATE ${tableRef} ${setClause} ${whereClause} RETURNING 1) SELECT COUNT(*)::int AS ${q('UpdatedCount')} FROM updated`
            : `UPDATE ${tableRef} ${setClause} ${whereClause}; SELECT @@ROWCOUNT AS ${q('UpdatedCount')};`;
        const rows = await provider.ExecuteSQL<{ UpdatedCount?: number }>(
            sql,
            [
                visitor.TrackingConsentState,
                visitor.JurisdictionID,
                visitor.Configuration,
                visitor.FirstSeenAt,
                visitor.LastSeenAt,
                visitor.FirstTouchAttribution,
                visitor.LastTouchAttribution,
                visitor.ID,
                prevConsentState,
                prevConfigRaw ?? '',
            ],
            { isMutation: true },
            contextUser,
        );
        const updated = Number(rows?.[0]?.UpdatedCount ?? 0) > 0;
        if (updated) {
            await InvalidateDirectSqlEntityCaches(VISITORS_ENTITY, provider);
        }
        return updated;
    }

    /** Re-applies concurrent GPC/Denied/Unknown opt-out signals that raced `target.Save()` and re-checks concurrent erasure. */
    private async reconcileConcurrentPrivacySignal(
        target: MJVisitorEntity,
        hash: string,
        jurisdiction: MJJurisdictionEntity | null,
        input: GetOrCreateVisitorInput,
        state: InFlightMutationState,
        priorAttribution: { FirstTouch: string | null; LastTouch: string | null; FirstSeen: Date; LastSeen: Date } | null,
    ): Promise<GetOrCreateVisitorResult> {
        if (
            await this.applyConcurrentPrivacyReconcileLoop(
                target,
                state,
                'Failed reconciling concurrent privacy opt-out on visitor',
                priorAttribution,
            )
        ) {
            return {
                Visitor: target,
                Created: false,
                VisitorKeyHash: hash,
                IsErased: true,
                ConsentDecision: buildErasedConsentDecision(),
            };
        }
        const reconciledCfg = readVisitorConfiguration(target);
        const reconciledDecision = EvaluateVisitorConsent({
            TrackingConsentState: target.TrackingConsentState,
            JurisdictionCode: jurisdiction?.Code ?? input.JurisdictionCode ?? null,
            RequireOptIn: input.RequireOptIn === true,
            GlobalPrivacyControl: state.GpcSetConcurrently || reconciledCfg?.GlobalPrivacyControl === true,
            IsErased: target.IsErased,
            ConsentCategories: reconciledCfg?.ConsentCategories ?? null,
        });
        return { Visitor: target, Created: false, VisitorKeyHash: hash, IsErased: target.IsErased, ConsentDecision: reconciledDecision };
    }

    /** Applies consent state, jurisdiction, and configuration changes from a visit; returns true when anything changed. */
    private applyVisitStateUpdates(
        existing: MJVisitorEntity,
        input: GetOrCreateVisitorInput,
        jurisdiction: MJJurisdictionEntity | null,
        existingConfig: VisitorConfiguration | null,
        mergedConsentCategories: Record<string, boolean> | null,
        effectiveGpc: boolean,
        preserveConcurrentReset: boolean = false,
    ): boolean {
        let dirty = false;
        const canUpdateConsent =
            input.TrackingConsentState &&
            input.TrackingConsentState !== existing.TrackingConsentState &&
            !(preserveConcurrentReset && input.TrackingConsentState === 'Granted') &&
            !(existing.TrackingConsentState === 'Denied' && input.TrackingConsentState !== 'Granted');
        if (canUpdateConsent && input.TrackingConsentState) {
            existing.TrackingConsentState = input.TrackingConsentState;
            dirty = true;
        }
        if (jurisdiction && !UUIDsEqual(existing.JurisdictionID, jurisdiction.ID)) {
            existing.JurisdictionID = jurisdiction.ID;
            dirty = true;
        }
        const gpcEnabledNewly = effectiveGpc && existingConfig?.GlobalPrivacyControl !== true;
        if (gpcEnabledNewly || input.Configuration) {
            this.assignConfiguration(existing, {
                ...(existingConfig ?? {}),
                ...(input.Configuration ?? {}),
                ...(mergedConsentCategories ? { ConsentCategories: mergedConsentCategories } : {}),
                ...(effectiveGpc ? { GlobalPrivacyControl: true } : {}),
            });
            dirty = true;
        }
        return dirty;
    }

    /**
     * Records a tracked visit: chronological touch attribution when an attribution snapshot is supplied,
     * otherwise just widens `FirstSeenAt` / `LastSeenAt`. Returns true when the visitor changed.
     */
    private applyVisitTouch(
        existing: MJVisitorEntity,
        attribution: VisitorAttributionSnapshot | null,
        seenAt: Date,
    ): boolean {
        if (attribution) {
            return ApplyVisitorTouchAttribution(existing, { CapturedAt: seenAt.toISOString(), ...attribution }, seenAt);
        }
        let dirty = false;
        const existingFirstMs = toTimestampMs(existing.FirstSeenAt);
        if (existingFirstMs == null || seenAt.getTime() < existingFirstMs) {
            existing.FirstSeenAt = seenAt;
            dirty = true;
        }
        const existingLastMs = toTimestampMs(existing.LastSeenAt);
        if (existingLastMs == null || seenAt.getTime() > existingLastMs) {
            existing.LastSeenAt = seenAt;
            dirty = true;
        }
        return dirty;
    }

    private async createNewVisitor(
        input: GetOrCreateVisitorInput,
        keyResolution: { Hash: string; GeneratedRawVisitorKey?: string },
        jurisdiction: MJJurisdictionEntity | null,
        seenAt: Date,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<GetOrCreateVisitorResult> {
        const decision = EvaluateVisitorConsent({
            TrackingConsentState: input.TrackingConsentState ?? 'Unknown',
            JurisdictionCode: jurisdiction?.Code ?? input.JurisdictionCode ?? null,
            RequireOptIn: input.RequireOptIn === true,
            GlobalPrivacyControl: input.GlobalPrivacyControl === true,
            IsErased: false,
            ConsentCategories: input.Configuration?.ConsentCategories ?? null,
        });
        const visitor = await this.buildNewVisitorRecord(input, keyResolution.Hash, jurisdiction, seenAt, decision, contextUser, provider);
        if (!(await visitor.Save())) {
            return this.adoptRacedVisitor(visitor, keyResolution, input, jurisdiction, contextUser, provider);
        }
        return {
            Visitor: visitor,
            Created: true,
            GeneratedRawVisitorKey: keyResolution.GeneratedRawVisitorKey,
            VisitorKeyHash: keyResolution.Hash,
            IsErased: false,
            ConsentDecision: decision,
        };
    }

    /** Populates (but does not save) a new anonymous visitor; attribution is captured only when tracking is allowed. */
    private async buildNewVisitorRecord(
        input: GetOrCreateVisitorInput,
        hash: string,
        jurisdiction: MJJurisdictionEntity | null,
        seenAt: Date,
        decision: VisitorConsentDecision,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<MJVisitorEntity> {
        const gpc = input.GlobalPrivacyControl === true;
        const visitor = await provider.GetEntityObject<MJVisitorEntity>(VISITORS_ENTITY, contextUser);
        visitor.NewRecord();
        visitor.VisitorKeyHash = hash;
        visitor.MergedIntoVisitorID = null;
        visitor.IdentityConfidence = 'Anonymous';
        visitor.TrackingConsentState = input.TrackingConsentState ?? 'Unknown';
        visitor.JurisdictionID = jurisdiction?.ID ?? null;
        visitor.FirstSeenAt = seenAt;
        visitor.LastSeenAt = seenAt;
        visitor.IsErased = false;
        if (gpc || input.Configuration) {
            this.assignConfiguration(visitor, { ...(input.Configuration ?? {}), ...(gpc ? { GlobalPrivacyControl: true } : {}) });
        }
        if (decision.TrackingAllowed && input.Attribution) {
            const snapshot: VisitorAttributionSnapshot = { CapturedAt: seenAt.toISOString(), ...input.Attribution };
            this.assignFirstTouchAttribution(visitor, snapshot);
            this.assignLastTouchAttribution(visitor, snapshot);
        }
        return visitor;
    }

    /**
     * Handles a lost creation race on `UQ_Visitor_VisitorKeyHash` by adopting the row that won. The winning row may be
     * an erasure tombstone (concurrent `ForgetVisitor`) or carry a stricter persisted consent (`Denied`, GPC, denied
     * categories, opt-in jurisdiction), so consent is re-evaluated against the winner's persisted state — the losing
     * request's own (possibly permissive) decision is never reused. No attribution is written to the adopted row.
     */
    private async adoptRacedVisitor(
        failedVisitor: MJVisitorEntity,
        keyResolution: { Hash: string; GeneratedRawVisitorKey?: string },
        input: GetOrCreateVisitorInput,
        jurisdiction: MJJurisdictionEntity | null,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<GetOrCreateVisitorResult> {
        const raced = await this.FindVisitorByHash(keyResolution.Hash, contextUser, provider, {
            FollowMergeChain: true,
            BypassCache: true,
        });
        if (!raced) {
            throw new Error(
                `Failed to create visitor record: ${failedVisitor.LatestResult?.CompleteMessage ?? 'unknown error'}`,
            );
        }
        return {
            Visitor: raced,
            Created: false,
            GeneratedRawVisitorKey: keyResolution.GeneratedRawVisitorKey,
            VisitorKeyHash: keyResolution.Hash,
            IsErased: raced.IsErased,
            ConsentDecision: raced.IsErased
                ? buildErasedConsentDecision()
                : await this.evaluateRacedVisitorConsent(raced, input, jurisdiction, contextUser, provider),
        };
    }

    /**
     * Consent for a raced (adopted) visitor: the winner's persisted `Denied` state, GPC flag, denied categories and
     * opt-in jurisdiction all take conservative precedence over the losing request's inputs.
     */
    private async evaluateRacedVisitorConsent(
        raced: MJVisitorEntity,
        input: GetOrCreateVisitorInput,
        jurisdiction: MJJurisdictionEntity | null,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<VisitorConsentDecision> {
        const racedConfig = readVisitorConfiguration(raced);
        const racedJurisdictionCode = UUIDsEqual(raced.JurisdictionID, jurisdiction?.ID)
            ? jurisdiction?.Code ?? null
            : await this.resolveJurisdictionCodeForVisitor(raced, null, contextUser, provider);
        const trackingConsentState =
            raced.TrackingConsentState === 'Denied'
                ? 'Denied'
                : input.TrackingConsentState ?? raced.TrackingConsentState;
        return EvaluateVisitorConsent({
            TrackingConsentState: trackingConsentState,
            JurisdictionCode: jurisdiction?.Code ?? input.JurisdictionCode ?? null,
            RequireOptIn: input.RequireOptIn === true || IsOptInTrackingJurisdiction(racedJurisdictionCode),
            GlobalPrivacyControl: racedConfig?.GlobalPrivacyControl === true || input.GlobalPrivacyControl === true,
            IsErased: raced.IsErased,
            ConsentCategories: mergeConsentCategoriesConservatively(
                racedConfig?.ConsentCategories,
                input.Configuration?.ConsentCategories,
            ),
        });
    }

    private async resolveVisitorLocator(
        locator: { VisitorID?: string; RawVisitorKey?: string; VisitorKeyHash?: string },
        contextUser: UserInfo,
        provider: IMetadataProvider,
        followMergeChain: boolean,
    ): Promise<MJVisitorEntity | null> {
        if (locator.VisitorID?.trim()) {
            return this.FindVisitorByID(locator.VisitorID, contextUser, provider, {
                FollowMergeChain: followMergeChain,
                BypassCache: true,
            });
        }
        if (locator.RawVisitorKey?.trim()) {
            return this.FindVisitorByRawKey(locator.RawVisitorKey, contextUser, provider, {
                FollowMergeChain: followMergeChain,
                BypassCache: true,
            });
        }
        if (locator.VisitorKeyHash?.trim()) {
            return this.FindVisitorByHash(locator.VisitorKeyHash, contextUser, provider, {
                FollowMergeChain: followMergeChain,
                BypassCache: true,
            });
        }
        return null;
    }

    private async resolveJurisdiction(
        jurisdictionID: string | null | undefined,
        jurisdictionCode: string | null | undefined,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<MJJurisdictionEntity | null> {
        const trimmedID = typeof jurisdictionID === 'string' ? jurisdictionID.trim() : '';
        const validJurisdictionID = trimmedID && IsValidUUID(trimmedID) ? trimmedID : null;
        const normalizedCode = typeof jurisdictionCode === 'string' ? jurisdictionCode.trim().toUpperCase() : '';
        if (!validJurisdictionID && !normalizedCode) {
            return null;
        }
        const rv = createRunViewForProvider(provider);
        const filter = validJurisdictionID
            ? `ID = '${EscapeSQLString(validJurisdictionID)}' AND Status = 'Active'`
            : `Code = '${EscapeSQLString(normalizedCode)}' AND Status = 'Active'`;
        const result = await rv.RunView<MJJurisdictionEntity>(
            {
                EntityName: JURISDICTIONS_ENTITY,
                ExtraFilter: filter,
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'entity_object',
            },
            contextUser,
        );
        if (!result.Success) {
            // Fail closed: a null jurisdiction would silently drop opt-in (e.g. EU) consent requirements.
            throw new Error(`[CoreVisitorService] jurisdiction lookup failed: ${result.ErrorMessage ?? 'unknown error'}`);
        }
        return result.Results?.[0] ?? null;
    }

    private async resolveJurisdictionCodeForVisitor(
        visitor: MJVisitorEntity,
        overrideCode: string | null,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<string | null> {
        if (overrideCode?.trim()) {
            return overrideCode.trim().toUpperCase();
        }
        if (!visitor.JurisdictionID) {
            return null;
        }
        const jurisdiction = await this.resolveJurisdiction(visitor.JurisdictionID, null, contextUser, provider);
        return jurisdiction?.Code ?? null;
    }

    private async findCanonicalVisitorForPrincipal(
        principal: ResolvedVisitorPrincipal,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<MJVisitorEntity | null> {
        const rv = createRunViewForProvider(provider);
        const recordIdFilter = BuildVisitorPrincipalRecordIdSqlFilter(
            'PrincipalRecordID',
            principal.EntityID,
            principal.RecordID,
            provider,
        );
        const result = await rv.RunView<MJVisitorEntity>(
            {
                EntityName: VISITORS_ENTITY,
                ExtraFilter: `PrincipalEntityID = '${EscapeSQLString(principal.EntityID)}' AND ${recordIdFilter} AND MergedIntoVisitorID IS NULL AND IsErased = 0`,
                OrderBy: 'FirstSeenAt ASC',
                ResultType: 'entity_object',
                BypassCache: true,
            },
            contextUser,
        );
        if (!result.Success || !result.Results || result.Results.length === 0) {
            return null;
        }
        // Filter with entity-aware RecordID equality: case-insensitive for single-UUID PKs, exact for non-UUID/composite PKs.
        return (
            result.Results.find((row) => {
                const rowPrincipal = extractVisitorPrincipal(row, provider);
                return rowPrincipal !== null && principalsEqual(rowPrincipal, principal, provider);
            }) ?? null
        );
    }

    private async loadTransitiveMergedDescendants(
        rootVisitorID: string,
        excludeIDs: ReadonlyArray<string>,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<MJVisitorEntity[]> {
        const rv = createRunViewForProvider(provider);
        const visited = new UUIDSet([rootVisitorID, ...excludeIDs]);
        const descendants: MJVisitorEntity[] = [];
        let frontier: string[] = [rootVisitorID];

        for (let hop = 0; hop < MAX_VISITOR_MERGE_CHAIN_HOPS && frontier.length > 0; hop++) {
            const extraFilter =
                frontier.length === 1
                    ? `MergedIntoVisitorID = '${EscapeSQLString(frontier[0])}'`
                    : `MergedIntoVisitorID IN (${frontier.map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`;
            const result = await rv.RunView<MJVisitorEntity>(
                {
                    EntityName: VISITORS_ENTITY,
                    ExtraFilter: extraFilter,
                    ResultType: 'entity_object',
                    BypassCache: true,
                },
                contextUser,
            );
            if (!result.Success || !result.Results || result.Results.length === 0) {
                break;
            }
            const nextFrontier: string[] = [];
            for (const child of result.Results) {
                if (visited.Has(child.ID)) {
                    continue;
                }
                visited.Add(child.ID);
                descendants.push(child);
                nextFrontier.push(child.ID);
            }
            frontier = nextFrontier;
        }
        return descendants;
    }

    private needsDescendantPropagation(
        child: MJVisitorEntity,
        canonical: MJVisitorEntity,
        provider?: IMetadataProvider,
    ): boolean {
        if (child.IsErased || UUIDsEqual(child.ID, canonical.ID)) {
            return false;
        }
        if (!child.MergedIntoVisitorID || !UUIDsEqual(child.MergedIntoVisitorID, canonical.ID)) {
            return true;
        }
        const canonicalPrincipal = extractVisitorPrincipal(canonical, provider);
        if (!canonicalPrincipal) {
            return false;
        }
        const childPrincipal = extractVisitorPrincipal(child, provider);
        if (!childPrincipal || !principalsEqual(childPrincipal, canonicalPrincipal, provider)) {
            return true;
        }
        if (child.PrincipalRecordID !== canonicalPrincipal.RecordID) {
            return true;
        }
        if (IDENTITY_CONFIDENCE_RANK[child.IdentityConfidence] < IDENTITY_CONFIDENCE_RANK[canonical.IdentityConfidence]) {
            return true;
        }
        if (!child.ResolvedAt && canonical.ResolvedAt) {
            return true;
        }
        if (!child.ResolutionSource && canonical.ResolutionSource) {
            return true;
        }
        return false;
    }

    private hasConflictingDescendantPrincipal(
        descendants: ReadonlyArray<MJVisitorEntity>,
        targetPrincipal: ResolvedVisitorPrincipal,
        provider?: IMetadataProvider,
    ): boolean {
        for (const child of descendants) {
            if (child.IsErased || child.IdentityConfidence !== 'Verified') {
                continue;
            }
            const childPrincipal = extractVisitorPrincipal(child, provider);
            if (childPrincipal && !principalsEqual(childPrincipal, targetPrincipal, provider)) {
                return true;
            }
        }
        return false;
    }

    private async wouldCreateMergeCycle(
        sourceID: string,
        targetID: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<boolean> {
        let cursorID: string | null = targetID;
        const seen = new UUIDSet();
        for (let hop = 0; hop < MAX_VISITOR_MERGE_CHAIN_HOPS && cursorID; hop++) {
            if (UUIDsEqual(cursorID, sourceID)) {
                return true;
            }
            if (seen.Has(cursorID)) {
                return true;
            }
            seen.Add(cursorID);
            const node = await this.FindVisitorByID(cursorID, contextUser, provider, { BypassCache: true });
            cursorID = node?.MergedIntoVisitorID ?? null;
        }
        return false;
    }

    private consolidateVisitorAttributesOntoTarget(
        source: MJVisitorEntity,
        target: MJVisitorEntity,
        input: MergeVisitorRecordsInput,
        provider?: IMetadataProvider,
    ): void {
        const sourceFirstMs = toTimestampMs(source.FirstSeenAt);
        const targetFirstMs = toTimestampMs(target.FirstSeenAt);
        const sourceFirstAttr = readVisitorAttribution(source.FirstTouchAttributionObject, source.FirstTouchAttribution);
        const targetFirstAttr = readVisitorAttribution(target.FirstTouchAttributionObject, target.FirstTouchAttribution);
        if (sourceFirstMs != null && (targetFirstMs == null || sourceFirstMs < targetFirstMs)) {
            target.FirstSeenAt = source.FirstSeenAt;
        }
        const sourceFirstAttrMs = toTimestampMs(sourceFirstAttr?.CapturedAt) ?? sourceFirstMs;
        const targetFirstAttrMs = toTimestampMs(targetFirstAttr?.CapturedAt) ?? targetFirstMs;
        if (sourceFirstAttr && (!targetFirstAttr || (sourceFirstAttrMs != null && (targetFirstAttrMs == null || sourceFirstAttrMs < targetFirstAttrMs)))) {
            this.assignFirstTouchAttribution(target, sourceFirstAttr);
        }

        const sourceLastMs = toTimestampMs(source.LastSeenAt);
        const targetLastMs = toTimestampMs(target.LastSeenAt);
        const sourceLastAttr = readVisitorAttribution(source.LastTouchAttributionObject, source.LastTouchAttribution);
        const targetLastAttr = readVisitorAttribution(target.LastTouchAttributionObject, target.LastTouchAttribution);
        if (sourceLastMs != null && (targetLastMs == null || sourceLastMs > targetLastMs)) {
            target.LastSeenAt = source.LastSeenAt;
        }
        const sourceLastAttrMs = toTimestampMs(sourceLastAttr?.CapturedAt) ?? sourceLastMs;
        const targetLastAttrMs = toTimestampMs(targetLastAttr?.CapturedAt) ?? targetLastMs;
        if (sourceLastAttr && (!targetLastAttr || (sourceLastAttrMs != null && (targetLastAttrMs == null || sourceLastAttrMs > targetLastAttrMs)))) {
            this.assignLastTouchAttribution(target, sourceLastAttr);
        }

        let nextConfidence = higherIdentityConfidence(target.IdentityConfidence, source.IdentityConfidence);
        if (input.IdentityConfidence) {
            nextConfidence = higherIdentityConfidence(nextConfidence, input.IdentityConfidence);
        }
        target.IdentityConfidence = nextConfidence;

        const normalizedInputPrincipal = normalizePrincipalInput(input.Principal, provider);
        const sourcePrincipal = extractVisitorPrincipal(source, provider);
        const targetPrincipal = extractVisitorPrincipal(target, provider);
        if (normalizedInputPrincipal) {
            target.PrincipalEntityID = normalizedInputPrincipal.EntityID;
            target.PrincipalRecordID = normalizedInputPrincipal.RecordID;
            target.ResolvedAt = target.ResolvedAt ?? new Date();
            if (input.ResolutionSource) {
                target.ResolutionSource = input.ResolutionSource;
            }
        } else if (!targetPrincipal && sourcePrincipal) {
            target.PrincipalEntityID = sourcePrincipal.EntityID;
            target.PrincipalRecordID = sourcePrincipal.RecordID;
            target.ResolvedAt = target.ResolvedAt ?? source.ResolvedAt ?? new Date();
            target.ResolutionSource = target.ResolutionSource ?? source.ResolutionSource;
        } else if (targetPrincipal) {
            target.PrincipalRecordID = targetPrincipal.RecordID;
        }

        if (!target.EnrichmentProfile && source.EnrichmentProfile && !target.IsErased) {
            target.EnrichmentProfile = source.EnrichmentProfile;
        }
        if (!target.JurisdictionID && source.JurisdictionID) {
            target.JurisdictionID = source.JurisdictionID;
        }
        // Conservative privacy rule: explicit opt-out ('Denied') on either device wins on merge.
        if (source.TrackingConsentState === 'Denied') {
            target.TrackingConsentState = 'Denied';
        } else if (target.TrackingConsentState === 'Unknown' && source.TrackingConsentState !== 'Unknown') {
            target.TrackingConsentState = source.TrackingConsentState;
        }
        const sourceConfig = readVisitorConfiguration(source);
        const targetConfig = readVisitorConfiguration(target);
        const mergedGpc = sourceConfig?.GlobalPrivacyControl === true || targetConfig?.GlobalPrivacyControl === true;
        const sourceCategories = sourceConfig?.ConsentCategories;
        const targetCategories = targetConfig?.ConsentCategories;
        const mergedCategories =
            mergeConsentCategoriesConservatively(targetCategories, sourceCategories) ?? undefined;
        const gpcChanged = mergedGpc && targetConfig?.GlobalPrivacyControl !== true;
        const categoriesChanged =
            mergedCategories !== undefined &&
            JSON.stringify(mergedCategories) !== JSON.stringify(targetCategories);
        if (gpcChanged || categoriesChanged) {
            this.assignConfiguration(target, {
                ...(targetConfig ?? {}),
                ...(mergedGpc ? { GlobalPrivacyControl: true } : {}),
                ...(mergedCategories ? { ConsentCategories: mergedCategories } : {}),
            });
        }
    }

    private async queryVisitorsForErasure(
        extraFilter: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
        maxRows?: number,
    ): Promise<MJVisitorEntity[]> {
        const rv = createRunViewForProvider(provider);
        const result = await rv.RunView<MJVisitorEntity>(
            {
                EntityName: VISITORS_ENTITY,
                ExtraFilter: extraFilter,
                ...(maxRows !== undefined ? { MaxRows: maxRows, SkipTotalRowCount: true } : {}),
                ResultType: 'entity_object',
                BypassCache: true,
            },
            contextUser,
        );
        if (!result.Success) {
            throw new Error(`Visitor lookup failed during erasure: ${result.ErrorMessage || 'RunView unsuccessful'}`);
        }
        return result.Results ?? [];
    }

    private async findAnchorVisitorForErasure(
        input: ForgetVisitorInput,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<MJVisitorEntity | null> {
        if (input.VisitorID?.trim()) {
            const rows = await this.queryVisitorsForErasure(
                `ID = '${EscapeSQLString(input.VisitorID.trim())}'`,
                contextUser,
                provider,
                1,
            );
            return rows[0] ?? null;
        }
        if (input.RawVisitorKey?.trim()) {
            const hash = HashVisitorKey(input.RawVisitorKey);
            const rows = await this.queryVisitorsForErasure(
                `VisitorKeyHash = '${EscapeSQLString(hash)}'`,
                contextUser,
                provider,
                1,
            );
            return rows[0] ?? null;
        }
        if (input.VisitorKeyHash?.trim()) {
            const normalized = input.VisitorKeyHash.trim().toLowerCase();
            if (!IsValidVisitorKeyHash(normalized)) {
                throw new Error('VisitorKeyHash must be a valid 64-character lowercase SHA-256 hex string.');
            }
            const rows = await this.queryVisitorsForErasure(
                `VisitorKeyHash = '${EscapeSQLString(normalized)}'`,
                contextUser,
                provider,
                1,
            );
            return rows[0] ?? null;
        }
        return null;
    }

    private async resolveCanonicalVisitorForErasure(
        visitor: MJVisitorEntity,
        contextUser: UserInfo,
        provider: IMetadataProvider,
        options?: Pick<VisitorLookupOptions, 'BypassCache'>,
    ): Promise<MJVisitorEntity> {
        let current = visitor;
        const visited = new UUIDSet();
        visited.Add(current.ID);

        for (let hop = 0; hop < MAX_VISITOR_MERGE_CHAIN_HOPS; hop++) {
            const nextID = current.MergedIntoVisitorID;
            if (!nextID || visited.Has(nextID)) {
                break;
            }
            const rows = await this.queryVisitorsForErasure(
                `ID = '${EscapeSQLString(nextID.trim())}'`,
                contextUser,
                provider,
                1,
            );
            const nextVisitor = rows[0] ?? null;
            if (!nextVisitor) {
                break;
            }
            visited.Add(nextVisitor.ID);
            current = nextVisitor;
        }
        return current;
    }

    private async collectVisitorClusterForErasure(
        input: ForgetVisitorInput,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<MJVisitorEntity[]> {
        const anchor = await this.findAnchorVisitorForErasure(input, contextUser, provider);
        if (!anchor) {
            return [];
        }
        const canonical = await this.resolveCanonicalVisitorForErasure(anchor, contextUser, provider);
        const cluster = new UUIDMap<MJVisitorEntity>();
        cluster.Set(anchor.ID, anchor);
        cluster.Set(canonical.ID, canonical);

        const frontier: string[] = [canonical.ID];
        for (let hop = 0; hop < MAX_VISITOR_MERGE_CHAIN_HOPS && frontier.length > 0; hop++) {
            const batch = frontier.splice(0, frontier.length);
            const inList = batch.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
            const children = await this.queryVisitorsForErasure(
                `MergedIntoVisitorID IN (${inList})`,
                contextUser,
                provider,
            );
            for (const child of children) {
                if (!cluster.Has(child.ID)) {
                    cluster.Set(child.ID, child);
                    frontier.push(child.ID);
                }
            }
        }
        return Array.from(cluster.Values());
    }

    /**
     * Returns the key hash to tombstone when erasure found no visitor row, or `null` when no tombstone can be
     * written (erasure addressed by `VisitorID` only, or a provider that cannot create entity objects).
     */
    private resolveErasureTombstoneHash(input: ForgetVisitorInput, provider: IMetadataProvider): string | null {
        if (typeof provider.GetEntityObject !== 'function') {
            return null;
        }
        if (
            provider.GetEntityObject === ProviderBase.prototype.GetEntityObject &&
            !provider.EntityByName(VISITORS_ENTITY)
        ) {
            return null;
        }
        if (input.VisitorKeyHash?.trim()) {
            const normalized = input.VisitorKeyHash.trim().toLowerCase();
            return IsValidVisitorKeyHash(normalized) ? normalized : null;
        }
        return input.RawVisitorKey?.trim() ? HashVisitorKey(input.RawVisitorKey) : null;
    }

    /**
     * Persists a durable erased `MJ: Visitors` tombstone for a key hash that has no visitor row yet. Events for
     * that key already accepted (in-process buffer, durable `engagement.ingest` queue, other replicas) then
     * resolve to an erased visitor in the worker and are dropped instead of auto-creating an active visitor.
     */
    private async saveErasureTombstone(
        visitorKeyHash: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<void> {
        const now = new Date();
        const tombstone = await provider.GetEntityObject<MJVisitorEntity>(VISITORS_ENTITY, contextUser);
        tombstone.NewRecord();
        tombstone.VisitorKeyHash = visitorKeyHash;
        tombstone.IdentityConfidence = 'Anonymous';
        tombstone.TrackingConsentState = 'Denied';
        tombstone.IsErased = true;
        tombstone.FirstSeenAt = now;
        tombstone.LastSeenAt = now;
        if (!(await tombstone.Save())) {
            throw new Error(
                `Failed to persist erasure tombstone: ${tombstone.LatestResult?.CompleteMessage ?? 'unknown error'}`,
            );
        }
    }

    /**
     * Runs visitor erasure inside a transaction. When persisting a new erasure tombstone fails
     * (e.g. a concurrent `GetOrCreateVisitor` or duplicate `/forget` won `UQ_Visitor_VisitorKeyHash`),
     * allows the failed tombstone transaction to roll back cleanly first (clearing PostgreSQL `25P02`
     * aborted transaction state), re-queries with `BypassCache: true`, and erases the reloaded cluster
     * in a fresh transaction. Genuine database failures where no row exists still fail closed.
     */
    private async executeForgetVisitorTransaction(
        visitorsToErase: MJVisitorEntity[],
        tombstoneHash: string | null,
        effectiveInput: ForgetVisitorInput,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<{ ErasedVisitorIDs: string[]; EventsAnonymized: number; NotesArchived: number; ConversationsCleared: number }> {
        if (!tombstoneHash) {
            return this.runOptionalTransaction(provider, (inTransaction) =>
                this.eraseVisitorCluster(visitorsToErase, effectiveInput, contextUser, provider, inTransaction),
            );
        }
        let tombstonePersisted = false;
        try {
            return await this.runOptionalTransaction(provider, async (inTransaction) => {
                await this.saveErasureTombstone(tombstoneHash, contextUser, provider);
                tombstonePersisted = true;
                return this.eraseVisitorCluster(visitorsToErase, effectiveInput, contextUser, provider, inTransaction);
            });
        } catch (tombstoneErr) {
            if (tombstonePersisted) {
                throw tombstoneErr;
            }
            const reloadedCluster = await this.collectVisitorClusterForErasure(effectiveInput, contextUser, provider);
            if (reloadedCluster.length === 0) {
                throw tombstoneErr;
            }
            return this.runOptionalTransaction(provider, (inTransaction) =>
                this.eraseVisitorCluster(reloadedCluster, effectiveInput, contextUser, provider, inTransaction),
            );
        }
    }

    /**
     * Acquires canonical transaction-scoped exclusive visitor privacy locks (`mj:visitor-privacy:<id>`)
     * for every visitor ID in deterministic ascending sorted order so erasure and concurrent exposure
     * transactions (`SplitTestEngine`) are strictly serialized on both PostgreSQL and SQL Server.
     */
    private async acquireVisitorPrivacyLocks(
        visitorIDs: ReadonlyArray<string>,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<void> {
        if (!hasVisitorPrivacyLockSqlProvider(provider)) {
            return;
        }
        const sortedUniqueKeys = Array.from(
            new Set(
                visitorIDs
                    .map((id) => id.trim().toLowerCase())
                    .filter((id) => id.length > 0)
                    .map((id) => `${VISITOR_PRIVACY_LOCK_KEY_PREFIX}${id}`),
            ),
        ).sort();
        if (sortedUniqueKeys.length === 0) {
            return;
        }
        const isPg =
            provider.PlatformKey === 'postgresql' || provider.BuildParameterPlaceholder(0).startsWith('$');
        if (isPg) {
            await this.acquirePostgreSqlVisitorPrivacyLocks(provider, sortedUniqueKeys, contextUser);
            return;
        }
        await this.acquireSqlServerVisitorPrivacyLocks(provider, sortedUniqueKeys, contextUser);
    }

    private async acquirePostgreSqlVisitorPrivacyLocks(
        provider: IMetadataProvider & VisitorPrivacyLockSqlProvider,
        sortedUniqueKeys: ReadonlyArray<string>,
        contextUser: UserInfo,
    ): Promise<void> {
        const pKey = provider.BuildParameterPlaceholder(0);
        // `SET local` (lowercase `local` stays unquoted by PostgreSQL AutoQuoteIdentifiers) bounds
        // advisory lock waits for this transaction only without modifying pooled session state.
        await provider.ExecuteSQL(
            `SET local lock_timeout = '${VISITOR_PRIVACY_LOCK_TIMEOUT_MS}ms'`,
            [],
            { isMutation: false },
            contextUser,
        );
        for (const resourceKey of sortedUniqueKeys) {
            try {
                await provider.ExecuteSQL(
                    `SELECT pg_advisory_xact_lock(hashtextextended(${pKey}, 0))`,
                    [resourceKey],
                    { isMutation: false },
                    contextUser,
                );
            } catch (err) {
                const detail = err instanceof Error ? err.message : String(err);
                throw new Error(`Failed to acquire visitor privacy transaction lock ('${resourceKey}'): ${detail}`);
            }
        }
    }

    private async acquireSqlServerVisitorPrivacyLocks(
        provider: IMetadataProvider & VisitorPrivacyLockSqlProvider,
        sortedUniqueKeys: ReadonlyArray<string>,
        contextUser: UserInfo,
    ): Promise<void> {
        const pKey = provider.BuildParameterPlaceholder(0);
        const lockSql =
            `DECLARE @rc INT; ` +
            `EXEC @rc = sp_getapplock @Resource = ${pKey}, @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = ${VISITOR_PRIVACY_LOCK_TIMEOUT_MS}; ` +
            `SELECT @rc AS LockResult;`;
        for (const resourceKey of sortedUniqueKeys) {
            const rows = await provider.ExecuteSQL<{ LockResult?: number | string | boolean | Date | null }>(
                lockSql,
                [resourceKey],
                { isMutation: false },
                contextUser,
            );
            const code = parseAppLockResult(rows?.[0]?.LockResult);
            if (code === null) {
                throw new Error(
                    `Failed to acquire visitor privacy transaction lock ('${resourceKey}'): sp_getapplock returned no usable result (${String(rows?.[0]?.LockResult)})`,
                );
            }
            if (code < 0) {
                throw new Error(
                    `Failed to acquire visitor privacy transaction lock ('${resourceKey}'): sp_getapplock returned ${code}`,
                );
            }
        }
    }

    /** Erases every cluster member, anonymizes their events, and runs optional widget cleanup (inside the caller's transaction). */
    private async eraseVisitorCluster(
        visitorsToErase: MJVisitorEntity[],
        input: ForgetVisitorInput,
        contextUser: UserInfo,
        provider: IMetadataProvider,
        inTransaction: boolean = false,
    ): Promise<{ ErasedVisitorIDs: string[]; EventsAnonymized: number; NotesArchived: number; ConversationsCleared: number }> {
        if (inTransaction && visitorsToErase.length > 0) {
            await this.acquireVisitorPrivacyLocks(
                visitorsToErase.map((v) => v.ID),
                contextUser,
                provider,
            );
        }
        const erasedIDs: string[] = [];
        for (const visitor of visitorsToErase) {
            this.notifyVisitorPrivacyInFlight(visitor.ID, { Erased: true });
            this.clearVisitorPiiFields(visitor);
            if (!(await visitor.Save())) {
                const msg = `Failed to save erased visitor ${visitor.ID}: ${visitor.LatestResult?.CompleteMessage ?? 'unknown'}`;
                LogError(`[CoreVisitorService] ForgetVisitor ${msg}`);
                throw new Error(msg);
            }
            erasedIDs.push(visitor.ID);
        }
        const eventsAnonymized =
            erasedIDs.length > 0 ? await this.anonymizeEngagementEventsForVisitors(erasedIDs, contextUser, provider) : 0;
        const widgetResult = await this.forgetWidgetDataForErasure(visitorsToErase, input, contextUser, provider);
        return { ErasedVisitorIDs: erasedIDs, EventsAnonymized: eventsAnonymized, ...widgetResult };
    }

    /** Clears widget conversations / archives widget notes for the erased cluster when `ApplicationID` is supplied. */
    private async forgetWidgetDataForErasure(
        visitorsToErase: MJVisitorEntity[],
        input: ForgetVisitorInput,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<{ NotesArchived: number; ConversationsCleared: number }> {
        if (!input.ApplicationID) {
            return { NotesArchived: 0, ConversationsCleared: 0 };
        }
        const clusterWidgetKeys = this.collectWidgetKeysForCluster(visitorsToErase, input);
        if (clusterWidgetKeys.length === 0) {
            return { NotesArchived: 0, ConversationsCleared: 0 };
        }
        return this.forgetWidgetConversationsAndNotes(clusterWidgetKeys, input.ApplicationID, contextUser, provider);
    }

    /**
     * Atomically applies first/last-touch attribution onto `visitorID` ONLY when the visitor is not erased.
     * Uses a conditional `WHERE IsErased = 0` SQL update on SQL providers so a concurrent `ForgetVisitor` can
     * never have its `IsErased = 1` overwritten; on entity-only providers reloads with `BypassCache: true`, checks
     * `ErasureSequence`, and re-clears PII if an erasure completed concurrently during `Save()`.
     * Returns `false` if the visitor was found to be erased (caller should drop the event).
     */
    public async ApplyTouchAttributionIfNotErased(
        visitorID: string,
        attribution: VisitorAttributionSnapshot,
        seenAt: Date,
        contextUser: UserInfo,
        provider: IMetadataProvider,
        options?: ApplyTouchAttributionOptions,
    ): Promise<boolean> {
        const tracker = this.trackInFlightMutation(visitorID);
        try {
            const fresh = await this.FindVisitorByID(visitorID, contextUser, provider, { BypassCache: true });
            const freshCfg = fresh ? readVisitorConfiguration(fresh) : null;
            const resolvedJurisdictionCode =
                options?.JurisdictionCode ??
                (fresh?.JurisdictionID
                    ? (await this.resolveJurisdiction(fresh.JurisdictionID, null, contextUser, provider))?.Code ?? null
                    : null);
            const requireOptIn = options?.RequireOptIn === true || IsOptInTrackingJurisdiction(resolvedJurisdictionCode);
            const freshDecision = fresh
                ? EvaluateVisitorConsent({
                      TrackingConsentState: fresh.TrackingConsentState,
                      JurisdictionCode: resolvedJurisdictionCode,
                      RequireOptIn: options?.RequireOptIn === true,
                      GlobalPrivacyControl: freshCfg?.GlobalPrivacyControl === true,
                      IsErased: fresh.IsErased,
                      ConsentCategories: freshCfg?.ConsentCategories ?? null,
                  })
                : null;
            if (
                !fresh ||
                !freshDecision?.TrackingAllowed ||
                tracker.State.ErasedConcurrently ||
                tracker.State.GpcSetConcurrently ||
                tracker.State.ConsentDeniedConcurrently ||
                (requireOptIn && tracker.State.ConsentResetToUnknownConcurrently) ||
                tracker.State.DeniedCategories.size > 0
            ) {
                return false;
            }
            const prevFirstTouch = fresh.FirstTouchAttribution;
            const prevLastTouch = fresh.LastTouchAttribution;
            const prevFirstSeen = fresh.FirstSeenAt;
            const prevLastSeen = fresh.LastSeenAt;
            if (!ApplyVisitorTouchAttribution(fresh, attribution, seenAt)) {
                return true;
            }
            if (hasDirectSqlUpdateProvider(provider)) {
                return await this.updateVisitorTouchConditionalSql(fresh, contextUser, provider, requireOptIn);
            }
            if (!(await fresh.Save())) {
                LogError(
                    `[CoreVisitorService] Failed updating attribution on visitor ${fresh.ID}: ${
                        fresh.LatestResult?.CompleteMessage ?? 'unknown error'
                    }`,
                );
                return !tracker.State.ErasedConcurrently;
            }
            if (await this.reapplyConcurrentErasureIfNeeded(fresh, tracker.State)) {
                return false;
            }
            if (
                tracker.State.GpcSetConcurrently ||
                tracker.State.ConsentDeniedConcurrently ||
                (requireOptIn && tracker.State.ConsentResetToUnknownConcurrently) ||
                tracker.State.DeniedCategories.size > 0
            ) {
                return await this.reconcileTouchAttributionOptOut(
                    fresh,
                    tracker.State,
                    prevFirstTouch,
                    prevLastTouch,
                    prevFirstSeen,
                    prevLastSeen,
                    requireOptIn,
                );
            }
            return true;
        } finally {
            tracker.Release();
        }
    }

    /** Reverts attribution + seen timestamps written during a concurrent opt-out/reset and re-applies `Denied` / `Unknown` / GPC / denied categories. */
    private async reconcileTouchAttributionOptOut(
        fresh: MJVisitorEntity,
        state: InFlightMutationState,
        prevFirstTouch: string | null,
        prevLastTouch: string | null,
        prevFirstSeen: Date,
        prevLastSeen: Date,
        requireOptIn: boolean = false,
    ): Promise<boolean> {
        const cfg = readVisitorConfiguration(fresh) ?? {};
        const nextCategories = { ...(cfg.ConsentCategories ?? {}) };
        for (const cat of state.DeniedCategories) {
            nextCategories[cat] = false;
        }
        const hasDeniedCats = state.DeniedCategories.size > 0;
        if (state.GpcSetConcurrently || hasDeniedCats) {
            this.assignConfiguration(fresh, {
                ...cfg,
                ...(hasDeniedCats ? { ConsentCategories: nextCategories } : {}),
                ...(state.GpcSetConcurrently ? { GlobalPrivacyControl: true } : {}),
            });
        }
        if (state.ConsentDeniedConcurrently) {
            fresh.TrackingConsentState = 'Denied';
        } else if (requireOptIn && state.ConsentResetToUnknownConcurrently && fresh.TrackingConsentState === 'Granted') {
            fresh.TrackingConsentState = 'Unknown';
        }
        fresh.FirstTouchAttribution = prevFirstTouch;
        fresh.LastTouchAttribution = prevLastTouch;
        fresh.FirstSeenAt = prevFirstSeen;
        fresh.LastSeenAt = prevLastSeen;
        if (!(await fresh.Save())) {
            throw new Error(
                `Failed reconciling concurrent privacy opt-out on visitor ${fresh.ID}: ${
                    fresh.LatestResult?.CompleteMessage ?? 'unknown error'
                }`,
            );
        }
        await this.reapplyConcurrentErasureIfNeeded(fresh, state);
        return false;
    }

    private async updateVisitorTouchConditionalSql(
        visitor: MJVisitorEntity,
        contextUser: UserInfo,
        provider: IMetadataProvider & DirectSqlUpdateProvider,
        requireOptIn: boolean = false,
    ): Promise<boolean> {
        const entityInfo = provider.EntityByName(VISITORS_ENTITY);
        const schema = entityInfo?.SchemaName ?? provider.ConfigData?.MJCoreSchemaName ?? '__mj';
        const baseTable = entityInfo?.BaseTable ?? 'Visitor';
        const tableRef = provider.QuoteSchemaAndView(schema, baseTable);
        const q = (col: string): string => provider.QuoteIdentifier(col);
        const p = (idx: number): string => provider.BuildParameterPlaceholder(idx);
        const isPg = provider.PlatformKey === 'postgresql' || provider.BuildParameterPlaceholder(0).startsWith('$');
        const setClause =
            `SET ${q('FirstSeenAt')} = ${p(0)}, ${q('LastSeenAt')} = ${p(1)}, ` +
            `${q('FirstTouchAttribution')} = ${p(2)}, ${q('LastTouchAttribution')} = ${p(3)}`;
        const consentPredicate = requireOptIn
            ? `${q('TrackingConsentState')} = 'Granted'`
            : `${q('TrackingConsentState')} <> 'Denied'`;
        const privacyPredicate = buildStrictCategoryPrivacySqlPredicate(q, isPg, consentPredicate, 'analytics');
        const whereClause = `WHERE ${q('ID')} = ${p(4)} AND ${q('IsErased')} = ${isPg ? 'FALSE' : '0'} ${privacyPredicate}`;
        const sql = isPg
            ? `WITH updated AS (UPDATE ${tableRef} ${setClause} ${whereClause} RETURNING 1) SELECT COUNT(*)::int AS ${q('UpdatedCount')} FROM updated`
            : `UPDATE ${tableRef} ${setClause} ${whereClause}; SELECT @@ROWCOUNT AS ${q('UpdatedCount')};`;
        const rows = await provider.ExecuteSQL<{ UpdatedCount?: number }>(
            sql,
            [visitor.FirstSeenAt, visitor.LastSeenAt, visitor.FirstTouchAttribution, visitor.LastTouchAttribution, visitor.ID],
            { isMutation: true },
            contextUser,
        );
        const updated = Number(rows?.[0]?.UpdatedCount ?? 0) > 0;
        if (updated) {
            await InvalidateDirectSqlEntityCaches(VISITORS_ENTITY, provider);
        }
        return updated;
    }

    private clearVisitorPiiFields(visitor: MJVisitorEntity): void {
        visitor.EnrichmentProfile = null;
        visitor.FirstTouchAttribution = null;
        visitor.LastTouchAttribution = null;
        visitor.Configuration = null;
        visitor.PrincipalEntityID = null;
        visitor.PrincipalRecordID = null;
        visitor.IdentityConfidence = 'Anonymous';
        visitor.ResolutionSource = null;
        visitor.ResolvedAt = null;
        visitor.TrackingConsentState = 'Denied';
        visitor.IsErased = true;
    }

    /**
     * Anonymizes PII-bearing columns (`PrincipalEntityID`, `PrincipalRecordID`, `Properties`,
     * `SessionID`, `ClickID`, and `PageURL` query string) on `MJ: Engagement Events` rows
     * belonging to erased visitors using set-based parameterized SQL (with entity fallback for
     * providers that do not expose `ExecuteSQL`).
     */
    private async anonymizeEngagementEventsForVisitors(
        erasedVisitorIDs: ReadonlyArray<string>,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<number> {
        return this.anonymizeEngagementEventsByKey('VisitorID', erasedVisitorIDs, contextUser, provider);
    }

    /**
     * Anonymizes the same PII-bearing columns as erasure on specific `MJ: Engagement Events` rows by event ID.
     * Used by ingestion to scrub an event that was inserted while a concurrent `/forget` committed, so no
     * PII-bearing event survives an erasure. Idempotent; returns the number of rows updated.
     */
    public async AnonymizeEngagementEventIDs(
        eventIDs: ReadonlyArray<string>,
        contextUser: UserInfo,
        provider: IMetadataProvider,
        options?: { ClearVisitorLink?: boolean },
    ): Promise<number> {
        return this.anonymizeEngagementEventsByKey(
            'ID',
            eventIDs,
            contextUser,
            provider,
            options?.ClearVisitorLink === true,
        );
    }

    private async anonymizeEngagementEventsByKey(
        keyColumn: EngagementEventAnonymizationKey,
        keys: ReadonlyArray<string>,
        contextUser: UserInfo,
        provider: IMetadataProvider,
        clearVisitorLink: boolean = false,
    ): Promise<number> {
        const uniqueIDs = Array.from(new UUIDSet(keys));
        if (uniqueIDs.length === 0) {
            return 0;
        }

        if (hasDirectSqlUpdateProvider(provider)) {
            const entityInfo = provider.EntityByName(ENGAGEMENT_EVENTS_ENTITY);
            const schema = entityInfo?.SchemaName || provider.ConfigData?.MJCoreSchemaName || '__mj';
            const baseTable = entityInfo?.BaseTable || 'EngagementEvent';
            const tableRef = provider.QuoteSchemaAndView(schema, baseTable);
            let totalUpdated = 0;

            try {
                for (let offset = 0; offset < uniqueIDs.length; offset += ENGAGEMENT_EVENT_ERASURE_BATCH_SIZE) {
                    const batch = uniqueIDs.slice(offset, offset + ENGAGEMENT_EVENT_ERASURE_BATCH_SIZE);
                    const sql = buildAnonymizeEngagementEventsSQL(provider, tableRef, batch.length, keyColumn, clearVisitorLink);
                    const rows = await provider.ExecuteSQL<{ UpdatedCount?: number | string }>(
                        sql,
                        batch,
                        { isMutation: true },
                        contextUser,
                    );
                    const countVal = Number(rows?.[0]?.UpdatedCount ?? 0);
                    if (Number.isFinite(countVal) && countVal > 0) {
                        totalUpdated += countVal;
                    }
                }
            } finally {
                if (totalUpdated > 0) {
                    await InvalidateDirectSqlEntityCaches(ENGAGEMENT_EVENTS_ENTITY, provider);
                }
            }
            return totalUpdated;
        }

        const rv = createRunViewForProvider(provider);
        let updatedCount = 0;
        for (let offset = 0; offset < uniqueIDs.length; offset += ENGAGEMENT_EVENT_ERASURE_BATCH_SIZE) {
            const batch = uniqueIDs.slice(offset, offset + ENGAGEMENT_EVENT_ERASURE_BATCH_SIZE);
            const inList = batch.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
            const result = await rv.RunView<MJEngagementEventEntity>(
                {
                    EntityName: ENGAGEMENT_EVENTS_ENTITY,
                    ExtraFilter: `${keyColumn} IN (${inList})`,
                    ResultType: 'entity_object',
                    BypassCache: true,
                },
                contextUser,
            );
            if (!result.Success) {
                throw new Error(
                    `Failed loading EngagementEvents for erasure: ${result.ErrorMessage || 'RunView unsuccessful'}`,
                );
            }
            for (const event of result.Results ?? []) {
                if (clearVisitorLink) {
                    event.VisitorID = null;
                }
                event.PrincipalEntityID = null;
                event.PrincipalRecordID = null;
                event.Properties = null;
                event.SessionID = null;
                event.ClickID = null;
                event.PageURL = stripPageUrlQueryAndFragment(event.PageURL);
                if (await event.Save()) {
                    updatedCount++;
                } else {
                    const msg = `Failed anonymizing EngagementEvent ${event.ID}: ${
                        event.LatestResult?.CompleteMessage ?? 'unknown'
                    }`;
                    LogError(`[CoreVisitorService] ForgetVisitor ${msg}`);
                    throw new Error(msg);
                }
            }
        }
        return updatedCount;
    }

    private async promoteWidgetConversationsAndNotes(
        rawVisitorKey: string,
        applicationID: string,
        principal: ResolvedVisitorPrincipal,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<number> {
        const conversations = await this.loadWidgetConversations(rawVisitorKey, applicationID, contextUser, provider);
        if (conversations.length === 0) {
            return 0;
        }
        const conversationsEntityID = provider.EntityByName(CONVERSATIONS_ENTITY)?.ID;

        const normalizedPrincipal = normalizePrincipalInput(principal, provider) ?? principal;
        let stamped = 0;
        const eligibleConversationIDs: string[] = [];
        for (const convo of conversations) {
            const linkedEntityID = convo.LinkedEntityID?.trim();
            const linkedRecordID = convo.LinkedRecordID?.trim();
            if (linkedEntityID && linkedRecordID) {
                if (
                    UUIDsEqual(linkedEntityID, normalizedPrincipal.EntityID) &&
                    VisitorPrincipalRecordIdsEqual(
                        normalizedPrincipal.EntityID,
                        linkedRecordID,
                        normalizedPrincipal.RecordID,
                        provider,
                    )
                ) {
                    eligibleConversationIDs.push(convo.ID);
                }
                // Never overwrite a conversation already bound to a different principal.
                continue;
            }
            convo.LinkedEntityID = normalizedPrincipal.EntityID;
            convo.LinkedRecordID = normalizedPrincipal.RecordID;
            if (await convo.Save()) {
                stamped++;
                eligibleConversationIDs.push(convo.ID);
            } else {
                LogError(
                    `[CoreVisitorService] failed to stamp resolved identity on conversation ${convo.ID}: ${
                        convo.LatestResult?.CompleteMessage ?? 'unknown'
                    }`,
                );
            }
        }

        if (conversationsEntityID && eligibleConversationIDs.length > 0) {
            await this.rekeyAnonymousWidgetNotes(
                eligibleConversationIDs,
                conversationsEntityID,
                normalizedPrincipal,
                contextUser,
                provider,
            );
        }
        LogStatus(
            `[CoreVisitorService] merged widget visitor (hash=${HashVisitorKey(rawVisitorKey).slice(0, 12)}…) → ${normalizedPrincipal.EntityID}/${normalizedPrincipal.RecordID} across ${stamped} conversation(s)`,
        );
        return stamped;
    }

    private collectWidgetKeysForCluster(
        visitorsToErase: ReadonlyArray<MJVisitorEntity>,
        input: ForgetVisitorInput,
    ): string[] {
        const keys = new Set<string>();
        for (const visitor of visitorsToErase) {
            const hash = visitor.VisitorKeyHash?.trim().toLowerCase();
            if (hash) {
                keys.add(hash);
            }
        }
        const trimmedRaw = input.RawVisitorKey?.trim();
        if (trimmedRaw) {
            keys.add(trimmedRaw);
            keys.add(HashVisitorKey(trimmedRaw));
        }
        const trimmedHash = input.VisitorKeyHash?.trim().toLowerCase();
        if (trimmedHash && IsValidVisitorKeyHash(trimmedHash)) {
            keys.add(trimmedHash);
        }
        return Array.from(keys);
    }

    private async loadWidgetConversations(
        rawVisitorKey: string,
        applicationID: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
        throwOnError: boolean = false,
    ): Promise<MJConversationEntity[]> {
        return this.loadWidgetConversationsForKeys(
            [rawVisitorKey, HashVisitorKey(rawVisitorKey)],
            applicationID,
            contextUser,
            provider,
            throwOnError,
        );
    }

    private async loadWidgetConversationsForKeys(
        visitorKeys: ReadonlyArray<string>,
        applicationID: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
        throwOnError: boolean = false,
    ): Promise<MJConversationEntity[]> {
        const trimmedAppID = typeof applicationID === 'string' ? applicationID.trim() : '';
        if (!trimmedAppID || !IsValidUUID(trimmedAppID)) {
            if (throwOnError) {
                throw new Error('ApplicationID must be a valid UUID.');
            }
            return [];
        }
        const uniqueKeys = Array.from(
            new Set(visitorKeys.map((k) => k.trim()).filter((k) => k.length > 0)),
        );
        if (uniqueKeys.length === 0) {
            return [];
        }
        const rv = createRunViewForProvider(provider);
        const collected = new UUIDMap<MJConversationEntity>();
        for (let offset = 0; offset < uniqueKeys.length; offset += ENGAGEMENT_EVENT_ERASURE_BATCH_SIZE) {
            const batch = uniqueKeys.slice(offset, offset + ENGAGEMENT_EVENT_ERASURE_BATCH_SIZE);
            const inList = batch.map((k) => `'${EscapeSQLString(k)}'`).join(', ');
            const result = await rv.RunView<MJConversationEntity>(
                {
                    EntityName: CONVERSATIONS_ENTITY,
                    ExtraFilter: `VisitorKey IN (${inList}) AND ApplicationID = '${EscapeSQLString(trimmedAppID)}'`,
                    ResultType: 'entity_object',
                },
                contextUser,
            );
            if (!result.Success) {
                const msg = `Failed to load widget conversations: ${result.ErrorMessage || 'RunView unsuccessful'}`;
                LogError(`[CoreVisitorService] ${msg}`);
                if (throwOnError) {
                    throw new Error(msg);
                }
                return Array.from(collected.Values());
            }
            for (const convo of result.Results ?? []) {
                if (!collected.Has(convo.ID)) {
                    collected.Set(convo.ID, convo);
                }
            }
        }
        return Array.from(collected.Values());
    }

    private async rekeyAnonymousWidgetNotes(
        conversationIDs: string[],
        conversationsEntityID: string,
        principal: ResolvedVisitorPrincipal,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<void> {
        if (conversationIDs.length === 0) {
            return;
        }
        const idVariants = new Set<string>();
        for (const id of conversationIDs) {
            for (const variant of ExpandVisitorPrincipalRecordIdSqlVariants(conversationsEntityID, id, provider)) {
                idVariants.add(variant);
            }
        }
        const inList = Array.from(idVariants)
            .map((id) => `'${EscapeSQLString(id)}'`)
            .join(', ');
        const rv = createRunViewForProvider(provider);
        const result = await rv.RunView<MJAIAgentNoteEntity>(
            {
                EntityName: AGENT_NOTES_ENTITY,
                ExtraFilter: `PrimaryScopeEntityID = '${EscapeSQLString(conversationsEntityID)}' AND PrimaryScopeRecordID IN (${inList})`,
                ResultType: 'entity_object',
            },
            contextUser,
        );
        if (!result.Success) {
            LogError(`[CoreVisitorService] failed to load anonymous notes for re-key: ${result.ErrorMessage}`);
            return;
        }
        for (const note of result.Results ?? []) {
            note.PrimaryScopeEntityID = principal.EntityID;
            note.PrimaryScopeRecordID = principal.RecordID;
            if (!(await note.Save())) {
                LogError(
                    `[CoreVisitorService] failed to re-key note ${note.ID}: ${
                        note.LatestResult?.CompleteMessage ?? 'unknown'
                    }`,
                );
            }
        }
    }

    private async forgetWidgetConversationsAndNotes(
        visitorKeys: ReadonlyArray<string>,
        applicationID: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<{ NotesArchived: number; ConversationsCleared: number }> {
        let notesArchived = 0;
        let conversationsCleared = 0;
        const conversations = await this.loadWidgetConversationsForKeys(
            visitorKeys,
            applicationID,
            contextUser,
            provider,
            true,
        );
        if (conversations.length === 0) {
            return { NotesArchived: 0, ConversationsCleared: 0 };
        }
        const inList = conversations.map((c) => `'${EscapeSQLString(c.ID)}'`).join(', ');
        const rv = createRunViewForProvider(provider);
        const notes = await rv.RunView<MJAIAgentNoteEntity>(
            {
                EntityName: AGENT_NOTES_ENTITY,
                ExtraFilter: `IsAutoGenerated = 1 AND SourceConversationID IN (${inList}) AND Status != 'Archived'`,
                ResultType: 'entity_object',
            },
            contextUser,
        );
        if (!notes.Success) {
            const msg = `Failed to load widget notes for forget: ${notes.ErrorMessage || 'RunView unsuccessful'}`;
            LogError(`[CoreVisitorService] ${msg}`);
            throw new Error(msg);
        }
        for (const note of notes.Results ?? []) {
            note.Status = 'Archived';
            if (await note.Save()) {
                notesArchived++;
            } else {
                const msg = `Failed to archive note ${note.ID}: ${note.LatestResult?.CompleteMessage ?? 'unknown'}`;
                LogError(`[CoreVisitorService] ${msg}`);
                throw new Error(msg);
            }
        }

        for (const convo of conversations) {
            convo.VisitorKey = null;
            if (await convo.Save()) {
                conversationsCleared++;
            } else {
                const msg = `Failed to clear VisitorKey on conversation ${convo.ID}: ${
                    convo.LatestResult?.CompleteMessage ?? 'unknown'
                }`;
                LogError(`[CoreVisitorService] ${msg}`);
                throw new Error(msg);
            }
        }
        return { NotesArchived: notesArchived, ConversationsCleared: conversationsCleared };
    }

    /**
     * Isolates transactional visitor operations (`ForgetVisitor`, `MergeVisitorIdentity`,
     * `MergeWidgetVisitorIdentity`) onto a dedicated `CreateIndependentInstance()` clone when the
     * caller is NOT already inside an ambient transaction (`CapturePostCommitToken()?.Epoch != null`).
     *
     * Invoked synchronously before the first `await` so `AsyncLocalStorage` transaction affinity on
     * `provider` is captured accurately:
     * - When the caller owns an active outer transaction (`callerInTx === true`), executes directly on
     *   `provider` so `RunInEntityTransaction` enlists via savepoints.
     * - Otherwise clones `provider` once for all reads, entity saves, `ExecuteSQL`, and transactions
     *   and always cleans up in `finally` (`ReleaseIndependentInstance` + `DetachInvalidationListeners`).
     */
    private async withIsolatedTransactionalProvider<T>(
        provider: IMetadataProvider,
        work: (effectiveProvider: IMetadataProvider) => Promise<T>,
    ): Promise<T> {
        const callerInTx = captureActivePostCommitToken(provider) !== undefined;
        if (callerInTx || ownedIsolatedProviders.has(provider) || !hasIndependentInstanceFactory(provider)) {
            return work(provider);
        }
        const isolated = await provider.CreateIndependentInstance();
        ownedIsolatedProviders.add(isolated);
        isolatedParentProviders.set(isolated, provider);
        try {
            return await work(isolated);
        } finally {
            ownedIsolatedProviders.delete(isolated);
            isolatedParentProviders.delete(isolated);
            await releaseIsolatedProvider(isolated);
        }
    }

    private async runOptionalTransaction<T>(
        provider: IMetadataProvider,
        work: (inTransaction: boolean) => Promise<T>,
    ): Promise<T> {
        if (typeof RunInEntityTransaction === 'function' && isEntityTransactionCapable(provider)) {
            const opensTransaction = provider.SupportsEntityTransactions === true;
            return RunInEntityTransaction(provider, () => work(opensTransaction));
        }
        return work(false);
    }

    private assignEnrichmentProfile(visitor: MJVisitorEntity, profile: VisitorEnrichmentProfile): void {
        visitor.EnrichmentProfile = JSON.stringify(profile);
    }

    private assignFirstTouchAttribution(visitor: MJVisitorEntity, snapshot: VisitorAttributionSnapshot): void {
        visitor.FirstTouchAttribution = JSON.stringify(snapshot);
    }

    private assignLastTouchAttribution(visitor: MJVisitorEntity, snapshot: VisitorAttributionSnapshot): void {
        visitor.LastTouchAttribution = JSON.stringify(snapshot);
    }

    private assignConfiguration(visitor: MJVisitorEntity, config: VisitorConfiguration): void {
        visitor.Configuration = JSON.stringify(config);
    }
}

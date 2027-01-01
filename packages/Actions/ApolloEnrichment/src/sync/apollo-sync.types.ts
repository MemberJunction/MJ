import type {
    ApolloEducationEntry,
    ApolloEmploymentEntry,
    ApolloPersonMatch,
} from '../people/ApolloPeopleClient.js';
import type { OrganizationEnrichmentOrganization } from '../generic/apollo.types.js';

/** Controls how incoming vendor values merge with existing stored field values. */
export type FieldMergePolicy = 'FillEmptyOnly' | 'OverwriteNonEmpty' | 'OverwriteAll';

/** Controls behavior when only a name matches existing record(s) with no strong shared identifier. */
export type AmbiguousMatchPolicy = 'HoldForReview' | 'CreateSeparateAndFlagReview';

/** Controls behavior when an existing person is matched under a different organization. */
export type CrossOrgMovePolicy = 'Move' | 'Skip' | 'HoldForReview';

/** Controls behavior when an existing person already has multiple concurrent active employer relationships. */
export type MultipleActiveEmployerPolicy = 'NeedsReview' | 'EndOtherActive' | 'KeepExisting';

/** Which identity channel resolved an existing person record. */
export type PersonMatchChannel = 'ApolloPersonID' | 'LinkedInURL' | 'Email' | 'HistoricalEmail' | 'None';

/** High-level identity resolution result returned by {@link ApolloPersonSyncEngine}. */
export type PersonSyncMatchOutcome = 'Matched' | 'Created' | 'NeedsReview' | 'Skipped';

/** Specific mutation outcome performed during a person sync. */
export type PersonSyncAction =
    | 'Created'
    | 'Updated'
    | 'MovedOrganization'
    | 'ChangedTitle'
    | 'Unchanged'
    | 'HeldForReview'
    | 'CreatedNeedsReview'
    | 'Skipped';

/** Normalized representation of an active employment relationship in the host store. */
export interface StoredEmploymentRelationship {
    RelationshipID: string | number;
    PersonID: string | number;
    OrganizationID: string | number | null;
    OrganizationName: string | null;
    OrganizationDomain?: string | null;
    Title: string | null;
    StartDate: Date | null;
    EndDate: Date | null;
    Status: string;
    Source?: string | null;
}

/**
 * Schema-agnostic snapshot of a person record in the host store.
 *
 * Distinction between `null` and `undefined` on optional scalar properties:
 *   - `null`: the column IS mapped/supported by the adapter and currently empty (eligible to fill).
 *   - `undefined`: the column is NOT mapped by the adapter (excluded from diff planning so unmapped
 *     vendor attributes never break strict zero-write idempotency).
 */
export interface StoredPersonRecord {
    PersonID: string | number;
    FirstName: string | null;
    LastName: string | null;
    Title: string | null;
    PrimaryEmail: string | null;
    /** False when a junction store has a scalar Person.Email but no primary Email ContactMethod row yet. */
    PrimaryEmailInHistory?: boolean;
    HistoricalEmails: string[];
    /** Undefined when the store has no Apollo external ID column or ExternalIdentity table. */
    ApolloPersonID?: string | null;
    /** Non-empty when multiple conflicting matched Apollo IDs already exist for this person. */
    ConflictingApolloPersonIDs?: string[];
    /** Undefined when the store has no LinkedIn column or LinkedIn ContactMethod type. */
    LinkedInURL?: string | null;
    TwitterURL?: string | null;
    FacebookURL?: string | null;
    PhotoURL?: string | null;
    /** Present (string or null) only when the store maps a scalar organization/account name column on Person. */
    AccountName?: string | null;
    /** Currently active employer relationship(s) for this person. */
    ActiveRelationships: StoredEmploymentRelationship[];
    EnrichedAt?: Date | null;
}

/**
 * Schema-agnostic snapshot of an organization record in the host store.
 * Optional properties are `undefined` when unmapped by the adapter and `null` when mapped but empty.
 */
export interface StoredOrganizationRecord {
    OrganizationID: string | number;
    Domain: string | null;
    Name?: string | null;
    Address?: string | null;
    City?: string | null;
    StateProvince?: string | null;
    PostalCode?: string | null;
    Country?: string | null;
    Description?: string | null;
    PhoneNumber?: string | null;
    LinkedInURL?: string | null;
    LogoURL?: string | null;
    FacebookURL?: string | null;
    TwitterURL?: string | null;
    EnrichedAt?: Date | null;
}

/** Scalar patch passed to {@link IApolloPersonStoreAdapter.UpdatePersonFields}. */
export interface PersonFieldPatch {
    FirstName?: string | null;
    LastName?: string | null;
    Title?: string | null;
    ApolloPersonID?: string | null;
    LinkedInURL?: string | null;
    TwitterURL?: string | null;
    FacebookURL?: string | null;
    PhotoURL?: string | null;
    AccountName?: string | null;
    EnrichedAt?: Date;
}

/** Scalar patch passed to {@link IApolloPersonStoreAdapter.UpdateOrganizationFields}. */
export interface OrganizationFieldPatch {
    Address?: string | null;
    City?: string | null;
    StateProvince?: string | null;
    PostalCode?: string | null;
    Country?: string | null;
    Description?: string | null;
    PhoneNumber?: string | null;
    LinkedInURL?: string | null;
    LogoURL?: string | null;
    FacebookURL?: string | null;
    TwitterURL?: string | null;
    EnrichedAt?: Date;
}

/** Input for creating a brand-new person record in the host store. */
export interface CreatePersonStoreInput {
    FirstName: string | null;
    LastName: string | null;
    Title: string | null;
    PrimaryEmail: string | null;
    ApolloPersonID: string | null;
    LinkedInURL: string | null;
    TwitterURL: string | null;
    FacebookURL: string | null;
    PhotoURL: string | null;
    OrganizationID: string | number | null;
    OrganizationName: string | null;
    StartDate: Date | null;
    EnrichedAt: Date;
}

/** Result returned after creating a new person record. */
export interface CreatePersonStoreResult {
    PersonID: string | number;
    RelationshipID?: string | number | null;
}

/** Input for rotating a person's primary email while preserving the previous email in history. */
export interface RotatePrimaryEmailInput {
    PersonID: string | number;
    PreviousEmail: string | null;
    NewEmail: string;
    RecordedAt: Date;
}

/** Input for end-dating one or more active employment relationships on an employer move. */
export interface EndEmploymentRelationshipsInput {
    PersonID: string | number;
    RelationshipIDs: (string | number)[];
    EndDate: Date;
    /** Optional target organization ID when flat-FK stores update the FK in one step. */
    NewOrganizationID?: string | number | null;
}

/** Input for creating a new active employment relationship on an employer move or first affiliation. */
export interface CreateEmploymentRelationshipInput {
    PersonID: string | number;
    OrganizationID: string | number;
    OrganizationName: string | null;
    Title: string | null;
    StartDate: Date;
}

/** Structured event emitted after an atomic employer move commits. */
export interface PersonMoveEvent {
    PersonID: string | number;
    PreviousOrganizationID: string | number | null;
    PreviousOrganizationName: string | null;
    NewOrganizationID: string | number | null;
    NewOrganizationName: string | null;
    PreviousTitle: string | null;
    NewTitle: string | null;
    PreviousEmail: string | null;
    NewEmail: string | null;
    EmailChanged: boolean;
    EndedRelationshipIDs: (string | number)[];
    CreatedRelationshipID: string | number | null;
    EffectiveDate: Date;
    MatchedBy: PersonMatchChannel;
}

/** Structured event emitted after a non-move sync commits a real title change at the same organization. */
export interface PersonTitleChangeEvent {
    PersonID: string | number;
    OrganizationID: string | number | null;
    OrganizationName: string | null;
    RelationshipID: string | number | null;
    PreviousTitle: string | null;
    NewTitle: string | null;
    EffectiveDate: Date;
    MatchedBy: PersonMatchChannel;
}

/** Input to {@link ApolloPersonSyncEngine.SyncPerson} and {@link ApolloPersonSyncEngine.SyncMatchedPerson}. */
export interface PersonSyncInput {
    Match: ApolloPersonMatch;
    /** Target organization ID in the host store, when already known (e.g., org-scoped discovery). */
    TargetOrganizationID?: string | number | null;
    TargetOrganizationName?: string | null;
    TargetOrganizationDomain?: string | null;
    /**
     * Strong identifier channel that the caller used to look up this specific record in Apollo
     * (e.g., `'Email'` when bulk_match queried by the record's stored email and Apollo returned
     * a rotated work email). Never set for name-only queries.
     */
    VerifiedByQueryChannel?: Exclude<PersonMatchChannel, 'None'>;
    /** Exact identifier value used for `VerifiedByQueryChannel` so transactional revalidation verifies it did not change. */
    VerifiedByQueryValue?: string | null;
    /** Optional deterministic timestamp for dates/stamps; defaults to `new Date()`. */
    ObservedAt?: Date;
}

/** Behavioral options for {@link ApolloPersonSyncEngine.SyncPerson} and {@link ApolloPersonSyncEngine.SyncMatchedPerson}. */
export interface PersonSyncOptions {
    /** Merge policy for scalar person fields (default: `'OverwriteNonEmpty'`). */
    PersonFieldMergePolicy?: FieldMergePolicy;
    /** Policy when name-only matches exist without a strong identifier (default: `'HoldForReview'`). */
    AmbiguousNamePolicy?: AmbiguousMatchPolicy;
    /** Policy when an existing person is discovered under a different organization (default: `'Move'`). */
    CrossOrgPolicy?: CrossOrgMovePolicy;
    /** Policy when an existing person already has multiple concurrent active employers (default: `'NeedsReview'`). */
    MultipleActiveEmployerPolicy?: MultipleActiveEmployerPolicy;
    /** Optional allowlist restricting which scalar fields may be updated (e.g. preserving FirstName/LastName on legacy contacts runs). */
    WritableFields?: ReadonlyArray<Exclude<keyof PersonFieldPatch, 'EnrichedAt'>>;
    /**
     * When true, updates `EnrichedAt` even if no data fields changed (useful for legacy filters
     * like `EnrichedAt IS NULL`). Default false for strict zero-write idempotency.
     */
    StampEnrichedAtOnNoOp?: boolean;
    /** Sync Apollo employment history entries when the adapter implements it (default: true). */
    SyncEmploymentHistory?: boolean;
    /** Sync Apollo education history entries when the adapter implements it (default: true). */
    SyncEducationHistory?: boolean;
    /** Callback invoked after an atomic employer move transaction commits. */
    OnMove?: (event: PersonMoveEvent) => void | Promise<void>;
    /**
     * Callback invoked after a non-move sync commits a real title change to a non-empty title at the
     * same organization (e.g., an internal promotion). Never fired on cross-organization moves (which
     * emit `OnMove` with `PreviousTitle` and `NewTitle`), on title clears (`OverwriteAll` with a null
     * incoming title), or on zero-write no-ops.
     */
    OnTitleChange?: (event: PersonTitleChangeEvent) => void | Promise<void>;
}

/** Detailed result returned by {@link ApolloPersonSyncEngine.SyncPerson} and {@link ApolloPersonSyncEngine.SyncMatchedPerson}. */
export interface PersonSyncResult {
    MatchOutcome: PersonSyncMatchOutcome;
    Action: PersonSyncAction;
    MatchedBy: PersonMatchChannel;
    PersonID: string | number | null;
    /** Populated when `MatchOutcome === 'NeedsReview'` for human or duplicate-run review. */
    ReviewCandidatePersonIDs: (string | number)[];
    ReviewReason: string | null;
    ChangedFields: string[];
    /** True when no database writes occurred. */
    NoOp: boolean;
    MoveEvent: PersonMoveEvent | null;
    /**
     * Populated when a non-move existing-person sync commits a real change in effective title to a
     * non-empty title (even when additional fields or history also updated). Null on moves, creates,
     * title clears (`OverwriteAll` with null), and no-ops.
     */
    TitleChangeEvent: PersonTitleChangeEvent | null;
    /** Non-null when persistence committed cleanly but a post-commit `OnMove` or `OnTitleChange` hook threw. */
    NotificationError?: string | null;
    Errors: string[];
}

/** Options for {@link ApolloPersonSyncEngine.SyncOrganization}. */
export interface OrganizationSyncOptions {
    /** Merge policy for organization metadata fields (default: `'FillEmptyOnly'`). */
    FieldMergePolicy?: FieldMergePolicy;
    /** Stamp `EnrichedAt` even when no fields changed (default: false for zero-write idempotency). */
    StampEnrichedAtOnNoOp?: boolean;
    /** Deterministic observation timestamp; defaults to `new Date()`. */
    ObservedAt?: Date;
}

/** Result returned by {@link ApolloPersonSyncEngine.SyncOrganization}. */
export interface OrganizationSyncResult {
    OrganizationID: string | number;
    Action: 'Updated' | 'Unchanged' | 'NotMatched' | 'Failed';
    ChangedFields: string[];
    NoOp: boolean;
    Error?: string;
}

/** Lightweight candidate returned by free Apollo people search prior to paid bulk_match. */
export interface DiscoveryCandidate {
    ApolloPersonID: string;
    Title?: string | null;
    OrganizationID?: string | number | null;
}

/** Metadata returned by an adapter for delta-gated discovery filtering. */
export interface RecentExternalMatchInfo {
    ApolloPersonID: string;
    PersonID: string | number;
    ActiveOrganizationID: string | number | null;
    Title: string | null;
    LastEnrichedAt: Date | null;
}

/** Options for {@link ApolloPersonSyncEngine.FilterDiscoveryCandidates}. */
export interface DiscoveryFilterOptions {
    /** Skip re-matching known Apollo IDs enriched within this many days when title and org match. */
    RefreshMatchedDays: number;
    /** Deterministic current time for tests; defaults to `new Date()`. */
    Now?: Date;
}

/** Custom transaction runner signature (defaults to strict `RunInEntityTransaction`). */
export type SyncTransactionRunner = <T>(work: () => Promise<T>) => Promise<T>;

/** Result returned by optional history sync methods so the engine can distinguish idempotent no-ops. */
export interface HistorySyncResult {
    Success: boolean;
    Changed: boolean;
}

/**
 * Schema-agnostic storage contract for {@link ApolloPersonSyncEngine}.
 *
 * Implementations adapt either flat-FK Contact/Account tables ({@link FlatFKContactStoreAdapter})
 * or normalized Person/Relationship/ContactMethod/Organization schemas
 * ({@link JunctionRelationshipStoreAdapter}).
 */
export interface IApolloPersonStoreAdapter {
    /**
     * Optional shared object identity (e.g. the underlying `IMetadataProvider`) used to coordinate
     * in-process concurrency locks across multiple {@link ApolloPersonSyncEngine} instances sharing
     * the same backing store.
     */
    readonly LockScope?: object;

    /**
     * Whether this adapter persists organization affiliations (e.g. `AccountIDField` or a
     * `Relationship` junction table). Defaults to `true` when omitted.
     */
    readonly SupportsOrganizationAffiliation?: boolean;

    /** Runs all writes for a single sync unit inside one atomic transactional boundary. */
    RunInTransaction<T>(work: () => Promise<T>): Promise<T>;

    /** Cascade Step 1: exact external Apollo person ID lookup across ALL organizations. */
    FindByApolloPersonID(apolloPersonID: string): Promise<StoredPersonRecord[]>;

    /** Cascade Step 2: canonical LinkedIn `/in/<slug>` lookup across ALL organizations. */
    FindByNormalizedLinkedInURL(normalizedLinkedInPath: string): Promise<StoredPersonRecord[]>;

    /** Cascade Step 3: case-insensitive current OR historical email lookup across ALL organizations. */
    FindByEmail(normalizedEmail: string): Promise<StoredPersonRecord[]>;

    /** Cascade Step 4: normalized first + last name candidate lookup across ALL organizations (never auto-merged). */
    FindByNormalizedName(normalizedFirstName: string, normalizedLastName: string): Promise<StoredPersonRecord[]>;

    /** Load a single known person record by its primary key (used when re-enriching a specific existing row). */
    LoadPersonByID?(personID: string | number): Promise<StoredPersonRecord | null>;

    /** Create a new person record together with initial email, external ID, LinkedIn, and active org affiliation. */
    CreatePerson(input: CreatePersonStoreInput): Promise<CreatePersonStoreResult>;

    /** Apply changed scalar fields / external ID / LinkedIn onto an existing person record. */
    UpdatePersonFields(personID: string | number, fields: PersonFieldPatch): Promise<boolean>;

    /** Preserve the previous primary email in history (`IsPrimary = false`) and promote the new email to primary. */
    RotatePrimaryEmail(input: RotatePrimaryEmailInput): Promise<boolean>;

    /** End-date active employment relationship(s) when a person moves to a different organization. */
    EndEmploymentRelationships(input: EndEmploymentRelationshipsInput): Promise<boolean>;

    /** Create a new active employment relationship for a person at a target organization. */
    CreateEmploymentRelationship(input: CreateEmploymentRelationshipInput): Promise<string | number | null>;

    /** Update the title on an existing active employment relationship at the same organization. */
    UpdateActiveRelationshipTitle?(relationshipID: string | number, newTitle: string | null): Promise<boolean>;

    /** Optional: upsert employment history entries (returns changed flag for idempotent no-op tracking). */
    SyncEmploymentHistory?(personID: string | number, entries: ApolloEmploymentEntry[]): Promise<boolean | HistorySyncResult>;

    /** Optional: upsert education history entries (returns changed flag for idempotent no-op tracking). */
    SyncEducationHistory?(personID: string | number, entries: ApolloEducationEntry[]): Promise<boolean | HistorySyncResult>;

    /** Optional: resolve a target organization ID from Apollo organization metadata. */
    ResolveOrganizationID?(organization: {
        ApolloOrganizationID: string | null;
        Name: string | null;
        Domain: string | null;
    }): Promise<string | number | null>;

    /** Optional: load current organization metadata for merge-policy-aware enrichment. */
    LoadOrganization?(organizationID: string | number): Promise<StoredOrganizationRecord | null>;

    /** Optional: apply changed organization metadata fields (and optional EnrichedAt stamp). */
    UpdateOrganizationFields?(organizationID: string | number, fields: OrganizationFieldPatch): Promise<boolean>;

    /** Optional: look up recently enriched Apollo person IDs to skip redundant paid bulk_match calls. */
    FindRecentExternalMatches?(apolloPersonIDs: string[]): Promise<RecentExternalMatchInfo[]>;
}

/** Optional email history table mapping for flat-FK contact stores. */
export interface ContactEmailHistoryEntityFields {
    EntityName: string;
    ContactIDField: string;
    EmailField: string;
    IsPrimaryField: string;
    RecordedAtField?: string;
}

/** Convenience alias for Apollo's organization enrichment payload used by sync methods. */
export type ApolloOrganizationEnrichmentData = OrganizationEnrichmentOrganization;

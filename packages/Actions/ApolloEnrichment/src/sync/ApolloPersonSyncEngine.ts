import type { ApolloPersonMatch } from '../people/ApolloPeopleClient.js';
import type { OrganizationEnrichmentOrganization } from '../generic/apollo.types.js';
import {
    CanonicalRecordKey,
    DedupeStoredPeople,
    MergeFieldValue,
    NormalizeEmail,
    NormalizeLinkedInURL,
    NormalizePersonName,
    NormalizeTitle,
    RecordKeysEqual,
    ResolveEffectiveMoveDate,
    ValidateAmbiguousMatchPolicy,
    ValidateCrossOrgMovePolicy,
    ValidateFieldMergePolicy,
    ValidateMultipleActiveEmployerPolicy,
} from './apollo-identity.js';
import type {
    AmbiguousMatchPolicy,
    CrossOrgMovePolicy,
    DiscoveryCandidate,
    DiscoveryFilterOptions,
    FieldMergePolicy,
    HistorySyncResult,
    IApolloPersonStoreAdapter,
    MultipleActiveEmployerPolicy,
    OrganizationFieldPatch,
    OrganizationSyncOptions,
    OrganizationSyncResult,
    PersonFieldPatch,
    PersonMatchChannel,
    PersonMoveEvent,
    PersonSyncInput,
    PersonSyncOptions,
    PersonSyncResult,
    PersonTitleChangeEvent,
    StoredEmploymentRelationship,
    StoredOrganizationRecord,
    StoredPersonRecord,
} from './apollo-sync.types.js';

const MS_PER_DAY = 24 * 60 * 60 * 1000; // Milliseconds in one 24-hour day for RefreshMatchedDays delta gating

/** Error thrown by adapters when an organization lookup matches multiple distinct records. */
export class AmbiguousOrganizationError extends Error {
    public readonly CandidateOrganizationIDs: (string | number)[];
    constructor(message: string, candidateIDs: (string | number)[]) {
        super(message);
        this.name = 'AmbiguousOrganizationError';
        this.CandidateOrganizationIDs = candidateIDs;
    }
}

type CascadeOutcome =
    | { Kind: 'Matched'; Person: StoredPersonRecord; MatchedBy: PersonMatchChannel }
    | { Kind: 'NoMatch' }
    | { Kind: 'NeedsReview'; CandidateIDs: (string | number)[]; Reason: string; IsNameOnly: boolean };

interface PersonUpdatePlan {
    ScalarPatch: PersonFieldPatch;
    ChangedFields: string[];
    ShouldRotateEmail: boolean;
    NewEmail: string | null;
    IsMove: boolean;
    ActiveAtOtherOrgs: StoredEmploymentRelationship[];
    ActiveAtTargetOrg: StoredEmploymentRelationship | null;
    ShouldEndOtherActiveAtSameTime: boolean;
    ShouldCreateRelationship: boolean;
    ShouldUpdateRelationshipTitle: boolean;
    NextTitle: string | null;
    HasAnyDataChange: boolean;
}

/**
 * In-process keyed lock manager ensuring concurrent sync calls touching any overlapping identity
 * key (Apollo ID, LinkedIn slug, email, normalized name, person ID, or org ID) serialize cleanly
 * without deadlocks (keys always acquired in sorted order) and clean up deterministically in finally.
 */
class IdentityLockManager {
    private readonly tails = new Map<string, Promise<void>>();

    public async RunLocked<T>(keys: string[], work: () => Promise<T>): Promise<T> {
        const sortedUnique = Array.from(new Set(keys.filter((k) => k.length > 0))).sort();
        if (sortedUnique.length === 0) return work();

        const releases: Array<() => void> = [];
        try {
            for (const key of sortedUnique) {
                const prior = this.tails.get(key) ?? Promise.resolve();
                let release!: () => void;
                const current = new Promise<void>((resolve) => {
                    release = resolve;
                });
                const chained = prior.then(() => current);
                this.tails.set(key, chained);
                await prior;
                releases.push(() => {
                    release();
                    if (this.tails.get(key) === chained) {
                        this.tails.delete(key);
                    }
                });
            }
            return await work();
        } finally {
            for (let i = releases.length - 1; i >= 0; i--) {
                releases[i]();
            }
        }
    }
}

/**
 * Generic, schema-agnostic mover-safe sync engine for Apollo person and organization enrichment.
 *
 * Enforces "One Person, One Record, For Life" across organizations via a strict identity cascade:
 *   1. `ApolloPersonID` (exact external ID across ALL organizations)
 *   2. Normalized `LinkedInURL` (`/in/<slug>` canonicalized across ALL organizations)
 *   3. Current OR historical `Email` (case-insensitive across ALL organizations)
 *   4. Name-only candidate detection — NEVER auto-merges; emits `MatchOutcome: 'NeedsReview'`
 *      with candidate IDs for human or duplicate-run review.
 *
 * All mutations execute inside a single transactional boundary (`RunInTransaction`) after
 * re-reading and re-validating fresh state under concurrency protection.
 */
/** WeakMap sharing one IdentityLockManager per provider/adapter scope so sibling engines serialize cleanly without leaking memory. */
const SHARED_LOCK_MANAGERS = new WeakMap<object, IdentityLockManager>();

function lockManagerForScope(scope: object): IdentityLockManager {
    let manager = SHARED_LOCK_MANAGERS.get(scope);
    if (!manager) {
        manager = new IdentityLockManager();
        SHARED_LOCK_MANAGERS.set(scope, manager);
    }
    return manager;
}

export class ApolloPersonSyncEngine {
    private readonly adapter: IApolloPersonStoreAdapter;
    private readonly locks: IdentityLockManager;

    public constructor(adapter: IApolloPersonStoreAdapter) {
        this.adapter = adapter;
        this.locks = lockManagerForScope(adapter.LockScope ?? adapter);
    }

    /**
     * Synchronizes one Apollo person match against the backing store using the strict cross-org
     * identity cascade, atomic employer move handling, email history rotation, and idempotent
     * no-op detection.
     */
    public async SyncPerson(
        input: PersonSyncInput,
        options?: PersonSyncOptions,
    ): Promise<PersonSyncResult> {
        validatePersonSyncOptions(options);
        if (!input.Match.Matched) return buildSkippedResult();

        const lockKeys = collectMatchLockKeys(input.Match);
        return this.locks.RunLocked(lockKeys, () => this.syncPersonLocked(input, options));
    }

    /**
     * Synchronizes an Apollo match onto an already-identified person record. Requires positive
     * identity evidence (shared Apollo ID, LinkedIn URL, email, or explicit strong query channel)
     * and checks cross-org identifier ownership before writing. Name-only matches are held for review.
     */
    public async SyncMatchedPerson(
        personID: string | number,
        input: PersonSyncInput,
        options?: PersonSyncOptions,
    ): Promise<PersonSyncResult> {
        validatePersonSyncOptions(options);
        if (!input.Match.Matched) return buildSkippedResult();
        if (!this.adapter.LoadPersonByID) {
            throw new Error('ApolloPersonSyncEngine.SyncMatchedPerson requires adapter.LoadPersonByID');
        }

        const lockKeys = [...collectMatchLockKeys(input.Match), `person:${CanonicalRecordKey(personID)}`];
        return this.locks.RunLocked(lockKeys, () => this.syncMatchedPersonLocked(personID, input, options));
    }

    /**
     * Enriches one organization record cleanly without clobbering manual overrides
     * (`FieldMergePolicy` defaults to `'FillEmptyOnly'`), re-evaluating the merge policy against
     * fresh state inside the transaction so concurrent manual edits are preserved.
     */
    public async SyncOrganization(
        organizationID: string | number,
        organization: OrganizationEnrichmentOrganization | null,
        options?: OrganizationSyncOptions,
    ): Promise<OrganizationSyncResult> {
        if (options?.FieldMergePolicy !== undefined) {
            ValidateFieldMergePolicy(options.FieldMergePolicy, 'OrganizationSyncOptions.FieldMergePolicy');
        }
        if (!this.adapter.LoadOrganization || !this.adapter.UpdateOrganizationFields) {
            throw new Error(
                'ApolloPersonSyncEngine.SyncOrganization requires adapter.LoadOrganization and adapter.UpdateOrganizationFields',
            );
        }

        const lockKey = `org:${CanonicalRecordKey(organizationID)}`;
        return this.locks.RunLocked([lockKey], () => this.syncOrganizationLocked(organizationID, organization, options));
    }

    /**
     * Filters free Apollo search candidates to avoid re-spending `bulk_match` credits on people
     * already enriched recently at the same organization with an unchanged title.
     */
    public async FilterDiscoveryCandidates(
        candidates: DiscoveryCandidate[],
        options: DiscoveryFilterOptions,
    ): Promise<DiscoveryCandidate[]> {
        if (candidates.length === 0 || !this.adapter.FindRecentExternalMatches || options.RefreshMatchedDays <= 0) {
            return candidates;
        }

        const ids = candidates.map((c) => c.ApolloPersonID).filter((id) => id.trim().length > 0);
        if (ids.length === 0) return candidates;

        const recent = await this.adapter.FindRecentExternalMatches(ids);
        const byApolloId = new Map(recent.map((r) => [r.ApolloPersonID, r]));
        const nowMs = (options.Now ?? new Date()).getTime();
        const cutoffMs = nowMs - options.RefreshMatchedDays * MS_PER_DAY;

        return candidates.filter((candidate) => {
            const existing = byApolloId.get(candidate.ApolloPersonID);
            if (!existing || !existing.LastEnrichedAt) return true;
            if (existing.LastEnrichedAt.getTime() < cutoffMs) return true;
            if (candidate.OrganizationID != null && !RecordKeysEqual(existing.ActiveOrganizationID, candidate.OrganizationID)) {
                return true;
            }
            if (candidate.Title && NormalizeTitle(existing.Title) !== NormalizeTitle(candidate.Title)) {
                return true;
            }
            return false;
        });
    }

    // ─── Serialized Execution Implementations ────────────────────────────────

    private async syncPersonLocked(
        input: PersonSyncInput,
        options?: PersonSyncOptions,
    ): Promise<PersonSyncResult> {
        const match = input.Match;
        const observedAt = input.ObservedAt ?? new Date();
        const resolvedOrg = await this.resolveTargetOrganizationSafe(input);
        if (resolvedOrg.Kind === 'Ambiguous') {
            return buildNeedsReviewResult(resolvedOrg.CandidateIDs, resolvedOrg.Reason);
        }

        const targetOrgID = resolvedOrg.OrganizationID;
        const targetOrgName = input.TargetOrganizationName ?? match.Organization?.Name ?? null;
        const explicitTargetOrgName = input.TargetOrganizationName ?? null;
        const explicitTargetOrgDomain = input.TargetOrganizationDomain ?? null;
        const targetResolvedFromMatch =
            input.TargetOrganizationID == null &&
            !explicitTargetOrgName?.trim() &&
            !explicitTargetOrgDomain?.trim() &&
            targetOrgID != null;
        const cascade = await this.resolveIdentityCascade(match);

        if (cascade.Kind === 'NeedsReview') {
            return this.handleNeedsReview(
                match,
                targetOrgID,
                targetOrgName,
                explicitTargetOrgName,
                explicitTargetOrgDomain,
                targetResolvedFromMatch,
                observedAt,
                cascade,
                options,
            );
        }
        if (cascade.Kind === 'NoMatch') {
            return this.createNewPerson(
                match,
                targetOrgID,
                targetOrgName,
                explicitTargetOrgName,
                explicitTargetOrgDomain,
                targetResolvedFromMatch,
                observedAt,
                options,
            );
        }

        // Acquire the resolved person-ID lock so concurrent syncs matching the same person via
        // disjoint identity channels (e.g. Apollo ID vs Email) serialize cleanly (H1).
        const resolvedPersonLock = `person:${CanonicalRecordKey(cascade.Person.PersonID)}`;
        return this.locks.RunLocked([resolvedPersonLock], () =>
            this.syncExistingPerson(
                cascade.Person,
                cascade.MatchedBy,
                match,
                targetOrgID,
                targetOrgName,
                explicitTargetOrgName,
                explicitTargetOrgDomain,
                targetResolvedFromMatch,
                observedAt,
                options,
            ),
        );
    }

    private async syncMatchedPersonLocked(
        personID: string | number,
        input: PersonSyncInput,
        options?: PersonSyncOptions,
    ): Promise<PersonSyncResult> {
        const match = input.Match;
        const existing = await this.adapter.LoadPersonByID!(personID);
        if (!existing) {
            return buildErrorResult(personID, 'None', `Person '${String(personID)}' not found`);
        }

        const expectedQueryValue =
            input.VerifiedByQueryValue ??
            (input.VerifiedByQueryChannel ? extractChannelValueFromRecord(existing, input.VerifiedByQueryChannel) : null);
        const ownershipOrConflict = await this.validateKnownPersonMatch(
            existing,
            match,
            input.VerifiedByQueryChannel,
            expectedQueryValue,
        );
        if (ownershipOrConflict.Kind === 'NeedsReview') {
            return buildNeedsReviewResult(ownershipOrConflict.CandidateIDs, ownershipOrConflict.Reason);
        }

        const observedAt = input.ObservedAt ?? new Date();
        const resolvedOrg = await this.resolveTargetOrganizationSafe(input);
        if (resolvedOrg.Kind === 'Ambiguous') {
            return buildNeedsReviewResult([existing.PersonID], resolvedOrg.Reason);
        }

        const targetResolvedFromMatch =
            input.TargetOrganizationID == null &&
            !input.TargetOrganizationName?.trim() &&
            !input.TargetOrganizationDomain?.trim() &&
            resolvedOrg.OrganizationID != null;

        return this.syncExistingPerson(
            existing,
            ownershipOrConflict.MatchedBy,
            match,
            resolvedOrg.OrganizationID,
            input.TargetOrganizationName ?? match.Organization?.Name ?? null,
            input.TargetOrganizationName ?? null,
            input.TargetOrganizationDomain ?? null,
            targetResolvedFromMatch,
            observedAt,
            options,
            { VerifiedByQueryChannel: input.VerifiedByQueryChannel, VerifiedByQueryValue: expectedQueryValue },
        );
    }

    private async syncOrganizationLocked(
        organizationID: string | number,
        organization: OrganizationEnrichmentOrganization | null,
        options?: OrganizationSyncOptions,
    ): Promise<OrganizationSyncResult> {
        const observedAt = options?.ObservedAt ?? new Date();
        if (!organization) {
            return this.handleUnmatchedOrganization(organizationID, observedAt, options?.StampEnrichedAtOnNoOp === true);
        }

        const existing = await this.adapter.LoadOrganization!(organizationID);
        if (!existing) {
            return {
                OrganizationID: organizationID,
                Action: 'Failed',
                ChangedFields: [],
                NoOp: true,
                Error: `Organization '${String(organizationID)}' not found`,
            };
        }

        const policy: FieldMergePolicy = options?.FieldMergePolicy ?? 'FillEmptyOnly';
        const preCheck = buildOrganizationPatch(existing, organization, policy);
        if (preCheck.ChangedFields.length === 0 && !options?.StampEnrichedAtOnNoOp) {
            return { OrganizationID: organizationID, Action: 'Unchanged', ChangedFields: [], NoOp: true };
        }

        try {
            const txOutcome = await this.adapter.RunInTransaction(async () => {
                // Re-load and re-evaluate FillEmptyOnly inside the transaction to preserve concurrent manual edits.
                const fresh = await this.adapter.LoadOrganization!(organizationID);
                if (!fresh) {
                    throw new Error(`Organization '${String(organizationID)}' not found inside transaction`);
                }
                const freshDiff = buildOrganizationPatch(fresh, organization, policy);
                if (freshDiff.ChangedFields.length === 0 && !options?.StampEnrichedAtOnNoOp) {
                    return { ChangedFields: [] as string[], Wrote: false };
                }
                freshDiff.Patch.EnrichedAt = observedAt;
                const ok = await this.adapter.UpdateOrganizationFields!(organizationID, freshDiff.Patch);
                if (!ok) {
                    throw new Error(`Failed to update organization '${String(organizationID)}'`);
                }
                return { ChangedFields: freshDiff.ChangedFields, Wrote: true };
            });

            return {
                OrganizationID: organizationID,
                Action: txOutcome.ChangedFields.length > 0 ? 'Updated' : 'Unchanged',
                ChangedFields: txOutcome.ChangedFields,
                NoOp: !txOutcome.Wrote,
            };
        } catch (error) {
            return {
                OrganizationID: organizationID,
                Action: 'Failed',
                ChangedFields: [],
                NoOp: true,
                Error: errorMessage(error),
            };
        }
    }

    // ─── Identity Cascade & Ownership Verification ───────────────────────────

    private async resolveIdentityCascade(match: ApolloPersonMatch): Promise<CascadeOutcome> {
        const byApolloId = await this.matchByApolloPersonID(match);
        if (byApolloId) return byApolloId;

        const byLinkedIn = await this.matchByLinkedInURL(match);
        if (byLinkedIn) return byLinkedIn;

        const byEmail = await this.matchByEmail(match);
        if (byEmail) return byEmail;

        return this.checkNameOnlyCandidates(match);
    }

    private async matchByApolloPersonID(match: ApolloPersonMatch): Promise<CascadeOutcome | null> {
        const apolloId = match.ApolloPersonID?.trim();
        if (!apolloId) return null;

        const hits = DedupeStoredPeople(await this.adapter.FindByApolloPersonID(apolloId));
        if (hits.length === 0) return null;
        if (hits.length > 1) {
            const allIDs = await this.collectAllIdentifierOwners(match, hits.map((h) => h.PersonID));
            return {
                Kind: 'NeedsReview',
                CandidateIDs: allIDs,
                Reason: `Multiple existing records share ApolloPersonID '${apolloId}'`,
                IsNameOnly: false,
            };
        }

        const candidate = hits[0];
        const conflict = await this.verifyPersonAndCrossOrgOwnership(candidate, match);
        if (conflict) return conflict;

        return { Kind: 'Matched', Person: candidate, MatchedBy: 'ApolloPersonID' };
    }

    private async matchByLinkedInURL(match: ApolloPersonMatch): Promise<CascadeOutcome | null> {
        const normalizedLinkedIn = NormalizeLinkedInURL(match.LinkedInURL);
        if (!normalizedLinkedIn) return null;

        const hits = DedupeStoredPeople(await this.adapter.FindByNormalizedLinkedInURL(normalizedLinkedIn));
        if (hits.length === 0) return null;
        if (hits.length > 1) {
            const allIDs = await this.collectAllIdentifierOwners(match, hits.map((h) => h.PersonID));
            return {
                Kind: 'NeedsReview',
                CandidateIDs: allIDs,
                Reason: `Multiple existing records share LinkedIn profile '${normalizedLinkedIn}'`,
                IsNameOnly: false,
            };
        }

        const candidate = hits[0];
        const conflict = await this.verifyPersonAndCrossOrgOwnership(candidate, match);
        if (conflict) return conflict;

        return { Kind: 'Matched', Person: candidate, MatchedBy: 'LinkedInURL' };
    }

    private async matchByEmail(match: ApolloPersonMatch): Promise<CascadeOutcome | null> {
        const normalizedEmail = NormalizeEmail(match.Email);
        if (!normalizedEmail) return null;

        const hits = DedupeStoredPeople(await this.adapter.FindByEmail(normalizedEmail));
        if (hits.length === 0) return null;
        if (hits.length > 1) {
            const allIDs = await this.collectAllIdentifierOwners(match, hits.map((h) => h.PersonID));
            return {
                Kind: 'NeedsReview',
                CandidateIDs: allIDs,
                Reason: `Multiple existing records share email '${normalizedEmail}'`,
                IsNameOnly: false,
            };
        }

        const candidate = hits[0];
        const conflict = await this.verifyPersonAndCrossOrgOwnership(candidate, match);
        if (conflict) return conflict;

        const matchedPrimary = NormalizeEmail(candidate.PrimaryEmail) === normalizedEmail;
        return {
            Kind: 'Matched',
            Person: candidate,
            MatchedBy: matchedPrimary ? 'Email' : 'HistoricalEmail',
        };
    }

    private async checkNameOnlyCandidates(match: ApolloPersonMatch): Promise<CascadeOutcome> {
        const normalizedName = NormalizePersonName(match.FirstName, match.LastName);
        if (!normalizedName) return { Kind: 'NoMatch' };

        const candidates = DedupeStoredPeople(
            await this.adapter.FindByNormalizedName(normalizedName.FirstName, normalizedName.LastName),
        );
        if (candidates.length === 0) return { Kind: 'NoMatch' };

        return {
            Kind: 'NeedsReview',
            CandidateIDs: candidates.map((c) => c.PersonID),
            Reason: `Name-only match for '${match.FirstName ?? ''} ${match.LastName ?? ''}' without shared ApolloPersonID, LinkedIn URL, or Email`,
            IsNameOnly: true,
        };
    }

    private async validateKnownPersonMatch(
        existing: StoredPersonRecord,
        match: ApolloPersonMatch,
        verifiedByQueryChannel: Exclude<PersonMatchChannel, 'None'> | undefined,
        expectedQueryValue: string | null | undefined,
    ): Promise<
        | { Kind: 'Matched'; MatchedBy: PersonMatchChannel }
        | { Kind: 'NeedsReview'; CandidateIDs: (string | number)[]; Reason: string }
    > {
        const conflict = await this.verifyPersonAndCrossOrgOwnership(existing, match);
        if (conflict) {
            return { Kind: 'NeedsReview', CandidateIDs: conflict.CandidateIDs, Reason: conflict.Reason };
        }

        const responseChannel = inferMatchChannel(existing, match);
        if (responseChannel !== 'None') {
            return { Kind: 'Matched', MatchedBy: responseChannel };
        }

        // Only accept a caller-asserted strong query channel if the stored record STILL matches the exact queried identifier (C2).
        if (
            verifiedByQueryChannel &&
            storedRecordMatchesChannelValue(existing, verifiedByQueryChannel, expectedQueryValue)
        ) {
            return { Kind: 'Matched', MatchedBy: verifiedByQueryChannel };
        }

        return {
            Kind: 'NeedsReview',
            CandidateIDs: [existing.PersonID],
            Reason:
                'Incoming match has no shared ApolloPersonID, LinkedIn URL, or Email with the target record; name-only or stale-evidence match held for review',
        };
    }

    /**
     * Checks both direct conflicts on `candidate` (different Apollo ID / LinkedIn / multiple stored
     * Apollo IDs) AND cross-person ownership of every incoming strong identifier across the store.
     */
    private async verifyPersonAndCrossOrgOwnership(
        candidate: StoredPersonRecord,
        match: ApolloPersonMatch,
    ): Promise<Extract<CascadeOutcome, { Kind: 'NeedsReview' }> | null> {
        const directConflict = detectExternalIdentityConflict(candidate, match);
        const otherOwners: (string | number)[] = [];
        const reasons: string[] = directConflict ? [directConflict] : [];

        const apolloId = match.ApolloPersonID?.trim();
        if (apolloId) {
            const owners = DedupeStoredPeople(await this.adapter.FindByApolloPersonID(apolloId)).filter(
                (p) => !RecordKeysEqual(p.PersonID, candidate.PersonID),
            );
            if (owners.length > 0) {
                for (const o of owners) otherOwners.push(o.PersonID);
                reasons.push(`ApolloPersonID '${apolloId}' already belongs to another person`);
            }
        }

        const normLinkedIn = NormalizeLinkedInURL(match.LinkedInURL);
        if (normLinkedIn) {
            const owners = DedupeStoredPeople(await this.adapter.FindByNormalizedLinkedInURL(normLinkedIn)).filter(
                (p) => !RecordKeysEqual(p.PersonID, candidate.PersonID),
            );
            if (owners.length > 0) {
                for (const o of owners) otherOwners.push(o.PersonID);
                reasons.push(`LinkedIn profile '${normLinkedIn}' already belongs to another person`);
            }
        }

        const normEmail = NormalizeEmail(match.Email);
        if (normEmail) {
            const owners = DedupeStoredPeople(await this.adapter.FindByEmail(normEmail)).filter(
                (p) => !RecordKeysEqual(p.PersonID, candidate.PersonID),
            );
            if (owners.length > 0) {
                for (const o of owners) otherOwners.push(o.PersonID);
                reasons.push(`Email '${normEmail}' already belongs to another person`);
            }
        }

        if (reasons.length > 0) {
            return {
                Kind: 'NeedsReview',
                CandidateIDs: dedupeKeys([candidate.PersonID, ...otherOwners]),
                Reason: reasons.join('; '),
                IsNameOnly: false,
            };
        }
        return null;
    }

    /** Collects all distinct PersonIDs owning any strong identifier present on `match` (H4). */
    private async collectAllIdentifierOwners(
        match: ApolloPersonMatch,
        initialIDs: (string | number)[],
    ): Promise<(string | number)[]> {
        const collected: (string | number)[] = [...initialIDs];
        const apolloId = match.ApolloPersonID?.trim();
        if (apolloId) {
            for (const p of await this.adapter.FindByApolloPersonID(apolloId)) collected.push(p.PersonID);
        }
        const normLi = NormalizeLinkedInURL(match.LinkedInURL);
        if (normLi) {
            for (const p of await this.adapter.FindByNormalizedLinkedInURL(normLi)) collected.push(p.PersonID);
        }
        const normEmail = NormalizeEmail(match.Email);
        if (normEmail) {
            for (const p of await this.adapter.FindByEmail(normEmail)) collected.push(p.PersonID);
        }
        return dedupeKeys(collected);
    }

    // ─── Write Paths ─────────────────────────────────────────────────────────

    private async handleNeedsReview(
        match: ApolloPersonMatch,
        targetOrgID: string | number | null,
        targetOrgName: string | null,
        explicitTargetOrgName: string | null,
        explicitTargetOrgDomain: string | null,
        targetResolvedFromMatch: boolean,
        observedAt: Date,
        cascade: Extract<CascadeOutcome, { Kind: 'NeedsReview' }>,
        options?: PersonSyncOptions,
    ): Promise<PersonSyncResult> {
        const policy: AmbiguousMatchPolicy = options?.AmbiguousNamePolicy ?? 'HoldForReview';
        if (!cascade.IsNameOnly || policy === 'HoldForReview') {
            return buildNeedsReviewResult(cascade.CandidateIDs, cascade.Reason);
        }

        const created = await this.createNewPerson(
            match,
            targetOrgID,
            targetOrgName,
            explicitTargetOrgName,
            explicitTargetOrgDomain,
            targetResolvedFromMatch,
            observedAt,
            options,
        );
        if (created.Errors.length > 0) return created;

        return {
            ...created,
            MatchOutcome: 'NeedsReview',
            Action: 'CreatedNeedsReview',
            ReviewCandidatePersonIDs: cascade.CandidateIDs,
            ReviewReason: `${cascade.Reason}; created separate record and flagged for review`,
        };
    }

    private async createNewPerson(
        match: ApolloPersonMatch,
        targetOrgID: string | number | null,
        targetOrgName: string | null,
        explicitTargetOrgName: string | null,
        explicitTargetOrgDomain: string | null,
        targetResolvedFromMatch: boolean,
        observedAt: Date,
        options?: PersonSyncOptions,
    ): Promise<PersonSyncResult> {
        const effectiveDate = ResolveEffectiveMoveDate(match, observedAt, {
            TargetOrgName: explicitTargetOrgName,
            TargetOrgDomain: explicitTargetOrgDomain,
        });
        try {
            const created = await this.adapter.RunInTransaction(async () => {
                // Re-check strong identifiers inside the transaction to prevent concurrent duplicate inserts.
                const recheck = await this.resolveIdentityCascade(match);
                if (recheck.Kind === 'Matched') {
                    return { Kind: 'Existing' as const, Person: recheck.Person, MatchedBy: recheck.MatchedBy };
                }
                if (recheck.Kind === 'NeedsReview' && !recheck.IsNameOnly) {
                    return { Kind: 'Conflict' as const, CandidateIDs: recheck.CandidateIDs, Reason: recheck.Reason };
                }

                const res = await this.adapter.CreatePerson({
                    FirstName: match.FirstName,
                    LastName: match.LastName,
                    Title: match.Title,
                    PrimaryEmail: match.Email,
                    ApolloPersonID: match.ApolloPersonID,
                    LinkedInURL: match.LinkedInURL,
                    TwitterURL: match.TwitterURL,
                    FacebookURL: match.FacebookURL,
                    PhotoURL: match.PhotoURL,
                    OrganizationID: targetOrgID,
                    OrganizationName: targetOrgName,
                    StartDate: targetOrgID != null ? effectiveDate : null,
                    EnrichedAt: observedAt,
                });
                await this.syncHistoriesInTransaction(res.PersonID, match, options);
                return { Kind: 'Created' as const, PersonID: res.PersonID };
            });

            if (created.Kind === 'Conflict') {
                return buildNeedsReviewResult(created.CandidateIDs, created.Reason);
            }
            if (created.Kind === 'Existing') {
                const resolvedPersonLock = `person:${CanonicalRecordKey(created.Person.PersonID)}`;
                return this.locks.RunLocked([resolvedPersonLock], () =>
                    this.syncExistingPerson(
                        created.Person,
                        created.MatchedBy,
                        match,
                        targetOrgID,
                        targetOrgName,
                        explicitTargetOrgName,
                        explicitTargetOrgDomain,
                        targetResolvedFromMatch,
                        observedAt,
                        options,
                    ),
                );
            }

            return {
                MatchOutcome: 'Created',
                Action: 'Created',
                MatchedBy: 'None',
                PersonID: created.PersonID,
                ReviewCandidatePersonIDs: [],
                ReviewReason: null,
                ChangedFields: collectCreatedFieldNames(match, targetOrgID),
                NoOp: false,
                MoveEvent: null,
                TitleChangeEvent: null,
                Errors: [],
            };
        } catch (error) {
            return buildErrorResult(null, 'None', errorMessage(error));
        }
    }

    private async syncExistingPerson(
        existing: StoredPersonRecord,
        matchedBy: PersonMatchChannel,
        match: ApolloPersonMatch,
        targetOrgID: string | number | null,
        targetOrgName: string | null,
        explicitTargetOrgName: string | null,
        explicitTargetOrgDomain: string | null,
        targetResolvedFromMatch: boolean,
        observedAt: Date,
        options?: PersonSyncOptions,
        knownPersonVerification?: { VerifiedByQueryChannel?: Exclude<PersonMatchChannel, 'None'>; VerifiedByQueryValue?: string | null },
    ): Promise<PersonSyncResult> {
        const policy: FieldMergePolicy = options?.PersonFieldMergePolicy ?? 'OverwriteNonEmpty';
        const crossOrgPolicy: CrossOrgMovePolicy = options?.CrossOrgPolicy ?? 'Move';
        const multiActivePolicy: MultipleActiveEmployerPolicy = options?.MultipleActiveEmployerPolicy ?? 'NeedsReview';

        const guardOutcome = evaluateRelationshipPolicies(existing, targetOrgID, crossOrgPolicy, multiActivePolicy);
        if (guardOutcome) return guardOutcome;

        const canUpdateRelationshipTitle = typeof this.adapter.UpdateActiveRelationshipTitle === 'function';
        const plan = buildPersonUpdatePlan(
            existing,
            matchedBy,
            match,
            targetOrgID,
            policy,
            multiActivePolicy,
            canUpdateRelationshipTitle,
            options?.WritableFields,
        );
        const shouldSyncHistory = hasHistoryToSync(this.adapter, match, options);

        if (!plan.HasAnyDataChange && !shouldSyncHistory && !options?.StampEnrichedAtOnNoOp) {
            return {
                MatchOutcome: 'Matched',
                Action: 'Unchanged',
                MatchedBy: matchedBy,
                PersonID: existing.PersonID,
                ReviewCandidatePersonIDs: [],
                ReviewReason: null,
                ChangedFields: [],
                NoOp: true,
                MoveEvent: null,
                TitleChangeEvent: null,
                Errors: [],
            };
        }

        let committedResult: {
            FinalPlan: PersonUpdatePlan;
            FinalExisting: StoredPersonRecord;
            CreatedRelationshipID: string | number | null;
            HistoryChanged: boolean;
            EffectiveDate: Date;
            HeldOutcome?: PersonSyncResult;
        };

        try {
            committedResult = await this.adapter.RunInTransaction(async () => {
                // Re-load fresh state inside the transaction; fail loudly if the record disappeared (H1).
                let fresh: StoredPersonRecord = existing;
                if (this.adapter.LoadPersonByID) {
                    const reloaded = await this.adapter.LoadPersonByID(existing.PersonID);
                    if (!reloaded) {
                        throw new Error(`Person '${String(existing.PersonID)}' not found inside transaction`);
                    }
                    fresh = reloaded;
                }

                // Re-validate positive evidence and cross-org ownership against fresh transactional state (C2/H4).
                if (knownPersonVerification) {
                    const revalidated = await this.validateKnownPersonMatch(
                        fresh,
                        match,
                        knownPersonVerification.VerifiedByQueryChannel,
                        knownPersonVerification.VerifiedByQueryValue,
                    );
                    if (revalidated.Kind === 'NeedsReview') {
                        return {
                            FinalPlan: plan,
                            FinalExisting: fresh,
                            CreatedRelationshipID: null,
                            HistoryChanged: false,
                            EffectiveDate: observedAt,
                            HeldOutcome: buildNeedsReviewResult(revalidated.CandidateIDs, revalidated.Reason),
                        };
                    }
                } else {
                    const freshConflict = await this.verifyPersonAndCrossOrgOwnership(fresh, match);
                    if (freshConflict) {
                        return {
                            FinalPlan: plan,
                            FinalExisting: fresh,
                            CreatedRelationshipID: null,
                            HistoryChanged: false,
                            EffectiveDate: observedAt,
                            HeldOutcome: buildNeedsReviewResult(freshConflict.CandidateIDs, freshConflict.Reason),
                        };
                    }
                }

                const freshGuard = evaluateRelationshipPolicies(fresh, targetOrgID, crossOrgPolicy, multiActivePolicy);
                if (freshGuard) {
                    return {
                        FinalPlan: plan,
                        FinalExisting: fresh,
                        CreatedRelationshipID: null,
                        HistoryChanged: false,
                        EffectiveDate: observedAt,
                        HeldOutcome: freshGuard,
                    };
                }

                const freshPlan = buildPersonUpdatePlan(
                    fresh,
                    matchedBy,
                    match,
                    targetOrgID,
                    policy,
                    multiActivePolicy,
                    canUpdateRelationshipTitle,
                    options?.WritableFields,
                );
                const minValidDate = latestStartDateOf(freshPlan.ActiveAtOtherOrgs);
                const effectiveDate = ResolveEffectiveMoveDate(match, observedAt, {
                    TargetOrgName: explicitTargetOrgName,
                    TargetOrgDomain: explicitTargetOrgDomain,
                    MinValidDate: minValidDate,
                });

                if (!freshPlan.HasAnyDataChange && !shouldSyncHistory && !options?.StampEnrichedAtOnNoOp) {
                    return {
                        FinalPlan: freshPlan,
                        FinalExisting: fresh,
                        CreatedRelationshipID: null,
                        HistoryChanged: false,
                        EffectiveDate: effectiveDate,
                    };
                }

                const txRes = await this.executeExistingPersonWrites(
                    fresh,
                    match,
                    targetOrgID,
                    targetOrgName,
                    freshPlan,
                    effectiveDate,
                    observedAt,
                    options,
                );
                return {
                    FinalPlan: freshPlan,
                    FinalExisting: fresh,
                    CreatedRelationshipID: txRes.CreatedRelationshipID,
                    HistoryChanged: txRes.HistoryChanged,
                    EffectiveDate: effectiveDate,
                };
            });
        } catch (error) {
            return buildErrorResult(existing.PersonID, matchedBy, errorMessage(error));
        }

        if (committedResult.HeldOutcome) {
            return committedResult.HeldOutcome;
        }

        const finalPlan = committedResult.FinalPlan;
        const moveEvent = finalPlan.IsMove
            ? buildMoveEvent(
                  committedResult.FinalExisting,
                  matchedBy,
                  finalPlan,
                  targetOrgID,
                  targetOrgName,
                  committedResult.CreatedRelationshipID,
                  committedResult.EffectiveDate,
              )
            : null;
        const titleChangeEvent = !finalPlan.IsMove
            ? buildTitleChangeEvent({
                  Existing: committedResult.FinalExisting,
                  MatchedBy: matchedBy,
                  Match: match,
                  Plan: finalPlan,
                  TargetOrgName: targetOrgName,
                  ExplicitTargetOrgName: explicitTargetOrgName,
                  ExplicitTargetOrgDomain: explicitTargetOrgDomain,
                  TargetResolvedFromMatch: targetResolvedFromMatch,
                  Policy: policy,
                  CanUpdateRelationshipTitle: canUpdateRelationshipTitle,
                  ObservedAt: observedAt,
              })
            : null;

        // Notify OnMove / OnTitleChange AFTER commit and outside the persistence error handler so callback errors never mask committed persistence.
        let notificationError: string | null = null;
        if (moveEvent && options?.OnMove) {
            try {
                await options.OnMove(moveEvent);
            } catch (error) {
                notificationError = errorMessage(error);
            }
        }
        if (titleChangeEvent && options?.OnTitleChange) {
            try {
                await options.OnTitleChange(titleChangeEvent);
            } catch (error) {
                const titleErr = errorMessage(error);
                notificationError = notificationError ? `${notificationError}; ${titleErr}` : titleErr;
            }
        }

        const changedFields = [...finalPlan.ChangedFields];
        if (committedResult.HistoryChanged && !changedFields.includes('History')) {
            changedFields.push('History');
        }
        const didWrite =
            finalPlan.HasAnyDataChange ||
            committedResult.HistoryChanged ||
            options?.StampEnrichedAtOnNoOp === true;

        return {
            MatchOutcome: 'Matched',
            Action: classifyUpdateAction(finalPlan, committedResult.HistoryChanged),
            MatchedBy: matchedBy,
            PersonID: existing.PersonID,
            ReviewCandidatePersonIDs: [],
            ReviewReason: null,
            ChangedFields: changedFields,
            NoOp: !didWrite,
            MoveEvent: moveEvent,
            TitleChangeEvent: titleChangeEvent,
            NotificationError: notificationError,
            Errors: [],
        };
    }

    private async executeExistingPersonWrites(
        existing: StoredPersonRecord,
        match: ApolloPersonMatch,
        targetOrgID: string | number | null,
        targetOrgName: string | null,
        plan: PersonUpdatePlan,
        effectiveDate: Date,
        observedAt: Date,
        options?: PersonSyncOptions,
    ): Promise<{ CreatedRelationshipID: string | number | null; HistoryChanged: boolean }> {
        const shouldUpdateScalar =
            Object.keys(plan.ScalarPatch).length > 0 ||
            plan.HasAnyDataChange ||
            options?.StampEnrichedAtOnNoOp === true;
        if (shouldUpdateScalar) {
            const patch: PersonFieldPatch = { ...plan.ScalarPatch, EnrichedAt: observedAt };
            const ok = await this.adapter.UpdatePersonFields(existing.PersonID, patch);
            if (!ok) throw new Error(`Failed to update person '${String(existing.PersonID)}'`);
        }

        if (plan.ShouldRotateEmail && plan.NewEmail) {
            const rotated = await this.adapter.RotatePrimaryEmail({
                PersonID: existing.PersonID,
                PreviousEmail: existing.PrimaryEmail,
                NewEmail: plan.NewEmail,
                RecordedAt: observedAt,
            });
            if (!rotated) throw new Error(`Failed to rotate primary email for person '${String(existing.PersonID)}'`);
        }

        let createdRelationshipID: string | number | null = null;
        if (plan.IsMove && targetOrgID != null) {
            const ended = await this.adapter.EndEmploymentRelationships({
                PersonID: existing.PersonID,
                RelationshipIDs: plan.ActiveAtOtherOrgs.map((r) => r.RelationshipID),
                EndDate: effectiveDate,
                NewOrganizationID: targetOrgID,
            });
            if (!ended) throw new Error(`Failed to end prior employment relationships for person '${String(existing.PersonID)}'`);

            createdRelationshipID = await this.adapter.CreateEmploymentRelationship({
                PersonID: existing.PersonID,
                OrganizationID: targetOrgID,
                OrganizationName: targetOrgName,
                Title: plan.NextTitle ?? match.Title ?? existing.Title,
                StartDate: effectiveDate,
            });
        } else {
            if (plan.ShouldEndOtherActiveAtSameTime && plan.ActiveAtOtherOrgs.length > 0) {
                const ended = await this.adapter.EndEmploymentRelationships({
                    PersonID: existing.PersonID,
                    RelationshipIDs: plan.ActiveAtOtherOrgs.map((r) => r.RelationshipID),
                    EndDate: effectiveDate,
                    NewOrganizationID: targetOrgID,
                });
                if (!ended) throw new Error(`Failed to end competing active relationships for person '${String(existing.PersonID)}'`);
            }
            if (plan.ShouldCreateRelationship && targetOrgID != null) {
                createdRelationshipID = await this.adapter.CreateEmploymentRelationship({
                    PersonID: existing.PersonID,
                    OrganizationID: targetOrgID,
                    OrganizationName: targetOrgName,
                    Title: plan.NextTitle ?? match.Title ?? existing.Title,
                    StartDate: effectiveDate,
                });
            } else if (plan.ShouldUpdateRelationshipTitle && plan.ActiveAtTargetOrg && this.adapter.UpdateActiveRelationshipTitle) {
                const updated = await this.adapter.UpdateActiveRelationshipTitle(
                    plan.ActiveAtTargetOrg.RelationshipID,
                    plan.NextTitle,
                );
                if (!updated) {
                    throw new Error(`Failed to update relationship title for person '${String(existing.PersonID)}'`);
                }
            }
        }

        const historyChanged = await this.syncHistoriesInTransaction(existing.PersonID, match, options);
        return { CreatedRelationshipID: createdRelationshipID, HistoryChanged: historyChanged };
    }

    private async syncHistoriesInTransaction(
        personID: string | number,
        match: ApolloPersonMatch,
        options?: PersonSyncOptions,
    ): Promise<boolean> {
        let changed = false;
        if (options?.SyncEmploymentHistory !== false && this.adapter.SyncEmploymentHistory && match.Employment.length > 0) {
            const res = normalizeHistoryResult(await this.adapter.SyncEmploymentHistory(personID, match.Employment));
            if (!res.Success) throw new Error(`Failed to sync employment history for person '${String(personID)}'`);
            changed = changed || res.Changed;
        }
        if (options?.SyncEducationHistory !== false && this.adapter.SyncEducationHistory && match.Education.length > 0) {
            const res = normalizeHistoryResult(await this.adapter.SyncEducationHistory(personID, match.Education));
            if (!res.Success) throw new Error(`Failed to sync education history for person '${String(personID)}'`);
            changed = changed || res.Changed;
        }
        return changed;
    }

    private async handleUnmatchedOrganization(
        organizationID: string | number,
        observedAt: Date,
        stampOnNoOp: boolean,
    ): Promise<OrganizationSyncResult> {
        if (!stampOnNoOp) {
            return { OrganizationID: organizationID, Action: 'NotMatched', ChangedFields: [], NoOp: true };
        }
        try {
            await this.adapter.RunInTransaction(async () => {
                const ok = await this.adapter.UpdateOrganizationFields!(organizationID, { EnrichedAt: observedAt });
                if (!ok) throw new Error(`Failed to stamp EnrichedAt on organization '${String(organizationID)}'`);
            });
            return { OrganizationID: organizationID, Action: 'NotMatched', ChangedFields: [], NoOp: false };
        } catch (error) {
            return {
                OrganizationID: organizationID,
                Action: 'Failed',
                ChangedFields: [],
                NoOp: true,
                Error: errorMessage(error),
            };
        }
    }

    private async resolveTargetOrganizationSafe(
        input: PersonSyncInput,
    ): Promise<
        | { Kind: 'Resolved'; OrganizationID: string | number | null }
        | { Kind: 'Ambiguous'; CandidateIDs: (string | number)[]; Reason: string }
    > {
        // When the adapter has no organization affiliation column/table, do not plan relationships (H11).
        if (this.adapter.SupportsOrganizationAffiliation === false) {
            return { Kind: 'Resolved', OrganizationID: null };
        }
        if (input.TargetOrganizationID !== undefined && input.TargetOrganizationID !== null) {
            return { Kind: 'Resolved', OrganizationID: input.TargetOrganizationID };
        }
        const orgDescriptor = {
            ApolloOrganizationID: input.Match.Organization?.ApolloOrganizationID ?? null,
            Name: input.TargetOrganizationName ?? input.Match.Organization?.Name ?? null,
            Domain: input.TargetOrganizationDomain ?? input.Match.Organization?.Domain ?? null,
        };
        if (!orgDescriptor.ApolloOrganizationID && !orgDescriptor.Name && !orgDescriptor.Domain) {
            return { Kind: 'Resolved', OrganizationID: null };
        }
        if (!this.adapter.ResolveOrganizationID) {
            return { Kind: 'Resolved', OrganizationID: null };
        }
        try {
            const resolved = await this.adapter.ResolveOrganizationID(orgDescriptor);
            return { Kind: 'Resolved', OrganizationID: resolved };
        } catch (error) {
            if (error instanceof AmbiguousOrganizationError) {
                return { Kind: 'Ambiguous', CandidateIDs: error.CandidateOrganizationIDs, Reason: error.message };
            }
            throw error;
        }
    }
}

// ─── Pure Planning & Helper Functions ────────────────────────────────────────

function validatePersonSyncOptions(options?: PersonSyncOptions): void {
    if (!options) return;
    if (options.PersonFieldMergePolicy !== undefined) {
        ValidateFieldMergePolicy(options.PersonFieldMergePolicy, 'PersonSyncOptions.PersonFieldMergePolicy');
    }
    if (options.AmbiguousNamePolicy !== undefined) {
        ValidateAmbiguousMatchPolicy(options.AmbiguousNamePolicy, 'PersonSyncOptions.AmbiguousNamePolicy');
    }
    if (options.CrossOrgPolicy !== undefined) {
        ValidateCrossOrgMovePolicy(options.CrossOrgPolicy, 'PersonSyncOptions.CrossOrgPolicy');
    }
    if (options.MultipleActiveEmployerPolicy !== undefined) {
        ValidateMultipleActiveEmployerPolicy(
            options.MultipleActiveEmployerPolicy,
            'PersonSyncOptions.MultipleActiveEmployerPolicy',
        );
    }
}

function collectMatchLockKeys(match: ApolloPersonMatch): string[] {
    const keys: string[] = [];
    if (match.ApolloPersonID?.trim()) keys.push(`apollo:${match.ApolloPersonID.trim()}`);
    const li = NormalizeLinkedInURL(match.LinkedInURL);
    if (li) keys.push(`li:${li}`);
    const email = NormalizeEmail(match.Email);
    if (email) keys.push(`email:${email}`);
    const name = NormalizePersonName(match.FirstName, match.LastName);
    if (name) keys.push(`name:${name.FirstName}|${name.LastName}`);
    return keys;
}

function evaluateRelationshipPolicies(
    existing: StoredPersonRecord,
    targetOrgID: string | number | null,
    crossOrgPolicy: CrossOrgMovePolicy,
    multiActivePolicy: MultipleActiveEmployerPolicy,
): PersonSyncResult | null {
    if (targetOrgID == null) return null;

    const activeAtTarget = existing.ActiveRelationships.find((r) => RecordKeysEqual(r.OrganizationID, targetOrgID)) ?? null;
    const activeAtOther = existing.ActiveRelationships.filter((r) => !RecordKeysEqual(r.OrganizationID, targetOrgID));

    if (!activeAtTarget && activeAtOther.length > 0) {
        if (crossOrgPolicy === 'Skip') {
            return {
                MatchOutcome: 'Skipped',
                Action: 'Skipped',
                MatchedBy: 'None',
                PersonID: existing.PersonID,
                ReviewCandidatePersonIDs: [],
                ReviewReason: 'Existing person belongs to a different organization and CrossOrgPolicy is Skip',
                ChangedFields: [],
                NoOp: true,
                MoveEvent: null,
                TitleChangeEvent: null,
                Errors: [],
            };
        }
        if (crossOrgPolicy === 'HoldForReview') {
            return buildNeedsReviewResult(
                [existing.PersonID],
                'Existing person belongs to a different organization and CrossOrgPolicy is HoldForReview',
            );
        }
    }

    if (activeAtTarget && activeAtOther.length > 0 && multiActivePolicy === 'NeedsReview') {
        return buildNeedsReviewResult(
            [existing.PersonID],
            `Person '${String(existing.PersonID)}' holds multiple concurrent active employment relationships; manual review required`,
        );
    }

    return null;
}

function detectExternalIdentityConflict(existing: StoredPersonRecord, match: ApolloPersonMatch): string | null {
    if (existing.ConflictingApolloPersonIDs && existing.ConflictingApolloPersonIDs.length > 1) {
        return `Existing person holds multiple conflicting ApolloPersonIDs: ${existing.ConflictingApolloPersonIDs.join(', ')}`;
    }
    const existingApolloId = existing.ApolloPersonID?.trim() || null;
    const incomingApolloId = match.ApolloPersonID?.trim() || null;
    if (existingApolloId && incomingApolloId && existingApolloId !== incomingApolloId) {
        return `Conflicting ApolloPersonID: existing record holds '${existingApolloId}', incoming match has '${incomingApolloId}'`;
    }

    const existingLinkedIn = NormalizeLinkedInURL(existing.LinkedInURL);
    const incomingLinkedIn = NormalizeLinkedInURL(match.LinkedInURL);
    if (existingLinkedIn && incomingLinkedIn && existingLinkedIn !== incomingLinkedIn) {
        return `Conflicting LinkedIn URL: existing record holds '${existingLinkedIn}', incoming match has '${incomingLinkedIn}'`;
    }
    return null;
}

function inferMatchChannel(existing: StoredPersonRecord, match: ApolloPersonMatch): PersonMatchChannel {
    if (existing.ApolloPersonID && match.ApolloPersonID && existing.ApolloPersonID.trim() === match.ApolloPersonID.trim()) {
        return 'ApolloPersonID';
    }
    const existingLi = NormalizeLinkedInURL(existing.LinkedInURL);
    const incomingLi = NormalizeLinkedInURL(match.LinkedInURL);
    if (existingLi && incomingLi && existingLi === incomingLi) {
        return 'LinkedInURL';
    }
    const incomingEmail = NormalizeEmail(match.Email);
    if (incomingEmail && NormalizeEmail(existing.PrimaryEmail) === incomingEmail) {
        return 'Email';
    }
    if (incomingEmail && existing.HistoricalEmails.some((e) => NormalizeEmail(e) === incomingEmail)) {
        return 'HistoricalEmail';
    }
    return 'None';
}

function extractChannelValueFromRecord(
    record: StoredPersonRecord,
    channel: Exclude<PersonMatchChannel, 'None'>,
): string | null {
    if (channel === 'ApolloPersonID') return record.ApolloPersonID?.trim() || null;
    if (channel === 'LinkedInURL') return NormalizeLinkedInURL(record.LinkedInURL);
    if (channel === 'Email') return NormalizeEmail(record.PrimaryEmail);
    return record.HistoricalEmails.length > 0 ? NormalizeEmail(record.HistoricalEmails[0]) : null;
}

function storedRecordMatchesChannelValue(
    existing: StoredPersonRecord,
    channel: Exclude<PersonMatchChannel, 'None'>,
    expectedValue: string | null | undefined,
): boolean {
    if (!expectedValue) return false;
    if (channel === 'ApolloPersonID') {
        return !!existing.ApolloPersonID?.trim() && existing.ApolloPersonID.trim() === expectedValue.trim();
    }
    if (channel === 'LinkedInURL') {
        const expectedLi = NormalizeLinkedInURL(expectedValue);
        const existingLi = NormalizeLinkedInURL(existing.LinkedInURL);
        return expectedLi !== null && existingLi !== null && existingLi === expectedLi;
    }
    const expectedEmail = NormalizeEmail(expectedValue);
    if (!expectedEmail) return false;
    if (channel === 'Email') {
        return NormalizeEmail(existing.PrimaryEmail) === expectedEmail;
    }
    return existing.HistoricalEmails.some((e) => NormalizeEmail(e) === expectedEmail);
}

function buildPersonUpdatePlan(
    existing: StoredPersonRecord,
    matchedBy: PersonMatchChannel,
    match: ApolloPersonMatch,
    targetOrgID: string | number | null,
    policy: FieldMergePolicy,
    multiActivePolicy: MultipleActiveEmployerPolicy,
    canUpdateRelationshipTitle: boolean,
    writableFields?: ReadonlyArray<Exclude<keyof PersonFieldPatch, 'EnrichedAt'>>,
): PersonUpdatePlan {
    const activeAtTargetOrg = targetOrgID != null
        ? existing.ActiveRelationships.find((r) => RecordKeysEqual(r.OrganizationID, targetOrgID)) ?? null
        : null;
    const activeAtOtherOrgs = targetOrgID != null
        ? existing.ActiveRelationships.filter((r) => !RecordKeysEqual(r.OrganizationID, targetOrgID))
        : [];
    const isMove = targetOrgID != null && !activeAtTargetOrg && activeAtOtherOrgs.length > 0;
    const shouldCreateRelationship = targetOrgID != null && !activeAtTargetOrg && activeAtOtherOrgs.length === 0;
    const shouldEndOtherActiveAtSameTime =
        activeAtTargetOrg !== null && activeAtOtherOrgs.length > 0 && multiActivePolicy === 'EndOtherActive';

    const allow = (field: Exclude<keyof PersonFieldPatch, 'EnrichedAt'>): boolean =>
        !writableFields || writableFields.includes(field);

    const scalarPatch: PersonFieldPatch = {};
    const changedFields: string[] = [];

    if (allow('FirstName')) applyScalarMerge(scalarPatch, changedFields, 'FirstName', existing.FirstName, match.FirstName, policy);
    if (allow('LastName')) applyScalarMerge(scalarPatch, changedFields, 'LastName', existing.LastName, match.LastName, policy);
    if (allow('Title')) applyScalarMerge(scalarPatch, changedFields, 'Title', existing.Title, match.Title, isMove ? 'OverwriteNonEmpty' : policy);
    if (allow('ApolloPersonID') && existing.ApolloPersonID !== undefined) {
        applyScalarMerge(scalarPatch, changedFields, 'ApolloPersonID', existing.ApolloPersonID, match.ApolloPersonID, 'FillEmptyOnly');
    }
    if (allow('LinkedInURL') && existing.LinkedInURL !== undefined) {
        applyScalarMerge(scalarPatch, changedFields, 'LinkedInURL', existing.LinkedInURL, match.LinkedInURL, policy, NormalizeLinkedInURL);
    }
    if (allow('TwitterURL') && existing.TwitterURL !== undefined) {
        applyScalarMerge(scalarPatch, changedFields, 'TwitterURL', existing.TwitterURL, match.TwitterURL, policy);
    }
    if (allow('FacebookURL') && existing.FacebookURL !== undefined) {
        applyScalarMerge(scalarPatch, changedFields, 'FacebookURL', existing.FacebookURL, match.FacebookURL, policy);
    }
    if (allow('PhotoURL') && existing.PhotoURL !== undefined) {
        applyScalarMerge(scalarPatch, changedFields, 'PhotoURL', existing.PhotoURL, match.PhotoURL, policy);
    }

    // Never modify or clear scalar AccountName while an active Organization FK remains unresolved (H12).
    const hasUnresolvedOrgFK = existing.ActiveRelationships.length > 0 && targetOrgID === null;
    if (allow('AccountName') && existing.AccountName !== undefined && !hasUnresolvedOrgFK) {
        applyScalarMerge(
            scalarPatch,
            changedFields,
            'AccountName',
            existing.AccountName,
            match.Organization?.Name ?? null,
            isMove ? 'OverwriteNonEmpty' : policy,
        );
    }

    // Email rotation:
    // - Never demote a newer work email back to a historical email when NOT moving orgs (M2).
    // - Reconcile missing primary email in ContactMethod history without overwriting a curated scalar email under FillEmptyOnly (H14).
    const existingEmailNorm = NormalizeEmail(existing.PrimaryEmail);
    const incomingEmailNorm = NormalizeEmail(match.Email);
    const isHistoricalOnlyReplay =
        !isMove &&
        incomingEmailNorm !== null &&
        existingEmailNorm !== null &&
        incomingEmailNorm !== existingEmailNorm &&
        (matchedBy === 'HistoricalEmail' || existing.HistoricalEmails.some((e) => NormalizeEmail(e) === incomingEmailNorm));
    const emailDiffers = incomingEmailNorm !== null && incomingEmailNorm !== existingEmailNorm && !isHistoricalOnlyReplay;
    const shouldChangePrimaryEmail = emailDiffers && (isMove || policy !== 'FillEmptyOnly' || existingEmailNorm === null);
    const needsHistoryReconcile =
        existing.PrimaryEmailInHistory === false && (shouldChangePrimaryEmail ? incomingEmailNorm !== null : existingEmailNorm !== null);
    const shouldRotateEmail = shouldChangePrimaryEmail || needsHistoryReconcile;
    const newEmailToApply = shouldChangePrimaryEmail ? match.Email : existing.PrimaryEmail;
    if (shouldRotateEmail && newEmailToApply) {
        changedFields.push('PrimaryEmail');
    }

    const incomingNonBlankTitle = nonBlankTitle(match.Title);
    const nextTitle = nonBlankTitle(scalarPatch.Title) ?? incomingNonBlankTitle ?? nonBlankTitle(existing.Title);
    const shouldUpdateRelationshipTitle =
        canUpdateRelationshipTitle &&
        incomingNonBlankTitle !== null &&
        !isMove &&
        !shouldCreateRelationship &&
        activeAtTargetOrg !== null &&
        nextTitle !== null &&
        NormalizeTitle(activeAtTargetOrg.Title) !== NormalizeTitle(nextTitle) &&
        (policy !== 'FillEmptyOnly' || !activeAtTargetOrg.Title);

    if (isMove) changedFields.push('OrganizationMove');
    else if (shouldCreateRelationship) changedFields.push('ActiveRelationship');
    else {
        if (shouldEndOtherActiveAtSameTime) changedFields.push('EndCompetingRelationships');
        if (shouldUpdateRelationshipTitle) changedFields.push('RelationshipTitle');
    }

    return {
        ScalarPatch: scalarPatch,
        ChangedFields: changedFields,
        ShouldRotateEmail: shouldRotateEmail && !!newEmailToApply,
        NewEmail: shouldRotateEmail ? newEmailToApply : null,
        IsMove: isMove,
        ActiveAtOtherOrgs: activeAtOtherOrgs,
        ActiveAtTargetOrg: activeAtTargetOrg,
        ShouldEndOtherActiveAtSameTime: shouldEndOtherActiveAtSameTime,
        ShouldCreateRelationship: shouldCreateRelationship,
        ShouldUpdateRelationshipTitle: shouldUpdateRelationshipTitle,
        NextTitle: nextTitle,
        HasAnyDataChange: changedFields.length > 0,
    };
}

function applyScalarMerge<K extends keyof PersonFieldPatch>(
    patch: PersonFieldPatch,
    changedFields: string[],
    field: K,
    currentValue: unknown,
    incomingValue: unknown,
    policy: FieldMergePolicy,
    normalizer?: (value: string) => string | null,
): void {
    const decision = MergeFieldValue(currentValue, incomingValue, policy, normalizer);
    if (decision.Changed) {
        patch[field] = decision.NextValue as PersonFieldPatch[K];
        changedFields.push(String(field));
    }
}

type OrganizationStringField = Exclude<keyof OrganizationFieldPatch, 'EnrichedAt'>;

function buildOrganizationPatch(
    existing: StoredOrganizationRecord,
    organization: OrganizationEnrichmentOrganization,
    policy: FieldMergePolicy,
): { Patch: OrganizationFieldPatch; ChangedFields: string[] } {
    const patch: OrganizationFieldPatch = {};
    const changedFields: string[] = [];

    const pairs: [OrganizationStringField, string | null | undefined, string | null | undefined][] = [
        ['Address', existing.Address, organization.street_address],
        ['City', existing.City, organization.city],
        ['StateProvince', existing.StateProvince, organization.state],
        ['PostalCode', existing.PostalCode, organization.postal_code],
        ['Description', existing.Description, organization.short_description],
        ['PhoneNumber', existing.PhoneNumber, organization.phone],
        ['Country', existing.Country, organization.country],
        ['LinkedInURL', existing.LinkedInURL, organization.linkedin_url],
        ['LogoURL', existing.LogoURL, organization.logo_url],
        ['FacebookURL', existing.FacebookURL, organization.facebook_url],
        ['TwitterURL', existing.TwitterURL, organization.twitter_url],
    ];

    for (const [field, currentValue, incomingValue] of pairs) {
        // Skip fields that are unmapped/unsupported by the store adapter (`undefined`).
        if (currentValue === undefined) continue;
        const decision = MergeFieldValue(currentValue, incomingValue ?? null, policy);
        if (decision.Changed) {
            patch[field] = (decision.NextValue ?? null) as string | null;
            changedFields.push(field);
        }
    }

    return { Patch: patch, ChangedFields: changedFields };
}

function latestStartDateOf(rels: StoredEmploymentRelationship[]): Date | null {
    let latest: Date | null = null;
    for (const rel of rels) {
        if (rel.StartDate && (!latest || rel.StartDate.getTime() > latest.getTime())) {
            latest = rel.StartDate;
        }
    }
    return latest;
}

function dedupeKeys(keys: (string | number)[]): (string | number)[] {
    const seen = new Set<string>();
    const out: (string | number)[] = [];
    for (const key of keys) {
        const canonical = CanonicalRecordKey(key);
        if (!seen.has(canonical)) {
            seen.add(canonical);
            out.push(key);
        }
    }
    return out;
}

function buildMoveEvent(
    existing: StoredPersonRecord,
    matchedBy: PersonMatchChannel,
    plan: PersonUpdatePlan,
    targetOrgID: string | number | null,
    targetOrgName: string | null,
    createdRelationshipID: string | number | null,
    effectiveDate: Date,
): PersonMoveEvent {
    const primaryPrior = plan.ActiveAtOtherOrgs[0];
    return {
        PersonID: existing.PersonID,
        PreviousOrganizationID: primaryPrior?.OrganizationID ?? null,
        PreviousOrganizationName: primaryPrior?.OrganizationName ?? null,
        NewOrganizationID: targetOrgID,
        NewOrganizationName: targetOrgName,
        PreviousTitle: primaryPrior?.Title ?? existing.Title,
        NewTitle: plan.NextTitle,
        PreviousEmail: existing.PrimaryEmail,
        NewEmail: plan.ShouldRotateEmail ? plan.NewEmail : existing.PrimaryEmail,
        EmailChanged: plan.ShouldRotateEmail && NormalizeEmail(existing.PrimaryEmail) !== NormalizeEmail(plan.NewEmail),
        EndedRelationshipIDs: plan.ActiveAtOtherOrgs.map((r) => r.RelationshipID),
        CreatedRelationshipID: createdRelationshipID,
        EffectiveDate: effectiveDate,
        MatchedBy: matchedBy,
    };
}

function nonBlankTitle(value: string | null | undefined): string | null {
    return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

interface TitleChangeEventContext {
    Existing: StoredPersonRecord;
    MatchedBy: PersonMatchChannel;
    Match: ApolloPersonMatch;
    Plan: PersonUpdatePlan;
    TargetOrgName: string | null;
    ExplicitTargetOrgName: string | null;
    ExplicitTargetOrgDomain: string | null;
    TargetResolvedFromMatch: boolean;
    Policy: FieldMergePolicy;
    CanUpdateRelationshipTitle: boolean;
    ObservedAt: Date;
}

interface TitleDateMatchContext {
    Match: ApolloPersonMatch;
    NewTitle: string;
    ObservedAt: Date;
    ExplicitTargetOrgName: string | null;
    ExplicitTargetOrgDomain: string | null;
    StoredOrgName: string | null;
    StoredOrgDomain: string | null;
    TargetResolvedFromMatch: boolean;
}

/**
 * Resolves the effective date for a same-organization title change / promotion.
 * Uses the `StartDate` of a current Apollo employment entry matching `NewTitle` and the target employer:
 * - Domain comparison (explicit or stored vs response) takes precedence over name punctuation differences.
 * - When the target org was resolved directly from `Match.Organization` (no caller org hints), trusts the
 *   response organization's `ApolloOrganizationID` even when the stored local org name varies (e.g. "Acme, Inc." vs "Acme").
 * - Falls back to `ObservedAt` when employer alignment cannot be confirmed.
 */
function resolveEffectiveTitleChangeDate(ctx: TitleDateMatchContext): Date {
    const normalizedNewTitle = NormalizeTitle(ctx.NewTitle);
    if (!normalizedNewTitle) return ctx.ObservedAt;

    const explicitName = ctx.ExplicitTargetOrgName?.trim().toLowerCase() || null;
    const explicitDomain = ctx.ExplicitTargetOrgDomain?.trim().toLowerCase() || null;
    const storedName = ctx.StoredOrgName?.trim().toLowerCase() || null;
    const storedDomain = ctx.StoredOrgDomain?.trim().toLowerCase() || null;
    const responseName = ctx.Match.Organization?.Name?.trim().toLowerCase() || null;
    const responseDomain = ctx.Match.Organization?.Domain?.trim().toLowerCase() || null;
    const responseApolloOrgID = ctx.Match.Organization?.ApolloOrganizationID?.trim() || null;

    const targetDomain = explicitDomain ?? storedDomain;
    const targetName = explicitName ?? storedName;

    let responseMatchesTarget: boolean;
    if (ctx.TargetResolvedFromMatch) {
        responseMatchesTarget = true;
    } else if (targetDomain !== null && responseDomain !== null) {
        responseMatchesTarget = targetDomain === responseDomain;
    } else if (explicitName !== null && responseName !== null) {
        responseMatchesTarget = explicitName === responseName;
    } else if (storedName !== null && responseName !== null) {
        responseMatchesTarget = storedName === responseName;
    } else {
        responseMatchesTarget = false;
    }

    const acceptedNames = new Set<string>();
    if (targetName) acceptedNames.add(targetName);
    if (responseMatchesTarget && responseName) acceptedNames.add(responseName);

    const acceptedDomains = new Set<string>();
    if (targetDomain) acceptedDomains.add(targetDomain);
    if (responseMatchesTarget && responseDomain) acceptedDomains.add(responseDomain);

    const allowResponseOrgIdMatch = responseMatchesTarget && responseApolloOrgID !== null;

    let latestMatchingStart: Date | null = null;
    for (const entry of ctx.Match.Employment) {
        if (!entry.IsCurrent || !entry.StartDate) continue;
        if (NormalizeTitle(entry.Title) !== normalizedNewTitle) continue;

        const entryOrgName = entry.OrganizationName?.trim().toLowerCase() || null;
        const entryOrgDomain = entry.OrganizationDomain?.trim().toLowerCase() || null;
        const entryApolloOrgID = entry.ApolloOrganizationID?.trim() || null;
        const orgMatches =
            (entryOrgDomain !== null && acceptedDomains.has(entryOrgDomain)) ||
            (entryOrgName !== null && acceptedNames.has(entryOrgName)) ||
            (allowResponseOrgIdMatch && entryApolloOrgID !== null && entryApolloOrgID === responseApolloOrgID);
        if (!orgMatches) continue;

        const parsedStart = new Date(entry.StartDate);
        if (Number.isNaN(parsedStart.getTime())) continue;
        if (!latestMatchingStart || parsedStart.getTime() > latestMatchingStart.getTime()) {
            latestMatchingStart = parsedStart;
        }
    }

    return latestMatchingStart ?? ctx.ObservedAt;
}

/** Computes the effective committed before/after title transition, or null when no genuine promotion/change occurred. */
function resolveCommittedTitleTransition(
    existing: StoredPersonRecord,
    activeRel: StoredEmploymentRelationship,
    plan: PersonUpdatePlan,
    policy: FieldMergePolicy,
    canUpdateRelationshipTitle: boolean,
): { PreviousTitle: string | null; NewTitle: string } | null {
    const existingPersonTitle = nonBlankTitle(existing.Title);
    const existingRelTitle = nonBlankTitle(activeRel.Title);

    // Under FillEmptyOnly, filling one blank title column while a curated non-empty title already exists on the
    // companion column (Person.Title vs ActiveRelationship.Title) is a backfill, never a title promotion.
    if (policy === 'FillEmptyOnly' && (existingPersonTitle !== null || existingRelTitle !== null)) {
        return null;
    }

    const committedPersonTitle = plan.ChangedFields.includes('Title')
        ? nonBlankTitle(plan.ScalarPatch.Title)
        : existingPersonTitle;

    let previousTitle: string | null;
    let newTitle: string | null;
    if (canUpdateRelationshipTitle) {
        previousTitle = existingRelTitle ?? existingPersonTitle;
        const committedRelTitle = plan.ShouldUpdateRelationshipTitle ? nonBlankTitle(plan.NextTitle) : existingRelTitle;
        newTitle = committedRelTitle ?? committedPersonTitle;
    } else {
        previousTitle = existingPersonTitle ?? existingRelTitle;
        newTitle = committedPersonTitle;
    }

    if (newTitle === null || NormalizeTitle(previousTitle) === NormalizeTitle(newTitle)) {
        return null;
    }
    return { PreviousTitle: previousTitle, NewTitle: newTitle };
}

function buildTitleChangeEvent(ctx: TitleChangeEventContext): PersonTitleChangeEvent | null {
    const { Existing, MatchedBy, Match, Plan, TargetOrgName, ExplicitTargetOrgName, ExplicitTargetOrgDomain, Policy, CanUpdateRelationshipTitle, ObservedAt } = ctx;

    // Require an incoming non-blank title and established same-organization employment.
    if (nonBlankTitle(Match.Title) === null || Plan.IsMove || Plan.ShouldCreateRelationship || !Plan.ActiveAtTargetOrg) {
        return null;
    }
    if (!Plan.ChangedFields.includes('Title') && !Plan.ShouldUpdateRelationshipTitle) {
        return null;
    }

    const activeRel = Plan.ActiveAtTargetOrg;
    const transition = resolveCommittedTitleTransition(Existing, activeRel, Plan, Policy, CanUpdateRelationshipTitle);
    if (!transition) {
        return null;
    }

    const effectiveOrgName = activeRel.OrganizationName ?? TargetOrgName;
    const effectiveDate = resolveEffectiveTitleChangeDate({
        Match: Match,
        NewTitle: transition.NewTitle,
        ObservedAt: ObservedAt,
        ExplicitTargetOrgName: ExplicitTargetOrgName,
        ExplicitTargetOrgDomain: ExplicitTargetOrgDomain,
        StoredOrgName: activeRel.OrganizationName,
        StoredOrgDomain: activeRel.OrganizationDomain ?? null,
        TargetResolvedFromMatch: ctx.TargetResolvedFromMatch,
    });

    return {
        PersonID: Existing.PersonID,
        OrganizationID: activeRel.OrganizationID,
        OrganizationName: effectiveOrgName,
        RelationshipID: activeRel.RelationshipID,
        PreviousTitle: transition.PreviousTitle,
        NewTitle: transition.NewTitle,
        EffectiveDate: effectiveDate,
        MatchedBy: MatchedBy,
    };
}

function classifyUpdateAction(plan: PersonUpdatePlan, historyChanged: boolean): PersonSyncResult['Action'] {
    if (plan.IsMove) return 'MovedOrganization';
    if (!plan.HasAnyDataChange && !historyChanged) return 'Unchanged';
    if (
        !historyChanged &&
        plan.ChangedFields.every((f) => f === 'Title' || f === 'RelationshipTitle') &&
        plan.ChangedFields.length > 0
    ) {
        return 'ChangedTitle';
    }
    return 'Updated';
}

function normalizeHistoryResult(result: boolean | HistorySyncResult): HistorySyncResult {
    if (typeof result === 'boolean') {
        return { Success: result, Changed: result };
    }
    return result;
}

function hasHistoryToSync(
    adapter: IApolloPersonStoreAdapter,
    match: ApolloPersonMatch,
    options?: PersonSyncOptions,
): boolean {
    const syncEmp = options?.SyncEmploymentHistory !== false && !!adapter.SyncEmploymentHistory && match.Employment.length > 0;
    const syncEdu = options?.SyncEducationHistory !== false && !!adapter.SyncEducationHistory && match.Education.length > 0;
    return syncEmp || syncEdu;
}

function collectCreatedFieldNames(match: ApolloPersonMatch, targetOrgID: string | number | null): string[] {
    const fields: string[] = [];
    if (match.FirstName) fields.push('FirstName');
    if (match.LastName) fields.push('LastName');
    if (match.Title) fields.push('Title');
    if (match.Email) fields.push('PrimaryEmail');
    if (match.ApolloPersonID) fields.push('ApolloPersonID');
    if (match.LinkedInURL) fields.push('LinkedInURL');
    if (match.TwitterURL) fields.push('TwitterURL');
    if (match.FacebookURL) fields.push('FacebookURL');
    if (match.PhotoURL) fields.push('PhotoURL');
    if (targetOrgID != null) fields.push('ActiveRelationship');
    return fields;
}

function buildSkippedResult(): PersonSyncResult {
    return {
        MatchOutcome: 'Skipped',
        Action: 'Skipped',
        MatchedBy: 'None',
        PersonID: null,
        ReviewCandidatePersonIDs: [],
        ReviewReason: null,
        ChangedFields: [],
        NoOp: true,
        MoveEvent: null,
        TitleChangeEvent: null,
        Errors: [],
    };
}

function buildNeedsReviewResult(
    candidateIDs: (string | number)[],
    reason: string,
): PersonSyncResult {
    return {
        MatchOutcome: 'NeedsReview',
        Action: 'HeldForReview',
        MatchedBy: 'None',
        PersonID: null,
        ReviewCandidatePersonIDs: candidateIDs,
        ReviewReason: reason,
        ChangedFields: [],
        NoOp: true,
        MoveEvent: null,
        TitleChangeEvent: null,
        Errors: [],
    };
}

function buildErrorResult(
    personID: string | number | null,
    matchedBy: PersonMatchChannel,
    message: string,
): PersonSyncResult {
    return {
        MatchOutcome: personID != null ? 'Matched' : 'Skipped',
        Action: 'Skipped',
        MatchedBy: matchedBy,
        PersonID: personID,
        ReviewCandidatePersonIDs: [],
        ReviewReason: null,
        ChangedFields: [],
        NoOp: true,
        MoveEvent: null,
        TitleChangeEvent: null,
        Errors: [message],
    };
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/**
 * @fileoverview `RecordDigestEngine` — the core 7-step Record Digest synthesis, caching,
 * coalescing, atomic MJ Doc publication, and fail-closed retrieval engine.
 * @module @memberjunction/record-digests-engine
 */

import {
    CompositeKey,
    IMetadataProvider,
    IsOwnerOrSystemUser,
    LogError,
    Metadata,
    PermissionDeniedError,
    RunInEntityTransaction,
    RunView,
    UserInfo,
    WellKnownUserSource,
    DatabaseProviderBase,
} from '@memberjunction/core';
import {
    MJArtifactEntity,
    MJArtifactTypeEntity,
    MJArtifactVersionEntity,
    MJRecordArtifactEntity,
    MJRecordDigestCitationEntity,
    MJRecordDigestDocumentEntity,
    MJRecordDigestEntity,
    MJRecordDigestRequestEntity,
    MJRecordDigestTypeEntity,
    MJRecordDigestTypeSourceEntity,
    type RecordDigestBuildOutput,
    type RecordDigestCancelInput,
    type RecordDigestCancelOutput,
    type RecordDigestCompareInput,
    type RecordDigestCompareOutput,
    type RecordDigestGetCitationInput,
    type RecordDigestGetCitationOutput,
    type RecordDigestGetHistoryInput,
    type RecordDigestGetHistoryOutput,
    type RecordDigestGetInput,
    type RecordDigestGetOrBuildInput,
    type RecordDigestGetOutput,
    type RecordDigestGetStatusInput,
    type RecordDigestGetStatusOutput,
    type RecordDigestResolveDisambiguationInput,
    type RecordDigestResolveDisambiguationOutput,
} from '@memberjunction/core-entities';
import {
    BaseSingleton,
    EscapeSQLString,
    IsValidUUID,
    SafeJSONParse,
    UUIDsEqual,
} from '@memberjunction/global';
import {
    ComputeCanonicalSourceHash,
    type RecordDigestBuildSkippedReason,
    ComputeLineDiff,
    ComputeProfileHash,
    ComputeRecipeHash,
    ComputeSha256Hex,
    RecordDigestSourceProviderRegistry,
    RenderCitedDigestMarkdown,
    SanitizeUntrustedEvidenceText,
    ValidateAndFilterClaims,
    type RecordDigestBuildLimits,
    type RecordDigestDisambiguationCandidate,
    type RecordDigestEpochVector,
    type RecordDigestEvidenceItem,
    type RecordDigestLimitReason,
    type RecordDigestPersonaProjection,
    type RecordDigestProfileInput,
    type RecordDigestRevocationDependency,
    type RecordDigestStructuredDraft,
} from '@memberjunction/record-digests-base';
import { ForeignKeyDigestSourceProvider } from './providers/ForeignKeyDigestSourceProvider.js';
import {
    GraphDigestSourceProvider,
    PluginDigestSourceProvider,
    SemanticDigestSourceProvider,
    WebDigestSourceProvider,
} from './providers/CoreSourceProviders.js';
import { RecordDigestSecurityService } from './RecordDigestSecurityService.js';

const DIGEST_TYPES_ENTITY = 'MJ: Record Digest Types';
const DIGEST_TYPE_SOURCES_ENTITY = 'MJ: Record Digest Type Sources';
const DIGEST_DOCUMENTS_ENTITY = 'MJ: Record Digest Documents';
const DIGESTS_ENTITY = 'MJ: Record Digests';
const DIGEST_CITATIONS_ENTITY = 'MJ: Record Digest Citations';
const DIGEST_REQUESTS_ENTITY = 'MJ: Record Digest Requests';
const RECORD_DIGEST_PERMISSIONS_DOMAIN = 'Record Digest Permissions';
const DIGEST_NOT_FOUND_OR_DENIED_REASON = 'Record digest does not exist or you do not have access to it';
const DEFAULT_SYNTHESIS_ESTIMATE_USD = 0.01; // Conservative reservation for deterministic/LLM finalization step
const DEFAULT_MAX_HISTORY_VERSIONS = 25; // Default version history page cap when MaxVersions is omitted
const ACTIVE_DIGEST_POLL_INTERVAL_MS = 25; // Fast poll interval when awaiting a cross-process active digest build (H8)

/** Typed build error preserving exact owner-attributed expenditure ($0 for coalesced joiners, H21). */
/** Extends RecordDigestBuildOutput with the charging generation ID used by durable queue settlement (H3). */
export interface RecordDigestInternalBuildOutput extends RecordDigestBuildOutput {
    AttemptDigestID?: string;
}

export class RecordDigestBuildError extends Error {
    public readonly ActualCostUSD: number;
    public readonly RecordDigestID?: string;

    public constructor(message: string, actualCostUSD: number, recordDigestID?: string) {
        super(message);
        this.name = 'RecordDigestBuildError';
        this.ActualCostUSD = Math.max(0, actualCostUSD);
        this.RecordDigestID = recordDigestID;
    }
}

class DigestScopedLock {
    private readonly tails = new Map<string, Promise<void>>();

    public async Run<T>(key: string, fn: () => Promise<T>): Promise<T> {
        const k = key.trim().toLowerCase();
        const prev = this.tails.get(k) ?? Promise.resolve();
        let release!: () => void;
        const gate = new Promise<void>((r) => { release = r; });
        const next = prev.then(() => gate);
        this.tails.set(k, next);
        await prev;
        try {
            return await fn();
        } finally {
            release();
            if (this.tails.get(k) === next) {
                this.tails.delete(k);
            }
        }
    }
}

// Process-wide document/request mutex so independent provider instances sharing a backend serialize cleanly (H8 & H20);
// cross-process serialization is enforced by database row locks / conditional SQL updates on DatabaseProviderBase.
const globalDigestLock = new DigestScopedLock();

function getDigestLock(_provider: IMetadataProvider | null | undefined): DigestScopedLock {
    return globalDigestLock;
}

/** Unambiguous injective canonical ID for collected evidence items (H14). */
export function BuildCanonicalEvidenceID(
    ownerApp: string,
    sourceKey: string,
    sourceEntityId: string | null | undefined,
    localEvidenceId: string,
): string {
    return `ev:${encodeURIComponent(ownerApp)}/${encodeURIComponent(sourceKey)}/${encodeURIComponent(sourceEntityId ?? 'ext')}/${encodeURIComponent(localEvidenceId)}`;
}

/** Unambiguous injective canonical ID for held disambiguation candidates (H14). */
export function BuildCanonicalCandidateID(
    ownerApp: string,
    sourceKey: string,
    localCandidateId: string,
): string {
    return `cand:${encodeURIComponent(ownerApp)}/${encodeURIComponent(sourceKey)}/${encodeURIComponent(localCandidateId)}`;
}

/** Pluggable structured claim writer (deterministic default or LLM-backed). */
export interface IRecordDigestWriter {
    Synthesize(params: {
        DigestType: MJRecordDigestTypeEntity;
        TargetEntityName: string;
        TargetRecordID: string;
        TargetRecordLabel: string;
        Evidence: readonly RecordDigestEvidenceItem[];
        Limits: RecordDigestBuildLimits;
    }): Promise<{ Draft: RecordDigestStructuredDraft; CostUSD: number }>;
}

/**
 * Deterministic evidence-grounded synthesizer used when no custom LLM writer is attached
 * (ensures $0 deterministic integration tests & reliable fallback without fabricated facts).
 */
export class DeterministicRecordDigestWriter implements IRecordDigestWriter {
    public async Synthesize(params: {
        DigestType: MJRecordDigestTypeEntity;
        TargetEntityName: string;
        TargetRecordID: string;
        TargetRecordLabel: string;
        Evidence: readonly RecordDigestEvidenceItem[];
    }): Promise<{ Draft: RecordDigestStructuredDraft; CostUSD: number }> {
        const grouped = new Map<string, RecordDigestEvidenceItem[]>();
        for (const item of params.Evidence) {
            const heading = `${item.SourceKind} Evidence (${item.OwnerApp})`;
            const bucket = grouped.get(heading) ?? [];
            bucket.push(item);
            grouped.set(heading, bucket);
        }

        const sections = Array.from(grouped.entries()).map(([heading, items]) => ({
            Heading: heading,
            Claims: items.map((ev) => ({
                Text: `${ev.Title}: ${ev.ExcerptText}`,
                EvidenceIDs: [ev.EvidenceID],
                ConflictNote: null,
            })),
        }));

        return {
            Draft: {
                Title: `${params.DigestType.Name} — ${params.TargetRecordLabel}`,
                Summary: `Synthesized for purpose "${params.DigestType.Purpose}" from ${params.Evidence.length} verified evidence item(s).`,
                Sections: sections,
            },
            CostUSD: 0,
        };
    }
}

/**
 * Core server engine implementing the 7-step Record Digest pipeline, durable document identity,
 * SourceHash unchanged skipping, atomic MJ Doc publication, and fail-closed access checks.
 */
export class RecordDigestEngine extends BaseSingleton<RecordDigestEngine> {
    private writer: IRecordDigestWriter = new DeterministicRecordDigestWriter();
    private static readonly providerFlights = new WeakMap<object, Map<string, Promise<RecordDigestInternalBuildOutput>>>();
    private readonly fallbackFlights = new Map<string, Promise<RecordDigestInternalBuildOutput>>();

    private getFlightMap(provider: IMetadataProvider): Map<string, Promise<RecordDigestInternalBuildOutput>> {
        if (provider && typeof provider === 'object') {
            let map = RecordDigestEngine.providerFlights.get(provider);
            if (!map) {
                map = new Map<string, Promise<RecordDigestInternalBuildOutput>>();
                RecordDigestEngine.providerFlights.set(provider, map);
            }
            return map;
        }
        return this.fallbackFlights;
    }
    private readonly foreignKeyProvider = new ForeignKeyDigestSourceProvider();
    private readonly graphProvider = new GraphDigestSourceProvider();
    private readonly semanticProvider = new SemanticDigestSourceProvider();
    private readonly webProvider = new WebDigestSourceProvider();
    private readonly pluginProvider = new PluginDigestSourceProvider();
    private defaultsRegistered = false;

    protected constructor() {
        super();
    }

    /** Process-wide singleton instance. */
    public static get Instance(): RecordDigestEngine {
        const inst = super.getInstance<RecordDigestEngine>();
        inst.EnsureDefaultProvidersRegistered();
        return inst;
    }

    /** Registers the 5 built-in core source family providers idempotently. */
    public EnsureDefaultProvidersRegistered(): void {
        if (this.defaultsRegistered) {
            return;
        }
        const reg = RecordDigestSourceProviderRegistry.Instance;
        reg.Register(this.foreignKeyProvider, { IsDefaultForKinds: true });
        reg.Register(this.graphProvider, { IsDefaultForKinds: true });
        reg.Register(this.semanticProvider, { IsDefaultForKinds: true });
        reg.Register(this.webProvider, { IsDefaultForKinds: true });
        reg.Register(this.pluginProvider, { IsDefaultForKinds: true });
        this.defaultsRegistered = true;
    }

    /** Exposes the built-in Semantic provider for runner injection in tests or host startup. */
    public get SemanticProvider(): SemanticDigestSourceProvider {
        return this.semanticProvider;
    }

    /** Exposes the built-in Web provider for runner injection in tests or host startup. */
    public get WebProvider(): WebDigestSourceProvider {
        return this.webProvider;
    }

    /** Replaces the structured claim writer (e.g., with an LLM prompt writer or test double). */
    public SetWriter(writer: IRecordDigestWriter): void {
        this.writer = writer;
    }

    /**
     * Step 1–7 entry point: returns a recent authorized version if within `MaxAgeSeconds`,
     * coalesces duplicate `IdempotencyKey` requests, skips synthesis when `SourceHash` is
     * unchanged, enforces cost/time/depth/record limits, validates citations, and publishes
     * atomically into `MJ: Artifacts` / `MJ: Artifact Versions` / `MJ: Record Artifacts`.
     */
    public async GetOrBuild(
        input: RecordDigestGetOrBuildInput,
        caller: UserInfo,
        provider?: IMetadataProvider,
        buildOptions?: { MaxCostUSD?: number; Signal?: AbortSignal; ProcessRunID?: string },
    ): Promise<RecordDigestInternalBuildOutput> {
        const md = provider ?? Metadata.Provider;
        const systemUser = await this.requireSystemUser(md);
        const entityInfo = this.resolveEntity(input.EntityName, md);
        if (!entityInfo) {
            throw new Error(`Entity '${input.EntityName}' not found in metadata`);
        }

        // Verify caller can read the target root record before doing any work
        const canReadRoot = await RecordDigestSecurityService.CanReadRootRecord(entityInfo.ID, input.RecordID, caller, md);
        if (!canReadRoot) {
            throw new PermissionDeniedError({
                Allowed: false,
                DomainName: RECORD_DIGEST_PERMISSIONS_DOMAIN,
                ResourceType: entityInfo.Name,
                ResourceID: input.RecordID,
                Action: 'Read',
                Reason: `Access denied for target record '${entityInfo.Name}:${input.RecordID}'`,
            });
        }

        const digestType = await this.loadDigestType(entityInfo.ID, input.DigestTypeKey, md, systemUser);
        if (!digestType || digestType.Status !== 'Active') {
            throw new Error(`Active Record Digest Type '${input.DigestTypeKey}' not found for entity '${entityInfo.Name}'`);
        }
        if (!RecordDigestSecurityService.UserHoldsRole(caller, digestType.ReaderRoleID)) {
            throw new PermissionDeniedError({
                Allowed: false,
                DomainName: RECORD_DIGEST_PERMISSIONS_DOMAIN,
                ResourceType: digestType.TypeKey,
                ResourceID: input.RecordID,
                Action: 'Read',
                Reason: `Caller is not a member of ReaderRole for digest type '${digestType.TypeKey}'`,
            });
        }

        const buildUser = await this.resolveBuildUser(digestType.RunAsUserID, caller, md);
        const profile = this.buildProfile(digestType, input.ProfileOverrides);
        const profileHash = ComputeProfileHash(profile);
        // Read-only lookup first so unauthorized callers never create orphan Record Digest Document rows.
        const existingDocument = await this.findDocument(digestType.ID, entityInfo.ID, input.RecordID, profileHash, md, systemUser);

        // Idempotency check if caller supplied IdempotencyKey (including H8 recovery of committed digests whose request bookkeeping is still Pending)
        if (existingDocument && input.IdempotencyKey?.trim()) {
            const existingReq = await this.findRequestByIdempotency(caller.ID, input.IdempotencyKey.trim(), md, systemUser);
            if (existingReq?.RecordDigestID && existingReq.Status === 'Completed') {
                const existingDigest = await md.GetEntityObject<MJRecordDigestEntity>(DIGESTS_ENTITY, systemUser);
                if (await existingDigest.Load(existingReq.RecordDigestID)) {
                    const canonicalId = existingDigest.Status === 'Unchanged' && existingDocument.LatestDigestID ? existingDocument.LatestDigestID : existingDigest.ID;
                    const canonicalDigest = await md.GetEntityObject<MJRecordDigestEntity>(DIGESTS_ENTITY, systemUser);
                    const targetDigest = (!UUIDsEqual(canonicalId, existingDigest.ID) && await canonicalDigest.Load(canonicalId)) ? canonicalDigest : existingDigest;
                    const cits = await this.loadCitations(targetDigest.ID, md, systemUser);
                    return {
                        ...this.toBuildOutput(targetDigest, existingDocument, true, cits.length),
                        AttemptDigestID: existingDigest.ID,
                        Status: existingDigest.Status === 'Unchanged' ? 'Unchanged' : targetDigest.Status,
                        ActualCostUSD: 0,
                    };
                }
            } else if (existingReq?.RecordDigestID && (existingReq.Status === 'Pending' || existingReq.Status === 'Joined')) {
                const ownerDigest = await md.GetEntityObject<MJRecordDigestEntity>(DIGESTS_ENTITY, systemUser);
                if ((await ownerDigest.Load(existingReq.RecordDigestID)) && (ownerDigest.Status === 'Ready' || ownerDigest.Status === 'Limited' || ownerDigest.Status === 'Unchanged')) {
                    const canonicalId = ownerDigest.Status === 'Unchanged' && existingDocument.LatestDigestID ? existingDocument.LatestDigestID : ownerDigest.ID;
                    const canonicalDigest = await md.GetEntityObject<MJRecordDigestEntity>(DIGESTS_ENTITY, systemUser);
                    const targetDigest = (!UUIDsEqual(canonicalId, ownerDigest.ID) && await canonicalDigest.Load(canonicalId)) ? canonicalDigest : ownerDigest;
                    // H3: Preserve ownerDigest.ID (the charging generation!) on the request row, NOT canonical prev.ID!
                    await this.recordRequestOutcome(input, existingDocument.ID, ownerDigest.ID, caller, 'Completed', md, systemUser).catch(() => undefined);
                    const cits = await this.loadCitations(targetDigest.ID, md, systemUser);
                    return {
                        ...this.toBuildOutput(targetDigest, existingDocument, true, cits.length),
                        AttemptDigestID: ownerDigest.ID,
                        Status: ownerDigest.Status === 'Unchanged' ? 'Unchanged' : targetDigest.Status,
                        ActualCostUSD: 0,
                    };
                }
            }
        }

        // Age-based reuse when not forced
        if (existingDocument && !input.ForceRefresh && input.MaxAgeSeconds != null && input.MaxAgeSeconds > 0 && existingDocument.LatestDigestID) {
            const latest = await md.GetEntityObject<MJRecordDigestEntity>(DIGESTS_ENTITY, systemUser);
            if (await latest.Load(existingDocument.LatestDigestID)) {
                const ageOk = latest.CompletedAt && (Date.now() - new Date(latest.CompletedAt).getTime()) <= input.MaxAgeSeconds * 1000;
                const epochOk = (await RecordDigestSecurityService.VerifyEpochVectorCurrent(latest.EpochVectorJSON, md, systemUser)).Authorized;
                if (ageOk && epochOk && (latest.Status === 'Ready' || latest.Status === 'Limited')) {
                    return { ...this.toBuildOutput(latest, existingDocument, true, 0), ActualCostUSD: 0 };
                }
            }
        }

        // Enforce two-layer build authorization (BuilderRoleID + BaseRecordDigestBuildDelegate)
        // before creating any document row or starting/joining any new build.
        const triggerSource: 'Interactive' | 'Process' = buildOptions?.ProcessRunID ? 'Process' : 'Interactive';
        const buildAuth = await RecordDigestSecurityService.CanBuildRecordDigest({
            DigestType: digestType,
            TargetEntityName: entityInfo.Name,
            TargetRecordID: input.RecordID,
            ForceRefresh: Boolean(input.ForceRefresh),
            TriggerSource: triggerSource,
            Caller: caller,
            Provider: md,
            SystemUser: systemUser,
        });
        if (!buildAuth.Authorized) {
            // Non-forced GetOrBuild with an authorized non-revoked stale cached digest returns the cached digest
            // at $0 with BuildSkippedReason set (leaving LimitReason 1-to-1 with CK_RecordDigest_LimitReason).
            if (existingDocument && existingDocument.Status !== 'Revoked' && !input.ForceRefresh && existingDocument.LatestDigestID) {
                const latest = await md.GetEntityObject<MJRecordDigestEntity>(DIGESTS_ENTITY, systemUser);
                if (await latest.Load(existingDocument.LatestDigestID)) {
                    const epochOk = (await RecordDigestSecurityService.VerifyEpochVectorCurrent(latest.EpochVectorJSON, md, systemUser)).Authorized;
                    if (epochOk && (latest.Status === 'Ready' || latest.Status === 'Limited')) {
                        const cits = await this.loadCitations(latest.ID, md, systemUser);
                        const skippedReason: RecordDigestBuildSkippedReason = 'InsufficientBuilderAuthorization';
                        return {
                            ...this.toBuildOutput(latest, existingDocument, true, cits.length),
                            ActualCostUSD: 0,
                            BuildSkippedReason: skippedReason,
                        };
                    }
                }
            }
            throw new PermissionDeniedError({
                Allowed: false,
                DomainName: RECORD_DIGEST_PERMISSIONS_DOMAIN,
                ResourceType: digestType.TypeKey,
                ResourceID: input.RecordID,
                Action: 'Create',
                Reason: `Caller is not authorized to build digest type '${digestType.TypeKey}' for '${entityInfo.Name}:${input.RecordID}' (${buildAuth.DenialReason ?? 'InsufficientBuilderAuthorization'})`,
            });
        }

        const document = existingDocument ?? (await this.getOrCreateDocument(digestType, entityInfo.ID, input.RecordID, profileHash, profile, md, systemUser));

        const flightKey = `${document.ID.toLowerCase()}`;
        const flights = this.getFlightMap(md);
        const existingFlight = flights.get(flightKey);
        if (existingFlight) {
            // H21: Attribute build expenditure to the build owner exactly once; coalesced joiners report $0 on BOTH success AND failure!
            await this.recordRequestOutcome(input, document.ID, null, caller, 'Joined', md, systemUser).catch(() => undefined);
            try {
                const shared = await existingFlight;
                await this.recordRequestOutcome(input, document.ID, shared.AttemptDigestID ?? shared.RecordDigestID, caller, 'Completed', md, systemUser).catch(() => undefined);
                return {
                    ...shared,
                    ReusedExisting: true,
                    ActualCostUSD: 0,
                };
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                const digId = err instanceof RecordDigestBuildError ? err.RecordDigestID : undefined;
                await this.recordRequestOutcome(input, document.ID, digId ?? null, caller, 'Failed', md, systemUser).catch(() => undefined);
                throw new RecordDigestBuildError(msg, 0, digId);
            }
        }
        const runPromise = this.executeBuildPipeline({
            input,
            caller,
            buildUser,
            systemUser,
            provider: md,
            entityInfo,
            digestType,
            document,
            profile,
            maxCostOverrideUSD: buildOptions?.MaxCostUSD,
            signal: buildOptions?.Signal,
            processRunId: buildOptions?.ProcessRunID,
        }).finally(() => {
            if (flights.get(flightKey) === runPromise) {
                flights.delete(flightKey);
            }
        });
        flights.set(flightKey, runPromise);
        return runPromise;
    }

    /** Retrieves an authorized digest body, citations, and pending disambiguations fail-closed. */
    public async Get(
        input: RecordDigestGetInput,
        caller: UserInfo,
        provider?: IMetadataProvider,
    ): Promise<RecordDigestGetOutput> {
        const md = provider ?? Metadata.Provider;
        const systemUser = await this.requireSystemUser(md);
        const resolved = await this.resolveDigestForRead(input, md, systemUser);
        if (!resolved) {
            return { Authorized: false, DenialReason: 'NotFound', Citations: [], PendingDisambiguations: [] };
        }
        const { digest, digestType, document } = resolved;
        const verdict = await RecordDigestSecurityService.AssertDigestReadAccess(
            digest,
            digestType,
            document,
            caller,
            md,
            systemUser,
        );
        if (!verdict.Authorized) {
            // Fail-closed: clear BOTH Markdown body AND citations & disambiguations!
            return {
                Authorized: false,
                DenialReason: verdict.DenialReason ?? 'AccessDenied',
                Citations: [],
                PendingDisambiguations: [],
            };
        }

        const markdown = await this.loadArtifactVersionContent(digest.ArtifactVersionID, md, systemUser);
        const citations = await this.loadCitations(digest.ID, md, systemUser);
        const pending = SafeJSONParse<RecordDigestDisambiguationCandidate[]>(digest.PendingDisambiguationsJSON ?? '') ?? [];
        const epochVector = SafeJSONParse<RecordDigestEpochVector>(digest.EpochVectorJSON ?? '') ?? null;

        return {
            Authorized: true,
            RecordDigestID: digest.ID,
            DocumentID: document.ID,
            ArtifactID: document.ArtifactID,
            ArtifactVersionID: digest.ArtifactVersionID,
            DigestTypeKey: digestType.TypeKey,
            DigestTypeName: digestType.Name,
            VersionNumber: digest.VersionNumber,
            Status: digest.Status,
            LimitReason: digest.LimitReason,
            SourceHash: digest.SourceHash,
            ActualCostUSD: Number(digest.ActualCostUSD ?? 0),
            MaxCostUSD: Number(digestType.MaxCostUSD ?? 0),
            AsOfAt: digest.AsOfAt ? new Date(digest.AsOfAt).toISOString() : null,
            MarkdownContent: markdown,
            Citations: citations.map((c) => ({
                ID: c.ID,
                ClaimNumber: c.ClaimNumber,
                Sequence: c.Sequence,
                SourceKey: c.SourceKey,
                SourceKind: c.SourceKind,
                OwnerApp: c.OwnerApp,
                SourceEntityID: c.SourceEntityID,
                SourceRecordID: c.SourceRecordID,
                SourceURI: c.SourceURI,
                EvidenceLocator: c.EvidenceLocator,
                ClaimText: c.ClaimText,
                ExcerptText: c.ExcerptText,
                SourceDate: c.SourceDate ? new Date(c.SourceDate).toISOString() : null,
                ObservedAt: new Date(c.ObservedAt).toISOString(),
                IdentityStatus: c.IdentityStatus,
                ConfidenceScore: Number(c.ConfidenceScore ?? 1),
                TrustTier: c.TrustTier,
                AccessRuleLabel: c.AccessRuleLabel,
                ConflictDisposition: c.ConflictDisposition,
            })),
            PendingDisambiguations: pending.map((p) => ({
                CandidateID: p.CandidateID,
                DisplayName: p.DisplayName,
                SourceKey: p.SourceKey,
                SourceURI: p.SourceURI ?? null,
                MatchScore: p.MatchScore,
                Threshold: p.Threshold,
                Reason: p.Reason,
                Status: p.Status,
            })),
            EpochVector: epochVector,
        };
    }

    /** Returns authorized status telemetry for a single digest run. */
    public async GetStatus(
        input: RecordDigestGetStatusInput,
        caller: UserInfo,
        provider?: IMetadataProvider,
    ): Promise<RecordDigestGetStatusOutput> {
        const md = provider ?? Metadata.Provider;
        const systemUser = await this.requireSystemUser(md);
        const resolved = await this.resolveDigestForRead({ RecordDigestID: input.RecordDigestID }, md, systemUser);
        if (!resolved) {
            throw new PermissionDeniedError({
                Allowed: false,
                DomainName: RECORD_DIGEST_PERMISSIONS_DOMAIN,
                ResourceType: DIGESTS_ENTITY,
                ResourceID: null,
                Action: 'Read',
                Reason: DIGEST_NOT_FOUND_OR_DENIED_REASON,
            });
        }
        const verdict = await RecordDigestSecurityService.AssertDigestReadAccess(
            resolved.digest,
            resolved.digestType,
            resolved.document,
            caller,
            md,
            systemUser,
        );
        if (!verdict.Authorized) {
            throw new PermissionDeniedError({
                Allowed: false,
                DomainName: RECORD_DIGEST_PERMISSIONS_DOMAIN,
                ResourceType: DIGESTS_ENTITY,
                ResourceID: null,
                Action: 'Read',
                Reason: DIGEST_NOT_FOUND_OR_DENIED_REASON,
            });
        }
        const digest = resolved.digest;
        return {
            RecordDigestID: digest.ID,
            Status: digest.Status,
            LimitReason: digest.LimitReason,
            RecordsExamined: digest.RecordsExamined,
            SourceCount: digest.SourceCount,
            ActualCostUSD: Number(digest.ActualCostUSD ?? 0),
            ErrorMessage: digest.ErrorMessage,
            ArtifactVersionID: digest.ArtifactVersionID,
        };
    }

    /** Cancels a caller request or an active non-terminal digest build. */
    public async Cancel(
        input: RecordDigestCancelInput,
        caller: UserInfo,
        provider?: IMetadataProvider,
    ): Promise<RecordDigestCancelOutput> {
        const md = provider ?? Metadata.Provider;
        const systemUser = await this.requireSystemUser(md);
        const lock = getDigestLock(md);
        if (input.RequestID) {
            let resolvedRequestId: string | null = null;
            let resolvedDocumentId: string | null = null;
            const probe = await md.GetEntityObject<MJRecordDigestRequestEntity>(DIGEST_REQUESTS_ENTITY, systemUser);
            if (await probe.Load(input.RequestID)) {
                resolvedRequestId = probe.ID;
                resolvedDocumentId = probe.DocumentID;
            } else {
                const byIdem = await this.findRequestByIdempotency(caller.ID, input.RequestID.trim(), md, systemUser);
                if (byIdem) {
                    resolvedRequestId = byIdem.ID;
                    resolvedDocumentId = byIdem.DocumentID;
                }
            }
            if (resolvedRequestId) {
                const targetReqId = resolvedRequestId;
                return lock.Run(`doc:${resolvedDocumentId ?? targetReqId}`, async () => {
                    const req = await md.GetEntityObject<MJRecordDigestRequestEntity>(DIGEST_REQUESTS_ENTITY, systemUser);
                    if ((await req.Load(targetReqId)) && (UUIDsEqual(req.RequestedByUserID, caller.ID) || caller.IsOwner)) {
                        if (req.Status === 'Pending' || req.Status === 'Joined') {
                            // H20: When linked to a digest generation, claim Cancelled on the digest FIRST so a racing
                            // Failed/Ready terminal claim can NEVER leave request=Cancelled + digest=Failed!
                            if (req.RecordDigestID) {
                                const linked = await md.GetEntityObject<MJRecordDigestEntity>(DIGESTS_ENTITY, systemUser);
                                if (await linked.Load(req.RecordDigestID)) {
                                    const linkedActive = linked.Status === 'Queued' || linked.Status === 'Collecting' || linked.Status === 'Writing';
                                    if (linkedActive) {
                                        if (md instanceof DatabaseProviderBase) {
                                            const claimedLinked = await this.tryConditionalSqlDigestStatusClaim(linked.ID, 'Cancelled', md, systemUser);
                                            if (!claimedLinked) {
                                                const re = await md.GetEntityObject<MJRecordDigestEntity>(DIGESTS_ENTITY, systemUser);
                                                await re.Load(linked.ID);
                                                if (re.Status !== 'Cancelled') {
                                                    return { Cancelled: false, Status: re.Status };
                                                }
                                            } else {
                                                await this.tryConditionalSqlDigestMetadataUpdate({
                                                    activeDigestId: linked.ID,
                                                    expectedStatus: 'Cancelled',
                                                    completedAt: new Date(),
                                                    provider: md,
                                                    systemUser,
                                                });
                                            }
                                        } else {
                                            linked.Status = 'Cancelled';
                                            linked.CompletedAt = new Date();
                                            if (!(await linked.Save())) {
                                                throw new Error(`Failed to persist linked digest cancellation: ${linked.LatestResult?.CompleteMessage ?? 'unknown error'}`);
                                            }
                                        }
                                    } else if (linked.Status !== 'Cancelled') {
                                        return { Cancelled: false, Status: linked.Status };
                                    }
                                }
                            }
                            const now = new Date();
                            if (md instanceof DatabaseProviderBase) {
                                const reqEntity = md.EntityByName(DIGEST_REQUESTS_ENTITY);
                                if (reqEntity) {
                                    const table = md.QuoteSchemaAndView(reqEntity.SchemaName, reqEntity.BaseTable);
                                    const q = (c: string) => md.QuoteIdentifier(c);
                                    const p = (i: number) => md.BuildParameterPlaceholder(i);
                                    const sql = md.PlatformKey === 'postgresql'
                                        ? `UPDATE ${table} SET ${q('Status')} = 'Cancelled', ${q('CompletedAt')} = COALESCE(${q('CompletedAt')}, ${p(0)}) WHERE ${q('ID')} = ${p(1)} AND ${q('Status')} IN ('Pending', 'Joined') RETURNING ${q('ID')}`
                                        : `DECLARE @out TABLE (ID UNIQUEIDENTIFIER); UPDATE ${table} SET ${q('Status')} = 'Cancelled', ${q('CompletedAt')} = COALESCE(${q('CompletedAt')}, ${p(0)}) OUTPUT INSERTED.${q('ID')} INTO @out WHERE ${q('ID')} = ${p(1)} AND ${q('Status')} IN ('Pending', 'Joined'); SELECT ID FROM @out`;
                                    const rows = await md.ExecuteSQL<{ ID: string }>(sql, [now, req.ID], { description: 'Conditional RecordDigestRequest cancel' }, systemUser);
                                    if (!Array.isArray(rows) || rows.length !== 1) {
                                        const reReq = await md.GetEntityObject<MJRecordDigestRequestEntity>(DIGEST_REQUESTS_ENTITY, systemUser);
                                        await reReq.Load(req.ID);
                                        return { Cancelled: reReq.Status === 'Cancelled', Status: reReq.Status };
                                    }
                                }
                            } else {
                                req.Status = 'Cancelled';
                                req.CompletedAt = now;
                                if (!(await req.Save())) {
                                    throw new Error(`Failed to persist request cancellation: ${req.LatestResult?.CompleteMessage ?? 'unknown error'}`);
                                }
                            }
                            if (req.RecordDigestID) {
                                await this.cancelLinkedRequestsForDigest(req.RecordDigestID, md, systemUser).catch(() => undefined);
                            }
                            return { Cancelled: true, Status: 'Cancelled' };
                        }
                        return { Cancelled: false, Status: req.Status };
                    }
                    return { Cancelled: false, Status: 'NotFound' };
                });
            }
        }
        if (input.RecordDigestID) {
            const probe = await md.GetEntityObject<MJRecordDigestEntity>(DIGESTS_ENTITY, systemUser);
            if (await probe.Load(input.RecordDigestID)) {
                return lock.Run(`doc:${probe.DocumentID ?? input.RecordDigestID}`, async () => {
                    const digest = await md.GetEntityObject<MJRecordDigestEntity>(DIGESTS_ENTITY, systemUser);
                    if ((await digest.Load(input.RecordDigestID!)) && (UUIDsEqual(digest.RequestedByUserID, caller.ID) || caller.IsOwner)) {
                        if (digest.Status === 'Queued' || digest.Status === 'Collecting' || digest.Status === 'Writing') {
                            if (md instanceof DatabaseProviderBase) {
                                const claimed = await this.tryConditionalSqlDigestStatusClaim(digest.ID, 'Cancelled', md, systemUser);
                                if (!claimed) {
                                    const re = await md.GetEntityObject<MJRecordDigestEntity>(DIGESTS_ENTITY, systemUser);
                                    await re.Load(digest.ID);
                                    return { Cancelled: false, Status: re.Status };
                                }
                                await this.tryConditionalSqlDigestMetadataUpdate({
                                    activeDigestId: digest.ID,
                                    expectedStatus: 'Cancelled',
                                    completedAt: new Date(),
                                    provider: md,
                                    systemUser,
                                });
                            } else {
                                digest.Status = 'Cancelled';
                                digest.CompletedAt = new Date();
                                if (!(await digest.Save())) {
                                    throw new Error(`Failed to persist digest cancellation: ${digest.LatestResult?.CompleteMessage ?? 'unknown error'}`);
                                }
                            }
                            await this.cancelLinkedRequestsForDigest(digest.ID, md, systemUser).catch(() => undefined);
                            return { Cancelled: true, Status: 'Cancelled' };
                        }
                        return { Cancelled: false, Status: digest.Status };
                    }
                    return { Cancelled: false, Status: 'NotFound' };
                });
            }
        }
        return { Cancelled: false, Status: 'NotFound' };
    }

    /** Returns authorized version history for a record and optional digest type key. */
    public async GetHistory(
        input: RecordDigestGetHistoryInput,
        caller: UserInfo,
        provider?: IMetadataProvider,
    ): Promise<RecordDigestGetHistoryOutput> {
        const md = provider ?? Metadata.Provider;
        const systemUser = await this.requireSystemUser(md);
        const entityInfo = this.resolveEntity(input.EntityName, md);
        if (!entityInfo) {
            return { Versions: [] };
        }
        if (!(await RecordDigestSecurityService.CanReadRootRecord(entityInfo.ID, input.RecordID, caller, md))) {
            return { Versions: [] };
        }

        const rv = RunView.FromMetadataProvider(md);
        const maxVersions = Math.max(1, input.MaxVersions ?? DEFAULT_MAX_HISTORY_VERSIONS);
        const typeCache = new Map<string, MJRecordDigestTypeEntity>();
        const docCache = new Map<string, MJRecordDigestDocumentEntity>();

        const loadType = async (typeId: string): Promise<MJRecordDigestTypeEntity | null> => {
            const cached = typeCache.get(typeId);
            if (cached) return cached;
            const t = await md.GetEntityObject<MJRecordDigestTypeEntity>(DIGEST_TYPES_ENTITY, systemUser);
            if (await t.Load(typeId)) {
                typeCache.set(typeId, t);
                return t;
            }
            return null;
        };

        const loadDoc = async (docId: string): Promise<MJRecordDigestDocumentEntity | null> => {
            const cached = docCache.get(docId);
            if (cached) return cached;
            const doc = await md.GetEntityObject<MJRecordDigestDocumentEntity>(DIGEST_DOCUMENTS_ENTITY, systemUser);
            if (await doc.Load(docId)) {
                docCache.set(docId, doc);
                return doc;
            }
            return null;
        };

        if (!input.DigestTypeKey?.trim()) {
            const docsRes = await rv.RunView<MJRecordDigestDocumentEntity>(
                {
                    EntityName: DIGEST_DOCUMENTS_ENTITY,
                    ExtraFilter: `EntityID = '${EscapeSQLString(entityInfo.ID)}' AND RecordID = '${EscapeSQLString(input.RecordID)}' AND LatestDigestID IS NOT NULL`,
                    OrderBy: '__mj_UpdatedAt DESC',
                    ResultType: 'entity_object',
                    BypassCache: true,
                },
                systemUser,
            );
            const docs = docsRes.Success && docsRes.Results ? docsRes.Results : [];
            const versions: RecordDigestGetHistoryOutput['Versions'] = [];
            const seenTypeKeys = new Set<string>();
            for (const doc of docs) {
                if (!doc.LatestDigestID) continue;
                docCache.set(doc.ID, doc);
                const dtype = await loadType(doc.RecordDigestTypeID);
                if (!dtype) continue;
                const lowerKey = dtype.TypeKey.toLowerCase();
                if (seenTypeKeys.has(lowerKey)) continue;

                // H3: Prefer LatestDigestID, but if that latest version is revoked/unauthorized,
                // walk back through this document's published versions to find the newest AUTHORIZED digest.
                let authorizedDigest: MJRecordDigestEntity | null = null;
                const latest = await md.GetEntityObject<MJRecordDigestEntity>(DIGESTS_ENTITY, systemUser);
                if (
                    (await latest.Load(doc.LatestDigestID)) &&
                    latest.VersionNumber >= 1 &&
                    (latest.Status === 'Ready' || latest.Status === 'Limited')
                ) {
                    const latestVerdict = await RecordDigestSecurityService.AssertDigestReadAccess(
                        latest,
                        dtype,
                        doc,
                        caller,
                        md,
                        systemUser,
                    );
                    if (latestVerdict.Authorized) {
                        authorizedDigest = latest;
                    }
                }
                if (!authorizedDigest) {
                    const fallbackRes = await rv.RunView<MJRecordDigestEntity>(
                        {
                            EntityName: DIGESTS_ENTITY,
                            ExtraFilter: `DocumentID = '${EscapeSQLString(doc.ID)}' AND VersionNumber >= 1 AND Status IN ('Ready', 'Limited')`,
                            OrderBy: 'VersionNumber DESC, Generation DESC',
                            ResultType: 'entity_object',
                            BypassCache: true,
                        },
                        systemUser,
                    );
                    for (const candidate of fallbackRes.Success && fallbackRes.Results ? fallbackRes.Results : []) {
                        if (UUIDsEqual(candidate.ID, doc.LatestDigestID)) continue;
                        const candVerdict = await RecordDigestSecurityService.AssertDigestReadAccess(
                            candidate,
                            dtype,
                            doc,
                            caller,
                            md,
                            systemUser,
                        );
                        if (candVerdict.Authorized) {
                            authorizedDigest = candidate;
                            break;
                        }
                    }
                }
                if (!authorizedDigest) continue;

                seenTypeKeys.add(lowerKey);
                versions.push({
                    RecordDigestID: authorizedDigest.ID,
                    DocumentID: authorizedDigest.DocumentID,
                    ArtifactVersionID: authorizedDigest.ArtifactVersionID,
                    DigestTypeKey: dtype.TypeKey,
                    VersionNumber: authorizedDigest.VersionNumber,
                    Status: authorizedDigest.Status,
                    LimitReason: authorizedDigest.LimitReason,
                    SourceHash: authorizedDigest.SourceHash,
                    ActualCostUSD: Number(authorizedDigest.ActualCostUSD ?? 0),
                    AsOfAt: authorizedDigest.AsOfAt ? new Date(authorizedDigest.AsOfAt).toISOString() : null,
                    CompletedAt: authorizedDigest.CompletedAt ? new Date(authorizedDigest.CompletedAt).toISOString() : null,
                    IsRevoked: false,
                });
                if (versions.length >= maxVersions) break;
            }
            return { Versions: versions };
        }

        const matchedType = await this.loadDigestType(entityInfo.ID, input.DigestTypeKey, md, systemUser);
        if (!matchedType || matchedType.Status !== 'Active' || !RecordDigestSecurityService.UserHoldsRole(caller, matchedType.ReaderRoleID)) {
            return { Versions: [] };
        }
        typeCache.set(matchedType.ID, matchedType);
        // H3: Do not cap DB query before authorization so an authorized predecessor behind >maxVersions
        // revoked versions is still discovered.
        const res = await rv.RunView<MJRecordDigestEntity>(
            {
                EntityName: DIGESTS_ENTITY,
                ExtraFilter: `EntityID = '${EscapeSQLString(entityInfo.ID)}' AND RecordID = '${EscapeSQLString(input.RecordID)}' AND RecordDigestTypeID = '${EscapeSQLString(matchedType.ID)}' AND VersionNumber >= 1 AND Status IN ('Ready', 'Limited')`,
                OrderBy: 'VersionNumber DESC, Generation DESC',
                ResultType: 'entity_object',
                BypassCache: true,
            },
            systemUser,
        );
        if (!res.Success || !res.Results) {
            return { Versions: [] };
        }

        const versions: RecordDigestGetHistoryOutput['Versions'] = [];
        let foundAuthorized = false;
        for (const d of res.Results) {
            const doc = await loadDoc(d.DocumentID);
            if (!doc) continue;
            const verdict = await RecordDigestSecurityService.AssertDigestReadAccess(
                d,
                matchedType,
                doc,
                caller,
                md,
                systemUser,
            );
            if (verdict.Authorized) {
                foundAuthorized = true;
            }
            if (versions.length < maxVersions || verdict.Authorized) {
                versions.push({
                    RecordDigestID: d.ID,
                    DocumentID: d.DocumentID,
                    ArtifactVersionID: d.ArtifactVersionID,
                    DigestTypeKey: matchedType.TypeKey,
                    VersionNumber: d.VersionNumber,
                    Status: d.Status,
                    LimitReason: d.LimitReason,
                    SourceHash: d.SourceHash,
                    ActualCostUSD: Number(d.ActualCostUSD ?? 0),
                    AsOfAt: d.AsOfAt ? new Date(d.AsOfAt).toISOString() : null,
                    CompletedAt: d.CompletedAt ? new Date(d.CompletedAt).toISOString() : null,
                    IsRevoked: !verdict.Authorized,
                });
            }
            if (versions.length >= maxVersions && foundAuthorized) {
                break;
            }
        }
        return { Versions: versions };
    }

    /** Independently authorizes both digest versions and returns a line-level diff. */
    public async Compare(
        input: RecordDigestCompareInput,
        caller: UserInfo,
        provider?: IMetadataProvider,
    ): Promise<RecordDigestCompareOutput> {
        const [fromRes, toRes] = await Promise.all([
            this.Get({ RecordDigestID: input.FromRecordDigestID }, caller, provider),
            this.Get({ RecordDigestID: input.ToRecordDigestID }, caller, provider),
        ]);
        if (!fromRes.Authorized || !toRes.Authorized) {
            return {
                Authorized: false,
                DenialReason: fromRes.DenialReason ?? toRes.DenialReason ?? 'AccessDenied',
                Lines: [],
                AddedCount: 0,
                RemovedCount: 0,
            };
        }
        const diff = ComputeLineDiff(fromRes.MarkdownContent ?? '', toRes.MarkdownContent ?? '');
        return {
            Authorized: true,
            FromVersionNumber: fromRes.VersionNumber,
            ToVersionNumber: toRes.VersionNumber,
            Lines: diff.Lines,
            AddedCount: diff.AddedCount,
            RemovedCount: diff.RemovedCount,
        };
    }

    /** Retrieves one citation strictly after verifying parent digest authorization & epoch state. */
    public async GetCitation(
        input: RecordDigestGetCitationInput,
        caller: UserInfo,
        provider?: IMetadataProvider,
    ): Promise<RecordDigestGetCitationOutput> {
        const md = provider ?? Metadata.Provider;
        const systemUser = await this.requireSystemUser(md);
        const cit = await md.GetEntityObject<MJRecordDigestCitationEntity>(DIGEST_CITATIONS_ENTITY, systemUser);
        if (!(await cit.Load(input.CitationID))) {
            return { Authorized: false, DenialReason: 'NotFound', Citation: null };
        }
        const parentCheck = await this.Get({ RecordDigestID: cit.RecordDigestID }, caller, md);
        if (!parentCheck.Authorized) {
            return { Authorized: false, DenialReason: parentCheck.DenialReason ?? 'AccessDenied', Citation: null };
        }
        const matched = parentCheck.Citations.find((c) => UUIDsEqual(c.ID, cit.ID));
        return {
            Authorized: true,
            Citation: matched ? { ...matched, RecordDigestID: cit.RecordDigestID } : null,
        };
    }

    /** Records a user's confirmation/rejection of a held namesake candidate. */
    public async ResolveDisambiguation(
        input: RecordDigestResolveDisambiguationInput,
        caller: UserInfo,
        provider?: IMetadataProvider,
    ): Promise<RecordDigestResolveDisambiguationOutput> {
        const md = provider ?? Metadata.Provider;
        const lockKey = `disambig:${(input.RecordDigestID ?? '').trim().toLowerCase()}`;
        return getDigestLock(md).Run(lockKey, async () => {
            const systemUser = await this.requireSystemUser(md);
            const resolved = await this.resolveDigestForRead({ RecordDigestID: input.RecordDigestID }, md, systemUser);
            if (!resolved) {
                throw new PermissionDeniedError({
                    Allowed: false,
                    DomainName: RECORD_DIGEST_PERMISSIONS_DOMAIN,
                    ResourceType: DIGESTS_ENTITY,
                    ResourceID: null,
                    Action: 'Update',
                    Reason: DIGEST_NOT_FOUND_OR_DENIED_REASON,
                });
            }
            const verdict = await RecordDigestSecurityService.AssertDigestReadAccess(
                resolved.digest,
                resolved.digestType,
                resolved.document,
                caller,
                md,
                systemUser,
            );
            if (!verdict.Authorized) {
                throw new PermissionDeniedError({
                    Allowed: false,
                    DomainName: RECORD_DIGEST_PERMISSIONS_DOMAIN,
                    ResourceType: DIGESTS_ENTITY,
                    ResourceID: null,
                    Action: 'Update',
                    Reason: DIGEST_NOT_FOUND_OR_DENIED_REASON,
                });
            }
            const rootEntity = resolved.digestType.EntityID ? md.EntityByID(resolved.digestType.EntityID) : undefined;
            const canUpdateRoot = Boolean(rootEntity?.GetUserPermisions(caller).CanUpdate);
            const hasBuilderRole = Boolean(
                resolved.digestType.BuilderRoleID &&
                RecordDigestSecurityService.UserHoldsRole(caller, resolved.digestType.BuilderRoleID)
            );
            if (!IsOwnerOrSystemUser(caller) && !hasBuilderRole && !canUpdateRoot) {
                throw new PermissionDeniedError({
                    Allowed: false,
                    DomainName: RECORD_DIGEST_PERMISSIONS_DOMAIN,
                    ResourceType: resolved.digestType.TypeKey || DIGESTS_ENTITY,
                    ResourceID: resolved.digest.ID,
                    Action: 'Update',
                    Reason: 'Resolving digest disambiguations requires Builder role or Update permission on the root entity',
                });
            }
            const originalJson = resolved.digest.PendingDisambiguationsJSON ?? '';
            const list = SafeJSONParse<RecordDigestDisambiguationCandidate[]>(originalJson) ?? [];
            const matches = list.filter((item) => item.CandidateID === input.CandidateID);
            if (matches.length === 0) {
                return { Resolved: false, RemainingPendingCount: list.filter((x) => x.Status === 'Pending').length };
            }
            if (matches.length > 1) {
                throw new Error(`Ambiguous CandidateID '${input.CandidateID}' matched ${matches.length} held candidates — refusing bulk resolution`);
            }
            if (matches[0].Status !== 'Pending') {
                return {
                    Resolved: false,
                    RemainingPendingCount: list.filter((x) => x.Status === 'Pending').length,
                };
            }
            const updated = list.map((item) => {
                if (item.CandidateID === input.CandidateID) {
                    return {
                        ...item,
                        Status: input.Decision === 'ConfirmSame' ? ('ConfirmedSame' as const) : ('ConfirmedDifferent' as const),
                        ResolvedByUserID: caller.ID,
                        ResolvedAtISO: new Date().toISOString(),
                        ResolutionNotes: input.Notes ?? null,
                    };
                }
                return item;
            });
            const updatedJson = JSON.stringify(updated);
            // H21: Cross-process atomic conditional compare-and-swap on DatabaseProviderBase so two
            // simultaneous conflicting decisions can never overwrite each other.
            if (md instanceof DatabaseProviderBase) {
                const digEntity = md.EntityByName(DIGESTS_ENTITY);
                if (digEntity) {
                    const table = md.QuoteSchemaAndView(digEntity.SchemaName, digEntity.BaseTable);
                    const q = (c: string) => md.QuoteIdentifier(c);
                    const p = (i: number) => md.BuildParameterPlaceholder(i);
                    const casSql =
                        md.PlatformKey === 'postgresql'
                            ? `UPDATE ${table} SET ${q('PendingDisambiguationsJSON')} = ${p(0)} WHERE ${q('ID')} = ${p(1)} AND ${q('PendingDisambiguationsJSON')} = ${p(2)} RETURNING ${q('ID')}`
                            : `DECLARE @out TABLE (${q('ID')} UNIQUEIDENTIFIER); UPDATE ${table} SET ${q('PendingDisambiguationsJSON')} = ${p(0)} OUTPUT INSERTED.${q('ID')} INTO @out WHERE ${q('ID')} = ${p(1)} AND ${q('PendingDisambiguationsJSON')} = ${p(2)}; SELECT ${q('ID')} FROM @out;`;
                    const casRows = await md.ExecuteSQL<{ ID: string }>(
                        casSql,
                        [updatedJson, resolved.digest.ID, originalJson],
                        { description: 'Atomic CAS update of PendingDisambiguationsJSON' },
                        systemUser,
                    );
                    if (!casRows || casRows.length !== 1) {
                        const fresh = await md.GetEntityObject<MJRecordDigestEntity>(DIGESTS_ENTITY, systemUser);
                        await fresh.Load(resolved.digest.ID);
                        const freshList = SafeJSONParse<RecordDigestDisambiguationCandidate[]>(fresh.PendingDisambiguationsJSON ?? '') ?? [];
                        return {
                            Resolved: false,
                            RemainingPendingCount: freshList.filter((x) => x.Status === 'Pending').length,
                        };
                    }
                    return {
                        Resolved: true,
                        RemainingPendingCount: updated.filter((x) => x.Status === 'Pending').length,
                    };
                }
            }
            resolved.digest.PendingDisambiguationsJSON = updatedJson;
            if (!(await resolved.digest.Save())) {
                throw new Error(`Failed saving disambiguation decision: ${resolved.digest.LatestResult?.CompleteMessage ?? 'unknown error'}`);
            }
            return {
                Resolved: true,
                RemainingPendingCount: updated.filter((x) => x.Status === 'Pending').length,
            };
        });
    }

    /**
     * Server-only helper returning a pinned `RecordDigestPersonaProjection` for MJ Forms
     * simulated respondents and Caliber practice sessions. Fails closed on revocation.
     */
    public async GetPersonaProjection(
        params: { ArtifactVersionID?: string; RecordDigestID?: string },
        caller: UserInfo,
        provider?: IMetadataProvider,
    ): Promise<RecordDigestPersonaProjection | null> {
        const res = await this.Get(
            { ArtifactVersionID: params.ArtifactVersionID, RecordDigestID: params.RecordDigestID },
            caller,
            provider,
        );
        if (!res.Authorized || !res.RecordDigestID || !res.DocumentID || !res.ArtifactVersionID || !res.MarkdownContent) {
            return null;
        }
        return {
            RecordDigestID: res.RecordDigestID,
            DocumentID: res.DocumentID,
            ArtifactVersionID: res.ArtifactVersionID,
            DigestTypeKey: res.DigestTypeKey ?? '',
            VersionNumber: res.VersionNumber ?? 1,
            AsOfAtISO: res.AsOfAt ?? new Date().toISOString(),
            MarkdownContent: res.MarkdownContent,
            SourceHash: res.SourceHash ?? '',
            EpochVector: res.EpochVector ?? {},
        };
    }

    // =========================================================================
    // Private 7-Step Pipeline Helpers
    // =========================================================================

    private async executeBuildPipeline(params: {
        input: RecordDigestGetOrBuildInput;
        caller: UserInfo;
        buildUser: UserInfo;
        systemUser: UserInfo;
        provider: IMetadataProvider;
        entityInfo: ReturnType<IMetadataProvider['EntityByName']> & {};
        digestType: MJRecordDigestTypeEntity;
        document: MJRecordDigestDocumentEntity;
        profile: RecordDigestProfileInput;
        maxCostOverrideUSD?: number;
        signal?: AbortSignal;
        processRunId?: string;
    }): Promise<RecordDigestInternalBuildOutput> {
        const { input, caller, buildUser, systemUser, provider, entityInfo, digestType, document, profile, maxCostOverrideUSD, signal } = params;
        const startedAt = new Date();
        const typeMaxCost = Number(digestType.MaxCostUSD ?? 0.5);
        const effectiveMaxCost = maxCostOverrideUSD != null
            ? Math.min(typeMaxCost, Math.max(0, maxCostOverrideUSD))
            : typeMaxCost;
        const limits: RecordDigestBuildLimits = {
            MaxCostUSD: effectiveMaxCost,
            MaxDurationSeconds: Number(digestType.MaxDurationSeconds ?? 60),
            MaxDepth: Number(digestType.MaxDepth ?? 2),
            MaxRecords: Number(digestType.MaxRecords ?? 50),
            IdentityMatchThreshold: Number(digestType.IdentityMatchThreshold ?? 0.85),
        };
        const deadlineEpochMs = startedAt.getTime() + limits.MaxDurationSeconds * 1000;

        const sources = await this.loadEnabledSources(digestType.ID, provider, systemUser);
        const recipeHash = ComputeRecipeHash({
            TypeKey: digestType.TypeKey,
            Revision: digestType.Revision,
            Purpose: digestType.Purpose,
            Instructions: digestType.Instructions,
            TargetWords: digestType.TargetWords,
            Sources: sources,
        });
        const policyHash = ComputeSha256Hex(`${digestType.ReaderRoleID}:${digestType.RunAsUserID}:${document.ProfileHash}`);

        if (signal?.aborted) {
            throw new RecordDigestBuildError('Record Digest build aborted before start', 0);
        }

        // H8: Acquire request ownership + document generation ownership ATOMICALLY under global document lock + DB row lock/tx!
        // Recover stale abandoned owners BEFORE joining, allocate generations monotonically across ALL statuses, and claim Pending request inside the same critical section!
        const docLock = getDigestLock(provider);
        const staleThresholdMs = Math.max(10_000, limits.MaxDurationSeconds * 2_000);
        const reservation = await docLock.Run(`doc:${document.ID}`, async () => {
            const txP = provider instanceof DatabaseProviderBase ? provider : null;
            return RunInEntityTransaction(txP, async () => {
                if (txP) {
                    await this.lockDigestDocumentRow(document.ID, txP, systemUser);
                }

                // 1. Recover any stale/abandoned active digest BEFORE checking joins (H8)!
                const existingActive = await this.findActiveDigestForDocument(document.ID, provider, systemUser);
                let liveActive: MJRecordDigestEntity | null = existingActive;
                if (existingActive) {
                    const ageMs = existingActive.StartedAt ? Date.now() - new Date(existingActive.StartedAt).getTime() : 0;
                    if (ageMs > staleThresholdMs) {
                        await this.tryMarkAbandonedDigestFailed(existingActive, document, provider, systemUser);
                        liveActive = null;
                    }
                }

                // 2. Recheck idempotency key inside lock so two independent providers with the same key NEVER double-build!
                const idemKey = input.IdempotencyKey?.trim();
                let reusableReqRow: MJRecordDigestRequestEntity | null = null;
                if (idemKey) {
                    const existingReq = await this.findRequestByIdempotency(caller.ID, idemKey, provider, systemUser);
                    if (existingReq) {
                        if (existingReq.Status === 'Completed' && existingReq.RecordDigestID) {
                            const existingDigest = await provider.GetEntityObject<MJRecordDigestEntity>(DIGESTS_ENTITY, systemUser);
                            if (await existingDigest.Load(existingReq.RecordDigestID)) {
                                const canonicalId = existingDigest.Status === 'Unchanged' && document.LatestDigestID ? document.LatestDigestID : existingDigest.ID;
                                const canonicalDigest = await provider.GetEntityObject<MJRecordDigestEntity>(DIGESTS_ENTITY, systemUser);
                                const targetDigest = (!UUIDsEqual(canonicalId, existingDigest.ID) && await canonicalDigest.Load(canonicalId)) ? canonicalDigest : existingDigest;
                                const cits = await this.loadCitations(targetDigest.ID, provider, systemUser);
                                return {
                                    kind: 'cached' as const,
                                    output: {
                                        ...this.toBuildOutput(targetDigest, document, true, cits.length),
                                        AttemptDigestID: existingDigest.ID,
                                        Status: existingDigest.Status === 'Unchanged' ? 'Unchanged' : targetDigest.Status,
                                        ActualCostUSD: 0,
                                    },
                                };
                            }
                        }
                        if ((existingReq.Status === 'Pending' || existingReq.Status === 'Joined') && existingReq.RecordDigestID) {
                            const ownerDigest = await provider.GetEntityObject<MJRecordDigestEntity>(DIGESTS_ENTITY, systemUser);
                            if (await ownerDigest.Load(existingReq.RecordDigestID)) {
                                // H8 & H3: If linked digest ALREADY published/completed before post-commit request bookkeeping finished,
                                // reconcile & return canonical content ($0) while preserving ownerDigest.ID as the charging generation!
                                if (ownerDigest.Status === 'Ready' || ownerDigest.Status === 'Limited' || ownerDigest.Status === 'Unchanged') {
                                    const canonicalId = ownerDigest.Status === 'Unchanged' && document.LatestDigestID ? document.LatestDigestID : ownerDigest.ID;
                                    const canonicalDigest = await provider.GetEntityObject<MJRecordDigestEntity>(DIGESTS_ENTITY, systemUser);
                                    const targetDigest = (!UUIDsEqual(canonicalId, ownerDigest.ID) && await canonicalDigest.Load(canonicalId)) ? canonicalDigest : ownerDigest;
                                    existingReq.RecordDigestID = ownerDigest.ID;
                                    existingReq.Status = 'Completed';
                                    existingReq.CompletedAt = existingReq.CompletedAt ?? new Date();
                                    await existingReq.Save().catch(() => undefined);
                                    const cits = await this.loadCitations(targetDigest.ID, provider, systemUser);
                                    return {
                                        kind: 'cached' as const,
                                        output: {
                                            ...this.toBuildOutput(targetDigest, document, true, cits.length),
                                            AttemptDigestID: ownerDigest.ID,
                                            Status: ownerDigest.Status === 'Unchanged' ? 'Unchanged' : targetDigest.Status,
                                            ActualCostUSD: 0,
                                        },
                                    };
                                }
                                const isActiveOwner = ownerDigest.Status === 'Queued' || ownerDigest.Status === 'Collecting' || ownerDigest.Status === 'Writing';
                                const ownerAgeMs = ownerDigest.StartedAt ? Date.now() - new Date(ownerDigest.StartedAt).getTime() : 0;
                                if (isActiveOwner && ownerAgeMs <= staleThresholdMs) {
                                    return { kind: 'join' as const, target: ownerDigest };
                                }
                                if (isActiveOwner && ownerAgeMs > staleThresholdMs) {
                                    await this.tryMarkAbandonedDigestFailed(ownerDigest, document, provider, systemUser);
                                }
                            }
                        }
                        reusableReqRow = existingReq;
                    }
                }

                // 3. If another live build is still active on this document, join it!
                if (liveActive) {
                    return { kind: 'join' as const, target: liveActive };
                }

                // 4. Allocate generation monotonically across ALL existing statuses (including Failed/Abandoned)!
                const freshDoc = await provider.GetEntityObject<MJRecordDigestDocumentEntity>(DIGEST_DOCUMENTS_ENTITY, systemUser);
                if (await freshDoc.Load(document.ID)) {
                    document.CurrentGeneration = freshDoc.CurrentGeneration;
                    document.LatestDigestID = freshDoc.LatestDigestID;
                    document.LatestArtifactVersionID = freshDoc.LatestArtifactVersionID;
                    document.ArtifactID = freshDoc.ArtifactID;
                    document.RecordArtifactID = freshDoc.RecordArtifactID;
                }
                const maxExistingGen = await this.getMaxDigestGenerationForDocument(document.ID, provider, systemUser);
                const nextGen = Math.max(Number(document.CurrentGeneration ?? 0), maxExistingGen) + 1;

                const dig = await provider.GetEntityObject<MJRecordDigestEntity>(DIGESTS_ENTITY, systemUser);
                dig.NewRecord();
                dig.DocumentID = document.ID;
                dig.RecordDigestTypeID = digestType.ID;
                dig.EntityID = entityInfo.ID;
                dig.RecordID = input.RecordID;
                dig.Generation = nextGen;
                dig.VersionNumber = 0;
                dig.RequestedByUserID = caller.ID;
                dig.BuiltAsUserID = buildUser.ID;
                dig.ProcessRunID = params.processRunId ?? null;
                dig.CheckpointJSON = JSON.stringify({
                    OwnerIdempotencyKey: idemKey ?? null,
                    OwnerProcessRunID: params.processRunId ?? null,
                });
                dig.ArtifactVersionID = null;
                dig.SourceHash = `pending:${nextGen}`;
                dig.RecipeHash = recipeHash;
                dig.PolicyHash = policyHash;
                dig.EpochVectorJSON = '{}';
                dig.Status = 'Collecting';
                dig.LimitReason = 'None';
                dig.EstimatedCostUSD = 0;
                dig.ActualCostUSD = 0;
                dig.RecordsExamined = 0;
                dig.SourceCount = sources.length;
                dig.StartedAt = startedAt;

                if (!(await dig.Save())) {
                    const winner = await this.findDigestByDocumentAndGeneration(document.ID, nextGen, provider, systemUser)
                        ?? (await this.findActiveDigestForDocument(document.ID, provider, systemUser));
                    if (winner) {
                        return { kind: 'join' as const, target: winner };
                    }
                    throw new RecordDigestBuildError(`Failed reserving Record Digest generation ${nextGen}: ${dig.LatestResult?.CompleteMessage ?? 'unknown error'}`, 0);
                }

                // 5. Claim idempotency request row atomically INSIDE the same reservation lock/tx!
                if (idemKey) {
                    const req = reusableReqRow ?? (await provider.GetEntityObject<MJRecordDigestRequestEntity>(DIGEST_REQUESTS_ENTITY, systemUser));
                    if (!reusableReqRow) {
                        req.NewRecord();
                        req.DocumentID = document.ID;
                        req.RequestedByUserID = caller.ID;
                        req.IdempotencyKey = idemKey;
                        req.MaxAgeSeconds = input.MaxAgeSeconds ?? null;
                        req.ForceRefresh = input.ForceRefresh === true;
                    }
                    req.RecordDigestID = dig.ID;
                    req.Status = 'Pending';
                    req.CompletedAt = null;
                    if (!(await req.Save())) {
                        // Clean up dig on request ownership save failure so no permanent Collecting row is stranded!
                        dig.Status = 'Failed';
                        dig.ErrorMessage = 'Failed claiming idempotency request ownership';
                        dig.CompletedAt = new Date();
                        await dig.Save().catch(() => undefined);
                        document.CurrentGeneration = Math.max(Number(document.CurrentGeneration ?? 0), nextGen);
                        await document.Save().catch(() => undefined);
                        throw new RecordDigestBuildError(`Failed persisting initial Record Digest Request: ${req.LatestResult?.CompleteMessage ?? 'unknown error'}`, 0, dig.ID);
                    }
                }

                return { kind: 'reserved' as const, activeDigest: dig, reservedGeneration: nextGen };
            });
        });

        if (reservation.kind === 'cached') {
            return reservation.output;
        }
        if (reservation.kind === 'join') {
            return this.joinCrossProcessBuild(reservation.target, input, document, caller, deadlineEpochMs, provider, systemUser);
        }

        const activeDigest = reservation.activeDigest;
        const reservedGeneration = reservation.reservedGeneration;
        let totalCostUSD = 0;
        let recordsExamined = 0;
        let limitReason: RecordDigestLimitReason = 'None';
        let costCeilingBreached = false;
        let publicationCommitted = false;

        try {
            // Enforce BuildUser ∩ ReaderRole audience intersection on root record fields (fail closed)
            const audienceUser = RecordDigestSecurityService.BuildAudiencePrincipal(digestType.ReaderRoleID, provider);
            if (!audienceUser) {
                throw new Error(`ReaderRoleID '${digestType.ReaderRoleID}' could not be resolved for audience intersection — failing closed`);
            }
            const rootFields = await this.loadRootRecordFields(entityInfo.Name, input.RecordID, buildUser, audienceUser, provider);
            const targetLabel = String(rootFields['Name'] ?? rootFields['Title'] ?? rootFields['Email'] ?? input.RecordID);

            const allEvidence: RecordDigestEvidenceItem[] = [];
            const allHeld: RecordDigestDisambiguationCandidate[] = [];
            const seenEvidenceIds = new Set<string>();
            const seenCandidateIds = new Set<string>();
            const revDeps: RecordDigestRevocationDependency[] = [
                { ScopeKind: 'Entity', ScopeKey: entityInfo.ID },
                { ScopeKind: 'Role', ScopeKey: digestType.ReaderRoleID },
                { ScopeKind: 'App', ScopeKey: digestType.OwnerApp },
                { ScopeKind: 'Subject', ScopeKey: `${entityInfo.ID}:${input.RecordID}` },
                { ScopeKind: 'Consent', ScopeKey: `${entityInfo.ID}:${input.RecordID}` },
                { ScopeKind: 'Purpose', ScopeKey: digestType.Purpose },
            ];

            for (const source of sources) {
                if (Date.now() > deadlineEpochMs) {
                    limitReason = 'Time Limit';
                    break;
                }
                const remainingCost = Math.max(0, limits.MaxCostUSD - totalCostUSD);
                const remainingRecords = Math.max(0, limits.MaxRecords - recordsExamined);
                if (remainingRecords <= 0) {
                    limitReason = 'Record Limit';
                    break;
                }
                const sourceCap = source.MaxCostUSD != null ? Math.max(0, Number(source.MaxCostUSD)) : remainingCost;
                const effectiveSourceAllowance = Math.min(remainingCost, sourceCap);
                if (remainingCost <= 0 && (source.MaxCostUSD ?? 0) > 0) {
                    limitReason = 'Cost Cap';
                    break;
                }
                if (profile.ExcludedSourceKeys?.some((k) => k.toLowerCase() === source.SourceKey.toLowerCase())) {
                    continue;
                }

                const srcProvider = RecordDigestSourceProviderRegistry.Instance.ResolveForSource(source);
                if (!srcProvider) {
                    continue;
                }
                const allowedFields = SafeJSONParse<string[]>(source.AllowedFieldsJSON ?? '') ?? [];
                const collectContext = {
                    DigestType: digestType,
                    Source: source,
                    TargetEntityID: entityInfo.ID,
                    TargetEntityName: entityInfo.Name,
                    TargetRecordID: input.RecordID,
                    TargetRecordFields: rootFields,
                    BuildUser: buildUser,
                    ReaderRoleID: digestType.ReaderRoleID,
                    Provider: provider,
                    Limits: limits,
                    RemainingCostUSD: effectiveSourceAllowance,
                    RemainingRecords: remainingRecords,
                    DeadlineEpochMs: deadlineEpochMs,
                    Profile: profile,
                    AllowedFields: allowedFields,
                };
                // H9: Enforce declared provider Estimate() upper-bound BEFORE executing paid collection!
                if (typeof srcProvider.Estimate === 'function') {
                    const estimate = await srcProvider.Estimate(collectContext);
                    const upperBoundUSD = Math.max(
                        Math.max(0, Number(estimate.EstimatedCostUSD ?? 0)),
                        Math.max(0, Number(estimate.MaxPossibleCostUSD ?? 0)),
                    );
                    if (upperBoundUSD > effectiveSourceAllowance + 1e-9 || totalCostUSD + upperBoundUSD > limits.MaxCostUSD + 1e-9) {
                        limitReason = 'Cost Cap';
                        costCeilingBreached = true;
                        break;
                    }
                }
                const srcResult = await srcProvider.Collect(collectContext);

                // H9: Account actual source spend ALWAYS, then reject over-budget source results BEFORE accepting evidence!
                const srcCost = Math.max(0, Number(srcResult.CostUSD ?? 0));
                totalCostUSD += srcCost;
                recordsExamined += Math.max(0, srcResult.RecordsExamined, srcResult.Evidence.length + srcResult.HeldCandidates.length);
                if (srcCost > effectiveSourceAllowance + 1e-9 || totalCostUSD > limits.MaxCostUSD + 1e-9) {
                    limitReason = 'Cost Cap';
                    costCeilingBreached = true;
                    break;
                }

                const sourceThreshold = Math.max(
                    Number(source.IdentityThreshold ?? limits.IdentityMatchThreshold),
                    limits.IdentityMatchThreshold,
                );
                for (const rawItem of srcResult.Evidence) {
                    const sanitizedExcerpt = SanitizeUntrustedEvidenceText(rawItem.ExcerptText);
                    // H12 & H14: Enforce identity threshold centrally and generate unambiguous injective CandidateIDs
                    if (rawItem.IdentityStatus !== 'Internal' && rawItem.ConfidenceScore < sourceThreshold) {
                        const canonicalCandId = BuildCanonicalCandidateID(source.OwnerApp, source.SourceKey, rawItem.EvidenceID);
                        if (seenCandidateIds.has(canonicalCandId)) {
                            throw new Error(`Duplicate canonical disambiguation candidate ID '${canonicalCandId}' from source '${source.SourceKey}'`);
                        }
                        seenCandidateIds.add(canonicalCandId);
                        allHeld.push({
                            CandidateID: canonicalCandId,
                            DisplayName: rawItem.Title,
                            SourceKey: source.SourceKey,
                            SourceURI: rawItem.SourceURI ?? null,
                            MatchScore: rawItem.ConfidenceScore,
                            Threshold: sourceThreshold,
                            Reason: `Candidate below identity threshold (${rawItem.ConfidenceScore.toFixed(2)} < ${sourceThreshold.toFixed(2)})`,
                            ExcerptPreview: sanitizedExcerpt.slice(0, 280),
                            Status: 'Pending',
                        });
                        continue;
                    }
                    const canonicalId = BuildCanonicalEvidenceID(source.OwnerApp, source.SourceKey, rawItem.SourceEntityID, rawItem.EvidenceID);
                    if (seenEvidenceIds.has(canonicalId)) {
                        continue;
                    }
                    seenEvidenceIds.add(canonicalId);
                    allEvidence.push({
                        ...rawItem,
                        EvidenceID: canonicalId,
                        SourceKey: source.SourceKey,
                        OwnerApp: source.OwnerApp,
                        ExcerptText: sanitizedExcerpt,
                    });
                }
                for (const cand of srcResult.HeldCandidates) {
                    // H14: ALWAYS encode from (OwnerApp, SourceKey, local CandidateID) — never skip via startsWith()!
                    const canonicalCandId = BuildCanonicalCandidateID(source.OwnerApp, source.SourceKey, cand.CandidateID);
                    if (seenCandidateIds.has(canonicalCandId)) {
                        throw new Error(`Duplicate canonical disambiguation candidate ID '${canonicalCandId}' from source '${source.SourceKey}'`);
                    }
                    seenCandidateIds.add(canonicalCandId);
                    allHeld.push({ ...cand, CandidateID: canonicalCandId, SourceKey: source.SourceKey });
                }

                revDeps.push(
                    { ScopeKind: 'App', ScopeKey: source.OwnerApp },
                    { ScopeKind: 'Source', ScopeKey: source.SourceKey },
                );
                if (srcResult.RevocationDependencies) {
                    revDeps.push(...srcResult.RevocationDependencies);
                }
                if (srcResult.LimitHit && srcResult.LimitHit !== 'None') {
                    limitReason = srcResult.LimitHit;
                    break;
                }
            }

            if (limitReason === 'None' && Date.now() > deadlineEpochMs) {
                limitReason = 'Time Limit';
            }

            // Include root record identity summary as baseline internal evidence if root fields exist
            if (Object.keys(rootFields).length > 0) {
                const rootExcerpt = SanitizeUntrustedEvidenceText(
                    Object.entries(rootFields)
                        .filter(([, v]) => v !== null && v !== undefined && String(v).trim().length > 0)
                        .slice(0, 10)
                        .map(([k, v]) => `${k}: ${String(v)}`)
                        .join('; '),
                );
                if (rootExcerpt) {
                    const rootLocator = `${entityInfo.Name}:${input.RecordID}`;
                    allEvidence.unshift({
                        EvidenceID: `root:${input.RecordID}`,
                        SourceKey: 'core.root-record',
                        SourceKind: 'ForeignKey',
                        OwnerApp: digestType.OwnerApp,
                        SourceEntityID: entityInfo.ID,
                        SourceEntityName: entityInfo.Name,
                        SourceRecordID: input.RecordID,
                        EvidenceLocator: rootLocator,
                        Title: `${entityInfo.Name} Root Profile`,
                        ExcerptText: rootExcerpt,
                        ObservedAtISO: startedAt.toISOString(),
                        TrustTier: 'High',
                        IdentityStatus: 'Internal',
                        ConfidenceScore: 1.0,
                        AccessRuleLabel: 'Authorized Root Record',
                        ContentFingerprint: ComputeSha256Hex(`${rootLocator}|${rootExcerpt}`),
                    });
                }
            }

            const epochVector = await RecordDigestSecurityService.CaptureEpochVector(revDeps, provider, systemUser);
            const sourceHash = ComputeCanonicalSourceHash({
                RootRecordFields: rootFields,
                Evidence: allEvidence,
                RecipeHash: recipeHash,
                PolicyHash: policyHash,
            });

            // Check cancellation BEFORE Step 4/5/6/7 transitions (H8, H20 & H25)
            if (await this.isBuildCancelled(activeDigest.ID, input, caller, provider, systemUser)) {
                const cancelledDigest = await this.finalizeCancelledBuild(activeDigest, document, reservedGeneration, totalCostUSD, recordsExamined, provider, systemUser);
                return { ...this.toBuildOutput(cancelledDigest, document, false, 0), Status: 'Cancelled', ActualCostUSD: totalCostUSD };
            }

            // Step 4: SourceHash unchanged check — skip synthesis ($0) and reuse existing ArtifactVersionID
            if (!costCeilingBreached && document.LatestDigestID) {
                const prev = await provider.GetEntityObject<MJRecordDigestEntity>(DIGESTS_ENTITY, systemUser);
                if ((await prev.Load(document.LatestDigestID)) && prev.SourceHash === sourceHash && prev.ArtifactVersionID) {
                    const prevEpochOk = (await RecordDigestSecurityService.VerifyEpochVectorCurrent(prev.EpochVectorJSON, provider, systemUser)).Authorized;
                    if (prevEpochOk && (prev.Status === 'Ready' || prev.Status === 'Limited')) {
                        const finalized = await this.finalizeReservedNonPublishingRun({
                            activeDigest,
                            document,
                            reservedGeneration,
                            status: 'Unchanged',
                            limitReason: 'None',
                            artifactVersionId: prev.ArtifactVersionID,
                            sourceHash,
                            recipeHash,
                            policyHash,
                            epochVector,
                            costUSD: totalCostUSD,
                            recordsExamined,
                            sourceCount: sources.length,
                            held: allHeld,
                            asOfAt: prev.AsOfAt ?? new Date(),
                            input,
                            caller,
                            provider,
                            systemUser,
                        });
                        if (!finalized) {
                            const cancelledDigest = await this.finalizeCancelledBuild(activeDigest, document, reservedGeneration, totalCostUSD, recordsExamined, provider, systemUser);
                            return { ...this.toBuildOutput(cancelledDigest, document, false, 0), Status: 'Cancelled', ActualCostUSD: totalCostUSD };
                        }
                        // H3: Link the request to finalized.ID (the Unchanged generation carrying totalCostUSD) rather than prev.ID!
                        await this.recordRequestOutcome(input, document.ID, finalized.ID, caller, 'Completed', provider, systemUser).catch(() => undefined);
                        const prevCitations = await this.loadCitations(prev.ID, provider, systemUser);
                        return {
                            RecordDigestID: prev.ID,
                            AttemptDigestID: finalized.ID,
                            DocumentID: document.ID,
                            ArtifactVersionID: prev.ArtifactVersionID,
                            ArtifactID: document.ArtifactID,
                            VersionNumber: prev.VersionNumber,
                            Status: 'Unchanged',
                            LimitReason: 'None',
                            SourceHash: prev.SourceHash,
                            ReusedExisting: true,
                            ActualCostUSD: totalCostUSD,
                            CitationCount: prevCitations.length,
                            PendingDisambiguationCount: allHeld.length,
                            AsOfAt: prev.AsOfAt ? new Date(prev.AsOfAt).toISOString() : null,
                        };
                    }
                }
            }

            // Step 5a: Hard cost ceiling check BEFORE writer synthesis (H9)
            const remainingForSynth = limits.MaxCostUSD - totalCostUSD;
            if (costCeilingBreached || remainingForSynth < -1e-9 || (limits.MaxCostUSD >= 0 && totalCostUSD + DEFAULT_SYNTHESIS_ESTIMATE_USD > limits.MaxCostUSD + 1e-9 && totalCostUSD > 0)) {
                limitReason = 'Cost Cap';
                costCeilingBreached = true;
            }

            // Step 5b: Refuse publication when hard cost ceiling breached OR when AllowPartialResults = false
            if (costCeilingBreached || (limitReason !== 'None' && !digestType.AllowPartialResults)) {
                const finalized = await this.finalizeReservedNonPublishingRun({
                    activeDigest,
                    document,
                    reservedGeneration,
                    status: 'Limited',
                    limitReason: costCeilingBreached ? 'Cost Cap' : limitReason,
                    artifactVersionId: null,
                    sourceHash,
                    recipeHash,
                    policyHash,
                    epochVector,
                    costUSD: totalCostUSD,
                    recordsExamined,
                    sourceCount: sources.length,
                    held: allHeld,
                    asOfAt: null,
                    input,
                    caller,
                    provider,
                    systemUser,
                });
                if (!finalized) {
                    const cancelledDigest = await this.finalizeCancelledBuild(activeDigest, document, reservedGeneration, totalCostUSD, recordsExamined, provider, systemUser);
                    return { ...this.toBuildOutput(cancelledDigest, document, false, 0), Status: 'Cancelled', ActualCostUSD: totalCostUSD };
                }
                await this.recordRequestOutcome(input, document.ID, finalized.ID, caller, 'Completed', provider, systemUser).catch(() => undefined);
                return this.toBuildOutput(finalized, document, false, 0);
            }

            // Step 6: Conditional locked transition Collecting -> Writing so Cancel() can NEVER be overwritten (H20) + check AbortSignal (H2)!
            if (signal?.aborted) {
                const cancelledDigest = await this.finalizeCancelledBuild(activeDigest, document, reservedGeneration, totalCostUSD, recordsExamined, provider, systemUser);
                return { ...this.toBuildOutput(cancelledDigest, document, false, 0), Status: 'Cancelled', ActualCostUSD: totalCostUSD };
            }
            const canWrite = await this.transitionActiveDigestToWriting(activeDigest.ID, document.ID, input, caller, provider, systemUser);
            if (!canWrite) {
                const cancelledDigest = await this.finalizeCancelledBuild(activeDigest, document, reservedGeneration, totalCostUSD, recordsExamined, provider, systemUser);
                return { ...this.toBuildOutput(cancelledDigest, document, false, 0), Status: 'Cancelled', ActualCostUSD: totalCostUSD };
            }

            const synth = await this.writer.Synthesize({
                DigestType: digestType,
                TargetEntityName: entityInfo.Name,
                TargetRecordID: input.RecordID,
                TargetRecordLabel: targetLabel,
                Evidence: allEvidence,
                Limits: {
                    ...limits,
                    MaxCostUSD: Math.max(0, limits.MaxCostUSD - totalCostUSD),
                },
            });
            totalCostUSD += Math.max(0, synth.CostUSD);
            if (totalCostUSD > limits.MaxCostUSD + 1e-9) {
                const finalized = await this.finalizeReservedNonPublishingRun({
                    activeDigest,
                    document,
                    reservedGeneration,
                    status: 'Limited',
                    limitReason: 'Cost Cap',
                    artifactVersionId: null,
                    sourceHash,
                    recipeHash,
                    policyHash,
                    epochVector,
                    costUSD: totalCostUSD,
                    recordsExamined,
                    sourceCount: sources.length,
                    held: allHeld,
                    asOfAt: null,
                    input,
                    caller,
                    provider,
                    systemUser,
                });
                if (!finalized) {
                    const cancelledDigest = await this.finalizeCancelledBuild(activeDigest, document, reservedGeneration, totalCostUSD, recordsExamined, provider, systemUser);
                    return { ...this.toBuildOutput(cancelledDigest, document, false, 0), Status: 'Cancelled', ActualCostUSD: totalCostUSD };
                }
                await this.recordRequestOutcome(input, document.ID, finalized.ID, caller, 'Completed', provider, systemUser).catch(() => undefined);
                return this.toBuildOutput(finalized, document, false, 0);
            }

            const validation = ValidateAndFilterClaims(synth.Draft, allEvidence);
            const asOfAt = new Date();
            const markdown = RenderCitedDigestMarkdown({
                Title: synth.Draft.Title,
                Summary: synth.Draft.Summary,
                AsOfAtISO: asOfAt.toISOString(),
                Validation: validation,
                HeldCandidateCount: allHeld.length,
                LimitReason: limitReason,
                SourceCount: sources.length,
                RecordsExamined: recordsExamined,
            });

            // Step 7: Final pre-publish epoch + cancellation check & atomic MJ Doc + Digest + Citations publication
            const preCommitEpoch = await RecordDigestSecurityService.VerifyEpochVectorCurrent(
                JSON.stringify(epochVector),
                provider,
                systemUser,
            );
            if (!preCommitEpoch.Authorized) {
                throw new Error(`Aborted publication because revocation epoch advanced during collection (${preCommitEpoch.DenialReason})`);
            }
            if (signal?.aborted || (await this.isBuildCancelled(activeDigest.ID, input, caller, provider, systemUser))) {
                const cancelledDigest = await this.finalizeCancelledBuild(activeDigest, document, reservedGeneration, totalCostUSD, recordsExamined, provider, systemUser);
                return { ...this.toBuildOutput(cancelledDigest, document, false, 0), Status: 'Cancelled', ActualCostUSD: totalCostUSD };
            }

            // H20 & H8: Serialize Step 7 publication under docLock + DB row lock + conditional terminal ownership check!
            const txProvider = provider instanceof DatabaseProviderBase ? provider : null;
            const published = await docLock.Run(`doc:${document.ID}`, () =>
                RunInEntityTransaction(txProvider, async () => {
                    if (txProvider) {
                        await this.lockDigestDocumentRow(document.ID, txProvider, systemUser);
                    }
                    if (await this.isBuildCancelled(activeDigest.ID, input, caller, provider, systemUser)) {
                        return null;
                    }
                    const artifactInfo = await this.ensureManagedArtifactAndPublishVersion({
                        document,
                        digestType,
                        entityId: entityInfo.ID,
                        recordId: input.RecordID,
                        targetLabel,
                        markdown,
                        systemUser,
                        provider,
                    });

                    const targetStatus: MJRecordDigestEntity['Status'] = limitReason === 'None' ? 'Ready' : 'Limited';
                    if (txProvider) {
                        const claimedTerminal = await this.tryConditionalSqlDigestStatusClaim(activeDigest.ID, targetStatus, txProvider, systemUser);
                        if (!claimedTerminal) {
                            throw new RecordDigestBuildError('ABORT_CANCELLED_PUBLICATION', totalCostUSD, activeDigest.ID);
                        }
                    }

                    const latestActive = await provider.GetEntityObject<MJRecordDigestEntity>(DIGESTS_ENTITY, systemUser);
                    const digest = (await latestActive.Load(activeDigest.ID)) ? latestActive : activeDigest;
                    if (digest.Status === 'Cancelled' || (await this.isBuildCancelled(activeDigest.ID, input, caller, provider, systemUser))) {
                        if (txProvider) {
                            throw new RecordDigestBuildError('ABORT_CANCELLED_PUBLICATION', totalCostUSD, activeDigest.ID);
                        }
                        return null;
                    }
                    digest.VersionNumber = artifactInfo.VersionNumber;
                    digest.ArtifactVersionID = artifactInfo.ArtifactVersionID;
                    digest.SourceHash = sourceHash;
                    digest.RecipeHash = recipeHash;
                    digest.PolicyHash = policyHash;
                    digest.EpochVectorJSON = JSON.stringify(epochVector);
                    digest.InputManifestJSON = JSON.stringify({
                        EvidenceIDs: allEvidence.map((e) => e.EvidenceID),
                        RejectedClaims: validation.RejectedClaims,
                    });
                    digest.PendingDisambiguationsJSON = allHeld.length > 0 ? JSON.stringify(allHeld) : null;
                    digest.Status = targetStatus;
                    digest.LimitReason = limitReason;
                    digest.EstimatedCostUSD = totalCostUSD;
                    digest.ActualCostUSD = totalCostUSD;
                    digest.RecordsExamined = recordsExamined;
                    digest.SourceCount = sources.length;
                    digest.CompletedAt = new Date();
                    digest.AsOfAt = asOfAt;
                    if (!(await digest.Save())) {
                        throw new Error(`Failed saving Record Digest: ${digest.LatestResult?.CompleteMessage ?? 'unknown error'}`);
                    }

                for (const cit of validation.Citations) {
                    const citRow = await provider.GetEntityObject<MJRecordDigestCitationEntity>(DIGEST_CITATIONS_ENTITY, systemUser);
                    citRow.NewRecord();
                    citRow.RecordDigestID = digest.ID;
                    citRow.ClaimNumber = cit.ClaimNumber;
                    citRow.Sequence = cit.Sequence;
                    citRow.SourceKey = cit.Evidence.SourceKey;
                    citRow.SourceKind = cit.Evidence.SourceKind;
                    citRow.OwnerApp = cit.Evidence.OwnerApp;
                    citRow.SourceEntityID = cit.Evidence.SourceEntityID ?? null;
                    citRow.SourceRecordID = cit.Evidence.SourceRecordID ?? null;
                    citRow.SourceURI = cit.Evidence.SourceURI ?? null;
                    citRow.EvidenceLocator = cit.Evidence.EvidenceLocator;
                    citRow.EvidenceFingerprint = cit.Evidence.ContentFingerprint;
                    citRow.ClaimText = cit.ClaimText;
                    citRow.ExcerptText = cit.Evidence.ExcerptText;
                    citRow.SourceDate = cit.Evidence.SourceDateISO ? new Date(cit.Evidence.SourceDateISO) : null;
                    citRow.ObservedAt = new Date(cit.Evidence.ObservedAtISO);
                    citRow.IdentityStatus = cit.Evidence.IdentityStatus;
                    citRow.ConfidenceScore = cit.Evidence.ConfidenceScore;
                    citRow.TrustTier = cit.Evidence.TrustTier;
                    citRow.AccessRuleLabel = cit.Evidence.AccessRuleLabel;
                    citRow.ConflictDisposition = cit.ConflictDisposition ?? null;
                    if (!(await citRow.Save())) {
                        throw new Error(`Failed saving Record Digest Citation: ${citRow.LatestResult?.CompleteMessage ?? 'unknown error'}`);
                    }
                }

                document.CurrentGeneration = Math.max(Number(document.CurrentGeneration ?? 0), reservedGeneration);
                document.ArtifactID = artifactInfo.ArtifactID;
                document.RecordArtifactID = artifactInfo.RecordArtifactID;
                document.LatestDigestID = digest.ID;
                document.LatestArtifactVersionID = artifactInfo.ArtifactVersionID;
                if (!(await document.Save())) {
                    throw new Error(`Failed updating Record Digest Document: ${document.LatestResult?.CompleteMessage ?? 'unknown error'}`);
                }
                    return digest;
                }),
            );

            if (!published) {
                const cancelledDigest = await this.finalizeCancelledBuild(activeDigest, document, reservedGeneration, totalCostUSD, recordsExamined, provider, systemUser);
                return { ...this.toBuildOutput(cancelledDigest, document, false, 0), Status: 'Cancelled', ActualCostUSD: totalCostUSD };
            }

            // H23 & H8: Publication has committed! Isolate post-commit request bookkeeping so a transient request-save error NEVER corrupts the published digest!
            publicationCommitted = true;
            try {
                await this.recordRequestOutcome(input, document.ID, published.ID, caller, 'Completed', provider, systemUser);
            } catch (postCommitErr) {
                LogError(`RecordDigestEngine: post-publish request bookkeeping failed for digest '${published.ID}' (published artifact preserved): ${postCommitErr instanceof Error ? postCommitErr.message : String(postCommitErr)}`);
            }
            return this.toBuildOutput(published, document, false, validation.Citations.length);
        } catch (error) {
            if (error instanceof RecordDigestBuildError && error.message === 'ABORT_CANCELLED_PUBLICATION') {
                const cancelledDigest = await this.finalizeCancelledBuild(activeDigest, document, reservedGeneration, totalCostUSD, recordsExamined, provider, systemUser);
                return { ...this.toBuildOutput(cancelledDigest, document, false, 0), Status: 'Cancelled', ActualCostUSD: totalCostUSD };
            }
            // H23: NEVER mutate an already-published digest!
            if (publicationCommitted) {
                throw error;
            }
            // H20, H8 & H21: Use conditional terminal ownership when marking Failed so a committed Cancel() is NEVER overwritten!
            const message = error instanceof Error ? error.message : String(error);
            try {
                const cleanupLock = getDigestLock(provider);
                const failureOutcome = await cleanupLock.Run(`doc:${document.ID}`, async () => {
                    const now = new Date();
                    if (provider instanceof DatabaseProviderBase) {
                        const claimedFailed = await this.tryConditionalSqlDigestStatusClaim(activeDigest.ID, 'Failed', provider, systemUser);
                        if (claimedFailed) {
                            await this.tryConditionalSqlDigestMetadataUpdate({
                                activeDigestId: activeDigest.ID,
                                expectedStatus: 'Failed',
                                errorMessage: message,
                                actualCostUSD: totalCostUSD,
                                recordsExamined,
                                completedAt: now,
                                provider,
                                systemUser,
                            });
                            document.CurrentGeneration = Math.max(Number(document.CurrentGeneration ?? 0), reservedGeneration);
                            await document.Save().catch(() => undefined);
                            return 'Failed' as const;
                        }
                        // Cancellation (or another terminal transition) already won — record incurred cost ONLY if Cancelled, NEVER overwrite Status!
                        await this.tryConditionalSqlDigestMetadataUpdate({
                            activeDigestId: activeDigest.ID,
                            expectedStatus: 'Cancelled',
                            actualCostUSD: totalCostUSD,
                            recordsExamined,
                            completedAt: now,
                            provider,
                            systemUser,
                        });
                        document.CurrentGeneration = Math.max(Number(document.CurrentGeneration ?? 0), reservedGeneration);
                        await document.Save().catch(() => undefined);
                        return 'PreservedTerminal' as const;
                    }

                    const reload = await provider.GetEntityObject<MJRecordDigestEntity>(DIGESTS_ENTITY, systemUser);
                    const target = (await reload.Load(activeDigest.ID)) ? reload : activeDigest;
                    const alreadyCancelled = target.Status === 'Cancelled'
                        || await this.isBuildCancelled(activeDigest.ID, input, caller, provider, systemUser);
                    if (alreadyCancelled) {
                        target.Status = 'Cancelled';
                        target.ActualCostUSD = totalCostUSD;
                        target.RecordsExamined = recordsExamined;
                        target.CompletedAt = target.CompletedAt ?? now;
                        await target.Save().catch(() => undefined);
                        document.CurrentGeneration = Math.max(Number(document.CurrentGeneration ?? 0), reservedGeneration);
                        await document.Save().catch(() => undefined);
                        return 'PreservedTerminal' as const;
                    }
                    if (target.Status === 'Queued' || target.Status === 'Collecting' || target.Status === 'Writing') {
                        target.Status = 'Failed';
                        target.ErrorMessage = message;
                        target.ActualCostUSD = totalCostUSD;
                        target.RecordsExamined = recordsExamined;
                        target.CompletedAt = now;
                        await target.Save();
                        document.CurrentGeneration = Math.max(Number(document.CurrentGeneration ?? 0), reservedGeneration);
                        await document.Save().catch(() => undefined);
                        return 'Failed' as const;
                    }
                    return 'PreservedTerminal' as const;
                });

                if (failureOutcome === 'Failed') {
                    await this.recordRequestOutcome(input, document.ID, activeDigest.ID, caller, 'Failed', provider, systemUser).catch(() => undefined);
                } else {
                    await this.recordRequestOutcome(input, document.ID, activeDigest.ID, caller, 'Cancelled', provider, systemUser).catch(() => undefined);
                }
            } catch (cleanupErr) {
                LogError(`RecordDigestEngine: cleanup failed after build error: ${cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr)}`);
            }
            throw new RecordDigestBuildError(message, totalCostUSD, activeDigest.ID);
        }
    }

    private async lockDigestDocumentRow(
        documentId: string,
        provider: DatabaseProviderBase,
        systemUser: UserInfo,
    ): Promise<void> {
        const entity = provider.EntityByName(DIGEST_DOCUMENTS_ENTITY);
        if (!entity) return;
        const table = provider.QuoteSchemaAndView(entity.SchemaName, entity.BaseTable);
        const idCol = provider.QuoteIdentifier('ID');
        const where = `WHERE ${idCol} = ${provider.BuildParameterPlaceholder(0)}`;
        const sql = provider.PlatformKey === 'postgresql'
            ? `SELECT ${idCol} FROM ${table} ${where} FOR UPDATE`
            : `SELECT ${idCol} FROM ${table} WITH (UPDLOCK, ROWLOCK) ${where}`;
        await provider.ExecuteSQL<{ ID: string }>(sql, [documentId], { description: 'Lock RecordDigestDocument' }, systemUser);
    }

    private async getMaxDigestGenerationForDocument(
        documentId: string,
        provider: IMetadataProvider,
        systemUser: UserInfo,
    ): Promise<number> {
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<{ Generation: number }>(
            {
                EntityName: DIGESTS_ENTITY,
                Fields: ['Generation'],
                ExtraFilter: `DocumentID = '${EscapeSQLString(documentId)}'`,
                OrderBy: 'Generation DESC',
                MaxRows: 1,
                ResultType: 'simple',
                BypassCache: true,
            },
            systemUser,
        );
        if (!res.Success || !res.Results || res.Results.length === 0) {
            return 0;
        }
        return Number(res.Results[0].Generation ?? 0);
    }

    private async transitionActiveDigestToWriting(
        activeDigestId: string,
        documentId: string,
        input: RecordDigestGetOrBuildInput,
        caller: UserInfo,
        provider: IMetadataProvider,
        systemUser: UserInfo,
    ): Promise<boolean> {
        const docLock = getDigestLock(provider);
        return docLock.Run(`doc:${documentId}`, async () => {
            if (await this.isBuildCancelled(activeDigestId, input, caller, provider, systemUser)) {
                return false;
            }
            if (provider instanceof DatabaseProviderBase) {
                const entity = provider.EntityByName(DIGESTS_ENTITY);
                if (entity) {
                    const table = provider.QuoteSchemaAndView(entity.SchemaName, entity.BaseTable);
                    const q = (c: string) => provider.QuoteIdentifier(c);
                    const p = (i: number) => provider.BuildParameterPlaceholder(i);
                    const sql = provider.PlatformKey === 'postgresql'
                        ? `UPDATE ${table} SET ${q('Status')} = 'Writing' WHERE ${q('ID')} = ${p(0)} AND ${q('Status')} IN ('Queued', 'Collecting') RETURNING ${q('ID')}`
                        : `DECLARE @out TABLE (ID UNIQUEIDENTIFIER); UPDATE ${table} SET ${q('Status')} = 'Writing' OUTPUT INSERTED.${q('ID')} INTO @out WHERE ${q('ID')} = ${p(0)} AND ${q('Status')} IN ('Queued', 'Collecting'); SELECT ID FROM @out`;
                    const rows = await provider.ExecuteSQL<{ ID: string }>(sql, [activeDigestId], { description: 'Transition RecordDigest to Writing' }, systemUser);
                    return Array.isArray(rows) && rows.length === 1;
                }
            }
            const fresh = await provider.GetEntityObject<MJRecordDigestEntity>(DIGESTS_ENTITY, systemUser);
            if (!(await fresh.Load(activeDigestId))) return false;
            if (fresh.Status !== 'Queued' && fresh.Status !== 'Collecting') {
                return false;
            }
            fresh.Status = 'Writing';
            return await fresh.Save();
        });
    }

    private async findActiveDigestForDocument(
        documentId: string,
        provider: IMetadataProvider,
        systemUser: UserInfo,
    ): Promise<MJRecordDigestEntity | null> {
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<MJRecordDigestEntity>(
            {
                EntityName: DIGESTS_ENTITY,
                ExtraFilter: `DocumentID = '${EscapeSQLString(documentId)}' AND Status IN ('Queued', 'Collecting', 'Writing')`,
                OrderBy: 'Generation DESC',
                MaxRows: 1,
                ResultType: 'entity_object',
                BypassCache: true,
            },
            systemUser,
        );
        return res.Success && res.Results && res.Results.length > 0 ? res.Results[0] : null;
    }

    private async findDigestByDocumentAndGeneration(
        documentId: string,
        generation: number,
        provider: IMetadataProvider,
        systemUser: UserInfo,
    ): Promise<MJRecordDigestEntity | null> {
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<MJRecordDigestEntity>(
            {
                EntityName: DIGESTS_ENTITY,
                ExtraFilter: `DocumentID = '${EscapeSQLString(documentId)}' AND Generation = ${Math.floor(generation)}`,
                MaxRows: 1,
                ResultType: 'entity_object',
                BypassCache: true,
            },
            systemUser,
        );
        return res.Success && res.Results && res.Results.length > 0 ? res.Results[0] : null;
    }

    private async joinCrossProcessBuild(
        activeDigest: MJRecordDigestEntity,
        input: RecordDigestGetOrBuildInput,
        document: MJRecordDigestDocumentEntity,
        caller: UserInfo,
        deadlineEpochMs: number,
        provider: IMetadataProvider,
        systemUser: UserInfo,
    ): Promise<RecordDigestInternalBuildOutput> {
        await this.recordRequestOutcome(input, document.ID, activeDigest.ID, caller, 'Joined', provider, systemUser);
        let current = activeDigest;
        while (
            (current.Status === 'Queued' || current.Status === 'Collecting' || current.Status === 'Writing')
            && Date.now() < deadlineEpochMs
        ) {
            await new Promise((resolve) => setTimeout(resolve, ACTIVE_DIGEST_POLL_INTERVAL_MS));
            const next = await provider.GetEntityObject<MJRecordDigestEntity>(DIGESTS_ENTITY, systemUser);
            if (await next.Load(activeDigest.ID)) {
                current = next;
            } else {
                break;
            }
        }
        const reloadedDoc = await provider.GetEntityObject<MJRecordDigestDocumentEntity>(DIGEST_DOCUMENTS_ENTITY, systemUser);
        const docToUse = (await reloadedDoc.Load(document.ID)) ? reloadedDoc : document;

        if (current.Status === 'Failed') {
            await this.recordRequestOutcome(input, document.ID, current.ID, caller, 'Failed', provider, systemUser).catch(() => undefined);
            throw new RecordDigestBuildError(current.ErrorMessage ?? 'Joined Record Digest build failed', 0, current.ID);
        }
        if (current.Status === 'Cancelled') {
            await this.recordRequestOutcome(input, document.ID, current.ID, caller, 'Cancelled', provider, systemUser).catch(() => undefined);
            return { ...this.toBuildOutput(current, docToUse, true, 0), Status: 'Cancelled', ActualCostUSD: 0 };
        }
        // H22: Require a recognized terminal status before completing a join; NEVER complete an active/timed-out build!
        if (current.Status !== 'Ready' && current.Status !== 'Limited' && current.Status !== 'Unchanged') {
            throw new RecordDigestBuildError(
                `Timed out waiting for active Record Digest '${current.ID}' (status: ${current.Status})`,
                0,
                current.ID,
            );
        }
        const canonicalId = current.Status === 'Unchanged' && docToUse.LatestDigestID ? docToUse.LatestDigestID : current.ID;
        const finalDigest = await provider.GetEntityObject<MJRecordDigestEntity>(DIGESTS_ENTITY, systemUser);
        const resolvedDigest = (await finalDigest.Load(canonicalId)) ? finalDigest : current;
        const citations = await this.loadCitations(resolvedDigest.ID, provider, systemUser);
        await this.recordRequestOutcome(input, document.ID, resolvedDigest.ID, caller, 'Completed', provider, systemUser).catch(() => undefined);
        return {
            ...this.toBuildOutput(resolvedDigest, docToUse, true, citations.length),
            ReusedExisting: true,
            ActualCostUSD: 0,
        };
    }

    private async isBuildCancelled(
        activeDigestId: string,
        input: RecordDigestGetOrBuildInput,
        caller: UserInfo,
        provider: IMetadataProvider,
        systemUser: UserInfo,
    ): Promise<boolean> {
        const d = await provider.GetEntityObject<MJRecordDigestEntity>(DIGESTS_ENTITY, systemUser);
        if ((await d.Load(activeDigestId)) && d.Status === 'Cancelled') {
            return true;
        }
        const key = input.IdempotencyKey?.trim();
        if (key) {
            const req = await this.findRequestByIdempotency(caller.ID, key, provider, systemUser);
            if (req && req.Status === 'Cancelled') {
                return true;
            }
        }
        return false;
    }

    /**
     * H20: Conditionally marks an abandoned active generation as Failed so a concurrent Cancel()
     * or terminal publication is NEVER overwritten!
     */
    private async tryMarkAbandonedDigestFailed(
        digest: MJRecordDigestEntity,
        document: MJRecordDigestDocumentEntity,
        provider: IMetadataProvider,
        systemUser: UserInfo,
    ): Promise<boolean> {
        const now = new Date();
        let marked = false;
        if (provider instanceof DatabaseProviderBase) {
            const claimed = await this.tryConditionalSqlDigestStatusClaim(digest.ID, 'Failed', provider, systemUser);
            if (claimed) {
                await this.tryConditionalSqlDigestMetadataUpdate({
                    activeDigestId: digest.ID,
                    expectedStatus: 'Failed',
                    errorMessage: 'Recovered abandoned active Record Digest generation',
                    completedAt: now,
                    provider,
                    systemUser,
                });
                marked = true;
            }
        } else {
            const fresh = await provider.GetEntityObject<MJRecordDigestEntity>(DIGESTS_ENTITY, systemUser);
            const target = (await fresh.Load(digest.ID)) ? fresh : digest;
            if (target.Status === 'Queued' || target.Status === 'Collecting' || target.Status === 'Writing') {
                target.Status = 'Failed';
                target.ErrorMessage = 'Recovered abandoned active Record Digest generation';
                target.CompletedAt = now;
                marked = await target.Save().catch(() => false);
            }
        }
        document.CurrentGeneration = Math.max(Number(document.CurrentGeneration ?? 0), Number(digest.Generation ?? 0));
        await document.Save().catch(() => undefined);
        return marked;
    }

    private async finalizeCancelledBuild(
        activeDigest: MJRecordDigestEntity,
        document: MJRecordDigestDocumentEntity,
        reservedGeneration: number,
        totalCostUSD: number,
        recordsExamined: number,
        provider: IMetadataProvider,
        systemUser: UserInfo,
    ): Promise<MJRecordDigestEntity> {
        const now = new Date();
        if (provider instanceof DatabaseProviderBase) {
            await this.tryConditionalSqlDigestStatusClaim(activeDigest.ID, 'Cancelled', provider, systemUser);
            await this.tryConditionalSqlDigestMetadataUpdate({
                activeDigestId: activeDigest.ID,
                expectedStatus: 'Cancelled',
                actualCostUSD: totalCostUSD,
                recordsExamined,
                completedAt: now,
                provider,
                systemUser,
            });
            await this.cancelLinkedRequestsForDigest(activeDigest.ID, provider, systemUser).catch(() => undefined);
            document.CurrentGeneration = Math.max(Number(document.CurrentGeneration ?? 0), reservedGeneration);
            await document.Save().catch(() => undefined);
            const reload = await provider.GetEntityObject<MJRecordDigestEntity>(DIGESTS_ENTITY, systemUser);
            return (await reload.Load(activeDigest.ID)) ? reload : activeDigest;
        }
        const reload = await provider.GetEntityObject<MJRecordDigestEntity>(DIGESTS_ENTITY, systemUser);
        const target = (await reload.Load(activeDigest.ID)) ? reload : activeDigest;
        if (target.Status === 'Queued' || target.Status === 'Collecting' || target.Status === 'Writing' || target.Status === 'Cancelled') {
            target.Status = 'Cancelled';
            target.ActualCostUSD = totalCostUSD;
            target.RecordsExamined = recordsExamined;
            target.CompletedAt = target.CompletedAt ?? now;
            await target.Save();
        }
        await this.cancelLinkedRequestsForDigest(activeDigest.ID, provider, systemUser).catch(() => undefined);
        document.CurrentGeneration = Math.max(Number(document.CurrentGeneration ?? 0), reservedGeneration);
        await document.Save();
        return target;
    }

    private async tryConditionalSqlDigestStatusClaim(
        activeDigestId: string,
        nextStatus: string,
        provider: DatabaseProviderBase,
        systemUser: UserInfo,
    ): Promise<boolean> {
        const entity = provider.EntityByName(DIGESTS_ENTITY);
        if (!entity) return true;
        const table = provider.QuoteSchemaAndView(entity.SchemaName, entity.BaseTable);
        const q = (c: string) => provider.QuoteIdentifier(c);
        const p = (i: number) => provider.BuildParameterPlaceholder(i);
        const sql = provider.PlatformKey === 'postgresql'
            ? `UPDATE ${table} SET ${q('Status')} = ${p(0)} WHERE ${q('ID')} = ${p(1)} AND ${q('Status')} IN ('Queued', 'Collecting', 'Writing') RETURNING ${q('ID')}`
            : `DECLARE @out TABLE (ID UNIQUEIDENTIFIER); UPDATE ${table} SET ${q('Status')} = ${p(0)} OUTPUT INSERTED.${q('ID')} INTO @out WHERE ${q('ID')} = ${p(1)} AND ${q('Status')} IN ('Queued', 'Collecting', 'Writing'); SELECT ID FROM @out`;
        const rows = await provider.ExecuteSQL<{ ID: string }>(sql, [nextStatus, activeDigestId], { description: 'Conditional RecordDigest terminal transition' }, systemUser);
        return Array.isArray(rows) && rows.length === 1;
    }

    /** H20: Updates terminal digest telemetry ONLY when the persisted Status still equals expectedStatus. */
    private async tryConditionalSqlDigestMetadataUpdate(params: {
        activeDigestId: string;
        expectedStatus: string;
        errorMessage?: string;
        actualCostUSD?: number;
        recordsExamined?: number;
        completedAt?: Date;
        provider: DatabaseProviderBase;
        systemUser: UserInfo;
    }): Promise<void> {
        const entity = params.provider.EntityByName(DIGESTS_ENTITY);
        if (!entity) return;
        const table = params.provider.QuoteSchemaAndView(entity.SchemaName, entity.BaseTable);
        const q = (c: string) => params.provider.QuoteIdentifier(c);
        const p = (i: number) => params.provider.BuildParameterPlaceholder(i);

        const sets: string[] = [];
        const args: unknown[] = [];
        if (params.errorMessage !== undefined) {
            sets.push(`${q('ErrorMessage')} = ${p(args.length)}`);
            args.push(params.errorMessage);
        }
        if (params.actualCostUSD !== undefined) {
            sets.push(`${q('ActualCostUSD')} = ${p(args.length)}`);
            args.push(params.actualCostUSD);
        }
        if (params.recordsExamined !== undefined) {
            sets.push(`${q('RecordsExamined')} = ${p(args.length)}`);
            args.push(params.recordsExamined);
        }
        if (params.completedAt !== undefined) {
            sets.push(`${q('CompletedAt')} = COALESCE(${q('CompletedAt')}, ${p(args.length)})`);
            args.push(params.completedAt);
        }
        if (sets.length === 0) return;

        const idIdx = args.length;
        args.push(params.activeDigestId);
        const statusIdx = args.length;
        args.push(params.expectedStatus);
        const sql = `UPDATE ${table} SET ${sets.join(', ')} WHERE ${q('ID')} = ${p(idIdx)} AND ${q('Status')} = ${p(statusIdx)}`;
        await params.provider.ExecuteSQL(sql, args, { description: 'Conditional RecordDigest terminal metadata update' }, params.systemUser);
    }

    /** H20: Marks any active Pending/Joined requests linked to a cancelled digest as Cancelled. */
    private async cancelLinkedRequestsForDigest(
        digestId: string,
        provider: IMetadataProvider,
        systemUser: UserInfo,
    ): Promise<void> {
        const now = new Date();
        if (provider instanceof DatabaseProviderBase) {
            const entity = provider.EntityByName(DIGEST_REQUESTS_ENTITY);
            if (entity) {
                const table = provider.QuoteSchemaAndView(entity.SchemaName, entity.BaseTable);
                const q = (c: string) => provider.QuoteIdentifier(c);
                const p = (i: number) => provider.BuildParameterPlaceholder(i);
                const sql = `UPDATE ${table} SET ${q('Status')} = 'Cancelled', ${q('CompletedAt')} = COALESCE(${q('CompletedAt')}, ${p(0)}) WHERE ${q('RecordDigestID')} = ${p(1)} AND ${q('Status')} IN ('Pending', 'Joined')`;
                await provider.ExecuteSQL(sql, [now, digestId], { description: 'Cancel linked RecordDigestRequests' }, systemUser);
                return;
            }
        }
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<MJRecordDigestRequestEntity>(
            {
                EntityName: DIGEST_REQUESTS_ENTITY,
                ExtraFilter: `RecordDigestID = '${EscapeSQLString(digestId)}' AND Status IN ('Pending', 'Joined')`,
                ResultType: 'entity_object',
                BypassCache: true,
            },
            systemUser,
        );
        if (res.Success && res.Results) {
            for (const req of res.Results) {
                req.Status = 'Cancelled';
                req.CompletedAt = req.CompletedAt ?? now;
                await req.Save().catch(() => undefined);
            }
        }
    }

    private async finalizeReservedNonPublishingRun(params: {
        activeDigest: MJRecordDigestEntity;
        document: MJRecordDigestDocumentEntity;
        reservedGeneration: number;
        status: MJRecordDigestEntity['Status'];
        limitReason: RecordDigestLimitReason;
        artifactVersionId: string | null;
        sourceHash: string;
        recipeHash: string;
        policyHash: string;
        epochVector: RecordDigestEpochVector;
        costUSD: number;
        recordsExamined: number;
        sourceCount: number;
        held: RecordDigestDisambiguationCandidate[];
        asOfAt: Date | null;
        input: RecordDigestGetOrBuildInput;
        caller: UserInfo;
        provider: IMetadataProvider;
        systemUser: UserInfo;
    }): Promise<MJRecordDigestEntity | null> {
        const docLock = getDigestLock(params.provider);
        return docLock.Run(`doc:${params.document.ID}`, async () => {
            if (await this.isBuildCancelled(params.activeDigest.ID, params.input, params.caller, params.provider, params.systemUser)) {
                return null;
            }
            if (params.provider instanceof DatabaseProviderBase) {
                const claimed = await this.tryConditionalSqlDigestStatusClaim(params.activeDigest.ID, params.status, params.provider, params.systemUser);
                if (!claimed) {
                    return null;
                }
            }
            const fresh = await params.provider.GetEntityObject<MJRecordDigestEntity>(DIGESTS_ENTITY, params.systemUser);
            const row = (await fresh.Load(params.activeDigest.ID)) ? fresh : params.activeDigest;
            if (row.Status === 'Cancelled') {
                return null;
            }
            row.VersionNumber = 0;
            row.ArtifactVersionID = params.artifactVersionId;
            row.SourceHash = params.sourceHash;
            row.RecipeHash = params.recipeHash;
            row.PolicyHash = params.policyHash;
            row.EpochVectorJSON = JSON.stringify(params.epochVector);
            row.PendingDisambiguationsJSON = params.held.length > 0 ? JSON.stringify(params.held) : null;
            row.Status = params.status;
            row.LimitReason = params.limitReason;
            row.EstimatedCostUSD = params.costUSD;
            row.ActualCostUSD = params.costUSD;
            row.RecordsExamined = params.recordsExamined;
            row.SourceCount = params.sourceCount;
            row.CompletedAt = new Date();
            if (params.asOfAt) {
                row.AsOfAt = params.asOfAt;
            }
            await row.Save();
            params.document.CurrentGeneration = Math.max(Number(params.document.CurrentGeneration ?? 0), params.reservedGeneration);
            await params.document.Save();
            return row;
        });
    }

    private async ensureManagedArtifactAndPublishVersion(params: {
        document: MJRecordDigestDocumentEntity;
        digestType: MJRecordDigestTypeEntity;
        entityId: string;
        recordId: string;
        targetLabel: string;
        markdown: string;
        systemUser: UserInfo;
        provider: IMetadataProvider;
    }): Promise<{ ArtifactID: string; ArtifactVersionID: string; RecordArtifactID: string; VersionNumber: number }> {
        const { document, digestType, entityId, recordId, targetLabel, markdown, systemUser, provider } = params;
        const digestDocEntity = provider.EntityByName(DIGEST_DOCUMENTS_ENTITY);
        if (!digestDocEntity) {
            throw new Error(`Entity '${DIGEST_DOCUMENTS_ENTITY}' not found in metadata`);
        }

        let artifactId = document.ArtifactID;
        if (!artifactId) {
            const mdType = await this.resolveMarkdownArtifactType(provider, systemUser);
            const envId = await this.resolveDefaultEnvironmentId(provider, systemUser);
            const art = await provider.GetEntityObject<MJArtifactEntity>('MJ: Artifacts', systemUser);
            art.NewRecord();
            art.EnvironmentID = envId;
            art.Name = `${digestType.Name} — ${targetLabel}`.slice(0, 255);
            art.Description = `Managed Record Digest (${digestType.TypeKey}) — No-Index Protected`;
            art.TypeID = mdType.ID;
            art.UserID = systemUser.ID;
            art.Visibility = 'System Only';
            art.DelegateEntityID = digestDocEntity.ID;
            art.DelegateRecordID = document.ID;
            if (!(await art.Save())) {
                throw new Error(`Failed creating managed Artifact: ${art.LatestResult?.CompleteMessage ?? 'unknown error'}`);
            }
            artifactId = art.ID;
        }

        const nextVersionNumber = (await this.getLatestArtifactVersionNumber(artifactId, provider, systemUser)) + 1;
        const ver = await provider.GetEntityObject<MJArtifactVersionEntity>('MJ: Artifact Versions', systemUser);
        ver.NewRecord();
        ver.ArtifactID = artifactId;
        ver.VersionNumber = nextVersionNumber;
        ver.Content = markdown;
        ver.ContentMode = 'Text';
        ver.MimeType = 'text/markdown';
        ver.ContentHash = ComputeSha256Hex(markdown);
        ver.ContentSizeBytes = new TextEncoder().encode(markdown).length;
        ver.UserID = systemUser.ID;
        if (!(await ver.Save())) {
            throw new Error(`Failed creating Artifact Version: ${ver.LatestResult?.CompleteMessage ?? 'unknown error'}`);
        }

        let recordArtifactId = document.RecordArtifactID;
        if (!recordArtifactId) {
            const ra = await provider.GetEntityObject<MJRecordArtifactEntity>('MJ: Record Artifacts', systemUser);
            ra.NewRecord();
            ra.EntityID = entityId;
            ra.RecordID = recordId;
            ra.ArtifactID = artifactId;
            ra.Role = 'Record Digest';
            ra.Sequence = 1;
            ra.LinkedByUserID = systemUser.ID;
            if (!(await ra.Save())) {
                throw new Error(`Failed creating Record Artifact link: ${ra.LatestResult?.CompleteMessage ?? 'unknown error'}`);
            }
            recordArtifactId = ra.ID;
        }

        return {
            ArtifactID: artifactId,
            ArtifactVersionID: ver.ID,
            RecordArtifactID: recordArtifactId,
            VersionNumber: nextVersionNumber,
        };
    }

    private async requireSystemUser(provider: IMetadataProvider): Promise<UserInfo> {
        const sys = await WellKnownUserSource.Instance.GetSystemUser(provider);
        if (!sys) {
            throw new Error('RecordDigestEngine: system user unavailable');
        }
        return sys;
    }

    private resolveEntity(nameOrId: string, provider: IMetadataProvider) {
        if (IsValidUUID(nameOrId)) {
            return provider.EntityByID(nameOrId);
        }
        return provider.EntityByName(nameOrId);
    }

    private async resolveBuildUser(runAsUserId: string, caller: UserInfo, provider: IMetadataProvider): Promise<UserInfo> {
        if (UUIDsEqual(runAsUserId, caller.ID)) {
            return caller;
        }
        const sys = await WellKnownUserSource.Instance.GetSystemUser(provider);
        if (sys && UUIDsEqual(runAsUserId, sys.ID)) {
            return sys;
        }
        // H17: Resolve explicit RunAsUserID from MJ: Users; fail closed rather than escalating/substituting caller!
        const rv = RunView.FromMetadataProvider(provider);
        const userRes = await rv.RunView<{ ID: string; Name: string; Email: string; Type: string; IsActive: boolean }>(
            {
                EntityName: 'MJ: Users',
                Fields: ['ID', 'Name', 'Email', 'Type', 'IsActive'],
                ExtraFilter: `ID = '${EscapeSQLString(runAsUserId)}'`,
                MaxRows: 1,
                ResultType: 'simple',
            },
            sys ?? caller,
        );
        const row = userRes.Success && userRes.Results.length > 0 ? userRes.Results[0] : null;
        if (!row || !row.IsActive) {
            throw new Error(`Configured RunAsUserID '${runAsUserId}' not found or inactive — failing closed`);
        }
        const roleRes = await rv.RunView<{ RoleID: string; Role: string }>(
            {
                EntityName: 'MJ: User Roles',
                Fields: ['RoleID', 'Role'],
                ExtraFilter: `UserID = '${EscapeSQLString(runAsUserId)}'`,
                ResultType: 'simple',
            },
            sys ?? caller,
        );
        return new UserInfo(provider, {
            ID: row.ID,
            Name: row.Name,
            Email: row.Email,
            Type: row.Type,
            IsActive: row.IsActive,
            UserRoles: (roleRes.Success ? roleRes.Results : []).map((r) => ({ RoleID: r.RoleID, Role: r.Role })),
        });
    }

    private buildProfile(digestType: MJRecordDigestTypeEntity, overrides?: Record<string, unknown>): RecordDigestProfileInput {
        const policyObj = SafeJSONParse<Record<string, unknown>>(digestType.PolicyJSON ?? '') ?? {};
        const merged = { ...policyObj, ...(overrides ?? {}) };
        return {
            Purpose: String(merged['Purpose'] ?? digestType.Purpose),
            ReaderRoleID: digestType.ReaderRoleID,
            ExcludedEntityNames: Array.isArray(merged['ExcludedEntityNames']) ? (merged['ExcludedEntityNames'] as string[]) : [],
            ExcludedRecordIDs: Array.isArray(merged['ExcludedRecordIDs']) ? (merged['ExcludedRecordIDs'] as string[]) : [],
            ExcludedSourceKeys: Array.isArray(merged['ExcludedSourceKeys']) ? (merged['ExcludedSourceKeys'] as string[]) : [],
            KnowledgeCutoffISO: typeof merged['KnowledgeCutoffISO'] === 'string' ? merged['KnowledgeCutoffISO'] : null,
            SecurityPartition: typeof merged['SecurityPartition'] === 'string' ? merged['SecurityPartition'] : null,
        };
    }

    private async loadDigestType(
        entityId: string,
        keyOrId: string,
        provider: IMetadataProvider,
        systemUser: UserInfo,
    ): Promise<MJRecordDigestTypeEntity | null> {
        if (IsValidUUID(keyOrId)) {
            const dt = await provider.GetEntityObject<MJRecordDigestTypeEntity>(DIGEST_TYPES_ENTITY, systemUser);
            return (await dt.Load(keyOrId)) ? dt : null;
        }
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<MJRecordDigestTypeEntity>(
            {
                EntityName: DIGEST_TYPES_ENTITY,
                ExtraFilter: `EntityID = '${EscapeSQLString(entityId)}' AND LOWER(TypeKey) = '${EscapeSQLString(keyOrId.trim().toLowerCase())}'`,
                MaxRows: 1,
                ResultType: 'entity_object',
                BypassCache: true,
            },
            systemUser,
        );
        return res.Success && res.Results && res.Results.length > 0 ? res.Results[0] : null;
    }

    private async loadEnabledSources(
        digestTypeId: string,
        provider: IMetadataProvider,
        systemUser: UserInfo,
    ): Promise<MJRecordDigestTypeSourceEntity[]> {
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<MJRecordDigestTypeSourceEntity>(
            {
                EntityName: DIGEST_TYPE_SOURCES_ENTITY,
                ExtraFilter: `RecordDigestTypeID = '${EscapeSQLString(digestTypeId)}' AND Enabled = 1`,
                OrderBy: 'Sequence ASC, SourceKey ASC',
                ResultType: 'entity_object',
                BypassCache: true,
            },
            systemUser,
        );
        if (!res.Success) {
            throw new Error(`Failed loading enabled RecordDigestTypeSources: ${res.ErrorMessage ?? 'unknown error'}`);
        }
        return res.Results ?? [];
    }

    private async findDocument(
        digestTypeId: string,
        entityId: string,
        recordId: string,
        profileHash: string,
        provider: IMetadataProvider,
        systemUser: UserInfo,
    ): Promise<MJRecordDigestDocumentEntity | null> {
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<MJRecordDigestDocumentEntity>(
            {
                EntityName: DIGEST_DOCUMENTS_ENTITY,
                ExtraFilter: `RecordDigestTypeID = '${EscapeSQLString(digestTypeId)}' AND EntityID = '${EscapeSQLString(entityId)}' AND RecordID = '${EscapeSQLString(recordId)}' AND ProfileHash = '${EscapeSQLString(profileHash)}'`,
                MaxRows: 1,
                ResultType: 'entity_object',
                BypassCache: true,
            },
            systemUser,
        );
        if (!res.Success) {
            const detail = res.ErrorMessage ?? 'unknown error';
            LogError(`RecordDigestEngine.findDocument: RunView failed for digestType='${digestTypeId}', record='${recordId}': ${detail}`);
            throw new Error(`Failed loading Record Digest Document: ${detail}`);
        }
        if (res.Results && res.Results.length > 0) {
            return res.Results[0];
        }
        return null;
    }

    private async getOrCreateDocument(
        digestType: MJRecordDigestTypeEntity,
        entityId: string,
        recordId: string,
        profileHash: string,
        profile: RecordDigestProfileInput,
        provider: IMetadataProvider,
        systemUser: UserInfo,
    ): Promise<MJRecordDigestDocumentEntity> {
        const existing = await this.findDocument(digestType.ID, entityId, recordId, profileHash, provider, systemUser);
        if (existing) {
            return existing;
        }
        const doc = await provider.GetEntityObject<MJRecordDigestDocumentEntity>(DIGEST_DOCUMENTS_ENTITY, systemUser);
        doc.NewRecord();
        doc.RecordDigestTypeID = digestType.ID;
        doc.EntityID = entityId;
        doc.RecordID = recordId;
        doc.ProfileHash = profileHash;
        doc.AudienceProfileJSON = JSON.stringify(profile);
        doc.CurrentGeneration = 0;
        doc.Status = 'Active';
        if (!(await doc.Save())) {
            throw new Error(`Failed creating Record Digest Document: ${doc.LatestResult?.CompleteMessage ?? 'unknown error'}`);
        }
        return doc;
    }

    private async loadRootRecordFields(
        entityName: string,
        recordId: string,
        buildUser: UserInfo,
        audienceUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<Record<string, unknown>> {
        const entityInfo = provider.EntityByName(entityName);
        if (!entityInfo) return {};
        if (!entityInfo.GetUserPermisions(audienceUser).CanRead) {
            throw new Error(`Configured ReaderRole audience lacks read access to root entity '${entityInfo.Name}' — failing closed`);
        }
        const key = CompositeKey.FromURLSegment(entityInfo, recordId);
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<Record<string, unknown>>(
            {
                EntityName: entityInfo.Name,
                ExtraFilter: key.ToWhereClause(),
                MaxRows: 1,
                ResultType: 'simple',
                BypassCache: true,
            },
            buildUser,
        );
        if (!res.Success || !res.Results || res.Results.length === 0) {
            return {};
        }
        return (
            RecordDigestSecurityService.ProjectRowForBuildAndAudience(
                provider,
                entityInfo,
                res.Results[0],
                buildUser,
                audienceUser,
            ) ?? {}
        );
    }

    private async recordUnchangedRun(params: {
        document: MJRecordDigestDocumentEntity;
        digestType: MJRecordDigestTypeEntity;
        entityId: string;
        recordId: string;
        caller: UserInfo;
        buildUser: UserInfo;
        prev: MJRecordDigestEntity;
        sourceHash: string;
        recipeHash: string;
        policyHash: string;
        epochVector: RecordDigestEpochVector;
        collectionCostUSD: number;
        recordsExamined: number;
        sourceCount: number;
        startedAt: Date;
        held: RecordDigestDisambiguationCandidate[];
        provider: IMetadataProvider;
        systemUser: UserInfo;
    }): Promise<MJRecordDigestEntity> {
        const nextGen = Number(params.document.CurrentGeneration ?? 0) + 1;
        const row = await params.provider.GetEntityObject<MJRecordDigestEntity>(DIGESTS_ENTITY, params.systemUser);
        row.NewRecord();
        row.DocumentID = params.document.ID;
        row.RecordDigestTypeID = params.digestType.ID;
        row.EntityID = params.entityId;
        row.RecordID = params.recordId;
        row.Generation = nextGen;
        row.VersionNumber = params.prev.VersionNumber;
        row.RequestedByUserID = params.caller.ID;
        row.BuiltAsUserID = params.buildUser.ID;
        row.ArtifactVersionID = params.prev.ArtifactVersionID;
        row.SourceHash = params.sourceHash;
        row.RecipeHash = params.recipeHash;
        row.PolicyHash = params.policyHash;
        row.EpochVectorJSON = JSON.stringify(params.epochVector);
        row.PendingDisambiguationsJSON = params.held.length > 0 ? JSON.stringify(params.held) : null;
        row.Status = 'Unchanged';
        row.LimitReason = 'None';
        row.EstimatedCostUSD = params.collectionCostUSD;
        row.ActualCostUSD = params.collectionCostUSD;
        row.RecordsExamined = params.recordsExamined;
        row.SourceCount = params.sourceCount;
        row.StartedAt = params.startedAt;
        row.CompletedAt = new Date();
        row.AsOfAt = params.prev.AsOfAt ?? new Date();
        await row.Save();
        params.document.CurrentGeneration = nextGen;
        await params.document.Save();
        return row;
    }

    private async recordNonPublishingRun(params: {
        document: MJRecordDigestDocumentEntity;
        digestType: MJRecordDigestTypeEntity;
        entityId: string;
        recordId: string;
        caller: UserInfo;
        buildUser: UserInfo;
        status: MJRecordDigestEntity['Status'];
        limitReason: RecordDigestLimitReason;
        sourceHash: string;
        recipeHash: string;
        policyHash: string;
        epochVector: RecordDigestEpochVector;
        costUSD: number;
        recordsExamined: number;
        sourceCount: number;
        startedAt: Date;
        held: RecordDigestDisambiguationCandidate[];
        provider: IMetadataProvider;
        systemUser: UserInfo;
    }): Promise<MJRecordDigestEntity> {
        const nextGen = Number(params.document.CurrentGeneration ?? 0) + 1;
        const row = await params.provider.GetEntityObject<MJRecordDigestEntity>(DIGESTS_ENTITY, params.systemUser);
        row.NewRecord();
        row.DocumentID = params.document.ID;
        row.RecordDigestTypeID = params.digestType.ID;
        row.EntityID = params.entityId;
        row.RecordID = params.recordId;
        row.Generation = nextGen;
        row.VersionNumber = 0;
        row.RequestedByUserID = params.caller.ID;
        row.BuiltAsUserID = params.buildUser.ID;
        row.ArtifactVersionID = null;
        row.SourceHash = params.sourceHash;
        row.RecipeHash = params.recipeHash;
        row.PolicyHash = params.policyHash;
        row.EpochVectorJSON = JSON.stringify(params.epochVector);
        row.PendingDisambiguationsJSON = params.held.length > 0 ? JSON.stringify(params.held) : null;
        row.Status = params.status;
        row.LimitReason = params.limitReason;
        row.EstimatedCostUSD = params.costUSD;
        row.ActualCostUSD = params.costUSD;
        row.RecordsExamined = params.recordsExamined;
        row.SourceCount = params.sourceCount;
        row.StartedAt = params.startedAt;
        row.CompletedAt = new Date();
        await row.Save();
        params.document.CurrentGeneration = nextGen;
        await params.document.Save();
        return row;
    }

    private async findRequestByIdempotency(
        userId: string,
        key: string,
        provider: IMetadataProvider,
        systemUser: UserInfo,
    ): Promise<MJRecordDigestRequestEntity | null> {
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<MJRecordDigestRequestEntity>(
            {
                EntityName: DIGEST_REQUESTS_ENTITY,
                ExtraFilter: `RequestedByUserID = '${EscapeSQLString(userId)}' AND IdempotencyKey = '${EscapeSQLString(key)}'`,
                MaxRows: 1,
                ResultType: 'entity_object',
                BypassCache: true,
            },
            systemUser,
        );
        return res.Success && res.Results && res.Results.length > 0 ? res.Results[0] : null;
    }

    private async recordRequestOutcome(
        input: RecordDigestGetOrBuildInput,
        documentId: string,
        digestId: string | null,
        caller: UserInfo,
        status: MJRecordDigestRequestEntity['Status'],
        provider: IMetadataProvider,
        systemUser: UserInfo,
    ): Promise<void> {
        const key = input.IdempotencyKey?.trim();
        if (!key) return;
        const lock = getDigestLock(provider);
        await lock.Run(`doc:${documentId}`, async () => {
            const existing = await this.findRequestByIdempotency(caller.ID, key, provider, systemUser);
            const req = existing ?? (await provider.GetEntityObject<MJRecordDigestRequestEntity>(DIGEST_REQUESTS_ENTITY, systemUser));
            if (!existing) {
                req.NewRecord();
                req.DocumentID = documentId;
                req.RequestedByUserID = caller.ID;
                req.IdempotencyKey = key;
                req.MaxAgeSeconds = input.MaxAgeSeconds ?? null;
                req.ForceRefresh = input.ForceRefresh === true;
            }
            // H20 & H8: Never overwrite terminal Cancelled/Completed requests, and NEVER allow a local Joined call
            // to downgrade an existing Pending owner request or erase its durable RecordDigestID!
            if (existing && (req.Status === 'Cancelled' || req.Status === 'Completed')) {
                return;
            }
            if (existing && status === 'Joined' && (existing.RecordDigestID != null || existing.Status === 'Pending')) {
                return;
            }
            const effectiveDigestId = digestId ?? existing?.RecordDigestID ?? null;
            const completedAt = status !== 'Pending' && status !== 'Joined' ? new Date() : null;
            if (existing && provider instanceof DatabaseProviderBase) {
                const entity = provider.EntityByName(DIGEST_REQUESTS_ENTITY);
                if (entity) {
                    const table = provider.QuoteSchemaAndView(entity.SchemaName, entity.BaseTable);
                    const q = (c: string) => provider.QuoteIdentifier(c);
                    const p = (i: number) => provider.BuildParameterPlaceholder(i);
                    const joinGuard = status === 'Joined'
                        ? ` AND ${q('RecordDigestID')} IS NULL AND ${q('Status')} <> 'Pending'`
                        : '';
                    const sql = provider.PlatformKey === 'postgresql'
                        ? `UPDATE ${table} SET ${q('RecordDigestID')} = COALESCE(${p(0)}, ${q('RecordDigestID')}), ${q('Status')} = ${p(1)}, ${q('CompletedAt')} = COALESCE(${p(2)}, ${q('CompletedAt')}) WHERE ${q('ID')} = ${p(3)} AND ${q('Status')} NOT IN ('Cancelled', 'Completed')${joinGuard} RETURNING ${q('ID')}`
                        : `DECLARE @out TABLE (ID UNIQUEIDENTIFIER); UPDATE ${table} SET ${q('RecordDigestID')} = COALESCE(${p(0)}, ${q('RecordDigestID')}), ${q('Status')} = ${p(1)}, ${q('CompletedAt')} = COALESCE(${p(2)}, ${q('CompletedAt')}) OUTPUT INSERTED.${q('ID')} INTO @out WHERE ${q('ID')} = ${p(3)} AND ${q('Status')} NOT IN ('Cancelled', 'Completed')${joinGuard}; SELECT ID FROM @out`;
                    await provider.ExecuteSQL<{ ID: string }>(sql, [effectiveDigestId, status, completedAt, existing.ID], { description: 'Conditional RecordDigestRequest outcome' }, systemUser);
                    return;
                }
            }
            req.RecordDigestID = effectiveDigestId;
            req.Status = status;
            if (completedAt) {
                req.CompletedAt = completedAt;
            }
            if (!(await req.Save())) {
                throw new Error(`Failed persisting Record Digest Request outcome '${status}': ${req.LatestResult?.CompleteMessage ?? 'unknown error'}`);
            }
        });
    }

    private async resolveDigestForRead(
        input: RecordDigestGetInput,
        provider: IMetadataProvider,
        systemUser: UserInfo,
    ): Promise<{ digest: MJRecordDigestEntity; digestType: MJRecordDigestTypeEntity; document: MJRecordDigestDocumentEntity } | null> {
        let digest: MJRecordDigestEntity | null = null;
        if (input.RecordDigestID) {
            const d = await provider.GetEntityObject<MJRecordDigestEntity>(DIGESTS_ENTITY, systemUser);
            if (await d.Load(input.RecordDigestID)) {
                digest = d;
            }
        } else if (input.ArtifactVersionID) {
            const rv = RunView.FromMetadataProvider(provider);
            const res = await rv.RunView<MJRecordDigestEntity>(
                {
                    EntityName: DIGESTS_ENTITY,
                    ExtraFilter: `ArtifactVersionID = '${EscapeSQLString(input.ArtifactVersionID)}' AND VersionNumber >= 1 AND Status IN ('Ready', 'Limited')`,
                    OrderBy: 'Generation DESC',
                    MaxRows: 1,
                    ResultType: 'entity_object',
                    BypassCache: true,
                },
                systemUser,
            );
            digest = res.Success && res.Results && res.Results.length > 0 ? res.Results[0] : null;
        } else if (input.EntityName && input.RecordID && input.DigestTypeKey) {
            const ent = this.resolveEntity(input.EntityName, provider);
            if (!ent) return null;
            const dt = await this.loadDigestType(ent.ID, input.DigestTypeKey, provider, systemUser);
            if (!dt) return null;
            const versionClause = input.VersionNumber != null ? ` AND VersionNumber = ${Math.floor(input.VersionNumber)}` : '';
            const rv = RunView.FromMetadataProvider(provider);
            const res = await rv.RunView<MJRecordDigestEntity>(
                {
                    EntityName: DIGESTS_ENTITY,
                    ExtraFilter: `EntityID = '${EscapeSQLString(ent.ID)}' AND RecordID = '${EscapeSQLString(input.RecordID)}' AND RecordDigestTypeID = '${EscapeSQLString(dt.ID)}' AND Status IN ('Ready', 'Limited')${versionClause}`,
                    OrderBy: 'VersionNumber DESC, Generation DESC',
                    MaxRows: 1,
                    ResultType: 'entity_object',
                    BypassCache: true,
                },
                systemUser,
            );
            digest = res.Success && res.Results && res.Results.length > 0 ? res.Results[0] : null;
        }

        if (!digest) return null;
        const digestType = await provider.GetEntityObject<MJRecordDigestTypeEntity>(DIGEST_TYPES_ENTITY, systemUser);
        const document = await provider.GetEntityObject<MJRecordDigestDocumentEntity>(DIGEST_DOCUMENTS_ENTITY, systemUser);
        if (!(await digestType.Load(digest.RecordDigestTypeID)) || !(await document.Load(digest.DocumentID))) {
            return null;
        }
        return { digest, digestType, document };
    }

    private async loadArtifactVersionContent(
        artifactVersionId: string | null,
        provider: IMetadataProvider,
        systemUser: UserInfo,
    ): Promise<string | null> {
        if (!artifactVersionId) return null;
        const ver = await provider.GetEntityObject<MJArtifactVersionEntity>('MJ: Artifact Versions', systemUser);
        return (await ver.Load(artifactVersionId)) ? ver.Content : null;
    }

    private async loadCitations(
        recordDigestId: string,
        provider: IMetadataProvider,
        systemUser: UserInfo,
    ): Promise<MJRecordDigestCitationEntity[]> {
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<MJRecordDigestCitationEntity>(
            {
                EntityName: DIGEST_CITATIONS_ENTITY,
                ExtraFilter: `RecordDigestID = '${EscapeSQLString(recordDigestId)}'`,
                OrderBy: 'ClaimNumber ASC, Sequence ASC',
                ResultType: 'entity_object',
                BypassCache: true,
            },
            systemUser,
        );
        if (!res.Success) {
            throw new Error(`Failed loading enabled RecordDigestTypeSources: ${res.ErrorMessage ?? 'unknown error'}`);
        }
        return res.Results ?? [];
    }

    private async resolveMarkdownArtifactType(provider: IMetadataProvider, systemUser: UserInfo): Promise<Pick<MJArtifactTypeEntity, 'ID'>> {
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<Pick<MJArtifactTypeEntity, 'ID'>>(
            {
                EntityName: 'MJ: Artifact Types',
                Fields: ['ID'],
                ExtraFilter: "Name = 'Markdown Document'",
                MaxRows: 1,
                ResultType: 'simple',
            },
            systemUser,
        );
        if (res.Success && res.Results && res.Results.length > 0) {
            return res.Results[0];
        }
        const fallback = await rv.RunView<Pick<MJArtifactTypeEntity, 'ID'>>(
            {
                EntityName: 'MJ: Artifact Types',
                Fields: ['ID'],
                MaxRows: 1,
                ResultType: 'simple',
            },
            systemUser,
        );
        if (!fallback.Success || !fallback.Results || fallback.Results.length === 0) {
            throw new Error('No Artifact Type found in metadata for Record Digest storage');
        }
        return fallback.Results[0];
    }

    private async resolveDefaultEnvironmentId(provider: IMetadataProvider, systemUser: UserInfo): Promise<string> {
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<{ ID: string }>(
            {
                EntityName: 'MJ: Environments',
                Fields: ['ID'],
                OrderBy: 'IsDefault DESC, Name ASC',
                MaxRows: 1,
                ResultType: 'simple',
            },
            systemUser,
        );
        if (!res.Success || !res.Results || res.Results.length === 0) {
            throw new Error('No MJ: Environments row found for Record Digest Artifact');
        }
        return res.Results[0].ID;
    }

    private async getLatestArtifactVersionNumber(
        artifactId: string,
        provider: IMetadataProvider,
        systemUser: UserInfo,
    ): Promise<number> {
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<{ VersionNumber: number }>(
            {
                EntityName: 'MJ: Artifact Versions',
                Fields: ['VersionNumber'],
                ExtraFilter: `ArtifactID = '${EscapeSQLString(artifactId)}'`,
                OrderBy: 'VersionNumber DESC',
                MaxRows: 1,
                ResultType: 'simple',
                BypassCache: true,
            },
            systemUser,
        );
        return res.Success && res.Results && res.Results.length > 0 ? Number(res.Results[0].VersionNumber ?? 0) : 0;
    }

    private toBuildOutput(
        digest: MJRecordDigestEntity,
        document: MJRecordDigestDocumentEntity,
        reusedExisting: boolean,
        citationCount: number,
    ): RecordDigestInternalBuildOutput {
        const pending = SafeJSONParse<RecordDigestDisambiguationCandidate[]>(digest.PendingDisambiguationsJSON ?? '') ?? [];
        return {
            RecordDigestID: digest.ID,
            DocumentID: document.ID,
            ArtifactVersionID: digest.ArtifactVersionID,
            ArtifactID: document.ArtifactID,
            VersionNumber: digest.VersionNumber,
            Status: digest.Status,
            LimitReason: digest.LimitReason,
            SourceHash: digest.SourceHash,
            ReusedExisting: reusedExisting,
            ActualCostUSD: Number(digest.ActualCostUSD ?? 0),
            CitationCount: citationCount,
            PendingDisambiguationCount: pending.filter((p) => p.Status === 'Pending').length,
            AsOfAt: digest.AsOfAt ? new Date(digest.AsOfAt).toISOString() : null,
            ErrorMessage: digest.ErrorMessage,
        };
    }
}

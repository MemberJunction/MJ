/**
 * @fileoverview The `ScrubPII` stage of the content pipeline (`ScrubPIIStage`).
 *
 * Automated PII detection, redaction, pseudonymization, tagging, or quarantine for ingested
 * `Content Item` records BEFORE downstream `Segment`, `Tag`, `Embed`, and `Graph` stages run.
 *
 * Policy resolution order:
 * 1. Explicit `context.Configuration.PIIAction` (`'Off' | 'TagOnly' | 'Redact' | 'Pseudonymize' | 'Quarantine'`)
 *    and/or `context.Configuration.RedactionModeID`.
 * 2. Cascade `ContentSource.RedactionModeID ?? ContentType.RedactionModeID`, resolved through
 *    `MJ: Redaction Modes` -> `BasePIIRedactionMode` plugin via `RedactionModeResolver`.
 * 3. Default `'Off'` (pass-through returning `Outcome.Complete`) when neither Options nor
 *    Source/Type specify a policy.
 *
 * Security & durability guarantees:
 * - `'Off'` returns `Outcome.Complete` (pass-through) so downstream stages (e.g. `Segment`) run
 *   normally and existing chunks are never marked for deletion (F-1).
 * - Failed `ContentSource` / `ContentType` lookups throw `TransientStageError` and are never
 *   cached, so unscrubbed text can never flow downstream on transient DB failures (F-1).
 * - Uses standard `PipelineProcessor` commit (`IsolatesRetryState = false`) so terminal `['ScrubPII']`
 *   and `['Extract', 'ScrubPII']` runs persist scrubbed `Text`/`Title` and quarantine statuses (F-2).
 * - Durably persists `ScrubPII:Action`, `ScrubPII:FindingsCount`, `ScrubPII:EntityTypes`,
 *   `ScrubPII:RedactionModeID`, `ScrubPII:Quarantined`, and `ScrubPII:VaultID` in
 *   `MJ: Content Item Attributes` so pseudonymized vault handles and quarantine state survive
 *   across runs and processes (F-2).
 * - Quarantine marks `TaggingStatus`, `SegmentationStatus`, `EmbeddingStatus` (and pending
 *   `ExtractionStatus`) `'Skipped'` and clears un-scrubbed working changes (F-2).
 * - Honors the selected `PIIProfile`'s default `Stage2Mode` and `Stage2FailureMode` when
 *   `PIIEnableStage2` is omitted so `HIPAA_SafeHarbor` fails closed when Stage 2 is unavailable (F-6).
 * - Reversible modes require a durable encrypted `EncryptedPIIVaultStorage` (failing closed with
 *   `VAULT_STORAGE_NOT_CONFIGURED` when unconfigured) and always stamp a finite TTL (F-8).
 *
 * @module @memberjunction/content-pipeline
 */

import { createHash } from 'node:crypto';
import {
    type EntityFieldInfo,
    EntityFieldTSType,
    type IMetadataProvider,
    LogError,
    RunView,
    type UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import type {
    MJContentItemAttributeEntity,
    MJContentSourceEntity,
    MJContentTypeEntity,
} from '@memberjunction/core-entities';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import {
    BasePipelineStage,
    FatalStageError,
    Outcome,
    type StageContext,
    type StageDeclaration,
    type StageOutcome,
    TransientStageError,
    type WellKnownField,
    type WorkingRecord,
    type WorkingRecordEntity,
    type WorkingRecordField,
} from '@memberjunction/content-pipeline-base';
import {
    ApplyPreparedStructuredScrub,
    GetProfileDefinition,
    type IPIIRedactionOperator,
    IsExactUUID,
    IsValidPIIPolicyProfile,
    MAX_PLACEHOLDER_BODY_LENGTH,
    MIN_SCANNABLE_NUMERIC_LEAF,
    PII_PROFILE_DEFINITIONS,
    type PIIDetectOptions,
    type PIIDetectResult,
    type PIIEntityType,
    type PIIPolicyProfile,
    type PIIProtectionEngine,
    PIIRedactionOperatorRegistry,
    PIIStage2FailedClosedError,
    type PIIStage2Mode,
    PIIVault,
    PolicyRequiresStage2Detection,
    type PreparedStructuredScrub,
    PrepareStructuredScrub,
    ValidateStage2ModeForPolicy,
} from '@memberjunction/pii-protection';
import {
    EncryptedPIIVaultStorage,
    FormatInvalidPIIEntityTypesMessage,
    MJPIIProtectionEngine,
    NormalizeAndValidatePIIEntityTypes,
    PIIVaultAccessDeniedError,
    PIIVaultConflictError,
    PIIVaultExpiredError,
    PIIVaultStorageNotConfiguredError,
    type RedactionModeResolver,
    type ResolvedRedactionMode,
    RunWithPIIDecisionContext,
} from '@memberjunction/pii-protection-mj';
import { IsNonTextModality, MediaBlockTypeForMime } from '../ContentMediaLoader.js';
import { ContentPipelineDeleteMarker } from '../ContentPipelineDeleteMarker.js';
import { WhereEqual } from '../Filters.js';
import { BASE_ITEM_ENTITY } from '../ItemEntityResolver.js';

/** Stage registration key for the PII scrubbing stage. */
export const SCRUB_PII_STAGE = 'ScrubPII';

/** Durable `MJ: Content Item Attributes` names written by `ScrubPIIStage`. */
export const SCRUB_PII_ACTION_ATTRIBUTE = 'ScrubPII:Action';
export const SCRUB_PII_FINDINGS_COUNT_ATTRIBUTE = 'ScrubPII:FindingsCount';
export const SCRUB_PII_ENTITY_TYPES_ATTRIBUTE = 'ScrubPII:EntityTypes';
export const SCRUB_PII_REDACTION_MODE_ID_ATTRIBUTE = 'ScrubPII:RedactionModeID';
export const SCRUB_PII_QUARANTINED_ATTRIBUTE = 'ScrubPII:Quarantined';
export const SCRUB_PII_VAULT_ID_ATTRIBUTE = 'ScrubPII:VaultID';
export const SCRUB_PII_STAGE2_DEGRADED_ATTRIBUTE = 'ScrubPII:Stage2Degraded';
export const SCRUB_PII_PRIOR_VAULT_UNRECOVERABLE_ATTRIBUTE = 'ScrubPII:PriorVaultUnrecoverable';
export const SCRUB_PII_MEDIA_NOT_SCANNED_ATTRIBUTE = 'ScrubPII:MediaNotScanned';

const MEDIA_EMBED_BLOCK_TYPES: ReadonlySet<string> = new Set([
    'image_url',
    'audio_url',
    'video_url',
    'file_url',
]);

/** Default reversible vault TTL for content pipeline pseudonymization (24 hours) when `PIIVaultTTLMinutes` is unset. */
export const DEFAULT_SCRUB_PII_VAULT_TTL_MS = 24 * 60 * 60 * 1000; // 24h default content-item vault lifetime when PIIVaultTTLMinutes is unset

/**
 * Fraction of `VaultTTLMs` remaining below which a live reused vault's `ExpiresAt` is renewed
 * and persisted in place (0.5 = renew once less than half the TTL remains, throttling writes).
 */
export const VAULT_RENEWAL_THRESHOLD_FRACTION = 0.5; // Renew reused vaults in place once less than half of VaultTTLMs remains

const MS_PER_MINUTE = 60_000; // Converts PIIVaultTTLMinutes configuration into milliseconds

/** Explicit PII action modes configurable on stage `Options.PIIAction`. */
export type ScrubPIIActionMode = 'Off' | 'TagOnly' | 'Redact' | 'Pseudonymize' | 'Quarantine';

const CANONICAL_PII_ACTIONS: Readonly<Record<string, ScrubPIIActionMode>> = {
    off: 'Off',
    tagonly: 'TagOnly',
    redact: 'Redact',
    pseudonymize: 'Pseudonymize',
    quarantine: 'Quarantine',
};

const CANONICAL_STAGE2_MODES: Readonly<Record<string, PIIStage2Mode>> = {
    off: 'Off',
    ambiguousonly: 'AmbiguousOnly',
    always: 'Always',
};

const PREPARED_EXTENSION_KEY = '_prepared';
const PLACEHOLDER_TOKEN_REGEX = new RegExp(`\\[\\[PII:[A-Z0-9_:]{1,${MAX_PLACEHOLDER_BODY_LENGTH}}\\]\\]`);

/** Base content columns unconditionally cleared to `null` when a record is quarantined. */
const QUARANTINE_BASE_CLEAR_COLUMNS: readonly string[] = ['Text', 'Name', 'Decorator', 'Description', 'Checksum'];

/**
 * Framework-owned non-content columns that may legitimately reside in `Pipeline.columns`
 * (status columns, extractor/storage metadata, foreign keys) and should not be stripped as
 * unscrubbed user text on quarantine, early stop, or thrown failure.
 */
export const SAFE_FRAMEWORK_PIPELINE_COLUMNS: ReadonlySet<string> = new Set([
    'ExtractionStatus',
    'TaggingStatus',
    'SegmentationStatus',
    'EmbeddingStatus',
    'SummaryStatus',
    'DeleteStatus',
    'ExtractorKey',
    'ExtractorKeyOverride',
    'FileID',
    'StorageObjectKey',
    'EmbeddingModelID',
    'VectorRecordID',
    'ContentTypeID',
    'ContentSourceTypeID',
    'ContentFileTypeID',
    'ParentChunkID',
    'DiscoverState',
    'Sequence',
    'RetryCount',
    'RetryAfter',
    'LastExtractedAt',
    'LastTaggedAt',
    'LastSegmentedAt',
    'LastEmbeddedAt',
    'LastSummarizedAt',
    'LastDiscoveredAt',
    'LastSyncedAt',
]);

/**
 * Framework-owned non-text well-known fields (detected file type, modality, content type)
 * that carry zero user text/PII and are preserved when a stage before `ScrubPII` stops early
 * or when `ScrubPII` quarantines a record.
 */
export const SAFE_FRAMEWORK_WELL_KNOWN_FIELDS: ReadonlySet<WellKnownField> = new Set<WellKnownField>([
    'FileType',
    'Modality',
    'ContentType',
]);

/** Cascaded `RedactionModeID` values read from `MJ: Content Sources` and `MJ: Content Types`. */
export interface ContentSourceRedactionCascade {
    ContentSourceRedactionModeID: string | null;
    ContentTypeRedactionModeID: string | null;
}

/** Optional injectable source/type lookup hook for unit tests without live DB. */
export type ContentSourceRedactionLoader = (
    contentSourceID: string,
    contextUser: UserInfo,
    provider: IMetadataProvider
) => Promise<ContentSourceRedactionCascade>;

/** Durable scrubbing metadata persisted to `MJ: Content Item Attributes`. */
export interface PersistedScrubPIIMetadata {
    Action: ScrubPIIActionMode;
    FindingsCount: number;
    EntityTypes: readonly PIIEntityType[];
    RedactionModeID: string | null;
    Quarantined: boolean;
    VaultID: string | null;
    Stage2Degraded?: boolean;
    PriorVaultUnrecoverable?: boolean;
    MediaNotScanned?: boolean;
}

/** Optional injectable persistence hook for unit tests verifying durable metadata without live DB. */
export type ScrubPIIAttributePersister = (
    contentItemID: string,
    metadata: PersistedScrubPIIMetadata,
    contextUser: UserInfo,
    provider: IMetadataProvider
) => Promise<void>;

/** Optional injectable loader hook for unit tests reading pre-existing `ScrubPII:*` attributes without live DB. */
export type ScrubPIIAttributeLoader = (
    contentItemID: string,
    contextUser: UserInfo,
    provider: IMetadataProvider
) => Promise<Partial<PersistedScrubPIIMetadata> | null>;

/** Effective per-record policy resolved from `Options` + `ContentSource`/`ContentType` cascade. */
interface EffectiveScrubPolicy {
    Action: ScrubPIIActionMode;
    RedactionModeID: string | null;
    ResolvedMode: ResolvedRedactionMode | null;
    /** Shared detection engine (shared across page batches so cascaded RedactionModeIDs batch into ONE DetectBatch call & share circuit-breaker state — F-7). */
    Engine: PIIProtectionEngine;
    DetectOptions: PIIDetectOptions;
    VaultTTLMs: number;
    /** True when the effective profile, EntityTypes, or EnableStage2 requests Stage-2 semantic protection (F-3). */
    RequiresStage2: boolean;
    /** True when the selected profile defaults to `FailClosed` (e.g., `HIPAA_SafeHarbor`, `PCIDSS`). */
    IsFailClosedProfile: boolean;
    /** Explicit opt-in (`PIIAllowDegradedFallback: true`) allowing non-Quarantine runs to continue with a durable degraded marker when Stage 2 is unavailable. */
    AllowDegradedFallback: boolean;
    /** Explicit opt-in (`PIIAllowUnscannedMedia: true`) allowing textless media under `Quarantine` or fail-closed profiles to proceed with a durable `MediaNotScanned` marker. */
    AllowUnscannedMedia: boolean;
}

/** One scannable `Pipeline.customColumns` entry prepared via L0 structured leaf/nested-key traversal. */
interface CustomColumnSnapshotEntry {
    Key: string;
    OriginalValue: unknown;
    IsNumericScalar: boolean;
    Plan: PreparedStructuredScrub<unknown>;
}

/** Snapshot of all scannable text and structured custom-column sources extracted from a `WorkingRecord`. */
interface RecordTextSnapshot {
    Text: string | null;
    Title: string | null;
    Decorator: string | null;
    /** Scannable string, numeric/bigint, and nested object/array entries from `Pipeline.customColumns`. */
    CustomColumnEntries: CustomColumnSnapshotEntry[];
    /** True when `Pipeline.customColumns` explicitly supplies `Description` (taking precedence over hydrated `Pipeline.description`). */
    HasCustomDescription: boolean;
    /** Standalone `Description` from `Pipeline.columns.Description` / `Pipeline.description` (null when `HasCustomDescription` is true). */
    Description: string | null;
}

/** Detection results across all scannable fields of one `WorkingRecord`. */
interface RecordDetectionResults {
    TextResult?: PIIDetectResult;
    TitleResult?: PIIDetectResult;
    DecoratorResult?: PIIDetectResult;
    DescriptionResult?: PIIDetectResult;
    CustomColumnResults?: ReadonlyMap<string, readonly PIIDetectResult[]>;
    CustomColumnPlans?: ReadonlyMap<string, PreparedStructuredScrub<unknown>>;
}

/** Pre-batched detection results stashed by `Prepare()` for `Run()`. */
interface PreparedRecordFindings extends RecordDetectionResults {
    HasResults: boolean;
    Policy: EffectiveScrubPolicy;
}

/**
 * The `ScrubPII` content pipeline stage.
 */
@RegisterClass(BasePipelineStage, SCRUB_PII_STAGE)
export class ScrubPIIStage extends BasePipelineStage {
    public readonly Name = SCRUB_PII_STAGE;
    public readonly Entity: WorkingRecordEntity = 'Content Item';
    public readonly StatusField: string | null = null;

    public override get Declaration(): StageDeclaration {
        return {
            Reads: ['Text', 'Title', 'Decorator', 'Modality'],
            Writes: ['Text', 'Title', 'Decorator'],
            ReadsExtensions: [
                'Pipeline.contentSourceID',
                'Pipeline.description',
                'Pipeline.columns',
                'Pipeline.customColumns',
                'Pipeline.fileID',
                'Pipeline.mediaBlocks',
                'Pipeline.embedContent',
                'Pipeline.mimeType',
            ],
            WritesExtensions: [
                `${SCRUB_PII_STAGE}.findingsCount`,
                `${SCRUB_PII_STAGE}.entityTypes`,
                `${SCRUB_PII_STAGE}.action`,
                `${SCRUB_PII_STAGE}.redactionModeId`,
                `${SCRUB_PII_STAGE}.quarantined`,
                `${SCRUB_PII_STAGE}.vaultId`,
                `${SCRUB_PII_STAGE}.stage2Degraded`,
                `${SCRUB_PII_STAGE}.priorVaultUnrecoverable`,
                `${SCRUB_PII_STAGE}.mediaNotScanned`,
            ],
        };
    }

    /** Optional injectable `RedactionModeResolver` (defaults to `MJPIIProtectionEngine.Instance.ModeResolver`). */
    public ModeResolver?: RedactionModeResolver;

    /** Optional injectable `ContentSource`/`ContentType` loader override for unit tests. */
    public SourceCascadeLoader?: ContentSourceRedactionLoader;

    /** Optional injectable durable metadata persister override for unit tests. */
    public AttributePersister?: ScrubPIIAttributePersister;

    /** Optional injectable durable metadata loader override for unit tests. */
    public AttributeLoader?: ScrubPIIAttributeLoader;

    /** Optional injectable L0 `PIIProtectionEngine` override (defaults to `MJPIIProtectionEngine.Instance.CoreEngine`). */
    public EngineOverride?: PIIProtectionEngine;

    /**
     * Optional stable service/pipeline principal owning ContentPipeline pseudonymization vaults
     * so re-extraction triggered by different users shares the same vault cleanly (F-4).
     */
    public PipelineVaultOwner?: UserInfo;

    /** Per-provider cache of `ContentSourceID -> ContentSourceRedactionCascade` scoped to provider lifetime. */
    private readonly sourceCascadeByProvider = new WeakMap<IMetadataProvider, Map<string, ContentSourceRedactionCascade>>();

    /** Clears any page-level prepared detection stash on `record` so it runs per-record detection. */
    public static ClearPrepared(record: WorkingRecord): void {
        record.SetExtension(SCRUB_PII_STAGE, PREPARED_EXTENSION_KEY, undefined);
    }

    /** True when `record` holds a prepared detection stash whose Stage-2 execution reported degradation. */
    public static HasPreparedStage2Degraded(record: WorkingRecord): boolean {
        const prepared = record.GetExtension<PreparedRecordFindings>(SCRUB_PII_STAGE, PREPARED_EXTENSION_KEY);
        if (!prepared?.HasResults) {
            return false;
        }
        if (
            prepared.TextResult?.Stage2Degraded ||
            prepared.TitleResult?.Stage2Degraded ||
            prepared.DecoratorResult?.Stage2Degraded ||
            prepared.DescriptionResult?.Stage2Degraded
        ) {
            return true;
        }
        if (prepared.CustomColumnResults) {
            for (const resList of prepared.CustomColumnResults.values()) {
                for (const res of resList) {
                    if (res.Stage2Degraded) {
                        return true;
                    }
                }
            }
        }
        return false;
    }

    /**
     * Page-level batch preparation: resolves policies across `records`, skips `'Off'` records,
     * executes a single `DetectBatch()` call for all non-Off `Text`, `Title`, `Decorator`,
     * `Description`, and `Pipeline.customColumns` string payloads, and stashes findings on each
     * record for `Run()` to consume without duplicate detection work.
     *
     * For multi-record pages, if batch detection throws or reports Stage-2 degradation, skips
     * stashing the degraded/failed group so each record falls back to independent per-record
     * detection instead of one bad document aborting or degrading its clean siblings.
     */
    public override async Prepare(records: readonly WorkingRecord[], context: StageContext): Promise<void> {
        if (records.length === 0 || context.Signal.aborted) {
            return;
        }

        interface PendingBatchEntry {
            Record: WorkingRecord;
            Policy: EffectiveScrubPolicy;
            TextIndex?: number;
            TitleIndex?: number;
            DecoratorIndex?: number;
            DescriptionIndex?: number;
            CustomColumnSlices: Array<{
                Key: string;
                Plan: PreparedStructuredScrub<unknown>;
                StartIndex: number;
                Count: number;
            }>;
        }

        const pendingByEngine = new Map<PIIProtectionEngine, PendingBatchEntry[]>();
        const textsByEngine = new Map<PIIProtectionEngine, string[]>();
        const optionsByEngine = new Map<PIIProtectionEngine, PIIDetectOptions[]>();

        for (const record of records) {
            let policy: EffectiveScrubPolicy;
            try {
                policy = await this.resolvePolicy(record, context);
            } catch (err) {
                if (records.length <= 1 || context.Signal.aborted) {
                    throw err;
                }
                context.Log.Warning(
                    `ScrubPIIStage.Prepare: failed resolving policy for '${record.Identity.Key}' (${err instanceof Error ? err.message : String(err)}); deferring to per-record execution.`
                );
                continue;
            }
            if (policy.Action === 'Off') {
                record.SetExtension(SCRUB_PII_STAGE, PREPARED_EXTENSION_KEY, {
                    HasResults: true,
                    Policy: policy,
                } satisfies PreparedRecordFindings);
                continue;
            }

            const fields = this.collectRecordTextFields(record, policy.DetectOptions);
            if (this.mustBlockUnscannedMedia(policy, this.isUnscannedTextlessMedia(record, fields))) {
                // Defer blocked textless media items to Run() so fail-closed metadata checks never abort sibling batches.
                continue;
            }
            const engine = policy.Engine;
            let entries = pendingByEngine.get(engine);
            let texts = textsByEngine.get(engine);
            let opts = optionsByEngine.get(engine);
            if (!entries || !texts || !opts) {
                entries = [];
                texts = [];
                opts = [];
                pendingByEngine.set(engine, entries);
                textsByEngine.set(engine, texts);
                optionsByEngine.set(engine, opts);
            }

            const entry: PendingBatchEntry = {
                Record: record,
                Policy: policy,
                CustomColumnSlices: [],
            };
            if (fields.Text && fields.Text.length > 0) {
                entry.TextIndex = texts.length;
                texts.push(fields.Text);
                opts.push(policy.DetectOptions);
            }
            if (fields.Title && fields.Title.length > 0) {
                entry.TitleIndex = texts.length;
                texts.push(fields.Title);
                opts.push(policy.DetectOptions);
            }
            if (fields.Decorator && fields.Decorator.length > 0) {
                entry.DecoratorIndex = texts.length;
                texts.push(fields.Decorator);
                opts.push(policy.DetectOptions);
            }
            if (fields.Description && fields.Description.length > 0) {
                entry.DescriptionIndex = texts.length;
                texts.push(fields.Description);
                opts.push(policy.DetectOptions);
            }
            for (const customEntry of fields.CustomColumnEntries) {
                const startIndex = texts.length;
                for (let idx = 0; idx < customEntry.Plan.BatchTexts.length; idx++) {
                    texts.push(customEntry.Plan.BatchTexts[idx]);
                    opts.push(customEntry.Plan.BatchOptions[idx]);
                }
                entry.CustomColumnSlices.push({
                    Key: customEntry.Key,
                    Plan: customEntry.Plan,
                    StartIndex: startIndex,
                    Count: customEntry.Plan.BatchTexts.length,
                });
            }
            entries.push(entry);
        }

        for (const [engine, entries] of pendingByEngine.entries()) {
            const texts = textsByEngine.get(engine) ?? [];
            const opts = optionsByEngine.get(engine) ?? [];
            let batchResults: PIIDetectResult[];
            try {
                batchResults =
                    texts.length > 0
                        ? await RunWithPIIDecisionContext(
                              { ContextUser: context.ContextUser, Provider: context.Provider },
                              () => engine.DetectBatch(texts, opts)
                          )
                        : [];
            } catch (err) {
                if (entries.length <= 1 || context.Signal.aborted) {
                    throw err;
                }
                context.Log.Warning(
                    `ScrubPIIStage.Prepare: batch detection over ${entries.length} records failed (${err instanceof Error ? err.message : String(err)}); falling back to per-record detection.`
                );
                continue;
            }

            if (entries.length > 1 && batchResults.some((res) => Boolean(res?.Stage2Degraded))) {
                context.Log.Warning(
                    `ScrubPIIStage.Prepare: batch detection over ${entries.length} records reported Stage-2 degradation; falling back to per-record detection.`
                );
                continue;
            }

            for (const entry of entries) {
                const customResults = new Map<string, readonly PIIDetectResult[]>();
                const customPlans = new Map<string, PreparedStructuredScrub<unknown>>();
                for (const slice of entry.CustomColumnSlices) {
                    customResults.set(slice.Key, batchResults.slice(slice.StartIndex, slice.StartIndex + slice.Count));
                    customPlans.set(slice.Key, slice.Plan);
                }
                const prepared: PreparedRecordFindings = {
                    HasResults: true,
                    Policy: entry.Policy,
                    TextResult: entry.TextIndex !== undefined ? batchResults[entry.TextIndex] : undefined,
                    TitleResult: entry.TitleIndex !== undefined ? batchResults[entry.TitleIndex] : undefined,
                    DecoratorResult: entry.DecoratorIndex !== undefined ? batchResults[entry.DecoratorIndex] : undefined,
                    DescriptionResult:
                        entry.DescriptionIndex !== undefined ? batchResults[entry.DescriptionIndex] : undefined,
                    CustomColumnResults: customResults.size > 0 ? customResults : undefined,
                    CustomColumnPlans: customPlans.size > 0 ? customPlans : undefined,
                };
                entry.Record.SetExtension(SCRUB_PII_STAGE, PREPARED_EXTENSION_KEY, prepared);
            }
        }
    }

    /** Executes PII detection, pass-through, tagging, quarantine, or mode-plugin redaction on one `WorkingRecord`. */
    public async Run(record: WorkingRecord, context: StageContext): Promise<StageOutcome> {
        if (context.Signal.aborted) {
            return Outcome.Retry('Cancelled before ScrubPII started');
        }

        try {
            return await this.runInternal(record, context);
        } catch (error) {
            // Never allow raw un-scrubbed text fields (Text/Title/Decorator/Date) OR extractor-mapped
            // customColumns/unsafe columns proposed by an earlier stage in the same chain to be
            // persisted when ScrubPII fails or retries, while preserving safe non-text framework
            // fields (FileType, Modality, ContentType) and SAFE_FRAMEWORK_PIPELINE_COLUMNS.
            ScrubPIIStage.ClearUnsafeChangedFields(record);
            ScrubPIIStage.StripUnscrubbedTextExtensions(record);
            throw error;
        }
    }

    /**
     * Scrubs metadata-only discovered `Content Item` children (`Title`, `Decorator`, `Description`,
     * and non-UUID text `Pipeline.customColumns`, with no inline `Text`) right before `CommitChild`
     * so re-discovery and Sync walks never overwrite already-scrubbed, pseudonymized, or quarantined
     * Content Items with raw PII (F-1).
     *
     * Key invariants:
     * - Irreversible modes scrub metadata in-place preserving original `SetBy`/`Confidence`, so an
     *   unchanged Sync/Discover produces zero changed columns (exact no-op) without clobbering
     *   full-item `ScrubPII:*` attributes.
     * - Reversible modes reuse the existing item's persisted `PIIVault` (never minting a partial vault
     *   that would overwrite `ScrubPII:VaultID` and orphan `[[PII:...]]` tokens in stored `Text`); if
     *   an existing item's vault is unavailable while tokens remain, strips raw metadata and requests
     *   `Reextract` so `Extract -> ScrubPII` cleanly rebuilds a unified vault.
     * - Existing quarantined items keep cleared columns `null` and preserve `ScrubPII:Quarantined='true'`.
     */
    public async ScrubDiscoveredMetadataChild(record: WorkingRecord, context: StageContext): Promise<void> {
        if (context.Signal.aborted) {
            throw new TransientStageError('Cancelled before ScrubPII metadata scrub started');
        }

        try {
            await this.scrubMetadataOnly(record, context, 'discoveredChild');
        } catch (error) {
            this.clearUnscrubbedMetadataPreservingDate(record);
            throw error;
        }
    }

    /**
     * Applies the effective PII policy to a root `Content Item`'s metadata (`Title`, `Decorator`,
     * `Description`, and text `Pipeline.customColumns`) whenever the stage chain includes `ScrubPII`
     * and the root itself was not visited by `ScrubPII.Run` — covering Complete containers (archives,
     * manifests, multi-block files) and terminal `Skipped` or `Failed` outcomes from an earlier stage.
     */
    public async ScrubRootMetadata(record: WorkingRecord, context: StageContext): Promise<void> {
        if (context.Signal.aborted) {
            throw new TransientStageError('Cancelled before ScrubPII root metadata scrub started');
        }

        try {
            await this.scrubMetadataOnly(record, context, 'rootRecord');
        } catch (error) {
            ScrubPIIStage.ClearUnsafeChangedFields(record);
            ScrubPIIStage.StripUnscrubbedTextExtensions(record);
            throw error;
        }
    }

    private async scrubMetadataOnly(
        record: WorkingRecord,
        context: StageContext,
        mode: 'discoveredChild' | 'rootRecord'
    ): Promise<void> {
        const prepared = record.GetExtension<PreparedRecordFindings>(SCRUB_PII_STAGE, PREPARED_EXTENSION_KEY);
        const policy = prepared?.Policy ?? (await this.resolvePolicy(record, context));

        if (policy.Action === 'Off') {
            if (mode === 'rootRecord') {
                await this.handleOffAction(record, context);
            }
            return;
        }
        if (policy.Action === 'TagOnly' && mode === 'discoveredChild') {
            return;
        }

        const existingRow = await this.matchExistingContentItemRow(record, context);
        const existingItemID = record.Identity.RecordID ?? existingRow?.ID ?? null;
        const existingMetadata = existingItemID
            ? await this.loadExistingMetadataAttributes(existingItemID, context)
            : null;

        const fields = this.collectRecordTextFields(record, policy.DetectOptions);
        const metadataFields: RecordTextSnapshot = { ...fields, Text: null };

        // Discovered child already quarantined in DB: never write raw PII metadata back during Sync/Discover.
        // Under Quarantine policy, if the incoming source metadata STILL contains PII (e.g., an item
        // quarantined only for its Title), keep ExtractionStatus='Skipped' via childSkipped + MarkComplete
        // so non-Sync Discover or a changed Date cannot release the item on a clean body before its title is clean (F-2).
        if (mode === 'discoveredChild' && existingMetadata?.Quarantined === true) {
            if (policy.Action === 'Quarantine') {
                const detection = await this.getDetectionResults(metadataFields, policy, prepared, context);
                const allDetectResults = this.flattenDetectionResults(detection, false);
                const entityTypesSet = new Set<PIIEntityType>();
                const totalFindings = this.collectFindingsSummary(allDetectResults, entityTypesSet);
                const hasTruncatedCustom = this.hasTruncatedCustomColumn(metadataFields, detection);
                this.checkMetadataStage2Degraded(allDetectResults, policy, record, context);
                this.preserveExistingQuarantinedChildClears(record);
                if (totalFindings > 0 || hasTruncatedCustom) {
                    record.MarkComplete();
                    record.SetExtension('Pipeline', 'childSkipped', true);
                    record.SetExtension(
                        'Pipeline',
                        'childSkipReason',
                        totalFindings > 0
                            ? `Content item remains quarantined after detecting ${totalFindings} PII finding(s) in discovered metadata`
                            : 'Content item remains quarantined because deeply nested custom columns could not be fully scanned for PII'
                    );
                }
                return;
            }
            this.preserveExistingQuarantinedChildClears(record);
            return;
        }

        const detection = await this.getDetectionResults(metadataFields, policy, prepared, context);
        const allDetectResults = this.flattenDetectionResults(detection, false);
        const entityTypesSet = new Set<PIIEntityType>();
        const totalFindings = this.collectFindingsSummary(allDetectResults, entityTypesSet);
        const entityTypes = Array.from(entityTypesSet);
        const stage2Degraded = this.checkMetadataStage2Degraded(allDetectResults, policy, record, context);
        const hasTruncatedCustom = this.hasTruncatedCustomColumn(metadataFields, detection);

        const hasPlaceholders = this.hasPlaceholderTokens(
            fields.Title,
            fields.Decorator,
            fields.Description,
            ...this.collectCustomColumnStrings(fields)
        );
        const preservedVaultID = hasPlaceholders && existingMetadata?.VaultID ? existingMetadata.VaultID : null;

        if (policy.Action === 'TagOnly') {
            this.writeExtensions(
                record,
                totalFindings,
                entityTypes,
                'TagOnly',
                policy.RedactionModeID,
                false,
                preservedVaultID,
                stage2Degraded,
                false
            );
            await this.persistOrDeferMetadataAttributes(
                record,
                context,
                {
                    Action: 'TagOnly',
                    FindingsCount: totalFindings,
                    EntityTypes: entityTypes,
                    RedactionModeID: policy.RedactionModeID,
                    Quarantined: false,
                    VaultID: preservedVaultID,
                    Stage2Degraded: stage2Degraded,
                },
                hasPlaceholders
            );
            return;
        }

        if (policy.Action === 'Quarantine') {
            await this.handleMetadataQuarantine(
                record,
                metadataFields,
                policy,
                totalFindings,
                entityTypes,
                stage2Degraded,
                existingMetadata,
                preservedVaultID,
                hasPlaceholders,
                hasTruncatedCustom,
                mode,
                context
            );
            return;
        }

        if (totalFindings === 0 && !hasTruncatedCustom) {
            if (mode === 'rootRecord') {
                await this.handleCleanRootMetadata(
                    record,
                    policy,
                    existingMetadata,
                    preservedVaultID,
                    hasPlaceholders,
                    stage2Degraded,
                    context
                );
            }
            return;
        }

        await this.applyMetadataTransformation(
            record,
            metadataFields,
            detection,
            policy,
            totalFindings,
            entityTypes,
            stage2Degraded,
            existingItemID,
            existingRow,
            existingMetadata,
            hasPlaceholders,
            mode,
            context
        );
    }

    private preserveExistingQuarantinedChildClears(record: WorkingRecord): void {
        const stripped = this.clearUnscrubbedMetadataPreservingDate(record);
        const existingClears = record.GetExtension<string[]>('Pipeline', 'clearColumns') ?? [];
        record.SetExtension(
            'Pipeline',
            'clearColumns',
            Array.from(new Set([...existingClears, ...QUARANTINE_BASE_CLEAR_COLUMNS, ...stripped]))
        );
    }

    private checkMetadataStage2Degraded(
        allDetectResults: ReadonlyArray<PIIDetectResult | undefined>,
        policy: EffectiveScrubPolicy,
        record: WorkingRecord,
        context: StageContext
    ): boolean {
        const stage2Degraded = allDetectResults.some((res) => Boolean(res?.Stage2Degraded));
        if (stage2Degraded) {
            if (policy.RequiresStage2 && (policy.Action === 'Quarantine' || !policy.AllowDegradedFallback)) {
                throw new TransientStageError(
                    `ScrubPIIStage: Stage-2 PII detection degraded/unavailable for metadata on '${record.Identity.Key}'; failing closed for retry.`
                );
            }
            context.Log.Warning(
                `ScrubPIIStage: Stage-2 PII detection degraded for metadata on '${record.Identity.Key}'; continuing with Stage-1 results.`
            );
        }
        return stage2Degraded;
    }

    private async handleMetadataQuarantine(
        record: WorkingRecord,
        fields: RecordTextSnapshot,
        policy: EffectiveScrubPolicy,
        totalFindings: number,
        entityTypes: PIIEntityType[],
        stage2Degraded: boolean,
        existingMetadata: Partial<PersistedScrubPIIMetadata> | null,
        preservedVaultID: string | null,
        hasPlaceholders: boolean,
        hasTruncatedCustom: boolean,
        mode: 'discoveredChild' | 'rootRecord',
        context: StageContext
    ): Promise<void> {
        if (totalFindings === 0 && !hasTruncatedCustom) {
            if (mode !== 'rootRecord') {
                return;
            }
            const hasAnyMetadataText = Boolean(
                fields.Title || fields.Decorator || fields.Description || fields.CustomColumnEntries.length > 0
            );
            if (existingMetadata?.Quarantined === true && !hasAnyMetadataText) {
                this.writeExtensions(
                    record,
                    existingMetadata.FindingsCount ?? 0,
                    existingMetadata.EntityTypes ? [...existingMetadata.EntityTypes] : [],
                    'Quarantine',
                    existingMetadata.RedactionModeID ?? policy.RedactionModeID,
                    true,
                    preservedVaultID ?? existingMetadata.VaultID ?? null,
                    stage2Degraded,
                    existingMetadata.PriorVaultUnrecoverable ?? false
                );
                return;
            }
            this.writeExtensions(
                record,
                0,
                [],
                'Quarantine',
                policy.RedactionModeID,
                false,
                preservedVaultID,
                stage2Degraded,
                false
            );
            await this.persistOrDeferMetadataAttributes(
                record,
                context,
                {
                    Action: 'Quarantine',
                    FindingsCount: 0,
                    EntityTypes: [],
                    RedactionModeID: policy.RedactionModeID,
                    Quarantined: false,
                    VaultID: preservedVaultID,
                    Stage2Degraded: stage2Degraded,
                },
                hasPlaceholders
            );
            return;
        }

        const vaultID = existingMetadata?.VaultID ?? null;
        await this.persistOrDeferMetadataAttributes(
            record,
            context,
            {
                Action: 'Quarantine',
                FindingsCount: totalFindings,
                EntityTypes: entityTypes,
                RedactionModeID: policy.RedactionModeID,
                Quarantined: true,
                VaultID: vaultID,
                Stage2Degraded: stage2Degraded,
            },
            false
        );
        await this.markOrDeferQuarantinedChunksForDeletion(record, context);
        ScrubPIIStage.ClearUnsafeChangedFields(record);
        record.MarkComplete();

        if (mode === 'discoveredChild') {
            record.SetExtension('Pipeline', 'childSkipped', true);
            record.SetExtension(
                'Pipeline',
                'childSkipReason',
                `Content item quarantined after detecting ${totalFindings} PII finding(s) in discovered metadata`
            );
        } else {
            record.Restore('Text', null, 0, 'Hydrate');
            record.Restore('Title', null, 0, 'Hydrate');
            record.Restore('Decorator', null, 0, 'Hydrate');
            record.Restore('Date', null, 0, 'Hydrate');
            record.SetExtension('Pipeline', 'checksum', undefined);
            record.SetExtension('Pipeline', 'request', undefined);
            this.writeExtensions(
                record,
                totalFindings,
                entityTypes,
                'Quarantine',
                policy.RedactionModeID,
                true,
                vaultID,
                stage2Degraded,
                false
            );
        }

        const stripped = ScrubPIIStage.StripUnscrubbedTextExtensions(record);
        const existingCols = record.GetExtension<Record<string, unknown>>('Pipeline', 'columns') ?? {};
        record.SetExtension('Pipeline', 'columns', {
            ...existingCols,
            TaggingStatus: 'Skipped',
            SegmentationStatus: 'Skipped',
            EmbeddingStatus: 'Skipped',
        });
        const existingClears = record.GetExtension<string[]>('Pipeline', 'clearColumns') ?? [];
        record.SetExtension(
            'Pipeline',
            'clearColumns',
            Array.from(new Set([...existingClears, ...QUARANTINE_BASE_CLEAR_COLUMNS, ...stripped]))
        );
    }

    private async handleCleanRootMetadata(
        record: WorkingRecord,
        policy: EffectiveScrubPolicy,
        existingMetadata: Partial<PersistedScrubPIIMetadata> | null,
        preservedVaultID: string | null,
        hasPlaceholders: boolean,
        stage2Degraded: boolean,
        context: StageContext
    ): Promise<void> {
        if (preservedVaultID && existingMetadata) {
            const keptAction = existingMetadata.Action ?? policy.Action;
            const keptCount = existingMetadata.FindingsCount ?? 0;
            const keptTypes = existingMetadata.EntityTypes ? [...existingMetadata.EntityTypes] : [];
            const keptModeID = existingMetadata.RedactionModeID ?? policy.RedactionModeID;
            this.writeExtensions(
                record,
                keptCount,
                keptTypes,
                keptAction,
                keptModeID,
                false,
                preservedVaultID,
                stage2Degraded,
                existingMetadata.PriorVaultUnrecoverable ?? false
            );
            if (stage2Degraded || existingMetadata.Quarantined === true) {
                await this.persistOrDeferMetadataAttributes(
                    record,
                    context,
                    {
                        Action: keptAction,
                        FindingsCount: keptCount,
                        EntityTypes: keptTypes,
                        RedactionModeID: keptModeID,
                        Quarantined: false,
                        VaultID: preservedVaultID,
                        Stage2Degraded: stage2Degraded,
                        PriorVaultUnrecoverable: existingMetadata.PriorVaultUnrecoverable,
                    },
                    hasPlaceholders
                );
            }
            return;
        }
        this.writeExtensions(record, 0, [], policy.Action, policy.RedactionModeID, false, null, stage2Degraded, false);
        await this.persistOrDeferMetadataAttributes(
            record,
            context,
            {
                Action: policy.Action,
                FindingsCount: 0,
                EntityTypes: [],
                RedactionModeID: policy.RedactionModeID,
                Quarantined: false,
                VaultID: null,
                Stage2Degraded: stage2Degraded,
            },
            hasPlaceholders
        );
    }

    private async applyMetadataTransformation(
        record: WorkingRecord,
        fields: RecordTextSnapshot,
        detection: RecordDetectionResults,
        policy: EffectiveScrubPolicy,
        totalFindings: number,
        entityTypes: PIIEntityType[],
        stage2Degraded: boolean,
        existingItemID: string | null,
        existingRow: { ID: string; Name: string | null; Text: string | null; ExtractionStatus: string | null } | null,
        existingMetadata: Partial<PersistedScrubPIIMetadata> | null,
        hasPlaceholders: boolean,
        mode: 'discoveredChild' | 'rootRecord',
        context: StageContext
    ): Promise<void> {
        const operatorName = policy.ResolvedMode
            ? policy.ResolvedMode.OperatorName
            : policy.Action === 'Pseudonymize'
              ? 'pseudonymize'
              : 'redact';
        const operator: IPIIRedactionOperator = policy.ResolvedMode
            ? policy.ResolvedMode.Operator
            : policy.Engine.GetOperatorRegistry().Resolve(operatorName);
        const isReversible = Boolean(policy.ResolvedMode ? policy.ResolvedMode.IsReversible : operator.IsReversible);

        const vaultResolution = isReversible
            ? await this.resolveMetadataVault(
                  record,
                  fields,
                  policy,
                  existingItemID,
                  existingRow,
                  existingMetadata,
                  mode,
                  context
              )
            : {
                  Vault: undefined,
                  VaultPrincipal: undefined,
                  ReusedExisting: false,
                  VaultSizeBefore: 0,
                  VaultNeedsRenewal: false,
                  ExpectedVersion: undefined,
                  PriorVaultUnrecoverable: false,
                  RebuildingForReextract: false,
              };

        const {
            Vault: vault,
            VaultPrincipal: vaultPrincipal,
            ReusedExisting: reusedExistingVault,
            VaultSizeBefore: vaultSizeBefore,
            VaultNeedsRenewal: vaultNeedsRenewal,
            ExpectedVersion: expectedVaultVersion,
            PriorVaultUnrecoverable: priorVaultUnrecoverable,
            RebuildingForReextract: rebuildingForReextract,
        } = vaultResolution;

        const scrubbedTitle = this.transformIfDetected(fields.Title, detection.TitleResult, operator, operatorName, vault);
        const scrubbedDecorator = this.transformIfDetected(
            fields.Decorator,
            detection.DecoratorResult,
            operator,
            operatorName,
            vault
        );
        const scrubbedDescription = this.transformIfDetected(
            fields.Description,
            detection.DescriptionResult,
            operator,
            operatorName,
            vault
        );
        const scrubbedCustomColumns = this.scrubCustomColumns(
            record,
            fields,
            detection,
            operator,
            isReversible,
            vault,
            context
        );

        let vaultId: string | null = null;
        if (vault && vault.Size > 0) {
            vaultId = vault.VaultID;
        } else if (hasPlaceholders && existingMetadata?.VaultID) {
            vaultId = existingMetadata.VaultID;
        }

        const incrementalMerge = reusedExistingVault && hasPlaceholders;
        const mergedFindingsCount = incrementalMerge
            ? (existingMetadata?.FindingsCount ?? 0) + totalFindings
            : totalFindings;
        const mergedEntityTypes = incrementalMerge
            ? Array.from(new Set<PIIEntityType>([...(existingMetadata?.EntityTypes ?? []), ...entityTypes]))
            : entityTypes;

        if (mode === 'rootRecord') {
            if (vault && vault.Size > 0 && !context.IsTest && (!reusedExistingVault || vault.Size > vaultSizeBefore || vaultNeedsRenewal)) {
                await this.saveVaultSnapshot(vault, vaultPrincipal, context, policy.VaultTTLMs, expectedVaultVersion);
            }
            await this.persistOrDeferMetadataAttributes(
                record,
                context,
                {
                    Action: policy.Action,
                    FindingsCount: mergedFindingsCount,
                    EntityTypes: mergedEntityTypes,
                    RedactionModeID: policy.RedactionModeID,
                    Quarantined: false,
                    VaultID: vaultId,
                    Stage2Degraded: stage2Degraded,
                    PriorVaultUnrecoverable: priorVaultUnrecoverable,
                },
                hasPlaceholders
            );
            this.writeExtensions(
                record,
                mergedFindingsCount,
                mergedEntityTypes,
                policy.Action,
                policy.RedactionModeID,
                false,
                vaultId,
                stage2Degraded,
                priorVaultUnrecoverable
            );
        } else if (vault && vault.Size > 0 && !context.IsTest) {
            if (reusedExistingVault) {
                // Persist renewed ExpiresAt (once < half TTL remains) or newly added metadata entries in place
                // with optimistic-concurrency version checking so concurrent saves never drop tokens (F-1).
                if (vault.Size > vaultSizeBefore || vaultNeedsRenewal) {
                    await this.saveVaultSnapshot(vault, vaultPrincipal, context, policy.VaultTTLMs, expectedVaultVersion);
                }
            } else {
                // Brand-new discovered child or expired-vault rebuild for Reextract: save the fresh vault
                // and persist ScrubPII:VaultID post-commit so Extract -> ScrubPII reuses this exact vault.
                this.deferVaultAndMetadataPostCommit(
                    record,
                    context,
                    vault,
                    vaultPrincipal,
                    policy.VaultTTLMs,
                    {
                        Action: policy.Action,
                        FindingsCount: totalFindings,
                        EntityTypes: entityTypes,
                        RedactionModeID: policy.RedactionModeID,
                        Quarantined: false,
                        VaultID: vault.VaultID,
                        Stage2Degraded: stage2Degraded,
                        PriorVaultUnrecoverable: false,
                    },
                    existingItemID,
                    existingMetadata,
                    false,
                    rebuildingForReextract
                );
            }
        }

        if (scrubbedTitle !== null) {
            this.proposeScrubbedField(record, 'Title', scrubbedTitle);
        }
        if (scrubbedDecorator !== null) {
            this.proposeScrubbedField(record, 'Decorator', scrubbedDecorator);
        }
        if (scrubbedDescription !== null) {
            record.SetExtension('Pipeline', 'description', scrubbedDescription);
            const existingCols = record.GetExtension<Record<string, unknown>>('Pipeline', 'columns') ?? {};
            record.SetExtension('Pipeline', 'columns', {
                ...existingCols,
                Description: scrubbedDescription,
            });
        }
        this.applyScrubbedCustomColumns(record, scrubbedCustomColumns, fields.HasCustomDescription);
    }

    private async resolveMetadataVault(
        record: WorkingRecord,
        fields: RecordTextSnapshot,
        policy: EffectiveScrubPolicy,
        existingItemID: string | null,
        existingRow: { ID: string; Name: string | null; Text: string | null; ExtractionStatus: string | null } | null,
        existingMetadata: Partial<PersistedScrubPIIMetadata> | null,
        mode: 'discoveredChild' | 'rootRecord',
        context: StageContext
    ): Promise<{
        Vault: PIIVault | undefined;
        VaultPrincipal: UserInfo;
        ReusedExisting: boolean;
        VaultSizeBefore: number;
        VaultNeedsRenewal: boolean;
        ExpectedVersion?: number;
        PriorVaultUnrecoverable: boolean;
        RebuildingForReextract: boolean;
    }> {
        const vaultPrincipal = await this.resolvePipelineVaultUser(context);
        const storedTextHasTokens = this.hasPlaceholderTokens(existingRow?.Text, existingRow?.Name);
        const existingVaultID = existingMetadata?.VaultID ?? null;

        if (existingItemID && existingVaultID) {
            const loaded = await this.tryLoadExistingVault(existingVaultID, policy, context, vaultPrincipal);
            if (loaded) {
                if (existingRow?.Text) loaded.Vault.ReserveTokens(existingRow.Text);
                if (existingRow?.Name) loaded.Vault.ReserveTokens(existingRow.Name);
                this.reserveExistingTokensInVault(loaded.Vault, fields);
                return {
                    Vault: loaded.Vault,
                    VaultPrincipal: vaultPrincipal,
                    ReusedExisting: true,
                    VaultSizeBefore: loaded.Vault.Size,
                    VaultNeedsRenewal: loaded.NeedsRenewal,
                    ExpectedVersion: loaded.ExpectedVersion,
                    PriorVaultUnrecoverable: false,
                    RebuildingForReextract: false,
                };
            }
            if (mode === 'discoveredChild') {
                // Existing vault is expired/swept/inaccessible: mint one clean fresh vault from the
                // raw discovered metadata (without reserving orphaned indices from dead Text/Name)
                // and schedule Reextract so Extract -> ScrubPII reuses this exact vault for Text,
                // keeping unchanged content's tokens & Checksum idempotent with zero downstream resets.
                if (!context.IsTest) {
                    MJPIIProtectionEngine.Instance.AssertDurableEncryptedVaultStorage('ScrubPIIStage reversible mode');
                }
                context.Log.Warning(
                    `ScrubPIIStage: prior PII vault '${existingVaultID}' for Content Item '${record.Identity.Key}' is unrecoverable during discovery; rebuilding fresh unified vault and scheduling re-extraction.`
                );
                const rebuiltVault = new PIIVault({ OwnerUserID: vaultPrincipal?.ID, TTLMs: policy.VaultTTLMs });
                this.reserveExistingTokensInVault(rebuiltVault, fields);
                record.SetExtension('Pipeline', 'request', 'Reextract');
                return {
                    Vault: rebuiltVault,
                    VaultPrincipal: vaultPrincipal,
                    ReusedExisting: false,
                    VaultSizeBefore: 0,
                    VaultNeedsRenewal: false,
                    PriorVaultUnrecoverable: false,
                    RebuildingForReextract: true,
                };
            }
            if (!context.IsTest) {
                MJPIIProtectionEngine.Instance.AssertDurableEncryptedVaultStorage('ScrubPIIStage reversible mode');
            }
            context.Log.Warning(
                `ScrubPIIStage: prior PII vault '${existingVaultID}' for Content Item '${record.Identity.Key}' could not be reused while scrubbing root metadata; minting fresh vault with reserved token indices.`
            );
            const freshVault = new PIIVault({ OwnerUserID: vaultPrincipal?.ID, TTLMs: policy.VaultTTLMs });
            if (existingRow?.Text) freshVault.ReserveTokens(existingRow.Text);
            if (existingRow?.Name) freshVault.ReserveTokens(existingRow.Name);
            this.reserveExistingTokensInVault(freshVault, fields);
            return {
                Vault: freshVault,
                VaultPrincipal: vaultPrincipal,
                ReusedExisting: false,
                VaultSizeBefore: 0,
                VaultNeedsRenewal: false,
                PriorVaultUnrecoverable: true,
                RebuildingForReextract: false,
            };
        }

        if (mode === 'discoveredChild' && existingItemID && storedTextHasTokens) {
            if (!context.IsTest) {
                MJPIIProtectionEngine.Instance.AssertDurableEncryptedVaultStorage('ScrubPIIStage reversible mode');
            }
            const rebuiltVault = new PIIVault({ OwnerUserID: vaultPrincipal?.ID, TTLMs: policy.VaultTTLMs });
            this.reserveExistingTokensInVault(rebuiltVault, fields);
            record.SetExtension('Pipeline', 'request', 'Reextract');
            return {
                Vault: rebuiltVault,
                VaultPrincipal: vaultPrincipal,
                ReusedExisting: false,
                VaultSizeBefore: 0,
                VaultNeedsRenewal: false,
                PriorVaultUnrecoverable: false,
                RebuildingForReextract: true,
            };
        }

        if (!context.IsTest) {
            MJPIIProtectionEngine.Instance.AssertDurableEncryptedVaultStorage('ScrubPIIStage reversible mode');
        }
        const newVault = new PIIVault({ OwnerUserID: vaultPrincipal?.ID, TTLMs: policy.VaultTTLMs });
        if (existingRow?.Text) newVault.ReserveTokens(existingRow.Text);
        if (existingRow?.Name) newVault.ReserveTokens(existingRow.Name);
        this.reserveExistingTokensInVault(newVault, fields);
        return {
            Vault: newVault,
            VaultPrincipal: vaultPrincipal,
            ReusedExisting: false,
            VaultSizeBefore: 0,
            VaultNeedsRenewal: false,
            PriorVaultUnrecoverable: false,
            RebuildingForReextract: false,
        };
    }

    /** Matches an existing `MJ: Content Items` row for a discovered child by `(ContentSourceID, URL)` or `RecordID`. */
    private async matchExistingContentItemRow(
        record: WorkingRecord,
        context: StageContext
    ): Promise<{ ID: string; Name: string | null; Text: string | null; ExtractionStatus: string | null } | null> {
        if (!context.Provider || !('RunView' in context.Provider) || typeof context.Provider.RunView !== 'function') {
            return null;
        }
        const rv = RunView.FromMetadataProvider(context.Provider);
        let extraFilter: string;
        if (record.Identity.RecordID) {
            extraFilter = WhereEqual({ ID: record.Identity.RecordID });
        } else {
            const sourceID = record.GetExtension<string>('Pipeline', 'contentSourceID');
            const url = record.Identity.EphemeralID;
            if (!sourceID || !url) {
                return null;
            }
            extraFilter = WhereEqual({ ContentSourceID: sourceID, URL: url, DeleteStatus: null });
        }
        const res = await rv.RunView<{
            ID: string;
            Name?: string | null;
            Text?: string | null;
            ExtractionStatus?: string | null;
        }>(
            {
                EntityName: 'MJ: Content Items',
                ExtraFilter: extraFilter,
                OrderBy: '__mj_CreatedAt',
                Fields: ['ID', 'Name', 'Text', 'ExtractionStatus'],
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'simple',
            },
            context.ContextUser
        );
        if (!res.Success) {
            throw new TransientStageError(
                `ScrubPIIStage: failed looking up existing Content Item for '${record.Identity.Key}': ${res.ErrorMessage ?? 'unknown error'}`
            );
        }
        const row = res.Results?.[0];
        if (!row?.ID) {
            return null;
        }
        return {
            ID: row.ID,
            Name: typeof row.Name === 'string' ? row.Name : null,
            Text: typeof row.Text === 'string' ? row.Text : null,
            ExtractionStatus: typeof row.ExtractionStatus === 'string' ? row.ExtractionStatus : null,
        };
    }

    /**
     * Loads an existing durable vault and indicates whether its remaining TTL has dropped below
     * `VAULT_RENEWAL_THRESHOLD_FRACTION * VaultTTLMs` so callers persist an in-place TTL renewal.
     * Returns `null` when expired, missing/swept, or inaccessible; throws `TransientStageError` on DB errors.
     */
    private async tryLoadExistingVault(
        existingVaultID: string,
        policy: EffectiveScrubPolicy,
        context: StageContext,
        vaultPrincipal: UserInfo
    ): Promise<{ Vault: PIIVault; NeedsRenewal: boolean; ExpectedVersion?: number } | null> {
        if (context.IsTest) {
            return {
                Vault: new PIIVault({
                    VaultID: existingVaultID,
                    OwnerUserID: vaultPrincipal?.ID,
                    TTLMs: policy.VaultTTLMs,
                }),
                NeedsRenewal: false,
            };
        }
        const storage = MJPIIProtectionEngine.Instance.VaultStorage;
        try {
            let snapshot: ReturnType<PIIVault['ExportSnapshot']> | undefined;
            let expectedVersion: number | undefined;
            if (storage instanceof EncryptedPIIVaultStorage) {
                const versioned = await storage.LoadForUserWithVersion(existingVaultID, vaultPrincipal, context.Provider, {
                    ThrowOnExpired: true,
                });
                snapshot = versioned?.Snapshot;
                expectedVersion = versioned?.Version;
            } else {
                snapshot = await storage.Load(existingVaultID);
            }
            if (!snapshot) {
                return null;
            }
            const now = Date.now();
            const remainingMs = snapshot.ExpiresAt !== undefined ? snapshot.ExpiresAt - now : Number.POSITIVE_INFINITY;
            const needsRenewal =
                snapshot.ExpiresAt !== undefined && remainingMs < policy.VaultTTLMs * VAULT_RENEWAL_THRESHOLD_FRACTION;
            const nextExpiresAt = needsRenewal
                ? Math.max(snapshot.ExpiresAt ?? 0, now + policy.VaultTTLMs)
                : snapshot.ExpiresAt;
            return {
                Vault: PIIVault.FromSnapshot({
                    ...snapshot,
                    ExpiresAt: nextExpiresAt,
                }),
                NeedsRenewal: needsRenewal,
                ExpectedVersion: expectedVersion,
            };
        } catch (err) {
            if (err instanceof PIIVaultExpiredError || err instanceof PIIVaultAccessDeniedError) {
                return null;
            }
            if (
                err instanceof TransientStageError ||
                err instanceof FatalStageError ||
                err instanceof PIIVaultStorageNotConfiguredError
            ) {
                throw err;
            }
            throw new TransientStageError(
                `ScrubPIIStage: failed loading prior PII vault '${existingVaultID}': ${err instanceof Error ? err.message : String(err)}`,
                { cause: err }
            );
        }
    }

    /**
     * Saves `vault` to `MJPIIProtectionEngine.Instance.VaultStorage`, optionally extending `ExpiresAt`
     * to `now + extendTTLMs` and enforcing `expectedVersion` optimistic concurrency so concurrent
     * pipeline writers never overwrite each other's token mappings (F-1).
     */
    private async saveVaultSnapshot(
        vault: PIIVault,
        vaultPrincipal: UserInfo | undefined,
        context: StageContext,
        extendTTLMs?: number,
        expectedVersion?: number
    ): Promise<void> {
        const storage = MJPIIProtectionEngine.Instance.VaultStorage;
        const rawSnapshot = vault.ExportSnapshot();
        const snapshot =
            extendTTLMs !== undefined
                ? { ...rawSnapshot, ExpiresAt: Math.max(rawSnapshot.ExpiresAt ?? 0, Date.now() + extendTTLMs) }
                : rawSnapshot;
        if (storage instanceof EncryptedPIIVaultStorage) {
            try {
                await storage.SaveForUser(
                    snapshot,
                    vaultPrincipal ?? context.ContextUser,
                    context.Provider,
                    expectedVersion !== undefined ? { ExpectedVersion: expectedVersion } : undefined
                );
            } catch (err) {
                if (err instanceof PIIVaultConflictError) {
                    throw new TransientStageError(
                        `ScrubPIIStage: concurrent modification detected while saving PII vault '${vault.VaultID}'; retrying so no token mappings are dropped.`,
                        { cause: err }
                    );
                }
                throw err;
            }
        } else {
            await storage.Save(snapshot);
        }
    }

    /** Clears proposed raw text fields & custom text columns while preserving an incoming `Date` proposal. */
    private clearUnscrubbedMetadataPreservingDate(record: WorkingRecord): string[] {
        const proposedDate = record.ChangedFields.includes('Date') ? record.GetField('Date') : undefined;
        record.ClearChanged();
        if (proposedDate) {
            record.Propose('Date', proposedDate.Value, proposedDate.Confidence, proposedDate.SetBy);
        }
        return ScrubPIIStage.StripUnscrubbedTextExtensions(record);
    }

    private async runInternal(record: WorkingRecord, context: StageContext): Promise<StageOutcome> {
        const prepared = record.GetExtension<PreparedRecordFindings>(SCRUB_PII_STAGE, PREPARED_EXTENSION_KEY);
        const policy = prepared?.Policy ?? (await this.resolvePolicy(record, context));

        if (policy.Action === 'Off') {
            return this.handleOffAction(record, context);
        }

        const fields = this.collectRecordTextFields(record, policy.DetectOptions);
        const unscannedMedia = this.isUnscannedTextlessMedia(record, fields);
        const blockUnscannedMedia = this.mustBlockUnscannedMedia(policy, unscannedMedia);

        let detection: RecordDetectionResults;
        let stage2FailedClosedOnBlockedMedia = false;
        try {
            detection = await this.getDetectionResults(fields, policy, prepared, context);
        } catch (err) {
            if (blockUnscannedMedia && err instanceof PIIStage2FailedClosedError) {
                detection = {};
                stage2FailedClosedOnBlockedMedia = true;
            } else {
                throw err;
            }
        }

        const allDetectResults = this.flattenDetectionResults(detection, true);

        const entityTypesSet = new Set<PIIEntityType>();
        const totalFindings = this.collectFindingsSummary(allDetectResults, entityTypesSet);
        const entityTypes = Array.from(entityTypesSet);
        const hasTruncatedCustom = this.hasTruncatedCustomColumn(fields, detection);
        const stage2Degraded =
            stage2FailedClosedOnBlockedMedia || allDetectResults.some((res) => Boolean(res?.Stage2Degraded));
        if (stage2Degraded && !blockUnscannedMedia) {
            if (policy.RequiresStage2 && (policy.Action === 'Quarantine' || !policy.AllowDegradedFallback)) {
                throw new TransientStageError(
                    `ScrubPIIStage: Stage-2 PII detection degraded/unavailable for Content Item '${record.Identity.Key}' while '${policy.Action}' / semantic protection is active; failing closed for retry.`
                );
            }
            context.Log.Warning(
                `ScrubPIIStage: Stage-2 PII detection degraded for Content Item '${record.Identity.Key}'; continuing with Stage-1 results.`
            );
        }

        if (unscannedMedia) {
            this.logUnscannedMediaWarning(record, policy, blockUnscannedMedia, context);
        }

        const hasPlaceholders = this.hasPlaceholderTokens(
            fields.Text,
            fields.Title,
            fields.Decorator,
            fields.Description,
            ...this.collectCustomColumnStrings(fields)
        );
        // Match an existing Content Item row for unpersisted inline-text children so unchanged Sync/Discover
        // reuses its persisted PIIVault instead of minting a brand-new vault row on every run.
        const existingRow =
            !record.Identity.RecordID && !context.IsTest ? await this.matchExistingContentItemRow(record, context) : null;
        const existingItemID = record.Identity.RecordID ?? existingRow?.ID ?? null;
        const existingMetadata = existingItemID
            ? await this.loadExistingMetadataAttributes(existingItemID, context)
            : null;
        const wasQuarantined = existingMetadata?.Quarantined === true;
        const preservedVaultID = hasPlaceholders && existingMetadata?.VaultID ? existingMetadata.VaultID : null;

        if (blockUnscannedMedia) {
            const skipReason =
                totalFindings > 0
                    ? `Content item quarantined: detected ${totalFindings} PII finding(s) in metadata and textless media cannot be scanned for PII`
                    : `Content item quarantined: textless media cannot be scanned for PII under '${policy.Action}' policy (set PIIAllowUnscannedMedia=true to opt in)`;
            return this.quarantineRecord(
                record,
                policy,
                totalFindings,
                entityTypes,
                preservedVaultID,
                stage2Degraded,
                true,
                hasPlaceholders,
                skipReason,
                context
            );
        }

        if (policy.Action === 'TagOnly') {
            this.writeExtensions(
                record,
                totalFindings,
                entityTypes,
                'TagOnly',
                policy.RedactionModeID,
                false,
                preservedVaultID,
                stage2Degraded,
                false,
                unscannedMedia
            );
            if (wasQuarantined) {
                record.SetExtension(SCRUB_PII_STAGE, 'releasedFromQuarantine', true);
            }
            await this.persistOrDeferMetadataAttributes(
                record,
                context,
                {
                    Action: 'TagOnly',
                    FindingsCount: totalFindings,
                    EntityTypes: entityTypes,
                    RedactionModeID: policy.RedactionModeID,
                    Quarantined: false,
                    VaultID: preservedVaultID,
                    Stage2Degraded: stage2Degraded,
                    MediaNotScanned: unscannedMedia,
                },
                hasPlaceholders
            );
            if (unscannedMedia) {
                return Outcome.Complete(
                    totalFindings > 0
                        ? `Tagged ${totalFindings} PII finding(s) in metadata; media not scanned for PII`
                        : 'Media not scanned for PII (no extracted text available)'
                );
            }
            return Outcome.Complete(
                totalFindings > 0 ? `Tagged ${totalFindings} PII finding(s) without modifying content` : null
            );
        }

        const hasAnyScannableText = Boolean(
            fields.Text ||
                fields.Title ||
                fields.Decorator ||
                fields.Description ||
                fields.CustomColumnEntries.length > 0
        );

        if (policy.Action === 'Quarantine') {
            if (
                totalFindings === 0 &&
                !hasTruncatedCustom &&
                existingMetadata?.Quarantined === true &&
                !hasAnyScannableText &&
                !(unscannedMedia && policy.AllowUnscannedMedia)
            ) {
                // Re-running standalone ScrubPII over a previously quarantined & cleared item: preserve
                // the durable quarantine audit attributes instead of overwriting them with clean/0 (F-3).
                const preservedCount = existingMetadata.FindingsCount ?? 0;
                const preservedTypes = existingMetadata.EntityTypes ? [...existingMetadata.EntityTypes] : [];
                const preservedModeID = existingMetadata.RedactionModeID ?? policy.RedactionModeID;
                const keptVaultID = preservedVaultID ?? existingMetadata.VaultID ?? null;
                this.writeExtensions(
                    record,
                    preservedCount,
                    preservedTypes,
                    'Quarantine',
                    preservedModeID,
                    true,
                    keptVaultID,
                    stage2Degraded,
                    existingMetadata.PriorVaultUnrecoverable ?? false,
                    Boolean(existingMetadata.MediaNotScanned || unscannedMedia)
                );
                record.ClearChanged();
                record.MarkComplete();
                return Outcome.Skipped('Preserved existing PII quarantine disposition on previously cleared content item');
            }
            if (totalFindings > 0 || hasTruncatedCustom) {
                return this.quarantineRecord(
                    record,
                    policy,
                    totalFindings,
                    entityTypes,
                    preservedVaultID,
                    stage2Degraded,
                    unscannedMedia,
                    hasPlaceholders,
                    totalFindings > 0
                        ? `Content item quarantined after detecting ${totalFindings} PII finding(s)`
                        : 'Content item quarantined because deeply nested custom columns could not be fully scanned for PII',
                    context
                );
            }
            this.writeExtensions(
                record,
                0,
                [],
                'Quarantine',
                policy.RedactionModeID,
                false,
                preservedVaultID,
                stage2Degraded,
                false,
                unscannedMedia
            );
            await this.persistOrDeferMetadataAttributes(
                record,
                context,
                {
                    Action: 'Quarantine',
                    FindingsCount: 0,
                    EntityTypes: [],
                    RedactionModeID: policy.RedactionModeID,
                    Quarantined: false,
                    VaultID: preservedVaultID,
                    Stage2Degraded: stage2Degraded,
                    MediaNotScanned: unscannedMedia,
                },
                hasPlaceholders
            );
            if (wasQuarantined) {
                record.SetExtension(SCRUB_PII_STAGE, 'releasedFromQuarantine', true);
            }
            return Outcome.Complete(
                unscannedMedia ? 'Media not scanned for PII (explicitly allowed via PIIAllowUnscannedMedia)' : null
            );
        }

        if (totalFindings === 0 && !hasTruncatedCustom) {
            if (preservedVaultID && existingMetadata) {
                // Re-run over already-pseudonymized content: preserve the existing vault handle and earlier
                // scrubbing metadata instead of wiping ScrubPII:VaultID while [[PII:...]] tokens remain (F-3).
                const keptAction = existingMetadata.Action ?? policy.Action;
                const keptCount = existingMetadata.FindingsCount ?? 0;
                const keptTypes = existingMetadata.EntityTypes ? [...existingMetadata.EntityTypes] : [];
                const keptModeID = existingMetadata.RedactionModeID ?? policy.RedactionModeID;
                const keptQuarantined = false;
                this.writeExtensions(
                    record,
                    keptCount,
                    keptTypes,
                    keptAction,
                    keptModeID,
                    keptQuarantined,
                    preservedVaultID,
                    stage2Degraded,
                    existingMetadata.PriorVaultUnrecoverable ?? false,
                    unscannedMedia
                );
                if (wasQuarantined) {
                    record.SetExtension(SCRUB_PII_STAGE, 'releasedFromQuarantine', true);
                }
                if (stage2Degraded || wasQuarantined || unscannedMedia !== Boolean(existingMetadata.MediaNotScanned)) {
                    await this.persistOrDeferMetadataAttributes(
                        record,
                        context,
                        {
                            Action: keptAction,
                            FindingsCount: keptCount,
                            EntityTypes: keptTypes,
                            RedactionModeID: keptModeID,
                            Quarantined: keptQuarantined,
                            VaultID: preservedVaultID,
                            Stage2Degraded: stage2Degraded,
                            PriorVaultUnrecoverable: existingMetadata.PriorVaultUnrecoverable,
                            MediaNotScanned: unscannedMedia,
                        },
                        hasPlaceholders
                    );
                }
                return Outcome.Complete(
                    unscannedMedia
                        ? 'Preserved existing pseudonymized PII vault handle; media not scanned for PII'
                        : 'Preserved existing pseudonymized PII vault handle'
                );
            }
            this.writeExtensions(
                record,
                0,
                [],
                policy.Action,
                policy.RedactionModeID,
                false,
                null,
                stage2Degraded,
                false,
                unscannedMedia
            );
            if (wasQuarantined) {
                record.SetExtension(SCRUB_PII_STAGE, 'releasedFromQuarantine', true);
            }
            await this.persistOrDeferMetadataAttributes(
                record,
                context,
                {
                    Action: policy.Action,
                    FindingsCount: 0,
                    EntityTypes: [],
                    RedactionModeID: policy.RedactionModeID,
                    Quarantined: false,
                    VaultID: null,
                    Stage2Degraded: stage2Degraded,
                    MediaNotScanned: unscannedMedia,
                },
                hasPlaceholders
            );
            return Outcome.Complete(
                unscannedMedia ? 'Media not scanned for PII (no extracted text available)' : null
            );
        }

        return this.applyTransformation(
            record,
            fields,
            detection,
            policy,
            totalFindings,
            entityTypes,
            context,
            existingItemID,
            existingMetadata,
            hasPlaceholders,
            stage2Degraded,
            unscannedMedia
        );
    }

    /** Quarantines a record (retiring live chunks, clearing unsafe text & inline media, skipping downstream stages). */
    private async quarantineRecord(
        record: WorkingRecord,
        policy: EffectiveScrubPolicy,
        totalFindings: number,
        entityTypes: PIIEntityType[],
        preservedVaultID: string | null,
        stage2Degraded: boolean,
        mediaNotScanned: boolean,
        hasPlaceholders: boolean,
        skipReason: string,
        context: StageContext
    ): Promise<StageOutcome> {
        this.writeExtensions(
            record,
            totalFindings,
            entityTypes,
            policy.Action,
            policy.RedactionModeID,
            true,
            preservedVaultID,
            stage2Degraded,
            false,
            mediaNotScanned
        );
        await this.persistOrDeferMetadataAttributes(
            record,
            context,
            {
                Action: policy.Action,
                FindingsCount: totalFindings,
                EntityTypes: entityTypes,
                RedactionModeID: policy.RedactionModeID,
                Quarantined: true,
                VaultID: preservedVaultID,
                Stage2Degraded: stage2Degraded,
                MediaNotScanned: mediaNotScanned,
            },
            hasPlaceholders
        );
        await this.markOrDeferQuarantinedChunksForDeletion(record, context);
        ScrubPIIStage.ClearUnsafeChangedFields(record);
        record.MarkComplete();
        const strippedTextColumns = ScrubPIIStage.StripUnscrubbedTextExtensions(record);
        record.SetExtension('Pipeline', 'mediaBlocks', undefined);
        record.SetExtension('Pipeline', 'embedContent', undefined);
        const sanitizedColumns = record.GetExtension<Record<string, unknown>>('Pipeline', 'columns') ?? {};
        record.SetExtension('Pipeline', 'columns', {
            ...sanitizedColumns,
            TaggingStatus: 'Skipped',
            SegmentationStatus: 'Skipped',
            EmbeddingStatus: 'Skipped',
        });
        const existingClears = record.GetExtension<string[]>('Pipeline', 'clearColumns') ?? [];
        record.SetExtension(
            'Pipeline',
            'clearColumns',
            Array.from(new Set([...existingClears, ...QUARANTINE_BASE_CLEAR_COLUMNS, ...strippedTextColumns]))
        );
        return Outcome.Skipped(skipReason);
    }

    private async applyTransformation(
        record: WorkingRecord,
        fields: RecordTextSnapshot,
        detection: RecordDetectionResults,
        policy: EffectiveScrubPolicy,
        totalFindings: number,
        entityTypes: PIIEntityType[],
        context: StageContext,
        existingItemID: string | null,
        existingMetadata: Partial<PersistedScrubPIIMetadata> | null,
        hasPlaceholders: boolean,
        stage2Degraded: boolean,
        unscannedMedia: boolean
    ): Promise<StageOutcome> {
        const operatorName = policy.ResolvedMode
            ? policy.ResolvedMode.OperatorName
            : policy.Action === 'Pseudonymize'
              ? 'pseudonymize'
              : 'redact';

        // Use the resolved MJ: Redaction Modes plugin operator directly (zero per-record engine cloning — F-7).
        const operator: IPIIRedactionOperator = policy.ResolvedMode
            ? policy.ResolvedMode.Operator
            : policy.Engine.GetOperatorRegistry().Resolve(operatorName);
        const isReversible = Boolean(policy.ResolvedMode ? policy.ResolvedMode.IsReversible : operator.IsReversible);

        if (isReversible && !context.IsTest) {
            // Fail closed before mutating ContentItem fields if no durable encrypted vault store is
            // configured (F-8): otherwise [[PII:...]] tokens would be saved with an unrecoverable handle.
            MJPIIProtectionEngine.Instance.AssertDurableEncryptedVaultStorage('ScrubPIIStage reversible mode');
        }

        let vault: PIIVault | undefined;
        let reusedExistingVault = false;
        let vaultSizeBefore = 0;
        let vaultNeedsRenewal = false;
        let expectedVaultVersion: number | undefined;
        let priorVaultUnrecoverable = false;
        let vaultPrincipal: UserInfo | undefined;
        if (isReversible) {
            vaultPrincipal = await this.resolvePipelineVaultUser(context);
            const loaded = await this.resolveOrCreateVaultForRecord(
                record,
                policy,
                context,
                vaultPrincipal,
                existingMetadata,
                hasPlaceholders
            );
            vault = loaded.Vault;
            reusedExistingVault = loaded.ReusedExisting;
            vaultSizeBefore = loaded.VaultSizeBefore;
            vaultNeedsRenewal = loaded.VaultNeedsRenewal;
            expectedVaultVersion = loaded.ExpectedVersion;
            priorVaultUnrecoverable = loaded.PriorVaultUnrecoverable;
            this.reserveExistingTokensInVault(vault, fields);
        }

        const scrubbedText = this.transformIfDetected(fields.Text, detection.TextResult, operator, operatorName, vault);
        const scrubbedTitle = this.transformIfDetected(fields.Title, detection.TitleResult, operator, operatorName, vault);
        const scrubbedDecorator = this.transformIfDetected(
            fields.Decorator,
            detection.DecoratorResult,
            operator,
            operatorName,
            vault
        );
        const scrubbedDescription = this.transformIfDetected(
            fields.Description,
            detection.DescriptionResult,
            operator,
            operatorName,
            vault
        );
        const scrubbedCustomColumns = this.scrubCustomColumns(
            record,
            fields,
            detection,
            operator,
            isReversible,
            vault,
            context
        );

        let vaultId: string | null = null;
        if (vault && vault.Size > 0) {
            vaultId = vault.VaultID;
        } else if (hasPlaceholders && existingMetadata?.VaultID) {
            vaultId = existingMetadata.VaultID;
        }

        const incrementalMerge = reusedExistingVault && hasPlaceholders;
        const mergedFindingsCount = incrementalMerge
            ? (existingMetadata?.FindingsCount ?? 0) + totalFindings
            : totalFindings;
        const mergedEntityTypes = incrementalMerge
            ? Array.from(new Set<PIIEntityType>([...(existingMetadata?.EntityTypes ?? []), ...entityTypes]))
            : entityTypes;

        const desiredMetadata: PersistedScrubPIIMetadata = {
            Action: policy.Action,
            FindingsCount: mergedFindingsCount,
            EntityTypes: mergedEntityTypes,
            RedactionModeID: policy.RedactionModeID,
            Quarantined: false,
            VaultID: vaultId,
            Stage2Degraded: stage2Degraded,
            PriorVaultUnrecoverable: priorVaultUnrecoverable,
            MediaNotScanned: unscannedMedia,
        };

        await this.persistTransformationVaultAndMetadata(
            record,
            context,
            vault,
            vaultPrincipal,
            policy.VaultTTLMs,
            reusedExistingVault,
            vaultSizeBefore,
            vaultNeedsRenewal,
            expectedVaultVersion,
            desiredMetadata,
            existingItemID,
            existingMetadata,
            hasPlaceholders
        );

        if (scrubbedText !== null) {
            this.proposeScrubbedField(record, 'Text', scrubbedText);
            // Align Pipeline.checksum with the scrubbed text that will actually be persisted so enabling
            // or changing redaction on already-indexed content forces a downstream reset (F-2), while
            // re-extracting unchanged content under the same policy remains idempotent.
            record.SetExtension('Pipeline', 'checksum', this.sha256Text(scrubbedText));
            record.SetExtension(SCRUB_PII_STAGE, 'textModified', true);
        }
        if (scrubbedTitle !== null) {
            this.proposeScrubbedField(record, 'Title', scrubbedTitle);
        }
        if (scrubbedDecorator !== null) {
            this.proposeScrubbedField(record, 'Decorator', scrubbedDecorator);
        }
        if (scrubbedDescription !== null) {
            record.SetExtension('Pipeline', 'description', scrubbedDescription);
            const existingColumns = record.GetExtension<Record<string, unknown>>('Pipeline', 'columns') ?? {};
            record.SetExtension('Pipeline', 'columns', {
                ...existingColumns,
                Description: scrubbedDescription,
            });
        }
        this.applyScrubbedCustomColumns(record, scrubbedCustomColumns, fields.HasCustomDescription);

        const releasedFromQuarantine = existingMetadata?.Quarantined === true;
        if (releasedFromQuarantine) {
            record.SetExtension(SCRUB_PII_STAGE, 'releasedFromQuarantine', true);
        }

        // When only metadata/Decorator/customColumns changed on a persisted record (Text unchanged),
        // signal MetadataChanged so standalone ScrubPII or re-extraction commits refresh vectors and
        // (for Decorator changes) reset SegmentationStatus & EmbeddingStatus to Pending so existing
        // chunks and vectors carrying raw PII are rebuilt. Unpersisted inline-text children rely on
        // WorkingRecordCommitter's written-column tracking on matched rows so newly created children
        // never get stamped EmbeddingStatus='MetadataOnly' before first segmentation.
        const metadataModified =
            scrubbedTitle !== null ||
            scrubbedDecorator !== null ||
            scrubbedDescription !== null ||
            scrubbedCustomColumns.size > 0;
        if (
            !releasedFromQuarantine &&
            scrubbedText === null &&
            metadataModified &&
            record.Identity.IsPersisted &&
            record.GetExtension<string>('Pipeline', 'request') !== 'Reprocess'
        ) {
            record.SetExtension('Pipeline', 'request', 'MetadataChanged');
        }

        this.writeExtensions(
            record,
            mergedFindingsCount,
            mergedEntityTypes,
            policy.Action,
            policy.RedactionModeID,
            false,
            vaultId,
            stage2Degraded,
            priorVaultUnrecoverable,
            unscannedMedia
        );

        return Outcome.Complete(
            unscannedMedia
                ? `Scrubbed ${totalFindings} PII span(s) in metadata using ${operatorName}; media not scanned for PII`
                : `Scrubbed ${totalFindings} PII span(s) using ${operatorName}`
        );
    }

    /**
     * Resolves a stable service principal (`PipelineVaultOwner` override -> `WellKnownUserSource`
     * System user with `UserRoles` populated -> `context.ContextUser`) so ContentPipeline vault
     * ownership does not depend on which user triggered extraction or re-extraction AND entity
     * permission checks on `MJ: User Settings` succeed.
     */
    private async resolvePipelineVaultUser(context: StageContext): Promise<UserInfo> {
        if (this.PipelineVaultOwner) {
            return this.PipelineVaultOwner;
        }
        if (context.Provider) {
            return WellKnownUserSource.Instance.GetSystemUserOr(context.Provider, context.ContextUser);
        }
        return context.ContextUser;
    }

    /**
     * Loads and reuses the item's existing `PIIVault` whenever `existingMetadata.VaultID` is present
     * (both on incremental placeholder passes AND on full raw re-syncs of unchanged inline-text
     * children / re-extracted items) so unchanged runs reuse the same vault row with throttled TTL
     * renewal instead of minting new vault rows on every sync.
     *
     * When the prior vault is expired, swept/missing, or inaccessible, mints a fresh vault (reserving
     * existing token indices via `ReserveTokens` so numbers never collide) and marks
     * `PriorVaultUnrecoverable = hasPlaceholders`.
     */
    private async resolveOrCreateVaultForRecord(
        record: WorkingRecord,
        policy: EffectiveScrubPolicy,
        context: StageContext,
        vaultPrincipal: UserInfo,
        existingMetadata: Partial<PersistedScrubPIIMetadata> | null,
        hasPlaceholders: boolean
    ): Promise<{
        Vault: PIIVault;
        ReusedExisting: boolean;
        VaultSizeBefore: number;
        VaultNeedsRenewal: boolean;
        ExpectedVersion?: number;
        PriorVaultUnrecoverable: boolean;
    }> {
        const existingVaultID = existingMetadata?.VaultID;
        if (existingVaultID) {
            const loaded = await this.tryLoadExistingVault(existingVaultID, policy, context, vaultPrincipal);
            if (loaded) {
                return {
                    Vault: loaded.Vault,
                    ReusedExisting: true,
                    VaultSizeBefore: loaded.Vault.Size,
                    VaultNeedsRenewal: loaded.NeedsRenewal,
                    ExpectedVersion: loaded.ExpectedVersion,
                    PriorVaultUnrecoverable: false,
                };
            }
            if (hasPlaceholders) {
                context.Log.Warning(
                    `ScrubPIIStage: prior PII vault '${existingVaultID}' for Content Item '${record.Identity.Key}' was expired, swept, or inaccessible while pseudonymized placeholders remain; minting fresh vault with reserved token indices (older tokens unrecoverable).`
                );
            }
            return {
                Vault: new PIIVault({
                    OwnerUserID: vaultPrincipal?.ID,
                    TTLMs: policy.VaultTTLMs,
                }),
                ReusedExisting: false,
                VaultSizeBefore: 0,
                VaultNeedsRenewal: false,
                PriorVaultUnrecoverable: hasPlaceholders,
            };
        }

        return {
            Vault: new PIIVault({
                OwnerUserID: vaultPrincipal?.ID,
                TTLMs: policy.VaultTTLMs,
            }),
            ReusedExisting: false,
            VaultSizeBefore: 0,
            VaultNeedsRenewal: false,
            PriorVaultUnrecoverable: false,
        };
    }

    /**
     * Coordinates saving a transformation's encrypted vault and persisting `ScrubPII:*` attributes:
     * - Reused live vaults save in place ONLY when new entries were added (`vault.Size > vaultSizeBefore`)
     *   or TTL renewal is due (`vaultNeedsRenewal`), avoiding redundant writes on unchanged syncs.
     * - Brand-new vaults on unpersisted children defer BOTH vault save and attribute writes until
     *   `Pipeline.postCommit` so failed or unchanged child commits never orphan vault rows.
     */
    private async persistTransformationVaultAndMetadata(
        record: WorkingRecord,
        context: StageContext,
        vault: PIIVault | undefined,
        vaultPrincipal: UserInfo | undefined,
        vaultTTLMs: number,
        reusedExistingVault: boolean,
        vaultSizeBefore: number,
        vaultNeedsRenewal: boolean,
        expectedVaultVersion: number | undefined,
        desiredMetadata: PersistedScrubPIIMetadata,
        existingItemID: string | null,
        existingMetadata: Partial<PersistedScrubPIIMetadata> | null,
        hasPlaceholders: boolean
    ): Promise<void> {
        if (context.IsTest) {
            return;
        }
        const hasVaultEntries = Boolean(vault && vault.Size > 0);
        if (reusedExistingVault) {
            if (hasVaultEntries && vault && (vault.Size > vaultSizeBefore || vaultNeedsRenewal)) {
                await this.saveVaultSnapshot(vault, vaultPrincipal, context, vaultTTLMs, expectedVaultVersion);
            }
            if (record.Identity.RecordID) {
                if (this.AttributePersister || !this.metadataMatchesExisting(existingMetadata, desiredMetadata)) {
                    await this.persistMetadataAttributesForItemID(record.Identity.RecordID, context, desiredMetadata);
                }
                return;
            }
            this.deferVaultAndMetadataPostCommit(
                record,
                context,
                undefined,
                vaultPrincipal,
                vaultTTLMs,
                desiredMetadata,
                existingItemID,
                existingMetadata,
                hasPlaceholders,
                false
            );
            return;
        }

        if (record.Identity.RecordID) {
            if (hasVaultEntries && vault) {
                await this.saveVaultSnapshot(vault, vaultPrincipal, context);
            }
            await this.persistMetadataAttributesForItemID(record.Identity.RecordID, context, desiredMetadata);
            return;
        }

        this.deferVaultAndMetadataPostCommit(
            record,
            context,
            hasVaultEntries ? vault : undefined,
            vaultPrincipal,
            vaultTTLMs,
            desiredMetadata,
            existingItemID,
            existingMetadata,
            hasPlaceholders,
            existingItemID !== null
        );
    }

    /**
     * Registers a `Pipeline.postCommit` hook for an unpersisted child that persists any deferred
     * fresh vault and `ScrubPII:*` attributes only when the child was created, modified, replaced
     * a dead vault, or its metadata attributes actually differ from existing stored attributes.
     */
    private deferVaultAndMetadataPostCommit(
        record: WorkingRecord,
        context: StageContext,
        deferredVault: PIIVault | undefined,
        vaultPrincipal: UserInfo | undefined,
        vaultTTLMs: number,
        metadata: PersistedScrubPIIMetadata,
        existingItemID: string | null,
        existingMetadata: Partial<PersistedScrubPIIMetadata> | null,
        hasPlaceholders: boolean,
        forcePersistForReplacement: boolean
    ): void {
        if (context.IsTest) {
            return;
        }
        const existingHooks =
            record.GetExtension<
                Array<
                    (
                        committed: WorkingRecord,
                        ctx: { Provider: IMetadataProvider; ContextUser: UserInfo },
                        commitResult?: { Created?: boolean; ColumnsWritten?: readonly string[] }
                    ) => Promise<void>
                >
            >('Pipeline', 'postCommit') ?? [];
        const hook = async (
            committed: WorkingRecord,
            ctx: { Provider: IMetadataProvider; ContextUser: UserInfo },
            commitResult?: { Created?: boolean; ColumnsWritten?: readonly string[] }
        ): Promise<void> => {
            const committedID = committed.Identity.RecordID;
            if (!committedID) {
                return;
            }
            const commitContext: StageContext = {
                ...context,
                Provider: ctx.Provider ?? context.Provider,
                ContextUser: ctx.ContextUser ?? context.ContextUser,
            };
            const isSameRow = existingItemID !== null && UUIDsEqual(committedID, existingItemID);
            const rowCreatedOrChanged =
                commitResult?.Created === true || (commitResult?.ColumnsWritten?.length ?? 0) > 0;

            if (deferredVault) {
                if (!rowCreatedOrChanged && !forcePersistForReplacement) {
                    const liveExisting = await this.loadExistingMetadataAttributes(committedID, commitContext);
                    if (liveExisting?.VaultID) {
                        return;
                    }
                }
                await this.saveVaultSnapshot(deferredVault, vaultPrincipal, commitContext, vaultTTLMs);
                await this.persistMetadataAttributesForItemID(committedID, commitContext, metadata);
                return;
            }

            if (isSameRow && !rowCreatedOrChanged && this.metadataMatchesExisting(existingMetadata, metadata)) {
                return;
            }
            if (hasPlaceholders && metadata.VaultID === null) {
                const existing = await this.loadExistingMetadataAttributes(committedID, commitContext);
                if (existing?.VaultID) {
                    return;
                }
            }
            await this.persistMetadataAttributesForItemID(committedID, commitContext, metadata);
        };
        record.SetExtension('Pipeline', 'postCommit', [...existingHooks, hook]);
    }

    /** True when persisted `ScrubPII:*` metadata already equals `desired` across every durable attribute. */
    private metadataMatchesExisting(
        existing: Partial<PersistedScrubPIIMetadata> | null,
        desired: PersistedScrubPIIMetadata
    ): boolean {
        if (!existing) {
            return false;
        }
        if (
            existing.Action !== desired.Action ||
            existing.FindingsCount !== desired.FindingsCount ||
            Boolean(existing.Quarantined) !== Boolean(desired.Quarantined) ||
            Boolean(existing.Stage2Degraded) !== Boolean(desired.Stage2Degraded) ||
            Boolean(existing.PriorVaultUnrecoverable) !== Boolean(desired.PriorVaultUnrecoverable) ||
            Boolean(existing.MediaNotScanned) !== Boolean(desired.MediaNotScanned)
        ) {
            return false;
        }
        const existingMode = existing.RedactionModeID ?? null;
        const desiredMode = desired.RedactionModeID ?? null;
        if ((existingMode === null) !== (desiredMode === null)) {
            return false;
        }
        if (existingMode && desiredMode && !UUIDsEqual(existingMode, desiredMode)) {
            return false;
        }
        const existingVault = existing.VaultID ?? null;
        const desiredVault = desired.VaultID ?? null;
        if ((existingVault === null) !== (desiredVault === null)) {
            return false;
        }
        if (existingVault && desiredVault && !UUIDsEqual(existingVault, desiredVault)) {
            return false;
        }
        const existingTypes = existing.EntityTypes ?? [];
        if (existingTypes.length !== desired.EntityTypes.length) {
            return false;
        }
        return existingTypes.every((t, idx) => t === desired.EntityTypes[idx]);
    }

    private applyOperatorInstanceToSpans(
        original: string,
        detectResult: PIIDetectResult,
        operator: IPIIRedactionOperator,
        operatorName: string,
        vault: PIIVault | undefined
    ): string {
        let out = '';
        let cursor = 0;
        for (const span of detectResult.Spans) {
            if (span.Start < cursor || span.End > original.length) {
                continue;
            }
            out += original.slice(cursor, span.Start);
            out += operator.Apply({
                OriginalValue: original.slice(span.Start, span.End),
                EntityType: span.EntityType,
                Span: span,
                Config: { Type: operatorName },
                Vault: vault,
            });
            cursor = span.End;
        }
        out += original.slice(cursor);
        return out;
    }

    private async getDetectionResults(
        fields: RecordTextSnapshot,
        policy: EffectiveScrubPolicy,
        prepared: PreparedRecordFindings | undefined,
        context: StageContext
    ): Promise<RecordDetectionResults> {
        if (prepared?.HasResults) {
            return {
                TextResult: prepared.TextResult,
                TitleResult: prepared.TitleResult,
                DecoratorResult: prepared.DecoratorResult,
                DescriptionResult: prepared.DescriptionResult,
                CustomColumnResults: prepared.CustomColumnResults,
                CustomColumnPlans: prepared.CustomColumnPlans,
            };
        }
        const texts: string[] = [];
        const opts: PIIDetectOptions[] = [];
        let textIdx = -1;
        let titleIdx = -1;
        let decoratorIdx = -1;
        let descriptionIdx = -1;
        const customSlices: Array<{
            Key: string;
            Plan: PreparedStructuredScrub<unknown>;
            StartIndex: number;
            Count: number;
        }> = [];

        if (fields.Text && fields.Text.length > 0) {
            textIdx = texts.length;
            texts.push(fields.Text);
            opts.push(policy.DetectOptions);
        }
        if (fields.Title && fields.Title.length > 0) {
            titleIdx = texts.length;
            texts.push(fields.Title);
            opts.push(policy.DetectOptions);
        }
        if (fields.Decorator && fields.Decorator.length > 0) {
            decoratorIdx = texts.length;
            texts.push(fields.Decorator);
            opts.push(policy.DetectOptions);
        }
        if (fields.Description && fields.Description.length > 0) {
            descriptionIdx = texts.length;
            texts.push(fields.Description);
            opts.push(policy.DetectOptions);
        }
        for (const customEntry of fields.CustomColumnEntries) {
            const startIndex = texts.length;
            for (let idx = 0; idx < customEntry.Plan.BatchTexts.length; idx++) {
                texts.push(customEntry.Plan.BatchTexts[idx]);
                opts.push(customEntry.Plan.BatchOptions[idx]);
            }
            customSlices.push({
                Key: customEntry.Key,
                Plan: customEntry.Plan,
                StartIndex: startIndex,
                Count: customEntry.Plan.BatchTexts.length,
            });
        }
        if (texts.length === 0) {
            if (customSlices.length === 0) {
                return {};
            }
            const plansOnly = new Map<string, PreparedStructuredScrub<unknown>>();
            for (const slice of customSlices) {
                plansOnly.set(slice.Key, slice.Plan);
            }
            return { CustomColumnPlans: plansOnly };
        }
        const batch = await RunWithPIIDecisionContext(
            { ContextUser: context.ContextUser, Provider: context.Provider },
            () => policy.Engine.DetectBatch(texts, opts)
        );
        const customResults = new Map<string, readonly PIIDetectResult[]>();
        const customPlans = new Map<string, PreparedStructuredScrub<unknown>>();
        for (const slice of customSlices) {
            customResults.set(slice.Key, batch.slice(slice.StartIndex, slice.StartIndex + slice.Count));
            customPlans.set(slice.Key, slice.Plan);
        }
        return {
            TextResult: textIdx >= 0 ? batch[textIdx] : undefined,
            TitleResult: titleIdx >= 0 ? batch[titleIdx] : undefined,
            DecoratorResult: decoratorIdx >= 0 ? batch[decoratorIdx] : undefined,
            DescriptionResult: descriptionIdx >= 0 ? batch[descriptionIdx] : undefined,
            CustomColumnResults: customResults.size > 0 ? customResults : undefined,
            CustomColumnPlans: customPlans.size > 0 ? customPlans : undefined,
        };
    }

    private async resolvePolicy(record: WorkingRecord, context: StageContext): Promise<EffectiveScrubPolicy> {
        const cfg = context.Configuration ?? {};
        const explicitAction = this.parseConfiguredPIIAction(cfg['PIIAction']);
        const explicitModeID = this.readNonEmptyString(cfg['RedactionModeID']);

        let effectiveModeID: string | null = explicitModeID;
        if (!effectiveModeID && !explicitAction) {
            const sourceID = record.GetExtension<string>('Pipeline', 'contentSourceID') ?? null;
            if (!sourceID) {
                throw new FatalStageError(
                    `ScrubPIIStage: Content Item '${record.Identity.Key}' has no 'Pipeline.contentSourceID' extension and no explicit PIIAction or RedactionModeID was configured; refusing to pass item through unscrubbed.`
                );
            }
            const cascade = await this.loadSourceCascade(sourceID, context);
            effectiveModeID = cascade.ContentSourceRedactionModeID ?? cascade.ContentTypeRedactionModeID;
        }

        const profile = this.parseConfiguredPIIProfile(cfg['PIIProfile']);
        // Share ONE detection engine across the stage so cascaded RedactionModeIDs batch into a single
        // DetectBatch call and share Stage-2 circuit-breaker state (F-7).
        const detectEngine = this.EngineOverride ?? MJPIIProtectionEngine.Instance.CoreEngine;
        const entityTypes = this.parseConfiguredEntityTypes(cfg['PIIEntityTypes'], detectEngine);
        const enableStage2 = this.resolveStage2Mode(cfg['PIIEnableStage2'], profile, entityTypes);
        const scoreThreshold = this.parseConfiguredScoreThreshold(cfg['PIIScoreThreshold']);
        const allowList = this.parseConfiguredAllowList(cfg['PIIAllowList']);
        const requiresStage2 = this.policyRequiresStage2(profile, entityTypes, enableStage2);
        const isFailClosedProfile = GetProfileDefinition(profile).DefaultStage2FailureMode === 'FailClosed';
        const allowDegradedFallback = cfg['PIIAllowDegradedFallback'] === true;
        const allowUnscannedMedia = cfg['PIIAllowUnscannedMedia'] === true;
        const vaultTTLMinutes =
            typeof cfg['PIIVaultTTLMinutes'] === 'number' && Number.isFinite(cfg['PIIVaultTTLMinutes']) && cfg['PIIVaultTTLMinutes'] > 0
                ? cfg['PIIVaultTTLMinutes']
                : undefined;
        const vaultTTLMs = vaultTTLMinutes !== undefined ? vaultTTLMinutes * MS_PER_MINUTE : DEFAULT_SCRUB_PII_VAULT_TTL_MS;

        const detectOptions: PIIDetectOptions = {
            Profile: profile,
            EntityTypes: entityTypes,
            ScoreThreshold: scoreThreshold,
            EnableStage2: enableStage2,
            AllowList: allowList,
            Signal: context.Signal,
        };

        const policyFlags = {
            Engine: detectEngine,
            DetectOptions: detectOptions,
            VaultTTLMs: vaultTTLMs,
            RequiresStage2: requiresStage2,
            IsFailClosedProfile: isFailClosedProfile,
            AllowDegradedFallback: allowDegradedFallback,
            AllowUnscannedMedia: allowUnscannedMedia,
        };

        if (explicitAction === 'Off') {
            return {
                Action: 'Off',
                RedactionModeID: null,
                ResolvedMode: null,
                ...policyFlags,
            };
        }

        if (explicitAction === 'TagOnly' || explicitAction === 'Quarantine') {
            return {
                Action: explicitAction,
                RedactionModeID: effectiveModeID,
                ResolvedMode: null,
                ...policyFlags,
            };
        }

        if (effectiveModeID) {
            const resolver = this.ModeResolver ?? MJPIIProtectionEngine.Instance.ModeResolver;
            const resolvedMode = await resolver.ResolveByID(effectiveModeID, context.ContextUser, context.Provider);
            if (!resolvedMode) {
                throw new FatalStageError(
                    `ScrubPIIStage: RedactionModeID '${effectiveModeID}' was not found among Active MJ: Redaction Modes.`
                );
            }
            const derivedAction: ScrubPIIActionMode =
                explicitAction ?? (resolvedMode.IsReversible ? 'Pseudonymize' : 'Redact');
            return {
                Action: derivedAction,
                RedactionModeID: resolvedMode.Row.ID,
                ResolvedMode: resolvedMode,
                ...policyFlags,
            };
        }

        if (explicitAction === 'Redact' || explicitAction === 'Pseudonymize') {
            return {
                Action: explicitAction,
                RedactionModeID: null,
                ResolvedMode: null,
                ...policyFlags,
            };
        }

        return {
            Action: 'Off',
            RedactionModeID: null,
            ResolvedMode: null,
            ...policyFlags,
        };
    }

    /**
     * Resolves `PIIEnableStage2` case-insensitively and fails closed with `FatalStageError` on
     * unrecognized values (F-5). Leaves `undefined` when unset so the selected `PIIProfile`'s
     * `DefaultStage2Mode` and `DefaultStage2FailureMode` apply. Refuses explicit `'Off'`/`false`
     * for profiles requiring Stage-2 detection.
     */
    private resolveStage2Mode(
        rawValue: unknown,
        profile: PIIPolicyProfile,
        entityTypes: readonly PIIEntityType[] | undefined
    ): PIIStage2Mode | undefined {
        if (rawValue === undefined || rawValue === null) {
            return undefined;
        }
        let parsed: PIIStage2Mode | undefined;
        if (typeof rawValue === 'boolean') {
            if (rawValue) {
                const def = GetProfileDefinition(profile);
                parsed = def.DefaultStage2Mode === 'Always' ? 'Always' : 'AmbiguousOnly';
            } else {
                parsed = 'Off';
            }
        } else if (typeof rawValue === 'string') {
            const trimmed = rawValue.trim();
            if (trimmed.length === 0) {
                return undefined;
            }
            const canonical = CANONICAL_STAGE2_MODES[trimmed.toLowerCase()];
            if (!canonical) {
                throw new FatalStageError(
                    `ScrubPIIStage: invalid PIIEnableStage2 value '${trimmed}'. Expected one of: Off, AmbiguousOnly, Always (or boolean).`
                );
            }
            parsed = canonical;
        } else {
            throw new FatalStageError(
                `ScrubPIIStage: invalid PIIEnableStage2 value '${String(rawValue)}'. Expected one of: Off, AmbiguousOnly, Always (or boolean).`
            );
        }
        const stage2PolicyError = ValidateStage2ModeForPolicy(parsed, profile, entityTypes);
        if (stage2PolicyError) {
            throw new FatalStageError(`ScrubPIIStage: PII${stage2PolicyError}`);
        }
        return parsed;
    }

    private policyRequiresStage2(
        profile: PIIPolicyProfile,
        entityTypes: readonly PIIEntityType[] | undefined,
        enableStage2: PIIStage2Mode | undefined
    ): boolean {
        if (enableStage2 === 'Off') {
            return false;
        }
        if (enableStage2 === 'Always' || enableStage2 === 'AmbiguousOnly') {
            return true;
        }
        return PolicyRequiresStage2Detection(profile, entityTypes);
    }

    /**
     * Loads `ContentSource.RedactionModeID` and (if null) `ContentType.RedactionModeID`.
     * Throws `TransientStageError` and NEVER caches failed or missing lookups so unscrubbed text
     * never flows downstream when metadata cannot be read (F-1).
     */
    private async loadSourceCascade(
        contentSourceID: string,
        context: StageContext
    ): Promise<ContentSourceRedactionCascade> {
        if (this.SourceCascadeLoader) {
            return this.SourceCascadeLoader(contentSourceID, context.ContextUser, context.Provider);
        }
        if (!context.Provider || !('RunView' in context.Provider) || typeof context.Provider.RunView !== 'function') {
            return { ContentSourceRedactionModeID: null, ContentTypeRedactionModeID: null };
        }

        let bySource = this.sourceCascadeByProvider.get(context.Provider);
        if (bySource?.has(contentSourceID)) {
            return bySource.get(contentSourceID)!;
        }

        const rv = RunView.FromMetadataProvider(context.Provider);
        const srcRes = await rv.RunView<Pick<MJContentSourceEntity, 'ID' | 'ContentTypeID' | 'RedactionModeID'>>(
            {
                EntityName: 'MJ: Content Sources',
                Fields: ['ID', 'ContentTypeID', 'RedactionModeID'],
                ExtraFilter: WhereEqual({ ID: contentSourceID }),
                MaxRows: 1,
                ResultType: 'simple',
            },
            context.ContextUser
        );
        if (!srcRes.Success) {
            const msg = `ScrubPIIStage: failed loading ContentSource '${contentSourceID}': ${srcRes.ErrorMessage ?? 'unknown error'}`;
            LogError(msg);
            throw new TransientStageError(msg);
        }
        if (srcRes.Results.length === 0) {
            const msg = `ScrubPIIStage: ContentSource '${contentSourceID}' was not found; refusing to pass item through unscrubbed.`;
            LogError(msg);
            throw new TransientStageError(msg);
        }

        const sourceRow = srcRes.Results[0];
        let typeModeID: string | null = null;
        if (!sourceRow.RedactionModeID && sourceRow.ContentTypeID) {
            const typeRes = await rv.RunView<Pick<MJContentTypeEntity, 'ID' | 'RedactionModeID'>>(
                {
                    EntityName: 'MJ: Content Types',
                    Fields: ['ID', 'RedactionModeID'],
                    ExtraFilter: WhereEqual({ ID: sourceRow.ContentTypeID }),
                    MaxRows: 1,
                    ResultType: 'simple',
                },
                context.ContextUser
            );
            if (!typeRes.Success) {
                const msg = `ScrubPIIStage: failed loading ContentType '${sourceRow.ContentTypeID}': ${typeRes.ErrorMessage ?? 'unknown error'}`;
                LogError(msg);
                throw new TransientStageError(msg);
            }
            if (typeRes.Results.length === 0) {
                const msg = `ScrubPIIStage: ContentType '${sourceRow.ContentTypeID}' was not found; refusing to pass item through unscrubbed.`;
                LogError(msg);
                throw new TransientStageError(msg);
            }
            typeModeID = typeRes.Results[0].RedactionModeID ?? null;
        }

        const cascade: ContentSourceRedactionCascade = {
            ContentSourceRedactionModeID: sourceRow.RedactionModeID ?? null,
            ContentTypeRedactionModeID: typeModeID,
        };
        if (!bySource) {
            bySource = new Map<string, ContentSourceRedactionCascade>();
            this.sourceCascadeByProvider.set(context.Provider, bySource);
        }
        bySource.set(contentSourceID, cascade);
        return cascade;
    }

    /**
     * Loads any pre-existing `ScrubPII:*` attributes from `MJ: Content Item Attributes` so reruns
     * preserve existing vault handles and earlier scrubbing metadata (F-3).
     */
    private async loadExistingMetadataAttributes(
        itemID: string,
        context: StageContext
    ): Promise<Partial<PersistedScrubPIIMetadata> | null> {
        if (context.IsTest || !itemID) {
            return null;
        }
        if (this.AttributeLoader) {
            return this.AttributeLoader(itemID, context.ContextUser, context.Provider);
        }
        if (
            !context.Provider ||
            !('RunView' in context.Provider) ||
            typeof context.Provider.RunView !== 'function'
        ) {
            return null;
        }

        const rv = RunView.FromMetadataProvider(context.Provider);
        const res = await rv.RunView<{ Name: string; Value: string | null }>(
            {
                EntityName: 'MJ: Content Item Attributes',
                Fields: ['Name', 'Value'],
                ExtraFilter: WhereEqual({ ContentItemID: itemID }),
                ResultType: 'simple',
            },
            context.ContextUser
        );
        if (!res.Success) {
            throw new TransientStageError(
                `ScrubPIIStage: failed loading existing MJ: Content Item Attributes for '${itemID}': ${res.ErrorMessage ?? 'unknown error'}`
            );
        }

        const byLower = new Map<string, string | null>();
        for (const row of res.Results ?? []) {
            if (typeof row.Name === 'string') {
                byLower.set(row.Name.trim().toLowerCase(), row.Value ?? null);
            }
        }

        const vaultID = this.readNonEmptyString(byLower.get(SCRUB_PII_VAULT_ID_ATTRIBUTE.toLowerCase()));
        const action = this.parseHistoricalPIIAction(byLower.get(SCRUB_PII_ACTION_ATTRIBUTE.toLowerCase()));
        const findingsRaw = byLower.get(SCRUB_PII_FINDINGS_COUNT_ATTRIBUTE.toLowerCase());
        const findingsParsed = findingsRaw !== undefined && findingsRaw !== null ? Number(findingsRaw) : NaN;
        const entityTypesRaw = byLower.get(SCRUB_PII_ENTITY_TYPES_ATTRIBUTE.toLowerCase());
        let entityTypes: PIIEntityType[] | undefined;
        if (typeof entityTypesRaw === 'string' && entityTypesRaw.trim().length > 0) {
            try {
                const parsed = JSON.parse(entityTypesRaw) as unknown;
                if (Array.isArray(parsed)) {
                    entityTypes = parsed.filter((x): x is PIIEntityType => typeof x === 'string' && x.trim().length > 0);
                }
            } catch {
                // Ignore malformed historical JSON attribute
            }
        }
        const modeID = this.readNonEmptyString(byLower.get(SCRUB_PII_REDACTION_MODE_ID_ATTRIBUTE.toLowerCase()));
        const quarantinedRaw = byLower.get(SCRUB_PII_QUARANTINED_ATTRIBUTE.toLowerCase());
        const quarantined = quarantinedRaw === 'true' ? true : quarantinedRaw === 'false' ? false : undefined;
        const degradedRaw = byLower.get(SCRUB_PII_STAGE2_DEGRADED_ATTRIBUTE.toLowerCase());
        const stage2Degraded = degradedRaw === 'true' ? true : degradedRaw === 'false' ? false : undefined;
        const priorUnrecRaw = byLower.get(SCRUB_PII_PRIOR_VAULT_UNRECOVERABLE_ATTRIBUTE.toLowerCase());
        const priorVaultUnrecoverable =
            priorUnrecRaw === 'true' ? true : priorUnrecRaw === 'false' ? false : undefined;
        const mediaNotScannedRaw = byLower.get(SCRUB_PII_MEDIA_NOT_SCANNED_ATTRIBUTE.toLowerCase());
        const mediaNotScanned =
            mediaNotScannedRaw === 'true' ? true : mediaNotScannedRaw === 'false' ? false : undefined;

        if (
            vaultID === null &&
            action === null &&
            !Number.isFinite(findingsParsed) &&
            entityTypes === undefined &&
            modeID === null &&
            quarantined === undefined &&
            mediaNotScanned === undefined
        ) {
            return null;
        }

        return {
            Action: action ?? undefined,
            FindingsCount: Number.isFinite(findingsParsed) ? findingsParsed : undefined,
            EntityTypes: entityTypes,
            RedactionModeID: modeID,
            Quarantined: quarantined,
            VaultID: vaultID,
            Stage2Degraded: stage2Degraded,
            PriorVaultUnrecoverable: priorVaultUnrecoverable,
            MediaNotScanned: mediaNotScanned,
        };
    }

    /**
     * Persists `ScrubPII:*` attributes immediately when `record.Identity.RecordID` is known, or
     * registers a `Pipeline.postCommit` hook on newly extracted child items so attributes (including
     * `ScrubPII:VaultID`) are persisted right after `CommitChild` assigns `RecordID` (F-2, F-3).
     */
    private async persistOrDeferMetadataAttributes(
        record: WorkingRecord,
        context: StageContext,
        metadata: PersistedScrubPIIMetadata,
        hasPlaceholders: boolean
    ): Promise<void> {
        if (context.IsTest) {
            return;
        }
        const itemID = record.Identity.RecordID;
        if (itemID) {
            await this.persistMetadataAttributesForItemID(itemID, context, metadata);
            return;
        }
        const existingHooks =
            record.GetExtension<
                Array<(committed: WorkingRecord, ctx: { Provider: IMetadataProvider; ContextUser: UserInfo }) => Promise<void>>
            >('Pipeline', 'postCommit') ?? [];
        const hook = async (
            committed: WorkingRecord,
            ctx: { Provider: IMetadataProvider; ContextUser: UserInfo }
        ): Promise<void> => {
            const committedID = committed.Identity.RecordID;
            if (!committedID) {
                return;
            }
            const commitContext: StageContext = {
                ...context,
                Provider: ctx.Provider ?? context.Provider,
                ContextUser: ctx.ContextUser ?? context.ContextUser,
            };
            if (hasPlaceholders && metadata.VaultID === null) {
                const existing = await this.loadExistingMetadataAttributes(committedID, commitContext);
                if (existing?.VaultID) {
                    return;
                }
            }
            await this.persistMetadataAttributesForItemID(committedID, commitContext, metadata);
        };
        record.SetExtension('Pipeline', 'postCommit', [...existingHooks, hook]);
    }

    /**
     * Durably upserts `ScrubPII:*` attributes onto `MJ: Content Item Attributes` so `vaultId`,
     * `quarantined`, `findingsCount`, `entityTypes`, `action`, and `redactionModeId` survive
     * beyond in-memory `WorkingRecord` extensions (F-2).
     */
    private async persistMetadataAttributesForItemID(
        itemID: string,
        context: StageContext,
        metadata: PersistedScrubPIIMetadata
    ): Promise<void> {
        if (context.IsTest || !itemID) {
            return;
        }
        if (this.AttributePersister) {
            await this.AttributePersister(itemID, metadata, context.ContextUser, context.Provider);
            return;
        }
        if (
            !context.Provider ||
            !('RunView' in context.Provider) ||
            typeof context.Provider.RunView !== 'function' ||
            typeof context.Provider.GetEntityObject !== 'function'
        ) {
            return;
        }

        const desired = new Map<string, string | null>([
            [SCRUB_PII_ACTION_ATTRIBUTE, metadata.Action],
            [SCRUB_PII_FINDINGS_COUNT_ATTRIBUTE, String(metadata.FindingsCount)],
            [SCRUB_PII_ENTITY_TYPES_ATTRIBUTE, JSON.stringify(metadata.EntityTypes)],
            [SCRUB_PII_QUARANTINED_ATTRIBUTE, metadata.Quarantined ? 'true' : 'false'],
            [SCRUB_PII_REDACTION_MODE_ID_ATTRIBUTE, metadata.RedactionModeID],
            [SCRUB_PII_VAULT_ID_ATTRIBUTE, metadata.VaultID],
            [SCRUB_PII_STAGE2_DEGRADED_ATTRIBUTE, metadata.Stage2Degraded ? 'true' : null],
            [SCRUB_PII_PRIOR_VAULT_UNRECOVERABLE_ATTRIBUTE, metadata.PriorVaultUnrecoverable ? 'true' : null],
            [SCRUB_PII_MEDIA_NOT_SCANNED_ATTRIBUTE, metadata.MediaNotScanned ? 'true' : null],
        ]);

        const rv = RunView.FromMetadataProvider(context.Provider);
        const res = await rv.RunView<MJContentItemAttributeEntity>(
            {
                EntityName: 'MJ: Content Item Attributes',
                ExtraFilter: WhereEqual({ ContentItemID: itemID }),
                ResultType: 'entity_object',
            },
            context.ContextUser
        );
        if (!res.Success) {
            throw new TransientStageError(
                `ScrubPIIStage: failed loading MJ: Content Item Attributes for '${itemID}': ${res.ErrorMessage ?? 'unknown error'}`
            );
        }

        const existingByLowerName = new Map<string, MJContentItemAttributeEntity>();
        for (const row of res.Results ?? []) {
            existingByLowerName.set(row.Name.trim().toLowerCase(), row);
        }

        for (const [name, value] of desired.entries()) {
            const existing = existingByLowerName.get(name.toLowerCase());
            if (value === null) {
                if (existing) {
                    if (!(await existing.Delete())) {
                        throw new TransientStageError(
                            `ScrubPIIStage: failed deleting attribute '${name}' for '${itemID}': ${existing.LatestResult?.CompleteMessage ?? 'unknown error'}`
                        );
                    }
                }
                continue;
            }
            if (existing) {
                if (existing.Value !== value) {
                    existing.Value = value;
                    if (!(await existing.Save())) {
                        throw new TransientStageError(
                            `ScrubPIIStage: failed updating attribute '${name}' for '${itemID}': ${existing.LatestResult?.CompleteMessage ?? 'unknown error'}`
                        );
                    }
                }
                continue;
            }
            const created = await context.Provider.GetEntityObject<MJContentItemAttributeEntity>(
                'MJ: Content Item Attributes',
                context.ContextUser
            );
            created.NewRecord();
            created.ContentItemID = itemID;
            created.Name = name;
            created.Value = value;
            if (!(await created.Save())) {
                throw new TransientStageError(
                    `ScrubPIIStage: failed saving attribute '${name}' for '${itemID}': ${created.LatestResult?.CompleteMessage ?? 'unknown error'}`
                );
            }
        }
    }

    private collectFindingsSummary(
        results: ReadonlyArray<PIIDetectResult | undefined>,
        entityTypesSet: Set<PIIEntityType>
    ): number {
        let count = 0;
        for (const res of results) {
            if (!res) continue;
            count += res.Spans.length;
            for (const span of res.Spans) {
                entityTypesSet.add(span.EntityType);
            }
        }
        return count;
    }

    private reserveExistingTokensInVault(vault: PIIVault, fields: RecordTextSnapshot): void {
        if (fields.Text) vault.ReserveTokens(fields.Text);
        if (fields.Title) vault.ReserveTokens(fields.Title);
        if (fields.Decorator) vault.ReserveTokens(fields.Decorator);
        if (fields.Description) vault.ReserveTokens(fields.Description);
        for (const text of this.collectCustomColumnStrings(fields)) {
            vault.ReserveTokens(text);
        }
    }

    private flattenDetectionResults(
        detection: RecordDetectionResults,
        includeText: boolean
    ): Array<PIIDetectResult | undefined> {
        const all: Array<PIIDetectResult | undefined> = [
            ...(includeText ? [detection.TextResult] : []),
            detection.TitleResult,
            detection.DecoratorResult,
            detection.DescriptionResult,
        ];
        if (detection.CustomColumnResults) {
            for (const colResults of detection.CustomColumnResults.values()) {
                for (const res of colResults) {
                    all.push(res);
                }
            }
        }
        return all;
    }

    private collectCustomColumnStrings(fields: RecordTextSnapshot): string[] {
        const values: string[] = [];
        for (const entry of fields.CustomColumnEntries) {
            for (const text of entry.Plan.BatchTexts) {
                values.push(text);
            }
        }
        return values;
    }

    private hasTruncatedCustomColumn(
        fields: RecordTextSnapshot,
        detection: RecordDetectionResults
    ): boolean {
        return fields.CustomColumnEntries.some(
            (entry) => (detection.CustomColumnPlans?.get(entry.Key) ?? entry.Plan).HasTruncation
        );
    }

    private buildSingleOperatorRegistry(
        operator: IPIIRedactionOperator,
        isReversible: boolean
    ): PIIRedactionOperatorRegistry {
        const registry = new PIIRedactionOperatorRegistry();
        if (operator.IsReversible === isReversible) {
            registry.Register(operator);
        } else {
            registry.Register({
                Name: operator.Name,
                IsReversible: isReversible,
                Description: operator.Description,
                Apply: (ctx) => operator.Apply(ctx),
            });
        }
        return registry;
    }

    private resolveCustomColumnFieldInfo(
        record: WorkingRecord,
        columnName: string,
        context: StageContext
    ): EntityFieldInfo | undefined {
        if (!context.Provider || typeof context.Provider.EntityByName !== 'function') {
            return undefined;
        }
        const itemEntityName = record.GetExtension<string>('Pipeline', 'itemEntity') || BASE_ITEM_ENTITY;
        const entityInfo = context.Provider.EntityByName(itemEntityName);
        const lowerName = columnName.toLowerCase();
        return entityInfo?.Fields?.find((f) => f.Name.toLowerCase() === lowerName);
    }

    /**
     * Applies resolved PII redaction/pseudonymization operators across `Pipeline.customColumns`
     * (strings, numeric/bigint scalars, and nested objects/arrays). When PII is detected inside
     * a top-level numeric/bigint column whose schema is not a string column, nulls nullable numeric
     * columns or fails closed with `FatalStageError` on non-nullable numeric columns so raw PII is
     * never committed.
     */
    private scrubCustomColumns(
        record: WorkingRecord,
        fields: RecordTextSnapshot,
        detection: RecordDetectionResults,
        operator: IPIIRedactionOperator,
        isReversible: boolean,
        vault: PIIVault | undefined,
        context: StageContext
    ): Map<string, unknown> {
        const scrubbedCustomColumns = new Map<string, unknown>();
        if (fields.CustomColumnEntries.length === 0) {
            return scrubbedCustomColumns;
        }
        const opRegistry = this.buildSingleOperatorRegistry(operator, isReversible);
        for (const entry of fields.CustomColumnEntries) {
            const colResults = detection.CustomColumnResults?.get(entry.Key) ?? [];
            const colPlan = detection.CustomColumnPlans?.get(entry.Key) ?? entry.Plan;
            const colHasFindings = colResults.some((res) => res.Spans.length > 0);
            if (!colHasFindings && !colPlan.HasTruncation) {
                continue;
            }
            if (entry.IsNumericScalar && colHasFindings) {
                const fieldInfo = this.resolveCustomColumnFieldInfo(record, entry.Key, context);
                if (fieldInfo?.TSType === EntityFieldTSType.String) {
                    const applied = ApplyPreparedStructuredScrub(colPlan, colResults, opRegistry, {
                        Mode: operator.Name,
                        Vault: vault,
                    });
                    scrubbedCustomColumns.set(entry.Key, applied.ScrubbedData);
                } else if (fieldInfo?.TSType === EntityFieldTSType.Number && fieldInfo.AllowsNull === false) {
                    throw new FatalStageError(
                        `ScrubPIIStage: custom column '${entry.Key}' is a non-nullable numeric column containing detected PII and cannot hold a redacted string or null; refusing to commit raw PII.`
                    );
                } else {
                    // Numeric column (nullable or unknown schema metadata): cannot safely hold a redacted
                    // string, so clear to null rather than risking a DB error or committing raw PII.
                    scrubbedCustomColumns.set(entry.Key, null);
                }
                continue;
            }
            const applied = ApplyPreparedStructuredScrub(colPlan, colResults, opRegistry, {
                Mode: operator.Name,
                Vault: vault,
            });
            scrubbedCustomColumns.set(entry.Key, applied.ScrubbedData);
        }
        return scrubbedCustomColumns;
    }

    private transformIfDetected(
        original: string | null,
        detectResult: PIIDetectResult | undefined,
        operator: IPIIRedactionOperator,
        operatorName: string,
        vault: PIIVault | undefined
    ): string | null {
        if (!original || !detectResult || detectResult.Spans.length === 0) {
            return null;
        }
        return this.applyOperatorInstanceToSpans(original, detectResult, operator, operatorName, vault);
    }

    /**
     * Writes scrubbed values back into a cloned `Pipeline.customColumns` map and keeps
     * `Pipeline.description` / `Pipeline.columns.Description` consistent so `applyColumns`
     * (which runs after `applyCustomColumns` during commit) can never clobber a custom `Description`.
     */
    private applyScrubbedCustomColumns(
        record: WorkingRecord,
        scrubbedCustomColumns: ReadonlyMap<string, unknown>,
        hasCustomDescription: boolean
    ): void {
        if (scrubbedCustomColumns.size > 0) {
            const existingCustom = record.GetExtension<Record<string, unknown>>('Pipeline', 'customColumns') ?? {};
            const updatedCustom: Record<string, unknown> = { ...existingCustom };
            for (const [key, scrubbedVal] of scrubbedCustomColumns.entries()) {
                updatedCustom[key] = scrubbedVal;
            }
            record.SetExtension('Pipeline', 'customColumns', updatedCustom);
            if (scrubbedCustomColumns.has('Description')) {
                const scrubbedCustomDesc = scrubbedCustomColumns.get('Description');
                record.SetExtension(
                    'Pipeline',
                    'description',
                    typeof scrubbedCustomDesc === 'string' ? scrubbedCustomDesc : null
                );
            }
        }
        if (hasCustomDescription) {
            const existingCols = record.GetExtension<Record<string, unknown>>('Pipeline', 'columns');
            if (existingCols && Object.prototype.hasOwnProperty.call(existingCols, 'Description')) {
                const clonedCols = { ...existingCols };
                delete clonedCols['Description'];
                record.SetExtension('Pipeline', 'columns', clonedCols);
            }
        }
    }

    /**
     * Handles `PIIAction === 'Off'`: loads any pre-existing `ScrubPII:*` attributes so a previously
     * quarantined item signals `ScrubPII.releasedFromQuarantine = true` (prompting
     * `WorkingRecordCommitter` to reset downstream `TaggingStatus`/`SegmentationStatus`/`EmbeddingStatus`
     * from `'Skipped'` back to `'Pending'`) and updates the stale `ScrubPII:Quarantined` and
     * `ScrubPII:Action` attributes before returning `Outcome.Complete`.
     */
    private async handleOffAction(record: WorkingRecord, context: StageContext): Promise<StageOutcome> {
        const existingMetadata = record.Identity.RecordID
            ? await this.loadExistingMetadataAttributes(record.Identity.RecordID, context)
            : null;
        const releasedFromQuarantine = existingMetadata?.Quarantined === true;
        const fields = releasedFromQuarantine ? this.collectRecordTextFields(record, {}) : null;
        const hasPlaceholders = fields
            ? this.hasPlaceholderTokens(
                  fields.Text,
                  fields.Title,
                  fields.Decorator,
                  fields.Description,
                  ...this.collectCustomColumnStrings(fields)
              )
            : false;
        const preservedVaultID = hasPlaceholders && existingMetadata?.VaultID ? existingMetadata.VaultID : null;

        this.writeExtensions(record, 0, [], 'Off', null, false, preservedVaultID);
        if (releasedFromQuarantine) {
            record.SetExtension(SCRUB_PII_STAGE, 'releasedFromQuarantine', true);
            await this.persistOrDeferMetadataAttributes(
                record,
                context,
                {
                    Action: 'Off',
                    FindingsCount: 0,
                    EntityTypes: [],
                    RedactionModeID: null,
                    Quarantined: false,
                    VaultID: preservedVaultID,
                },
                hasPlaceholders
            );
        } else if (!record.Identity.RecordID && !context.IsTest) {
            this.deferOffQuarantineReleaseForMatchedChild(record, context);
        }
        // Pass-through: must return Complete so downstream stages (e.g. Segment) continue
        // running and PipelineProcessor does not invoke sweepOrphans on live chunks (F-1).
        return Outcome.Complete('PII scrubbing is disabled for this content item');
    }

    /**
     * For an unpersisted child item running under `PIIAction === 'Off'`, clears stale
     * `ScrubPII:Quarantined`/`ScrubPII:Action` attributes post-commit only when `CommitChild`
     * matches an existing previously-quarantined row (`commitResult?.Created !== true`).
     */
    private deferOffQuarantineReleaseForMatchedChild(record: WorkingRecord, context: StageContext): void {
        const existingHooks =
            record.GetExtension<
                Array<
                    (
                        committed: WorkingRecord,
                        ctx: { Provider: IMetadataProvider; ContextUser: UserInfo },
                        commitResult?: { Created?: boolean }
                    ) => Promise<void>
                >
            >('Pipeline', 'postCommit') ?? [];
        const hook = async (
            committed: WorkingRecord,
            ctx: { Provider: IMetadataProvider; ContextUser: UserInfo },
            commitResult?: { Created?: boolean }
        ): Promise<void> => {
            const committedID = committed.Identity.RecordID;
            if (!committedID || commitResult?.Created === true) {
                return;
            }
            const commitContext: StageContext = {
                ...context,
                Provider: ctx.Provider ?? context.Provider,
                ContextUser: ctx.ContextUser ?? context.ContextUser,
            };
            const existing = await this.loadExistingMetadataAttributes(committedID, commitContext);
            if (existing?.Quarantined !== true) {
                return;
            }
            await this.persistMetadataAttributesForItemID(committedID, commitContext, {
                Action: 'Off',
                FindingsCount: 0,
                EntityTypes: [],
                RedactionModeID: null,
                Quarantined: false,
                VaultID: null,
            });
        };
        record.SetExtension('Pipeline', 'postCommit', [...existingHooks, hook]);
    }

    /**
     * Clears proposed changes to text/PII-bearing well-known fields (`Text`, `Title`, `Decorator`,
     * `Date`) while keeping proposed non-text framework fields (`FileType`, `Modality`, `ContentType`)
     * in `ChangedFields` so detected file type and modality are preserved on early stop or quarantine.
     */
    public static ClearUnsafeChangedFields(record: WorkingRecord): void {
        const preserved: Array<{ Field: WellKnownField; Entry: WorkingRecordField }> = [];
        for (const field of record.ChangedFields) {
            if (SAFE_FRAMEWORK_WELL_KNOWN_FIELDS.has(field)) {
                const entry = record.GetField(field);
                if (entry) {
                    preserved.push({ Field: field, Entry: entry });
                }
            }
        }
        record.ClearChanged();
        for (const { Field, Entry } of preserved) {
            record.Propose(Field, Entry.Value, Entry.Confidence, Entry.SetBy);
        }
    }

    /**
     * Returns only framework-owned safe columns (`SAFE_FRAMEWORK_PIPELINE_COLUMNS`, such as
     * `ExtractorKey` and `FileID`) from `Pipeline.columns`, or `undefined` if none are present.
     */
    public static FilterSafePipelineColumns(record: WorkingRecord): Record<string, unknown> | undefined {
        const cols = record.GetExtension<Record<string, unknown>>('Pipeline', 'columns');
        if (!cols || typeof cols !== 'object' || Array.isArray(cols)) {
            return undefined;
        }
        const kept: Record<string, unknown> = {};
        let hasAny = false;
        for (const [key, value] of Object.entries(cols)) {
            if (SAFE_FRAMEWORK_PIPELINE_COLUMNS.has(key)) {
                kept[key] = value;
                hasAny = true;
            }
        }
        return hasAny ? kept : undefined;
    }

    /**
     * True when an extension value (`Pipeline.customColumns`, `Pipeline.columns`,
     * `Pipeline.completionColumns`) could hold unscrubbed PII and must be dropped/cleared on
     * quarantine, early stop, or failure (and checked when routing discovered metadata children).
     *
     * Keeps only provably non-PII scalars (`null`, `undefined`, `boolean`, exact RFC-4122 UUIDs,
     * and small safe integer metrics below `MIN_SCANNABLE_NUMERIC_LEAF` such as `PageCount`).
     */
    public static IsPotentiallySensitiveExtensionValue(value: unknown): boolean {
        if (value === null || value === undefined || typeof value === 'boolean') {
            return false;
        }
        if (typeof value === 'string') {
            return !IsExactUUID(value);
        }
        if (typeof value === 'number') {
            return !(Number.isSafeInteger(value) && Math.abs(value) < MIN_SCANNABLE_NUMERIC_LEAF);
        }
        return true;
    }

    /**
     * Removes unscrubbed potentially sensitive values (non-UUID strings, scannable numeric/bigint IDs,
     * objects, arrays, and Dates) from `Pipeline.customColumns`, `Pipeline.columns` (excluding
     * framework metadata/status columns), and `Pipeline.completionColumns`, and nulls
     * `Pipeline.description`. Returns the column names removed so Quarantine can also clear any
     * previously persisted raw values in `Pipeline.clearColumns`, and so `PipelineProcessor` can
     * reuse the exact same sanitization when an earlier stage in a `ScrubPII` chain stops early.
     */
    public static StripUnscrubbedTextExtensions(record: WorkingRecord): string[] {
        const removedColumns: string[] = [];

        const customCols = record.GetExtension<Record<string, unknown>>('Pipeline', 'customColumns');
        if (customCols && typeof customCols === 'object' && !Array.isArray(customCols)) {
            const keptCustom: Record<string, unknown> = {};
            for (const [key, value] of Object.entries(customCols)) {
                if (ScrubPIIStage.IsPotentiallySensitiveExtensionValue(value)) {
                    removedColumns.push(key);
                } else {
                    keptCustom[key] = value;
                }
            }
            record.SetExtension('Pipeline', 'customColumns', keptCustom);
        }

        for (const extKey of ['columns', 'completionColumns'] as const) {
            const cols = record.GetExtension<Record<string, unknown>>('Pipeline', extKey);
            if (cols && typeof cols === 'object' && !Array.isArray(cols)) {
                const keptCols: Record<string, unknown> = {};
                for (const [key, value] of Object.entries(cols)) {
                    if (
                        !SAFE_FRAMEWORK_PIPELINE_COLUMNS.has(key) &&
                        ScrubPIIStage.IsPotentiallySensitiveExtensionValue(value)
                    ) {
                        removedColumns.push(key);
                    } else {
                        keptCols[key] = value;
                    }
                }
                record.SetExtension('Pipeline', extKey, keptCols);
            }
        }

        record.SetExtension('Pipeline', 'description', null);
        return removedColumns;
    }

    private writeExtensions(
        record: WorkingRecord,
        findingsCount: number,
        entityTypes: PIIEntityType[],
        action: ScrubPIIActionMode,
        redactionModeId: string | null,
        quarantined: boolean,
        vaultId: string | null,
        stage2Degraded: boolean = false,
        priorVaultUnrecoverable: boolean = false,
        mediaNotScanned: boolean = false
    ): void {
        record.SetExtension(SCRUB_PII_STAGE, 'findingsCount', findingsCount);
        record.SetExtension(SCRUB_PII_STAGE, 'entityTypes', entityTypes);
        record.SetExtension(SCRUB_PII_STAGE, 'action', action);
        record.SetExtension(SCRUB_PII_STAGE, 'redactionModeId', redactionModeId);
        record.SetExtension(SCRUB_PII_STAGE, 'quarantined', quarantined);
        record.SetExtension(SCRUB_PII_STAGE, 'vaultId', vaultId);
        record.SetExtension(SCRUB_PII_STAGE, 'stage2Degraded', stage2Degraded);
        record.SetExtension(SCRUB_PII_STAGE, 'priorVaultUnrecoverable', priorVaultUnrecoverable);
        record.SetExtension(SCRUB_PII_STAGE, 'mediaNotScanned', mediaNotScanned);
    }

    /** True when the record carries a binary/non-text media payload (`FileID`, media blocks, non-text `Modality`, or media MIME). */
    private hasMediaPayload(record: WorkingRecord): boolean {
        const fileID = record.GetExtension<string>('Pipeline', 'fileID');
        if (typeof fileID === 'string' && fileID.trim().length > 0) {
            return true;
        }
        const cols = record.GetExtension<Record<string, unknown>>('Pipeline', 'columns');
        if (cols && typeof cols['FileID'] === 'string' && cols['FileID'].trim().length > 0) {
            return true;
        }
        const durableCopy = record.GetExtension<{ FileID?: unknown }>('Extract', 'durableCopy');
        if (durableCopy && typeof durableCopy.FileID === 'string' && durableCopy.FileID.trim().length > 0) {
            return true;
        }
        const mediaBlocks = record.GetExtension<unknown>('Pipeline', 'mediaBlocks');
        if (Array.isArray(mediaBlocks) && mediaBlocks.length > 0) {
            return true;
        }
        const embedContent = record.GetExtension<unknown>('Pipeline', 'embedContent');
        if (
            Array.isArray(embedContent) &&
            embedContent.some(
                (block) =>
                    typeof block === 'object' &&
                    block !== null &&
                    MEDIA_EMBED_BLOCK_TYPES.has(String((block as { type?: unknown }).type ?? ''))
            )
        ) {
            return true;
        }
        const modality = record.Get('Modality');
        if (typeof modality === 'string' && IsNonTextModality(modality)) {
            return true;
        }
        const mimeType = record.GetExtension<string>('Pipeline', 'mimeType');
        return typeof mimeType === 'string' && MediaBlockTypeForMime(mimeType) !== null;
    }

    /** True when the item has a media payload but no extracted body text to scan for PII. */
    private isUnscannedTextlessMedia(record: WorkingRecord, fields: RecordTextSnapshot): boolean {
        const hasBodyText = typeof fields.Text === 'string' && fields.Text.trim().length > 0;
        return !hasBodyText && this.hasMediaPayload(record);
    }

    /** True when unscanned textless media must fail closed (Quarantine or fail-closed profile without explicit opt-in). */
    private mustBlockUnscannedMedia(policy: EffectiveScrubPolicy, unscannedMedia: boolean): boolean {
        return (
            unscannedMedia &&
            !policy.AllowUnscannedMedia &&
            (policy.Action === 'Quarantine' || policy.IsFailClosedProfile)
        );
    }

    /** Non-PII summary of which media indicator triggered the unscanned-media check (for warnings). */
    private describeMediaIndicator(record: WorkingRecord): string {
        const modality = record.Get('Modality');
        if (typeof modality === 'string' && IsNonTextModality(modality)) {
            return `modality=${modality}`;
        }
        const mimeType = record.GetExtension<string>('Pipeline', 'mimeType');
        if (typeof mimeType === 'string' && mimeType.trim().length > 0) {
            return `mimeType=${mimeType.trim()}`;
        }
        if (
            record.GetExtension<string>('Pipeline', 'fileID') ||
            record.GetExtension<Record<string, unknown>>('Pipeline', 'columns')?.['FileID'] ||
            record.GetExtension<{ FileID?: unknown }>('Extract', 'durableCopy')?.FileID
        ) {
            return 'FileID';
        }
        return 'inline media blocks';
    }

    private logUnscannedMediaWarning(
        record: WorkingRecord,
        policy: EffectiveScrubPolicy,
        blocking: boolean,
        context: StageContext
    ): void {
        const indicator = this.describeMediaIndicator(record);
        if (blocking) {
            context.Log.Warning(
                `ScrubPIIStage: Content Item '${record.Identity.Key}' has textless media (${indicator}) that cannot be scanned for PII under '${policy.Action}' policy; quarantining item (set PIIAllowUnscannedMedia=true to explicitly allow unscanned media).`
            );
            return;
        }
        context.Log.Warning(
            `ScrubPIIStage: Content Item '${record.Identity.Key}' has textless media (${indicator}) that was NOT scanned for PII; persisting ${SCRUB_PII_MEDIA_NOT_SCANNED_ATTRIBUTE}=true.`
        );
    }

    /**
     * Proposes a scrubbed replacement for `field` while preserving the producing stage's original
     * `Confidence` and `SetBy` provenance so subsequent `Extract` updates on top-level items and
     * archive members are never silently rejected by a higher-confidence `'ScrubPII'` owner (F-1).
     */
    private proposeScrubbedField(
        record: WorkingRecord,
        field: 'Text' | 'Title' | 'Decorator',
        scrubbedValue: string
    ): void {
        const prior = record.GetField(field);
        const confidence = prior ? prior.Confidence : 0;
        const setBy = prior ? prior.SetBy : SCRUB_PII_STAGE;
        record.Propose(field, scrubbedValue, confidence, setBy);
    }

    /** Computes a lowercase 64-char SHA-256 hex digest matching `ExtractStage` and `WorkingRecordCommitter`. */
    private sha256Text(text: string): string {
        return createHash('sha256').update(text, 'utf8').digest('hex');
    }

    /**
     * Immediately marks all live chunks of a quarantined persisted item for deletion, or registers a
     * `Pipeline.postCommit` hook on newly extracted child items so any pre-existing matched child's
     * live chunks are marked for deletion right after `CommitChild` resolves its `RecordID` (F-2).
     */
    private async markOrDeferQuarantinedChunksForDeletion(
        record: WorkingRecord,
        context: StageContext
    ): Promise<void> {
        if (context.IsTest) {
            return;
        }
        const itemID = record.Identity.RecordID;
        if (itemID) {
            await this.markLiveChunksForDeletion(itemID, context);
            return;
        }
        const existingHooks =
            record.GetExtension<
                Array<
                    (
                        committed: WorkingRecord,
                        ctx: { Provider: IMetadataProvider; ContextUser: UserInfo },
                        commitResult?: { Created?: boolean }
                    ) => Promise<void>
                >
            >('Pipeline', 'postCommit') ?? [];
        const hook = async (
            committed: WorkingRecord,
            ctx: { Provider: IMetadataProvider; ContextUser: UserInfo },
            commitResult?: { Created?: boolean }
        ): Promise<void> => {
            const committedID = committed.Identity.RecordID;
            if (!committedID || commitResult?.Created === true) {
                return;
            }
            const commitContext: StageContext = {
                ...context,
                Provider: ctx.Provider ?? context.Provider,
                ContextUser: ctx.ContextUser ?? context.ContextUser,
            };
            await this.markLiveChunksForDeletion(committedID, commitContext);
        };
        record.SetExtension('Pipeline', 'postCommit', [...existingHooks, hook]);
    }

    /**
     * Marks every live (`DeleteStatus IS NULL`) `MJ: Content Item Chunks` row belonging to `itemID`
     * as `DeleteStatus = 'Pending'` so quarantined items never retain raw PII in chunks or vectors.
     * Throws `TransientStageError` if querying or marking any chunk fails so the item retries safely.
     */
    private async markLiveChunksForDeletion(itemID: string, context: StageContext): Promise<void> {
        if (
            !context.Provider ||
            !('RunView' in context.Provider) ||
            typeof context.Provider.RunView !== 'function'
        ) {
            return;
        }
        const rv = RunView.FromMetadataProvider(context.Provider);
        const liveChunks = await rv.RunView<{ ID: string }>(
            {
                EntityName: 'MJ: Content Item Chunks',
                ExtraFilter: WhereEqual({ ContentItemID: itemID, DeleteStatus: null }),
                Fields: ['ID'],
                ResultType: 'simple',
                IgnoreMaxRows: true,
            },
            context.ContextUser
        );
        if (!liveChunks.Success) {
            throw new TransientStageError(
                `ScrubPIIStage: failed querying live chunks of quarantined Content Item '${itemID}': ${liveChunks.ErrorMessage ?? 'unknown error'}`
            );
        }
        if (liveChunks.Results.length === 0) {
            return;
        }
        const marker = new ContentPipelineDeleteMarker(context.Provider, context.ContextUser);
        let failedCount = 0;
        for (const chunk of liveChunks.Results) {
            const marked = await marker.MarkForDeletion('MJ: Content Item Chunks', chunk.ID, context.ContextUser);
            if (!marked) {
                failedCount++;
            }
        }
        if (failedCount > 0) {
            throw new TransientStageError(
                `ScrubPIIStage: failed to mark ${failedCount} of ${liveChunks.Results.length} live chunk(s) of quarantined Content Item '${itemID}' for deletion.`
            );
        }
    }

    private collectRecordTextFields(record: WorkingRecord, detectOptions: PIIDetectOptions): RecordTextSnapshot {
        const customCols = record.GetExtension<Record<string, unknown>>('Pipeline', 'customColumns');
        const customColumnEntries: CustomColumnSnapshotEntry[] = [];
        let hasCustomDescription = false;

        if (customCols && typeof customCols === 'object' && !Array.isArray(customCols)) {
            hasCustomDescription =
                Object.prototype.hasOwnProperty.call(customCols, 'Description') &&
                customCols['Description'] !== undefined;
            for (const [key, value] of Object.entries(customCols)) {
                if (value === null || value === undefined || typeof value === 'boolean') {
                    continue;
                }
                const plan = PrepareStructuredScrub(
                    value,
                    {
                        ...detectOptions,
                        SkipUUIDValues: true,
                        ScanNumericLeaves: true,
                        UseFieldNameContextHints: true,
                    },
                    key
                );
                if (plan.BatchTexts.length > 0 || plan.HasTruncation) {
                    customColumnEntries.push({
                        Key: key,
                        OriginalValue: value,
                        IsNumericScalar: typeof value === 'number' || typeof value === 'bigint',
                        Plan: plan,
                    });
                }
            }
        }

        return {
            Text: this.readStringField(record, 'Text'),
            Title: this.readStringField(record, 'Title'),
            Decorator: this.readStringField(record, 'Decorator'),
            CustomColumnEntries: customColumnEntries,
            HasCustomDescription: hasCustomDescription,
            Description: hasCustomDescription ? null : this.readDescriptionField(record),
        };
    }

    private readStringField(record: WorkingRecord, field: 'Text' | 'Title' | 'Decorator'): string | null {
        const val = record.Get(field);
        return typeof val === 'string' ? val : null;
    }

    private readDescriptionField(record: WorkingRecord): string | null {
        const cols = record.GetExtension<Record<string, unknown>>('Pipeline', 'columns');
        const colDesc = cols?.['Description'];
        if (typeof colDesc === 'string' && colDesc.length > 0) {
            return colDesc;
        }
        const extDesc = record.GetExtension<unknown>('Pipeline', 'description');
        return typeof extDesc === 'string' && extDesc.length > 0 ? extDesc : null;
    }

    private readNonEmptyString(value: unknown): string | null {
        if (typeof value !== 'string') {
            return null;
        }
        const trimmed = value.trim();
        return trimmed.length > 0 ? trimmed : null;
    }

    /** Parses configured `PIIAction` case-insensitively and throws `FatalStageError` on unrecognized values (F-5). */
    private parseConfiguredPIIAction(value: unknown): ScrubPIIActionMode | null {
        if (value === undefined || value === null) {
            return null;
        }
        if (typeof value !== 'string') {
            throw new FatalStageError(
                `ScrubPIIStage: invalid PIIAction '${String(value)}'. Expected one of: Off, TagOnly, Redact, Pseudonymize, Quarantine.`
            );
        }
        const trimmed = value.trim();
        if (trimmed.length === 0) {
            return null;
        }
        const canonical = CANONICAL_PII_ACTIONS[trimmed.toLowerCase()];
        if (!canonical) {
            throw new FatalStageError(
                `ScrubPIIStage: unrecognized PIIAction '${trimmed}'. Expected one of: Off, TagOnly, Redact, Pseudonymize, Quarantine.`
            );
        }
        return canonical;
    }

    /** Lenient parser used only when reading historical persisted `ScrubPII:Action` attribute rows. */
    private parseHistoricalPIIAction(value: unknown): ScrubPIIActionMode | null {
        const str = this.readNonEmptyString(value);
        if (!str) {
            return null;
        }
        return CANONICAL_PII_ACTIONS[str.toLowerCase()] ?? null;
    }

    /** Validates configured `PIIProfile`, failing closed with `FatalStageError` listing valid profiles. */
    private parseConfiguredPIIProfile(rawValue: unknown): PIIPolicyProfile {
        if (rawValue === undefined || rawValue === null) {
            return 'StructuredPII';
        }
        if (typeof rawValue === 'string') {
            const trimmed = rawValue.trim();
            if (IsValidPIIPolicyProfile(trimmed)) {
                return trimmed;
            }
        }
        const validProfiles = Object.keys(PII_PROFILE_DEFINITIONS).join(', ');
        throw new FatalStageError(
            `ScrubPIIStage: invalid PIIProfile '${String(rawValue)}'. Valid profiles: ${validProfiles}.`
        );
    }

    /** Validates configured `PIIScoreThreshold`, failing closed on non-numeric, non-finite, or out-of-[0,1] values. */
    private parseConfiguredScoreThreshold(rawValue: unknown): number | undefined {
        if (rawValue === undefined || rawValue === null) {
            return undefined;
        }
        if (typeof rawValue !== 'number' || !Number.isFinite(rawValue) || rawValue < 0 || rawValue > 1) {
            throw new FatalStageError(
                `ScrubPIIStage: invalid PIIScoreThreshold '${String(rawValue)}'. Expected a finite number in [0, 1] (for example 0.70).`
            );
        }
        return rawValue;
    }

    /** Validates configured `PIIAllowList`, failing closed when present and not an array of strings. */
    private parseConfiguredAllowList(rawValue: unknown): string[] | undefined {
        if (rawValue === undefined || rawValue === null) {
            return undefined;
        }
        if (!Array.isArray(rawValue) || rawValue.some((entry) => typeof entry !== 'string')) {
            throw new FatalStageError(
                "ScrubPIIStage: configuration 'PIIAllowList' must be an array of strings."
            );
        }
        return [...rawValue];
    }

    /** Validates and case-normalizes configured `PIIEntityTypes`, failing closed on unknown names (F-5). */
    private parseConfiguredEntityTypes(raw: unknown, engine: PIIProtectionEngine): PIIEntityType[] | undefined {
        if (raw === undefined || raw === null) {
            return undefined;
        }
        if (!Array.isArray(raw)) {
            throw new FatalStageError(
                "ScrubPIIStage: configuration 'PIIEntityTypes' must be an array of PIIEntityType strings."
            );
        }
        if (raw.length === 0) {
            return undefined;
        }
        const registered = new Set<string>(engine.GetRecognizers().map((r) => r.EntityType));
        const { Valid, Invalid } = NormalizeAndValidatePIIEntityTypes(raw as string[], registered);
        if (Invalid.length > 0) {
            throw new FatalStageError(`ScrubPIIStage: ${FormatInvalidPIIEntityTypesMessage('PIIEntityTypes', Invalid)}`);
        }
        return Valid;
    }

    private hasPlaceholderTokens(...values: Array<string | null | undefined>): boolean {
        return values.some((v) => typeof v === 'string' && v.includes('[[PII:') && PLACEHOLDER_TOKEN_REGEX.test(v));
    }
}

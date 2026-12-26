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
 * 3. Default `'Off'` when neither Options nor Source/Type specify a policy.
 *
 * Implements `Prepare(records, context)` page batching using a single `DetectBatch()` call
 * across all non-Off records in the page and stashes findings for `Run()`.
 *
 * @module @memberjunction/content-pipeline
 */

import { type IMetadataProvider, LogError, RunView, type UserInfo } from '@memberjunction/core';
import type { MJContentSourceEntity, MJContentTypeEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import {
    BasePipelineStage,
    Outcome,
    type StageContext,
    type StageDeclaration,
    type StageOutcome,
    type WorkingRecord,
    type WorkingRecordEntity,
} from '@memberjunction/content-pipeline-base';
import {
    type PIIDetectOptions,
    type PIIDetectResult,
    type PIIEntityType,
    type PIIPolicyProfile,
    type PIIProtectionEngine,
    type PIIStage2Mode,
    PIIVault,
} from '@memberjunction/pii-protection';
import {
    EncryptedPIIVaultStorage,
    MJPIIProtectionEngine,
    type RedactionModeResolver,
    type ResolvedRedactionMode,
} from '@memberjunction/pii-protection-mj';
import { WhereEqual } from '../Filters.js';

/** Stage registration key for the PII scrubbing stage. */
export const SCRUB_PII_STAGE = 'ScrubPII';

/** Explicit PII action modes configurable on stage `Options.PIIAction`. */
export type ScrubPIIActionMode = 'Off' | 'TagOnly' | 'Redact' | 'Pseudonymize' | 'Quarantine';

const VALID_PII_ACTIONS: ReadonlySet<string> = new Set([
    'Off',
    'TagOnly',
    'Redact',
    'Pseudonymize',
    'Quarantine',
]);

const PREPARED_EXTENSION_KEY = '_prepared';
const MIN_SCRUB_CONFIDENCE = 10; // Ensures scrubbed values always replace pre-scrubbed extracted Text/Title proposals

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

/** Effective per-record policy resolved from `Options` + `ContentSource`/`ContentType` cascade. */
interface EffectiveScrubPolicy {
    Action: ScrubPIIActionMode;
    RedactionModeID: string | null;
    ResolvedMode: ResolvedRedactionMode | null;
    Engine: PIIProtectionEngine;
    DetectOptions: PIIDetectOptions;
}

/** Pre-batched detection results stashed by `Prepare()` for `Run()`. */
interface PreparedRecordFindings {
    TextResult?: PIIDetectResult;
    TitleResult?: PIIDetectResult;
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

    /** Owns its own isolated metadata extensions; never mutates ContentItem retry columns. */
    public override get IsolatesRetryState(): boolean {
        return true;
    }

    public override get Declaration(): StageDeclaration {
        return {
            Reads: ['Text', 'Title'],
            Writes: ['Text', 'Title'],
            ReadsExtensions: ['Pipeline.contentSourceID'],
            WritesExtensions: [
                `${SCRUB_PII_STAGE}.findingsCount`,
                `${SCRUB_PII_STAGE}.entityTypes`,
                `${SCRUB_PII_STAGE}.action`,
                `${SCRUB_PII_STAGE}.redactionModeId`,
                `${SCRUB_PII_STAGE}.quarantined`,
                `${SCRUB_PII_STAGE}.vaultId`,
            ],
        };
    }

    /** Optional injectable `RedactionModeResolver` (defaults to `MJPIIProtectionEngine.Instance.ModeResolver`). */
    public ModeResolver?: RedactionModeResolver;

    /** Optional injectable `ContentSource`/`ContentType` loader override for unit tests. */
    public SourceCascadeLoader?: ContentSourceRedactionLoader;

    /** Optional injectable L0 `PIIProtectionEngine` override (defaults to `MJPIIProtectionEngine.Instance.CoreEngine`). */
    public EngineOverride?: PIIProtectionEngine;

    /** Per-provider cache of `ContentSourceID -> ContentSourceRedactionCascade` scoped to provider lifetime. */
    private readonly sourceCascadeByProvider = new WeakMap<IMetadataProvider, Map<string, ContentSourceRedactionCascade>>();

    /**
     * Page-level batch preparation: resolves policies across `records`, skips `'Off'` records,
     * executes a single `DetectBatch()` call for all non-Off `Text` & `Title` payloads, and stashes
     * findings on each record for `Run()` to consume without duplicate detection work.
     */
    public override async Prepare(records: readonly WorkingRecord[], context: StageContext): Promise<void> {
        if (records.length === 0 || context.Signal.aborted) {
            return;
        }

        const pendingByEngine = new Map<
            PIIProtectionEngine,
            Array<{
                Record: WorkingRecord;
                Policy: EffectiveScrubPolicy;
                TextIndex?: number;
                TitleIndex?: number;
            }>
        >();
        const textsByEngine = new Map<PIIProtectionEngine, string[]>();
        const optionsByEngine = new Map<PIIProtectionEngine, PIIDetectOptions[]>();

        for (const record of records) {
            const policy = await this.resolvePolicy(record, context);
            if (policy.Action === 'Off') {
                record.SetExtension(SCRUB_PII_STAGE, PREPARED_EXTENSION_KEY, { Policy: policy } satisfies PreparedRecordFindings);
                continue;
            }

            const textVal = this.readStringField(record, 'Text');
            const titleVal = this.readStringField(record, 'Title');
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

            const entry: { Record: WorkingRecord; Policy: EffectiveScrubPolicy; TextIndex?: number; TitleIndex?: number } = {
                Record: record,
                Policy: policy,
            };
            if (textVal && textVal.length > 0) {
                entry.TextIndex = texts.length;
                texts.push(textVal);
                opts.push(policy.DetectOptions);
            }
            if (titleVal && titleVal.length > 0) {
                entry.TitleIndex = texts.length;
                texts.push(titleVal);
                opts.push(policy.DetectOptions);
            }
            entries.push(entry);
        }

        for (const [engine, entries] of pendingByEngine.entries()) {
            const texts = textsByEngine.get(engine) ?? [];
            const opts = optionsByEngine.get(engine) ?? [];
            const batchResults = texts.length > 0 ? await engine.DetectBatch(texts, opts) : [];

            for (const entry of entries) {
                const prepared: PreparedRecordFindings = {
                    Policy: entry.Policy,
                    TextResult: entry.TextIndex !== undefined ? batchResults[entry.TextIndex] : undefined,
                    TitleResult: entry.TitleIndex !== undefined ? batchResults[entry.TitleIndex] : undefined,
                };
                entry.Record.SetExtension(SCRUB_PII_STAGE, PREPARED_EXTENSION_KEY, prepared);
            }
        }
    }

    /** Executes PII detection, tagging, quarantine, or mode-plugin redaction on one `WorkingRecord`. */
    public async Run(record: WorkingRecord, context: StageContext): Promise<StageOutcome> {
        if (context.Signal.aborted) {
            return Outcome.Retry('Cancelled before ScrubPII started');
        }

        const prepared = record.GetExtension<PreparedRecordFindings>(SCRUB_PII_STAGE, PREPARED_EXTENSION_KEY);
        const policy = prepared?.Policy ?? (await this.resolvePolicy(record, context));

        if (policy.Action === 'Off') {
            this.writeExtensions(record, 0, [], 'Off', null, false, null);
            return Outcome.Skipped('PII scrubbing is disabled for this content item');
        }

        const textVal = this.readStringField(record, 'Text');
        const titleVal = this.readStringField(record, 'Title');
        const { TextResult, TitleResult } = await this.getDetectionResults(
            textVal,
            titleVal,
            policy,
            prepared
        );

        const entityTypesSet = new Set<PIIEntityType>();
        const totalFindings = this.collectFindingsSummary(TextResult, TitleResult, entityTypesSet);
        const entityTypes = Array.from(entityTypesSet);

        if (policy.Action === 'TagOnly') {
            this.writeExtensions(record, totalFindings, entityTypes, 'TagOnly', policy.RedactionModeID, false, null);
            return Outcome.Complete(
                totalFindings > 0 ? `Tagged ${totalFindings} PII finding(s) without modifying content` : null
            );
        }

        if (policy.Action === 'Quarantine') {
            const quarantined = totalFindings > 0;
            this.writeExtensions(record, totalFindings, entityTypes, 'Quarantine', policy.RedactionModeID, quarantined, null);
            if (quarantined) {
                record.MarkComplete();
                return Outcome.Skipped(`Content item quarantined after detecting ${totalFindings} PII finding(s)`);
            }
            return Outcome.Complete();
        }

        if (totalFindings === 0) {
            this.writeExtensions(record, 0, [], policy.Action, policy.RedactionModeID, false, null);
            return Outcome.Complete();
        }

        return this.applyTransformation(record, textVal, titleVal, TextResult, TitleResult, policy, totalFindings, entityTypes, context);
    }

    private async applyTransformation(
        record: WorkingRecord,
        textVal: string | null,
        titleVal: string | null,
        textResult: PIIDetectResult | undefined,
        titleResult: PIIDetectResult | undefined,
        policy: EffectiveScrubPolicy,
        totalFindings: number,
        entityTypes: PIIEntityType[],
        context: StageContext
    ): Promise<StageOutcome> {
        const operatorName = policy.ResolvedMode
            ? policy.ResolvedMode.OperatorName
            : policy.Action === 'Pseudonymize'
              ? 'pseudonymize'
              : 'redact';

        const registry = policy.Engine.GetOperatorRegistry();
        const operator = registry.Resolve(operatorName);
        const isReversible = Boolean(policy.ResolvedMode ? policy.ResolvedMode.IsReversible : operator.IsReversible);

        const vault = isReversible
            ? new PIIVault({ OwnerUserID: context.ContextUser?.ID })
            : undefined;
        if (vault) {
            if (textVal) vault.ReserveTokens(textVal);
            if (titleVal) vault.ReserveTokens(titleVal);
        }

        if (textVal && textResult && textResult.Spans.length > 0) {
            const scrubbedText = this.applyOperatorToSpans(textVal, textResult, operatorName, registry, vault);
            const nextConf = Math.max(record.GetConfidence('Text') + 1, MIN_SCRUB_CONFIDENCE);
            record.Propose('Text', scrubbedText, nextConf, SCRUB_PII_STAGE);
        }

        if (titleVal && titleResult && titleResult.Spans.length > 0) {
            const scrubbedTitle = this.applyOperatorToSpans(titleVal, titleResult, operatorName, registry, vault);
            const nextConf = Math.max(record.GetConfidence('Title') + 1, MIN_SCRUB_CONFIDENCE);
            record.Propose('Title', scrubbedTitle, nextConf, SCRUB_PII_STAGE);
        }

        let vaultId: string | null = null;
        if (vault && vault.Size > 0) {
            vaultId = vault.VaultID;
            if (!context.IsTest) {
                const storage = MJPIIProtectionEngine.Instance.VaultStorage;
                const snapshot = vault.ExportSnapshot();
                if (storage instanceof EncryptedPIIVaultStorage) {
                    await storage.SaveForUser(snapshot, context.ContextUser, context.Provider);
                } else {
                    await storage.Save(snapshot);
                }
            }
        }

        this.writeExtensions(
            record,
            totalFindings,
            entityTypes,
            policy.Action,
            policy.RedactionModeID,
            false,
            vaultId
        );

        return Outcome.Complete(`Scrubbed ${totalFindings} PII span(s) using ${operatorName}`);
    }

    private applyOperatorToSpans(
        original: string,
        detectResult: PIIDetectResult,
        operatorName: string,
        registry: ReturnType<PIIProtectionEngine['GetOperatorRegistry']>,
        vault: PIIVault | undefined
    ): string {
        const operator = registry.Resolve(operatorName);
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
        textVal: string | null,
        titleVal: string | null,
        policy: EffectiveScrubPolicy,
        prepared: PreparedRecordFindings | undefined
    ): Promise<{ TextResult?: PIIDetectResult; TitleResult?: PIIDetectResult }> {
        if (prepared && (prepared.TextResult !== undefined || prepared.TitleResult !== undefined)) {
            return { TextResult: prepared.TextResult, TitleResult: prepared.TitleResult };
        }
        const texts: string[] = [];
        const opts: PIIDetectOptions[] = [];
        let textIdx = -1;
        let titleIdx = -1;
        if (textVal && textVal.length > 0) {
            textIdx = texts.length;
            texts.push(textVal);
            opts.push(policy.DetectOptions);
        }
        if (titleVal && titleVal.length > 0) {
            titleIdx = texts.length;
            texts.push(titleVal);
            opts.push(policy.DetectOptions);
        }
        if (texts.length === 0) {
            return {};
        }
        const batch = await policy.Engine.DetectBatch(texts, opts);
        return {
            TextResult: textIdx >= 0 ? batch[textIdx] : undefined,
            TitleResult: titleIdx >= 0 ? batch[titleIdx] : undefined,
        };
    }

    private async resolvePolicy(record: WorkingRecord, context: StageContext): Promise<EffectiveScrubPolicy> {
        const cfg = context.Configuration ?? {};
        const explicitAction = this.parsePIIAction(cfg['PIIAction']);
        const explicitModeID = this.readNonEmptyString(cfg['RedactionModeID']);

        let effectiveModeID: string | null = explicitModeID;
        if (!effectiveModeID && (!explicitAction || explicitAction === 'Redact' || explicitAction === 'Pseudonymize')) {
            const sourceID = record.GetExtension<string>('Pipeline', 'contentSourceID') ?? null;
            if (sourceID) {
                const cascade = await this.loadSourceCascade(sourceID, context);
                effectiveModeID = cascade.ContentSourceRedactionModeID ?? cascade.ContentTypeRedactionModeID;
            }
        }

        const detectOptions: PIIDetectOptions = {
            Profile: (this.readNonEmptyString(cfg['PIIProfile']) as PIIPolicyProfile | undefined) ?? 'StructuredPII',
            EntityTypes: Array.isArray(cfg['PIIEntityTypes']) ? (cfg['PIIEntityTypes'] as PIIEntityType[]) : undefined,
            ScoreThreshold: typeof cfg['PIIScoreThreshold'] === 'number' ? cfg['PIIScoreThreshold'] : undefined,
            EnableStage2: (this.readNonEmptyString(cfg['PIIEnableStage2']) as PIIStage2Mode | undefined) ?? 'Off',
            AllowList: Array.isArray(cfg['PIIAllowList']) ? (cfg['PIIAllowList'] as string[]) : undefined,
            Signal: context.Signal,
        };

        if (explicitAction === 'Off') {
            return {
                Action: 'Off',
                RedactionModeID: null,
                ResolvedMode: null,
                Engine: this.EngineOverride ?? MJPIIProtectionEngine.Instance.CoreEngine,
                DetectOptions: detectOptions,
            };
        }

        if (explicitAction === 'TagOnly' || explicitAction === 'Quarantine') {
            return {
                Action: explicitAction,
                RedactionModeID: effectiveModeID,
                ResolvedMode: null,
                Engine: this.EngineOverride ?? MJPIIProtectionEngine.Instance.CoreEngine,
                DetectOptions: detectOptions,
            };
        }

        if (effectiveModeID) {
            const resolver = this.ModeResolver ?? MJPIIProtectionEngine.Instance.ModeResolver;
            const resolvedMode = await resolver.ResolveByID(effectiveModeID, context.ContextUser, context.Provider);
            if (!resolvedMode) {
                throw new Error(
                    `ScrubPIIStage: RedactionModeID '${effectiveModeID}' was not found among Active MJ: Redaction Modes.`
                );
            }
            const engine = this.EngineOverride
                ? this.registerModeOnEngine(this.EngineOverride, resolvedMode, resolver)
                : MJPIIProtectionEngine.Instance.CreateEngineForResolvedMode(resolvedMode);
            const derivedAction: ScrubPIIActionMode =
                explicitAction ?? (resolvedMode.IsReversible ? 'Pseudonymize' : 'Redact');
            return {
                Action: derivedAction,
                RedactionModeID: resolvedMode.Row.ID,
                ResolvedMode: resolvedMode,
                Engine: engine,
                DetectOptions: detectOptions,
            };
        }

        if (explicitAction === 'Redact' || explicitAction === 'Pseudonymize') {
            return {
                Action: explicitAction,
                RedactionModeID: null,
                ResolvedMode: null,
                Engine: this.EngineOverride ?? MJPIIProtectionEngine.Instance.CoreEngine,
                DetectOptions: detectOptions,
            };
        }

        return {
            Action: 'Off',
            RedactionModeID: null,
            ResolvedMode: null,
            Engine: this.EngineOverride ?? MJPIIProtectionEngine.Instance.CoreEngine,
            DetectOptions: detectOptions,
        };
    }

    private registerModeOnEngine(
        engine: PIIProtectionEngine,
        resolvedMode: ResolvedRedactionMode,
        resolver: RedactionModeResolver
    ): PIIProtectionEngine {
        resolver.RegisterResolvedInto(resolvedMode, engine.GetOperatorRegistry());
        return engine;
    }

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
        if (!srcRes.Success || srcRes.Results.length === 0) {
            if (!srcRes.Success) {
                LogError(`ScrubPIIStage: failed loading ContentSource '${contentSourceID}': ${srcRes.ErrorMessage}`);
            }
            return { ContentSourceRedactionModeID: null, ContentTypeRedactionModeID: null };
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
            if (typeRes.Success && typeRes.Results.length > 0) {
                typeModeID = typeRes.Results[0].RedactionModeID ?? null;
            }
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

    private collectFindingsSummary(
        textResult: PIIDetectResult | undefined,
        titleResult: PIIDetectResult | undefined,
        entityTypesSet: Set<PIIEntityType>
    ): number {
        let count = 0;
        for (const res of [textResult, titleResult]) {
            if (!res) continue;
            count += res.Spans.length;
            for (const span of res.Spans) {
                entityTypesSet.add(span.EntityType);
            }
        }
        return count;
    }

    private writeExtensions(
        record: WorkingRecord,
        findingsCount: number,
        entityTypes: PIIEntityType[],
        action: ScrubPIIActionMode,
        redactionModeId: string | null,
        quarantined: boolean,
        vaultId: string | null
    ): void {
        record.SetExtension(SCRUB_PII_STAGE, 'findingsCount', findingsCount);
        record.SetExtension(SCRUB_PII_STAGE, 'entityTypes', entityTypes);
        record.SetExtension(SCRUB_PII_STAGE, 'action', action);
        record.SetExtension(SCRUB_PII_STAGE, 'redactionModeId', redactionModeId);
        record.SetExtension(SCRUB_PII_STAGE, 'quarantined', quarantined);
        record.SetExtension(SCRUB_PII_STAGE, 'vaultId', vaultId);
    }

    private readStringField(record: WorkingRecord, field: 'Text' | 'Title'): string | null {
        const val = record.Get(field);
        return typeof val === 'string' ? val : null;
    }

    private readNonEmptyString(value: unknown): string | null {
        if (typeof value !== 'string') {
            return null;
        }
        const trimmed = value.trim();
        return trimmed.length > 0 ? trimmed : null;
    }

    private parsePIIAction(value: unknown): ScrubPIIActionMode | null {
        const str = this.readNonEmptyString(value);
        if (!str || !VALID_PII_ACTIONS.has(str)) {
            return null;
        }
        return str as ScrubPIIActionMode;
    }
}

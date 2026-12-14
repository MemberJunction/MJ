/**
 * @fileoverview Canon's single embedding configuration resolver, Knowledge Hub vector settings,
 * throttled administrator notification on missing configuration (D64), and the single isolated
 * rejected-concept check.
 *
 * Zero model names, API keys, or vector dimensions appear in production code: the embedding model
 * comes solely from the configured `MJ: AI Prompts` row (which must set `RequireSpecificModels = true`
 * so `AIEmbeddingRunner` never silently falls back to a local embedding driver), and optional
 * reduced dimensions come solely from `MJ: Vector Indexes.Dimensions`.
 *
 * @module @memberjunction/content-pipeline
 */

import { IMetadataProvider, LogError, LogStatus, RunView, UserInfo } from '@memberjunction/core';
import {
    ApplicationSettingEngine,
    CANON_SEARCH_SETTING_KEYS,
    DEFAULT_CANON_SEARCH_SETTINGS,
    type MJGraphConceptEntity,
    type MJRoleEntity,
    type MJUserEntity,
    type MJUserNotificationEntity,
    type MJUserRoleEntity,
    type MJVectorDatabaseEntity,
    type MJVectorIndexEntity,
} from '@memberjunction/core-entities';
import { AIEngine } from '@memberjunction/aiengine';
import type { MJAIPromptEntityExtended } from '@memberjunction/ai-core-plus';
import { AIEmbeddingRunner } from '@memberjunction/ai-prompts';
import type { VectorDBBase } from '@memberjunction/ai-vectordb';
import { ContentVectorInfrastructure, ParseProviderConfig } from '@memberjunction/content-autotagging';
import { NotificationEngine } from '@memberjunction/notifications';
import { EscapeSQLString, GetGlobalObjectStore, IsValidUUID, NormalizeUUID, SafeJSONParse, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import type { StageContext } from '@memberjunction/content-pipeline-base';
import { WhereAnyOf, WhereEqual } from '../Filters.js';

/** Application name scoping Canon's install-wide vector settings in `MJ: Application Settings`. */
export const CANON_KNOWLEDGE_HUB_APP_NAME = 'Knowledge Hub';

/** `MJ: User Notification Types.Name` used to alert administrators when Canon embedding is unconfigured. */
export const CANON_EMBEDDING_NOTIFICATION_TYPE_NAME = 'Canon Embedding Configuration Required';

/** `MJ: Entity Documents.Name` for Canon's synced `MJ: Graph Concepts` vectors. */
export const CANON_CONCEPTS_ENTITY_DOCUMENT_NAME = 'Canon Graph Concepts';

/** `MJ: Entity Documents.Name` map for Canon's grounding targets synced into Canon's vector index. */
export const CANON_GROUNDING_ENTITY_DOCUMENT_NAMES = {
    'MJ: Entities': 'Canon Grounding — Entities',
    'MJ: Entity Alternate Base Views': 'Canon Grounding — Alternate Base Views',
    'MJ: Queries': 'Canon Grounding — Queries',
    'MJ: Actions': 'Canon Grounding — Actions',
    'MJ: AI Skills': 'Canon Grounding — AI Skills',
} as const;

/** Exact `MJ: Application Settings` keys owned by Canon's vector space, semantic matching, and question search. */
export const CANON_VECTOR_SETTING_KEYS = {
    EmbeddingPromptName: 'canon.embedding.promptName',
    VectorIndexID: 'canon.embedding.vectorIndexId',
    AdminNoticeCooldownMinutes: 'canon.embedding.adminNoticeCooldownMinutes',
    PromptConceptTopK: 'canon.vector.promptConceptTopK',
    PromptConceptOverfetchFactor: 'canon.vector.promptConceptOverfetchFactor',
    PromptConceptMinScore: 'canon.vector.promptConceptMinScore',
    PromptGroundingTopK: 'canon.vector.promptGroundingTopK',
    PromptGroundingOverfetchFactor: 'canon.vector.promptGroundingOverfetchFactor',
    PromptGroundingMinScore: 'canon.vector.promptGroundingMinScore',
    ConceptMatchTopK: 'canon.vector.conceptMatchTopK',
    ConceptMatchMinScore: 'canon.vector.conceptMatchMinScore',
    SearchTopK: CANON_SEARCH_SETTING_KEYS.TopK,
    SearchMinScore: CANON_SEARCH_SETTING_KEYS.MinScore,
    SearchAmbiguousWeight: CANON_SEARCH_SETTING_KEYS.AmbiguousWeight,
} as const;

/** Resolved tuning and pointer settings for Canon's vector space, semantic matching, and question search. */
export interface CanonVectorSettings {
    readonly EmbeddingPromptName: string;
    readonly VectorIndexID: string;
    readonly AdminNoticeCooldownMinutes: number;
    readonly PromptConceptTopK: number;
    readonly PromptConceptOverfetchFactor: number;
    readonly PromptConceptMinScore: number;
    readonly PromptGroundingTopK: number;
    readonly PromptGroundingOverfetchFactor: number;
    readonly PromptGroundingMinScore: number;
    readonly ConceptMatchTopK: number;
    readonly ConceptMatchMinScore: number;
    readonly SearchTopK: number;
    readonly SearchMinScore: number;
    readonly SearchAmbiguousWeight: number;
}

/** Shipped defaults for Knowledge Hub Application Settings (see Slice 6.1 design §3.4 & Finding 147). */
export const DEFAULT_CANON_VECTOR_SETTINGS: CanonVectorSettings = {
    EmbeddingPromptName: 'Canon Embedding',
    VectorIndexID: '',
    AdminNoticeCooldownMinutes: 60, // Prevents notification storms across multi-item batches
    PromptConceptTopK: 15, // Bounds extraction prompt size regardless of graph size (finding 83)
    PromptConceptOverfetchFactor: 3, // Leaves headroom for concepts dropped by source readability filter
    PromptConceptMinScore: 0.35, // Drops unrelated tail hits while admitting paraphrased concepts
    PromptGroundingTopK: 15, // Bounds grounding targets regardless of catalog size (finding 105)
    PromptGroundingOverfetchFactor: 3, // Leaves headroom for targets dropped by role/authorization rules
    PromptGroundingMinScore: 0.35, // Suppresses irrelevant schema targets on non-technical prose
    ConceptMatchTopK: 8, // Gives post-extraction resolution enough nearest neighbors for synonyms/conflicts
    ConceptMatchMinScore: 0.50, // Candidate floor before LLM verdict; similarity narrows, never decides (D63)
    SearchTopK: DEFAULT_CANON_SEARCH_SETTINGS.TopK,
    SearchMinScore: DEFAULT_CANON_SEARCH_SETTINGS.MinScore,
    SearchAmbiguousWeight: DEFAULT_CANON_SEARCH_SETTINGS.AmbiguousWeight,
};

/** Maximum concept IDs or terms per batched SQL lookup in {@link LoadRejectedConceptIDs} and {@link LookupRejectedConceptsByNameOrSynonym}. */
const REJECTED_CONCEPT_LOOKUP_BATCH_SIZE = 200; // Stays inside SQL IN / OR parameter limits across SQL Server and PostgreSQL

/** Parameter name on the active default `MJ: AI Configurations` row naming the fallback vector index. */
const DEFAULT_VECTOR_INDEX_CONFIG_PARAM = 'contentpipeline.defaultvectorindexid';

/** Global store key backing the process-wide admin notification cooldown map. */
const ADMIN_NOTICE_THROTTLE_STORE_KEY = '___CANON_EMBEDDING_ADMIN_NOTICE_THROTTLE__';

/** Machine-readable reason Canon's embedding configuration could not resolve. */
export type CanonEmbeddingConfigErrorCode =
    | 'AI_ENGINE_UNAVAILABLE'
    | 'PROMPT_MISSING'
    | 'PROMPT_NOT_STRICT'
    | 'NO_PROMPT_MODEL'
    | 'NO_CREDENTIALS'
    | 'VECTOR_INDEX_UNCONFIGURED'
    | 'VECTOR_INDEX_NOT_FOUND'
    | 'VECTOR_INDEX_MODEL_MISMATCH'
    | 'VECTOR_DB_NOT_FOUND'
    | 'VECTOR_DB_READ_ONLY'
    | 'VECTOR_DB_INIT_FAILED';

/** Resolved Canon embedding model and writable vector index configuration. */
export interface CanonEmbeddingConfigResolved {
    readonly Ok: true;
    readonly Prompt: MJAIPromptEntityExtended;
    readonly ModelID: string;
    /** Optional reduced dimensions from `MJ: Vector Indexes.Dimensions`; undefined uses model native size. */
    readonly Dimensions: number | undefined;
    readonly VectorIndex: MJVectorIndexEntity;
    readonly VectorDatabase: MJVectorDatabaseEntity;
    readonly VectorDB: VectorDBBase;
    readonly IndexName: string;
    readonly ProviderConfig: Record<string, unknown> | undefined;
    readonly Settings: CanonVectorSettings;
}

/** Failure result when Canon's embedding model or writable vector index is not properly configured. */
export interface CanonEmbeddingConfigFailure {
    readonly Ok: false;
    readonly Code: CanonEmbeddingConfigErrorCode;
    readonly UserMessage: string;
    readonly AdminDetail: string;
    readonly Settings: CanonVectorSettings;
}

/** Outcome of {@link CanonEmbeddingConfigResolver.Resolve}. */
export type CanonEmbeddingConfigResult = CanonEmbeddingConfigResolved | CanonEmbeddingConfigFailure;

/** Type guard narrowing {@link CanonEmbeddingConfigResult} even when `strictNullChecks` is disabled. */
export function IsCanonEmbeddingConfigResolved(
    result: CanonEmbeddingConfigResult,
): result is CanonEmbeddingConfigResolved {
    return result.Ok === true;
}

/** Legacy stage configuration keys retained as overrides for prompt caps. */
const LEGACY_PROMPT_CONCEPT_CAP_KEY = 'MaxPromptConceptCandidates';
const LEGACY_PROMPT_GROUNDING_CAP_KEY = 'MaxPromptGroundingTargets';

/**
 * Reads Canon's 12 Knowledge Hub Application Settings (with shipped defaults) and overlays any
 * `StageContext.Configuration` overrides.
 */
export async function ReadCanonVectorSettings(
    contextUser: UserInfo,
    provider: IMetadataProvider,
    configOverrides?: Readonly<StageContext['Configuration']>,
): Promise<CanonVectorSettings> {
    const khAppID = resolveKnowledgeHubApplicationID(provider);
    let engine: ApplicationSettingEngine | null = null;
    if (khAppID) {
        try {
            await ApplicationSettingEngine.Instance.Config(false, contextUser, provider);
            engine = ApplicationSettingEngine.Instance;
        } catch (err) {
            const detail = err instanceof Error ? err.message : String(err);
            LogError(`ReadCanonVectorSettings: failed to load Knowledge Hub application settings: ${detail}`);
            throw err instanceof Error ? err : new Error(detail);
        }
    }

    const rawString = (key: string, fallback: string): string => {
        const override = configOverrides?.[key];
        if (typeof override === 'string') {
            return override.trim();
        }
        const stored = engine?.GetSetting(key, khAppID);
        return typeof stored === 'string' ? stored.trim() : fallback;
    };

    const rawNumber = (key: string, fallback: number, min: number, max?: number, legacyKey?: string): number => {
        const override = configOverrides?.[key] ?? (legacyKey ? configOverrides?.[legacyKey] : undefined);
        const parsedOverride = parseFiniteNumber(override);
        if (parsedOverride !== null && parsedOverride >= min && (max === undefined || parsedOverride <= max)) {
            return parsedOverride;
        }
        const stored = engine?.GetSetting(key, khAppID);
        const parsedStored = parseFiniteNumber(stored);
        if (parsedStored !== null && parsedStored >= min && (max === undefined || parsedStored <= max)) {
            return parsedStored;
        }
        return fallback;
    };

    const rawInt = (key: string, fallback: number, min: number, legacyKey?: string): number =>
        Math.floor(rawNumber(key, fallback, min, undefined, legacyKey));

    const promptName = rawString(CANON_VECTOR_SETTING_KEYS.EmbeddingPromptName, DEFAULT_CANON_VECTOR_SETTINGS.EmbeddingPromptName);
    return {
        EmbeddingPromptName: promptName.length > 0 ? promptName : DEFAULT_CANON_VECTOR_SETTINGS.EmbeddingPromptName,
        VectorIndexID: rawString(CANON_VECTOR_SETTING_KEYS.VectorIndexID, DEFAULT_CANON_VECTOR_SETTINGS.VectorIndexID),
        AdminNoticeCooldownMinutes: rawInt(
            CANON_VECTOR_SETTING_KEYS.AdminNoticeCooldownMinutes,
            DEFAULT_CANON_VECTOR_SETTINGS.AdminNoticeCooldownMinutes,
            0,
        ),
        PromptConceptTopK: rawInt(
            CANON_VECTOR_SETTING_KEYS.PromptConceptTopK,
            DEFAULT_CANON_VECTOR_SETTINGS.PromptConceptTopK,
            0,
            LEGACY_PROMPT_CONCEPT_CAP_KEY,
        ),
        PromptConceptOverfetchFactor: rawInt(
            CANON_VECTOR_SETTING_KEYS.PromptConceptOverfetchFactor,
            DEFAULT_CANON_VECTOR_SETTINGS.PromptConceptOverfetchFactor,
            1,
        ),
        PromptConceptMinScore: rawNumber(
            CANON_VECTOR_SETTING_KEYS.PromptConceptMinScore,
            DEFAULT_CANON_VECTOR_SETTINGS.PromptConceptMinScore,
            0,
            1,
        ),
        PromptGroundingTopK: rawInt(
            CANON_VECTOR_SETTING_KEYS.PromptGroundingTopK,
            DEFAULT_CANON_VECTOR_SETTINGS.PromptGroundingTopK,
            0,
            LEGACY_PROMPT_GROUNDING_CAP_KEY,
        ),
        PromptGroundingOverfetchFactor: rawInt(
            CANON_VECTOR_SETTING_KEYS.PromptGroundingOverfetchFactor,
            DEFAULT_CANON_VECTOR_SETTINGS.PromptGroundingOverfetchFactor,
            1,
        ),
        PromptGroundingMinScore: rawNumber(
            CANON_VECTOR_SETTING_KEYS.PromptGroundingMinScore,
            DEFAULT_CANON_VECTOR_SETTINGS.PromptGroundingMinScore,
            0,
            1,
        ),
        ConceptMatchTopK: rawInt(
            CANON_VECTOR_SETTING_KEYS.ConceptMatchTopK,
            DEFAULT_CANON_VECTOR_SETTINGS.ConceptMatchTopK,
            1,
        ),
        ConceptMatchMinScore: rawNumber(
            CANON_VECTOR_SETTING_KEYS.ConceptMatchMinScore,
            DEFAULT_CANON_VECTOR_SETTINGS.ConceptMatchMinScore,
            0,
            1,
        ),
        SearchTopK: rawInt(
            CANON_VECTOR_SETTING_KEYS.SearchTopK,
            DEFAULT_CANON_VECTOR_SETTINGS.SearchTopK,
            1,
        ),
        SearchMinScore: rawNumber(
            CANON_VECTOR_SETTING_KEYS.SearchMinScore,
            DEFAULT_CANON_VECTOR_SETTINGS.SearchMinScore,
            0,
            1,
        ),
        SearchAmbiguousWeight: rawNumber(
            CANON_VECTOR_SETTING_KEYS.SearchAmbiguousWeight,
            DEFAULT_CANON_VECTOR_SETTINGS.SearchAmbiguousWeight,
            0,
            1,
        ),
    };
}

/**
 * Resolves Canon's ONE configured embedding model and writable vector index (D64).
 *
 * Refuses any fallback to another embedding model or a read-only vector database:
 *   1. The configured embedding prompt (`canon.embedding.promptName`) must be `Active` and have
 *      `RequireSpecificModels === true` so `AIEmbeddingRunner` never falls back to a local driver.
 *   2. The prompt must bind at least one active `MJ: AI Prompt Models` row, and credentials must be
 *      available for that exact model (checked without network calls via `AIEmbeddingRunner.PreviewModelSelection`).
 *   3. The configured `MJ: Vector Indexes` row (`canon.embedding.vectorIndexId`, or the active default
 *      AI Configuration's `ContentPipeline.DefaultVectorIndexID` ONLY when its `EmbeddingModelID`
 *      matches) must exist, match `modelID`, and resolve to a writable (`!IsReadOnly`) `VectorDBBase`.
 */
export class CanonEmbeddingConfigResolver {
    public static async Resolve(
        contextUser: UserInfo,
        provider: IMetadataProvider,
        configOverrides?: Readonly<StageContext['Configuration']>,
    ): Promise<CanonEmbeddingConfigResult> {
        const settings = await ReadCanonVectorSettings(contextUser, provider, configOverrides);

        const aiEngine = AIEngine.Instance;
        try {
            await aiEngine.Config(false, contextUser, provider);
        } catch (err) {
            const detail = err instanceof Error ? err.message : String(err);
            return failConfig(
                'AI_ENGINE_UNAVAILABLE',
                'Canon semantic matching cannot run because AI metadata could not be loaded. Contact your administrator.',
                `AIEngine.Config failed while resolving Canon embedding configuration: ${detail}`,
                settings,
            );
        }

        const promptTarget = settings.EmbeddingPromptName.trim().toLowerCase();
        const prompt = aiEngine.Prompts.find((p) => p.Name.trim().toLowerCase() === promptTarget);
        if (!prompt || prompt.Status !== 'Active') {
            return failConfig(
                'PROMPT_MISSING',
                `Canon semantic matching is not configured: active AI Prompt '${settings.EmbeddingPromptName}' was not found. Ask an administrator to configure Canon's embedding prompt.`,
                `Missing or inactive MJ: AI Prompts row '${settings.EmbeddingPromptName}' (setting '${CANON_VECTOR_SETTING_KEYS.EmbeddingPromptName}').`,
                settings,
            );
        }

        if (prompt.RequireSpecificModels !== true) {
            return failConfig(
                'PROMPT_NOT_STRICT',
                `Canon semantic matching is misconfigured: AI Prompt '${prompt.Name}' must enable RequireSpecificModels so it never falls back to another embedding model. Ask an administrator to update the prompt.`,
                `MJ: AI Prompts row '${prompt.Name}' (ID: ${prompt.ID}) has RequireSpecificModels=${String(prompt.RequireSpecificModels)}; must be true.`,
                settings,
            );
        }

        const promptModels = (
            aiEngine.PromptModelsByPromptID.get(NormalizeUUID(prompt.ID)) ??
            aiEngine.PromptModelsByPromptID.get(prompt.ID) ??
            aiEngine.PromptModels.filter((pm) => UUIDsEqual(pm.PromptID, prompt.ID))
        )
            .filter((pm) => pm.Status === 'Active')
            .sort((a, b) => (b.Priority ?? 0) - (a.Priority ?? 0));
        if (promptModels.length === 0) {
            return failConfig(
                'NO_PROMPT_MODEL',
                `Canon semantic matching is not configured: AI Prompt '${prompt.Name}' has no active embedding model binding. Ask an administrator to assign an embedding model.`,
                `No active MJ: AI Prompt Models rows found for prompt '${prompt.Name}' (ID: ${prompt.ID}).`,
                settings,
            );
        }

        const primaryModelID = promptModels[0].ModelID;
        const preview = previewEmbeddingCandidates(prompt, provider);
        const matchedCredentialed = preview.find((c) => UUIDsEqual(c.ModelID, primaryModelID) && c.HasCredentials);
        if (!matchedCredentialed) {
            const modelRow = aiEngine.Models.find((m) => UUIDsEqual(m.ID, primaryModelID));
            const modelLabel = modelRow?.Name ?? primaryModelID;
            return failConfig(
                'NO_CREDENTIALS',
                `Canon semantic matching cannot run: credentials are not configured for Canon's embedding model ('${modelLabel}'). Ask an administrator to add credentials for this model.`,
                `No credentials available for embedding model '${modelLabel}' (ModelID: ${primaryModelID}) bound to prompt '${prompt.Name}'.`,
                settings,
            );
        }

        const indexResolution = await resolveCanonVectorIndex(settings, primaryModelID, contextUser, provider);
        if (indexResolution.Ok === false) {
            return indexResolution as CanonEmbeddingConfigFailure;
        }
        const vectorIndex = (indexResolution as { Ok: true; VectorIndex: MJVectorIndexEntity }).VectorIndex;

        const vectorDatabase = await loadVectorDatabase(vectorIndex.VectorDatabaseID, contextUser, provider);
        if (!vectorDatabase || !vectorDatabase.ClassKey) {
            return failConfig(
                'VECTOR_DB_NOT_FOUND',
                `Canon semantic matching is misconfigured: the vector database for index '${vectorIndex.Name}' was not found. Ask an administrator to check Knowledge Hub Vector Databases.`,
                `MJ: Vector Databases row '${vectorIndex.VectorDatabaseID}' referenced by index '${vectorIndex.Name}' (${vectorIndex.ID}) was not found or has no ClassKey.`,
                settings,
            );
        }

        const infra = new ContentVectorInfrastructure(provider, contextUser);
        let vectorDB: VectorDBBase;
        try {
            vectorDB = await infra.CreateVectorDB(vectorDatabase);
        } catch (err) {
            const detail = err instanceof Error ? err.message : String(err);
            return failConfig(
                'VECTOR_DB_INIT_FAILED',
                `Canon semantic matching cannot connect to vector database '${vectorDatabase.Name}': ${detail}`,
                `CreateVectorDB failed for '${vectorDatabase.Name}' (${vectorDatabase.ClassKey}): ${detail}`,
                settings,
            );
        }

        if (vectorDB.IsReadOnly) {
            return failConfig(
                'VECTOR_DB_READ_ONLY',
                `Canon semantic matching requires a writable vector index, but '${vectorIndex.Name}' uses read-only vector database '${vectorDatabase.Name}'. Ask an administrator to point '${CANON_VECTOR_SETTING_KEYS.VectorIndexID}' at a writable vector index.`,
                `Vector index '${vectorIndex.Name}' (${vectorIndex.ID}) is backed by read-only VectorDB '${vectorDatabase.ClassKey}'.`,
                settings,
            );
        }

        const indexName = aiEngine.GetProviderIndexName(vectorIndex);
        return {
            Ok: true,
            Prompt: prompt,
            ModelID: primaryModelID,
            Dimensions: vectorIndex.Dimensions ?? undefined,
            VectorIndex: vectorIndex,
            VectorDatabase: vectorDatabase,
            VectorDB: vectorDB,
            IndexName: indexName,
            ProviderConfig: ParseProviderConfig(vectorIndex.ProviderConfig),
            Settings: settings,
        };
    }
}

/** Input to {@link NotifyAdminsCanonEmbeddingUnconfigured}. */
export interface AdminCanonEmbeddingNoticeParams {
    readonly Failure: CanonEmbeddingConfigFailure;
    readonly GraphID: string | null;
    readonly ContextUser: UserInfo;
    readonly Provider: IMetadataProvider;
}

/** Result of attempting to send throttled admin notifications. */
export interface AdminCanonEmbeddingNoticeResult {
    readonly NotifiedUserIDs: string[];
    readonly Throttled: boolean;
}

/**
 * Notifies active Administrator users through MJ's `NotificationEngine` when Canon's embedding
 * configuration is missing or invalid (D64).
 *
 * Throttled per `(failure.Code, graphID)` by `adminNoticeCooldownMinutes` both in-process and
 * against recent unread `MJ: User Notifications` rows so multi-item batches never create alert
 * storms. Notification failures are logged and never mask the caller's primary stop.
 */
export async function NotifyAdminsCanonEmbeddingUnconfigured(
    params: AdminCanonEmbeddingNoticeParams,
): Promise<AdminCanonEmbeddingNoticeResult> {
    const { Failure: failure, GraphID: graphID, ContextUser: contextUser, Provider: provider } = params;
    const cooldownMs = Math.max(0, failure.Settings.AdminNoticeCooldownMinutes) * 60_000;
    const throttleKey = `${failure.Code}::${graphID ? NormalizeUUID(graphID) : 'global'}`;
    const now = Date.now();
    const throttleMap = getAdminNoticeThrottleMap();

    const lastSent = throttleMap.get(throttleKey);
    if (cooldownMs > 0 && lastSent !== undefined && now - lastSent < cooldownMs) {
        return { NotifiedUserIDs: [], Throttled: true };
    }

    try {
        const adminUserIDs = await resolveAdministratorUserIDs(contextUser, provider);
        if (adminUserIDs.length === 0) {
            return { NotifiedUserIDs: [], Throttled: false };
        }

        const recentlyNotified = cooldownMs > 0
            ? await findUsersWithRecentUnreadNotice(adminUserIDs, graphID, now - cooldownMs, contextUser, provider)
            : new UUIDSet();

        const recipients = adminUserIDs.filter((id) => !recentlyNotified.Has(id));
        if (recipients.length === 0) {
            throttleMap.set(throttleKey, now);
            return { NotifiedUserIDs: [], Throttled: true };
        }

        await NotificationEngine.Instance.Config(false, contextUser, provider);
        const notified: string[] = [];
        for (const userId of recipients) {
            const sendResult = await NotificationEngine.Instance.SendNotification(
                {
                    userId,
                    typeNameOrId: CANON_EMBEDDING_NOTIFICATION_TYPE_NAME,
                    title: 'Canon Embedding Configuration Required',
                    message: `${failure.UserMessage}\n\nDetails: ${failure.AdminDetail}`,
                    ...(graphID ? { resourceRecordId: graphID } : {}),
                },
                contextUser,
            );
            if (sendResult.success) {
                notified.push(userId);
            } else {
                LogError(
                    `NotifyAdminsCanonEmbeddingUnconfigured: failed for user '${userId}': ${(sendResult.errors ?? []).join('; ')}`,
                );
            }
        }
        throttleMap.set(throttleKey, now);
        if (notified.length > 0) {
            LogStatus(
                `[CanonEmbeddingConfig] Sent '${CANON_EMBEDDING_NOTIFICATION_TYPE_NAME}' notice to ${notified.length} administrator(s) for ${failure.Code}.`,
            );
        }
        return { NotifiedUserIDs: notified, Throttled: false };
    } catch (err) {
        LogError(
            `NotifyAdminsCanonEmbeddingUnconfigured failed (primary stop unaffected): ${err instanceof Error ? err.message : String(err)}`,
        );
        return { NotifiedUserIDs: [], Throttled: false };
    }
}

/** Clears the in-process admin notice throttle map (intended strictly for unit tests). */
export function ResetCanonAdminNoticeThrottleForTests(): void {
    getAdminNoticeThrottleMap().clear();
}

/**
 * Single isolated rejected-concept check (D68, Findings 167 & 178).
 *
 * ALWAYS validates `graphID` and every concept ID as UUIDs, requires a `RunView`-capable provider,
 * and queries `MJ: Graph Concepts` (`GraphID = '...' AND Status = 'Rejected' AND ID IN (...)`) as
 * the authoritative DB source of truth. Never silently falls back to an empty set or in-memory
 * status when `RunView` is unavailable, and NEVER treats `'Deprecated'` as rejected. Throws on
 * invalid UUIDs, missing `RunView`, or DB read failure (fail closed).
 */
export async function LoadRejectedConceptIDs(
    graphID: string,
    conceptIDs: readonly string[],
    provider: IMetadataProvider,
    contextUser: UserInfo,
): Promise<UUIDSet> {
    const trimmedGraphID = graphID?.trim() ?? '';
    if (!trimmedGraphID || !IsValidUUID(trimmedGraphID)) {
        const msg = `LoadRejectedConceptIDs: invalid GraphID '${graphID}' (expected UUID)`;
        LogError(msg);
        throw new Error(msg);
    }

    const rejected = new UUIDSet();
    const requestedIDs: string[] = [];
    const requestedSet = new UUIDSet();
    for (const id of conceptIDs) {
        const trimmed = id?.trim();
        if (!trimmed) {
            continue;
        }
        if (!IsValidUUID(trimmed)) {
            const msg = `LoadRejectedConceptIDs: invalid concept ID '${id}' (expected UUID)`;
            LogError(msg);
            throw new Error(msg);
        }
        if (requestedSet.Has(trimmed)) {
            continue;
        }
        requestedSet.Add(trimmed);
        requestedIDs.push(trimmed);
    }

    if (!hasRunViewProvider(provider)) {
        const msg = `LoadRejectedConceptIDs: provider has no RunView for GraphID '${graphID}'`;
        LogError(msg);
        throw new Error(msg);
    }

    if (requestedIDs.length === 0) {
        return rejected;
    }

    const rv = RunView.FromMetadataProvider(provider);
    const baseFilter = WhereEqual({ GraphID: trimmedGraphID, Status: 'Rejected' });

    for (let i = 0; i < requestedIDs.length; i += REJECTED_CONCEPT_LOOKUP_BATCH_SIZE) {
        const batch = requestedIDs.slice(i, i + REJECTED_CONCEPT_LOOKUP_BATCH_SIZE);
        const res = await rv.RunView<Pick<MJGraphConceptEntity, 'ID'>>(
            {
                EntityName: 'MJ: Graph Concepts',
                Fields: ['ID'],
                ExtraFilter: `${baseFilter} AND (${WhereAnyOf('ID', batch)})`,
                MaxRows: batch.length,
                ResultType: 'simple',
                BypassCache: true,
            },
            contextUser,
        );
        if (!res.Success) {
            const msg = `LoadRejectedConceptIDs: failed querying MJ: Graph Concepts for GraphID '${graphID}': ${res.ErrorMessage}`;
            LogError(msg);
            throw new Error(msg);
        }
        for (const row of res.Results ?? []) {
            if (row.ID) {
                rejected.Add(row.ID);
            }
        }
    }

    return rejected;
}

/** Rejected concept matched by name or synonym via {@link LookupRejectedConceptsByNameOrSynonym} (D68). */
export interface RejectedConceptNameMatch {
    readonly ConceptID: string;
    readonly Name: string;
    readonly Synonyms: readonly string[];
    readonly Status: MJGraphConceptEntity['Status'];
}

/** Normalizes a rejected-concept name/synonym lookup key by trimming leading/trailing ASCII whitespace (` `, `\t`, `\r`, `\n`) ONLY and lowercasing, matching SQL Server `TRIM` and PostgreSQL `BTRIM` identically (Finding 188). */
export function NormalizeRejectedConceptLookupKey(value: string): string {
    let start = 0;
    let end = value.length;
    while (start < end && isAsciiWhitespaceCode(value.charCodeAt(start))) start++;
    while (end > start && isAsciiWhitespaceCode(value.charCodeAt(end - 1))) end--;
    return value.slice(start, end).toLowerCase();
}
function isAsciiWhitespaceCode(code: number): boolean { return code === 32 || code === 9 || code === 10 || code === 13; }

/**
 * Targeted batched lookup of `Status = 'Rejected'` concepts in `graphID` whose `Name` OR any entry
 * in its `Synonyms` JSON array matches any entry in `candidateTerms` case-insensitively (D68, D38,
 * Findings 171, 178, 180, 188). Never scans the full graph and never applies an arbitrary row cap that
 * could drop matches; verifies exact case-insensitive equality via {@link NormalizeRejectedConceptLookupKey}
 * so SQL `LIKE` cannot over-block and whitespace trimming is identical across JS, SQL Server, and PostgreSQL.
 * Throws on invalid `graphID`, missing `RunView`, or DB read failure (fail closed).
 */
export async function LookupRejectedConceptsByNameOrSynonym(
    graphID: string,
    candidateTerms: readonly string[],
    provider: IMetadataProvider,
    contextUser: UserInfo,
): Promise<RejectedConceptNameMatch[]> {
    const trimmedGraphID = graphID?.trim() ?? '';
    if (!trimmedGraphID || !IsValidUUID(trimmedGraphID)) {
        const msg = `LookupRejectedConceptsByNameOrSynonym: invalid GraphID '${graphID}' (expected UUID)`;
        LogError(msg);
        throw new Error(msg);
    }
    if (!hasRunViewProvider(provider)) {
        const msg = `LookupRejectedConceptsByNameOrSynonym: provider has no RunView for GraphID '${graphID}'`;
        LogError(msg);
        throw new Error(msg);
    }
    const wanted = new Set(candidateTerms.map((n) => NormalizeRejectedConceptLookupKey(n)).filter((n) => n.length > 0));
    if (wanted.size === 0) {
        return [];
    }
    const rv = RunView.FromMetadataProvider(provider);
    const isPostgres = (provider as { PlatformKey?: string }).PlatformKey === 'postgresql';
    // Finding 197: SQL Server `TRIM(chars FROM [Name])` requires compatibility level 140+ (SQL Server 2017+);
    // fails closed if a database is pinned below compat 140. Preserves internal tabs/newlines while stripping outer whitespace.
    const nameCol = isPostgres
        ? 'LOWER(BTRIM("Name", E\' \\t\\r\\n\'))'
        : "LOWER(TRIM(CHAR(9) + CHAR(10) + CHAR(13) + ' ' FROM [Name]))";
    const synonymsCol = isPostgres ? 'LOWER("Synonyms")' : 'LOWER([Synonyms])';
    const baseFilter = WhereEqual({ GraphID: trimmedGraphID, Status: 'Rejected' });
    const uniqueTerms = [...wanted];

    const matches: RejectedConceptNameMatch[] = [];
    const seen = new UUIDSet();

    for (let i = 0; i < uniqueTerms.length; i += REJECTED_CONCEPT_LOOKUP_BATCH_SIZE) {
        const batch = uniqueTerms.slice(i, i + REJECTED_CONCEPT_LOOKUP_BATCH_SIZE);
        const nameInClause = `${nameCol} IN (${batch.map((t) => `'${EscapeSQLString(t)}'`).join(', ')})`;
        const synonymLikeClauses = batch.map(
            (t) => `${synonymsCol} LIKE '%${EscapeSQLString(buildJsonSubstringLikePattern(t, isPostgres))}%'`,
        );
        const res = await rv.RunView<Pick<MJGraphConceptEntity, 'ID' | 'Name' | 'Synonyms' | 'Status'>>(
            {
                EntityName: 'MJ: Graph Concepts',
                Fields: ['ID', 'Name', 'Synonyms', 'Status'],
                ExtraFilter: `${baseFilter} AND (${nameInClause} OR ${synonymLikeClauses.join(' OR ')})`,
                ResultType: 'simple',
                BypassCache: true,
            },
            contextUser,
        );
        if (!res.Success) {
            const msg = `LookupRejectedConceptsByNameOrSynonym: failed querying MJ: Graph Concepts for GraphID '${graphID}': ${res.ErrorMessage}`;
            LogError(msg);
            throw new Error(msg);
        }

        for (const row of res.Results ?? []) {
            if (!row.ID || seen.Has(row.ID)) {
                continue;
            }
            const synonyms = parseRejectedSynonyms(row.Synonyms);
            const nameMatched = typeof row.Name === 'string' && wanted.has(NormalizeRejectedConceptLookupKey(row.Name));
            const synonymMatched = synonyms.some((syn) => wanted.has(NormalizeRejectedConceptLookupKey(syn)));
            if (nameMatched || synonymMatched) {
                seen.Add(row.ID);
                matches.push({
                    ConceptID: row.ID,
                    Name: row.Name,
                    Synonyms: synonyms,
                    Status: row.Status,
                });
            }
        }
    }
    return matches;
}

/** Escapes a lowercased term's JSON-encoded body (without outer quotes, so whitespace-padded JSON strings match) as a SQL `LIKE` pattern safe for SQL Server (`[`, `%`, `_`) and PostgreSQL (`\`, `%`, `_`). */
function buildJsonSubstringLikePattern(lowerTerm: string, isPostgres: boolean): string {
    const jsonBody = JSON.stringify(lowerTerm).slice(1, -1);
    if (isPostgres) {
        return jsonBody.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
    }
    return jsonBody.replace(/\[/g, '[[]').replace(/%/g, '[%]').replace(/_/g, '[_]');
}

function hasRunViewProvider(provider: IMetadataProvider | null | undefined): boolean {
    return typeof (provider as { RunView?: unknown } | null | undefined)?.RunView === 'function';
}

function parseRejectedSynonyms(raw: string | null | undefined): string[] {
    if (!raw || raw.trim().length === 0) {
        return [];
    }
    const parsed = SafeJSONParse<unknown>(raw);
    if (!Array.isArray(parsed)) {
        return [];
    }
    return parsed.filter((s): s is string => typeof s === 'string').map((s) => s.trim()).filter((s) => s.length > 0);
}

// ─── Private Helpers ──────────────────────────────────────────────────────────

function failConfig(
    code: CanonEmbeddingConfigErrorCode,
    userMessage: string,
    adminDetail: string,
    settings: CanonVectorSettings,
): CanonEmbeddingConfigFailure {
    return { Ok: false, Code: code, UserMessage: userMessage, AdminDetail: adminDetail, Settings: settings };
}

function resolveKnowledgeHubApplicationID(provider: IMetadataProvider): string | undefined {
    const apps = provider.Applications ?? [];
    const target = CANON_KNOWLEDGE_HUB_APP_NAME.toLowerCase();
    return apps.find((a) => a.Name?.trim().toLowerCase() === target)?.ID;
}

function parseFiniteNumber(value: unknown): number | null {
    if (typeof value === 'number' && Number.isFinite(value)) {
        return value;
    }
    if (typeof value === 'string' && value.trim().length > 0) {
        const parsed = Number(value.trim());
        return Number.isFinite(parsed) ? parsed : null;
    }
    return null;
}

function previewEmbeddingCandidates(
    prompt: MJAIPromptEntityExtended,
    provider: IMetadataProvider,
): Array<{ ModelID: string; HasCredentials: boolean }> {
    try {
        const runner = new AIEmbeddingRunner();
        runner.Provider = provider;
        return runner.PreviewModelSelection(prompt);
    } catch (err) {
        LogError(
            `CanonEmbeddingConfig: PreviewModelSelection failed for prompt '${prompt.Name}': ` +
                `${err instanceof Error ? err.message : String(err)}`,
        );
        return [];
    }
}

async function resolveCanonVectorIndex(
    settings: CanonVectorSettings,
    modelID: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<{ Ok: true; VectorIndex: MJVectorIndexEntity } | CanonEmbeddingConfigFailure> {
    const explicitIndexID = settings.VectorIndexID.trim();
    const configuredIndexID = explicitIndexID || readDefaultVectorIndexParamFromAIConfig();
    if (!configuredIndexID) {
        return failConfig(
            'VECTOR_INDEX_UNCONFIGURED',
            `Canon semantic matching is not configured: no writable vector index is assigned. Ask an administrator to set '${CANON_VECTOR_SETTING_KEYS.VectorIndexID}' in Knowledge Hub Application Settings.`,
            `Both '${CANON_VECTOR_SETTING_KEYS.VectorIndexID}' and default AI Configuration parameter 'ContentPipeline.DefaultVectorIndexID' are empty.`,
            settings,
        );
    }

    const vectorIndex = await loadVectorIndex(configuredIndexID, contextUser, provider);
    if (!vectorIndex) {
        return failConfig(
            'VECTOR_INDEX_NOT_FOUND',
            `Canon semantic matching is misconfigured: vector index '${configuredIndexID}' was not found. Ask an administrator to update '${CANON_VECTOR_SETTING_KEYS.VectorIndexID}'.`,
            `MJ: Vector Indexes row '${configuredIndexID}' could not be loaded.`,
            settings,
        );
    }

    if (!UUIDsEqual(vectorIndex.EmbeddingModelID, modelID)) {
        // When falling back to ContentPipeline.DefaultVectorIndexID (explicit setting empty), treat
        // a mismatched default index as unconfigured rather than silently crossing spaces.
        const code: CanonEmbeddingConfigErrorCode = explicitIndexID ? 'VECTOR_INDEX_MODEL_MISMATCH' : 'VECTOR_INDEX_UNCONFIGURED';
        return failConfig(
            code,
            `Canon semantic matching cannot run: vector index '${vectorIndex.Name}' uses a different embedding model than Canon's embedding prompt ('${settings.EmbeddingPromptName}'). Ask an administrator to align '${CANON_VECTOR_SETTING_KEYS.VectorIndexID}' with Canon's embedding model.`,
            `Vector index '${vectorIndex.Name}' (${vectorIndex.ID}) has EmbeddingModelID='${vectorIndex.EmbeddingModelID}', which does not match prompt model '${modelID}'.`,
            settings,
        );
    }

    return { Ok: true, VectorIndex: vectorIndex };
}

function readDefaultVectorIndexParamFromAIConfig(): string | null {
    const configs = AIEngine.Instance.Configurations ?? [];
    const activeDefaults = configs.filter((c) => Boolean(c.IsDefault) && (c.Status ?? 'Active') === 'Active');
    if (activeDefaults.length !== 1) {
        return null;
    }
    const defaultConfigID = activeDefaults[0].ID;
    const params = AIEngine.Instance.ConfigurationParams ?? [];
    const match = params.find(
        (p) => UUIDsEqual(p.ConfigurationID, defaultConfigID) && p.Name?.trim().toLowerCase() === DEFAULT_VECTOR_INDEX_CONFIG_PARAM,
    );
    const value = match?.Value?.trim();
    return value && value.length > 0 ? value : null;
}

async function loadVectorIndex(
    indexID: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<MJVectorIndexEntity | undefined> {
    const cached = (AIEngine.Instance.VectorIndexes ?? []).find((idx) => UUIDsEqual(idx.ID, indexID));
    if (cached) {
        return cached;
    }
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<MJVectorIndexEntity>(
        { EntityName: 'MJ: Vector Indexes', ExtraFilter: WhereEqual({ ID: indexID }), ResultType: 'entity_object', MaxRows: 1 },
        contextUser,
    );
    if (!res.Success) {
        const msg = `CanonEmbeddingConfig: failed to read MJ: Vector Indexes for ID '${indexID}': ${res.ErrorMessage}`;
        LogError(msg);
        throw new Error(msg);
    }
    return res.Results?.[0];
}

async function loadVectorDatabase(
    databaseID: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<MJVectorDatabaseEntity | undefined> {
    const cached = (AIEngine.Instance.VectorDatabases ?? []).find((db) => UUIDsEqual(db.ID, databaseID));
    if (cached) {
        return cached;
    }
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<MJVectorDatabaseEntity>(
        { EntityName: 'MJ: Vector Databases', ExtraFilter: WhereEqual({ ID: databaseID }), ResultType: 'entity_object', MaxRows: 1 },
        contextUser,
    );
    if (!res.Success) {
        const msg = `CanonEmbeddingConfig: failed to read MJ: Vector Databases for ID '${databaseID}': ${res.ErrorMessage}`;
        LogError(msg);
        throw new Error(msg);
    }
    return res.Results?.[0];
}

function getAdminNoticeThrottleMap(): Map<string, number> {
    const g = GetGlobalObjectStore();
    if (!(g[ADMIN_NOTICE_THROTTLE_STORE_KEY] instanceof Map)) {
        g[ADMIN_NOTICE_THROTTLE_STORE_KEY] = new Map<string, number>();
    }
    return g[ADMIN_NOTICE_THROTTLE_STORE_KEY] as Map<string, number>;
}

async function resolveAdministratorUserIDs(contextUser: UserInfo, provider: IMetadataProvider): Promise<string[]> {
    const rv = RunView.FromMetadataProvider(provider);
    const seen = new UUIDSet();
    const activeAdmins: string[] = [];

    // 1. Active MJ Owner users (built-in administrator user type across all MJ installs).
    const ownerRes = await rv.RunView<Pick<MJUserEntity, 'ID' | 'IsActive'>>(
        { EntityName: 'MJ: Users', Fields: ['ID', 'IsActive'], ExtraFilter: WhereEqual({ Type: 'Owner' }), ResultType: 'simple', IgnoreMaxRows: true },
        contextUser,
    );
    if (!ownerRes.Success) {
        const msg = `resolveAdministratorUserIDs: failed reading Owner MJ: Users: ${ownerRes.ErrorMessage}`;
        LogError(msg);
        throw new Error(msg);
    }
    for (const u of ownerRes.Results ?? []) {
        if (u.IsActive && !seen.Has(u.ID)) {
            seen.Add(u.ID);
            activeAdmins.push(u.ID);
        }
    }

    // 2. Active users assigned to Administrator or Developer roles.
    const roleRes = await rv.RunView<Pick<MJRoleEntity, 'ID'>>(
        { EntityName: 'MJ: Roles', Fields: ['ID'], ExtraFilter: WhereAnyOf('Name', ['Administrator', 'Developer']), ResultType: 'simple', IgnoreMaxRows: true },
        contextUser,
    );
    if (!roleRes.Success) {
        const msg = `resolveAdministratorUserIDs: failed reading MJ: Roles: ${roleRes.ErrorMessage}`;
        LogError(msg);
        throw new Error(msg);
    }
    const adminRoleIDs = [...new UUIDSet((roleRes.Results ?? []).map((r) => r.ID).filter(Boolean))];
    if (adminRoleIDs.length > 0) {
        const userRoleRes = await rv.RunView<Pick<MJUserRoleEntity, 'UserID'>>(
            { EntityName: 'MJ: User Roles', Fields: ['UserID'], ExtraFilter: WhereAnyOf('RoleID', adminRoleIDs), ResultType: 'simple', IgnoreMaxRows: true },
            contextUser,
        );
        if (!userRoleRes.Success) {
            const msg = `resolveAdministratorUserIDs: failed reading MJ: User Roles: ${userRoleRes.ErrorMessage}`;
            LogError(msg);
            throw new Error(msg);
        }
        const roleUserIDs = [...new UUIDSet((userRoleRes.Results ?? []).map((r) => r.UserID).filter(Boolean))];
        if (roleUserIDs.length > 0) {
            const usersRes = await rv.RunView<Pick<MJUserEntity, 'ID' | 'IsActive'>>(
                { EntityName: 'MJ: Users', Fields: ['ID', 'IsActive'], ExtraFilter: WhereAnyOf('ID', roleUserIDs), ResultType: 'simple', IgnoreMaxRows: true },
                contextUser,
            );
            if (!usersRes.Success) {
                const msg = `resolveAdministratorUserIDs: failed reading MJ: Users: ${usersRes.ErrorMessage}`;
                LogError(msg);
                throw new Error(msg);
            }
            for (const u of usersRes.Results ?? []) {
                if (u.IsActive && !seen.Has(u.ID)) {
                    seen.Add(u.ID);
                    activeAdmins.push(u.ID);
                }
            }
        }
    }
    if (activeAdmins.length > 0) {
        return activeAdmins;
    }
    return contextUser.ID ? [contextUser.ID] : [];
}

async function findUsersWithRecentUnreadNotice(
    userIDs: readonly string[],
    graphID: string | null,
    windowStartEpochMs: number,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<UUIDSet> {
    const notified = new UUIDSet();
    if (userIDs.length === 0) {
        return notified;
    }
    const rv = RunView.FromMetadataProvider(provider);
    const clauses = [
        WhereEqual({ Unread: 1, NotificationType: CANON_EMBEDDING_NOTIFICATION_TYPE_NAME }),
        `(${WhereAnyOf('UserID', userIDs)})`,
    ];
    if (graphID) {
        clauses.push(WhereEqual({ ResourceRecordID: graphID }));
    }
    const res = await rv.RunView<Pick<MJUserNotificationEntity, 'UserID' | '__mj_CreatedAt'>>(
        {
            EntityName: 'MJ: User Notifications',
            Fields: ['UserID', '__mj_CreatedAt'],
            ExtraFilter: clauses.join(' AND '),
            ResultType: 'simple',
            IgnoreMaxRows: true,
        },
        contextUser,
    );
    if (!res.Success) {
        const msg = `findUsersWithRecentUnreadNotice: failed reading MJ: User Notifications: ${res.ErrorMessage}`;
        LogError(msg);
        throw new Error(msg);
    }
    for (const row of res.Results ?? []) {
        const createdMs = row.__mj_CreatedAt instanceof Date ? row.__mj_CreatedAt.getTime() : Date.parse(String(row.__mj_CreatedAt));
        if (!Number.isNaN(createdMs) && createdMs >= windowStartEpochMs) {
            notified.Add(row.UserID);
        }
    }
    return notified;
}

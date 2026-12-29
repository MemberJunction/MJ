/**
 * @fileoverview Single host feature flag and configurable limits for {@link CanonContextResolver}
 * (Wave 4 Review 5, Findings 485 & 487 / D38).
 *
 * Reads settings scoped to the `Knowledge Hub` application from {@link ApplicationSettingEngine}
 * with an environment-variable override (`MJ_CANON_CONTEXT_RESOLVER_ENABLED`), defaulting to
 * `Enabled: false` across all three routes (`AgentRunSetupHelper`, `PipelineExecutor`, and
 * `GetGraphContextAction`).
 *
 * @module @memberjunction/ai-agents
 */

import { BaseEngine, LogError, LogWarning, RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import {
    ApplicationSettingEngine,
    FormatGraphNodeKey,
    GraphEngine,
    type GraphNodeRef,
    type GraphSubgraph,
    type MJGraphEntity,
} from '@memberjunction/core-entities';
import { CleanAndParseJSON, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import { IsEngineBoundToProvider } from '../learning/CanonLearningPromptUtils';
import type { CanonContextBudgetStats } from './canon-context-resolver.types';
import {
    DEFAULT_RANDOM_HOLDOUT_ENABLED,
    DEFAULT_RANDOM_HOLDOUT_RATE,
    MAX_CONFIG_RANDOM_HOLDOUT_RATE,
    ValidateConfigRandomHoldoutRate,
} from './CanonRandomHoldout';

const KNOWLEDGE_HUB_APP_NAME = 'Knowledge Hub';
const APPLICATION_SETTINGS_ENTITY = 'MJ: Application Settings';

/** Minimum allowed character window when scanning questions for visible `MJ: Entities` seeds. */
export const MIN_ENTITY_MATCH_QUESTION_LENGTH = 100; // Ensures short prompts retain enough tokens for entity-name scanning
/** Upper bound on entity-seed question scan length to prevent unbounded regex work on giant pastes. */
export const MAX_ENTITY_MATCH_QUESTION_LENGTH_LIMIT = 20_000; // Caps per-request entity-seed regex scan work
/** Default character window scanned for visible `MJ: Entities` seeds before recording a budget cap hit. */
export const DEFAULT_MAX_ENTITY_MATCH_QUESTION_LENGTH = 2_000; // Covers typical multi-paragraph questions while capping scan cost

/** Clamps an optional entity-match question length to `[100, 20000]` with fallback `2000`. */
export function ClampEntityMatchQuestionLength(
    value: number | undefined,
    fallback: number = DEFAULT_MAX_ENTITY_MATCH_QUESTION_LENGTH,
): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        return fallback;
    }
    return Math.max(
        MIN_ENTITY_MATCH_QUESTION_LENGTH,
        Math.min(MAX_ENTITY_MATCH_QUESTION_LENGTH_LIMIT, Math.floor(value)),
    );
}

/** Application setting names governing {@link CanonContextResolver} across all routes (Finding 485). */
export const CANON_CONTEXT_SETTING_KEYS = {
    Enabled: 'canon.contextResolver.enabled',
    MaxDepth: 'canon.contextResolver.maxDepth',
    MaxNodes: 'canon.contextResolver.maxNodes',
    MaxNotes: 'canon.contextResolver.maxNotes',
    MaxExamples: 'canon.contextResolver.maxExamples',
    MaxConversationMessages: 'canon.contextResolver.maxConversationMessages',
    MaxTerms: 'canon.contextResolver.maxTerms',
    PipelineDefaultMaxNodes: 'canon.contextResolver.pipelineDefaultMaxNodes',
    MaxTotalItems: 'canon.contextResolver.maxTotalItems',
    MaxTotalChars: 'canon.contextResolver.maxTotalChars',
    MaxEntityMatchQuestionLength: 'canon.contextResolver.maxEntityMatchQuestionLength',
    RandomHoldoutEnabled: 'canon.randomHoldout.enabled',
    RandomHoldoutRate: 'canon.randomHoldout.rate',
    /** Wave 6 / D46: show approved governing Policy concepts before an action runs (ships false). */
    GoverningPoliciesBeforeActionEnabled: 'canon.action.governingPoliciesEnabled',
    /** Wave 6 / Slice 6.3: offline dreaming cycles (smart ON by default with $0 no-op guards and hard $1.00 USD ceiling). */
    DreamingEnabled: 'canon.learning.dreamingEnabled',
    /** Wave 6 / Slice 6.3: hard USD cost cap per dreaming cycle (default $1.00). */
    MaxDreamCycleCostUSD: 'canon.learning.maxDreamCycleCostUSD',
    /** Slice 1: maximum candidate rows scanned per entity per dreaming cycle (default 40). */
    MaxDreamSampleScanRows: 'canon.learning.maxDreamSampleScanRows',
    /** Wave 6 / Slice 6.3: harness refinement Propose->Probe->Compose->Reflect loop (ships false). */
    HarnessRefinerEnabled: 'canon.learning.harnessRefinerEnabled',
    /** Slice 2: hard USD cost cap per harness refiner cycle (default $1.00). */
    MaxHarnessRefinerCostUSD: 'canon.learning.maxHarnessRefinerCostUSD',
    /** Slice 1: maximum inline memoryToolCalls executed per Loop turn (default 4). */
    MaxMemoryToolCallsPerTurn: 'canon.memoryTools.maxCallsPerTurn',
    /** Wave 7 / D47: include concept synonyms in rendered prompt text (default true until sponsor rules from scorecard). */
    IncludeSynonymsInPrompt: 'canon.contextResolver.includeSynonymsInPrompt',
    /** Wave 7 / D36: retrospective usage-driven Canon proposals (ships false). */
    RetrospectiveProposalsEnabled: 'canon.retrospective.enabled',
} as const satisfies Record<keyof CanonContextConfig, string>;

/** Resolved host configuration for {@link CanonContextResolver} and its callers. */
export interface CanonContextConfig {
    readonly Enabled: boolean;
    readonly MaxDepth: number;
    readonly MaxNodes: number;
    readonly MaxNotes: number;
    readonly MaxExamples: number;
    readonly MaxConversationMessages: number;
    readonly MaxTerms: number;
    readonly PipelineDefaultMaxNodes: number;
    readonly MaxTotalItems: number;
    readonly MaxTotalChars: number;
    readonly MaxEntityMatchQuestionLength: number;
    /** D34 per-decision-class random holdout switch (ships `false` by default). */
    readonly RandomHoldoutEnabled: boolean;
    /** D34 random holdout sampling probability in `[0, 1]` (default `0.0`, no silent 0.5 cap; Finding 597 / D38). */
    readonly RandomHoldoutRate: number;
    /** Wave 6 / D46: show approved governing Policy concepts before an action runs (ships `false`). */
    readonly GoverningPoliciesBeforeActionEnabled: boolean;
    /** Wave 6 / Slice 6.3: offline dreaming learning cycles (smart ON by default with $0 no-op guards). */
    readonly DreamingEnabled: boolean;
    /** Wave 6 / Slice 6.3: hard per-cycle USD cap for dreaming (default `1.0`). */
    readonly MaxDreamCycleCostUSD: number;
    /** Slice 1: maximum rows scanned per entity when dreaming samples from the database (default `40`). */
    readonly MaxDreamSampleScanRows: number;
    /** Wave 6 / Slice 6.3: harness refiner loop (ships `false`). */
    readonly HarnessRefinerEnabled: boolean;
    /** Slice 2: hard per-cycle USD cap for harness refiner (default `1.0`). */
    readonly MaxHarnessRefinerCostUSD: number;
    /** Slice 1: maximum inline `memoryToolCalls` executed per turn (default `4`). */
    readonly MaxMemoryToolCallsPerTurn: number;
    /** Wave 7 / D47: write concept synonyms into rendered prompt text (default `true`; retrieval always uses synonyms). */
    readonly IncludeSynonymsInPrompt: boolean;
    /** Wave 7 / D36: retrospective usage-driven proposal generator (ships `false`). */
    readonly RetrospectiveProposalsEnabled: boolean;
}

/** Safe defaults when no Knowledge Hub application setting or env override is configured. */
export const DEFAULT_CANON_CONTEXT_CONFIG: CanonContextConfig = {
    Enabled: false,
    MaxDepth: 2, // Two-hop neighborhood expansion bounds per-run graph traversal fan-out
    MaxNodes: 50, // Merged node cap across all expanded graphs before concept budgeting
    MaxNotes: 5, // Default agent note cap matching legacy AgentContextInjector
    MaxExamples: 3, // Default few-shot example cap matching legacy AgentContextInjector
    MaxConversationMessages: 5, // Recent conversation messages forwarded to pre-execution RAG
    MaxTerms: 8, // Bounds D44 per-term semantic search fan-out per question
    PipelineDefaultMaxNodes: 25, // Default node cap for pipeline `graphExpand` stages
    MaxTotalItems: 25, // Single run-level item ceiling across all Canon context sources (D9/D10)
    MaxTotalChars: 24_000, // Single run-level rendered character ceiling (D9/D10)
    MaxEntityMatchQuestionLength: DEFAULT_MAX_ENTITY_MATCH_QUESTION_LENGTH, // Bounds entity-seed scan length (100..20,000)
    RandomHoldoutEnabled: DEFAULT_RANDOM_HOLDOUT_ENABLED, // D34 random holdout ships OFF by default
    RandomHoldoutRate: DEFAULT_RANDOM_HOLDOUT_RATE, // Default 0.0 holdout probability in [0, 1]
    GoverningPoliciesBeforeActionEnabled: false, // D46 governing policies before action ships OFF by default
    DreamingEnabled: true, // Smart ON by default with $0 no-op guards (zero new runs/notes or <2 usable models) and $1.00 USD ceiling
    MaxDreamCycleCostUSD: 1.0, // Hard $1.00 USD per-cycle cap when dreaming is enabled
    MaxDreamSampleScanRows: 40, // Default per-entity scan row cap when sampling dreaming candidates
    HarnessRefinerEnabled: false, // Wave 6 / MJ 6213 harness refiner ships OFF by default
    MaxHarnessRefinerCostUSD: 1.0, // Hard $1.00 USD per-cycle cap when harness refiner is enabled
    MaxMemoryToolCallsPerTurn: 4, // Default per-turn cap on inline memoryToolCalls executed for an agent turn
    IncludeSynonymsInPrompt: true, // D47 default retains existing behavior until scorecard informs sponsor ruling
    RetrospectiveProposalsEnabled: false, // D36 retrospective proposals ship OFF by default
};

function findKnowledgeHubAppId(provider: IMetadataProvider | undefined): string | undefined {
    const apps = provider?.Applications ?? [];
    const match = apps.find((a) => a.Name?.trim().toLowerCase() === KNOWLEDGE_HUB_APP_NAME.toLowerCase());
    return match?.ID;
}

const warnedInvalidIntSettings = new Set<string>();

interface CanonSettingsReader {
    GetSetting(name: string, appId?: string): string | undefined;
}

function readIntSetting(
    engine: CanonSettingsReader,
    key: string,
    khAppId: string | undefined,
    fallback: number,
    min: number,
): number {
    const raw = engine.GetSetting(key, khAppId);
    if (typeof raw !== 'string' || raw.trim().length === 0) {
        return fallback;
    }
    const trimmed = raw.trim();
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < min) {
        // Finding 530: deduplicate invalid-setting warnings per (key, rawValue) pair so repeated runs do not spam logs.
        const warnKey = `${key}\0${trimmed}`;
        if (!warnedInvalidIntSettings.has(warnKey)) {
            warnedInvalidIntSettings.add(warnKey);
            LogWarning(
                `CanonContextConfig: invalid integer setting '${key}' = '${trimmed}' (expected integer >= ${min}); falling back to ${fallback}.`,
            );
        }
        return fallback;
    }
    return parsed;
}

function readNonNegativeFloatSetting(
    engine: CanonSettingsReader,
    key: string,
    khAppId: string | undefined,
    fallbackWhenAbsent: number,
    fallbackWhenMalformed: number = fallbackWhenAbsent,
): number {
    const raw = engine.GetSetting(key, khAppId);
    if (raw === undefined || raw === null) {
        return fallbackWhenAbsent;
    }
    const trimmed = typeof raw === 'string' ? raw.trim() : String(raw).trim();
    const parsed = trimmed.length > 0 ? Number(trimmed) : Number.NaN;
    if (trimmed.length === 0 || !Number.isFinite(parsed) || parsed < 0) {
        const warnKey = `${key}\0${trimmed}`;
        if (!warnedInvalidIntSettings.has(warnKey)) {
            warnedInvalidIntSettings.add(warnKey);
            LogWarning(
                `CanonContextConfig: invalid non-negative float setting '${key}' = '${trimmed}' (expected >= 0); failing safe to ${fallbackWhenMalformed}.`,
            );
        }
        return fallbackWhenMalformed;
    }
    return parsed;
}

function readStrictBooleanSetting(
    engine: CanonSettingsReader,
    key: string,
    khAppId: string | undefined,
    defaultWhenAbsent: boolean,
): boolean {
    const raw = engine.GetSetting(key, khAppId);
    if (typeof raw !== 'string' || raw.trim().length === 0) {
        return defaultWhenAbsent;
    }
    const normalized = raw.trim().toLowerCase();
    if (normalized === 'true' || normalized === '1' || normalized === 'yes') {
        return true;
    }
    if (normalized === 'false' || normalized === '0' || normalized === 'no' || normalized === 'off' || normalized === 'disabled') {
        return false;
    }
    const warnKey = `${key}\0${normalized}`;
    if (!warnedInvalidIntSettings.has(warnKey)) {
        warnedInvalidIntSettings.add(warnKey);
        LogWarning(
            `CanonContextConfig: invalid boolean setting '${key}' = '${raw.trim()}'; failing safe to false.`,
        );
    }
    return false;
}

interface ApplicationSettingProjection {
    readonly ApplicationID?: string | null;
    readonly Name?: string | null;
    readonly Value?: string | null;
}

async function loadDirectProviderSettingsReader(
    provider: IMetadataProvider,
    contextUser?: UserInfo,
): Promise<{
    readonly Reader: CanonSettingsReader;
    readonly KnowledgeHubAppId?: string;
    readonly LoadFailed: boolean;
}> {
    try {
        const rv = RunView.FromMetadataProvider(provider);
        const settingsRes = await rv.RunView<ApplicationSettingProjection>(
            {
                EntityName: APPLICATION_SETTINGS_ENTITY,
                Fields: ['ApplicationID', 'Name', 'Value'],
                IgnoreMaxRows: true,
                BypassCache: true,
                ResultType: 'simple',
            },
            contextUser,
        );
        if (!settingsRes.Success) {
            LogError(
                `CanonContextConfig: failed querying '${APPLICATION_SETTINGS_ENTITY}' on executing provider (failing safe on paid switches): ${settingsRes.ErrorMessage ?? 'unknown error'}`,
            );
            return { Reader: { GetSetting: () => undefined }, LoadFailed: true };
        }
        const rows = Array.isArray(settingsRes.Results) ? settingsRes.Results : [];
        let khAppId = findKnowledgeHubAppId(provider);
        if (!khAppId && provider.EntityByName?.('MJ: Applications')) {
            const appRes = await rv.RunView<{ ID?: string; Name?: string }>(
                {
                    EntityName: 'MJ: Applications',
                    Fields: ['ID', 'Name'],
                    ExtraFilter: `Name = '${KNOWLEDGE_HUB_APP_NAME}'`,
                    MaxRows: 1,
                    BypassCache: true,
                    ResultType: 'simple',
                },
                contextUser,
            );
            if (!appRes.Success) {
                // Astra R12-H11: Propagate an unsuccessful MJ: Applications lookup as a settings-load
                // failure so Knowledge Hub app-scoped paid switches (DreamingEnabled=false / cost cap=0)
                // can never be silently dropped back to paid defaults.
                LogError(
                    `CanonContextConfig: failed querying 'MJ: Applications' for '${KNOWLEDGE_HUB_APP_NAME}' on executing provider (failing safe on paid switches): ${appRes.ErrorMessage ?? 'unknown error'}`,
                );
                return { Reader: { GetSetting: () => undefined }, LoadFailed: true };
            }
            if (Array.isArray(appRes.Results) && appRes.Results.length > 0) {
                khAppId = appRes.Results[0].ID?.trim() || undefined;
            }
        }
        const reader: CanonSettingsReader = {
            GetSetting(name: string, appId?: string): string | undefined {
                const target = name.trim().toLowerCase();
                if (appId) {
                    const appMatch = rows.find(
                        (r) =>
                            (r.Name ?? '').trim().toLowerCase() === target &&
                            r.ApplicationID != null &&
                            UUIDsEqual(r.ApplicationID, appId),
                    );
                    if (typeof appMatch?.Value === 'string' && appMatch.Value.trim().length > 0) {
                        return appMatch.Value;
                    }
                }
                const globalMatch = rows.find(
                    (r) => (r.Name ?? '').trim().toLowerCase() === target && r.ApplicationID == null,
                );
                return typeof globalMatch?.Value === 'string' ? globalMatch.Value : undefined;
            },
        };
        return { Reader: reader, KnowledgeHubAppId: khAppId, LoadFailed: false };
    } catch (err: unknown) {
        const detail = err instanceof Error ? err.message : String(err);
        LogError(
            `CanonContextConfig: exception querying '${APPLICATION_SETTINGS_ENTITY}' on executing provider (failing safe on paid switches): ${detail}`,
        );
        return { Reader: { GetSetting: () => undefined }, LoadFailed: true };
    }
}

async function resolveSettingsReaderForProvider(
    provider: IMetadataProvider | undefined,
    contextUser?: UserInfo,
): Promise<{
    readonly Reader: CanonSettingsReader;
    readonly KnowledgeHubAppId?: string;
    readonly LoadFailed: boolean;
}> {
    if (!provider) {
        const singleton = ApplicationSettingEngine.Instance;
        if (singleton.Loaded === false) {
            LogError(
                'CanonContextConfig: global ApplicationSettingEngine is unloaded and no provider was supplied (failing safe on paid switches).',
            );
            return { Reader: singleton, LoadFailed: true };
        }
        return { Reader: singleton, LoadFailed: false };
    }

    if (!provider.EntityByName?.(APPLICATION_SETTINGS_ENTITY)) {
        LogError(
            `CanonContextConfig: supplied provider lacks '${APPLICATION_SETTINGS_ENTITY}' metadata (failing safe on paid switches).`,
        );
        const singleton = ApplicationSettingEngine.Instance;
        const providerConn = (provider as { readonly InstanceConnectionString?: string }).InstanceConnectionString;
        const canReadNonPaidFromUnboundStub =
            singleton && singleton.ProviderToUse == null && !providerConn;
        return {
            Reader: canReadNonPaidFromUnboundStub ? singleton : { GetSetting: () => undefined },
            LoadFailed: true,
        };
    }

    // Astra R11-H3 / Opus R11-H1: NEVER invoke inherited BaseEngine.GetProviderInstance on an
    // unloaded or cross-provider ApplicationSettingEngine singleton (BaseEngine.SetProvider aliases
    // Tenant A's singleton into Tenant B and mutates _provider). Only honor custom overrides/test spies
    // or a singleton positively verified to be bound to `provider`; otherwise query `provider` directly.
    const hasCustomLookup =
        typeof ApplicationSettingEngine.GetProviderInstance === 'function' &&
        ApplicationSettingEngine.GetProviderInstance !== BaseEngine.GetProviderInstance;
    if (hasCustomLookup) {
        try {
            const scoped = ApplicationSettingEngine.GetProviderInstance(
                provider,
                ApplicationSettingEngine,
            ) as ApplicationSettingEngine | undefined;
            const boundElsewhere =
                scoped?.ProviderToUse != null && !IsEngineBoundToProvider(scoped, provider);
            if (scoped && typeof scoped.GetSetting === 'function' && !boundElsewhere) {
                await scoped.Config(false, contextUser, provider);
                if (scoped.Loaded === false) {
                    LogError(
                        'CanonContextConfig: ApplicationSettingEngine remained unloaded after Config() (failing safe on paid switches).',
                    );
                    return { Reader: scoped, KnowledgeHubAppId: findKnowledgeHubAppId(provider), LoadFailed: true };
                }
                return { Reader: scoped, KnowledgeHubAppId: findKnowledgeHubAppId(provider), LoadFailed: false };
            }
            if (!scoped || typeof scoped.GetSetting !== 'function') {
                LogError(
                    'CanonContextConfig: provider-scoped ApplicationSettingEngine was unavailable (failing safe on paid switches).',
                );
                return { Reader: { GetSetting: () => undefined }, LoadFailed: true };
            }
        } catch (err: unknown) {
            const detail = err instanceof Error ? err.message : String(err);
            LogError(`CanonContextConfig: failed resolving provider-scoped ApplicationSettingEngine (failing safe): ${detail}`);
            return { Reader: { GetSetting: () => undefined }, LoadFailed: true };
        }
    } else {
        const singleton = ApplicationSettingEngine.Instance;
        if (singleton && singleton.Loaded && IsEngineBoundToProvider(singleton, provider)) {
            return { Reader: singleton, KnowledgeHubAppId: findKnowledgeHubAppId(provider), LoadFailed: false };
        }
    }

    return loadDirectProviderSettingsReader(provider, contextUser);
}

function readPositiveFloatSetting(
    engine: CanonSettingsReader,
    key: string,
    khAppId: string | undefined,
    fallbackWhenAbsent: number,
    fallbackWhenMalformed: number = fallbackWhenAbsent,
): number {
    const raw = engine.GetSetting(key, khAppId);
    if (raw === undefined || raw === null) {
        return fallbackWhenAbsent;
    }
    const trimmed = typeof raw === 'string' ? raw.trim() : String(raw).trim();
    const parsed = trimmed.length > 0 ? Number(trimmed) : Number.NaN;
    if (trimmed.length === 0 || !Number.isFinite(parsed) || parsed <= 0) {
        const warnKey = `${key}\0${trimmed}`;
        if (!warnedInvalidIntSettings.has(warnKey)) {
            warnedInvalidIntSettings.add(warnKey);
            LogWarning(
                `CanonContextConfig: invalid positive float setting '${key}' = '${trimmed}' (expected > 0); failing safe to ${fallbackWhenMalformed}.`,
            );
        }
        return fallbackWhenMalformed;
    }
    return parsed;
}

function readHoldoutRateSetting(
    engine: CanonSettingsReader,
    key: string,
    khAppId: string | undefined,
    fallback: number,
): number {
    const raw = engine.GetSetting(key, khAppId);
    if (typeof raw !== 'string' || raw.trim().length === 0) {
        return fallback;
    }
    const trimmed = raw.trim();
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
        const warnKey = `${key}\0${trimmed}`;
        if (!warnedInvalidIntSettings.has(warnKey)) {
            warnedInvalidIntSettings.add(warnKey);
            LogWarning(
                `CanonContextConfig: invalid float setting '${key}' = '${trimmed}' (expected probability in [0, 1]); falling back to ${fallback}.`,
            );
        }
        return fallback;
    }
    const validated = ValidateConfigRandomHoldoutRate(parsed, fallback);
    if (validated >= MAX_CONFIG_RANDOM_HOLDOUT_RATE) {
        const fullWarnKey = `${key}\0FULL_RATE`;
        if (!warnedInvalidIntSettings.has(fullWarnKey)) {
            warnedInvalidIntSettings.add(fullWarnKey);
            LogWarning(
                `CanonContextConfig: '${key}' is set to 1.0 (100%); this leaves no control arm for D34 counterfactual comparison.`,
            );
        }
    }
    return validated;
}

/**
 * Resolves the single host-level {@link CanonContextConfig} from `ApplicationSettingEngine`
 * (`Knowledge Hub` application settings) with `process.env.MJ_CANON_CONTEXT_RESOLVER_ENABLED`
 * override for `Enabled` (defaults to `Enabled: false`).
 */
export async function ResolveCanonContextConfig(
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
): Promise<CanonContextConfig> {
    const resolvedProvider = provider ?? contextUser?.OwningProvider;
    const resolved = await resolveSettingsReaderForProvider(resolvedProvider, contextUser);
    const engine = resolved.Reader;
    const khAppId = resolved.KnowledgeHubAppId ?? findKnowledgeHubAppId(resolvedProvider);
    const settingsLoadFailed = resolved.LoadFailed;

    const envFlag = process.env.MJ_CANON_CONTEXT_RESOLVER_ENABLED?.trim().toLowerCase();
    let enabled: boolean;
    if (envFlag === 'true') {
        enabled = true;
    } else if (envFlag === 'false') {
        enabled = false;
    } else if (settingsLoadFailed) {
        enabled = false;
    } else {
        const settingVal = engine.GetSetting(CANON_CONTEXT_SETTING_KEYS.Enabled, khAppId);
        enabled = settingVal?.trim().toLowerCase() === 'true';
    }

    return {
        Enabled: enabled,
        MaxDepth: readIntSetting(engine, CANON_CONTEXT_SETTING_KEYS.MaxDepth, khAppId, DEFAULT_CANON_CONTEXT_CONFIG.MaxDepth, 1),
        MaxNodes: readIntSetting(engine, CANON_CONTEXT_SETTING_KEYS.MaxNodes, khAppId, DEFAULT_CANON_CONTEXT_CONFIG.MaxNodes, 1),
        MaxNotes: readIntSetting(engine, CANON_CONTEXT_SETTING_KEYS.MaxNotes, khAppId, DEFAULT_CANON_CONTEXT_CONFIG.MaxNotes, 0),
        MaxExamples: readIntSetting(engine, CANON_CONTEXT_SETTING_KEYS.MaxExamples, khAppId, DEFAULT_CANON_CONTEXT_CONFIG.MaxExamples, 0),
        MaxConversationMessages: readIntSetting(
            engine,
            CANON_CONTEXT_SETTING_KEYS.MaxConversationMessages,
            khAppId,
            DEFAULT_CANON_CONTEXT_CONFIG.MaxConversationMessages,
            0,
        ),
        MaxTerms: readIntSetting(engine, CANON_CONTEXT_SETTING_KEYS.MaxTerms, khAppId, DEFAULT_CANON_CONTEXT_CONFIG.MaxTerms, 1),
        PipelineDefaultMaxNodes: readIntSetting(
            engine,
            CANON_CONTEXT_SETTING_KEYS.PipelineDefaultMaxNodes,
            khAppId,
            DEFAULT_CANON_CONTEXT_CONFIG.PipelineDefaultMaxNodes,
            1,
        ),
        MaxTotalItems: readIntSetting(
            engine,
            CANON_CONTEXT_SETTING_KEYS.MaxTotalItems,
            khAppId,
            DEFAULT_CANON_CONTEXT_CONFIG.MaxTotalItems,
            0,
        ),
        MaxTotalChars: readIntSetting(
            engine,
            CANON_CONTEXT_SETTING_KEYS.MaxTotalChars,
            khAppId,
            DEFAULT_CANON_CONTEXT_CONFIG.MaxTotalChars,
            0,
        ),
        MaxEntityMatchQuestionLength: ClampEntityMatchQuestionLength(
            readIntSetting(
                engine,
                CANON_CONTEXT_SETTING_KEYS.MaxEntityMatchQuestionLength,
                khAppId,
                DEFAULT_CANON_CONTEXT_CONFIG.MaxEntityMatchQuestionLength,
                1,
            ),
        ),
        RandomHoldoutEnabled: settingsLoadFailed
            ? false
            : engine.GetSetting(CANON_CONTEXT_SETTING_KEYS.RandomHoldoutEnabled, khAppId)
                  ?.trim()
                  .toLowerCase() === 'true',
        RandomHoldoutRate: settingsLoadFailed
            ? 0
            : readHoldoutRateSetting(
                  engine,
                  CANON_CONTEXT_SETTING_KEYS.RandomHoldoutRate,
                  khAppId,
                  DEFAULT_CANON_CONTEXT_CONFIG.RandomHoldoutRate,
              ),
        GoverningPoliciesBeforeActionEnabled: settingsLoadFailed
            ? false
            : engine.GetSetting(CANON_CONTEXT_SETTING_KEYS.GoverningPoliciesBeforeActionEnabled, khAppId)
                  ?.trim()
                  .toLowerCase() === 'true',
        DreamingEnabled: settingsLoadFailed
            ? false
            : readStrictBooleanSetting(
                  engine,
                  CANON_CONTEXT_SETTING_KEYS.DreamingEnabled,
                  khAppId,
                  DEFAULT_CANON_CONTEXT_CONFIG.DreamingEnabled,
              ),
        MaxDreamCycleCostUSD: settingsLoadFailed
            ? 0
            : readNonNegativeFloatSetting(
                  engine,
                  CANON_CONTEXT_SETTING_KEYS.MaxDreamCycleCostUSD,
                  khAppId,
                  DEFAULT_CANON_CONTEXT_CONFIG.MaxDreamCycleCostUSD,
                  0, // Astra R4-M5: malformed explicit cost cap fails safe to $0 rather than restoring $1.00
              ),
        MaxDreamSampleScanRows: readIntSetting(
            engine,
            CANON_CONTEXT_SETTING_KEYS.MaxDreamSampleScanRows,
            khAppId,
            DEFAULT_CANON_CONTEXT_CONFIG.MaxDreamSampleScanRows,
            1,
        ),
        HarnessRefinerEnabled: settingsLoadFailed
            ? false
            : engine.GetSetting(CANON_CONTEXT_SETTING_KEYS.HarnessRefinerEnabled, khAppId)
                  ?.trim()
                  .toLowerCase() === 'true',
        MaxHarnessRefinerCostUSD: settingsLoadFailed
            ? 0
            : readPositiveFloatSetting(
                  engine,
                  CANON_CONTEXT_SETTING_KEYS.MaxHarnessRefinerCostUSD,
                  khAppId,
                  DEFAULT_CANON_CONTEXT_CONFIG.MaxHarnessRefinerCostUSD,
                  0, // Astra R4-M5: malformed explicit cost cap fails safe to $0
              ),
        MaxMemoryToolCallsPerTurn: readIntSetting(
            engine,
            CANON_CONTEXT_SETTING_KEYS.MaxMemoryToolCallsPerTurn,
            khAppId,
            DEFAULT_CANON_CONTEXT_CONFIG.MaxMemoryToolCallsPerTurn,
            1,
        ),
        IncludeSynonymsInPrompt:
            engine.GetSetting(CANON_CONTEXT_SETTING_KEYS.IncludeSynonymsInPrompt, khAppId)
                ?.trim()
                .toLowerCase() !== 'false',
        RetrospectiveProposalsEnabled: settingsLoadFailed
            ? false
            : engine.GetSetting(CANON_CONTEXT_SETTING_KEYS.RetrospectiveProposalsEnabled, khAppId)
                  ?.trim()
                  .toLowerCase() === 'true',
    };
}

/**
 * Evaluates the single host feature flag for {@link CanonContextResolver} (Findings 485 & 504).
 *
 * - `explicitOverride === false` always opts out.
 * - `explicitOverride === true` or `undefined` NEVER forces the resolver ON when the host flag is OFF;
 *   it defers to `canon.contextResolver.enabled` (`Knowledge Hub` app) /
 *   `process.env.MJ_CANON_CONTEXT_RESOLVER_ENABLED` (default `false`).
 */
export async function IsCanonContextResolverEnabled(
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
    explicitOverride?: boolean,
): Promise<boolean> {
    if (explicitOverride === false) {
        return false;
    }
    const config = await ResolveCanonContextConfig(contextUser, provider);
    return config.Enabled;
}

/**
 * Merges {@link CanonContextBudgetStats} into `AIAgentRun.Data` JSON under `CanonContextBudgetStats`
 * while preserving all existing run-data keys (D38 / Finding 487).
 */
export function AttachCanonContextBudgetStatsToRunData(
    existingDataJson: string | null | undefined,
    stats: CanonContextBudgetStats,
): string {
    const base: Record<string, unknown> = {};
    if (existingDataJson && existingDataJson.trim().length > 0) {
        const parsed = CleanAndParseJSON<Record<string, unknown>>(existingDataJson);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            Object.assign(base, parsed);
        }
    }
    base['CanonContextBudgetStats'] = {
        TotalItems: stats.TotalItems,
        TotalChars: stats.TotalChars,
        DroppedConcepts: stats.DroppedConcepts,
        DroppedNotes: stats.DroppedNotes,
        DroppedExamples: stats.DroppedExamples,
        DroppedChunks: stats.DroppedChunks,
        DuplicateConceptsCollapsed: stats.DuplicateConceptsCollapsed,
        ItemsDroppedForBudget: stats.ItemsDroppedForBudget,
        CharsLimitHit: stats.CharsLimitHit,
        CapsHit: [...stats.CapsHit],
    };
    return JSON.stringify(base);
}

const GRAPH_CONCEPTS_ENTITY_LOWER = 'mj: graph concepts';

/**
 * Expands a bounded visible subgraph across all usable graphs, enforcing `MaxNodes` on the
 * **merged** node total across graphs and recording `'maxNodes'` / `'maxDepth'` in `capsHit`
 * whenever traversal or merging truncates results (D38 / Finding 487).
 */
export async function ExpandCanonSubgraphAcrossGraphs(
    usableGraphs: readonly MJGraphEntity[],
    seeds: readonly GraphNodeRef[],
    options: {
        readonly Depth: number;
        readonly MaxNodes: number;
        readonly EdgeTypes?: string[];
        readonly IncludeProposed: boolean;
        readonly AudienceReaders?: readonly UserInfo[];
        readonly AsOfDate: Date | string;
    },
    contextUser: UserInfo,
    provider: IMetadataProvider,
    capsHit: Set<string>,
): Promise<GraphSubgraph> {
    if (seeds.length === 0 || usableGraphs.length === 0) {
        return { Nodes: [], Edges: [] };
    }
    const recordSubgraphCaps = (sg: GraphSubgraph): void => {
        if (sg.Nodes.length >= options.MaxNodes) {
            capsHit.add('maxNodes');
        }
        if (sg.Message) {
            const msgLower = sg.Message.toLowerCase();
            if (msgLower.includes('maxnodes') || msgLower.includes('node limit') || msgLower.includes('truncated')) {
                capsHit.add('maxNodes');
            }
            if (msgLower.includes('depth')) {
                capsHit.add('maxDepth');
            }
        }
    };
    const traversalOpts = {
        Depth: options.Depth,
        MaxNodes: options.MaxNodes,
        Direction: 'Both' as const,
        EdgeTypes: options.EdgeTypes,
        IncludeProposed: options.IncludeProposed,
        AudienceReaders: options.AudienceReaders,
        AsOfDate: options.AsOfDate,
    };
    if (usableGraphs.length === 1) {
        const single = await GraphEngine.Instance.Subgraph(
            usableGraphs[0].ID,
            [...seeds],
            traversalOpts,
            contextUser,
            provider,
        );
        recordSubgraphCaps(single);
        return single;
    }

    const conceptById =
        typeof GraphEngine.Instance.GetConceptsByIDForProvider === 'function'
            ? GraphEngine.Instance.GetConceptsByIDForProvider(provider)
            : GraphEngine.Instance.ConceptsByID;
    const unscopedSeeds: GraphNodeRef[] = [];
    const seedsByGraphId = new UUIDMap<GraphNodeRef[]>();
    for (const seed of seeds) {
        const concept =
            seed.EntityName.trim().toLowerCase() === GRAPH_CONCEPTS_ENTITY_LOWER
                ? conceptById.Get(seed.RecordID)
                : undefined;
        if (!concept) {
            unscopedSeeds.push(seed);
        } else {
            const list = seedsByGraphId.Get(concept.GraphID) ?? [];
            list.push(seed);
            seedsByGraphId.Set(concept.GraphID, list);
        }
    }

    const subgraphs: GraphSubgraph[] = [];
    for (const g of usableGraphs) {
        const graphSeeds = [...unscopedSeeds, ...(seedsByGraphId.Get(g.ID) ?? [])];
        if (graphSeeds.length === 0) continue;
        const sg = await GraphEngine.Instance.Subgraph(g.ID, graphSeeds, traversalOpts, contextUser, provider);
        recordSubgraphCaps(sg);
        subgraphs.push(sg);
    }

    if (subgraphs.length === 0) return { Nodes: [], Edges: [] };
    if (subgraphs.length === 1) return subgraphs[0];

    const nodeMap = new Map(subgraphs.flatMap((sg) => sg.Nodes.map((n) => [n.Key, n])));
    const edgeMap = new Map(subgraphs.flatMap((sg) => sg.Edges.map((e) => [e.ID, e])));
    let mergedNodes = Array.from(nodeMap.values());
    let mergedEdges = Array.from(edgeMap.values());
    if (mergedNodes.length > options.MaxNodes) {
        capsHit.add('maxNodes');
        mergedNodes = mergedNodes.slice(0, options.MaxNodes);
        const keptKeys = new Set(mergedNodes.map((n) => n.Key));
        mergedEdges = mergedEdges.filter((e) => {
            const srcKey = `${e.Source.EntityName}:${e.Source.RecordID}`;
            const tgtKey = `${e.Target.EntityName}:${e.Target.RecordID}`;
            const srcIdKey = e.Source.EntityID ? FormatGraphNodeKey(e.Source.EntityID, e.Source.RecordID) : '';
            const tgtIdKey = e.Target.EntityID ? FormatGraphNodeKey(e.Target.EntityID, e.Target.RecordID) : '';
            return (keptKeys.has(srcKey) || (srcIdKey && keptKeys.has(srcIdKey))) &&
                (keptKeys.has(tgtKey) || (tgtIdKey && keptKeys.has(tgtIdKey)));
        });
    }
    return { Nodes: mergedNodes, Edges: mergedEdges };
}

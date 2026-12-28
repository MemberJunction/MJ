/**
 * @fileoverview Reusable org-pluggable workflow resolution helper.
 *
 * Resolves a configured Flow workflow agent using a deterministic two-tier lookup:
 * 1. **Org / App Application Setting** (`MJ: Application Settings`, app-scoped first then global
 *    `ApplicationID IS NULL`), accepting either an `MJ: AI Agents.ID` (UUID) or `MJ: AI Agents.Name`.
 * 2. **Canonical Name Fallback** (`DefaultWorkflowName`) via `AIEngineBase` / `RunView` when the
 *    setting is absent or blank.
 *
 * Strictly validates `Status === 'Active'` and NEVER silently hides misconfiguration when an org
 * explicitly points the setting at a missing or inactive workflow agent.
 *
 * @module @memberjunction/ai-agents
 */

import { EscapeSQLString, IsValidUUID, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { BaseEngine, LogError, LogStatus, RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { ApplicationSettingEngine, type MJApplicationSettingEntity } from '@memberjunction/core-entities';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import {
    GetProviderScopedAgentTypes,
    IsEngineBoundToProvider,
    ResolveProviderScopedEffectiveAgentProperties,
} from './learning/CanonLearningPromptUtils';
import type { MJAIAgentEntityExtended } from '@memberjunction/ai-core-plus';

/** Explicit org-setting values that opt out of executing a configured workflow without error. */
export const WORKFLOW_EXPLICIT_DISABLE_TOKENS: ReadonlySet<string> = new Set([
    'none',
    'disabled',
    'off',
]);

/** Which lookup tier produced the resolved workflow agent. */
export type ConfiguredWorkflowResolutionSource =
    | 'application-setting-id'
    | 'application-setting-name'
    | 'canonical-name-fallback';

/** Machine-readable reason when a configured workflow could not be resolved to an active agent. */
export type ConfiguredWorkflowResolutionErrorCode =
    | 'SETTING_READ_FAILED'
    | 'WORKFLOW_LOOKUP_FAILED'
    | 'SETTING_WORKFLOW_NOT_FOUND'
    | 'SETTING_WORKFLOW_INACTIVE'
    | 'CONFIGURED_WORKFLOW_WRONG_TYPE'
    | 'CANONICAL_WORKFLOW_NOT_FOUND'
    | 'CANONICAL_WORKFLOW_INACTIVE'
    | 'WORKFLOW_DISABLED_BY_SETTING';

/** Options accepted by {@link ResolveConfiguredWorkflow}. */
export interface ResolveConfiguredWorkflowOptions {
    /** Metadata/data provider scoped to the current request or execution context. */
    Provider?: IMetadataProvider;
    /** Acting principal on whose behalf metadata is resolved (required on server). */
    ContextUser?: UserInfo;
    /**
     * `MJ: Application Settings.Name` key consulted first (for example `'Inbox.TriageWorkflow'`).
     * Supports either an `MJ: AI Agents.ID` (UUID) or `MJ: AI Agents.Name` (case-insensitive).
     */
    SettingName: string;
    /** Optional `MJ: Applications.ID` allowing an app-scoped override ahead of the global row. */
    ApplicationID?: string | null;
    /** Canonical shipped workflow name used when the application setting is unset or blank. */
    DefaultWorkflowName: string;
    /**
     * When `true` (default), explicit opt-out tokens (`'none'`, `'disabled'`, `'off'`) return
     * `DisabledBySetting: true` instead of raising a misconfiguration error.
     */
    AllowExplicitDisable?: boolean;
    /**
     * Optional pre-resolved setting value override (bypasses `MJ: Application Settings` lookup when
     * non-undefined; primarily useful for callers that already read the setting or deterministic tests).
     */
    ExplicitSettingValue?: string | null;
    /**
     * Optional required `MJ: AI Agent Types.Name` (for example `'Flow'`). When supplied, refuses
     * any resolved agent whose effective agent type does not match (returning `IsMisconfigured: true`
     * with `ErrorCode: 'CONFIGURED_WORKFLOW_WRONG_TYPE'` before execution).
     */
    RequiredAgentTypeName?: string | null;
}

/** Structured outcome returned by {@link ResolveConfiguredWorkflow}. */
export interface ResolveConfiguredWorkflowResult {
    /** `true` when an active workflow agent was resolved. */
    Found: boolean;
    /** The resolved active workflow agent entity when `Found === true`. */
    Agent?: MJAIAgentEntityExtended;
    /** Lookup tier that produced {@link Agent} when `Found === true`. */
    Source?: ConfiguredWorkflowResolutionSource;
    /** Trimmed raw value read from `MJ: Application Settings`, or `null` when unset/blank. */
    ConfiguredSettingValue: string | null;
    /** `true` when the org explicitly opted out via a token in {@link WORKFLOW_EXPLICIT_DISABLE_TOKENS}. */
    DisabledBySetting: boolean;
    /**
     * `true` when an org explicitly configured a custom setting value that points to a missing or
     * inactive agent. Callers must surface this loudly and NEVER silently fall back to the default.
     */
    IsMisconfigured: boolean;
    /** Machine-readable diagnostic code when `Found === false`. */
    ErrorCode?: ConfiguredWorkflowResolutionErrorCode;
    /** Human-readable diagnostic message when `Found === false`. */
    ErrorMessage?: string;
}

type ApplicationSettingRowProjection = Pick<
    MJApplicationSettingEntity,
    'ID' | 'ApplicationID' | 'Name' | 'Value'
>;

function isWorkflowExplicitlyDisabled(trimmedValue: string): boolean {
    return WORKFLOW_EXPLICIT_DISABLE_TOKENS.has(trimmedValue.toLowerCase());
}

function isAgentStatusActive(agent: MJAIAgentEntityExtended): boolean {
    return (agent.Status ?? '').trim().toLowerCase() === 'active';
}

const MAX_AGENT_TYPE_INHERITANCE_DEPTH = 16; // Bounds BaseAgentID inheritance chain walk for TypeID resolution

async function resolveAgentTypeName(
    agent: MJAIAgentEntityExtended,
    provider?: IMetadataProvider,
    contextUser?: UserInfo,
): Promise<string | null> {
    const directType = (agent as { Type?: string | null }).Type?.trim();
    if (directType) {
        return directType;
    }
    let typeId: string | null =
        agent.TypeID?.trim() ||
        ResolveProviderScopedEffectiveAgentProperties(agent, provider, contextUser)?.TypeID?.trim() ||
        null;

    // Astra R9-M1: If the derived agent's BaseAgentID chain isn't cached yet, walk BaseAgentID via provider RunView.
    if (!typeId && agent.BaseAgentID?.trim() && provider) {
        const rv = RunView.FromMetadataProvider(provider);
        const visited = new UUIDSet();
        if (agent.ID) visited.Add(agent.ID);
        let parentId: string | null = agent.BaseAgentID.trim();
        let depth = 0;
        while (parentId && !typeId && depth < MAX_AGENT_TYPE_INHERITANCE_DEPTH) {
            if (visited.Has(parentId)) break;
            visited.Add(parentId);
            depth++;
            const parentRes = await rv.RunView<{ ID: string; TypeID: string | null; BaseAgentID: string | null }>(
                {
                    EntityName: 'MJ: AI Agents',
                    Fields: ['ID', 'TypeID', 'BaseAgentID'],
                    ExtraFilter: `ID = '${EscapeSQLString(parentId)}'`,
                    MaxRows: 1,
                    ResultType: 'simple',
                },
                contextUser,
            );
            if (!parentRes.Success || parentRes.Results.length === 0) break;
            typeId = parentRes.Results[0].TypeID?.trim() || null;
            parentId = parentRes.Results[0].BaseAgentID?.trim() || null;
        }
    }
    if (!typeId) {
        return null;
    }
    const scopedTypes = GetProviderScopedAgentTypes(provider, contextUser);
    const matchedScoped = scopedTypes.find((t) => UUIDsEqual(t.ID, typeId));
    if (matchedScoped?.Name?.trim()) {
        return matchedScoped.Name.trim();
    }
    const engine = getAIEngineBase(provider);
    if (engine) {
        const matchedType = (engine.AgentTypes ?? []).find((t) => UUIDsEqual(t.ID, typeId));
        if (matchedType?.Name?.trim()) {
            return matchedType.Name.trim();
        }
    }
    if (provider) {
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<{ ID: string; Name: string }>(
            {
                EntityName: 'MJ: AI Agent Types',
                Fields: ['ID', 'Name'],
                ExtraFilter: `ID = '${EscapeSQLString(typeId)}'`,
                MaxRows: 1,
                ResultType: 'simple',
            },
            contextUser,
        );
        if (res.Success && res.Results.length > 0 && res.Results[0].Name?.trim()) {
            return res.Results[0].Name.trim();
        }
    }
    return null;
}

async function checkRequiredAgentType(
    agent: MJAIAgentEntityExtended,
    requiredTypeName: string | null | undefined,
    settingName: string,
    configuredValue: string | null,
    provider?: IMetadataProvider,
    contextUser?: UserInfo,
): Promise<ResolveConfiguredWorkflowResult | null> {
    const required = requiredTypeName?.trim();
    if (!required) {
        return null;
    }
    const actual = await resolveAgentTypeName(agent, provider, contextUser);
    if (actual && actual.toLowerCase() === required.toLowerCase()) {
        return null;
    }
    const msg =
        `Workflow agent '${agent.Name}' (${agent.ID}) resolved for '${settingName}' has Agent Type ` +
        `'${actual ?? 'Unknown'}' (expected '${required}'). Configure a '${required}' workflow agent.`;
    LogError(`ResolveConfiguredWorkflow: ${msg}`);
    return {
        Found: false,
        ConfiguredSettingValue: configuredValue,
        DisabledBySetting: false,
        IsMisconfigured: true,
        ErrorCode: 'CONFIGURED_WORKFLOW_WRONG_TYPE',
        ErrorMessage: msg,
    };
}

function getApplicationSettingEngine(provider?: IMetadataProvider): ApplicationSettingEngine | null {
    if (!ApplicationSettingEngine) {
        return null;
    }
    if (!provider) {
        return ApplicationSettingEngine.Instance ?? null;
    }
    const hasCustomLookup =
        typeof ApplicationSettingEngine.GetProviderInstance === 'function' &&
        ApplicationSettingEngine.GetProviderInstance !== BaseEngine.GetProviderInstance;
    if (hasCustomLookup) {
        const candidate = ApplicationSettingEngine.GetProviderInstance<ApplicationSettingEngine>(
            provider,
            ApplicationSettingEngine
        ) as ApplicationSettingEngine;
        return candidate && IsEngineBoundToProvider(candidate, provider) ? candidate : null;
    }
    // Never invoke BaseEngine.GetProviderInstance on an unloaded or cross-provider singleton:
    // BaseEngine.SetProvider mutates _provider / _providerInstances on first touch. Read the
    // already-loaded singleton only when genuinely bound to `provider`; otherwise fall through to RunView.
    const singleton = ApplicationSettingEngine.Instance ?? null;
    if (singleton && singleton.Loaded && IsEngineBoundToProvider(singleton, provider)) {
        return singleton;
    }
    return null;
}

function getAIEngineBase(provider?: IMetadataProvider): AIEngineBase | null {
    if (!AIEngineBase) {
        return null;
    }
    if (!provider) {
        return AIEngineBase.Instance ?? null;
    }
    const hasCustomLookup =
        typeof AIEngineBase.GetProviderInstance === 'function' &&
        AIEngineBase.GetProviderInstance !== BaseEngine.GetProviderInstance;
    if (hasCustomLookup) {
        const candidate = AIEngineBase.GetProviderInstance<AIEngineBase>(
            provider,
            AIEngineBase
        ) as AIEngineBase;
        return candidate && IsEngineBoundToProvider(candidate, provider) ? candidate : null;
    }
    // Never invoke BaseEngine.GetProviderInstance on an unloaded or cross-provider singleton:
    // BaseEngine.SetProvider permanently pins AIEngineBase.Instance._provider to a transient or
    // test provider (causing AIEngine.Instance.Base.ProviderToUse to diverge for all later callers).
    const singleton = AIEngineBase.Instance ?? null;
    if (singleton && singleton.Loaded && IsEngineBoundToProvider(singleton, provider)) {
        return singleton;
    }
    return null;
}

type ReadSettingResult =
    | { Ok: true; Value: string | null }
    | { Ok: false; ErrorMessage: string };

async function readSettingViaRunView(
    provider: IMetadataProvider,
    settingName: string,
    applicationId: string | null | undefined,
    contextUser?: UserInfo
): Promise<ReadSettingResult> {
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<ApplicationSettingRowProjection>(
        {
            EntityName: 'MJ: Application Settings',
            Fields: ['ID', 'ApplicationID', 'Name', 'Value'],
            ExtraFilter: `Name = '${EscapeSQLString(settingName)}'`,
            ResultType: 'simple',
        },
        contextUser
    );
    if (!res.Success) {
        return {
            Ok: false,
            ErrorMessage:
                res.ErrorMessage?.trim() ||
                `Failed to query MJ: Application Settings for '${settingName}'.`,
        };
    }
    if (res.Results.length === 0) {
        return { Ok: true, Value: null };
    }
    if (applicationId) {
        const appRow = res.Results.find(
            (r) => r.ApplicationID != null && UUIDsEqual(r.ApplicationID, applicationId)
        );
        const appTrimmed = typeof appRow?.Value === 'string' ? appRow.Value.trim() : '';
        if (appTrimmed.length > 0) {
            return { Ok: true, Value: appTrimmed };
        }
        // Treat a blank app-scoped row as absent so it never masks a global override or disable token.
    }
    const globalRow = res.Results.find((r) => r.ApplicationID == null);
    const globalTrimmed = typeof globalRow?.Value === 'string' ? globalRow.Value.trim() : '';
    return { Ok: true, Value: globalTrimmed.length > 0 ? globalTrimmed : null };
}

async function readConfiguredSettingValue(
    options: ResolveConfiguredWorkflowOptions
): Promise<ReadSettingResult> {
    if (options.ExplicitSettingValue !== undefined) {
        const trimmed = options.ExplicitSettingValue?.trim() ?? '';
        return { Ok: true, Value: trimmed.length > 0 ? trimmed : null };
    }

    const appId = options.ApplicationID?.trim() || undefined;
    const engine = getApplicationSettingEngine(options.Provider);
    let engineError: string | null = null;
    if (engine) {
        try {
            // Avoid mutating/binding the process-wide ApplicationSettingEngine singleton when a
            // caller passes an explicit Provider while the singleton is unloaded; query the
            // provider directly via RunView below instead (prevents cross-provider / test pollution).
            if (!engine.Loaded && !options.Provider) {
                await engine.Config(false, options.ContextUser);
            }
            if (engine.Loaded) {
                const scopedRaw = engine.GetSetting(options.SettingName, appId);
                const scopedTrimmed = typeof scopedRaw === 'string' ? scopedRaw.trim() : '';
                if (scopedTrimmed.length > 0) {
                    return { Ok: true, Value: scopedTrimmed };
                }
                if (appId) {
                    // Blank app-scoped override must fall through to the global (ApplicationID IS NULL) row.
                    const globalRaw = engine.GetSetting(options.SettingName);
                    const globalTrimmed = typeof globalRaw === 'string' ? globalRaw.trim() : '';
                    return { Ok: true, Value: globalTrimmed.length > 0 ? globalTrimmed : null };
                }
                return { Ok: true, Value: null };
            }
        } catch (err) {
            engineError = err instanceof Error ? err.message : String(err);
        }
    }

    if (!options.Provider) {
        if (engineError) {
            return {
                Ok: false,
                ErrorMessage: `Unable to read MJ: Application Settings '${options.SettingName}': ${engineError}`,
            };
        }
        return { Ok: true, Value: null };
    }

    try {
        return await readSettingViaRunView(
            options.Provider,
            options.SettingName,
            appId,
            options.ContextUser
        );
    } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        return {
            Ok: false,
            ErrorMessage: `Unable to read MJ: Application Settings '${options.SettingName}': ${detail}`,
        };
    }
}

function findAgentInList(
    agents: ReadonlyArray<MJAIAgentEntityExtended>,
    candidate: string,
    byId: boolean
): MJAIAgentEntityExtended | null {
    if (byId) {
        return agents.find((a) => Boolean(a.ID) && UUIDsEqual(a.ID, candidate)) ?? null;
    }
    const lower = candidate.toLowerCase();
    return agents.find((a) => typeof a.Name === 'string' && a.Name.trim().toLowerCase() === lower) ?? null;
}

type AgentLookupResult =
    | { Ok: true; Agent: MJAIAgentEntityExtended | null }
    | { Ok: false; ErrorMessage: string };

async function findAgentViaRunView(
    provider: IMetadataProvider,
    candidate: string,
    byId: boolean,
    contextUser?: UserInfo
): Promise<AgentLookupResult> {
    const rv = RunView.FromMetadataProvider(provider);
    const filter = byId
        ? `ID = '${EscapeSQLString(candidate)}'`
        : `Name = '${EscapeSQLString(candidate)}'`;
    const res = await rv.RunView<MJAIAgentEntityExtended>(
        {
            EntityName: 'MJ: AI Agents',
            ExtraFilter: filter,
            MaxRows: 5,
            ResultType: 'entity_object',
        },
        contextUser
    );
    if (!res.Success) {
        return {
            Ok: false,
            ErrorMessage: res.ErrorMessage || `RunView failed for MJ: AI Agents (${candidate}).`,
        };
    }
    if (res.Results.length === 0) {
        return { Ok: true, Agent: null };
    }
    return { Ok: true, Agent: findAgentInList(res.Results, candidate, byId) ?? res.Results[0] ?? null };
}

async function resolveAgentCandidate(
    candidate: string,
    byId: boolean,
    provider?: IMetadataProvider,
    contextUser?: UserInfo
): Promise<AgentLookupResult> {
    const aiEngine = getAIEngineBase(provider);
    let engineError: string | null = null;
    if (aiEngine) {
        try {
            // Avoid mutating/binding the process-wide AIEngineBase singleton when a caller passes
            // an explicit Provider while the singleton is unloaded; query the provider directly via
            // RunView below instead (prevents cross-provider / test singleton pollution).
            if (!aiEngine.Loaded && !provider) {
                await aiEngine.Config(false, contextUser);
            }
            if (aiEngine.Loaded) {
                const cachedAgents = aiEngine.Agents ?? [];
                const fromCache = findAgentInList(cachedAgents, candidate, byId);
                if (fromCache) {
                    return { Ok: true, Agent: fromCache };
                }
            }
        } catch (err) {
            engineError = err instanceof Error ? err.message : String(err);
        }
    }

    if (!provider) {
        if (engineError) {
            return {
                Ok: false,
                ErrorMessage: `Unable to read MJ: AI Agents for '${candidate}': ${engineError}`,
            };
        }
        return { Ok: true, Agent: null };
    }

    try {
        return await findAgentViaRunView(provider, candidate, byId, contextUser);
    } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        return {
            Ok: false,
            ErrorMessage: `Unable to read MJ: AI Agents for '${candidate}': ${detail}`,
        };
    }
}

/**
 * Resolve a configured MJ Flow workflow agent via `MJ: Application Settings` (by UUID or Name)
 * with fallback to a canonical shipped workflow name (`DefaultWorkflowName`).
 *
 * Resolution guarantees:
 * 1. Reads `MJ: Application Settings` for `SettingName` (app-scoped `ApplicationID` first, then global).
 * 2. When the setting holds an explicit disable token (`'none'`, `'disabled'`, `'off'`) and
 *    `AllowExplicitDisable !== false`, returns `{ Found: false, DisabledBySetting: true }` with telemetry.
 * 3. When the setting holds a non-empty custom UUID or Agent Name:
 *    - Resolves the matching agent and verifies `Status === 'Active'`.
 *    - If missing or inactive, logs error telemetry and returns `{ Found: false, IsMisconfigured: true }`
 *      WITHOUT falling back to `DefaultWorkflowName` (never hides misconfigured org overrides).
 * 4. When the setting is unset/blank, resolves `DefaultWorkflowName` and verifies `Status === 'Active'`.
 */
export async function ResolveConfiguredWorkflow(
    options: ResolveConfiguredWorkflowOptions
): Promise<ResolveConfiguredWorkflowResult> {
    const settingName = options.SettingName.trim();
    const defaultName = options.DefaultWorkflowName.trim();
    const allowDisable = options.AllowExplicitDisable !== false;

    const settingRead = await readConfiguredSettingValue(options);
    if (settingRead.Ok === false) {
        const msg =
            `Failed to read configured workflow setting '${settingName}': ${settingRead.ErrorMessage}. ` +
            `Refusing to fall back silently to default workflow '${defaultName}'.`;
        LogError(`ResolveConfiguredWorkflow: ${msg}`);
        return {
            Found: false,
            ConfiguredSettingValue: null,
            DisabledBySetting: false,
            IsMisconfigured: true,
            ErrorCode: 'SETTING_READ_FAILED',
            ErrorMessage: msg,
        };
    }

    const configuredValue = settingRead.Value;
    if (configuredValue !== null) {
        if (allowDisable && isWorkflowExplicitlyDisabled(configuredValue)) {
            const msg = `Configured workflow setting '${settingName}' is explicitly disabled ('${configuredValue}').`;
            LogStatus(`ResolveConfiguredWorkflow: ${msg}`);
            return {
                Found: false,
                ConfiguredSettingValue: configuredValue,
                DisabledBySetting: true,
                IsMisconfigured: false,
                ErrorCode: 'WORKFLOW_DISABLED_BY_SETTING',
                ErrorMessage: msg,
            };
        }

        const isUuid = IsValidUUID(configuredValue);
        const agentLookup = await resolveAgentCandidate(
            configuredValue,
            isUuid,
            options.Provider,
            options.ContextUser
        );
        if (agentLookup.Ok === false) {
            const msg =
                `Failed to look up configured workflow '${configuredValue}' from setting '${settingName}': ${agentLookup.ErrorMessage}.`;
            LogError(`ResolveConfiguredWorkflow: ${msg}`);
            return {
                Found: false,
                ConfiguredSettingValue: configuredValue,
                DisabledBySetting: false,
                IsMisconfigured: true,
                ErrorCode: 'WORKFLOW_LOOKUP_FAILED',
                ErrorMessage: msg,
            };
        }
        const agent = agentLookup.Agent;
        if (!agent) {
            const msg =
                `Configured workflow setting '${settingName}' points to '${configuredValue}', ` +
                `but no matching MJ: AI Agents record was found. Fix '${settingName}' in MJ: Application Settings ` +
                `or clear it to use the default workflow '${defaultName}'.`;
            LogError(`ResolveConfiguredWorkflow: ${msg}`);
            return {
                Found: false,
                ConfiguredSettingValue: configuredValue,
                DisabledBySetting: false,
                IsMisconfigured: true,
                ErrorCode: 'SETTING_WORKFLOW_NOT_FOUND',
                ErrorMessage: msg,
            };
        }
        if (!isAgentStatusActive(agent)) {
            const msg =
                `Configured workflow setting '${settingName}' points to workflow '${agent.Name}' (${agent.ID}), ` +
                `whose Status is '${agent.Status ?? 'Unknown'}' (expected 'Active'). Activate the workflow or update '${settingName}'.`;
            LogError(`ResolveConfiguredWorkflow: ${msg}`);
            return {
                Found: false,
                ConfiguredSettingValue: configuredValue,
                DisabledBySetting: false,
                IsMisconfigured: true,
                ErrorCode: 'SETTING_WORKFLOW_INACTIVE',
                ErrorMessage: msg,
            };
        }

        const wrongTypeResult = await checkRequiredAgentType(
            agent,
            options.RequiredAgentTypeName,
            settingName,
            configuredValue,
            options.Provider,
            options.ContextUser,
        );
        if (wrongTypeResult) {
            return wrongTypeResult;
        }

        return {
            Found: true,
            Agent: agent,
            Source: isUuid ? 'application-setting-id' : 'application-setting-name',
            ConfiguredSettingValue: configuredValue,
            DisabledBySetting: false,
            IsMisconfigured: false,
        };
    }

    const fallbackLookup = await resolveAgentCandidate(
        defaultName,
        false,
        options.Provider,
        options.ContextUser
    );
    if (fallbackLookup.Ok === false) {
        const msg =
            `Failed to look up default workflow '${defaultName}' in MJ: AI Agents: ${fallbackLookup.ErrorMessage}. ` +
            `Refusing to treat a database/read failure as an unseeded workflow.`;
        LogError(`ResolveConfiguredWorkflow: ${msg}`);
        return {
            Found: false,
            ConfiguredSettingValue: null,
            DisabledBySetting: false,
            IsMisconfigured: true,
            ErrorCode: 'WORKFLOW_LOOKUP_FAILED',
            ErrorMessage: msg,
        };
    }
    const fallbackAgent = fallbackLookup.Agent;
    if (!fallbackAgent) {
        const msg =
            `Default workflow '${defaultName}' was not found in MJ: AI Agents (setting '${settingName}' is unset).`;
        LogStatus(`ResolveConfiguredWorkflow: ${msg}`);
        return {
            Found: false,
            ConfiguredSettingValue: null,
            DisabledBySetting: false,
            IsMisconfigured: false,
            ErrorCode: 'CANONICAL_WORKFLOW_NOT_FOUND',
            ErrorMessage: msg,
        };
    }
    if (!isAgentStatusActive(fallbackAgent)) {
        const msg =
            `Default workflow '${fallbackAgent.Name}' (${fallbackAgent.ID}) is not Active ` +
            `(Status: '${fallbackAgent.Status ?? 'Unknown'}').`;
        LogStatus(`ResolveConfiguredWorkflow: ${msg}`);
        return {
            Found: false,
            ConfiguredSettingValue: null,
            DisabledBySetting: false,
            IsMisconfigured: false,
            ErrorCode: 'CANONICAL_WORKFLOW_INACTIVE',
            ErrorMessage: msg,
        };
    }

    const fallbackWrongType = await checkRequiredAgentType(
        fallbackAgent,
        options.RequiredAgentTypeName,
        settingName,
        null,
        options.Provider,
        options.ContextUser,
    );
    if (fallbackWrongType) {
        return fallbackWrongType;
    }

    return {
        Found: true,
        Agent: fallbackAgent,
        Source: 'canonical-name-fallback',
        ConfiguredSettingValue: null,
        DisabledBySetting: false,
        IsMisconfigured: false,
    };
}

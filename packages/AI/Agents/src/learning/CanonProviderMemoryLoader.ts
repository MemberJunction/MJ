/**
 * @fileoverview Provider-scoped memory loading, payload-path cascade resolution, client-tool
 * inheritance, and configuration preset lookup for secondary database providers
 * (Astra R14-H1, R14-H3, R14-M3).
 *
 * Isolates secondary database runs from primary `AIEngine.Instance` memory caches, vector indices,
 * client-tool tables, and configuration presets without bloating core helper files past line caps.
 *
 * @module @memberjunction/ai-agents
 */

import {
    DoesAgentAllowWidenFromBase,
    FoldRebaseAwareChain,
    HasPathTraversalSegment,
    IntersectPayloadPathSets,
    NarrowPayloadScope,
    ParseAgentConfiguration,
    type IAgentConfiguration,
    type MJAIAgentEntityExtended,
} from '@memberjunction/ai-core-plus';
import { LogError, RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import type {
    MJAIAgentClientToolEntity,
    MJAIAgentConfigurationEntity,
    MJAIAgentEntity,
    MJAIAgentExampleEntity,
    MJAIAgentNoteEntity,
    MJAIAgentNoteTypeEntity,
    MJAIClientToolDefinitionEntity,
} from '@memberjunction/core-entities';
import { IndexByUUID, NormalizeUUID, UUIDSet, UUIDsEqual } from '@memberjunction/global';

function parseStringArrayColumn(raw: string | null | undefined): string[] | null {
    if (!raw || raw.trim().length === 0) {
        return null;
    }
    try {
        const parsed: unknown = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.every((item): item is string => typeof item === 'string')) {
            return parsed;
        }
    } catch {
        // Malformed legacy JSON falls through; derived agents fail closed in SubAgentPayloadPathHelper.
    }
    return null;
}

/**
 * Resolves narrow-only inherited payload paths (`PayloadDownstreamPaths` / `PayloadUpstreamPaths`)
 * across a provider-scoped `BaseAgentID` inheritance chain, matching `BaseAIEngine.ts:2905-2957`
 * (including AgentType/Category default layers, legacy fallback, and fail-closed `[]` when the
 * inheritance chain is incomplete or cyclic — Astra R14-H3 / R15-H3; Opus R15-H3).
 */
export function ResolveProviderScopedPayloadPaths(
    chain: ReadonlyArray<MJAIAgentEntityExtended>,
    configs: ReadonlyArray<IAgentConfiguration | null>,
    orderedDefaultLayers: ReadonlyArray<IAgentConfiguration>,
    isCompleteChain: boolean,
    configPicker: (cfg: IAgentConfiguration | null) => string[] | null | undefined,
    legacyPicker: (agent: MJAIAgentEntityExtended) => string | null | undefined,
    treatWildcardAsDbDefault: boolean,
): string[] | null {
    if (!isCompleteChain) {
        return [];
    }
    const canWidenAt = (idx: number): boolean => idx > 0 && configs[idx]?.allowWidenFromBase === true;
    let seed: string[] | null = null;
    for (const layer of orderedDefaultLayers) {
        const layerPaths = configPicker(layer);
        if (Array.isArray(layerPaths)) {
            seed = IntersectPayloadPathSets(seed, layerPaths);
        }
    }
    if (chain.length > 0) {
        const exp0 = configPicker(configs[0]);
        if (Array.isArray(exp0)) {
            seed = IntersectPayloadPathSets(seed, exp0);
        } else {
            const leg0 = parseStringArrayColumn(legacyPicker(chain[0]));
            if (leg0 !== null) {
                const isDbWildcard = treatWildcardAsDbDefault && leg0.length === 1 && leg0[0] === '*';
                if (!isDbWildcard) {
                    seed = IntersectPayloadPathSets(seed, leg0);
                } else if (seed === null) {
                    seed = leg0;
                }
            }
        }
    }
    return FoldRebaseAwareChain<MJAIAgentEntityExtended, string[] | null>({
        Nodes: chain,
        NodeConfigs: configs,
        Seed: seed,
        GetNodeValue: (node, cfg, idx) => {
            const explicit = configPicker(cfg ?? null);
            if (canWidenAt(idx) && explicit === null) {
                return null;
            }
            if (Array.isArray(explicit)) {
                return [...explicit];
            }
            const legacy = parseStringArrayColumn(legacyPicker(node));
            if (legacy !== null) {
                const isDbWildcard = treatWildcardAsDbDefault && legacy.length === 1 && legacy[0] === '*';
                if (!isDbWildcard) {
                    return legacy;
                }
            }
            return undefined;
        },
        Narrow: (acc, next) => IntersectPayloadPathSets(acc, next),
        Rebase: (_acc, next) => (next === null ? null : [...next]),
    });
}

/**
 * Resolves narrow-only inherited `PayloadScope` across default layers and `BaseAgentID` chain,
 * matching `BaseAIEngine.ts:2983-3012` (Opus R15-H3).
 */
export function ResolveProviderScopedPayloadScope(
    chain: ReadonlyArray<MJAIAgentEntityExtended>,
    configs: ReadonlyArray<IAgentConfiguration | null>,
    orderedDefaultLayers: ReadonlyArray<IAgentConfiguration>,
): string | null {
    const canWidenAt = (idx: number): boolean => idx > 0 && configs[idx]?.allowWidenFromBase === true;
    let seed: string | null = null;
    for (const layer of orderedDefaultLayers) {
        if (typeof layer.payload?.scope === 'string' && layer.payload.scope.trim().length > 0) {
            seed = NarrowPayloadScope(seed, layer.payload.scope);
        }
    }
    if (chain.length > 0) {
        const rootScope = configs[0]?.payload?.scope ?? chain[0].PayloadScope ?? null;
        if (typeof rootScope === 'string' && rootScope.trim().length > 0) {
            seed = NarrowPayloadScope(seed, rootScope);
        }
    }
    return FoldRebaseAwareChain<MJAIAgentEntityExtended, string | null>({
        Nodes: chain,
        NodeConfigs: configs,
        Seed: seed,
        GetNodeValue: (node, cfg, idx) => {
            const explicit = cfg?.payload?.scope;
            if (canWidenAt(idx) && explicit === null) {
                return null;
            }
            if (typeof explicit === 'string' && explicit.trim().length > 0) {
                return explicit.trim();
            }
            const legacy = node.PayloadScope?.trim();
            return legacy && legacy.length > 0 ? legacy : undefined;
        },
        Narrow: (acc, next) => NarrowPayloadScope(acc, next),
        Rebase: (acc, next) => (next === null ? null : HasPathTraversalSegment(next) ? acc : next),
    });
}

/**
 * Resolves inherited active static client tools (`MJ: AI Agent Client Tools` +
 * `MJ: AI Client Tool Definitions`) strictly from a secondary provider catalog (Astra R14-M3).
 */
export function ResolveSecondaryClientToolsForAgent(
    agentId: string,
    catalog: {
        readonly Agents?: ReadonlyArray<MJAIAgentEntity>;
        readonly AgentClientTools?: ReadonlyArray<MJAIAgentClientToolEntity>;
        readonly ClientToolDefinitions?: ReadonlyArray<MJAIClientToolDefinitionEntity>;
        readonly GetAgentInheritanceChain?: (id: string) => ReadonlyArray<MJAIAgentEntity>;
    },
): MJAIClientToolDefinitionEntity[] {
    const trimmedId = agentId?.trim();
    if (!trimmedId) {
        return [];
    }
    const chain = catalog.GetAgentInheritanceChain?.(trimmedId) ?? [];
    const nodes: Array<{ id: string; canWiden: boolean }> =
        chain.length > 0
            ? chain.map((a, idx) => ({
                  id: a.ID,
                  canWiden: idx > 0 && DoesAgentAllowWidenFromBase(a.Configuration),
              }))
            : [{ id: trimmedId, canWiden: false }];
    const chainIdSet = new UUIDSet(nodes.map((n) => n.id));
    const toolsByAgentId = new Map<string, MJAIAgentClientToolEntity[]>();
    for (const j of catalog.AgentClientTools ?? []) {
        if (j.AgentID && chainIdSet.Has(j.AgentID)) {
            const key = NormalizeUUID(j.AgentID);
            const list = toolsByAgentId.get(key) ?? [];
            list.push(j);
            toolsByAgentId.set(key, list);
        }
    }

    const mergedByToolId = new Map<string, MJAIAgentClientToolEntity>();
    for (let idx = 0; idx < nodes.length; idx++) {
        const { id, canWiden } = nodes[idx];
        const isRoot = idx === 0;
        const rows = toolsByAgentId.get(NormalizeUUID(id)) ?? [];
        for (const row of rows) {
            if (!row.ClientToolDefinitionID) continue;
            const toolKey = NormalizeUUID(row.ClientToolDefinitionID);
            if (isRoot || canWiden || mergedByToolId.has(toolKey)) {
                mergedByToolId.set(toolKey, row);
            }
        }
    }

    const defsById = IndexByUUID(catalog.ClientToolDefinitions ?? [], (d) => d.ID);
    const junctions = Array.from(mergedByToolId.values()).sort((a, b) => (a.Priority ?? 0) - (b.Priority ?? 0));
    const results: MJAIClientToolDefinitionEntity[] = [];
    for (const row of junctions) {
        const def = defsById.Get(row.ClientToolDefinitionID);
        if (def) {
            results.push(def);
        }
    }
    return results;
}

/**
 * Resolves `MJ: AI Agent Configurations` presets strictly from a secondary provider catalog
 * (Astra R14-M3).
 */
export function ResolveSecondaryAgentConfigurationPresets(
    agentId: string,
    catalog: { readonly AgentConfigurations?: ReadonlyArray<MJAIAgentConfigurationEntity> },
    activeOnly = true,
): MJAIAgentConfigurationEntity[] {
    if (!agentId?.trim()) {
        return [];
    }
    return (catalog.AgentConfigurations ?? [])
        .filter((p) => UUIDsEqual(p.AgentID, agentId) && (!activeOnly || p.Status === 'Active'))
        .sort((a, b) => (a.Priority ?? 0) - (b.Priority ?? 0) || (a.Name ?? '').localeCompare(b.Name ?? ''));
}

/** Finds a named active preset for `agentId` (`Name` first, then `DisplayName`) strictly from a secondary provider catalog (Astra R14-M3). */
export function FindSecondaryActiveAgentConfigurationPreset(
    agentId: string,
    presetName: string,
    catalog: { readonly AgentConfigurations?: ReadonlyArray<MJAIAgentConfigurationEntity> },
): MJAIAgentConfigurationEntity | undefined {
    const normalized = presetName?.trim().toLowerCase();
    if (!normalized) {
        return undefined;
    }
    const active = ResolveSecondaryAgentConfigurationPresets(agentId, catalog, true);
    return (
        active.find((p) => p.Name?.trim().toLowerCase() === normalized) ??
        active.find((p) => p.DisplayName?.trim().toLowerCase() === normalized)
    );
}

/** Finds a named active preset (`Name` first, then `DisplayName`, trimmed case-insensitively) from any AI catalog. */
export function FindActivePresetInCatalog(
    catalog: {
        readonly FindActiveAgentConfigurationPreset?: (agentId: string, presetName: string) => MJAIAgentConfigurationEntity | undefined;
        readonly GetAgentConfigurationPresets?: (agentId: string, activeOnly?: boolean) => MJAIAgentConfigurationEntity[];
    },
    agentId: string,
    presetName: string,
): MJAIAgentConfigurationEntity | undefined {
    if (typeof catalog.FindActiveAgentConfigurationPreset === 'function') {
        return catalog.FindActiveAgentConfigurationPreset(agentId, presetName);
    }
    const normalized = presetName?.trim().toLowerCase();
    if (!normalized) {
        return undefined;
    }
    const active = catalog.GetAgentConfigurationPresets?.(agentId, true) ?? [];
    return (
        active.find((p) => p.Name?.trim().toLowerCase() === normalized) ??
        active.find((p) => p.DisplayName?.trim().toLowerCase() === normalized)
    );
}

/**
 * Loads injectable agent notes (`Active` / `Provisional`) and note types strictly from a secondary
 * database `provider` via `RunView.FromMetadataProvider` — never touching primary `AIEngine.Instance`
 * caches or primary vector indices (Astra R14-H1). Fails closed on missing metadata or read error.
 */
export async function LoadSecondaryProviderNotesAndTypes(
    provider: IMetadataProvider,
    contextUser: UserInfo,
): Promise<{ readonly Notes: MJAIAgentNoteEntity[]; readonly NoteTypes: MJAIAgentNoteTypeEntity[] }> {
    if (!provider.EntityByName?.('MJ: AI Agent Notes')) {
        return { Notes: [], NoteTypes: [] };
    }
    try {
        const rv = RunView.FromMetadataProvider(provider);
        const hasNoteTypes = Boolean(provider.EntityByName?.('MJ: AI Agent Note Types'));
        const [notesRes, typesRes] = await Promise.all([
            rv.RunView<MJAIAgentNoteEntity>(
                {
                    EntityName: 'MJ: AI Agent Notes',
                    ExtraFilter: `Status IN ('Active', 'Provisional')`,
                    IgnoreMaxRows: true,
                    SkipTotalRowCount: true,
                    BypassCache: true,
                    ResultType: 'entity_object',
                },
                contextUser,
            ),
            hasNoteTypes
                ? rv.RunView<MJAIAgentNoteTypeEntity>(
                      {
                          EntityName: 'MJ: AI Agent Note Types',
                          IgnoreMaxRows: true,
                          SkipTotalRowCount: true,
                          BypassCache: true,
                          ResultType: 'entity_object',
                      },
                      contextUser,
                  )
                : Promise.resolve({ Success: true, Results: [] as MJAIAgentNoteTypeEntity[], ErrorMessage: '' }),
        ]);
        if (!notesRes.Success) {
            LogError(
                `LoadSecondaryProviderNotesAndTypes: failed reading 'MJ: AI Agent Notes' on secondary provider (suppressing memory injection fail-closed): ${notesRes.ErrorMessage ?? 'unknown error'}`,
            );
            return { Notes: [], NoteTypes: [] };
        }
        return {
            Notes: Array.isArray(notesRes.Results) ? notesRes.Results : [],
            NoteTypes: typesRes.Success && Array.isArray(typesRes.Results) ? typesRes.Results : [],
        };
    } catch (err: unknown) {
        LogError(
            `LoadSecondaryProviderNotesAndTypes: exception reading secondary notes (suppressing memory injection fail-closed): ${err instanceof Error ? err.message : String(err)}`,
        );
        return { Notes: [], NoteTypes: [] };
    }
}

/**
 * Loads active agent examples strictly from a secondary database `provider` via
 * `RunView.FromMetadataProvider` — never touching primary `AIEngine.Instance` (Astra R14-H1).
 */
export async function LoadSecondaryProviderExamples(
    provider: IMetadataProvider,
    contextUser: UserInfo,
): Promise<MJAIAgentExampleEntity[]> {
    if (!provider.EntityByName?.('MJ: AI Agent Examples')) {
        return [];
    }
    try {
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<MJAIAgentExampleEntity>(
            {
                EntityName: 'MJ: AI Agent Examples',
                ExtraFilter: `Status = 'Active'`,
                IgnoreMaxRows: true,
                SkipTotalRowCount: true,
                BypassCache: true,
                ResultType: 'entity_object',
            },
            contextUser,
        );
        if (!res.Success) {
            LogError(
                `LoadSecondaryProviderExamples: failed reading 'MJ: AI Agent Examples' on secondary provider (suppressing example injection fail-closed): ${res.ErrorMessage ?? 'unknown error'}`,
            );
            return [];
        }
        return Array.isArray(res.Results) ? res.Results : [];
    } catch (err: unknown) {
        LogError(
            `LoadSecondaryProviderExamples: exception reading secondary examples (suppressing example injection fail-closed): ${err instanceof Error ? err.message : String(err)}`,
        );
        return [];
    }
}

/** Parses `Configuration` JSON on an agent node safely for payload-path cascade checks. */
export function ParseAgentPayloadCascadeConfig(raw: string | null | undefined): IAgentConfiguration | null {
    return ParseAgentConfiguration(raw);
}

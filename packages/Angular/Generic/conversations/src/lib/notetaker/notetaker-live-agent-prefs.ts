import {
    CARDS_CHANNEL_CLIENT_PLUGIN_CLASS,
    CARDS_CHANNEL_KEY,
    type MJAIAgentEntityExtended,
} from '@memberjunction/ai-core-plus';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { DefaultAgentResolver } from '@memberjunction/conversations-runtime';
import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { InstanceConfigEngine, UserInfoEngine } from '@memberjunction/core-entities';
import { EscapeSQLString, IsValidUUID, SafeJSONParse, UUIDsEqual, UUIDSet } from '@memberjunction/global';
import type {
    INotetakerAudioTap,
    RealtimeSessionStartOptions,
} from '@memberjunction/realtime-runtime';
import { ARTIFACT_WORKSPACE_CLIENT_PLUGIN_CLASS } from '../components/realtime/artifact-workspace/artifact-workspace-types';
import { INTERACTIVE_COMPONENT_CLIENT_PLUGIN_CLASS } from '../components/realtime/interactive-component/interactive-component-types';

/** ClassFactory key for the `Whiteboard` realtime channel client plugin. */
export const WHITEBOARD_CHANNEL_CLIENT_PLUGIN_CLASS = 'RealtimeWhiteboardChannel';

/** `MJ: Instance Configurations` key governing Live Call Agent availability org-wide (fail-closed `false`). */
export const NOTETAKER_LIVE_CALL_AGENT_ORG_CONFIG_KEY = 'Notetaker.LiveCallAgent.Enabled';

/** `MJ: User Settings` key storing the user's selected Live Call Agent UUID list (lead agent first). */
export const NOTETAKER_LIVE_AGENT_SELECTED_IDS_PREF_KEY = 'mj.notetaker.liveCallAgent.selectedAgentIds.v1';

/** `MJ: User Settings` key storing whether Live Call Agent auto-joins when Notetaker recording starts. */
export const NOTETAKER_LIVE_AGENT_AUTO_JOIN_PREF_KEY = 'mj.notetaker.liveCallAgent.autoJoin.v1';

/** Stable `MJ: Applications.ID` of the Notetaker Explorer application. */
export const NOTETAKER_APPLICATION_ID = '45869FB3-9BB8-475A-803B-E9F4510CF150';

/** Channels permitted in Notetaker Studio's silent Live Call Agent surface (Cards open-on-start; Whiteboard/ArtifactWorkspace/InteractiveComponent on-demand). */
export const NOTETAKER_LIVE_CALL_ALLOWED_CHANNELS: readonly string[] = Object.freeze([
    CARDS_CHANNEL_KEY,
    'Whiteboard',
    'ArtifactWorkspace',
    'InteractiveComponent',
    'ClientContextChannel',
]);

/** Minimal subset of `DefaultAgentResolver` accepted for test injection. */
export interface NotetakerDefaultAgentResolverLike {
    ResolveWithDetails(options?: {
        explicitAgentId?: string | null;
        applicationId?: string | null;
        contextUser?: UserInfo;
        provider?: IMetadataProvider;
    }): Promise<{ agent: MJAIAgentEntityExtended }>;
}

/**
 * Checks whether the organization enables Live Call Agent inside Notetaker Studio.
 * Strictly fail-closed (`false` default) when the config key is absent or engine is unloaded.
 * When `override` is an explicit boolean (e.g. Storybook or unit tests), it takes precedence.
 */
export function IsNotetakerLiveCallAgentEnabledByOrg(
    provider?: IMetadataProvider | null,
    override?: boolean | null,
): boolean {
    if (typeof override === 'boolean') {
        return override;
    }
    try {
        const engine =
            provider && typeof InstanceConfigEngine.GetProviderInstance === 'function'
                ? (InstanceConfigEngine.GetProviderInstance<InstanceConfigEngine>(
                      provider,
                      InstanceConfigEngine,
                  ) as InstanceConfigEngine)
                : InstanceConfigEngine.Instance;
        if (!engine || typeof engine.GetBoolean !== 'function') {
            return false;
        }
        return engine.GetBoolean(NOTETAKER_LIVE_CALL_AGENT_ORG_CONFIG_KEY, false);
    } catch {
        return false;
    }
}

/**
 * Filters cached AI agents to active, directly runnable non-realtime target agents that
 * `contextUser` has permission to run (consistent with `RealtimeAgentPickerComponent` and
 * `DefaultAgentResolver`).
 */
export function FilterRunnableNotetakerAgents(
    agents: ReadonlyArray<MJAIAgentEntityExtended>,
    contextUser?: UserInfo | null,
    aiEngine?: Pick<AIEngineBase, 'CanUserRunAgentSync'> | null,
): MJAIAgentEntityExtended[] {
    const runnable: MJAIAgentEntityExtended[] = [];
    for (const agent of agents) {
        if (!agent || !agent.ID) {
            continue;
        }
        if (agent.Status !== undefined && agent.Status !== 'Active') {
            continue;
        }
        if (agent.InstantiationMode === 'Required') {
            continue;
        }
        if (agent.ParentID) {
            continue;
        }
        if ((agent.Type ?? '').trim().toLowerCase() === 'realtime') {
            continue;
        }
        if (contextUser && aiEngine && typeof aiEngine.CanUserRunAgentSync === 'function') {
            if (!aiEngine.CanUserRunAgentSync(agent, contextUser)) {
                continue;
            }
        }
        runnable.push(agent);
    }
    return runnable.sort((a, b) => (a.Name ?? '').localeCompare(b.Name ?? ''));
}

/** Parses persisted JSON array of selected agent UUIDs, deduplicating case-insensitively. */
export function ParseSelectedLiveAgentIds(raw: string | null | undefined): string[] {
    if (!raw || typeof raw !== 'string') {
        return [];
    }
    const parsed = SafeJSONParse<unknown>(raw, false);
    if (!Array.isArray(parsed)) {
        return [];
    }
    const seen = new UUIDSet();
    const out: string[] = [];
    for (const item of parsed) {
        if (typeof item !== 'string') {
            continue;
        }
        const trimmed = item.trim();
        if (!IsValidUUID(trimmed) || seen.Has(trimmed)) {
            continue;
        }
        seen.Add(trimmed);
        out.push(trimmed);
    }
    return out;
}

/** Serializes selected agent UUIDs for `UserInfoEngine` persistence. */
export function SerializeSelectedLiveAgentIds(ids: ReadonlyArray<string>): string {
    const seen = new UUIDSet();
    const clean: string[] = [];
    for (const id of ids) {
        const trimmed = id?.trim() ?? '';
        if (IsValidUUID(trimmed) && !seen.Has(trimmed)) {
            seen.Add(trimmed);
            clean.push(trimmed);
        }
    }
    return JSON.stringify(clean);
}

/** Parses persisted `'true'`/`'false'` auto-join preference (defaults to `false`). */
export function ParseAutoJoinLiveAgentPref(raw: string | null | undefined): boolean {
    return (raw ?? '').trim().toLowerCase() === 'true';
}

/** Outcome of resolving the Notetaker Studio Live Call Agent selection & preferences. */
export interface ResolvedNotetakerLiveAgentState {
    RunnableAgents: MJAIAgentEntityExtended[];
    DefaultAgentId: string | null;
    SelectedAgentIds: string[];
    AutoJoin: boolean;
}

/**
 * Resolves runnable agents, the user's canonical default agent via {@link DefaultAgentResolver},
 * and persisted multi-agent + auto-join preferences from `UserInfoEngine`.
 */
export async function ResolveNotetakerLiveAgentState(options: {
    Provider: IMetadataProvider;
    ContextUser?: UserInfo | null;
    Resolver?: NotetakerDefaultAgentResolverLike;
}): Promise<ResolvedNotetakerLiveAgentState> {
    const provider = options.Provider;
    const contextUser = options.ContextUser ?? provider.CurrentUser ?? undefined;

    const aiEngine = getProviderAIEngine(provider);
    try {
        await aiEngine.Config(false, contextUser, provider);
    } catch {
        // Continue with whatever agents are already cached.
    }

    const rawAgents = aiEngine.ReadableAgents ?? aiEngine.Agents ?? [];
    const runnableAgents = FilterRunnableNotetakerAgents(rawAgents, contextUser, aiEngine);

    const userEngine = getProviderUserInfoEngine(provider);
    if (userEngine && !userEngine.Loaded) {
        try {
            await userEngine.Config(false, contextUser, provider);
        } catch {
            // Continue with defaults when settings engine is unavailable.
        }
    }

    const defaultAgentId = await resolveDefaultAgentId(
        runnableAgents,
        provider,
        contextUser,
        options.Resolver ?? new DefaultAgentResolver(),
    );

    const runnableIdSet = new UUIDSet(runnableAgents.map((a) => a.ID));
    const persistedRaw = safeReadUserSetting(userEngine, NOTETAKER_LIVE_AGENT_SELECTED_IDS_PREF_KEY);
    const persistedIds = ParseSelectedLiveAgentIds(persistedRaw).filter((id) => runnableIdSet.Has(id));

    const selectedAgentIds =
        persistedIds.length > 0
            ? persistedIds
            : defaultAgentId
              ? [defaultAgentId]
              : runnableAgents.length > 0
                ? [runnableAgents[0].ID]
                : [];

    const autoJoin = ParseAutoJoinLiveAgentPref(
        safeReadUserSetting(userEngine, NOTETAKER_LIVE_AGENT_AUTO_JOIN_PREF_KEY),
    );

    return {
        RunnableAgents: runnableAgents,
        DefaultAgentId: defaultAgentId,
        SelectedAgentIds: selectedAgentIds,
        AutoJoin: autoJoin,
    };
}

/** Persists selected agent IDs strictly via `UserInfoEngine` (never `localStorage`). */
export function PersistNotetakerSelectedLiveAgentIds(
    ids: ReadonlyArray<string>,
    provider?: IMetadataProvider | null,
): void {
    try {
        const engine = getProviderUserInfoEngine(provider);
        engine?.SetSettingDebounced(
            NOTETAKER_LIVE_AGENT_SELECTED_IDS_PREF_KEY,
            SerializeSelectedLiveAgentIds(ids),
        );
    } catch {
        // Non-fatal: UI selection still updates in memory.
    }
}

/** Persists auto-join preference strictly via `UserInfoEngine` (never `localStorage`). */
export function PersistNotetakerAutoJoinLiveAgent(
    autoJoin: boolean,
    provider?: IMetadataProvider | null,
): void {
    try {
        const engine = getProviderUserInfoEngine(provider);
        engine?.SetSettingDebounced(NOTETAKER_LIVE_AGENT_AUTO_JOIN_PREF_KEY, String(autoJoin));
    } catch {
        // Non-fatal: UI toggle still updates in memory.
    }
}

/**
 * Builds `configOverridesJson` passing additional selected colleague agents (`selectedAgents.slice(1)`)
 * into `realtime.allowedAgents` so `RealtimeClientSessionService` routes multi-agent delegation
 * cleanly under one silent listener. Returns `null` when only a single lead agent is selected.
 */
export function BuildLiveCallAgentConfigOverridesJson(
    selectedAgents: ReadonlyArray<MJAIAgentEntityExtended>,
): string | null {
    if (selectedAgents.length <= 1) {
        return null;
    }
    const colleagues = selectedAgents.slice(1).map((agent) => ({
        agentId: agent.ID,
        label: agent.Name,
    }));
    return JSON.stringify({
        realtime: {
            allowedAgents: colleagues,
        },
    });
}

/**
 * Builds the narrowed `RealtimeSessionStartOptions` for Notetaker Studio's silent Live Call Agent:
 * listen-only output, read-only tool policy, Cards open-on-start, secondary visual channels
 * (Whiteboard, ArtifactWorkspace, InteractiveComponent) explicitly registered on-demand (overriding
 * Whiteboard's `open-on-start` default and opting in `InteractiveComponent`), and the external
 * dual-track audio tap from `BrowserNotetakerMediaHost`.
 */
export function BuildLiveCallAgentStartOptions(
    externalAudioTap: INotetakerAudioTap | null,
): RealtimeSessionStartOptions {
    return {
        OutputMode: 'listen-only',
        ListenOnly: {
            TurnCadence: 'transcript-cadence',
        },
        HostNarrowing: {
            Channels: {
                Only: [...NOTETAKER_LIVE_CALL_ALLOWED_CHANNELS],
            },
            OutputMode: 'listen-only',
            ToolPolicy: 'read-only',
        },
        HostChannels: [
            {
                ClientPluginClass: CARDS_CHANNEL_CLIENT_PLUGIN_CLASS,
                DisplayPolicy: 'open-on-start',
            },
            {
                ClientPluginClass: WHITEBOARD_CHANNEL_CLIENT_PLUGIN_CLASS,
                DisplayPolicy: 'on-demand',
            },
            {
                ClientPluginClass: ARTIFACT_WORKSPACE_CLIENT_PLUGIN_CLASS,
                DisplayPolicy: 'on-demand',
            },
            {
                ClientPluginClass: INTERACTIVE_COMPONENT_CLIENT_PLUGIN_CLASS,
                DisplayPolicy: 'on-demand',
            },
        ],
        ...(externalAudioTap ? { ExternalAudioTap: externalAudioTap } : {}),
    };
}

/**
 * Builds interactive (non-listen-only) `RealtimeSessionStartOptions` for post-call debriefing
 * from a completed Notetaker session's linked `LiveAgentSessionID`.
 *
 * Explicitly requests `'audio-and-text'` output without `'listen-only'` narrowing so the user can
 * speak or chat two-way with the call's agent (hydrated with prior call context & Cards state).
 */
export function BuildPostCallDebriefStartOptions(): RealtimeSessionStartOptions {
    return {
        OutputMode: 'audio-and-text',
        HostChannels: [
            {
                ClientPluginClass: CARDS_CHANNEL_CLIENT_PLUGIN_CLASS,
                DisplayPolicy: 'open-on-start',
            },
        ],
    };
}

/**
 * Extracts the target agent UUID from a linked `MJ: AI Agent Sessions` row's `Config` JSON
 * (`targetAgentID`), falling back to the row's `AgentID` when valid.
 */
export function ParseAgentSessionTargetAgentId(
    configJson: string | null | undefined,
    fallbackAgentId?: string | null,
): string | null {
    if (typeof configJson === 'string' && configJson.trim().length > 0) {
        const parsed = SafeJSONParse<Record<string, unknown>>(configJson, false);
        const candidate = parsed?.['targetAgentID'];
        if (typeof candidate === 'string' && IsValidUUID(candidate.trim())) {
            return candidate.trim();
        }
    }
    if (typeof fallbackAgentId === 'string' && IsValidUUID(fallbackAgentId.trim())) {
        return fallbackAgentId.trim();
    }
    return null;
}

/** Maximum forward `LastSessionID` hops walked when assembling a Notetaker debrief chain (guards against cycles). */
const MAX_AGENT_SESSION_CHAIN_HOPS = 25;

/** One session leg in a Notetaker meeting's forward `LastSessionID` chain (`Live Call` -> `Debrief #1` -> ...). */
export interface NotetakerAgentSessionChainItem {
    SessionID: string;
    LastSessionID: string | null;
    AgentID: string | null;
    AgentName: string | null;
    CreatedAt: Date | null;
    ClosedAt: Date | null;
    /** Zero-based position in the chain (`0` = original Live Call, `1` = Debrief #1, ...). */
    ChainIndex: number;
    /** Human-friendly label (`Live Call`, `Debrief #1`, `Debrief #2`, ...). */
    Label: string;
    /** Compact local time label (e.g. `6:56 AM`) when `CreatedAt` is available. */
    TimeLabel: string;
}

interface AgentSessionChainQueryRow {
    ID: string;
    AgentID: string | null;
    Agent: string | null;
    LastSessionID: string | null;
    ClosedAt: Date | string | null;
    __mj_CreatedAt: Date | string | null;
}

function parseOptionalDate(raw: Date | string | null | undefined): Date | null {
    if (!raw) {
        return null;
    }
    const parsed = raw instanceof Date ? raw : new Date(raw);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function formatChainTimeLabel(date: Date | null): string {
    if (!date) {
        return '';
    }
    return date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

function buildChainItem(row: AgentSessionChainQueryRow, chainIndex: number): NotetakerAgentSessionChainItem {
    const createdAt = parseOptionalDate(row.__mj_CreatedAt);
    return {
        SessionID: row.ID,
        LastSessionID: row.LastSessionID?.trim() || null,
        AgentID: row.AgentID?.trim() || null,
        AgentName: row.Agent?.trim() || null,
        CreatedAt: createdAt,
        ClosedAt: parseOptionalDate(row.ClosedAt),
        ChainIndex: chainIndex,
        Label: chainIndex === 0 ? 'Live Call' : `Debrief #${chainIndex}`,
        TimeLabel: formatChainTimeLabel(createdAt),
    };
}

/**
 * Walks the forward `LastSessionID` chain rooted at a Notetaker session's `LiveAgentSessionID`
 * (`Live Call` -> `Debrief #1` -> `Debrief #2` ...) using `RunView.FromMetadataProvider(provider)`.
 * Deduplicates with `UUIDSet` and stops on empty frontier or cycle guard.
 */
export async function LoadNotetakerAgentSessionChain(
    rootSessionId: string | null | undefined,
    provider: IMetadataProvider,
    contextUser?: UserInfo | null,
): Promise<NotetakerAgentSessionChainItem[]> {
    const trimmedRoot = rootSessionId?.trim() || '';
    if (!IsValidUUID(trimmedRoot)) {
        return [];
    }

    const user = contextUser ?? provider.CurrentUser ?? undefined;
    const rv = RunView.FromMetadataProvider(provider);
    const fields = ['ID', 'AgentID', 'Agent', 'LastSessionID', 'ClosedAt', '__mj_CreatedAt'];

    const rootRes = await rv.RunView<AgentSessionChainQueryRow>(
        {
            EntityName: 'MJ: AI Agent Sessions',
            ExtraFilter: `ID = '${EscapeSQLString(trimmedRoot)}'`,
            Fields: fields,
            MaxRows: 1,
            ResultType: 'simple',
        },
        user,
    );
    const rootRow: AgentSessionChainQueryRow =
        rootRes.Success && rootRes.Results && rootRes.Results.length > 0
            ? rootRes.Results[0]
            : {
                  ID: trimmedRoot,
                  AgentID: null,
                  Agent: null,
                  LastSessionID: null,
                  ClosedAt: null,
                  __mj_CreatedAt: null,
              };

    const visited = new UUIDSet([rootRow.ID]);
    const orderedRows: AgentSessionChainQueryRow[] = [rootRow];
    let frontier: string[] = [rootRow.ID];

    for (let hop = 0; hop < MAX_AGENT_SESSION_CHAIN_HOPS && frontier.length > 0; hop++) {
        const inClause = frontier.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
        const childRes = await rv.RunView<AgentSessionChainQueryRow>(
            {
                EntityName: 'MJ: AI Agent Sessions',
                ExtraFilter: `LastSessionID IN (${inClause})`,
                OrderBy: '__mj_CreatedAt ASC',
                Fields: fields,
                ResultType: 'simple',
            },
            user,
        );
        if (!childRes.Success || !childRes.Results || childRes.Results.length === 0) {
            break;
        }
        const nextFrontier: string[] = [];
        for (const row of childRes.Results) {
            if (!row?.ID || visited.Has(row.ID)) {
                continue;
            }
            visited.Add(row.ID);
            orderedRows.push(row);
            nextFrontier.push(row.ID);
        }
        frontier = nextFrontier;
    }

    return orderedRows.map((row, idx) => buildChainItem(row, idx));
}

function getProviderAIEngine(provider?: IMetadataProvider | null): AIEngineBase {
    if (provider && typeof AIEngineBase.GetProviderInstance === 'function') {
        return AIEngineBase.GetProviderInstance<AIEngineBase>(provider, AIEngineBase) as AIEngineBase;
    }
    return AIEngineBase.Instance;
}

function getProviderUserInfoEngine(provider?: IMetadataProvider | null): UserInfoEngine | null {
    if (!UserInfoEngine) {
        return null;
    }
    if (provider && typeof UserInfoEngine.GetProviderInstance === 'function') {
        return UserInfoEngine.GetProviderInstance<UserInfoEngine>(provider, UserInfoEngine) as UserInfoEngine;
    }
    return UserInfoEngine.Instance ?? null;
}

function safeReadUserSetting(engine: UserInfoEngine | null, key: string): string | null {
    try {
        return engine && typeof engine.GetSetting === 'function' ? engine.GetSetting(key) ?? null : null;
    } catch {
        return null;
    }
}

async function resolveDefaultAgentId(
    runnableAgents: ReadonlyArray<MJAIAgentEntityExtended>,
    provider: IMetadataProvider,
    contextUser: UserInfo | undefined,
    resolver: NotetakerDefaultAgentResolverLike,
): Promise<string | null> {
    try {
        const result = await resolver.ResolveWithDetails({
            applicationId: NOTETAKER_APPLICATION_ID,
            contextUser,
            provider,
        });
        if (result?.agent?.ID && runnableAgents.some((a) => UUIDsEqual(a.ID, result.agent.ID))) {
            return result.agent.ID;
        }
    } catch {
        // Fall through to first runnable agent when org/app/Sage fallback is absent.
    }
    return runnableAgents[0]?.ID ?? null;
}

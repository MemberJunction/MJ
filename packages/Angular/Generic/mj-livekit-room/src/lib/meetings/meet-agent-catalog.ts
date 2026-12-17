import type { IMetadataProvider } from '@memberjunction/core';
import type { MJAIAgentEntity, MJAIAgentTypeEntity } from '@memberjunction/core-entities';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { UUIDsEqual } from '@memberjunction/global';

/** One AI agent a meeting can call into the room — what the agent pickers list. */
export interface MeetAgentOption {
  ID: string;
  Name: string;
  /** Short description shown as a single truncated line under the name. */
  Description?: string | null;
  /**
   * Whether a user may pick a Realtime model for this agent (the effective `realtime.allowUserModelOverride` across the
   * co-agent's type, the co-agent and this target). Absent means allowed (`true`).
   */
  AllowModelOverride?: boolean;
  /**
   * The agent's configured Realtime model (the effective `realtime.modelID` / `realtime.modelPreference` across the
   * co-agent's type, the co-agent and this target — an `MJ: AI Models` ID or name), or `null` when none is configured.
   * With "Default model" chosen, the voice picker offers this model's voices.
   */
  DefaultModelId?: string | null;
}

/**
 * What a meeting needs to bring AI agents into a room. A room agent is two agents: the Realtime **co-agent** is the voice
 * that joins the room (`AgentID` on `StartAgentRoomSession`), and the **target** is the agent it speaks for
 * (`TargetAgentID`). The server refuses a start without an `AgentID`, so a host must always send the co-agent's id.
 */
export interface MeetAgentCatalog {
  /** The active Realtime co-agent that voices the target, or `null` when none is configured. */
  CoAgentID: string | null;
  /** The agents a user can call: every active agent except the Realtime co-agents, sorted by name. */
  Targets: MeetAgentOption[];
}

/** The agent fields the catalog reads (`TypeConfiguration` optional: absent reads as no realtime policy). */
export type MeetAgentCatalogAgent = Pick<MJAIAgentEntity, 'ID' | 'Name' | 'Description' | 'Status' | 'TypeID'> &
  Partial<Pick<MJAIAgentEntity, 'TypeConfiguration'>>;
/** The agent-type fields the catalog reads (`DefaultConfiguration` optional: absent reads as no realtime policy). */
export type MeetAgentCatalogAgentType = Pick<MJAIAgentTypeEntity, 'ID' | 'Name'> & Partial<Pick<MJAIAgentTypeEntity, 'DefaultConfiguration'>>;

/**
 * The `realtime.allowUserModelOverride` a configuration JSON layer declares, or `undefined` when it declares none (absent,
 * blank, malformed, or not a boolean) — tolerant like `ParseRealtimeTypeConfiguration` in `@memberjunction/ai-agents`.
 */
function readAllowUserModelOverride(json: string | null | undefined): boolean | undefined {
  if (!json || !json.trim()) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(json);
    if (!isJsonObject(parsed) || !isJsonObject(parsed['realtime'])) {
      return undefined;
    }
    const value = parsed['realtime']['allowUserModelOverride'];
    return typeof value === 'boolean' ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The Realtime model a configuration JSON layer declares — `realtime.modelID`, else the server's
 * `realtime.modelPreference` (an `MJ: AI Models` ID or name) — trimmed, or `undefined` when it declares none.
 */
function readRealtimeModelPreference(json: string | null | undefined): string | undefined {
  if (!json || !json.trim()) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(json);
    if (!isJsonObject(parsed) || !isJsonObject(parsed['realtime'])) {
      return undefined;
    }
    const realtime = parsed['realtime'];
    for (const key of ['modelID', 'modelPreference']) {
      const value = realtime[key];
      if (typeof value === 'string' && value.trim()) {
        return value.trim();
      }
    }
    return undefined;
  } catch {
    return undefined;
  }
}

/**
 * The agent's effective Realtime model across the same layers the server merges (co-agent type default < co-agent <
 * target; a later layer that declares a model wins), or `null` when no layer declares one.
 */
export function ResolveAgentDefaultModelId(
  coAgentTypeConfig: string | null | undefined,
  coAgentConfig: string | null | undefined,
  targetAgentConfig: string | null | undefined,
): string | null {
  let model: string | null = null;
  for (const layer of [coAgentTypeConfig, coAgentConfig, targetAgentConfig]) {
    model = readRealtimeModelPreference(layer) ?? model;
  }
  return model;
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Whether a user may override the Realtime model for an agent, from the same layers the server merges (co-agent type
 * default < co-agent < target; a later layer that declares the flag wins). A layer that says
 * `realtime.allowUserModelOverride: false` turns the model picker off unless a higher layer turns it back on; absent or
 * malformed JSON means allowed, matching `realtime-coagent-config.ts`.
 */
export function IsAgentModelOverrideAllowed(
  coAgentTypeConfig: string | null | undefined,
  coAgentConfig: string | null | undefined,
  targetAgentConfig: string | null | undefined,
): boolean {
  let allowed = true;
  for (const layer of [coAgentTypeConfig, coAgentConfig, targetAgentConfig]) {
    const declared = readAllowUserModelOverride(layer);
    if (declared !== undefined) {
      allowed = declared;
    }
  }
  return allowed;
}

/** The agent type whose agents voice other agents in a room (they are never call targets themselves). */
const REALTIME_AGENT_TYPE_NAME = 'realtime';

/**
 * Splits the active agents into the Realtime co-agent (the voice that joins the room) and the targets a user can call.
 * Pure: the caller supplies the agent and agent-type rows.
 */
export function BuildMeetAgentCatalog(
  agents: readonly MeetAgentCatalogAgent[],
  agentTypes: readonly MeetAgentCatalogAgentType[],
): MeetAgentCatalog {
  const realtimeType = agentTypes.find((t) => (t.Name ?? '').trim().toLowerCase() === REALTIME_AGENT_TYPE_NAME);
  const active = agents.filter((a) => a.Status === 'Active');
  const isRealtime = (a: MeetAgentCatalogAgent): boolean => Boolean(realtimeType && UUIDsEqual(a.TypeID, realtimeType.ID));
  const coAgent = active.find(isRealtime) ?? null;
  const targets = active
    .filter((a) => !isRealtime(a))
    .map((a) => ({
      ID: a.ID,
      Name: a.Name ?? a.ID,
      Description: a.Description ?? null,
      AllowModelOverride: IsAgentModelOverrideAllowed(realtimeType?.DefaultConfiguration, coAgent?.TypeConfiguration, a.TypeConfiguration),
      DefaultModelId: ResolveAgentDefaultModelId(realtimeType?.DefaultConfiguration, coAgent?.TypeConfiguration, a.TypeConfiguration),
    }))
    .sort((a, b) => a.Name.localeCompare(b.Name));
  return { CoAgentID: coAgent?.ID ?? null, Targets: targets };
}

/** The options whose name or description contains `query` (case-insensitive); all of them for a blank query. */
export function FilterMeetAgentOptions(options: readonly MeetAgentOption[], query: string | null | undefined): MeetAgentOption[] {
  const needle = (query ?? '').trim().toLowerCase();
  if (!needle) {
    return [...options];
  }
  return options.filter((o) => o.Name.toLowerCase().includes(needle) || (o.Description ?? '').toLowerCase().includes(needle));
}

/**
 * Loads the catalog from the provider's AI engine cache (already loaded in most sessions, so usually no query).
 * Never throws: a load failure is logged by the engine and yields an empty catalog.
 */
export async function LoadMeetAgentCatalog(provider: IMetadataProvider): Promise<MeetAgentCatalog> {
  try {
    const engine = AIEngineBase.GetProviderInstance(provider, AIEngineBase) as AIEngineBase;
    await engine.EnsureLoaded(undefined, provider);
    return BuildMeetAgentCatalog(engine.Agents, engine.AgentTypes);
  } catch {
    return { CoAgentID: null, Targets: [] };
  }
}

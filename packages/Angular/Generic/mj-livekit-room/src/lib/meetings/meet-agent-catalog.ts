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

/** The agent fields the catalog reads. */
export type MeetAgentCatalogAgent = Pick<MJAIAgentEntity, 'ID' | 'Name' | 'Description' | 'Status' | 'TypeID'>;
/** The agent-type fields the catalog reads. */
export type MeetAgentCatalogAgentType = Pick<MJAIAgentTypeEntity, 'ID' | 'Name'>;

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
    .map((a) => ({ ID: a.ID, Name: a.Name ?? a.ID, Description: a.Description ?? null }))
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

/**
 * @fileoverview Pure-TS AI agent catalog resolution for LiveKit meetings (Realtime co-agent
 * + callable target agents). Zero Angular, zero DOM.
 */

import type { IMetadataProvider } from '@memberjunction/core';
import type { MJAIAgentEntity, MJAIAgentTypeEntity } from '@memberjunction/core-entities';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { UUIDsEqual } from '@memberjunction/global';

/** One AI agent a meeting can call into the room. */
export interface MeetAgentOption {
  ID: string;
  Name: string;
  Description?: string | null;
  AllowModelOverride?: boolean;
  DefaultModelId?: string | null;
}

/** What a meeting needs to bring AI agents into a room: Realtime co-agent + callable targets. */
export interface MeetAgentCatalog {
  CoAgentID: string | null;
  Targets: MeetAgentOption[];
}

export type MeetAgentCatalogAgent = Pick<MJAIAgentEntity, 'ID' | 'Name' | 'Description' | 'Status' | 'TypeID'> &
  Partial<Pick<MJAIAgentEntity, 'TypeConfiguration'>>;

export type MeetAgentCatalogAgentType = Pick<MJAIAgentTypeEntity, 'ID' | 'Name'> &
  Partial<Pick<MJAIAgentTypeEntity, 'DefaultConfiguration'>>;

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readAllowUserModelOverride(json: string | null | undefined): boolean | undefined {
  if (!json || !json.trim()) return undefined;
  try {
    const parsed: unknown = JSON.parse(json);
    if (!isJsonObject(parsed) || !isJsonObject(parsed['realtime'])) return undefined;
    const value = parsed['realtime']['allowUserModelOverride'];
    return typeof value === 'boolean' ? value : undefined;
  } catch {
    return undefined;
  }
}

function readRealtimeModelPreference(json: string | null | undefined): string | undefined {
  if (!json || !json.trim()) return undefined;
  try {
    const parsed: unknown = JSON.parse(json);
    if (!isJsonObject(parsed) || !isJsonObject(parsed['realtime'])) return undefined;
    const realtime = parsed['realtime'];
    for (const key of ['modelID', 'modelPreference']) {
      const value = realtime[key];
      if (typeof value === 'string' && value.trim()) return value.trim();
    }
    return undefined;
  } catch {
    return undefined;
  }
}

/** The agent's effective Realtime model across co-agent type < co-agent < target layers. */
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

/** Whether a user may override the Realtime model for an agent across configuration layers. */
export function IsAgentModelOverrideAllowed(
  coAgentTypeConfig: string | null | undefined,
  coAgentConfig: string | null | undefined,
  targetAgentConfig: string | null | undefined,
): boolean {
  let allowed = true;
  for (const layer of [coAgentTypeConfig, coAgentConfig, targetAgentConfig]) {
    const declared = readAllowUserModelOverride(layer);
    if (declared !== undefined) allowed = declared;
  }
  return allowed;
}

const REALTIME_AGENT_TYPE_NAME = 'realtime';

/** Splits active agents into the Realtime co-agent and callable target agents. */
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

/** Filters agent options by name or description substring (case-insensitive). */
export function FilterMeetAgentOptions(options: readonly MeetAgentOption[], query: string | null | undefined): MeetAgentOption[] {
  const needle = (query ?? '').trim().toLowerCase();
  if (!needle) return [...options];
  return options.filter((o) => o.Name.toLowerCase().includes(needle) || (o.Description ?? '').toLowerCase().includes(needle));
}

/** Loads the catalog from the provider's `AIEngineBase` cache (never throws). */
export async function LoadMeetAgentCatalog(provider: IMetadataProvider): Promise<MeetAgentCatalog> {
  try {
    const engine = AIEngineBase.GetProviderInstance(provider, AIEngineBase) as AIEngineBase;
    await engine.EnsureLoaded(undefined, provider);
    return BuildMeetAgentCatalog(engine.Agents, engine.AgentTypes);
  } catch {
    return { CoAgentID: null, Targets: [] };
  }
}

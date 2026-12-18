/**
 * Thin Angular-layer facade over `@memberjunction/mj-livekit-core` Meet agent catalog helpers.
 */
import type { IMetadataProvider } from '@memberjunction/core';
import {
  BuildMeetAgentCatalog as CoreBuildMeetAgentCatalog,
  FilterMeetAgentOptions as CoreFilterMeetAgentOptions,
  IsAgentModelOverrideAllowed as CoreIsAgentModelOverrideAllowed,
  LoadMeetAgentCatalog as CoreLoadMeetAgentCatalog,
  ResolveAgentDefaultModelId as CoreResolveAgentDefaultModelId,
  type MeetAgentCatalog as CoreMeetAgentCatalog,
  type MeetAgentCatalogAgent as CoreMeetAgentCatalogAgent,
  type MeetAgentCatalogAgentType as CoreMeetAgentCatalogAgentType,
  type MeetAgentOption as CoreMeetAgentOption,
} from '@memberjunction/mj-livekit-core';

export type MeetAgentOption = CoreMeetAgentOption;
export type MeetAgentCatalog = CoreMeetAgentCatalog;
export type MeetAgentCatalogAgent = CoreMeetAgentCatalogAgent;
export type MeetAgentCatalogAgentType = CoreMeetAgentCatalogAgentType;

export function ResolveAgentDefaultModelId(
  coAgentTypeConfig: string | null | undefined,
  coAgentConfig: string | null | undefined,
  targetAgentConfig: string | null | undefined,
): string | null {
  return CoreResolveAgentDefaultModelId(coAgentTypeConfig, coAgentConfig, targetAgentConfig);
}

export function IsAgentModelOverrideAllowed(
  coAgentTypeConfig: string | null | undefined,
  coAgentConfig: string | null | undefined,
  targetAgentConfig: string | null | undefined,
): boolean {
  return CoreIsAgentModelOverrideAllowed(coAgentTypeConfig, coAgentConfig, targetAgentConfig);
}

export function BuildMeetAgentCatalog(
  agents: readonly MeetAgentCatalogAgent[],
  agentTypes: readonly MeetAgentCatalogAgentType[],
): MeetAgentCatalog {
  return CoreBuildMeetAgentCatalog(agents, agentTypes);
}

export function FilterMeetAgentOptions(options: readonly MeetAgentOption[], query: string | null | undefined): MeetAgentOption[] {
  return CoreFilterMeetAgentOptions(options, query);
}

export function LoadMeetAgentCatalog(provider: IMetadataProvider): Promise<MeetAgentCatalog> {
  return CoreLoadMeetAgentCatalog(provider);
}

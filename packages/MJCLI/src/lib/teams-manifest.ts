/**
 * Helpers for `mj teams manifest`: read the Teams bot settings from mj.config.cjs, choose the agents
 * that get a command (the same rule the Teams bot uses), and find the bot app ID.
 */
import { AIAgentPermissionHelper } from '@memberjunction/ai-engine-base';
import { RunView, type UserInfo } from '@memberjunction/core';
import type { MJAIAgentEntity } from '@memberjunction/core-entities';
import { UUIDSet } from '@memberjunction/global';

/** The `DriverClass` of the Teams bot entry in `serverExtensions[]`. */
export const TEAMS_EXTENSION_DRIVER_CLASS = 'TeamsMessagingExtension';

/** The Teams bot settings that the manifest needs. */
export interface TeamsBotSettings {
  MicrosoftAppId?: string;
  AllowedAgentIDs?: string[];
}

/** The agent fields that the manifest and the bot's agent rule need. */
export type TeamsManifestAgentRow = Pick<
  MJAIAgentEntity,
  'ID' | 'Name' | 'Description' | 'InvocationMode' | 'ParentID' | 'InstantiationMode'
>;

/** Environment variables that can hold the bot app ID. */
export interface TeamsBotEnvironment {
  MICROSOFT_APP_ID?: string;
}

/**
 * Reads `MicrosoftAppId` and `AllowedAgentIDs` from the `TeamsMessagingExtension` entry of the raw
 * mj.config.cjs `serverExtensions[]`. Empty when there is no such entry.
 * @throws Error when `AllowedAgentIDs` is set but is not a list of strings.
 */
export function ReadTeamsBotSettings(rawConfig: Record<string, unknown> | undefined): TeamsBotSettings {
  const settings = findTeamsExtensionSettings(rawConfig);
  if (!settings) {
    return {};
  }
  const result: TeamsBotSettings = {};
  if (typeof settings.MicrosoftAppId === 'string' && settings.MicrosoftAppId.trim()) {
    result.MicrosoftAppId = settings.MicrosoftAppId.trim();
  }
  if (settings.AllowedAgentIDs !== undefined) {
    if (!isStringArray(settings.AllowedAgentIDs)) {
      throw new Error(`The ${TEAMS_EXTENSION_DRIVER_CLASS} setting AllowedAgentIDs must be a list of agent IDs.`);
    }
    result.AllowedAgentIDs = [...settings.AllowedAgentIDs];
  }
  return result;
}

/**
 * The bot app ID: the flag, else `MicrosoftAppId` from the Teams settings, else `MICROSOFT_APP_ID`.
 * This is the order the Teams bot uses, with the flag first.
 * @throws Error when none is set.
 */
export function ResolveBotAppId(flagValue: string | undefined, settings: TeamsBotSettings, env: TeamsBotEnvironment): string {
  const botAppId = flagValue?.trim() || settings.MicrosoftAppId || env.MICROSOFT_APP_ID?.trim();
  if (!botAppId) {
    throw new Error(
      `No bot app ID found. Pass --bot-id, or set MicrosoftAppId in the ${TEAMS_EXTENSION_DRIVER_CLASS} settings of mj.config.cjs, or set MICROSOFT_APP_ID.`
    );
  }
  return botAppId;
}

/**
 * The agents that get a command: directly discoverable agents, narrowed by `AllowedAgentIDs` when
 * set, less the excluded names (compared without case). Keeps the input order.
 * @throws Error when an excluded name matches none of these agents.
 */
export function SelectManifestAgents<T extends TeamsManifestAgentRow>(
  activeAgents: T[],
  allowedAgentIds: string[] | undefined,
  excludeNames: string[]
): T[] {
  const allowed = allowedAgentIds === undefined ? null : new UUIDSet(allowedAgentIds);
  const runnable = activeAgents.filter(
    (agent) => AIAgentPermissionHelper.IsDirectlyDiscoverable(agent) && (allowed === null || allowed.Has(agent.ID))
  );
  const excluded = new Set(excludeNames.map(normalizeName));
  const runnableNames = new Set(runnable.map((agent) => normalizeName(agent.Name ?? '')));
  const unknown = excludeNames.filter((name) => !runnableNames.has(normalizeName(name)));
  if (unknown.length > 0) {
    throw new Error(
      `--exclude-agent names no agent that the Teams bot can run: ${unknown.map((name) => `"${name.trim()}"`).join(', ')}.`
    );
  }
  return runnable.filter((agent) => !excluded.has(normalizeName(agent.Name ?? '')));
}

/** Loads the active agents, ordered by name, as the Teams bot does. */
export async function LoadActiveAgents(contextUser: UserInfo): Promise<TeamsManifestAgentRow[]> {
  const result = await new RunView().RunView<TeamsManifestAgentRow>(
    {
      EntityName: 'MJ: AI Agents',
      ExtraFilter: `Status='Active'`,
      Fields: ['ID', 'Name', 'Description', 'InvocationMode', 'ParentID', 'InstantiationMode'],
      OrderBy: 'Name',
      ResultType: 'simple',
    },
    contextUser
  );
  if (!result.Success) {
    throw new Error(`Could not load the agents: ${result.ErrorMessage}`);
  }
  return result.Results;
}

function findTeamsExtensionSettings(rawConfig: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  const extensions = rawConfig?.serverExtensions;
  if (!Array.isArray(extensions)) {
    return undefined;
  }
  const entry = extensions.find((item) => isRecord(item) && item.DriverClass === TEAMS_EXTENSION_DRIVER_CLASS);
  return isRecord(entry) && isRecord(entry.Settings) ? entry.Settings : undefined;
}

/** Narrows a value read from the raw mj.config.cjs object. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Narrows a value read from the raw mj.config.cjs object. */
function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function normalizeName(name: string): string {
  return name.trim().toLowerCase();
}

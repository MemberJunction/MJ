/**
 * Helpers for `mj teams manifest`: read the Teams extension settings, find the bot record, and map flags to package overrides.
 */
import { RunView, type UserInfo } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import type { MessagingBotPackageOverrides, TeamsAppScope, TeamsManifestAgentRow } from '@memberjunction/teams-app-manifest';

/** The `DriverClass` of the Teams bot entry in `serverExtensions[]`. */
export const TEAMS_EXTENSION_DRIVER_CLASS = 'TeamsMessagingExtension';

/** The Teams bot settings that the manifest needs. */
export interface TeamsBotSettings {
  MicrosoftAppId?: string;
  AllowedAgentIDs?: string[];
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

/** Shown when records mode finds no Teams main bot. */
export const NO_MAIN_BOT_MESSAGE =
  'No Teams All agents app found. Start MJAPI once to import it, or add it in Explorer > Agent Relay > Microsoft Teams.';

/** The bot fields that records mode needs. */
export interface RecordBot {
  ID: string;
  Platform: string;
  AgentID: string | null;
}

/** The agent fields that records mode needs. */
export interface RecordAgent {
  ID: string;
  Name: string | null;
}

/** The flag values that override record values. */
export interface ManifestOverrideFlags {
  'app-version'?: string;
  'app-id'?: string;
  'short-name'?: string;
  'full-name'?: string;
  'short-description'?: string;
  'full-description'?: string;
  'developer-name'?: string;
  'website-url'?: string;
  'privacy-url'?: string;
  'terms-url'?: string;
  'accent-color'?: string;
  'scope'?: TeamsAppScope[];
  'file-upload-permission'?: boolean;
}

/** The flags that flags-only mode (`--bot-id`) needs. */
export const FLAGS_ONLY_REQUIRED = ['app-version', 'developer-name', 'website-url', 'privacy-url', 'terms-url'] as const;

/**
 * The ID of the Teams bot to package: the main bot, or with `agentName` the bot of that agent
 * (the name is compared without case).
 * @throws Error when the bot or the agent is not found.
 */
export function FindRecordBot(bots: RecordBot[], agentName: string | undefined, agents: RecordAgent[]): string {
  const teamsBots = bots.filter((bot) => bot.Platform === 'Teams');
  if (agentName === undefined) {
    const main = teamsBots.find((bot) => !bot.AgentID);
    if (!main) {
      throw new Error(NO_MAIN_BOT_MESSAGE);
    }
    return main.ID;
  }
  const wanted = agentName.trim().toLowerCase();
  const agent = agents.find((candidate) => (candidate.Name ?? '').trim().toLowerCase() === wanted);
  if (!agent) {
    throw new Error(`No agent is named "${agentName.trim()}".`);
  }
  const bot = teamsBots.find((candidate) => !!candidate.AgentID && UUIDsEqual(candidate.AgentID, agent.ID));
  if (!bot) {
    throw new Error(`The agent "${agent.Name}" has no Teams bot. Publish it in Explorer first (AI Agent form > Publish to Teams).`);
  }
  return bot.ID;
}

/** The package overrides from the flags that were given. Flags that were not given are left out. */
export function OverridesFromFlags(
  flags: ManifestOverrideFlags,
  icons: { Color?: Uint8Array; Outline?: Uint8Array }
): MessagingBotPackageOverrides {
  const overrides: MessagingBotPackageOverrides = {
    AppVersion: flags['app-version'],
    AppID: flags['app-id'],
    ShortName: flags['short-name'],
    FullName: flags['full-name'],
    ShortDescription: flags['short-description'],
    FullDescription: flags['full-description'],
    DeveloperName: flags['developer-name'],
    WebsiteUrl: flags['website-url'],
    PrivacyUrl: flags['privacy-url'],
    TermsOfUseUrl: flags['terms-url'],
    AccentColor: flags['accent-color'],
    Scopes: flags.scope,
    RequestFileUploadPermission: flags['file-upload-permission'] || undefined,
    ColorIcon: icons.Color,
    OutlineIcon: icons.Outline,
  };
  return Object.fromEntries(Object.entries(overrides).filter(([, value]) => value !== undefined)) as MessagingBotPackageOverrides;
}

/** The required flags of flags-only mode that were not given, as `--name`. */
export function MissingFlagsForFlagsOnlyMode(flags: Partial<Record<(typeof FLAGS_ONLY_REQUIRED)[number], string>>): string[] {
  return FLAGS_ONLY_REQUIRED.filter((name) => !flags[name]?.trim()).map((name) => `--${name}`);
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

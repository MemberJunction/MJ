/**
 * Helpers for `mj teams manifest`: read Teams extension settings, locate the MessagingApp record, and map flags to package overrides.
 */
import { RunView, type UserInfo } from '@memberjunction/core';
import { TEAMS_PROVIDER_NAME, NormalizeMessagingProviderName, type MessagingAppAgentRow } from '@memberjunction/core-entities';
import { UUIDSet, UUIDsEqual } from '@memberjunction/global';
import type { MessagingAppPackageOverrides, TeamsAppScope, TeamsManifestAgentRow } from '@memberjunction/teams-app-manifest';

/** The `DriverClass` of the Teams entry in `serverExtensions[]`. */
export const TEAMS_EXTENSION_DRIVER_CLASS = 'TeamsMessagingExtension';

/** The Teams extension settings that the manifest needs. */
export interface TeamsAppSettings {
  MicrosoftAppId?: string;
  AllowedAgentIDs?: string[];
}

/**
 * Reads `MicrosoftAppId` and `AllowedAgentIDs` from the `TeamsMessagingExtension` entry of the raw
 * mj.config.cjs `serverExtensions[]`. Empty when there is no such entry.
 * @throws Error when `AllowedAgentIDs` is set but is not a list of strings.
 */
export function ReadTeamsAppSettings(rawConfig: Record<string, unknown> | undefined): TeamsAppSettings {
  const settings = findTeamsExtensionSettings(rawConfig);
  if (!settings) {
    return {};
  }
  const result: TeamsAppSettings = {};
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

/** Shown when records mode finds no Teams All Agents app. */
export const NO_MAIN_APP_MESSAGE =
  'No Teams All Agents app found. Add one in Explorer > Agent Relay > Microsoft Teams.';

/** The MessagingApp fields that records mode needs. */
export interface RecordApp {
  ID: string;
  CommunicationProvider: string | null;
  RoutingMode: 'All Agents' | 'Assigned Agents';
  IsDefault: boolean;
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

/** The flags that flags-only mode (`--app-client-id` / `--bot-id`) needs. */
export const FLAGS_ONLY_REQUIRED = ['app-version', 'developer-name', 'website-url', 'privacy-url', 'terms-url'] as const;

/**
 * The ID of the Teams MessagingApp to package: the default/All Agents app, or with `agentName`
 * the Assigned Agents app serving that agent (compared without case).
 * @throws Error when the app or agent is not found.
 */
export function FindRecordApp(
  apps: RecordApp[],
  appAgents: Pick<MessagingAppAgentRow, 'MessagingAppID' | 'AgentID'>[],
  agentName: string | undefined,
  agents: RecordAgent[],
): string {
  const teamsApps = apps.filter((app) => NormalizeMessagingProviderName(app.CommunicationProvider) === TEAMS_PROVIDER_NAME);
  if (agentName === undefined) {
    const main = teamsApps.find((app) => app.RoutingMode === 'All Agents' && app.IsDefault)
      ?? teamsApps.find((app) => app.RoutingMode === 'All Agents');
    if (!main) {
      throw new Error(NO_MAIN_APP_MESSAGE);
    }
    return main.ID;
  }
  const wanted = agentName.trim().toLowerCase();
  const agent = agents.find((candidate) => (candidate.Name ?? '').trim().toLowerCase() === wanted);
  if (!agent) {
    throw new Error(`No agent is named "${agentName.trim()}".`);
  }
  const assignedAppIDs = new UUIDSet(appAgents.filter((row) => UUIDsEqual(row.AgentID, agent.ID)).map((row) => row.MessagingAppID));
  const app = teamsApps.find(
    (candidate) => candidate.RoutingMode === 'Assigned Agents' && assignedAppIDs.Has(candidate.ID),
  );
  if (!app) {
    throw new Error(`The agent "${agent.Name}" has no Teams app. Publish it in Explorer first (AI Agent form > Publish to Teams).`);
  }
  return app.ID;
}

/** The package overrides from the flags that were given. Flags that were not given are left out. */
export function OverridesFromFlags(
  flags: ManifestOverrideFlags,
  icons: { Color?: Uint8Array; Outline?: Uint8Array }
): MessagingAppPackageOverrides {
  const overrides: MessagingAppPackageOverrides = {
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
  return Object.fromEntries(Object.entries(overrides).filter(([, value]) => value !== undefined)) as MessagingAppPackageOverrides;
}

/** The required flags of flags-only mode that were not given, as `--name`. */
export function MissingFlagsForFlagsOnlyMode(flags: Partial<Record<(typeof FLAGS_ONLY_REQUIRED)[number], string>>): string[] {
  return FLAGS_ONLY_REQUIRED.filter((name) => !flags[name]?.trim()).map((name) => `--${name}`);
}

/** Loads the active agents, ordered by name. */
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

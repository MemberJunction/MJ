import { BaseRemotableOperation, LogError, type IMetadataProvider, type RemoteOpServerContext, type UserInfo } from '@memberjunction/core';
import {
  CheckMessagingBotInput,
  DeleteMessagingBotWithCredential,
  MakeBotPath,
  MESSAGING_BOTS_ENTITY,
  MessagingBotEngine,
  MessagingBotWriteError,
  MessagingBotsBuildAppPackageOperation,
  MessagingBotsCheckLoginOperation,
  MessagingBotsDeleteOperation,
  MessagingBotsGetIconOperation,
  MessagingBotsGetSetupInfoOperation,
  MessagingBotsGetSlackManifestOperation,
  MessagingBotsSaveOperation,
  MissingPublisherFields,
  ReadMessagingBotLogin,
  SaveMessagingBotWithCredential,
  SLACK_APP_ICON_SIZE,
  type MessagingBotRow,
  type MessagingBotWrite,
  type MessagingBotsFieldError,
  type MJAIAgentEntity,
  type MJMessagingBotEntityExtended,
  type MessagingBotsBotState,
  type MessagingBotsGetSlackManifestInput,
  type MessagingBotsGetSlackManifestOutput,
  type MessagingBotsPlatform,
  type MessagingBotsPlatformInfo,
  type MessagingBotsBuildAppPackageInput,
  type MessagingBotsBuildAppPackageOutput,
  type MessagingBotsCheckLoginInput,
  type MessagingBotsCheckLoginOutput,
  type MessagingBotsDeleteInput,
  type MessagingBotsDeleteOutput,
  type MessagingBotsGetIconInput,
  type MessagingBotsGetIconOutput,
  type MessagingBotsGetSetupInfoInput,
  type MessagingBotsGetSetupInfoOutput,
  type MessagingBotsSaveInput,
  type MessagingBotsSaveOutput,
} from '@memberjunction/core-entities';
import { AIAgentPermissionHelper, AIEngineBase } from '@memberjunction/ai-engine-base';
import { CredentialEngine } from '@memberjunction/credentials';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { BuildMessagingBotAppPackage, DefaultAgentIcons, LoadAgentIcons } from '@memberjunction/teams-app-manifest';
import {
  BotEndpointSubpath,
  CheckMicrosoftLogin,
  HasMessagingBotsAccess,
  ReadBotStates,
  ValidDomainsFromURL,
  type BotLoginToCheck,
  type TeamsExtensionInfo,
} from './messaging-bot-operation-helpers.js';
import { MessagingBotServerContext, type ExtensionHealth } from './messaging-bot-server-context.js';
import {
  BuildSlackManifestOutput,
  CheckSlackAppLogin,
  LoadSlackAppIcon,
  SlackEndpointBaseURL,
  SlackLoginValues,
  SlackNewAppIDProblems,
  SlackPathProblems,
  SlackRequestURL,
} from './messaging-bot-slack-operations.js';

export const MESSAGING_BOTS_GET_SETUP_INFO_KEY = 'MessagingBots.GetSetupInfo';
export const MESSAGING_BOTS_CHECK_LOGIN_KEY = 'MessagingBots.CheckLogin';
export const MESSAGING_BOTS_SAVE_KEY = 'MessagingBots.Save';
export const MESSAGING_BOTS_BUILD_APP_PACKAGE_KEY = 'MessagingBots.BuildAppPackage';
export const MESSAGING_BOTS_DELETE_KEY = 'MessagingBots.Delete';
export const MESSAGING_BOTS_GET_ICON_KEY = 'MessagingBots.GetIcon';
export const MESSAGING_BOTS_GET_SLACK_MANIFEST_KEY = 'MessagingBots.GetSlackManifest';

/** The Teams extension of this server, or null when it is off. */
function teamsExtension(): TeamsExtensionInfo | null {
  return MessagingBotServerContext.Instance.GetTeamsExtension();
}

/** The public messaging endpoint of a bot, or null when Teams is off. */
function endpointURL(teams: TeamsExtensionInfo | null, botPath: string | null): string | null {
  return teams ? MessagingBotServerContext.Instance.EndpointURL(BotEndpointSubpath(teams.RootPath, botPath)) : null;
}

/** The live app states of a platform, or an empty list when the health check cannot be read. */
async function readBotStates(platform: MessagingBotsPlatform, getHealth: () => Promise<ExtensionHealth | null>): Promise<MessagingBotsBotState[]> {
  try {
    return ReadBotStates((await getHealth())?.Details);
  } catch (error) {
    LogError(`MessagingBots.GetSetupInfo: could not read the ${platform} app states: ${error instanceof Error ? error.message : String(error)}`);
    return [];
  }
}

/** The Teams entry, then the Slack entry, of `GetSetupInfo`. */
async function platformInfos(): Promise<MessagingBotsPlatformInfo[]> {
  const context = MessagingBotServerContext.Instance;
  const teams = teamsExtension();
  const slackEnabled = context.GetSlackExtension() !== null;
  return [
    { Platform: 'Teams', Enabled: teams !== null, EndpointBaseURL: endpointURL(teams, null), States: teams ? await readBotStates('Teams', () => context.GetTeamsHealth()) : [] },
    { Platform: 'Slack', Enabled: slackEnabled, EndpointBaseURL: SlackEndpointBaseURL(), States: slackEnabled ? await readBotStates('Slack', () => context.GetSlackHealth()) : [] },
  ];
}

/** Returns, for each platform, whether it is on, the endpoint URL and the app states, and the App listing. Needs read permission. */
@RegisterClass(BaseRemotableOperation, MESSAGING_BOTS_GET_SETUP_INFO_KEY)
export class MessagingBotsGetSetupInfoServerOperation extends MessagingBotsGetSetupInfoOperation {
  protected override async Authorize(_input: MessagingBotsGetSetupInfoInput, user: UserInfo, context?: RemoteOpServerContext): Promise<boolean> {
    return HasMessagingBotsAccess(context?.provider, user, 'read');
  }

  protected override async InternalExecute(
    _input: MessagingBotsGetSetupInfoInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<MessagingBotsGetSetupInfoOutput> {
    await MessagingBotEngine.Instance.Config(false, user, provider);
    const details = MessagingBotEngine.Instance.TeamsPublisherDetails;
    return { Platforms: await platformInfos(), PublisherDetails: details, MissingPublisherFields: MissingPublisherFields(details) };
  }
}

/** Checks an app login against Microsoft or Slack. Needs update permission for a saved bot, else create or update permission. */
@RegisterClass(BaseRemotableOperation, MESSAGING_BOTS_CHECK_LOGIN_KEY)
export class MessagingBotsCheckLoginServerOperation extends MessagingBotsCheckLoginOperation {
  protected override async Authorize(input: MessagingBotsCheckLoginInput, user: UserInfo, context?: RemoteOpServerContext): Promise<boolean> {
    return HasMessagingBotsAccess(context?.provider, user, input.BotID ? 'update' : 'createOrUpdate');
  }

  protected override async InternalExecute(
    input: MessagingBotsCheckLoginInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<MessagingBotsCheckLoginOutput> {
    const bot = input.BotID ? await loadBot(input.BotID, provider, user) : null;
    if (input.BotID && !bot) {
      return { Success: false, Message: 'The app was not found.' };
    }
    const platform = bot ? bot.Platform : input.Platform ?? 'Teams';
    if (platform === 'Slack') {
      return CheckSlackAppLogin(input, bot, provider, user);
    }
    const login = await loginToCheck(input, bot, provider, user);
    return typeof login === 'string' ? { Success: false, Message: login } : CheckMicrosoftLogin(login);
  }
}

/** The app record of an ID, loaded as `user`. Null when it is not found. */
async function loadBot(botID: string, provider: IMetadataProvider, user: UserInfo): Promise<MJMessagingBotEntityExtended | null> {
  const bot = await provider.GetEntityObject<MJMessagingBotEntityExtended>(MESSAGING_BOTS_ENTITY, user);
  return (await bot.Load(botID)) ? bot : null;
}

/** The login to check: the input values, with the stored values of `bot` for empty ones. A string is a problem to show. */
async function loginToCheck(
  input: MessagingBotsCheckLoginInput,
  bot: MJMessagingBotEntityExtended | null,
  provider: IMetadataProvider,
  user: UserInfo,
): Promise<BotLoginToCheck | string> {
  let stored: { AppID?: string; TenantID?: string; Secret?: string } = {};
  if (bot) {
    await CredentialEngine.Instance.Config(false, user, provider);
    const values = await ReadMessagingBotLogin(bot, user, CredentialEngine.Instance);
    stored = { AppID: bot.AppID, TenantID: values.tenantId, Secret: values.clientSecret };
  }
  const login = {
    AppID: input.AppID?.trim() || stored.AppID || '',
    TenantID: input.TenantID?.trim() || stored.TenantID || '',
    Secret: input.ClientSecret || stored.Secret || '',
  };
  return login.AppID && login.TenantID && login.Secret ? login : 'Enter the App ID, tenant ID and client secret.';
}

/** Checks and saves a bot and its credential, as the caller. Needs create (new bot) or update permission. */
@RegisterClass(BaseRemotableOperation, MESSAGING_BOTS_SAVE_KEY)
export class MessagingBotsSaveServerOperation extends MessagingBotsSaveOperation {
  protected override async Authorize(input: MessagingBotsSaveInput, user: UserInfo, context?: RemoteOpServerContext): Promise<boolean> {
    return HasMessagingBotsAccess(context?.provider, user, input.BotID ? 'update' : 'create');
  }

  protected override async InternalExecute(input: MessagingBotsSaveInput, provider: IMetadataProvider, user: UserInfo): Promise<MessagingBotsSaveOutput> {
    await MessagingBotEngine.Instance.Config(false, user, provider);
    await AIEngineBase.Instance.Config(false, user, provider);
    await CredentialEngine.Instance.Config(false, user, provider);
    const bots = MessagingBotEngine.Instance.Bots;
    const existing = input.BotID ? bots.find((bot) => UUIDsEqual(bot.ID, input.BotID)) : undefined;
    if (input.BotID && !existing) {
      return failed([{ Field: 'BotID', Message: 'The app was not found.' }]);
    }
    if (existing && input.Platform && input.Platform !== existing.Platform) {
      return failed([{ Field: 'Platform', Message: 'An app cannot move to another platform.' }]);
    }
    const platform = existing ? existing.Platform : input.Platform ?? 'Teams';
    const agent = input.AgentID ? AIEngineBase.Instance.Agents.find((candidate) => UUIDsEqual(candidate.ID, input.AgentID)) : undefined;
    const errors = checkSaveInput(input, platform, existing, bots, agentProblem(input.AgentID, agent));
    if (errors.length > 0) {
      return failed(errors);
    }
    const path = existing ? existing.Path : newAppPath(input, platform, agent?.Name ?? null, bots);
    try {
      const bot = await SaveMessagingBotWithCredential(botWrite(input, platform, path), provider, user, CredentialEngine.Instance);
      await refreshApps(platform);
      const url = platform === 'Slack' ? SlackRequestURL(bot.Path, input.AppSettings?.SocketMode === true) : endpointURL(teamsExtension(), bot.Path);
      return { Success: true, Errors: [], BotID: bot.ID, Path: bot.Path, EndpointURL: url };
    } catch (error) {
      if (error instanceof MessagingBotWriteError) {
        return failed([{ Field: error.Field, Message: error.message }]);
      }
      throw error;
    }
  }
}

/**
 * The path of a new app. A Teams agent app gets a free path made from the agent name; a Slack agent
 * app uses the checked path from its manifest. The All agents app has none.
 */
function newAppPath(input: MessagingBotsSaveInput, platform: MessagingBotsPlatform, agentName: string | null, bots: readonly MessagingBotRow[]): string | null {
  if (!input.AgentID) {
    return null;
  }
  if (platform === 'Slack') {
    return input.Path?.trim() || null;
  }
  const takenPaths = bots.filter((bot) => bot.Platform === 'Teams' && bot.Path).map((bot) => bot.Path ?? '');
  return MakeBotPath(agentName ?? '', takenPaths);
}

/** Makes the extension of the platform load the saved app. A failure is logged and does not fail the save. */
async function refreshApps(platform: MessagingBotsPlatform): Promise<void> {
  const context = MessagingBotServerContext.Instance;
  try {
    await (platform === 'Slack' ? context.RefreshSlackApps() : context.RefreshTeamsBots());
  } catch (error) {
    LogError(`MessagingBots.Save: the ${platform} apps did not load the saved app: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** The values for the store. Call only after the input passed its checks. */
function botWrite(input: MessagingBotsSaveInput, platform: MessagingBotsPlatform, path: string | null): MessagingBotWrite {
  const appID = input.AppID.trim();
  return {
    BotID: input.BotID || null,
    Platform: platform,
    Name: input.Name.trim(),
    AgentID: input.AgentID || null,
    Path: path,
    AppID: appID,
    Login: platform === 'Slack'
      ? SlackLoginValues(input)
      : { tenantId: input.TenantID ?? null, clientId: appID, clientSecret: input.ClientSecret ?? null },
    AppSettings: input.AppSettings ?? null,
  };
}

/** All field problems of a save. A name that is not a string counts as an empty name. */
function checkSaveInput(
  input: MessagingBotsSaveInput,
  platform: MessagingBotsPlatform,
  existing: MessagingBotRow | undefined,
  bots: readonly MessagingBotRow[],
  agentIssue: string | null,
): MessagingBotsFieldError[] {
  const checked = { ...input, Name: typeof input.Name === 'string' ? input.Name : '' };
  const platformProblems = platform === 'Slack'
    ? [...SlackPathProblems(input, existing, bots), ...SlackNewAppIDProblems(input, existing)]
    : secretProblems(input, existing);
  return [...CheckMessagingBotInput(checked, { Bots: bots, Platform: platform, AgentProblem: agentIssue }), ...platformProblems];
}

/**
 * A secret of only spaces is refused. An update that changes the App ID needs the new app's secret;
 * other updates with an empty or null secret keep the stored secret.
 */
function secretProblems(input: MessagingBotsSaveInput, existing: MessagingBotRow | undefined): MessagingBotsFieldError[] {
  const secret = input.ClientSecret;
  if (typeof secret === 'string' && secret !== '' && !secret.trim()) {
    return [{ Field: 'ClientSecret', Message: 'Enter the client secret.' }];
  }
  const appID = typeof input.AppID === 'string' ? input.AppID.trim() : '';
  if (existing && !secret && !UUIDsEqual(existing.AppID.trim(), appID)) {
    return [{ Field: 'ClientSecret', Message: 'Enter the client secret of the new app ID.' }];
  }
  return [];
}

/** The agent fields that decide whether an agent can have its own bot. */
type BotAgentFields = Pick<MJAIAgentEntity, 'Status' | 'ParentID' | 'InvocationMode' | 'InstantiationMode'>;

function agentProblem(agentID: string | null | undefined, agent: BotAgentFields | undefined): string | null {
  if (!agentID) {
    return null;
  }
  if (!agent) {
    return 'The agent was not found.';
  }
  if (agent.Status !== 'Active') {
    return 'The agent is not active.';
  }
  return AIAgentPermissionHelper.IsDirectlyDiscoverable(agent) ? null : 'The agent cannot be run directly, so it cannot have its own app.';
}

function failed(errors: MessagingBotsSaveOutput['Errors']): MessagingBotsSaveOutput {
  return { Success: false, Errors: errors, BotID: null, Path: null, EndpointURL: null };
}

/** Builds the Slack app manifest of an app. Needs create permission for a new app, else update permission. */
@RegisterClass(BaseRemotableOperation, MESSAGING_BOTS_GET_SLACK_MANIFEST_KEY)
export class MessagingBotsGetSlackManifestServerOperation extends MessagingBotsGetSlackManifestOperation {
  protected override async Authorize(input: MessagingBotsGetSlackManifestInput, user: UserInfo, context?: RemoteOpServerContext): Promise<boolean> {
    return HasMessagingBotsAccess(context?.provider, user, input.BotID ? 'update' : 'create');
  }

  protected override async InternalExecute(
    input: MessagingBotsGetSlackManifestInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<MessagingBotsGetSlackManifestOutput> {
    return BuildSlackManifestOutput(input, provider, user);
  }
}

/** Builds a Teams app's package and saves its new version. Refuses a Slack app. Needs update permission. */
@RegisterClass(BaseRemotableOperation, MESSAGING_BOTS_BUILD_APP_PACKAGE_KEY)
export class MessagingBotsBuildAppPackageServerOperation extends MessagingBotsBuildAppPackageOperation {
  protected override async Authorize(_input: MessagingBotsBuildAppPackageInput, user: UserInfo, context?: RemoteOpServerContext): Promise<boolean> {
    return HasMessagingBotsAccess(context?.provider, user, 'update');
  }

  protected override async InternalExecute(
    input: MessagingBotsBuildAppPackageInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<MessagingBotsBuildAppPackageOutput> {
    await MessagingBotEngine.Instance.Config(false, user, provider);
    const bot = MessagingBotEngine.Instance.Bots.find((candidate) => UUIDsEqual(candidate.ID, input.BotID));
    if (bot?.Platform === 'Slack') {
      throw new Error('Slack apps have no app package. Use the manifest.');
    }
    const teams = teamsExtension();
    const content = await BuildMessagingBotAppPackage(input.BotID, user, provider, {
      ValidDomains: ValidDomainsFromURL(teams?.ExplorerBaseURL ?? null),
      AllowedAgentIDs: teams?.AllowedAgentIDs,
    });
    return { FileName: content.FileName, ZipBase64: content.Zip.toString('base64'), AppVersion: content.Manifest.version };
  }
}

/** Deletes a bot and its credential, as the caller. Needs delete permission. */
@RegisterClass(BaseRemotableOperation, MESSAGING_BOTS_DELETE_KEY)
export class MessagingBotsDeleteServerOperation extends MessagingBotsDeleteOperation {
  protected override async Authorize(_input: MessagingBotsDeleteInput, user: UserInfo, context?: RemoteOpServerContext): Promise<boolean> {
    return HasMessagingBotsAccess(context?.provider, user, 'delete');
  }

  protected override async InternalExecute(input: MessagingBotsDeleteInput, provider: IMetadataProvider, user: UserInfo): Promise<MessagingBotsDeleteOutput> {
    try {
      await DeleteMessagingBotWithCredential(input.BotID, provider, user);
      return { Deleted: true };
    } catch (error) {
      if (error instanceof MessagingBotWriteError && error.Field === 'BotID') {
        return { Deleted: false };
      }
      throw error;
    }
  }
}

/** Returns the color icon that Teams (192 px) or Slack (512 px) gets for an agent, or the MJ icon. Needs read permission. */
@RegisterClass(BaseRemotableOperation, MESSAGING_BOTS_GET_ICON_KEY)
export class MessagingBotsGetIconServerOperation extends MessagingBotsGetIconOperation {
  protected override async Authorize(_input: MessagingBotsGetIconInput, user: UserInfo, context?: RemoteOpServerContext): Promise<boolean> {
    return HasMessagingBotsAccess(context?.provider, user, 'read');
  }

  protected override async InternalExecute(input: MessagingBotsGetIconInput, provider: IMetadataProvider, user: UserInfo): Promise<MessagingBotsGetIconOutput> {
    if (input.Size === SLACK_APP_ICON_SIZE) {
      return LoadSlackAppIcon(input.AgentID, provider, user);
    }
    const icons = input.AgentID ? await LoadAgentIcons(input.AgentID, user, provider) : await DefaultAgentIcons();
    if (!icons) {
      throw new Error('The agent was not found.');
    }
    return { PngBase64: Buffer.from(icons.Color).toString('base64'), Source: icons.Source };
  }
}

/** Prevents tree-shaking of the messaging bot operations. */
export function LoadMessagingBotOperations(): void {
  // registration happens through the decorators above
}

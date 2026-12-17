/**
 * @module @memberjunction/server/messaging-app-operations
 * @description Server implementations of the 4 `MessagingApps.*` remote operations:
 * - `MessagingApps.GetStatus`
 * - `MessagingApps.VerifyCredentials`
 * - `MessagingApps.Save`
 * - `MessagingApps.BuildManifest`
 */

import {
    BaseRemotableOperation,
    Metadata,
    type IMetadataProvider,
    type RemoteOpServerContext,
    type UserInfo,
} from '@memberjunction/core';
import {
    BuildSlackAppManifest,
    CheckMessagingAppInput,
    DEFAULT_ICON_ACCENT,
    IsHexColor,
    MakeWebhookPath,
    MessagingAppEngine,
    MessagingAppsBuildManifestOperation,
    MessagingAppsGetStatusOperation,
    MessagingAppsSaveOperation,
    MessagingAppsVerifyCredentialsOperation,
    MessagingAppWriteError,
    MissingPublisherFields,
    NormalizeMessagingProviderName,
    ReadMessagingAppLogin,
    ReadSlackAppLogin,
    SaveMessagingAppWithCredential,
    SLACK_APP_TEXT_LIMITS,
    SLACK_PROVIDER_NAME,
    SlackCreateAppURL,
    TEAMS_PROVIDER_NAME,
    type MessagingAppConfiguration,
    type MessagingAppsBuildManifestInput,
    type MessagingAppsBuildManifestOutput,
    type MessagingAppsGetStatusInput,
    type MessagingAppsGetStatusOutput,
    type MessagingAppsProviderInfo,
    type MessagingAppsSaveInput,
    type MessagingAppsSaveOutput,
    type MessagingAppsVerifyCredentialsInput,
    type MessagingAppsVerifyCredentialsOutput,
    type MJCommunicationProviderEntity,
    type MJMessagingAppEntityExtended,
} from '@memberjunction/core-entities';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { CredentialEngine } from '@memberjunction/credentials';
import { IndexByUUID, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { BuildMessagingAppPackage, FitText } from '@memberjunction/teams-app-manifest';
import {
    CheckMicrosoftLogin,
    DEFAULT_SLACK_ROOT_PATH,
    HasMessagingAppsAccess,
    ReadAppStates,
    ReadSlashCommands,
    SlackAppEndpointSubpath,
    TeamsAppEndpointSubpath,
    ValidDomainsFromURL,
    type MessagingAppsAccess,
} from './messaging-app-operation-helpers.js';
import { MessagingAppServerContext } from './messaging-app-server-context.js';

function providerFor(context?: RemoteOpServerContext): IMetadataProvider {
    return context?.provider ?? Metadata.Provider; // global-provider-ok: fallback when operation invoked without explicit request provider
}

function authorizeAccess(user: UserInfo, context: RemoteOpServerContext | undefined, access: MessagingAppsAccess): boolean {
    return HasMessagingAppsAccess(providerFor(context), user, access);
}

function resolveProvider(
    providerID: string | null | undefined,
    providerName: string | null | undefined,
): MJCommunicationProviderEntity {
    const engine = MessagingAppEngine.Instance;
    const provider =
        (providerID ? engine.ProviderByID(providerID) : undefined) ??
        (providerName ? engine.ProviderByName(providerName) : undefined);
    if (!provider || !engine.IsMessagingProvider(provider.ID)) {
        throw new Error('Select a valid Messaging Communication Provider (Microsoft Teams or Slack).');
    }
    return provider;
}

function endpointURLForApp(providerName: string, webhookPath: string | null, socketMode: boolean): string | null {
    const normalized = NormalizeMessagingProviderName(providerName);
    const serverCtx = MessagingAppServerContext.Instance;
    if (normalized === SLACK_PROVIDER_NAME) {
        if (socketMode) {
            return null;
        }
        const slack = serverCtx.GetSlackExtension();
        return slack ? serverCtx.EndpointURL(SlackAppEndpointSubpath(slack.RootPath, webhookPath)) : null;
    }
    const teams = serverCtx.GetTeamsExtension();
    return teams ? serverCtx.EndpointURL(TeamsAppEndpointSubpath(teams.RootPath, webhookPath)) : null;
}

/** Returns enabled messaging providers, live server app states, and Teams publisher details. */
@RegisterClass(BaseRemotableOperation, 'MessagingApps.GetStatus')
export class MessagingAppsGetStatusOperationServer extends MessagingAppsGetStatusOperation {
    protected override async Authorize(_input: MessagingAppsGetStatusInput, user: UserInfo, context?: RemoteOpServerContext): Promise<boolean> {
        return authorizeAccess(user, context, 'read');
    }

    protected override async InternalExecute(
        _input: MessagingAppsGetStatusInput,
        provider: IMetadataProvider,
        user: UserInfo,
        _context: RemoteOpServerContext,
    ): Promise<MessagingAppsGetStatusOutput> {
        await MessagingAppEngine.Instance.Config(false, user, provider);

        const serverCtx = MessagingAppServerContext.Instance;
        const [teamsHealth, slackHealth] = await Promise.all([serverCtx.GetTeamsHealth(), serverCtx.GetSlackHealth()]);
        const teamsExt = serverCtx.GetTeamsExtension();
        const slackExt = serverCtx.GetSlackExtension();

        const providers: MessagingAppsProviderInfo[] = MessagingAppEngine.Instance.MessagingProviders.map((cp) => {
            const normalized = NormalizeMessagingProviderName(cp.Name);
            if (normalized === TEAMS_PROVIDER_NAME) {
                return {
                    ProviderID: cp.ID,
                    ProviderName: cp.Name,
                    Enabled: teamsExt !== null,
                    EndpointBaseURL: teamsExt ? serverCtx.EndpointURL(teamsExt.RootPath) : null,
                    States: ReadAppStates(teamsHealth?.Details),
                };
            }
            if (normalized === SLACK_PROVIDER_NAME) {
                return {
                    ProviderID: cp.ID,
                    ProviderName: cp.Name,
                    Enabled: slackExt !== null,
                    EndpointBaseURL: slackExt ? serverCtx.EndpointURL(slackExt.RootPath) : null,
                    States: ReadAppStates(slackHealth?.Details),
                };
            }
            return {
                ProviderID: cp.ID,
                ProviderName: cp.Name,
                Enabled: false,
                EndpointBaseURL: null,
                States: [],
            };
        });

        const publisherDetails = MessagingAppEngine.Instance.TeamsPublisherDetails;
        return {
            Providers: providers,
            PublisherDetails: publisherDetails,
            MissingPublisherFields: MissingPublisherFields(publisherDetails),
        };
    }
}

/** Verifies Teams or Slack app credentials before or after saving. */
@RegisterClass(BaseRemotableOperation, 'MessagingApps.VerifyCredentials')
export class MessagingAppsVerifyCredentialsOperationServer extends MessagingAppsVerifyCredentialsOperation {
    protected override async Authorize(_input: MessagingAppsVerifyCredentialsInput, user: UserInfo, context?: RemoteOpServerContext): Promise<boolean> {
        return authorizeAccess(user, context, 'createOrUpdate');
    }

    protected override async InternalExecute(
        input: MessagingAppsVerifyCredentialsInput,
        provider: IMetadataProvider,
        user: UserInfo,
        _context: RemoteOpServerContext,
    ): Promise<MessagingAppsVerifyCredentialsOutput> {
        await MessagingAppEngine.Instance.Config(false, user, provider);
        await CredentialEngine.Instance.Config(false, user, provider);

        const existing = input.AppID ? MessagingAppEngine.Instance.Apps.find((a) => UUIDsEqual(a.ID, input.AppID)) : undefined;
        const commProvider = existing
            ? resolveProvider(existing.CommunicationProviderID, null)
            : resolveProvider(input.CommunicationProviderID, input.ProviderName);

        const stored = existing ? await ReadMessagingAppLogin(existing, user, CredentialEngine.Instance) : {};
        const normalized = NormalizeMessagingProviderName(commProvider.Name);

        if (normalized === SLACK_PROVIDER_NAME) {
            const botToken = input.BotToken?.trim() || stored.botToken?.trim() || '';
            if (!botToken) {
                return { Success: false, Message: 'Enter the Bot User OAuth Token.' };
            }
            const expectedAppID = input.ExternalAppID?.trim() || existing?.ExternalAppID?.trim() || '';
            const login = await ReadSlackAppLogin(botToken, (url, init) => fetch(url, init));
            if (login.Success === true) {
                if (expectedAppID && login.AppID.toUpperCase() !== expectedAppID.toUpperCase()) {
                    return { Success: false, Message: 'The token belongs to another Slack app.' };
                }
                return { Success: true, Message: `Slack accepted the token for workspace ${login.TeamName || 'your workspace'} (App ID ${login.AppID}).` };
            }
            return { Success: false, Message: (login as { Success: false; Message: string }).Message };
        }

        const externalAppID = input.ExternalAppID?.trim() || existing?.ExternalAppID || stored.clientId || '';
        const tenantID = input.TenantID?.trim() || stored.tenantId || '';
        const clientSecret = input.ClientSecret || stored.clientSecret || '';
        if (!clientSecret) {
            return { Success: false, Message: 'Enter the client secret.' };
        }
        return CheckMicrosoftLogin({ ExternalAppID: externalAppID, TenantID: tenantID, Secret: clientSecret });
    }
}

/** Validates and atomically saves a MessagingApp, its MessagingAppAgent rows, and its Credential. */
@RegisterClass(BaseRemotableOperation, 'MessagingApps.Save')
export class MessagingAppsSaveOperationServer extends MessagingAppsSaveOperation {
    protected override async Authorize(input: MessagingAppsSaveInput, user: UserInfo, context?: RemoteOpServerContext): Promise<boolean> {
        return authorizeAccess(user, context, input.AppID ? 'update' : 'create');
    }

    protected override async InternalExecute(
        input: MessagingAppsSaveInput,
        provider: IMetadataProvider,
        user: UserInfo,
        _context: RemoteOpServerContext,
    ): Promise<MessagingAppsSaveOutput> {
        await MessagingAppEngine.Instance.Config(true, user, provider);
        await CredentialEngine.Instance.Config(false, user, provider);
        await AIEngineBase.Instance.Config(false, user, provider);

        const existing = input.AppID ? MessagingAppEngine.Instance.Apps.find((a) => UUIDsEqual(a.ID, input.AppID)) : undefined;
        if (input.AppID && !existing) {
            return { Success: false, Errors: [{ Field: 'AppID', Message: 'The messaging app was not found.' }], AppID: null, WebhookPath: null, EndpointURL: null };
        }

        const commProvider = existing
            ? resolveProvider(existing.CommunicationProviderID, null)
            : resolveProvider(input.CommunicationProviderID, input.ProviderName);
        const normalized = NormalizeMessagingProviderName(commProvider.Name);
        const isSlack = normalized === SLACK_PROVIDER_NAME;

        const routingMode = input.RoutingMode ?? ((input.AgentIDs?.length ?? 0) > 0 ? 'Assigned Agents' : 'All Agents');
        const agentIDs = routingMode === 'Assigned Agents' ? (input.AgentIDs ?? []) : [];
        const agentProblem = validateAssignedAgents(agentIDs);

        const isDefault =
            input.IsDefault ??
            (existing ? existing.IsDefault : routingMode === 'All Agents' && !MessagingAppEngine.Instance.DefaultApp(commProvider.ID));
        const providerApps = MessagingAppEngine.Instance.AppsForProvider(commProvider.ID);
        const takenPaths = providerApps
            .filter((a) => (!existing || !UUIDsEqual(a.ID, existing.ID)) && !!a.WebhookPath)
            .map((a) => a.WebhookPath!);

        const webhookPath =
            input.WebhookPath !== undefined
                ? input.WebhookPath?.trim() || null
                : existing
                    ? existing.WebhookPath ?? (isDefault ? null : MakeWebhookPath(input.Name, takenPaths))
                    : isDefault
                        ? null
                        : MakeWebhookPath(input.Name, takenPaths);

        const editableConfiguration = input.Configuration
            ? (({ AppVersion: _ignoredAppVersion, ...rest }) => rest)(input.Configuration)
            : null;
        const configuration: MessagingAppConfiguration | null = editableConfiguration
            ? { ...(existing?.ConfigurationObject ?? {}), ...editableConfiguration }
            : existing?.ConfigurationObject ?? null;

        const storedSlackCreds = isSlack && existing ? await ReadMessagingAppLogin(existing, user, CredentialEngine.Instance) : null;

        const errors = CheckMessagingAppInput(
            {
                AppID: input.AppID,
                Name: input.Name,
                ExternalAppID: input.ExternalAppID,
                RoutingMode: routingMode,
                AgentIDs: agentIDs,
                IsDefault: isDefault,
                WebhookPath: webhookPath,
                TenantID: input.TenantID,
                ClientSecret: input.ClientSecret,
                BotToken: input.BotToken,
                SigningSecret: input.SigningSecret,
                AppToken: input.AppToken,
                Configuration: configuration,
            },
            {
                Apps: MessagingAppEngine.Instance.Apps,
                ProviderID: commProvider.ID,
                ProviderName: commProvider.Name,
                AgentProblem: agentProblem,
                HasStoredAppToken: storedSlackCreds ? Boolean(storedSlackCreds.appToken?.trim()) : undefined,
                HasStoredSigningSecret: storedSlackCreds ? Boolean(storedSlackCreds.signingSecret?.trim()) : undefined,
            },
        );
        if (errors.length > 0) {
            return { Success: false, Errors: errors, AppID: null, WebhookPath: null, EndpointURL: null };
        }

        const login: Record<string, string | null> = isSlack
            ? {
                botToken: input.BotToken ?? null,
                signingSecret: input.SigningSecret ?? null,
                appToken: input.AppToken ?? null,
            }
            : {
                tenantId: input.TenantID ?? null,
                clientId: input.ExternalAppID.trim(),
                clientSecret: input.ClientSecret ?? null,
            };

        try {
            const saved = await SaveMessagingAppWithCredential(
                {
                    AppID: input.AppID ?? null,
                    CommunicationProviderID: commProvider.ID,
                    ProviderName: commProvider.Name,
                    Name: input.Name.trim(),
                    ExternalAppID: input.ExternalAppID.trim(),
                    WebhookPath: webhookPath,
                    RoutingMode: routingMode,
                    AgentIDs: agentIDs,
                    DefaultAgentID: input.DefaultAgentID ?? null,
                    IsDefault: isDefault,
                    Status: input.Status ?? existing?.Status ?? 'Active',
                    Login: login,
                    Configuration: configuration,
                },
                provider,
                user,
                CredentialEngine.Instance,
            );
            await MessagingAppEngine.Instance.Config(true, user, provider);
            if (isSlack) {
                await MessagingAppServerContext.Instance.RefreshSlackApps();
            } else {
                await MessagingAppServerContext.Instance.RefreshTeamsApps();
            }
            return {
                Success: true,
                Errors: [],
                AppID: saved.ID,
                WebhookPath: saved.WebhookPath,
                EndpointURL: endpointURLForApp(commProvider.Name, saved.WebhookPath, saved.ConfigurationObject?.SocketMode === true),
            };
        } catch (error) {
            if (error instanceof MessagingAppWriteError) {
                return { Success: false, Errors: [{ Field: error.Field, Message: error.message }], AppID: null, WebhookPath: null, EndpointURL: null };
            }
            throw error;
        }
    }
}

/** Builds a Teams zip package or Slack app manifest + prefilled creation link. */
@RegisterClass(BaseRemotableOperation, 'MessagingApps.BuildManifest')
export class MessagingAppsBuildManifestOperationServer extends MessagingAppsBuildManifestOperation {
    protected override async Authorize(input: MessagingAppsBuildManifestInput, user: UserInfo, context?: RemoteOpServerContext): Promise<boolean> {
        return authorizeAccess(user, context, input.AppID ? 'update' : 'read');
    }

    protected override async InternalExecute(
        input: MessagingAppsBuildManifestInput,
        provider: IMetadataProvider,
        user: UserInfo,
        _context: RemoteOpServerContext,
    ): Promise<MessagingAppsBuildManifestOutput> {
        await MessagingAppEngine.Instance.Config(false, user, provider);
        await AIEngineBase.Instance.Config(false, user, provider);

        const existing = input.AppID ? MessagingAppEngine.Instance.Apps.find((a) => UUIDsEqual(a.ID, input.AppID)) : undefined;
        const commProvider = existing
            ? resolveProvider(existing.CommunicationProviderID, null)
            : resolveProvider(input.CommunicationProviderID, input.ProviderName);
        const normalized = NormalizeMessagingProviderName(commProvider.Name);

        if (normalized === SLACK_PROVIDER_NAME) {
            return this.buildSlackManifest(input, existing);
        }
        if (!existing) {
            throw new Error('Save the Microsoft Teams app before building its app package.');
        }
        const teams = MessagingAppServerContext.Instance.GetTeamsExtension();
        const pkg = await BuildMessagingAppPackage(existing.ID, user, provider, {
            ValidDomains: ValidDomainsFromURL(teams?.ExplorerBaseURL ?? null),
            AllowedAgentIDs: teams?.AllowedAgentIDs,
        });
        await MessagingAppEngine.Instance.Config(true, user, provider);
        return {
            ProviderName: commProvider.Name,
            FileName: pkg.FileName,
            ZipBase64: pkg.Zip.toString('base64'),
            AppVersion: pkg.Manifest.version,
        };
    }

    private async buildSlackManifest(
        input: MessagingAppsBuildManifestInput,
        existing: MJMessagingAppEntityExtended | undefined,
    ): Promise<MessagingAppsBuildManifestOutput> {
        const serverCtx = MessagingAppServerContext.Instance;
        const slackExt = serverCtx.GetSlackExtension();
        const rootPath = slackExt?.RootPath ?? DEFAULT_SLACK_ROOT_PATH;

        const agentIDs = existing
            ? existing.RoutingMode === 'Assigned Agents'
                ? MessagingAppEngine.Instance.AgentsForApp(existing.ID).map((r) => r.AgentID)
                : []
            : input.AgentIDs ?? [];
        const singleAgent = agentIDs.length === 1 ? AIEngineBase.Instance.Agents.find((a) => UUIDsEqual(a.ID, agentIDs[0])) : undefined;
        const isAllAgents = existing ? existing.RoutingMode === 'All Agents' : agentIDs.length === 0;

        const socketMode = input.SocketMode ?? existing?.ConfigurationObject?.SocketMode === true;
        const sendArtifactFiles = input.SendArtifactFiles ?? existing?.ConfigurationObject?.SendArtifactFiles === true;
        const name = FitText(input.Name?.trim() || existing?.Name || singleAgent?.Name || 'MemberJunction', SLACK_APP_TEXT_LIMITS.AppName);
        const shortDescription = FitText(
            input.ShortDescription?.trim() || existing?.ConfigurationObject?.ShortDescription || singleAgent?.Description || `Chat with ${name} in Slack.`,
            SLACK_APP_TEXT_LIMITS.ShortDescription,
        );
        const rawLong = input.FullDescription?.trim() || existing?.ConfigurationObject?.FullDescription || null;
        const longDescription =
            rawLong && rawLong.length >= SLACK_APP_TEXT_LIMITS.LongDescriptionMin
                ? FitText(rawLong, SLACK_APP_TEXT_LIMITS.LongDescriptionMax)
                : null;

        const takenPaths = MessagingAppEngine.Instance.AppsForProvider(SLACK_PROVIDER_NAME)
            .filter((a) => (!existing || !UUIDsEqual(a.ID, existing.ID)) && !!a.WebhookPath)
            .map((a) => a.WebhookPath!);
        const webhookPath = existing ? existing.WebhookPath : isAllAgents ? null : MakeWebhookPath(name, takenPaths);

        const eventsURL = socketMode ? null : serverCtx.EndpointURL(SlackAppEndpointSubpath(rootPath, webhookPath));
        const interactURL = eventsURL ? `${eventsURL}/interact` : null;
        const slashURL = !socketMode && isAllAgents ? serverCtx.EndpointURL(`${rootPath}/slash`) : null;

        let slashCommands: Array<{ Command: string; Description: string; URL: string | null }> | null = null;
        if (isAllAgents) {
            const health = await serverCtx.GetSlackHealth();
            slashCommands = ReadSlashCommands(health?.Details).map((cmd) => ({
                Command: cmd.Command,
                Description: `Ask ${cmd.AgentName}`,
                URL: slashURL,
            }));
        }

        const accent = MessagingAppEngine.Instance.TeamsPublisherDetails?.AccentColor;
        const backgroundColor = IsHexColor(accent) ? accent!.trim() : DEFAULT_ICON_ACCENT;
        const manifest = BuildSlackAppManifest({
            AppName: name,
            ShortDescription: shortDescription,
            LongDescription: longDescription,
            BackgroundColor: backgroundColor,
            SendArtifactFiles: sendArtifactFiles,
            SocketMode: socketMode,
            EventsURL: eventsURL,
            InteractURL: interactURL,
            SlashCommands: slashCommands,
        });

        const baseURL = serverCtx.EndpointURL(rootPath);
        const iconURL = singleAgent && baseURL?.startsWith('https://') ? `${baseURL}/agent-icons/${singleAgent.ID}.png` : null;

        return {
            ProviderName: SLACK_PROVIDER_NAME,
            ManifestJSON: JSON.stringify(manifest, null, 2),
            CreateAppURL: SlackCreateAppURL(manifest),
            WebhookPath: webhookPath,
            RequestURL: eventsURL,
            IconURL: iconURL,
        };
    }
}

function validateAssignedAgents(agentIDs: readonly string[]): string | null {
    const byID = IndexByUUID(AIEngineBase.Instance.Agents);
    for (const id of agentIDs) {
        const agent = byID.Get(id);
        if (!agent) {
            return `Agent ${id} was not found.`;
        }
        if (agent.Status !== 'Active') {
            return `Agent "${agent.Name}" is not active.`;
        }
    }
    return null;
}

/** Ensures the `@RegisterClass` decorators on the 4 `MessagingApps.*` server operations are retained. */
export function LoadMessagingAppOperations(): void {
    void MessagingAppsGetStatusOperationServer;
    void MessagingAppsVerifyCredentialsOperationServer;
    void MessagingAppsSaveOperationServer;
    void MessagingAppsBuildManifestOperationServer;
}

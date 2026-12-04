/**
 * @module @memberjunction/messaging-adapters
 * @description Bot logins and the adapter settings of each Teams bot.
 */

import { MULTI_TENANT_BOT_TENANT, type MJMessagingBotEntity } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import type { MessagingAdapterSettings } from '../base/types.js';

/** The login of one Azure Bot. `TenantID` is a tenant GUID or `botframework.com` for a multi-tenant bot. */
export interface BotLogin {
    AppID: string;
    Secret: string;
    TenantID: string;
}

/** Settings for `ConfigurationBotFrameworkAuthentication`. */
export interface BotAuthConfig {
    MicrosoftAppId: string;
    MicrosoftAppPassword: string;
    MicrosoftAppType: 'SingleTenant' | 'MultiTenant';
    MicrosoftAppTenantId: string;
}

/** The bot record fields that the Teams runtime uses. */
export type TeamsBotRecord = Pick<MJMessagingBotEntity, 'ID' | 'Name' | 'AgentID' | 'AppID' | 'CredentialID' | 'Path' | 'Status' | 'AppSettingsObject'>;

/** Environment variables that can hold the main bot's login. */
export interface EnvBotValues {
    MICROSOFT_APP_ID?: string;
    MICROSOFT_APP_PASSWORD?: string;
    MICROSOFT_APP_TENANT_ID?: string;
    MICROSOFT_APP_TYPE?: string;
}

/**
 * Reads a bot login from `Azure Service Principal` credential values.
 * @throws Error when a value is missing or `clientId` is not the bot's `AppID`. The message never holds a value.
 */
export function ReadBotLogin(appID: string, values: Record<string, string>): BotLogin {
    const missing = (['tenantId', 'clientId', 'clientSecret'] as const).filter((key) => !values[key]?.trim());
    if (missing.length > 0) {
        throw new Error(`The credential has no ${missing.join(', ')}`);
    }
    if (!UUIDsEqual(values.clientId.trim(), appID.trim())) {
        throw new Error(`The credential clientId is not the bot AppID ${appID}`);
    }
    return { AppID: appID.trim(), Secret: values.clientSecret, TenantID: values.tenantId.trim() };
}

/** The Bot Framework login settings of a bot. A `botframework.com` bot logs in as multi-tenant with no tenant. */
export function ToBotAuthConfig(login: BotLogin): BotAuthConfig {
    const multiTenant = login.TenantID.toLowerCase() === MULTI_TENANT_BOT_TENANT;
    return {
        MicrosoftAppId: login.AppID,
        MicrosoftAppPassword: login.Secret,
        MicrosoftAppType: multiTenant ? 'MultiTenant' : 'SingleTenant',
        MicrosoftAppTenantId: multiTenant ? '' : login.TenantID,
    };
}

/**
 * The main bot login from the extension settings, else from the environment. Null when there is
 * no app ID or no secret. A multi-tenant app type, or no tenant, gives `botframework.com`.
 */
export function ReadEnvBotLogin(settings: MessagingAdapterSettings, env: EnvBotValues): BotLogin | null {
    const appID = (settings.MicrosoftAppId ?? env.MICROSOFT_APP_ID ?? '').trim();
    const secret = settings.MicrosoftAppPassword ?? env.MICROSOFT_APP_PASSWORD ?? '';
    if (!appID || !secret) {
        return null;
    }
    const tenant = (settings.MicrosoftAppTenantId ?? env.MICROSOFT_APP_TENANT_ID ?? '').trim();
    const appType = settings.MicrosoftAppType ?? env.MICROSOFT_APP_TYPE ?? (tenant ? 'SingleTenant' : 'MultiTenant');
    const multiTenant = appType === 'MultiTenant' || !tenant;
    return { AppID: appID, Secret: secret, TenantID: multiTenant ? MULTI_TENANT_BOT_TENANT : tenant };
}

/**
 * The `TeamsAdapter` settings of one bot. They never hold the secret.
 * - All bots: `SendArtifactFiles` comes from the bot record only. A value in the extension settings
 *   is ignored, and the main bot without a record sends no files.
 * - Main bot (no agent): the extension settings with the bot's app ID and tenant.
 * - Agent bot: also pinned to its agent (`LockToDefaultAgent`), with no `AllowedAgentIDs`, with
 *   delegation on, and with no job alert channel.
 * @throws Error when the agent of an agent bot was not found.
 */
export function BuildBotAdapterSettings(
    base: MessagingAdapterSettings,
    bot: TeamsBotRecord | null,
    agentName: string | null,
    login: BotLogin,
): MessagingAdapterSettings {
    const auth = ToBotAuthConfig(login);
    const common: MessagingAdapterSettings = {
        ...base,
        MicrosoftAppId: auth.MicrosoftAppId,
        MicrosoftAppTenantId: auth.MicrosoftAppTenantId,
        MicrosoftAppType: auth.MicrosoftAppType,
        MicrosoftAppPassword: undefined,
        SendArtifactFiles: bot?.AppSettingsObject?.SendArtifactFiles === true,
    };
    if (!bot?.AgentID) {
        return common;
    }
    if (!agentName) {
        throw new Error(`The agent ${bot.AgentID} of bot "${bot.Name}" was not found`);
    }
    return {
        ...common,
        DefaultAgentName: agentName,
        LockToDefaultAgent: true,
        AllowedAgentIDs: undefined,
        DisableDelegation: false,
        JobAlertChannelID: undefined,
    };
}

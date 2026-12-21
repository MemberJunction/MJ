/**
 * @module @memberjunction/messaging-adapters
 * @description Teams app logins and adapter settings for each Teams MessagingApp.
 */

import { MULTI_TENANT_APP_TENANT } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import type { MessagingAppRecord } from '../base/messaging-app-host.js';
import type { MessagingAdapterSettings } from '../base/types.js';

/** The login of one Teams app. `TenantID` is a tenant GUID or `botframework.com` for a multi-tenant app. */
export interface TeamsAppLogin {
    ExternalAppID: string;
    Secret: string;
    TenantID: string;
}

/** Settings for `ConfigurationBotFrameworkAuthentication`. */
export interface TeamsAuthConfig {
    MicrosoftAppId: string;
    MicrosoftAppPassword: string;
    MicrosoftAppType: 'SingleTenant' | 'MultiTenant';
    MicrosoftAppTenantId: string;
}

/** Environment variables that can hold a legacy startup Teams app login. */
export interface EnvTeamsValues {
    MICROSOFT_APP_ID?: string;
    MICROSOFT_APP_PASSWORD?: string;
    MICROSOFT_APP_TENANT_ID?: string;
    MICROSOFT_APP_TYPE?: string;
}

/**
 * Reads a Teams app login from `Teams App` credential values.
 * @throws Error when a value is missing or `clientId` does not match `externalAppID`.
 */
export function ReadTeamsAppLogin(externalAppID: string, values: Record<string, string>): TeamsAppLogin {
    if (Object.keys(values).length === 0) {
        throw new Error('The credential was not found');
    }
    const missing = (['tenantId', 'clientId', 'clientSecret'] as const).filter((key) => !values[key]?.trim());
    if (missing.length > 0) {
        throw new Error(`The credential has no ${missing.join(', ')}`);
    }
    if (!UUIDsEqual(values.clientId.trim(), externalAppID.trim())) {
        throw new Error(`The credential clientId does not match ExternalAppID ${externalAppID}`);
    }
    return { ExternalAppID: externalAppID.trim(), Secret: values.clientSecret, TenantID: values.tenantId.trim() };
}

/** Bot Framework auth config for a Teams app. A `botframework.com` tenant logs in as multi-tenant. */
export function ToTeamsAuthConfig(login: TeamsAppLogin): TeamsAuthConfig {
    const multiTenant = login.TenantID.toLowerCase() === MULTI_TENANT_APP_TENANT;
    return {
        MicrosoftAppId: login.ExternalAppID,
        MicrosoftAppPassword: login.Secret,
        MicrosoftAppType: multiTenant ? 'MultiTenant' : 'SingleTenant',
        MicrosoftAppTenantId: multiTenant ? '' : login.TenantID,
    };
}

/** Reads a startup Teams login from extension settings or environment variables. Returns null when unset. */
export function ReadEnvTeamsLogin(settings: MessagingAdapterSettings, env: EnvTeamsValues): TeamsAppLogin | null {
    const externalAppID = (settings.MicrosoftAppId ?? env.MICROSOFT_APP_ID ?? '').trim();
    const secret = settings.MicrosoftAppPassword ?? env.MICROSOFT_APP_PASSWORD ?? '';
    if (!externalAppID || !secret) {
        return null;
    }
    const tenant = (settings.MicrosoftAppTenantId ?? env.MICROSOFT_APP_TENANT_ID ?? '').trim();
    const appType = settings.MicrosoftAppType ?? env.MICROSOFT_APP_TYPE ?? (tenant ? 'SingleTenant' : 'MultiTenant');
    const multiTenant = appType === 'MultiTenant' || !tenant;
    return { ExternalAppID: externalAppID, Secret: secret, TenantID: multiTenant ? MULTI_TENANT_APP_TENANT : tenant };
}

/**
 * Builds `TeamsAdapter` settings for one MessagingApp record. Secrets are never placed on the returned object.
 * - `All Agents`: inherits extension settings with this app's Microsoft App ID and tenant.
 * - `Assigned Agents` (1 agent): pins `LockToDefaultAgent: true` to that agent.
 * - `Assigned Agents` (multiple agents): restricts `AllowedAgentIDs` to the assigned agents and defaults to the first (default) agent.
 */
export function BuildTeamsAppAdapterSettings(
    base: MessagingAdapterSettings,
    app: MessagingAppRecord,
    assignedAgentIDs: readonly string[],
    defaultAgentName: string | null,
    login: TeamsAppLogin,
): MessagingAdapterSettings {
    const auth = ToTeamsAuthConfig(login);
    const configuredTenant = base.MicrosoftAppTenantId?.trim();
    const allowedTenants = !auth.MicrosoftAppTenantId && configuredTenant
        ? [...(base.AllowedTenantIDs ?? []), configuredTenant]
        : base.AllowedTenantIDs;
    const common: MessagingAdapterSettings = {
        ...base,
        MicrosoftAppId: auth.MicrosoftAppId,
        MicrosoftAppTenantId: auth.MicrosoftAppTenantId,
        MicrosoftAppType: auth.MicrosoftAppType,
        AllowedTenantIDs: allowedTenants,
        MicrosoftAppPassword: undefined,
        SendArtifactFiles: app.ConfigurationObject?.SendArtifactFiles === true,
    };
    if (app.RoutingMode === 'All Agents') {
        return common;
    }
    if (assignedAgentIDs.length === 0 || !defaultAgentName) {
        throw new Error(`Assigned Agents app "${app.Name}" has no valid assigned agent.`);
    }
    if (assignedAgentIDs.length === 1) {
        return {
            ...common,
            DefaultAgentName: defaultAgentName,
            LockToDefaultAgent: true,
            AllowedAgentIDs: undefined,
            DisableDelegation: false,
            JobAlertChannelID: undefined,
        };
    }
    return {
        ...common,
        DefaultAgentName: defaultAgentName,
        LockToDefaultAgent: false,
        AllowedAgentIDs: [...assignedAgentIDs],
        DisableDelegation: false,
        JobAlertChannelID: undefined,
    };
}

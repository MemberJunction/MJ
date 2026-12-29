import { UUIDSet, UUIDsEqual } from '@memberjunction/global';
import type {
    MJMessagingAppAgentEntity,
    MJMessagingAppEntity,
    MJMessagingAppEntity_IMessagingAppConfiguration,
} from '../../generated/entity_subclasses';

/** Tenant value of a multi-tenant Teams app. Bot Framework logs multi-tenant apps in to this tenant. */
export const MULTI_TENANT_APP_TENANT = 'botframework.com';

/** Subsystem name recorded in the credential access log for messaging app logins. */
export const AGENT_RELAY_CREDENTIAL_SUBSYSTEM = 'Agent Relay';

/** Default name of the primary org-wide messaging app. */
export const DEFAULT_MAIN_APP_NAME = 'MJ';

/** Core entity names of the messaging apps and scoped notification targets schema. */
export const MESSAGING_APPS_ENTITY = 'MJ: Messaging Apps';
export const MESSAGING_APP_AGENTS_ENTITY = 'MJ: Messaging App Agents';
export const SCOPED_NOTIFICATION_TARGETS_ENTITY = 'MJ: Scoped Notification Targets';

/** Well-known Communication Provider names for messaging platforms. */
export const TEAMS_PROVIDER_NAME = 'Microsoft Teams';
export const SLACK_PROVIDER_NAME = 'Slack';
export const MESSAGING_BASE_MESSAGE_TYPE = 'Messaging';

export type MessagingAppProviderName = typeof TEAMS_PROVIDER_NAME | typeof SLACK_PROVIDER_NAME;

/** Teams app manifest text limits. */
export const TEAMS_APP_TEXT_LIMITS = {
    ShortName: 30,
    FullName: 100,
    ShortDescription: 80,
    FullDescription: 4000,
    PublisherName: 32,
} as const;

/** Width and height of a Teams color icon. */
export const TEAMS_COLOR_ICON_SIZE = 192;

/** Slack app manifest text limits. */
export const SLACK_APP_TEXT_LIMITS = {
    AppName: 35,
    ShortDescription: 140,
    LongDescriptionMin: 175,
    LongDescriptionMax: 4000,
} as const;

/** Width and height of a Slack app icon. */
export const SLACK_APP_ICON_SIZE = 512;

/** Places where people can use a Teams app. */
export const TEAMS_APP_SCOPES = ['personal', 'team', 'groupChat'] as const;

/** Default Teams app package version when none is stored in Configuration.AppVersion. */
export const DEFAULT_TEAMS_APP_VERSION = '1.0.0';

/** Matches the `NVARCHAR(100)` column width of `MessagingApp.WebhookPath`. */
const MAX_WEBHOOK_PATH_LENGTH = 100;
/** Space reserved at the end of a slug for collision suffixes like `-2`, `-10`. */
const WEBHOOK_PATH_SUFFIX_ROOM = 10;

const GUID_PATTERN = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const SLACK_APP_ID_PATTERN = /^A[A-Z0-9]+$/;
const WEBHOOK_PATH_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Typed configuration JSON of a MessagingApp. */
export type MessagingAppConfiguration = MJMessagingAppEntity_IMessagingAppConfiguration;

/** Subset of MessagingApp fields used by validation and lookup helpers. */
export type MessagingAppRow = Pick<
    MJMessagingAppEntity,
    'ID' | 'Name' | 'CommunicationProviderID' | 'CommunicationProvider' | 'ExternalAppID' | 'WebhookPath' | 'RoutingMode' | 'IsDefault' | 'Status'
>;

/** Subset of MessagingAppAgent fields used by lookup helpers. */
export type MessagingAppAgentRow = Pick<MJMessagingAppAgentEntity, 'ID' | 'MessagingAppID' | 'AgentID' | 'IsDefault'>;

/** Validation problem on one input field. */
export interface MessagingAppFieldError {
    Field: string;
    Message: string;
}

/** Credential type name for each messaging Communication Provider. */
export const CREDENTIAL_TYPE_BY_PROVIDER: Readonly<Record<string, string>> = {
    [TEAMS_PROVIDER_NAME]: 'Teams App',
    [SLACK_PROVIDER_NAME]: 'Slack App',
};

/** Removes leading and trailing occurrences of a single character in linear time. */
export function TrimChar(value: string, char: string): string {
    if (!char) {
        return value;
    }
    const code = char.charCodeAt(0);
    let start = 0;
    let end = value.length;
    while (start < end && value.charCodeAt(start) === code) start++;
    while (end > start && value.charCodeAt(end - 1) === code) end--;
    return value.slice(start, end);
}

/** True when the value is a GUID. */
export function IsGuid(value: string | null | undefined): boolean {
    return !!value && GUID_PATTERN.test(value.trim());
}

/** True when the value is a Slack App ID (`A` followed by uppercase letters and digits). */
export function IsSlackAppID(value: string | null | undefined): boolean {
    return !!value && SLACK_APP_ID_PATTERN.test(value.trim());
}

/** Normalizes a provider name string (`Teams` or `Microsoft Teams` -> `Microsoft Teams`, `Slack` -> `Slack`). */
export function NormalizeMessagingProviderName(name: string | null | undefined): MessagingAppProviderName | null {
    const clean = (name ?? '').trim().toLowerCase();
    if (clean === 'teams' || clean === 'microsoft teams') {
        return TEAMS_PROVIDER_NAME;
    }
    if (clean === 'slack') {
        return SLACK_PROVIDER_NAME;
    }
    return null;
}

/** Returns a format error message for ExternalAppID for the given provider, or null when valid. */
export function ExternalAppIDFormatProblem(providerName: string | null | undefined, externalAppID: string | null | undefined): string | null {
    const normalized = NormalizeMessagingProviderName(providerName);
    if (normalized === SLACK_PROVIDER_NAME) {
        return IsSlackAppID(externalAppID) ? null : 'The App ID must be a Slack App ID: A and then letters and digits.';
    }
    if (normalized === TEAMS_PROVIDER_NAME) {
        return IsGuid(externalAppID) ? null : 'The App ID must be a GUID: the Microsoft App ID of the Azure Bot.';
    }
    return externalAppID?.trim() ? null : 'Enter an External App ID.';
}

/** True when the value is a tenant GUID or the multi-tenant value `botframework.com`. */
export function IsValidTeamsTenant(value: string | null | undefined): boolean {
    return IsGuid(value) || value?.trim().toLowerCase() === MULTI_TENANT_APP_TENANT;
}

/** True when the webhook path has only lowercase letters, digits, and single hyphens, and fits the column. */
export function IsValidWebhookPath(value: string | null | undefined): boolean {
    return !!value && value.length <= MAX_WEBHOOK_PATH_LENGTH && WEBHOOK_PATH_PATTERN.test(value);
}

/** Builds a unique lowercase hyphenated webhook path from a name. */
export function MakeWebhookPath(name: string, takenPaths: Iterable<string>): string {
    const dashed = TrimChar(name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), '-');
    const base = TrimChar(dashed.slice(0, MAX_WEBHOOK_PATH_LENGTH - WEBHOOK_PATH_SUFFIX_ROOM), '-') || 'agent';
    const taken = new Set([...takenPaths].map((path) => path.toLowerCase()));
    if (!taken.has(base)) {
        return base;
    }
    let suffix = 2;
    while (taken.has(`${base}-${suffix}`)) {
        suffix++;
    }
    return `${base}-${suffix}`;
}

/** Credential display name for a messaging app, for example `Microsoft Teams app: Sage`. */
export function CredentialNameForApp(providerName: string, appName: string): string {
    const shortLabel = NormalizeMessagingProviderName(providerName) === TEAMS_PROVIDER_NAME ? 'Teams' : providerName;
    return `${shortLabel} app: ${appName}`;
}

/** Field format problems checked on every MessagingApp save. */
export function MessagingAppFieldProblems(
    fields: Pick<MJMessagingAppEntity, 'CommunicationProvider' | 'ExternalAppID' | 'WebhookPath'>,
): MessagingAppFieldError[] {
    const problems: MessagingAppFieldError[] = [];
    const appIDProblem = ExternalAppIDFormatProblem(fields.CommunicationProvider, fields.ExternalAppID);
    if (appIDProblem) {
        problems.push({ Field: 'ExternalAppID', Message: appIDProblem });
    }
    if (fields.WebhookPath != null && !IsValidWebhookPath(fields.WebhookPath)) {
        problems.push({ Field: 'WebhookPath', Message: 'The webhook path can have only lowercase letters, digits and single hyphens.' });
    }
    return problems;
}

/** Default messaging app for a CommunicationProviderID. */
export function FindDefaultApp<T extends Pick<MJMessagingAppEntity, 'CommunicationProviderID' | 'IsDefault'>>(
    apps: readonly T[],
    providerID: string,
): T | undefined {
    return apps.find((app) => UUIDsEqual(app.CommunicationProviderID, providerID) && app.IsDefault);
}

/** Messaging app for a provider with the given webhook path (case-insensitive). */
export function FindAppByPath<T extends Pick<MJMessagingAppEntity, 'CommunicationProviderID' | 'WebhookPath'>>(
    apps: readonly T[],
    providerID: string,
    path: string,
): T | undefined {
    const wanted = path.toLowerCase();
    return apps.find((app) => UUIDsEqual(app.CommunicationProviderID, providerID) && app.WebhookPath?.toLowerCase() === wanted);
}

/** All MessagingAppAgent rows belonging to a MessagingApp, default agent first. */
export function FindAgentsForApp<T extends Pick<MJMessagingAppAgentEntity, 'MessagingAppID' | 'IsDefault'>>(
    appAgents: readonly T[],
    appID: string,
): T[] {
    return appAgents
        .filter((row) => UUIDsEqual(row.MessagingAppID, appID))
        .sort((a, b) => Number(b.IsDefault) - Number(a.IsDefault));
}

/** First Assigned Agents app serving a given agent on a provider. */
export function FindAppForAgent<
    TApp extends Pick<MJMessagingAppEntity, 'ID' | 'CommunicationProviderID' | 'RoutingMode'>,
    TAgent extends Pick<MJMessagingAppAgentEntity, 'MessagingAppID' | 'AgentID'>,
>(
    apps: readonly TApp[],
    appAgents: readonly TAgent[],
    agentID: string,
    providerID: string,
): TApp | undefined {
    const matchingAppIDs = new UUIDSet(appAgents.filter((row) => UUIDsEqual(row.AgentID, agentID)).map((row) => row.MessagingAppID));
    return apps.find(
        (app) =>
            UUIDsEqual(app.CommunicationProviderID, providerID) &&
            app.RoutingMode === 'Assigned Agents' &&
            matchingAppIDs.Has(app.ID),
    );
}

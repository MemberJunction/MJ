import { UUIDsEqual } from '@memberjunction/global';
import type { MJMessagingBotEntity, MJMessagingBotEntity_IMessagingBotAppSettings } from '../../generated/entity_subclasses';

/** Tenant value of a multi-tenant bot. The Bot Framework SDK logs multi-tenant bots in to this tenant. */
export const MULTI_TENANT_BOT_TENANT = 'botframework.com';

/** Subsystem name in the credential access log for app logins. */
export const AGENT_RELAY_CREDENTIAL_SUBSYSTEM = 'Agent Relay';

/** Name of the main app that MJAPI imports from the environment settings. */
export const IMPORTED_MAIN_BOT_NAME = 'MJ';

/** Entity name of the bot table. */
export const MESSAGING_BOTS_ENTITY = 'MJ: Messaging Bots';

/** Teams app text limits, from the Teams app manifest schema. */
export const TEAMS_APP_TEXT_LIMITS = {
    ShortName: 30,
    FullName: 100,
    ShortDescription: 80,
    FullDescription: 4000,
    PublisherName: 32,
} as const;

/** Width and height of a Teams color icon, from the Teams app manifest schema. */
export const TEAMS_COLOR_ICON_SIZE = 192;

/** Places where people can use a Teams app. */
export const TEAMS_APP_SCOPES = ['personal', 'team', 'groupChat'] as const;

/** Longest bot path: the width of the `Path` column. */
const MAX_BOT_PATH_LENGTH = 100;

/** Characters kept free at the end of a made path for a `-N` suffix. */
const BOT_PATH_SUFFIX_ROOM = 10;

const GUID_PATTERN = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const BOT_PATH_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Chat platform of a bot. */
export type MessagingBotPlatform = MJMessagingBotEntity['Platform'];

/** The `AppSettings` JSON of a bot. */
export type MessagingBotAppSettings = MJMessagingBotEntity_IMessagingBotAppSettings;

/** The bot fields that the finders and checks need. */
export type MessagingBotRow = Pick<MJMessagingBotEntity, 'ID' | 'Platform' | 'Name' | 'AgentID' | 'AppID' | 'Path'>;

/** A problem with one field of a bot. */
export interface MessagingBotFieldError {
    Field: string;
    Message: string;
}

/** True when the value is a GUID. */
export function IsGuid(value: string | null | undefined): boolean {
    return !!value && GUID_PATTERN.test(value.trim());
}

/** True when the value is a tenant GUID or the multi-tenant value `botframework.com`. */
export function IsValidBotTenant(value: string | null | undefined): boolean {
    return IsGuid(value) || value?.trim().toLowerCase() === MULTI_TENANT_BOT_TENANT;
}

/** True when the path has only lowercase letters, digits and single hyphens, and fits the column. */
export function IsValidBotPath(value: string | null | undefined): boolean {
    return !!value && value.length <= MAX_BOT_PATH_LENGTH && BOT_PATH_PATTERN.test(value);
}

/**
 * Makes an agent bot path from the agent name: lowercase, each run of other characters becomes one
 * hyphen, no hyphen at the start or end. Adds `-2`, `-3` and so on when the path is taken.
 */
export function MakeBotPath(agentName: string, takenPaths: Iterable<string>): string {
    const base = agentName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, MAX_BOT_PATH_LENGTH - BOT_PATH_SUFFIX_ROOM)
        .replace(/-+$/g, '') || 'agent';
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

/** Credential type of an app login, by platform. */
export const CREDENTIAL_TYPE_BY_PLATFORM: Readonly<Record<MessagingBotPlatform, string>> = { Teams: 'Teams App' };

/** Name of the credential that holds an app's login, for example `Teams app: Sage`. */
export function CredentialNameForBot(platform: MessagingBotPlatform, botName: string): string {
    return `${platform} app: ${botName}`;
}

/** Format problems of the fields that every bot save checks. */
export function MessagingBotFieldProblems(fields: Pick<MJMessagingBotEntity, 'AppID' | 'Path'>): MessagingBotFieldError[] {
    const problems: MessagingBotFieldError[] = [];
    if (!IsGuid(fields.AppID)) {
        problems.push({ Field: 'AppID', Message: 'The App ID must be a GUID: the Microsoft App ID of the Azure Bot.' });
    }
    if (fields.Path != null && !IsValidBotPath(fields.Path)) {
        problems.push({ Field: 'Path', Message: 'The path can have only lowercase letters, digits and single hyphens.' });
    }
    return problems;
}

/** The platform's main bot: the bot with no agent. */
export function FindMainBot<T extends Pick<MJMessagingBotEntity, 'Platform' | 'AgentID'>>(bots: readonly T[], platform: MessagingBotPlatform): T | undefined {
    return bots.find((bot) => bot.Platform === platform && !bot.AgentID);
}

/** The platform's bot for one agent. */
export function FindBotForAgent<T extends Pick<MJMessagingBotEntity, 'Platform' | 'AgentID'>>(
    bots: readonly T[],
    agentID: string,
    platform: MessagingBotPlatform,
): T | undefined {
    return bots.find((bot) => bot.Platform === platform && !!bot.AgentID && UUIDsEqual(bot.AgentID, agentID));
}

/** The platform's bot with this path. Case is ignored. */
export function FindBotByPath<T extends Pick<MJMessagingBotEntity, 'Platform' | 'Path'>>(
    bots: readonly T[],
    platform: MessagingBotPlatform,
    path: string,
): T | undefined {
    const wanted = path.toLowerCase();
    return bots.find((bot) => bot.Platform === platform && bot.Path?.toLowerCase() === wanted);
}

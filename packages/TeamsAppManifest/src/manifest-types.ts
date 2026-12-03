/**
 * @module @memberjunction/teams-app-manifest
 * @description Types for the Microsoft Teams app manifest (schema v1.30) and for the options that build it.
 * Manifest members keep Microsoft's JSON names.
 */

/** Where people can use the bot: one-to-one chat, team channels, or group chats. */
export type TeamsAppScope = 'personal' | 'team' | 'groupChat';

/** Where Teams shows a command list. The MJ bot uses only the @mention menu. */
export type TeamsCommandTrigger = 'mention';

/** Permissions the app asks from users. */
export type TeamsAppPermission = 'identity' | 'messageTeamMembers';

/** One command in the bot command menu. */
export interface TeamsBotCommand {
    title: string; // case-violation-ok-legacy-back-compat: Teams manifest wire format
    description: string; // case-violation-ok-legacy-back-compat: Teams manifest wire format
}

/** A group of commands that Teams shows for the given scopes. */
export interface TeamsBotCommandList {
    scopes: TeamsAppScope[]; // case-violation-ok-legacy-back-compat: Teams manifest wire format
    triggers: TeamsCommandTrigger[]; // case-violation-ok-legacy-back-compat: Teams manifest wire format
    commands: TeamsBotCommand[]; // case-violation-ok-legacy-back-compat: Teams manifest wire format
}

/** The bot entry of the manifest. */
export interface TeamsBot {
    botId: string; // case-violation-ok-legacy-back-compat: Teams manifest wire format
    scopes: TeamsAppScope[]; // case-violation-ok-legacy-back-compat: Teams manifest wire format
    supportsFiles: boolean; // case-violation-ok-legacy-back-compat: Teams manifest wire format
    isNotificationOnly: boolean; // case-violation-ok-legacy-back-compat: Teams manifest wire format
    commandLists: TeamsBotCommandList[]; // case-violation-ok-legacy-back-compat: Teams manifest wire format
}

/** The developer block of the manifest. */
export interface TeamsAppDeveloper {
    name: string; // case-violation-ok-legacy-back-compat: Teams manifest wire format
    websiteUrl: string; // case-violation-ok-legacy-back-compat: Teams manifest wire format
    privacyUrl: string; // case-violation-ok-legacy-back-compat: Teams manifest wire format
    termsOfUseUrl: string; // case-violation-ok-legacy-back-compat: Teams manifest wire format
}

/** A resource-specific consent permission. */
export interface TeamsResourceSpecificPermission {
    name: string; // case-violation-ok-legacy-back-compat: Teams manifest wire format
    type: 'Application' | 'Delegated'; // case-violation-ok-legacy-back-compat: Teams manifest wire format
}

/** The authorization block of the manifest. */
export interface TeamsAppAuthorization {
    permissions: { resourceSpecific: TeamsResourceSpecificPermission[] }; // case-violation-ok-legacy-back-compat: Teams manifest wire format
}

/** A Microsoft Teams app manifest, schema v1.30. Only the members the MJ bot uses. */
export interface TeamsAppManifest {
    $schema: string;
    manifestVersion: string; // case-violation-ok-legacy-back-compat: Teams manifest wire format
    version: string; // case-violation-ok-legacy-back-compat: Teams manifest wire format
    id: string; // case-violation-ok-legacy-back-compat: Teams manifest wire format
    developer: TeamsAppDeveloper; // case-violation-ok-legacy-back-compat: Teams manifest wire format
    name: { short: string; full: string }; // case-violation-ok-legacy-back-compat: Teams manifest wire format
    description: { short: string; full: string }; // case-violation-ok-legacy-back-compat: Teams manifest wire format
    icons: { color: string; outline: string }; // case-violation-ok-legacy-back-compat: Teams manifest wire format
    accentColor: string; // case-violation-ok-legacy-back-compat: Teams manifest wire format
    bots: TeamsBot[]; // case-violation-ok-legacy-back-compat: Teams manifest wire format
    permissions: TeamsAppPermission[]; // case-violation-ok-legacy-back-compat: Teams manifest wire format
    validDomains: string[]; // case-violation-ok-legacy-back-compat: Teams manifest wire format
    supportsChannelFeatures?: 'tier1'; // case-violation-ok-legacy-back-compat: Teams manifest wire format
    webApplicationInfo?: { id: string }; // case-violation-ok-legacy-back-compat: Teams manifest wire format
    authorization?: TeamsAppAuthorization; // case-violation-ok-legacy-back-compat: Teams manifest wire format
}

/** An agent that gets a command in the bot command menu. */
export interface TeamsManifestAgent {
    /** The agent name. The command title is `AgentCommandName(Name)`. */
    Name: string;
    /** The agent description. The command description is its first sentence. */
    Description?: string | null;
}

/** Input for {@link BuildTeamsAppManifest}. */
export interface TeamsAppManifestOptions {
    /** The app version, `MAJOR.MINOR.PATCH`. Teams needs a higher version for each update of an installed app. */
    AppVersion: string;
    /** The Microsoft App ID of the Azure Bot (the bot's `MICROSOFT_APP_ID`). */
    BotAppId: string;
    /** The Teams app ID. Defaults to {@link BotAppId}. */
    AppId?: string;
    ShortName: string;
    FullName: string;
    ShortDescription: string;
    FullDescription: string;
    DeveloperName: string;
    WebsiteUrl: string;
    PrivacyUrl: string;
    TermsOfUseUrl: string;
    /** Background color for the app icon, `#RRGGBB`. Defaults to {@link DEFAULT_ACCENT_COLOR}. */
    AccentColor?: string;
    /** Domains the app may open, for example the MJ Explorer host. Defaults to none. */
    ValidDomains?: string[];
    /** Where people can use the bot. Defaults to {@link DEFAULT_TEAMS_SCOPES}. */
    Scopes?: TeamsAppScope[];
    /** The agents that get a command. */
    Agents: TeamsManifestAgent[];
    /**
     * Builds the app of one agent: the command menu has only `new`, and {@link Agents} must be empty.
     * The agent answers every message, so it needs no agent commands.
     */
    ForSingleAgent?: boolean;
    /**
     * Asks for the `File.ReadWriteSelected.User` permission, so the bot can read files that people
     * attach in Teams. Off by default. Microsoft docs
     * (https://learn.microsoft.com/en-us/microsoftteams/platform/bots/how-to/bots-filesv4) say Teams
     * refuses an app package with this permission before 15 January 2027, and an app that uses it
     * must be published by 1 March 2027.
     */
    RequestFileUploadPermission?: boolean;
}

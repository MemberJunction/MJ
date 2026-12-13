/**
 * @module @memberjunction/core-entities
 * @description Builds the Slack app manifest of an MJ Slack app and the Slack "create app" link for it.
 */

/** A slash command of an All Agents Slack app. */
export interface SlackManifestSlashCommand {
    Command: string;
    Description: string;
    /** Null with Socket Mode. */
    URL: string | null;
}

/** The values a Slack app manifest is built from. */
export interface SlackAppManifestOptions {
    AppName: string;
    ShortDescription: string;
    LongDescription: string | null;
    /** `#RRGGBB` */
    BackgroundColor: string;
    SendArtifactFiles: boolean;
    SocketMode: boolean;
    /** Null with Socket Mode. */
    EventsURL: string | null;
    /** Null with Socket Mode. */
    InteractURL: string | null;
    /** All Agents apps only. Null for Assigned Agents apps. */
    SlashCommands: SlackManifestSlashCommand[] | null;
}

/** A slash command in Slack's manifest JSON. */
export interface SlackManifestCommand {
    command: string; // case-violation-ok-legacy-back-compat: Slack manifest JSON
    /** Not in a Socket Mode manifest. Slack sends the command over the socket. */
    url?: string; // case-violation-ok-legacy-back-compat: Slack manifest JSON
    description: string; // case-violation-ok-legacy-back-compat: Slack manifest JSON
    should_escape: boolean; // case-violation-ok-legacy-back-compat: Slack manifest JSON
}

/** Slack's manifest JSON. Keys keep Slack's casing. */
export interface SlackAppManifest {
    display_information: { // case-violation-ok-legacy-back-compat: Slack manifest JSON
        name: string; // case-violation-ok-legacy-back-compat: Slack manifest JSON
        description: string; // case-violation-ok-legacy-back-compat: Slack manifest JSON
        long_description?: string; // case-violation-ok-legacy-back-compat: Slack manifest JSON
        background_color: string; // case-violation-ok-legacy-back-compat: Slack manifest JSON
    };
    features: { // case-violation-ok-legacy-back-compat: Slack manifest JSON
        bot_user: { display_name: string; always_online: boolean }; // case-violation-ok-legacy-back-compat: Slack manifest JSON
        app_home: { // case-violation-ok-legacy-back-compat: Slack manifest JSON
            messages_tab_enabled: boolean; // case-violation-ok-legacy-back-compat: Slack manifest JSON
            messages_tab_read_only_enabled: boolean; // case-violation-ok-legacy-back-compat: Slack manifest JSON
            home_tab_enabled: boolean; // case-violation-ok-legacy-back-compat: Slack manifest JSON
        };
        slash_commands?: SlackManifestCommand[]; // case-violation-ok-legacy-back-compat: Slack manifest JSON
    };
    oauth_config: { scopes: { bot: string[] } }; // case-violation-ok-legacy-back-compat: Slack manifest JSON
    settings: { // case-violation-ok-legacy-back-compat: Slack manifest JSON
        event_subscriptions: { request_url?: string; bot_events: string[] }; // case-violation-ok-legacy-back-compat: Slack manifest JSON
        interactivity: { is_enabled: boolean; request_url?: string }; // case-violation-ok-legacy-back-compat: Slack manifest JSON
        socket_mode_enabled: boolean; // case-violation-ok-legacy-back-compat: Slack manifest JSON
        org_deploy_enabled: boolean; // case-violation-ok-legacy-back-compat: Slack manifest JSON
        token_rotation_enabled: boolean; // case-violation-ok-legacy-back-compat: Slack manifest JSON
    };
}

/** The scopes every MJ Slack app requests. */
const BASE_SCOPES = ['app_mentions:read', 'channels:history', 'groups:history', 'im:history', 'chat:write', 'users:read', 'users:read.email'];

/** The events every MJ Slack app receives. */
const SUBSCRIBED_EVENTS = ['app_mention', 'message.im', 'message.channels', 'message.groups'];

/** The page that makes a new Slack app from a manifest. */
const SLACK_CREATE_APP_BASE = 'https://api.slack.com/apps?new_app=1&manifest_json=';

/** Builds the Slack app manifest. With Socket Mode, the manifest has no request URLs and no slash command URLs. */
export function BuildSlackAppManifest(options: SlackAppManifestOptions): SlackAppManifest {
    return {
        display_information: displayInformation(options),
        features: features(options),
        oauth_config: { scopes: { bot: appScopes(options) } },
        settings: settings(options),
    };
}

/** The Slack page that makes a new app from `manifest`. */
export function SlackCreateAppURL(manifest: SlackAppManifest): string {
    return SLACK_CREATE_APP_BASE + encodeURIComponent(JSON.stringify(manifest));
}

function displayInformation(options: SlackAppManifestOptions): SlackAppManifest['display_information'] {
    const info: SlackAppManifest['display_information'] = {
        name: options.AppName,
        description: options.ShortDescription,
        background_color: options.BackgroundColor,
    };
    if (options.LongDescription) {
        info.long_description = options.LongDescription;
    }
    return info;
}

function features(options: SlackAppManifestOptions): SlackAppManifest['features'] {
    const result: SlackAppManifest['features'] = {
        bot_user: { display_name: options.AppName, always_online: true },
        app_home: { messages_tab_enabled: true, messages_tab_read_only_enabled: false, home_tab_enabled: false },
    };
    if (options.SlashCommands && options.SlashCommands.length > 0) {
        result.slash_commands = options.SlashCommands.map((command) => slashCommand(command, options.SocketMode));
    }
    return result;
}

function slashCommand(command: SlackManifestSlashCommand, socketMode: boolean): SlackManifestCommand {
    const result: SlackManifestCommand = { command: command.Command, description: command.Description, should_escape: false };
    if (!socketMode && command.URL) {
        result.url = command.URL;
    }
    return result;
}

function appScopes(options: SlackAppManifestOptions): string[] {
    const scopes = [...BASE_SCOPES];
    if (options.SendArtifactFiles) {
        scopes.push('files:write');
    }
    if (options.SlashCommands !== null) {
        scopes.push('chat:write.customize', 'commands');
    }
    return scopes;
}

function settings(options: SlackAppManifestOptions): SlackAppManifest['settings'] {
    const result: SlackAppManifest['settings'] = {
        event_subscriptions: { bot_events: [...SUBSCRIBED_EVENTS] },
        interactivity: { is_enabled: true },
        socket_mode_enabled: options.SocketMode,
        org_deploy_enabled: false,
        token_rotation_enabled: false,
    };
    if (!options.SocketMode) {
        if (options.EventsURL) {
            result.event_subscriptions.request_url = options.EventsURL;
        }
        if (options.InteractURL) {
            result.interactivity.request_url = options.InteractURL;
        }
    }
    return result;
}

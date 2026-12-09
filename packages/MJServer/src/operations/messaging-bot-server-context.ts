import { BaseSingleton } from '@memberjunction/global';
import type { SlackExtensionInfo, TeamsExtensionInfo } from './messaging-bot-operation-helpers.js';

/** The part of an extension health result that the operations read. */
export interface ExtensionHealth {
    Details?: Record<string, unknown>;
}

/** The server settings that the `MessagingBots.*` operations read. */
export interface MessagingBotServerSettings {
    /** The Teams extension of this server, or null when it is off. */
    GetTeamsExtension: () => TeamsExtensionInfo | null;
    /** The absolute public URL of an API subpath, or null when the server has no URL. */
    EndpointURL: (subpath: string) => string | null;
    /** The health check of the running Teams extension, or null when it is not running. */
    GetTeamsHealth?: () => Promise<ExtensionHealth | null>;
    /** Makes the running Teams extension load the current bot records. Resolves when it is done. */
    RefreshTeamsBots?: () => Promise<void>;
    /** The Slack extension of this server, or null when it is off. */
    GetSlackExtension?: () => SlackExtensionInfo | null;
    /** The health check of the running Slack extension, or null when it is not running. */
    GetSlackHealth?: () => Promise<ExtensionHealth | null>;
    /** Makes the running Slack extension load the current app records. Resolves when it is done. */
    RefreshSlackApps?: () => Promise<void>;
}

/**
 * Holds the server settings of the `MessagingBots.*` operations. This module does not load the
 * server config, so the operations can be imported by tools that have no `mj.config.cjs`.
 * By default Teams and Slack are off and the URL is null. MJServer sets the real settings at start.
 */
export class MessagingBotServerContext extends BaseSingleton<MessagingBotServerContext> {
    protected constructor() {
        super();
    }

    public static get Instance(): MessagingBotServerContext {
        return super.getInstance<MessagingBotServerContext>();
    }

    private settings: MessagingBotServerSettings = { GetTeamsExtension: () => null, EndpointURL: () => null };

    /** Sets the functions that read the Teams extension and make endpoint URLs. */
    public Configure(settings: MessagingBotServerSettings): void {
        this.settings = settings;
    }

    /** The Teams extension of this server, or null when it is off. */
    public GetTeamsExtension(): TeamsExtensionInfo | null {
        return this.settings.GetTeamsExtension();
    }

    /** The absolute public URL of an API subpath, or null when the server has no URL. */
    public EndpointURL(subpath: string): string | null {
        return this.settings.EndpointURL(subpath);
    }

    /** The health check of the running Teams extension, or null. */
    public async GetTeamsHealth(): Promise<ExtensionHealth | null> {
        return this.settings.GetTeamsHealth ? this.settings.GetTeamsHealth() : null;
    }

    /** Makes the running Teams extension load the current bot records. Does nothing when the extension is off. */
    public async RefreshTeamsBots(): Promise<void> {
        if (this.settings.RefreshTeamsBots) {
            await this.settings.RefreshTeamsBots();
        }
    }

    /** The Slack extension of this server, or null when it is off. */
    public GetSlackExtension(): SlackExtensionInfo | null {
        return this.settings.GetSlackExtension ? this.settings.GetSlackExtension() : null;
    }

    /** The health check of the running Slack extension, or null. */
    public async GetSlackHealth(): Promise<ExtensionHealth | null> {
        return this.settings.GetSlackHealth ? this.settings.GetSlackHealth() : null;
    }

    /** Makes the running Slack extension load the current app records. Does nothing when the extension is off. */
    public async RefreshSlackApps(): Promise<void> {
        if (this.settings.RefreshSlackApps) {
            await this.settings.RefreshSlackApps();
        }
    }
}

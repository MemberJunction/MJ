import { BaseSingleton } from '@memberjunction/global';
import type { SlackExtensionInfo, TeamsExtensionInfo } from './messaging-app-operation-helpers.js';

/** Extension health payload shape consumed by `MessagingApps.*` operations. */
export interface ExtensionHealth {
    Details?: Record<string, unknown>;
}

/** Server runtime hooks provided to `MessagingApps.*` operations. */
export interface MessagingAppServerSettings {
    GetTeamsExtension: () => TeamsExtensionInfo | null;
    EndpointURL: (subpath: string) => string | null;
    GetTeamsHealth?: () => Promise<ExtensionHealth | null>;
    RefreshTeamsApps?: () => Promise<void>;
    GetSlackExtension?: () => SlackExtensionInfo | null;
    GetSlackHealth?: () => Promise<ExtensionHealth | null>;
    RefreshSlackApps?: () => Promise<void>;
}

/**
 * Holds runtime hooks for `MessagingApps.*` operations without loading `mj.config.cjs`,
 * allowing CLI and manifest tools to import the module cleanly.
 */
export class MessagingAppServerContext extends BaseSingleton<MessagingAppServerContext> {
    protected constructor() {
        super();
    }

    public static get Instance(): MessagingAppServerContext {
        return super.getInstance<MessagingAppServerContext>();
    }

    private settings: MessagingAppServerSettings = { GetTeamsExtension: () => null, EndpointURL: () => null };

    public Configure(settings: MessagingAppServerSettings): void {
        this.settings = settings;
    }

    public GetTeamsExtension(): TeamsExtensionInfo | null {
        return this.settings.GetTeamsExtension();
    }

    public EndpointURL(subpath: string): string | null {
        return this.settings.EndpointURL(subpath);
    }

    public async GetTeamsHealth(): Promise<ExtensionHealth | null> {
        return this.settings.GetTeamsHealth ? this.settings.GetTeamsHealth() : null;
    }

    public async RefreshTeamsApps(): Promise<void> {
        if (this.settings.RefreshTeamsApps) {
            await this.settings.RefreshTeamsApps();
        }
    }

    public GetSlackExtension(): SlackExtensionInfo | null {
        return this.settings.GetSlackExtension ? this.settings.GetSlackExtension() : null;
    }

    public async GetSlackHealth(): Promise<ExtensionHealth | null> {
        return this.settings.GetSlackHealth ? this.settings.GetSlackHealth() : null;
    }

    public async RefreshSlackApps(): Promise<void> {
        if (this.settings.RefreshSlackApps) {
            await this.settings.RefreshSlackApps();
        }
    }
}

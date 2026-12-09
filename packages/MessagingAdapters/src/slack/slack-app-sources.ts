/**
 * @module @memberjunction/messaging-adapters
 * @description Gives SlackAppHost the Slack app records, logins and changes from the MJ engines.
 */

import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
    IMPORTED_MAIN_BOT_NAME,
    MessagingBotEngine,
    ReadMessagingBotLogin,
    SaveMessagingBotWithCredential,
} from '@memberjunction/core-entities';
import { CredentialEngine } from '@memberjunction/credentials';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { UUIDsEqual } from '@memberjunction/global';
import { filter, map, merge, type Observable } from 'rxjs';
import { ToCredentialChange, type MessagingAppChange, type MessagingAppRecord } from '../base/messaging-app-host.js';
import type { ImportedSlackApp, SlackAppSources, SlackLogin } from './SlackAppHost.js';

/**
 * Reads a Slack login from `Slack App` credential values.
 * @throws Error when the bot token or the signing secret is missing. The message never holds a value.
 */
export function ReadSlackLogin(values: Record<string, string>): SlackLogin {
    if (Object.keys(values).length === 0) {
        throw new Error('The credential was not found');
    }
    const missing = (['botToken', 'signingSecret'] as const).filter((key) => !values[key]?.trim());
    if (missing.length > 0) {
        throw new Error(`The credential has no ${missing.join(', ')}`);
    }
    return { BotToken: values.botToken.trim(), SigningSecret: values.signingSecret.trim(), AppToken: values.appToken?.trim() || null };
}

/** The credential values of an imported app. The app-level token is added only when it is set. */
function importedLogin(app: ImportedSlackApp): Record<string, string> {
    const login: Record<string, string> = { botToken: app.BotToken, signingSecret: app.SigningSecret };
    if (app.AppToken) {
        login.appToken = app.AppToken;
    }
    return login;
}

/** Slack app records from `MessagingBotEngine`, logins from `CredentialEngine`, agent names from `AIEngineBase`. */
export class EngineSlackAppSources implements SlackAppSources {
    constructor(private readonly contextUser: UserInfo, private readonly provider: IMetadataProvider) {}

    /** Loads the three engines. */
    public async Load(): Promise<void> {
        await MessagingBotEngine.Instance.Config(false, this.contextUser, this.provider);
        await CredentialEngine.Instance.Config(false, this.contextUser, this.provider);
        await AIEngineBase.Instance.Config(false, this.contextUser, this.provider);
    }

    public LoadBots(): MessagingAppRecord[] {
        return MessagingBotEngine.Instance.Bots.filter((bot) => bot.Platform === 'Slack');
    }

    /** Reads the login through `ReadMessagingBotLogin`. Reloads the credentials once if the cached values cannot be read. */
    public async ReadLogin(app: MessagingAppRecord): Promise<SlackLogin> {
        try {
            return ReadSlackLogin(await ReadMessagingBotLogin(app, this.contextUser, CredentialEngine.Instance));
        } catch {
            await CredentialEngine.Instance.Config(true, this.contextUser, this.provider);
            return ReadSlackLogin(await ReadMessagingBotLogin(app, this.contextUser, CredentialEngine.Instance));
        }
    }

    public AgentName(agentID: string): string | null {
        return AIEngineBase.Instance.Agents.find((agent) => UUIDsEqual(agent.ID, agentID))?.Name ?? null;
    }

    public get Changes$(): Observable<MessagingAppChange> {
        const apps$ = MessagingBotEngine.Instance.DataChange$.pipe(map((): MessagingAppChange => ({ Kind: 'bots' })));
        const credentials$ = CredentialEngine.Instance.DataChange$.pipe(
            filter((event) => event.config.PropertyName === '_credentials'),
            map(ToCredentialChange),
        );
        return merge(apps$, credentials$);
    }

    /** Saves the All agents app and its credential through `CredentialEngine`, in one transaction. */
    public async SaveImportedMainApp(app: ImportedSlackApp): Promise<void> {
        await SaveMessagingBotWithCredential(
            {
                BotID: null, Platform: 'Slack', Name: IMPORTED_MAIN_BOT_NAME, AgentID: null, Path: null, AppID: app.AppID,
                Login: importedLogin(app),
                AppSettings: app.SocketMode ? { SocketMode: true } : null,
            },
            this.provider,
            this.contextUser,
            CredentialEngine.Instance,
        );
    }
}

/**
 * @module @memberjunction/messaging-adapters
 * @description Unified engine-backed source for MessagingApp records, agent assignments, credentials, and one-time env import.
 */

import { LogStatus, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import {
    DEFAULT_MAIN_APP_NAME,
    MessagingAppEngine,
    ReadMessagingAppLogin,
    SaveMessagingAppWithCredential,
    type MessagingAppConfiguration,
} from '@memberjunction/core-entities';
import { CredentialEngine } from '@memberjunction/credentials';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { UUIDsEqual } from '@memberjunction/global';
import { filter, map, merge, type Observable } from 'rxjs';
import {
    ToCredentialChange,
    type MessagingAppChange,
    type MessagingAppRecord,
    type MessagingAppRecordSource,
} from './messaging-app-host.js';

/** Payload for importing a default MessagingApp from legacy environment/config settings. */
export interface ImportedDefaultMessagingApp {
    ExternalAppID: string;
    Login: Record<string, string | null>;
    Configuration?: MessagingAppConfiguration | null;
}

/** Source interface providing MessagingApp records, credentials, and one-time import for any provider. */
export interface MessagingAppSource extends MessagingAppRecordSource {
    /** Reads decrypted credential values for the app. */
    ReadCredentialValues(app: MessagingAppRecord): Promise<Record<string, string>>;
    /** Saves a default All Agents app and its credential when none exists yet for this provider. */
    SaveImportedDefaultApp(imported: ImportedDefaultMessagingApp): Promise<void>;
}

/**
 * Reads `MJ: Messaging Apps` and `MJ: Messaging App Agents` from `MessagingAppEngine`,
 * credentials from `CredentialEngine`, and agent metadata from `AIEngineBase` for one Communication Provider.
 */
export class EngineMessagingAppSource implements MessagingAppSource {
    constructor(
        private readonly providerName: string,
        private readonly contextUser: UserInfo,
        private readonly provider: IMetadataProvider,
    ) {}

    /** Loads MessagingAppEngine, CredentialEngine, and AIEngineBase. */
    public async Load(): Promise<void> {
        await MessagingAppEngine.Instance.Config(false, this.contextUser, this.provider);
        await CredentialEngine.Instance.Config(false, this.contextUser, this.provider);
        await AIEngineBase.Instance.Config(false, this.contextUser, this.provider);
    }

    public LoadApps(): MessagingAppRecord[] {
        return MessagingAppEngine.Instance.AppsForProvider(this.providerName);
    }

    public AgentIDsForApp(appID: string): string[] {
        return MessagingAppEngine.Instance.AgentsForApp(appID).map((row) => row.AgentID);
    }

    public AgentName(agentID: string): string | null {
        return AIEngineBase.Instance.Agents.find((agent) => UUIDsEqual(agent.ID, agentID))?.Name ?? null;
    }

    public async ReadCredentialValues(app: MessagingAppRecord): Promise<Record<string, string>> {
        try {
            const values = await ReadMessagingAppLogin(app, this.contextUser, CredentialEngine.Instance);
            if (Object.keys(values).length > 0) {
                return values;
            }
        } catch {
            // Retry once after refreshing CredentialEngine cache
        }
        await CredentialEngine.Instance.Config(true, this.contextUser, this.provider);
        return ReadMessagingAppLogin(app, this.contextUser, CredentialEngine.Instance);
    }

    public get Changes$(): Observable<MessagingAppChange> {
        const apps$ = MessagingAppEngine.Instance.DataChange$.pipe(map((): MessagingAppChange => ({ Kind: 'apps' })));
        const credentials$ = CredentialEngine.Instance.DataChange$.pipe(
            filter((event) => event.config.PropertyName === '_credentials'),
            map(ToCredentialChange),
        );
        return merge(apps$, credentials$);
    }

    public async SaveImportedDefaultApp(imported: ImportedDefaultMessagingApp): Promise<void> {
        const provider = MessagingAppEngine.Instance.ProviderByName(this.providerName);
        if (!provider) {
            throw new Error(`Communication Provider "${this.providerName}" is not configured in MJ: Communication Providers.`);
        }
        await SaveMessagingAppWithCredential(
            {
                AppID: null,
                CommunicationProviderID: provider.ID,
                ProviderName: provider.Name,
                Name: DEFAULT_MAIN_APP_NAME,
                ExternalAppID: imported.ExternalAppID,
                WebhookPath: null,
                RoutingMode: 'All Agents',
                AgentIDs: [],
                IsDefault: true,
                Status: 'Active',
                Login: imported.Login,
                Configuration: imported.Configuration ?? null,
            },
            this.provider,
            this.contextUser,
            CredentialEngine.Instance,
        );
        await MessagingAppEngine.Instance.Config(true, this.contextUser, this.provider);
        LogStatus(`${this.providerName}: imported default app "${DEFAULT_MAIN_APP_NAME}" (${imported.ExternalAppID}) from startup settings.`);
    }
}

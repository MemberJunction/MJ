import { BaseEngine, Metadata, type BaseEnginePropertyConfig, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { UUIDSet, UUIDsEqual } from '@memberjunction/global';
import type { Observable } from 'rxjs';
import type {
    MJCommunicationBaseMessageTypeEntity,
    MJCommunicationProviderEntity,
    MJCommunicationProviderMessageTypeEntity,
    MJMessagingAppAgentEntity,
} from '../generated/entity_subclasses';
import { MJMessagingAppEntityExtended } from '../custom/MessagingApps/MJMessagingAppEntityExtended';
import {
    FindAgentsForApp,
    FindAppByPath,
    FindAppForAgent,
    FindDefaultApp,
    MESSAGING_APP_AGENTS_ENTITY,
    MESSAGING_APPS_ENTITY,
    MESSAGING_BASE_MESSAGE_TYPE,
    NormalizeMessagingProviderName,
} from '../custom/MessagingApps/messaging-app-rules';
import { ParseTeamsPublisherDetails, TEAMS_PUBLISHER_DETAILS_SETTING, type ITeamsPublisherDetails } from '../custom/MessagingApps/teams-publisher-details';
import { ApplicationSettingEngine, type ApplicationSettingSaveResult } from './ApplicationSettingEngine';

/**
 * Caches `MJ: Messaging Apps`, `MJ: Messaging App Agents`, and the Communication Providers that
 * support the `Messaging` base message type. Also reads and writes Teams publisher details.
 */
export class MessagingAppEngine extends BaseEngine<MessagingAppEngine> {
    public static get Instance(): MessagingAppEngine {
        return super.getInstance<MessagingAppEngine>();
    }

    private _apps: MJMessagingAppEntityExtended[] = [];
    private _appAgents: MJMessagingAppAgentEntity[] = [];
    private _providers: MJCommunicationProviderEntity[] = [];
    private _providerMessageTypes: MJCommunicationProviderMessageTypeEntity[] = [];
    private _baseMessageTypes: MJCommunicationBaseMessageTypeEntity[] = [];

    public async Config(forceRefresh?: boolean, contextUser?: UserInfo, provider?: IMetadataProvider): Promise<void> {
        await this.settingEngineFor(provider ?? this.ProviderToUse).Config(false, contextUser, provider);
        const configs: Partial<BaseEnginePropertyConfig>[] = [
            { Type: 'entity', EntityName: MESSAGING_APPS_ENTITY, PropertyName: '_apps', CacheLocal: true },
            { Type: 'entity', EntityName: MESSAGING_APP_AGENTS_ENTITY, PropertyName: '_appAgents', CacheLocal: true },
            { Type: 'entity', EntityName: 'MJ: Communication Providers', PropertyName: '_providers', CacheLocal: true },
            { Type: 'entity', EntityName: 'MJ: Communication Provider Message Types', PropertyName: '_providerMessageTypes', CacheLocal: true },
            { Type: 'entity', EntityName: 'MJ: Communication Base Message Types', PropertyName: '_baseMessageTypes', CacheLocal: true },
        ];
        await this.Load(configs, provider, forceRefresh, contextUser);
    }

    /** All MessagingApp records across all providers. */
    public get Apps(): MJMessagingAppEntityExtended[] {
        return this.GetConfigData<MJMessagingAppEntityExtended>('_apps');
    }

    /** Observable emitting whenever MessagingApp records change. */
    public get Apps$(): Observable<MJMessagingAppEntityExtended[]> {
        return this.ObserveProperty<MJMessagingAppEntityExtended>('_apps');
    }

    /** All MessagingAppAgent assignment records. */
    public get AppAgents(): MJMessagingAppAgentEntity[] {
        return this.GetConfigData<MJMessagingAppAgentEntity>('_appAgents');
    }

    /** Observable emitting whenever MessagingAppAgent records change. */
    public get AppAgents$(): Observable<MJMessagingAppAgentEntity[]> {
        return this.ObserveProperty<MJMessagingAppAgentEntity>('_appAgents');
    }

    /** Communication Providers that support the `Messaging` base message type. */
    public get MessagingProviders(): MJCommunicationProviderEntity[] {
        const baseType = this.GetConfigData<MJCommunicationBaseMessageTypeEntity>('_baseMessageTypes').find(
            (t) => t.Type.toLowerCase() === MESSAGING_BASE_MESSAGE_TYPE.toLowerCase(),
        );
        if (!baseType) {
            return [];
        }
        const messagingProviderIDs = new UUIDSet(
            this.GetConfigData<MJCommunicationProviderMessageTypeEntity>('_providerMessageTypes')
                .filter((pmt) => UUIDsEqual(pmt.CommunicationBaseMessageTypeID, baseType.ID) && pmt.Status === 'Active')
                .map((pmt) => pmt.CommunicationProviderID),
        );
        return this.GetConfigData<MJCommunicationProviderEntity>('_providers').filter((p) => messagingProviderIDs.Has(p.ID));
    }

    /** True when at least one active MessagingApp is configured. */
    public get HasActiveMessagingApp(): boolean {
        return this.Apps.some((app) => app.Status === 'Active');
    }

    /** Finds a Communication Provider by ID. */
    public ProviderByID(providerID: string): MJCommunicationProviderEntity | undefined {
        return this.GetConfigData<MJCommunicationProviderEntity>('_providers').find((p) => UUIDsEqual(p.ID, providerID));
    }

    /** Finds a Communication Provider by name (accepts `Teams`, `Microsoft Teams`, `Slack`, etc.). */
    public ProviderByName(name: string): MJCommunicationProviderEntity | undefined {
        const target = (NormalizeMessagingProviderName(name) ?? name.trim()).toLowerCase();
        return this.GetConfigData<MJCommunicationProviderEntity>('_providers').find((p) => p.Name.toLowerCase() === target);
    }

    /** True when the given CommunicationProviderID supports the `Messaging` base message type. */
    public IsMessagingProvider(providerID: string): boolean {
        return this.MessagingProviders.some((p) => UUIDsEqual(p.ID, providerID));
    }

    /** Resolves a provider name or UUID to a CommunicationProviderID, or null when not found. */
    public ResolveProviderID(providerNameOrID: string): string | null {
        const byID = this.ProviderByID(providerNameOrID);
        if (byID) {
            return byID.ID;
        }
        return this.ProviderByName(providerNameOrID)?.ID ?? null;
    }

    /** All apps belonging to a given provider name or ID. */
    public AppsForProvider(providerNameOrID: string): MJMessagingAppEntityExtended[] {
        const providerID = this.ResolveProviderID(providerNameOrID);
        return providerID ? this.Apps.filter((app) => UUIDsEqual(app.CommunicationProviderID, providerID)) : [];
    }

    /** The default app for a provider name or ID. */
    public DefaultApp(providerNameOrID: string): MJMessagingAppEntityExtended | undefined {
        const providerID = this.ResolveProviderID(providerNameOrID);
        return providerID ? FindDefaultApp(this.Apps, providerID) : undefined;
    }

    /** App with the given webhook path on a provider. */
    public AppByPath(providerNameOrID: string, path: string): MJMessagingAppEntityExtended | undefined {
        const providerID = this.ResolveProviderID(providerNameOrID);
        return providerID ? FindAppByPath(this.Apps, providerID, path) : undefined;
    }

    /** Agent assignments for an app, default agent first. */
    public AgentsForApp(appID: string): MJMessagingAppAgentEntity[] {
        return FindAgentsForApp(this.AppAgents, appID);
    }

    /** First Assigned Agents app serving `agentID` on the given provider. */
    public AppForAgent(agentID: string, providerNameOrID: string): MJMessagingAppEntityExtended | undefined {
        const providerID = this.ResolveProviderID(providerNameOrID);
        return providerID ? FindAppForAgent(this.Apps, this.AppAgents, agentID, providerID) : undefined;
    }

    /** Organization-wide Teams publisher details, or null when unset. */
    public get TeamsPublisherDetails(): ITeamsPublisherDetails | null {
        return ParseTeamsPublisherDetails(this.settingEngineFor(this.ProviderToUse).GetSetting(TEAMS_PUBLISHER_DETAILS_SETTING));
    }

    /** Saves Teams publisher details as a global Application Setting. */
    public async SaveTeamsPublisherDetails(details: ITeamsPublisherDetails, contextUser?: UserInfo): Promise<ApplicationSettingSaveResult> {
        return this.settingEngineFor(this.ProviderToUse).SaveSetting(TEAMS_PUBLISHER_DETAILS_SETTING, JSON.stringify(details), undefined, contextUser);
    }

    private settingEngineFor(provider: IMetadataProvider): ApplicationSettingEngine {
        return provider === Metadata.Provider // global-provider-ok: compares with the default provider to pick the global setting engine
            ? ApplicationSettingEngine.Instance
            : (ApplicationSettingEngine.GetProviderInstance(provider, ApplicationSettingEngine) as ApplicationSettingEngine);
    }
}

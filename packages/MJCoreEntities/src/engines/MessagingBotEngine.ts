import { BaseEngine, Metadata, type BaseEnginePropertyConfig, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import type { Observable } from 'rxjs';
import { MJMessagingBotEntityExtended } from '../custom/MessagingBots/MJMessagingBotEntityExtended';
import { FindBotByPath, FindBotForAgent, FindMainBot, MESSAGING_BOTS_ENTITY, type MessagingBotPlatform } from '../custom/MessagingBots/messaging-bot-rules';
import { ParseTeamsPublisherDetails, TEAMS_PUBLISHER_DETAILS_SETTING, type ITeamsPublisherDetails } from '../custom/MessagingBots/teams-publisher-details';
import { ApplicationSettingEngine, type ApplicationSettingSaveResult } from './ApplicationSettingEngine';

/**
 * Caches all `MJ: Messaging Bots` rows. The config has no filter and no order, so saves and deletes
 * update the array in place, and other servers' changes arrive as remote invalidations.
 * Also reads and writes the Teams publisher details through the {@link ApplicationSettingEngine}
 * of the same provider.
 */
export class MessagingBotEngine extends BaseEngine<MessagingBotEngine> {
    public static get Instance(): MessagingBotEngine {
        return super.getInstance<MessagingBotEngine>();
    }

    private _bots: MJMessagingBotEntityExtended[] = [];

    public async Config(forceRefresh?: boolean, contextUser?: UserInfo, provider?: IMetadataProvider): Promise<void> {
        await this.settingEngineFor(provider ?? this.ProviderToUse).Config(false, contextUser, provider);
        const configs: Partial<BaseEnginePropertyConfig>[] = [
            { Type: 'entity', EntityName: MESSAGING_BOTS_ENTITY, PropertyName: '_bots', CacheLocal: true },
        ];
        await this.Load(configs, provider, forceRefresh, contextUser);
    }

    /** All bots of every platform. */
    public get Bots(): MJMessagingBotEntityExtended[] {
        return this.GetConfigData<MJMessagingBotEntityExtended>('_bots');
    }

    /** All bots; emits again after each save, delete or reload. */
    public get Bots$(): Observable<MJMessagingBotEntityExtended[]> {
        return this.ObserveProperty<MJMessagingBotEntityExtended>('_bots');
    }

    /** The platform's main bot: the bot with no agent. */
    public MainBot(platform: MessagingBotPlatform = 'Teams'): MJMessagingBotEntityExtended | undefined {
        return FindMainBot(this.Bots, platform);
    }

    /** The platform's bot for one agent. */
    public BotForAgent(agentID: string, platform: MessagingBotPlatform = 'Teams'): MJMessagingBotEntityExtended | undefined {
        return FindBotForAgent(this.Bots, agentID, platform);
    }

    /** The platform's bot with this path. */
    public BotByPath(platform: MessagingBotPlatform, path: string): MJMessagingBotEntityExtended | undefined {
        return FindBotByPath(this.Bots, platform, path);
    }

    /** The Teams publisher details, or null when they are not set. */
    public get TeamsPublisherDetails(): ITeamsPublisherDetails | null {
        return ParseTeamsPublisherDetails(this.settingEngineFor(this.ProviderToUse).GetSetting(TEAMS_PUBLISHER_DETAILS_SETTING));
    }

    /** Saves the Teams publisher details as a global Application Setting. */
    public async SaveTeamsPublisherDetails(details: ITeamsPublisherDetails, contextUser?: UserInfo): Promise<ApplicationSettingSaveResult> {
        return this.settingEngineFor(this.ProviderToUse).SaveSetting(TEAMS_PUBLISHER_DETAILS_SETTING, JSON.stringify(details), undefined, contextUser);
    }

    /**
     * The Application Setting cache of the provider: the global one for the default provider, else
     * the one bound to the provider's connection.
     */
    private settingEngineFor(provider: IMetadataProvider): ApplicationSettingEngine {
        return provider === Metadata.Provider // global-provider-ok: compares with the default provider to pick the global setting engine
            ? ApplicationSettingEngine.Instance
            : (ApplicationSettingEngine.GetProviderInstance(provider, ApplicationSettingEngine) as ApplicationSettingEngine);
    }
}

import {
    BaseEngine,
    BaseEnginePropertyConfig,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import {
    MEETING_PROVIDER_ENTITY_NAME,
    type MJMeetingProviderAccountEntity,
    type MJMeetingProviderEntity,
} from '@memberjunction/core-entities';
import { SafeJSONParse, UUIDsEqual } from '@memberjunction/global';
import { ResolveMeetingProviderDriver } from '../base/base-meeting-provider.js';
import { ResolveTranscriptSourceDriver } from '../base/base-transcript-source.js';
import type { MeetingProviderAccountConfiguration } from '../base/meeting-recording-types.js';

/** Canonical MJ entity name for `MJ: Meeting Provider Accounts`. */
export const MEETING_PROVIDER_ACCOUNT_ENTITY_NAME = 'MJ: Meeting Provider Accounts' as const;

/**
 * Metadata and configuration cache engine for external meeting providers (`MJ: Meeting Providers`)
 * and their configured accounts (`MJ: Meeting Provider Accounts`).
 *
 * Follows MemberJunction's `BaseEngine` / `BaseSingleton` pattern so provider and account records
 * stay automatically synchronized via `BaseEntity` save/delete/remote-invalidate events.
 */
export class MeetingProviderEngine extends BaseEngine<MeetingProviderEngine> {
    private _providers: MJMeetingProviderEntity[] = [];
    private _accounts: MJMeetingProviderAccountEntity[] = [];

    /** Returns the process-wide singleton instance backed by `GetGlobalObjectStore()`. */
    public static get Instance(): MeetingProviderEngine {
        return super.getInstance<MeetingProviderEngine>();
    }

    /** Loads and caches `MJ: Meeting Providers` and `MJ: Meeting Provider Accounts`. */
    public async Config(
        forceRefresh?: boolean,
        contextUser?: UserInfo,
        provider?: IMetadataProvider
    ): Promise<void> {
        const configs: Partial<BaseEnginePropertyConfig>[] = [
            {
                PropertyName: '_providers',
                EntityName: MEETING_PROVIDER_ENTITY_NAME,
                CacheLocal: true,
            },
            {
                PropertyName: '_accounts',
                EntityName: MEETING_PROVIDER_ACCOUNT_ENTITY_NAME,
                CacheLocal: true,
            },
        ];
        await this.Load(configs, provider, forceRefresh, contextUser);
    }

    /** Cached `MJ: Meeting Providers` entities. */
    public get Providers(): MJMeetingProviderEntity[] {
        return this.GetConfigData<MJMeetingProviderEntity>('_providers');
    }

    /** Cached `MJ: Meeting Provider Accounts` entities. */
    public get Accounts(): MJMeetingProviderAccountEntity[] {
        return this.GetConfigData<MJMeetingProviderAccountEntity>('_accounts');
    }

    /** Looks up a meeting provider by its primary key ID. */
    public GetProviderByID(providerId: string | null | undefined): MJMeetingProviderEntity | undefined {
        if (!providerId?.trim()) {
            return undefined;
        }
        return this.Providers.find((p) => UUIDsEqual(p.ID, providerId));
    }

    /** Looks up a meeting provider by its `Code` (case-insensitive, trimmed). */
    public GetProviderByCode(code: string | null | undefined): MJMeetingProviderEntity | undefined {
        const normalized = code?.trim().toLowerCase();
        if (!normalized) {
            return undefined;
        }
        return this.Providers.find((p) => p.Code?.trim().toLowerCase() === normalized);
    }

    /** Looks up a meeting provider account by its primary key ID. */
    public GetAccountByID(accountId: string | null | undefined): MJMeetingProviderAccountEntity | undefined {
        if (!accountId?.trim()) {
            return undefined;
        }
        return this.Accounts.find((a) => UUIDsEqual(a.ID, accountId));
    }

    /** Looks up a meeting provider account by its `Name` (case-insensitive, trimmed). */
    public GetAccountByName(name: string | null | undefined): MJMeetingProviderAccountEntity | undefined {
        const normalized = name?.trim().toLowerCase();
        if (!normalized) {
            return undefined;
        }
        return this.Accounts.find((a) => a.Name?.trim().toLowerCase() === normalized);
    }

    /** Returns all `Active` accounts belonging to the given `MeetingProviderID`. */
    public GetActiveAccountsForProvider(
        providerId: string | null | undefined
    ): MJMeetingProviderAccountEntity[] {
        if (!providerId?.trim()) {
            return [];
        }
        return this.Accounts.filter(
            (a) => UUIDsEqual(a.MeetingProviderID, providerId) && a.Status === 'Active'
        );
    }

    /**
     * Returns the default `Active` account (`IsDefault === true`) for `providerId`, or `undefined`
     * if no active default account is configured.
     */
    public GetDefaultAccountForProvider(
        providerId: string | null | undefined
    ): MJMeetingProviderAccountEntity | undefined {
        return this.GetActiveAccountsForProvider(providerId).find((a) => a.IsDefault === true);
    }

    /**
     * Safely parses the optional JSON `Configuration` column on a `MJ: Meeting Provider Accounts` row.
     */
    public ParseAccountConfiguration(
        account: Pick<MJMeetingProviderAccountEntity, 'Configuration'> | null | undefined
    ): MeetingProviderAccountConfiguration {
        if (!account?.Configuration || !account.Configuration.trim()) {
            return {};
        }
        const parsed = SafeJSONParse<MeetingProviderAccountConfiguration>(account.Configuration);
        return parsed && typeof parsed === 'object' ? parsed : {};
    }

    /**
     * Returns `true` when `provider` requires external per-user OAuth or organization-wide
     * credentials to schedule meetings or retrieve transcripts.
     *
     * Native providers such as `MJMeet` (`MJMeetProvider` / `MJMeetTranscriptSource`) override
     * `RequiresProviderCredentials = false`, so callers skip connected-account / OAuth checks.
     */
    public ProviderRequiresCredentials(
        provider: Pick<
            MJMeetingProviderEntity,
            'MeetingDriverClass' | 'TranscriptDriverClass' | 'ConnectedAccountProvider' | 'UserCredentialTypeID' | 'OrgCredentialTypeID'
        > | null | undefined
    ): boolean {
        if (!provider) {
            return true;
        }
        const meetingDriver = ResolveMeetingProviderDriver(provider.MeetingDriverClass);
        if (meetingDriver) {
            return meetingDriver.RequiresProviderCredentials;
        }
        const transcriptDriver = ResolveTranscriptSourceDriver(provider.TranscriptDriverClass);
        if (transcriptDriver) {
            return transcriptDriver.RequiresProviderCredentials;
        }
        return Boolean(
            provider.ConnectedAccountProvider ||
                provider.UserCredentialTypeID ||
                provider.OrgCredentialTypeID
        );
    }
}

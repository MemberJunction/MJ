/**
 * StopBackgroundMetadataRefreshes: teardown stops every timer-driven metadata refresh before the
 * provider's connection closes. Without it, the metadata rows a CLI command saves just before
 * exiting (`mj sync push`) arm a refresh that runs against the pool the command has already
 * closed, and every read it makes fails with "Connection pool is closed".
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { GetGlobalObjectStore } from '@memberjunction/global';
import { CacheCategory } from '../generic/localCacheManager';
import type { CacheChangedEvent } from '../generic/localCacheManager';
import { ProviderBase } from '../generic/providerBase';
import { TestMetadataProvider } from './mocks/TestMetadataProvider';
import type { BaseEntity, BaseEntityEvent } from '../generic/baseEntity';
import type { DatasetResultType } from '../generic/interfaces';

const MEMBER_ENTITY = 'MJ: Entities';

/** Exposes the protected refresh seams and lets a test hold a refresh open. */
class TeardownProvider extends TestMetadataProvider {
    public MemberRefreshesStarted = 0;
    public MemberRefreshesFinished = 0;
    public PeerChecks = 0;
    /** When set, a member refresh waits on it — a refresh still running when teardown begins. */
    public HoldRefresh: Promise<void> | null = null;
    /** When set, a member refresh fails with it — a read that fails and schedules a retry. */
    public FailRefreshWith: string | null = null;

    protected override async RefreshAfterMetadataMemberChange(): Promise<boolean> {
        this.MemberRefreshesStarted++;
        if (this.HoldRefresh) {
            await this.HoldRefresh;
        }
        if (this.FailRefreshWith) {
            throw new Error(this.FailRefreshWith);
        }
        this.MemberRefreshesFinished++;
        return true;
    }

    public override async RefreshIfNeeded(): Promise<boolean> {
        this.PeerChecks++;
        return true;
    }

    public RegisterMembership(entityNames: string[]): void {
        const dataset: DatasetResultType = {
            DatasetID: 'ds-metadata',
            DatasetName: 'MJ_Metadata',
            Success: true,
            Status: '',
            LatestUpdateDate: new Date(),
            Results: entityNames.map((name, i) => ({ Code: `Item${i}`, EntityName: name, EntityID: `ent-${i}`, Results: [] })),
        };
        this.registerMetadataDatasetMembership(dataset);
    }

    public WriteMemberEntity(): void {
        const fakeEntity = { EntityInfo: { Name: MEMBER_ENTITY }, ProviderToUse: undefined } as unknown as BaseEntity;
        const event = { type: 'save', baseEntity: fakeEntity, payload: null } as BaseEntityEvent;
        this.handleMetadataMemberEntityEvent(MEMBER_ENTITY.toLowerCase(), event);
    }

    public ScheduleRetry(): void {
        (this as unknown as { scheduleMetadataRefreshRetry(reason: string): void }).scheduleMetadataRefreshRetry('test');
    }

    public Stop(): Promise<void> {
        return this.StopBackgroundMetadataRefreshes();
    }
}

const peerNotice = (): CacheChangedEvent => ({
    CacheKey: '___MJCore_Metadata_Timestamps', Category: CacheCategory.Default, Action: 'set',
    Timestamp: Date.now(), SourceServerId: 'peer',
});

/** Long enough for any armed refresh timer — debounce, jitter, or the first retry delay — to fire. */
const settleWindowMs = (): number =>
    ProviderBase.MetadataDatasetRefreshDebounceMs + ProviderBase.PeerMetadataNoticeJitterMs + Math.max(0, ...ProviderBase.MetadataRefreshRetryDelaysMs) + 100;

describe('ProviderBase.StopBackgroundMetadataRefreshes', () => {
    beforeEach(() => {
        delete GetGlobalObjectStore()['___SINGLETON__LocalCacheManager'];
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('cancels a member-change refresh armed by a write just before teardown', async () => {
        const provider = new TeardownProvider();
        provider.RegisterMembership([MEMBER_ENTITY]);
        provider.WriteMemberEntity();

        await provider.Stop();
        await vi.advanceTimersByTimeAsync(settleWindowMs());

        expect(provider.MemberRefreshesStarted).toBe(0);
    });

    it('arms no refresh for a write that arrives after teardown', async () => {
        const provider = new TeardownProvider();
        provider.RegisterMembership([MEMBER_ENTITY]);

        await provider.Stop();
        provider.WriteMemberEntity();
        await vi.advanceTimersByTimeAsync(settleWindowMs());

        expect(provider.MemberRefreshesStarted).toBe(0);
    });

    it('waits for a refresh that is already running before it returns', async () => {
        const provider = new TeardownProvider();
        provider.RegisterMembership([MEMBER_ENTITY]);
        let release!: () => void;
        provider.HoldRefresh = new Promise<void>(resolve => { release = resolve; });
        provider.WriteMemberEntity();
        await vi.advanceTimersByTimeAsync(ProviderBase.MetadataDatasetRefreshDebounceMs + 50);
        expect(provider.MemberRefreshesStarted).toBe(1);

        let stopped = false;
        const stopping = provider.Stop().then(() => { stopped = true; });
        await vi.advanceTimersByTimeAsync(0);
        expect(stopped).toBe(false); // the running refresh still holds the connection

        release();
        await stopping;
        expect(stopped).toBe(true);
        expect(provider.MemberRefreshesFinished).toBe(1);
    });

    it('returns once a running refresh fails instead of rejecting', async () => {
        const provider = new TeardownProvider();
        provider.RegisterMembership([MEMBER_ENTITY]);
        let release!: () => void;
        provider.HoldRefresh = new Promise<void>(resolve => { release = resolve; });
        provider.FailRefreshWith = 'Connection pool is closed. Cannot execute SQL query.';
        provider.WriteMemberEntity();
        await vi.advanceTimersByTimeAsync(ProviderBase.MetadataDatasetRefreshDebounceMs + 50);

        const stopping = provider.Stop();
        release();
        await expect(stopping).resolves.toBeUndefined();
    });

    it('does not schedule a refresh retry after teardown', async () => {
        const provider = new TeardownProvider();
        await provider.Stop();

        provider.ScheduleRetry();
        await vi.advanceTimersByTimeAsync(settleWindowMs());

        expect(provider.MemberRefreshesStarted).toBe(0);
    });

    it('cancels a retry that was already scheduled', async () => {
        const provider = new TeardownProvider();
        provider.ScheduleRetry();

        await provider.Stop();
        await vi.advanceTimersByTimeAsync(settleWindowMs());

        expect(provider.MemberRefreshesStarted).toBe(0);
    });

    it('cancels a pending peer-notice check and runs none for later notices', async () => {
        const provider = new TeardownProvider();
        expect(provider.HandlePeerMetadataNotice(peerNotice())).toBe(true);

        await provider.Stop();
        expect(provider.HandlePeerMetadataNotice(peerNotice())).toBe(true); // still recognized as a notice
        await vi.advanceTimersByTimeAsync(settleWindowMs());

        expect(provider.PeerChecks).toBe(0);
    });

    it('leaves refreshes running normally on a provider that was never stopped', async () => {
        const provider = new TeardownProvider();
        provider.RegisterMembership([MEMBER_ENTITY]);
        provider.WriteMemberEntity();
        provider.HandlePeerMetadataNotice(peerNotice());

        await vi.advanceTimersByTimeAsync(settleWindowMs());

        expect(provider.MemberRefreshesFinished).toBe(1);
        expect(provider.PeerChecks).toBe(1);
    });
});

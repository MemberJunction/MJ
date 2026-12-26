import { describe, it, expect, vi, afterEach } from 'vitest';
import { ClientRealtimeSessionConfig } from '@memberjunction/ai';
import {
    BaseRealtimeClient,
    RealtimeClientReconnectContext,
    RefreshedRealtimeClientCredential,
} from '../generic/baseRealtimeClient';

class RefreshConcurrencyStubClient extends BaseRealtimeClient {
    public SingleUseToken = true;
    public ReconnectContexts: RealtimeClientReconnectContext[] = [];

    public async Connect(_config: ClientRealtimeSessionConfig, _micStream: MediaStream): Promise<void> {}
    public SendText(_text: string): void {}
    public SendContextNote(_text: string): void {}
    public RequestSpokenUpdate(_instructions: string): void {}
    public SendToolResult(_callID: string, _outputJson: string): void {}
    public CancelActiveResponse(): void {}
    public SetMuted(_muted: boolean): void {}
    public async Disconnect(): Promise<void> {
        this.DisposeReconnectTimers();
    }
    public get IsBusy(): boolean {
        return false;
    }
    public get IsAudioPlaying(): boolean {
        return false;
    }
    protected override get RequiresFreshTokenPerReconnect(): boolean {
        return this.SingleUseToken;
    }
    protected override async Reconnect(context: RealtimeClientReconnectContext): Promise<void> {
        this.ReconnectContexts.push(context);
    }
}

interface Deferred<T> {
    promise: Promise<T>;
    resolve: (value: T) => void;
    reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

function makeConfig(token: string, expiresOffsetMs = 1_800_000, connectionMaxSeconds = 600): ClientRealtimeSessionConfig {
    return {
        Provider: 'test',
        Model: 'test-model',
        EphemeralToken: token,
        ExpiresAt: new Date(Date.now() + expiresOffsetMs).toISOString(),
        SessionConfig: { connectionMaxSeconds, reconnectBufferSeconds: 10 },
    };
}

describe('BaseRealtimeClient credential refresh concurrency and session isolation', () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it('preserves a newer credential when an earlier concurrent refresh resolves later', async () => {
        vi.useFakeTimers();
        const client = new RefreshConcurrencyStubClient();
        client.ApplySessionConfigTiming(makeConfig('tok-v1', 1_800_000, 600));

        const deferreds: Deferred<RefreshedRealtimeClientCredential>[] = [];
        client.SetTokenRefreshCallback(() => {
            const d = createDeferred<RefreshedRealtimeClientCredential>();
            deferreds.push(d);
            return d.promise;
        });

        const earlierRefresh = client['refreshCredentialForReconnect']();
        const newerRefresh = client['refreshCredentialForReconnect']();
        expect(deferreds).toHaveLength(2);

        deferreds[1].resolve({
            EphemeralToken: 'tok-v3',
            ExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
            ConnectionMaxSeconds: 450,
            SessionConfig: {},
        });
        await newerRefresh;

        // Simulate a connection opened on tok-v3 so connectionsOnCredential becomes 1.
        client['connectionsOnCredential'] = 1;

        deferreds[0].resolve({
            EphemeralToken: 'tok-v2-older',
            ExpiresAt: new Date(Date.now() + 2_400_000).toISOString(),
            ConnectionMaxSeconds: 120,
            SessionConfig: {},
        });
        const earlierResult = await earlierRefresh;

        expect(client['currentCredential'].EphemeralToken).toBe('tok-v3');
        expect(earlierResult.EphemeralToken).toBe('tok-v3');
        expect(client['connectionsOnCredential']).toBe(1);
        expect(client.CallDurationSeconds).toBe(450);

        await client.Disconnect();
    });

    it('deduplicates concurrent proactive and reconnect credential refreshes', async () => {
        vi.useFakeTimers();
        const client = new RefreshConcurrencyStubClient();
        client.ApplySessionConfigTiming(makeConfig('tok-v1', 1_800_000, 600));

        const deferred = createDeferred<RefreshedRealtimeClientCredential>();
        let callCount = 0;
        client.SetTokenRefreshCallback(() => {
            callCount++;
            return deferred.promise;
        });

        const proactivePromise = client['refreshCredentialProactively']();
        const reconnectPromise = client['joinOrStartReconnectRefresh']();

        expect(callCount).toBe(1);

        deferred.resolve({
            EphemeralToken: 'tok-shared',
            ExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
            SessionConfig: {},
        });

        await Promise.all([proactivePromise, reconnectPromise]);
        expect(client['currentCredential'].EphemeralToken).toBe('tok-shared');

        await client.Disconnect();
    });

    it('does not join or apply a prior session refresh after Disconnect and new ApplySessionConfigTiming', async () => {
        vi.useFakeTimers();
        const client = new RefreshConcurrencyStubClient();
        client.ApplySessionConfigTiming(makeConfig('tok-session-1', 1_800_000, 600));

        const deferreds: Deferred<RefreshedRealtimeClientCredential>[] = [];
        client.SetTokenRefreshCallback(() => {
            const d = createDeferred<RefreshedRealtimeClientCredential>();
            deferreds.push(d);
            return d.promise;
        });

        // Start a reconnect refresh during session 1.
        const session1Refresh = client['joinOrStartReconnectRefresh']();
        expect(deferreds).toHaveLength(1);

        // End session 1 while its refresh is still pending.
        await client.Disconnect();

        // Reuse the client instance for session 2.
        client.ApplySessionConfigTiming(makeConfig('tok-session-2', 1_800_000, 500));

        // Session 2 starts its own reconnect refresh; it must not join session 1's pending promise.
        const session2Refresh = client['joinOrStartReconnectRefresh']();
        expect(deferreds).toHaveLength(2);

        // Session 1's stale refresh settles after session 2 started.
        deferreds[0].resolve({
            EphemeralToken: 'tok-session-1-refreshed',
            ExpiresAt: new Date(Date.now() + 7_200_000).toISOString(),
            ConnectionMaxSeconds: 180,
            SessionConfig: {},
        });
        await session1Refresh;

        // Session 2's credential and timing must remain intact.
        expect(client['currentCredential'].EphemeralToken).toBe('tok-session-2');
        expect(client.CallDurationSeconds).toBe(500);

        // Complete session 2's refresh cleanly.
        deferreds[1].resolve({
            EphemeralToken: 'tok-session-2-refreshed',
            ExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
            SessionConfig: {},
        });
        await session2Refresh;

        expect(client['currentCredential'].EphemeralToken).toBe('tok-session-2-refreshed');
        await client.Disconnect();
    });

    it('ignores a refresh completion that arrives after DisposeReconnectTimers', async () => {
        vi.useFakeTimers();
        const client = new RefreshConcurrencyStubClient();
        client.ApplySessionConfigTiming(makeConfig('tok-initial', 1_800_000, 600));

        const deferred = createDeferred<RefreshedRealtimeClientCredential>();
        client.SetTokenRefreshCallback(() => deferred.promise);

        const refreshPromise = client['refreshCredentialForReconnect']();
        await client.Disconnect();

        deferred.resolve({
            EphemeralToken: 'tok-after-dispose',
            ExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
            ConnectionMaxSeconds: 200,
            SessionConfig: {},
        });
        await refreshPromise;

        expect(client['currentCredential'].EphemeralToken).toBe('tok-initial');
        expect(client.CallDurationSeconds).toBe(600);
    });
});

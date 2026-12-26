import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BehaviorSubject } from 'rxjs';
import { RegisterClass } from '@memberjunction/global';
import { BaseRealtimeClient, type ILocalMediaController, type LocalMediaResult, type LocalMediaState } from '@memberjunction/ai-realtime-client';
import type { IMetadataProvider } from '@memberjunction/core';
import { RealtimeSessionRuntime, type IRealtimeMediaHost, type StartRealtimeClientSessionResult } from '../index';

class Gate<T = void> {
    public Resolve!: (v: T) => void;
    public Reject!: (e: unknown) => void;
    public readonly Promise = new Promise<T>((a, b) => {
        this.Resolve = a;
        this.Reject = b;
    });
}
class Track {
    public enabled = true;
    public Stops = 0;
    public readyState = 'live';
    public stop(): void {
        this.Stops++;
        this.readyState = 'ended';
    }
}
class Stream {
    public readonly Track = new Track();
    public getAudioTracks(): Track[] {
        return [this.Track];
    }
    public getTracks(): Track[] {
        return [this.Track];
    }
}
const connects: Gate[] = [];
@RegisterClass(BaseRealtimeClient, 'mic-restart-test')
class MatrixClient extends BaseRealtimeClient {
    public async Connect(): Promise<void> {
        const g = new Gate();
        connects.push(g);
        await g.Promise;
        this.emitStateChange('listening');
    }
    public SendText(): void {}
    public CancelActiveResponse(): void {}
    public SendContextNote(): void {}
    public RequestSpokenUpdate(): void {}
    public SendToolResult(): void {}
    public SetMuted(): void {}
    public async ReplaceMicrophone(): Promise<void> {}
    public async Disconnect(): Promise<void> {}
    public get IsBusy(): boolean {
        return false;
    }
    public get IsAudioPlaying(): boolean {
        return false;
    }
}
const minted = (id: string) =>
    ({ AgentSessionId: id, ConversationId: `c-${id}`, Provider: 'mic-restart-test', Model: 'm', EphemeralToken: 't', ExpiresAt: '2030-01-01T00:00:00Z', SessionConfigJson: '{}' }) as StartRealtimeClientSessionResult;
const flush = () => new Promise<void>((r) => setTimeout(r, 0));

function world(useController: boolean) {
    const opens: Gate[] = [];
    const streams: Stream[] = [];
    const disposed: number[] = [];
    const releases: boolean[] = [];
    const mints: Gate<StartRealtimeClientSessionResult>[] = [];
    const open = async (): Promise<Stream> => {
        const i = opens.length;
        opens.push(new Gate());
        await opens[i].Promise;
        const s = new Stream();
        streams[i] = s;
        return s;
    };
    const host: IRealtimeMediaHost = {
        AcquireMicrophone: async () => (await open()) as unknown as MediaStream,
        ReleaseMicrophone: async () => {
            releases.push(streams.some((s) => s && s.Track.readyState === 'live'));
        },
        ...(useController
            ? {
                  CreateLocalMediaController: () => {
                      const i = disposed.push(0) - 1;
                      const state = new BehaviorSubject<LocalMediaState>({ Camera: { Status: 'off' }, Microphone: { Status: 'off' }, Devices: [] });
                      let mine: Stream | null = null;
                      return {
                          State: state.value,
                          State$: state,
                          GetStream: () => mine,
                          RefreshDevices: async () => [],
                          Start: async () => {
                              mine = await open();
                              return { Status: 'started', Stream: mine } as unknown as LocalMediaResult;
                          },
                          SwitchDevice: async () => ({ Status: 'started', Stream: mine }) as unknown as LocalMediaResult,
                          Stop: () => undefined,
                          Dispose: () => {
                              disposed[i]++;
                          },
                      } as unknown as ILocalMediaController;
                  },
              }
            : {}),
    };
    const runtime = new RealtimeSessionRuntime(host);
    runtime.Provider = {
        sessionId: 't',
        ExecuteGQL: async () => ({ CloseAgentSession: true }),
        PushStatusUpdates: () => ({ subscribe: () => ({ unsubscribe: () => undefined }) }),
    } as unknown as IMetadataProvider;
    runtime.Launcher = {
        Launch: () => {
            const g = new Gate<StartRealtimeClientSessionResult>();
            mints.push(g);
            return g.Promise;
        },
    };
    return { opens, streams, disposed, releases, mints, runtime };
}

describe('RealtimeSessionRuntime — a second start while the first start still holds the microphone', () => {
    beforeEach(() => {
        connects.length = 0;
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
    });
    afterEach(() => {
        vi.restoreAllMocks();
    });

    type Stage = 'opening' | 'opened' | 'minted-while-opening' | 'connecting' | 'mint-fails-while-opening';
    const cases: { Controller: boolean; Stage: Stage; FirstSettles: 'before' | 'after' }[] = [
        { Controller: false, Stage: 'opened', FirstSettles: 'before' },
        { Controller: false, Stage: 'opened', FirstSettles: 'after' },
        { Controller: false, Stage: 'minted-while-opening', FirstSettles: 'after' },
        { Controller: false, Stage: 'connecting', FirstSettles: 'after' },
        { Controller: true, Stage: 'opening', FirstSettles: 'before' },
        { Controller: true, Stage: 'opening', FirstSettles: 'after' },
        { Controller: true, Stage: 'opened', FirstSettles: 'before' },
        { Controller: true, Stage: 'opened', FirstSettles: 'after' },
        { Controller: true, Stage: 'minted-while-opening', FirstSettles: 'before' },
        { Controller: true, Stage: 'minted-while-opening', FirstSettles: 'after' },
        { Controller: true, Stage: 'connecting', FirstSettles: 'before' },
        { Controller: true, Stage: 'connecting', FirstSettles: 'after' },
        { Controller: true, Stage: 'mint-fails-while-opening', FirstSettles: 'before' },
        { Controller: true, Stage: 'mint-fails-while-opening', FirstSettles: 'after' },
    ];
    for (const { Controller: useController, Stage: stage, FirstSettles: firstSettles } of cases) {
        const lateFirst = firstSettles === 'before';
        it(`${useController ? 'controller' : 'plain'} / ${stage} / first settles ${firstSettles} the second is live`, async () => {
            const w = world(useController);
            const first = w.runtime.StartRealtimeSession('a');
            await flush();
            if (stage === 'opened' || stage === 'connecting' ) w.opens[0].Resolve();
            if (stage === 'minted-while-opening' || stage === 'connecting') w.mints[0].Resolve(minted('s1'));
            await flush();
            if (stage.startsWith('mint-fails')) {
                w.mints[0].Reject(new Error('mint'));
                await first;
            } else {
                await w.runtime.EndRealtimeSession();
            }
            const second = w.runtime.StartRealtimeSession('b');
            await flush();
            const settleFirst = async () => {
                w.opens[0].Resolve();
                w.mints[0].Resolve(minted('s1'));
                if (stage === 'connecting') connects[0].Resolve();
                await first;
                await flush();
            };
            if (lateFirst) await settleFirst();
            w.opens[1].Resolve();
            w.mints[1].Resolve(minted('s2'));
            await flush();
            connects[connects.length - 1].Resolve();
            await second;
            if (!lateFirst) await settleFirst();

            expect(w.runtime.IsActive).toBe(true);
            expect(w.streams[0].Track.readyState).toBe('ended');
            expect(w.streams[1].Track.readyState).toBe('live');
            expect(w.releases).not.toContain(true);
            if (useController) expect(w.disposed).toEqual([1, 0]);

            await w.runtime.EndRealtimeSession();
            expect(w.streams[1].Track.readyState).toBe('ended');
            expect(w.releases.length).toBeGreaterThanOrEqual(1);
            expect(w.releases.length).toBeLessThanOrEqual(2);
            if (useController) expect(w.disposed).toEqual([1, 1]);
        });
    }
});

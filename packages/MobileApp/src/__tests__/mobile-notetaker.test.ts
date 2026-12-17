import { describe, it, expect, vi } from 'vitest';
import { EncodeRecordingShard } from '@memberjunction/ai-core-plus';
import {
    EncryptedOfflineShardQueue,
    MobileNotetakerController,
    type IMobileEncryptedShardStore,
    type MobileBackgroundCaptureHost,
    type MobileBackgroundControlsState,
    type QueuedMobileShardRecord,
} from '../notetaker/MobileNotetakerController';

describe('MobileNotetakerController & EncryptedOfflineShardQueue (Wave 7 §8)', () => {
    function createInMemoryEncryptedStore(): IMobileEncryptedShardStore & { records: Map<string, QueuedMobileShardRecord> } {
        const records = new Map<string, QueuedMobileShardRecord>();
        return {
            records,
            EncryptAndSave: async (input) => {
                // XOR toy cipher solely for verifying non-plaintext rest storage in unit tests
                const cipher = new Uint8Array(input.PlaintextBytes.length);
                for (let i = 0; i < input.PlaintextBytes.length; i++) {
                    cipher[i] = input.PlaintextBytes[i] ^ 0x5a;
                }
                const rec: QueuedMobileShardRecord = {
                    Key: input.Key,
                    SessionId: input.SessionId,
                    ShardIndex: input.ShardIndex,
                    RecordedAtIso: input.RecordedAtIso,
                    EncryptedPayloadBase64: Buffer.from(cipher).toString('base64'),
                };
                records.set(rec.Key, rec);
                return rec;
            },
            ListPending: async (sessionId) =>
                [...records.values()].filter((r) => !sessionId || r.SessionId === sessionId),
            Decrypt: async (rec) => {
                const cipher = Buffer.from(rec.EncryptedPayloadBase64, 'base64');
                const plain = new Uint8Array(cipher.length);
                for (let i = 0; i < cipher.length; i++) {
                    plain[i] = cipher[i] ^ 0x5a;
                }
                return plain;
            },
            Purge: async (key) => {
                records.delete(key);
            },
        };
    }

    it('enforces mandatory disclosure & bot-join refusal, drives Live Activity / Foreground Service lock-screen controls, buffers encrypted MJOPUS1 shards offline, and purges local copies on ack', async () => {
        let nowMs = Date.parse('2026-12-05T15:00:00.000Z');
        const store = createInMemoryEncryptedStore();
        const uploadedIndices: number[] = [];
        const uploader = vi.fn(async (shard: { ShardIndex: number }) => {
            uploadedIndices.push(shard.ShardIndex);
            return { Acknowledged: true };
        });
        const queue = new EncryptedOfflineShardQueue(store, uploader);

        const controlListeners: Array<(action: 'pause' | 'resume' | 'stop' | 'bookmark') => Promise<void> | void> = [];
        const bgUpdates: MobileBackgroundControlsState[] = [];
        const bgHost: MobileBackgroundCaptureHost = {
            Platform: 'ios',
            StartBackgroundSession: vi.fn(async (s) => {
                bgUpdates.push(s);
            }),
            UpdateBackgroundSession: vi.fn(async (s) => {
                bgUpdates.push(s);
            }),
            EndBackgroundSession: vi.fn(async () => {}),
            OnControlAction: (listener) => {
                controlListeners.push(listener);
                return () => {
                    const idx = controlListeners.indexOf(listener);
                    if (idx >= 0) controlListeners.splice(idx, 1);
                };
            },
        };
        const fireControl = async (action: 'pause' | 'resume' | 'stop' | 'bookmark'): Promise<void> => {
            for (const fn of [...controlListeners]) {
                await fn(action);
            }
        };

        const controller = new MobileNotetakerController({
            BackgroundHost: bgHost,
            Queue: queue,
            Now: () => new Date(nowMs),
        });

        // Refuses bot-join & missing disclosure
        await expect(
            controller.StartCapture({
                SessionId: 'mob-1',
                Title: 'Client Visit',
                BotJoin: true,
                Disclosure: {
                    DisclosureMethod: 'In-Person Written Notice',
                    DisclosureNoticeText: 'Taking private notes.',
                    DisclosurePostedAt: new Date(nowMs),
                },
            })
        ).rejects.toThrow(/Bot-join/);

        await expect(
            controller.StartCapture({
                SessionId: 'mob-1',
                Title: 'Client Visit',
                Disclosure: {
                    DisclosureMethod: 'In-Person Written Notice',
                    DisclosureNoticeText: '',
                    DisclosurePostedAt: new Date(nowMs),
                },
            })
        ).rejects.toThrow(/Mandatory disclosure/);

        // Start capture with valid disclosure
        await controller.StartCapture({
            SessionId: 'mob-1',
            Title: 'Client Visit',
            Disclosure: {
                DisclosureMethod: 'In-Person Written Notice',
                DisclosureNoticeText: 'In-person meeting notes confirmed.',
                DisclosurePostedAt: new Date(nowMs),
            },
        });
        expect(bgHost.StartBackgroundSession).toHaveBeenCalledTimes(1);

        // Capture 2 shards while OFFLINE -> encrypted locally, 0 uploaded yet
        const shard0 = EncodeRecordingShard({
            ShardIndex: 0,
            StartSample: 0,
            SampleCount: 960,
            PacketCount: 1,
            Packets: [new Uint8Array([10, 20, 30])],
        });
        const shard1 = EncodeRecordingShard({
            ShardIndex: 1,
            StartSample: 960,
            SampleCount: 960,
            PacketCount: 1,
            Packets: [new Uint8Array([40, 50, 60])],
        });
        nowMs += 5_000;
        await controller.CaptureShard(shard0, false);
        nowMs += 5_000;
        await controller.CaptureShard(shard1, false);
        expect(store.records.size).toBe(2);
        expect(uploader).not.toHaveBeenCalled();

        // Trigger lock-screen Live Activity quick-bookmark + pause + resume
        await fireControl('bookmark');
        expect(controller.GetState().BookmarkCount).toBe(1);
        await fireControl('pause');
        expect(controller.GetState().Status).toBe('paused');
        await fireControl('resume');
        expect(controller.GetState().Status).toBe('recording');

        // Reconnect -> drains in order [0, 1] and IMMEDIATELY purges encrypted local copies under default retention!
        const synced = await controller.SyncOfflineQueue();
        expect(synced).toEqual({ UploadedCount: 2, RemainingCount: 0 });
        expect(uploadedIndices).toEqual([0, 1]);
        expect(store.records.size).toBe(0);

        await controller.StopCapture();
        expect(bgHost.EndBackgroundSession).toHaveBeenCalledWith('mob-1');
    });

    it('ADV-7 & ADV-9: purges local offline shards after ack even under Retain Temporarily (zero quadratic re-upload) and rolls back state if background host throws', async () => {
        const nowMs = Date.parse('2026-12-05T16:00:00.000Z');
        const store = createInMemoryEncryptedStore();
        const uploadedIndices: number[] = [];
        const uploader = vi.fn(async (shard: { ShardIndex: number }) => {
            uploadedIndices.push(shard.ShardIndex);
            return { Acknowledged: true };
        });
        const queue = new EncryptedOfflineShardQueue(store, uploader);
        let failFirstStart = true;
        const controlListeners: Array<() => void> = [];
        const bgHost: MobileBackgroundCaptureHost = {
            Platform: 'android',
            StartBackgroundSession: vi.fn(async () => {
                if (failFirstStart) {
                    failFirstStart = false;
                    throw new Error('OS denied foreground service');
                }
            }),
            UpdateBackgroundSession: vi.fn(async () => {}),
            EndBackgroundSession: vi.fn(async () => {}),
            OnControlAction: () => {
                const unsub = vi.fn();
                controlListeners.push(unsub);
                return unsub;
            },
        };

        const controller = new MobileNotetakerController({
            BackgroundHost: bgHost,
            Queue: queue,
            Now: () => new Date(nowMs),
        });

        // ADV-9: empty SessionId rejected and host start failure rolls back to idle + unsubscribes controls
        await expect(
            controller.StartCapture({
                SessionId: '   ',
                Title: 'Bad',
                Disclosure: {
                    DisclosureMethod: 'In-Person Written Notice',
                    DisclosureNoticeText: 'Disclosed.',
                    DisclosurePostedAt: new Date(nowMs),
                },
            })
        ).rejects.toThrow(/SessionId is required/);

        await expect(
            controller.StartCapture({
                SessionId: 'mob-retain',
                Title: 'Retained Meeting',
                AudioRetentionPolicy: 'Retain Temporarily',
                Disclosure: {
                    DisclosureMethod: 'In-Person Written Notice',
                    DisclosureNoticeText: 'Disclosed.',
                    DisclosurePostedAt: new Date(nowMs),
                },
            })
        ).rejects.toThrow(/OS denied foreground service/);
        expect(controller.GetState().Status).toBe('idle');
        expect(controlListeners[0]).toHaveBeenCalledTimes(1);

        // Retry succeeds cleanly under Retain Temporarily
        await controller.StartCapture({
            SessionId: 'mob-retain',
            Title: 'Retained Meeting',
            AudioRetentionPolicy: 'Retain Temporarily',
            Disclosure: {
                DisclosureMethod: 'In-Person Written Notice',
                DisclosureNoticeText: 'Disclosed.',
                DisclosurePostedAt: new Date(nowMs),
            },
        });

        const s0 = EncodeRecordingShard({
            ShardIndex: 0,
            StartSample: 0,
            SampleCount: 960,
            PacketCount: 1,
            Packets: [new Uint8Array([1, 2, 3])],
        });
        await controller.CaptureShard(s0, false);
        expect(store.records.size).toBe(1);

        // First drain uploads once and purges local copy even though server retention is 'Retain Temporarily'
        const firstSync = await controller.SyncOfflineQueue();
        expect(firstSync).toEqual({ UploadedCount: 1, RemainingCount: 0 });
        expect(store.records.size).toBe(0);

        // Second drain must upload ZERO shards (no quadratic re-upload!)
        const secondSync = await controller.SyncOfflineQueue();
        expect(secondSync).toEqual({ UploadedCount: 0, RemainingCount: 0 });
        expect(uploadedIndices).toEqual([0]);
    });
});

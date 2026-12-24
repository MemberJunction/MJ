import { describe, it, expect, vi } from 'vitest';
import type {
    DesktopAudioShardEvent,
    ElectronAudioCaptureHost,
    ElectronAudioCaptureStartOptions,
    ElectronGlobalShortcutHost,
    ElectronTrayHost,
} from '../contracts/electron-host.js';
import { ParseMjDeepLink, DesktopNotificationManager } from '../main/notifications-and-deeplinks.js';
import {
    DEFAULT_NOTETAKER_HUD_SHORTCUT,
    DesktopNotetakerController,
    NOTETAKER_SCRATCHPAD_HUD_PLACEMENT_ID,
} from '../main/notetaker-capture-controller.js';
import type { PinnedDesktopWidgetsManager } from '../main/tray-and-pinned-widgets.js';

describe('DesktopNotetakerController & mj://notetaker deep links (Wave 7 §8)', () => {
    function createHarness() {
        let nowMs = Date.parse('2026-12-05T14:00:00.000Z');
        let activeCaptureOpts: ElectronAudioCaptureStartOptions | null = null;
        const trayTitles: string[] = [];
        const uploadedShards: DesktopAudioShardEvent[] = [];
        const shortcutCallbacks = new Map<string, () => void>();
        const pinnedIds = new Set<string>();
        const shownNotifications: Array<{ Title: string; Actions?: ReadonlyArray<{ Text: string }> }> = [];

        const audioHost: ElectronAudioCaptureHost = {
            Backend: 'macos-core-audio-tap',
            CheckPermissions: vi.fn(async () => ({ MicGranted: true, SystemAudioGranted: true })),
            StartCapture: vi.fn(async (opts) => {
                activeCaptureOpts = opts;
            }),
            PauseCapture: vi.fn(async () => {}),
            ResumeCapture: vi.fn(async () => {}),
            StopCapture: vi.fn(async () => {
                activeCaptureOpts = null;
            }),
        };

        const trayHost: ElectronTrayHost = {
            SetToolTip: vi.fn(),
            SetTitle: vi.fn((t: string) => trayTitles.push(t)),
            SetContextMenu: vi.fn(),
            OnClick: vi.fn(() => () => {}),
            Destroy: vi.fn(),
        };

        const pinnedWidgets = {
            PinWidget: vi.fn(async (cfg: { PlacementId: string; PinMode: string }) => {
                expect(cfg.PinMode).toBe('floating-hud');
                pinnedIds.add(cfg.PlacementId);
                return { Config: cfg };
            }),
            UnpinWidget: vi.fn(async (id: string) => {
                pinnedIds.delete(id);
                return true;
            }),
        } as Partial<PinnedDesktopWidgetsManager> as PinnedDesktopWidgetsManager;

        const shortcutHost: ElectronGlobalShortcutHost = {
            Register: vi.fn((acc: string, cb: () => void) => {
                shortcutCallbacks.set(acc, cb);
                return true;
            }),
            Unregister: vi.fn((acc: string) => {
                shortcutCallbacks.delete(acc);
            }),
            UnregisterAll: vi.fn(() => shortcutCallbacks.clear()),
            IsRegistered: vi.fn((acc: string) => shortcutCallbacks.has(acc)),
        };

        const notifications = new DesktopNotificationManager({
            NotificationFactory: {
                IsSupported: () => true,
                Create: (opts) => {
                    shownNotifications.push({ Title: opts.Title, Actions: opts.Actions });
                    return { Show: vi.fn(), Close: vi.fn(), OnClick: () => () => {}, OnAction: () => () => {} };
                },
            },
            AppHost: {
                Platform: 'darwin',
                GetVersion: () => '6.3.0',
                SetAsDefaultProtocolClient: () => true,
                SetBadgeCount: () => true,
                Quit: () => {},
                On: () => () => {},
            },
        });

        const controller = new DesktopNotetakerController({
            AudioCaptureHost: audioHost,
            TrayHost: trayHost,
            PinnedWidgetsManager: pinnedWidgets,
            ShortcutHost: shortcutHost,
            NotificationManager: notifications,
            OnUploadShard: async (ev) => {
                uploadedShards.push(ev);
            },
            Now: () => new Date(nowMs),
        });

        return {
            controller,
            audioHost,
            trayTitles,
            uploadedShards,
            shortcutCallbacks,
            pinnedIds,
            shownNotifications,
            getActiveCaptureOpts: () => activeCaptureOpts,
            advanceMs: (delta: number) => {
                nowMs += delta;
            },
        };
    }

    it('parses mj://notetaker/:sessionId deep links cleanly and rejects path traversal', () => {
        expect(ParseMjDeepLink('mj://notetaker/sess-123')).toEqual({
            Kind: 'notetaker',
            RawUrl: 'mj://notetaker/sess-123',
            SessionId: 'sess-123',
        });
        expect(ParseMjDeepLink('mj://notetaker/../secret')).toBeNull();
    });

    it('refuses bot-join and missing mandatory disclosure before starting desktop audio capture', async () => {
        const h = createHarness();
        await expect(
            h.controller.StartCapture({
                SessionId: 'sess-1',
                Title: 'Sync',
                BotJoin: true,
                Disclosure: {
                    DisclosureMethod: 'Posted To Meeting',
                    DisclosureNoticeText: 'Recording notes.',
                    DisclosurePostedAt: new Date('2026-12-05T14:00:00Z'),
                },
            })
        ).rejects.toThrow(/Bot-join/);

        await expect(
            h.controller.StartCapture({
                SessionId: 'sess-1',
                Title: 'Sync',
                Disclosure: {
                    DisclosureMethod: 'Posted To Meeting',
                    DisclosureNoticeText: '   ',
                    DisclosurePostedAt: new Date('2026-12-05T14:00:00Z'),
                },
            })
        ).rejects.toThrow(/Mandatory disclosure/);
        expect(h.audioHost.StartCapture).not.toHaveBeenCalled();
    });

    it('drives tray pulse/timer, dual-track MJOPUS1 shard upload, floating scratchpad HUD global hotkey, timestamped anchors, and meeting-start notifications', async () => {
        const h = createHarness();
        expect(h.controller.RegisterGlobalShortcut()).toBe(true);

        // Meeting-start actionable OS notification
        expect(
            h.controller.NotifyMeetingStarting({
                CalendarEventLinkId: 'cal-42',
                Title: 'Weekly Leadership',
                StartsAtIso: '2026-12-05T14:00:00Z',
                EndsAtIso: '2026-12-05T14:30:00Z',
            })
        ).toBe(true);
        expect(h.shownNotifications[0].Actions?.map((a) => a.Text)).toEqual(['Start Notes', 'Dismiss']);

        // Start dual-track capture
        await h.controller.StartCapture({
            SessionId: 'sess-42',
            Title: 'Weekly Leadership',
            Disclosure: {
                DisclosureMethod: 'Posted To Meeting',
                DisclosureNoticeText: 'Capturing private notes.',
                DisclosurePostedAt: new Date('2026-12-05T14:00:00.000Z'),
            },
        });
        expect(h.trayTitles[h.trayTitles.length - 1]).toContain('● 00:00');

        // Global shortcut summons always-on-top Floating Scratchpad HUD
        h.shortcutCallbacks.get(DEFAULT_NOTETAKER_HUD_SHORTCUT)?.();
        await Promise.resolve();
        expect(h.pinnedIds.has(NOTETAKER_SCRATCHPAD_HUD_PLACEMENT_ID)).toBe(true);

        // Advance clock by 65s, emit Mic + System shards, add timestamped scratchpad anchor
        h.advanceMs(65_000);
        const captureOpts = h.getActiveCaptureOpts()!;
        await captureOpts.OnShard({
            SessionId: 'sess-42',
            Track: 'Mic',
            ShardIndex: 0,
            StartSample: 0,
            SampleCount: 960,
            ShardBytes: new Uint8Array([1, 2, 3]),
            RecordedAt: new Date('2026-12-05T14:01:05.000Z'),
        });
        await captureOpts.OnShard({
            SessionId: 'sess-42',
            Track: 'System',
            ShardIndex: 0,
            StartSample: 0,
            SampleCount: 960,
            ShardBytes: new Uint8Array([4, 5, 6]),
            RecordedAt: new Date('2026-12-05T14:01:05.000Z'),
        });
        expect(h.uploadedShards).toHaveLength(2);
        expect(h.trayTitles[h.trayTitles.length - 1]).toContain('● 01:05');

        const anchor = await h.controller.AddScratchpadAnchor('- Follow up with finance');
        expect(anchor.RecordingOffsetMs).toBe(65_000);

        // Pause & Resume preserve elapsed clock accurately
        await h.controller.PauseCapture();
        h.advanceMs(30_000);
        await h.controller.ResumeCapture();
        expect(h.controller.GetState().ElapsedMs).toBe(65_000);

        // Stop resets tray title cleanly
        await h.controller.StopCapture();
        expect(h.controller.GetState().Status).toBe('idle');
        expect(h.trayTitles[h.trayTitles.length - 1]).toBe('');
        h.controller.Dispose();
    });

    it('rejects concurrent StartCapture during CheckPermissions and preserves active disclosure guard on rollback', async () => {
        const h = createHarness();
        let resolveFirstPerms!: (perms: { MicGranted: boolean; SystemAudioGranted: boolean }) => void;
        let permsCalls = 0;
        h.audioHost.CheckPermissions = vi.fn(() => {
            permsCalls += 1;
            if (permsCalls === 1) {
                return new Promise<{ MicGranted: boolean; SystemAudioGranted: boolean }>((resolve) => {
                    resolveFirstPerms = resolve;
                });
            }
            return Promise.resolve({ MicGranted: true, SystemAudioGranted: true });
        });

        let startCalls = 0;
        let firstCaptureOpts: ElectronAudioCaptureStartOptions | null = null;
        h.audioHost.StartCapture = vi.fn(async (opts) => {
            startCalls += 1;
            if (startCalls === 1) {
                firstCaptureOpts = opts;
                return;
            }
            throw new Error('simulated second audio start failure');
        });

        const baseDisclosure = {
            DisclosureMethod: 'Posted To Meeting' as const,
            DisclosureNoticeText: 'Capturing private notes.',
            DisclosurePostedAt: new Date('2026-12-05T14:00:00.000Z'),
        };

        const p1 = h.controller.StartCapture({
            SessionId: 'sess-1',
            Title: 'First Session',
            Disclosure: baseDisclosure,
        });
        const p2 = h.controller.StartCapture({
            SessionId: 'sess-2',
            Title: 'Concurrent Duplicate',
            Disclosure: baseDisclosure,
        });

        await expect(p2).rejects.toThrow(/already active/i);
        resolveFirstPerms({ MicGranted: true, SystemAudioGranted: true });
        const state = await p1;

        expect(permsCalls).toBe(1);
        expect(startCalls).toBe(1);
        expect(state.Status).toBe('recording');
        expect(state.SessionId).toBe('sess-1');
        expect(state.DisclosurePostedAtIso).toBe('2026-12-05T14:00:00.000Z');

        // Pre-disclosure shard must still be refused while recording.
        await expect(
            firstCaptureOpts!.OnShard({
                SessionId: 'sess-1',
                Track: 'Mic',
                ShardIndex: 0,
                StartSample: 0,
                SampleCount: 960,
                ShardBytes: new Uint8Array([1]),
                RecordedAt: new Date('2026-12-05T13:59:59.000Z'),
            })
        ).rejects.toThrow(/before mandatory disclosure/i);
        h.controller.Dispose();
    });

    it('prevents PauseCapture and ResumeCapture from setting stale status after start rollback or StopCapture', async () => {
        const h = createHarness();
        let rejectAudioStart!: (err: Error) => void;
        h.audioHost.StartCapture = vi.fn(
            () =>
                new Promise<void>((_resolve, reject) => {
                    rejectAudioStart = reject;
                })
        );

        let resolvePause: (() => void) | undefined;
        h.audioHost.PauseCapture = vi.fn(
            () =>
                new Promise<void>((resolve) => {
                    resolvePause = resolve;
                })
        );

        const startPromise = h.controller.StartCapture({
            SessionId: 'sess-race-1',
            Title: 'Start Race',
            Disclosure: {
                DisclosureMethod: 'Posted To Meeting',
                DisclosureNoticeText: 'Recording.',
                DisclosurePostedAt: new Date('2026-12-05T14:00:00.000Z'),
            },
        });
        await Promise.resolve();

        // PauseCapture must not enter audioHost.PauseCapture while audio start has not settled.
        const pauseDuringStart = h.controller.PauseCapture();
        rejectAudioStart(new Error('audio device busy'));
        await expect(startPromise).rejects.toThrow('audio device busy');
        resolvePause?.();
        await expect(pauseDuringStart).rejects.toThrow(/Cannot pause capture/);
        expect(h.audioHost.PauseCapture).not.toHaveBeenCalled();
        expect(h.controller.GetState().Status).toBe('idle');

        // Now test PauseCapture racing with StopCapture on an established recording.
        h.audioHost.StartCapture = vi.fn(async () => {});
        await h.controller.StartCapture({
            SessionId: 'sess-race-2',
            Title: 'Pause/Stop Race',
            Disclosure: {
                DisclosureMethod: 'Posted To Meeting',
                DisclosureNoticeText: 'Recording.',
                DisclosurePostedAt: new Date('2026-12-05T14:00:00.000Z'),
            },
        });

        const pausePending = h.controller.PauseCapture();
        await h.controller.StopCapture();
        resolvePause!();
        await expect(pausePending).rejects.toThrow(/Cannot pause capture/i);
        expect(h.controller.GetState().Status).toBe('idle');

        // Test ResumeCapture racing with StopCapture while paused.
        let resolveResume!: () => void;
        h.audioHost.PauseCapture = vi.fn(async () => {});
        h.audioHost.ResumeCapture = vi.fn(
            () =>
                new Promise<void>((resolve) => {
                    resolveResume = resolve;
                })
        );
        await h.controller.StartCapture({
            SessionId: 'sess-race-3',
            Title: 'Resume/Stop Race',
            Disclosure: {
                DisclosureMethod: 'Posted To Meeting',
                DisclosureNoticeText: 'Recording.',
                DisclosurePostedAt: new Date('2026-12-05T14:00:00.000Z'),
            },
        });
        await h.controller.PauseCapture();

        const resumePending = h.controller.ResumeCapture();
        await h.controller.StopCapture();
        resolveResume();
        await expect(resumePending).rejects.toThrow(/Cannot resume capture/i);
        expect(h.controller.GetState().Status).toBe('idle');
        h.controller.Dispose();
    });

    it('uploads the shard that the audio host seals while it stops', async () => {
        const h = createHarness();
        await h.controller.StartCapture({
            SessionId: 'sess-1',
            Title: 'Sync',
            Disclosure: {
                DisclosureMethod: 'Posted To Meeting',
                DisclosureNoticeText: 'Recording notes.',
                DisclosurePostedAt: new Date('2026-12-05T14:00:00Z'),
            },
        });
        const opts = h.getActiveCaptureOpts()!;
        vi.mocked(h.audioHost.StopCapture).mockImplementationOnce(async () => {
            await opts.OnShard({ SessionId: opts.SessionId, Track: 'Mic', ShardIndex: 7, StartSample: 0, SampleCount: 480, ShardBytes: new Uint8Array([1]), RecordedAt: new Date('2027-01-01T00:00:00.000Z') });
        });
        await h.controller.StopCapture();
        expect(h.uploadedShards.map((s) => s.ShardIndex)).toEqual([7]);
    });

    it('ignores shards of a session whose stop failed', async () => {
        const h = createHarness();
        await h.controller.StartCapture({
            SessionId: 'sess-1',
            Title: 'Sync',
            Disclosure: {
                DisclosureMethod: 'Posted To Meeting',
                DisclosureNoticeText: 'Recording notes.',
                DisclosurePostedAt: new Date('2026-12-05T14:00:00Z'),
            },
        });
        const opts = h.getActiveCaptureOpts()!;
        const shard = (index: number): DesktopAudioShardEvent => ({
            SessionId: opts.SessionId, Track: 'Mic', ShardIndex: index, StartSample: 0, SampleCount: 480,
            ShardBytes: new Uint8Array([1]), RecordedAt: new Date('2027-01-01T00:00:00.000Z'),
        });
        vi.mocked(h.audioHost.StopCapture).mockImplementationOnce(async () => {
            await opts.OnShard(shard(1));
            throw new Error('device lost');
        });
        await expect(h.controller.StopCapture()).rejects.toThrow('device lost');
        await opts.OnShard(shard(2));
        expect(h.uploadedShards.map((s) => s.ShardIndex)).toEqual([1]);
    });
});

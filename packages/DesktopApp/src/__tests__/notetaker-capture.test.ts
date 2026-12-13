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
});

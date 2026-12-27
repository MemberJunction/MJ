import { describe, it, expect, vi } from 'vitest';
import {
    InMemoryDesktopStateStore,
    type DesktopAudioShardEvent,
    type DesktopStateStore,
    type ElectronAudioCaptureHost,
    type ElectronAudioCaptureStartOptions,
    type ElectronGlobalShortcutHost,
    type ElectronTrayHost,
} from '../contracts/electron-host.js';
import { ParseMjDeepLink, DesktopNotificationManager } from '../main/notifications-and-deeplinks.js';
import {
    BuildScopedNotetakerScratchpadKey,
    DEFAULT_NOTETAKER_HUD_SHORTCUT,
    DEFAULT_NOTETAKER_SCRATCHPAD_STORAGE_KEY,
    DesktopNotetakerController,
    NOTETAKER_SCRATCHPAD_HUD_PLACEMENT_ID,
    type DesktopNotetakerStateSnapshot,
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

    it('isolates standalone scratchpad notes per workspace PartitionId, separates unconnected shell storage, and clears notes on scope deletion (Cycle 4 F-1)', async () => {
        const store = new InMemoryDesktopStateStore();
        const emitted: DesktopNotetakerStateSnapshot[] = [];
        const base = createHarness();
        const controller = new DesktopNotetakerController({
            AudioCaptureHost: base.audioHost,
            TrayHost: {
                SetToolTip: vi.fn(),
                SetTitle: vi.fn(),
                SetContextMenu: vi.fn(),
                OnClick: vi.fn(() => () => {}),
                Destroy: vi.fn(),
            },
            PinnedWidgetsManager: {
                PinWidget: vi.fn(async (cfg: { PlacementId: string }) => ({ Config: cfg })),
                UnpinWidget: vi.fn(async () => true),
            } as Partial<PinnedDesktopWidgetsManager> as PinnedDesktopWidgetsManager,
            ShortcutHost: {
                Register: vi.fn(() => true),
                Unregister: vi.fn(),
                UnregisterAll: vi.fn(),
                IsRegistered: vi.fn(() => false),
            },
            NotificationManager: new DesktopNotificationManager({
                NotificationFactory: {
                    IsSupported: () => true,
                    Create: () => ({ Show: vi.fn(), Close: vi.fn(), OnClick: () => () => {}, OnAction: () => () => {} }),
                },
                AppHost: {
                    Platform: 'darwin',
                    GetVersion: () => '6.3.0',
                    SetAsDefaultProtocolClient: () => true,
                    SetBadgeCount: () => true,
                    Quit: () => {},
                    On: () => () => {},
                },
            }),
            StateStore: store,
            InitialScopeKey: null,
            OnUploadShard: async () => undefined,
            OnStateChanged: (snap) => emitted.push(snap),
        });

        // Unconnected shell note uses the base key
        await controller.LoadPersistedAnchors();
        await controller.AddScratchpadAnchor('Unconnected local note');
        expect(await store.ReadItem(DEFAULT_NOTETAKER_SCRATCHPAD_STORAGE_KEY)).toContain('Unconnected local note');

        // Switching to Workspace A clears in-memory notes immediately and isolates storage under persist-ws-aaaa1111
        await controller.SetActiveScope('persist:ws-aaaa1111');
        expect(controller.GetScratchpadAnchors()).toEqual([]);
        await controller.AddScratchpadAnchor('Workspace A confidential note');
        expect(await store.ReadItem(BuildScopedNotetakerScratchpadKey('persist:ws-aaaa1111'))).toContain(
            'Workspace A confidential note'
        );
        expect(await store.ReadItem(DEFAULT_NOTETAKER_SCRATCHPAD_STORAGE_KEY)).not.toContain(
            'Workspace A confidential note'
        );

        // Switching to Workspace B sees neither A's nor unconnected shell's notes
        await controller.SetActiveScope('persist:ws-bbbb2222');
        expect(controller.GetScratchpadAnchors()).toEqual([]);
        expect(controller.GetSerializableState({ IncludeAnchors: false })).not.toHaveProperty('Anchors');
        expect(controller.GetSerializableState({ IncludeAnchors: false })['AnchorCount']).toBe(0);

        await controller.AddScratchpadAnchor('Workspace B note');
        expect(controller.GetScratchpadAnchors().map((a) => a.NoteLine)).toEqual(['Workspace B note']);

        // Switching back to Workspace A restores A's note only
        await controller.SetActiveScope('persist:ws-aaaa1111');
        expect(controller.GetScratchpadAnchors().map((a) => a.NoteLine)).toEqual(['Workspace A confidential note']);

        // Switching back to unconnected shell restores the unconnected note only
        await controller.SetActiveScope(null);
        expect(controller.GetScratchpadAnchors().map((a) => a.NoteLine)).toEqual(['Unconnected local note']);

        // Clearing Workspace A storage removes its persisted file without affecting B or unconnected shell
        await controller.ClearScopeStorage('persist:ws-aaaa1111');
        expect(await store.ReadItem(BuildScopedNotetakerScratchpadKey('persist:ws-aaaa1111'))).toBeNull();
        expect(await store.ReadItem(BuildScopedNotetakerScratchpadKey('persist:ws-bbbb2222'))).toContain(
            'Workspace B note'
        );
        expect(emitted.length).toBeGreaterThan(0);
        controller.Dispose();
    });

    it('drops stale in-flight loads, rejects mid-switch anchor writes, and serializes ClearScopeStorage behind in-flight writes (Cycle 4 F-1)', async () => {
        const backing = new Map<string, string>();
        let releaseReadA: (() => void) | null = null;
        let releaseWriteA: (() => void) | null = null;
        const keyA = BuildScopedNotetakerScratchpadKey('persist:ws-aaaa1111');
        const keyB = BuildScopedNotetakerScratchpadKey('persist:ws-bbbb2222');

        backing.set(
            keyA,
            JSON.stringify([
                {
                    AnchorId: 'anchor-scratchpad-1',
                    NoteLine: 'Delayed Workspace A secret',
                    RecordingOffsetMs: 0,
                    AnchoredAtIso: '2026-12-05T14:00:00.000Z',
                },
            ])
        );
        backing.set(
            keyB,
            JSON.stringify([
                {
                    AnchorId: 'anchor-scratchpad-1',
                    NoteLine: 'Workspace B clean note',
                    RecordingOffsetMs: 0,
                    AnchoredAtIso: '2026-12-05T14:01:00.000Z',
                },
            ])
        );

        let blockReadAOnce = true;
        let blockWriteAOnce = false;
        let notifyWriteAStarted: (() => void) | null = null;
        const writeAStarted = new Promise<void>((resolve) => {
            notifyWriteAStarted = resolve;
        });
        const racingStore: DesktopStateStore = {
            ReadItem: async (key: string) => {
                if (key === keyA && blockReadAOnce) {
                    blockReadAOnce = false;
                    await new Promise<void>((resolve) => {
                        releaseReadA = resolve;
                    });
                }
                return backing.get(key) ?? null;
            },
            WriteItem: async (key: string, value: string) => {
                if (key === keyA && blockWriteAOnce) {
                    blockWriteAOnce = false;
                    notifyWriteAStarted?.();
                    await new Promise<void>((resolve) => {
                        releaseWriteA = resolve;
                    });
                }
                backing.set(key, value);
            },
            DeleteItem: async (key: string) => {
                backing.delete(key);
            },
        };

        const emitted: DesktopNotetakerStateSnapshot[] = [];
        const base = createHarness();
        const controller = new DesktopNotetakerController({
            AudioCaptureHost: base.audioHost,
            TrayHost: {
                SetToolTip: vi.fn(),
                SetTitle: vi.fn(),
                SetContextMenu: vi.fn(),
                OnClick: vi.fn(() => () => {}),
                Destroy: vi.fn(),
            },
            PinnedWidgetsManager: {
                PinWidget: vi.fn(async (cfg: { PlacementId: string }) => ({ Config: cfg })),
                UnpinWidget: vi.fn(async () => true),
            } as Partial<PinnedDesktopWidgetsManager> as PinnedDesktopWidgetsManager,
            ShortcutHost: {
                Register: vi.fn(() => true),
                Unregister: vi.fn(),
                UnregisterAll: vi.fn(),
                IsRegistered: vi.fn(() => false),
            },
            NotificationManager: new DesktopNotificationManager({
                NotificationFactory: {
                    IsSupported: () => true,
                    Create: () => ({ Show: vi.fn(), Close: vi.fn(), OnClick: () => () => {}, OnAction: () => () => {} }),
                },
                AppHost: {
                    Platform: 'darwin',
                    GetVersion: () => '6.3.0',
                    SetAsDefaultProtocolClient: () => true,
                    SetBadgeCount: () => true,
                    Quit: () => {},
                    On: () => () => {},
                },
            }),
            StateStore: racingStore,
            InitialScopeKey: 'persist:ws-aaaa1111',
            OnUploadShard: async () => undefined,
            OnStateChanged: (snap) => emitted.push(snap),
        });

        // 1. Start loading A and concurrently attempt to add a note in A while A's read is still pending
        const staleLoadPromise = controller.LoadPersistedAnchors();
        const midSwitchAddPromise = controller.AddScratchpadAnchor('Must not land in B');

        // Switch to B BEFORE A's read resolves
        const switchToBPromise = controller.SetActiveScope('persist:ws-bbbb2222');
        await switchToBPromise;

        // Release A's slow read now
        releaseReadA?.();
        await staleLoadPromise;
        await expect(midSwitchAddPromise).rejects.toThrow(/scope changed/i);

        // B's in-memory and disk state must contain ONLY B's note — zero contamination from A
        expect(controller.GetScratchpadAnchors().map((a) => a.NoteLine)).toEqual(['Workspace B clean note']);
        expect(backing.get(keyB)).not.toContain('Delayed Workspace A secret');
        expect(backing.get(keyB)).not.toContain('Must not land in B');
        expect(emitted.every((snap) => !snap.Anchors.some((a) => a.NoteLine.includes('Delayed Workspace A secret')))).toBe(
            true
        );

        // 2. Switch back to A, start a slow write to A, then immediately ClearScopeStorage(A):
        //    DeleteItem(keyA) must run AFTER the in-flight WriteItem(keyA) so deleted notes are never resurrected.
        await controller.SetActiveScope('persist:ws-aaaa1111');
        blockWriteAOnce = true;
        const slowWrite = controller.AddScratchpadAnchor('Transient note before workspace deletion');
        await writeAStarted;
        const clearPromise = controller.ClearScopeStorage('persist:ws-aaaa1111');
        releaseWriteA?.();
        await slowWrite;
        await clearPromise;

        expect(backing.get(keyA)).toBeUndefined();
        expect(controller.GetScratchpadAnchors()).toEqual([]);
        controller.Dispose();
    });
});

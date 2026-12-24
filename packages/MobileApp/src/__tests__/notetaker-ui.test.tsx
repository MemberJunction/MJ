import { createElement, Fragment, isValidElement } from 'react';
import { describe, expect, it, vi, afterEach } from 'vitest';
import { EncodeRecordingShard } from '@memberjunction/ai-core-plus';

vi.mock('react-native', () => ({
    View: 'View',
    Text: 'Text',
    Pressable: 'Pressable',
    ScrollView: 'ScrollView',
    TextInput: 'TextInput',
    KeyboardAvoidingView: 'KeyboardAvoidingView',
    Modal: 'Modal',
    ActivityIndicator: 'ActivityIndicator',
    StyleSheet: { create: <T,>(styles: T): T => styles, hairlineWidth: 0.5 },
    Platform: { OS: 'ios' },
}));

vi.mock('@/components/Icon', async () => {
    const { createElement: h } = await import('react');
    return { Icons: new Proxy({}, { get: (_target, name) => () => h('Icon', { name: String(name) }) }) };
});

import {
    EncryptedOfflineShardQueue,
    MobileNotetakerController,
    type IMobileEncryptedShardStore,
    type MobileBackgroundCaptureHost,
    type QueuedMobileShardRecord,
} from '@/notetaker/MobileNotetakerController';
import {
    CreateInAppBackgroundCaptureHost,
    CreateMobileNotetakerController,
} from '@/notetaker/mobile-notetaker-runtime';
import {
    BuildSessionSummary,
    CreateBeforeRemoveGuard,
    CreateNotetakerConversationSaver,
    DEFAULT_NOTETAKER_DISCLOSURE_TEXT,
    ExtractActionItems,
    FormatElapsedDuration,
    FormatNotetakerMarkdown,
    HasUnsavedNotetakerSession,
    NotetakerSessionPresenter,
    ShouldConfirmOverwriteSession,
    ValidateDisclosureInput,
    type NotetakerUISnapshot,
} from '@/notetaker/notetaker-session-state';
import { NotetakerCaptureBar } from '@/notetaker/NotetakerCaptureBar';
import { NotetakerTranscriptStream } from '@/notetaker/NotetakerTranscriptStream';
import { NotetakerSummarySheet } from '@/notetaker/NotetakerSummarySheet';
import { NotetakerScreenBody } from '@/notetaker/NotetakerScreenBody';

type HostNode = { type: string; props: Record<string, unknown>; children: RenderOutput };
type RenderOutput = string | number | HostNode | RenderOutput[] | null;

function renderTree(node: unknown): RenderOutput {
    if (node == null || typeof node === 'boolean') return null;
    if (typeof node === 'string' || typeof node === 'number') return node;
    if (Array.isArray(node)) return node.map(renderTree);
    if (!isValidElement(node)) return null;
    const el = node as { type: unknown; props: Record<string, unknown> };
    if (el.type === Fragment) return renderTree(el.props.children);
    if (typeof el.type === 'function') return renderTree((el.type as (p: Record<string, unknown>) => unknown)(el.props));
    return { type: el.type as string, props: el.props, children: renderTree(el.props.children) };
}

function collectHosts(node: RenderOutput): HostNode[] {
    if (node == null || typeof node === 'string' || typeof node === 'number') return [];
    if (Array.isArray(node)) return node.flatMap(collectHosts);
    return [node, ...collectHosts(node.children)];
}

function collectText(node: RenderOutput): string {
    if (node == null) return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(collectText).join('');
    return collectText(node.children);
}

function createMemoryShardStore(): IMobileEncryptedShardStore & { Records: Map<string, QueuedMobileShardRecord> } {
    const records = new Map<string, QueuedMobileShardRecord>();
    return {
        Records: records,
        async EncryptAndSave(input) {
            const rec: QueuedMobileShardRecord = {
                Key: input.Key,
                SessionId: input.SessionId,
                ShardIndex: input.ShardIndex,
                RecordedAtIso: input.RecordedAtIso,
                EncryptedPayloadBase64: Buffer.from(input.PlaintextBytes).toString('base64'),
            };
            records.set(rec.Key, rec);
            return rec;
        },
        async ListPending(sessionId) {
            return [...records.values()].filter((r) => !sessionId || r.SessionId === sessionId);
        },
        async Decrypt(rec) {
            return new Uint8Array(Buffer.from(rec.EncryptedPayloadBase64, 'base64'));
        },
        async Purge(key) {
            records.delete(key);
        },
    };
}

describe('notetaker-session-state pure helpers', () => {
    it('formats elapsed durations cleanly across seconds, minutes, and hours', () => {
        expect(FormatElapsedDuration(0)).toBe('00:00');
        expect(FormatElapsedDuration(-500)).toBe('00:00');
        expect(FormatElapsedDuration(Number.NaN)).toBe('00:00');
        expect(FormatElapsedDuration(12_400)).toBe('00:12');
        expect(FormatElapsedDuration(125_000)).toBe('02:05');
        expect(FormatElapsedDuration(3_723_000)).toBe('1:02:03');
    });

    it('validates mandatory disclosure before capture', () => {
        expect(
            ValidateDisclosureInput({
                Title: 'Sync',
                DisclosureMethod: 'In-Person Written Notice',
                DisclosureNoticeText: 'Notified.',
                Confirmed: false,
            }),
        ).toMatch(/Confirm participant disclosure/);

        expect(
            ValidateDisclosureInput({
                Title: 'Sync',
                DisclosureMethod: 'In-Person Written Notice',
                DisclosureNoticeText: '   ',
                Confirmed: true,
            }),
        ).toMatch(/Disclosure notice text is required/);

        expect(
            ValidateDisclosureInput({
                Title: 'Sync',
                DisclosureMethod: 'Calendar Invite Notice',
                DisclosureNoticeText: DEFAULT_NOTETAKER_DISCLOSURE_TEXT,
                Confirmed: true,
            }),
        ).toBeNull();
    });

    it('extracts only real action items and formats Markdown summary faithfully', () => {
        const entries = [
            { Id: 'e1', Speaker: 'You', Text: 'Reviewed Q4 targets.', OffsetMs: 5_000, TimestampIso: '2026-12-24T10:00:05.000Z', Kind: 'note' as const },
            { Id: 'e2', Speaker: 'You', Text: 'TODO: Share revised forecast deck', OffsetMs: 12_000, TimestampIso: '2026-12-24T10:00:12.000Z', Kind: 'note' as const },
            { Id: 'e3', Speaker: 'Bookmark', Text: 'Action: Follow up with procurement', OffsetMs: 25_000, TimestampIso: '2026-12-24T10:00:25.000Z', Kind: 'bookmark' as const },
            { Id: 'e4', Speaker: 'Alex', Text: '- [ ] Send contract redlines', OffsetMs: 40_000, TimestampIso: '2026-12-24T10:00:40.000Z', Kind: 'transcript' as const },
        ];

        const actions = ExtractActionItems(entries);
        expect(actions.map((a) => a.Text)).toEqual([
            'Share revised forecast deck',
            'Follow up with procurement',
            'Send contract redlines',
        ]);

        const summary = BuildSessionSummary({
            SessionId: 'nt-1',
            Title: 'Quarterly Review',
            DisclosureMethod: 'Calendar Invite Notice',
            DurationMs: 65_000,
            BookmarkCount: 1,
            Entries: entries,
            EndedAt: new Date('2026-12-24T10:01:05.000Z'),
        });
        const md = FormatNotetakerMarkdown(summary, entries);
        expect(md).toContain('# Quarterly Review');
        expect(md).toContain('01:05');
        expect(md).toContain('Calendar Invite Notice');
        expect(md).toContain('- [ ] Share revised forecast deck');
        expect(md).toContain('**[00:25] Bookmark:**');
    });
});

describe('NotetakerSessionPresenter lifecycle & MobileNotetakerController wiring', () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it('runs start -> pause -> resume -> bookmark -> note -> stop -> copy/save -> dispose cleanly', async () => {
        vi.useFakeTimers();
        let nowMs = Date.parse('2026-12-24T15:00:00.000Z');
        const bgHost = CreateInAppBackgroundCaptureHost('ios');
        const store = createMemoryShardStore();
        const uploader = vi.fn(async () => ({ Acknowledged: true }));
        const queue = new EncryptedOfflineShardQueue(store, uploader);
        const controller = new MobileNotetakerController({
            BackgroundHost: bgHost,
            Queue: queue,
            Now: () => new Date(nowMs),
        });

        const snapshots: NotetakerUISnapshot[] = [];
        const copyText = vi.fn(async () => {});
        const saveToConversation = vi.fn(async () => {});
        const presenter = new NotetakerSessionPresenter({
            Controller: controller,
            OnListener: (s) => snapshots.push(s),
            CopyText: copyText,
            SaveToConversation: saveToConversation,
            CreateSessionId: () => 'session-42',
            Now: () => new Date(nowMs),
            TimerIntervalMs: 1000,
        });

        // Refuses start without disclosure confirmation
        const blocked = await presenter.Start({
            Title: 'Sync',
            DisclosureMethod: 'In-Person Written Notice',
            DisclosureNoticeText: 'Disclosed.',
            Confirmed: false,
        });
        expect(blocked).toBe(false);
        expect(presenter.GetSnapshot().ErrorMessage).toMatch(/Confirm participant disclosure/);
        presenter.DismissError();
        expect(presenter.GetSnapshot().ErrorMessage).toBeNull();

        // Start succeeds
        const started = await presenter.Start({
            Title: 'Customer Sync',
            DisclosureMethod: 'Spoken Notice Confirmed By Owner',
            DisclosureNoticeText: 'Spoken notice given.',
            Confirmed: true,
        });
        expect(started).toBe(true);
        expect(presenter.GetSnapshot().ControlState.Status).toBe('recording');
        expect(bgHost.GetActiveSession()?.SessionId).toBe('session-42');

        // Timer advances elapsed label
        nowMs += 4000;
        vi.advanceTimersByTime(1000);
        expect(presenter.GetSnapshot().ElapsedLabel).toBe('00:04');

        // Add note & bookmark
        presenter.AppendEntry({ Speaker: 'You', Text: 'TODO: Send proposal Friday', Kind: 'note' });
        await presenter.AddBookmark('Pricing agreement');
        expect(presenter.GetSnapshot().Entries).toHaveLength(2);
        expect(presenter.GetSnapshot().ControlState.BookmarkCount).toBe(1);

        // Pause & Resume
        await presenter.Pause();
        expect(presenter.GetSnapshot().ControlState.Status).toBe('paused');
        nowMs += 10_000; // Paused time does not count
        await presenter.Resume();
        expect(presenter.GetSnapshot().ControlState.Status).toBe('recording');
        expect(presenter.GetSnapshot().ElapsedLabel).toBe('00:04');

        // Stop opens summary sheet
        nowMs += 2000;
        await presenter.Stop();
        const stoppedSnap = presenter.GetSnapshot();
        expect(stoppedSnap.ControlState.Status).toBe('idle');
        expect(stoppedSnap.SummaryVisible).toBe(true);
        expect(stoppedSnap.Summary?.Title).toBe('Customer Sync');
        expect(stoppedSnap.Summary?.DurationMs).toBe(6000);
        expect(stoppedSnap.Summary?.ActionItems).toHaveLength(1);
        expect(bgHost.GetActiveSession()).toBeNull();

        // Toggle & add action item
        const actionId = stoppedSnap.Summary!.ActionItems[0].Id;
        presenter.ToggleActionItem(actionId);
        expect(presenter.GetSnapshot().Summary?.ActionItems[0].Completed).toBe(true);
        presenter.AddActionItem('Confirm legal sign-off');
        expect(presenter.GetSnapshot().Summary?.ActionItems).toHaveLength(2);

        // Copy & Save to conversation
        await presenter.CopySummary();
        expect(presenter.GetSnapshot().CopyFeedback).toBe('copied');
        expect(copyText).toHaveBeenCalledWith(expect.stringContaining('- [x] Send proposal Friday'));

        await presenter.SaveSummaryToConversation();
        expect(presenter.GetSnapshot().SaveFeedback).toBe('saved');
        expect(saveToConversation).toHaveBeenCalledTimes(1);

        // Dismiss & reopen summary
        presenter.DismissSummary();
        expect(presenter.GetSnapshot().SummaryVisible).toBe(false);
        presenter.ReopenSummary();
        expect(presenter.GetSnapshot().SummaryVisible).toBe(true);

        await presenter.Dispose();
        const countAfterDispose = snapshots.length;
        presenter.DismissSummary();
        expect(snapshots.length).toBe(countAfterDispose);
    });

    it('surfaces errors cleanly on start, copy, and save failures and cleans up active session on Dispose', async () => {
        const bgHost: MobileBackgroundCaptureHost = {
            Platform: 'android',
            StartBackgroundSession: vi.fn().mockRejectedValueOnce(new Error('Foreground service denied')).mockResolvedValueOnce(undefined),
            UpdateBackgroundSession: vi.fn(async () => {}),
            EndBackgroundSession: vi.fn(async () => {}),
            OnControlAction: () => () => {},
        };
        const queue = new EncryptedOfflineShardQueue(createMemoryShardStore(), async () => ({ Acknowledged: true }));
        const controller = new MobileNotetakerController({ BackgroundHost: bgHost, Queue: queue });
        const presenter = new NotetakerSessionPresenter({
            Controller: controller,
            OnListener: () => {},
            CopyText: async () => {
                throw new Error('Clipboard unavailable');
            },
            SaveToConversation: async () => {
                throw new Error('Network offline');
            },
            CreateSessionId: () => 'session-err',
        });

        // Start fails -> rolled back to idle + error shown
        const failedStart = await presenter.Start({
            Title: 'Retry Meeting',
            DisclosureMethod: 'In-Person Written Notice',
            DisclosureNoticeText: 'Disclosed.',
            Confirmed: true,
        });
        expect(failedStart).toBe(false);
        expect(presenter.GetSnapshot().ControlState.Status).toBe('idle');
        expect(presenter.GetSnapshot().ErrorMessage).toContain('Foreground service denied');

        // Retry succeeds, then stop to test copy/save errors
        expect(
            await presenter.Start({
                Title: 'Retry Meeting',
                DisclosureMethod: 'In-Person Written Notice',
                DisclosureNoticeText: 'Disclosed.',
                Confirmed: true,
            }),
        ).toBe(true);
        await presenter.Stop();

        await presenter.CopySummary();
        expect(presenter.GetSnapshot().CopyFeedback).toBe('failed');

        await presenter.SaveSummaryToConversation();
        expect(presenter.GetSnapshot().SaveFeedback).toBe('failed');
        expect(presenter.GetSnapshot().SaveError).toContain('Network offline');

        // Restart then Dispose must stop active controller session
        await presenter.Start({
            Title: 'Unmounted Meeting',
            DisclosureMethod: 'In-Person Written Notice',
            DisclosureNoticeText: 'Disclosed.',
            Confirmed: true,
        });
        expect(controller.GetState().Status).toBe('recording');
        await presenter.Dispose();
        expect(controller.GetState().Status).toBe('idle');
        expect(bgHost.EndBackgroundSession).toHaveBeenCalledWith('session-err');
    });

    it('guards unsaved sessions on Start overwrite and navigation beforeRemove (F-3)', async () => {
        const bgHost = CreateInAppBackgroundCaptureHost('ios');
        const queue = new EncryptedOfflineShardQueue(createMemoryShardStore(), async () => ({ Acknowledged: true }));
        const controller = new MobileNotetakerController({ BackgroundHost: bgHost, Queue: queue });
        const confirmOverwrite = vi.fn<() => Promise<boolean>>().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
        const presenter = new NotetakerSessionPresenter({
            Controller: controller,
            OnListener: () => {},
            ConfirmOverwrite: confirmOverwrite,
            SaveToConversation: vi.fn(async () => {}),
            CreateSessionId: () => 'session-guard',
        });

        // Invalid disclosure never prompts overwrite
        expect(
            await presenter.Start({
                Title: 'Sync',
                DisclosureMethod: 'In-Person Written Notice',
                DisclosureNoticeText: 'Disclosed.',
                Confirmed: false,
            }),
        ).toBe(false);
        expect(confirmOverwrite).not.toHaveBeenCalled();

        // First clean start does not prompt overwrite
        expect(
            await presenter.Start({
                Title: 'First Session',
                DisclosureMethod: 'In-Person Written Notice',
                DisclosureNoticeText: 'Disclosed.',
                Confirmed: true,
            }),
        ).toBe(true);
        expect(confirmOverwrite).not.toHaveBeenCalled();
        presenter.AppendEntry({ Speaker: 'You', Text: 'Keep this note', Kind: 'note' });
        await presenter.Stop();

        const beforeDecline = presenter.GetSnapshot();
        expect(HasUnsavedNotetakerSession(beforeDecline)).toBe(true);
        expect(ShouldConfirmOverwriteSession(beforeDecline)).toBe(true);

        // Declining overwrite keeps prior unsaved notes and summary intact
        expect(
            await presenter.Start({
                Title: 'Second Session',
                DisclosureMethod: 'In-Person Written Notice',
                DisclosureNoticeText: 'Disclosed.',
                Confirmed: true,
            }),
        ).toBe(false);
        expect(confirmOverwrite).toHaveBeenCalledTimes(1);
        expect(presenter.GetSnapshot().Entries).toHaveLength(1);
        expect(presenter.GetSnapshot().Summary?.Title).toBe('First Session');

        // Confirming overwrite replaces the old session
        expect(
            await presenter.Start({
                Title: 'Second Session',
                DisclosureMethod: 'In-Person Written Notice',
                DisclosureNoticeText: 'Disclosed.',
                Confirmed: true,
            }),
        ).toBe(true);
        expect(confirmOverwrite).toHaveBeenCalledTimes(2);
        expect(presenter.GetSnapshot().Entries).toHaveLength(0);
        expect(presenter.GetSnapshot().ControlState.Title).toBe('Second Session');

        // Stop -> save marks clean; editing an action item marks unsaved again
        await presenter.Stop();
        await presenter.SaveSummaryToConversation();
        expect(HasUnsavedNotetakerSession(presenter.GetSnapshot())).toBe(false);
        expect(ShouldConfirmOverwriteSession(presenter.GetSnapshot())).toBe(false);
        presenter.AddActionItem('Follow up Tuesday');
        expect(HasUnsavedNotetakerSession(presenter.GetSnapshot())).toBe(true);

        // beforeRemove guard intercepts unsaved/active sessions and dispatches only on confirm
        let leaveAllowed = false;
        const dispatch = vi.fn();
        const confirmDiscard = vi.fn((_copy: { Title: string; Message: string }, onConfirm: () => void) => {
            onConfirm();
        });
        const guard = CreateBeforeRemoveGuard<{ type: string }>({
            GetSnapshot: () => presenter.GetSnapshot(),
            IsLeaveAllowed: () => leaveAllowed,
            AllowLeave: () => {
                leaveAllowed = true;
            },
            Dispatch: dispatch,
            ConfirmDiscard: confirmDiscard,
        });

        const preventDefault = vi.fn();
        guard({ data: { action: { type: 'GO_BACK' } }, preventDefault });
        expect(preventDefault).toHaveBeenCalledTimes(1);
        expect(confirmDiscard).toHaveBeenCalledWith(
            expect.objectContaining({ Title: 'Discard unsaved notes?' }),
            expect.any(Function),
        );
        expect(leaveAllowed).toBe(true);
        expect(dispatch).toHaveBeenCalledWith({ type: 'GO_BACK' });

        // Once leave is allowed, guard lets the dispatched action proceed
        const preventAfterAllow = vi.fn();
        guard({ data: { action: { type: 'GO_BACK' } }, preventDefault: preventAfterAllow });
        expect(preventAfterAllow).not.toHaveBeenCalled();

        // Declining confirmation leaves leaveAllowed=false and does not dispatch
        leaveAllowed = false;
        dispatch.mockClear();
        const confirmCancel = vi.fn();
        const cancelGuard = CreateBeforeRemoveGuard<{ type: string }>({
            GetSnapshot: () => presenter.GetSnapshot(),
            IsLeaveAllowed: () => leaveAllowed,
            AllowLeave: () => {
                leaveAllowed = true;
            },
            Dispatch: dispatch,
            ConfirmDiscard: confirmCancel,
        });
        const preventCancel = vi.fn();
        cancelGuard({ data: { action: { type: 'GO_BACK' } }, preventDefault: preventCancel });
        expect(preventCancel).toHaveBeenCalledTimes(1);
        expect(confirmCancel).toHaveBeenCalledTimes(1);
        expect(leaveAllowed).toBe(false);
        expect(dispatch).not.toHaveBeenCalled();

        await presenter.Dispose();
    });

    it('runtime factory defaults to typed-notes mode without throwing shard stubs and supports injecting a real pipeline (F-2)', async () => {
        const typedController = CreateMobileNotetakerController();
        expect(typedController.HasAudioShardQueue).toBe(false);
        expect(await typedController.SyncOfflineQueue()).toEqual({ UploadedCount: 0, RemainingCount: 0 });

        await typedController.StartCapture({
            SessionId: 'typed-1',
            Title: 'Typed Notes',
            Disclosure: {
                DisclosureMethod: 'In-Person Written Notice',
                DisclosureNoticeText: DEFAULT_NOTETAKER_DISCLOSURE_TEXT,
                DisclosurePostedAt: new Date('2026-12-24T10:00:00.000Z'),
            },
        });
        const shard0 = EncodeRecordingShard({
            ShardIndex: 0,
            StartSample: 0,
            SampleCount: 960,
            PacketCount: 1,
            Packets: [new Uint8Array([1, 2, 3])],
        });
        await expect(typedController.CaptureShard(shard0, false)).rejects.toThrow(/not configured/);
        await typedController.StopCapture();

        const store = createMemoryShardStore();
        const uploader = vi.fn(async () => ({ Acknowledged: true }));
        const audioController = CreateMobileNotetakerController({
            AudioShardPipeline: { ShardStore: store, Uploader: uploader },
            Now: () => new Date('2026-12-24T10:05:00.000Z'),
        });
        expect(audioController.HasAudioShardQueue).toBe(true);
        await audioController.StartCapture({
            SessionId: 'audio-1',
            Title: 'Audio Notes',
            Disclosure: {
                DisclosureMethod: 'In-Person Written Notice',
                DisclosureNoticeText: DEFAULT_NOTETAKER_DISCLOSURE_TEXT,
                DisclosurePostedAt: new Date('2026-12-24T10:00:00.000Z'),
            },
        });
        await audioController.CaptureShard(shard0, false);
        expect(audioController.GetState().QueuedOfflineShards).toBe(1);
        const synced = await audioController.SyncOfflineQueue();
        expect(synced).toEqual({ UploadedCount: 1, RemainingCount: 0 });
        expect(uploader).toHaveBeenCalledTimes(1);
        await audioController.StopCapture();
    });

    it('CreateNotetakerConversationSaver reuses created conversation ID on retry/re-save and resets for a new session (F-7)', async () => {
        let createdSeq = 0;
        const createConversation = vi.fn(async (_title: string) => {
            createdSeq += 1;
            return { id: `conv-new-${createdSeq}` };
        });
        const saveConversationNote = vi
            .fn<
                (params: { ConversationId: string; Text: string }) => Promise<{ Success: boolean; ErrorMessage?: string }>
            >()
            .mockResolvedValueOnce({ Success: false, ErrorMessage: 'Transient network error' })
            .mockResolvedValue({ Success: true });

        const saver = CreateNotetakerConversationSaver({
            InitialConversationId: undefined,
            CreateConversation: createConversation,
            SaveConversationNote: saveConversationNote,
        });

        const summary = BuildSessionSummary({
            SessionId: 's-1',
            Title: 'Roadmap Review',
            DisclosureMethod: 'In-Person Written Notice',
            DurationMs: 60_000,
            BookmarkCount: 0,
            Entries: [],
        });

        // Attempt 1: conversation created, note save fails
        await expect(saver.Save('# Roadmap Review', summary)).rejects.toThrow(/Transient network error/);
        expect(createConversation).toHaveBeenCalledTimes(1);
        expect(saver.GetActiveConversationId()).toBe('conv-new-1');

        // Re-render with unchanged undefined route param must NOT wipe created ID
        saver.SyncRouteConversationId(undefined);
        expect(saver.GetActiveConversationId()).toBe('conv-new-1');

        // Retry reuses conv-new-1 instead of creating a duplicate conversation
        await saver.Save('# Roadmap Review', summary);
        expect(createConversation).toHaveBeenCalledTimes(1);
        expect(saveConversationNote).toHaveBeenLastCalledWith({
            ConversationId: 'conv-new-1',
            Text: '# Roadmap Review',
        });

        // Re-saving after editing action items still reuses conv-new-1
        await saver.Save('# Roadmap Review (edited)', summary);
        expect(createConversation).toHaveBeenCalledTimes(1);
        expect(saveConversationNote).toHaveBeenLastCalledWith({
            ConversationId: 'conv-new-1',
            Text: '# Roadmap Review (edited)',
        });

        // Starting a new note session resets back to route param (undefined) -> creates conv-new-2
        saver.ResetForNewSession();
        expect(saver.GetActiveConversationId()).toBeUndefined();
        await saver.Save('# Second Meeting', { ...summary, SessionId: 's-2', Title: 'Second Meeting' });
        expect(createConversation).toHaveBeenCalledTimes(2);
        expect(saveConversationNote).toHaveBeenLastCalledWith({
            ConversationId: 'conv-new-2',
            Text: '# Second Meeting',
        });

        // Actual route param change switches target cleanly
        saver.SyncRouteConversationId('conv-linked-99');
        expect(saver.GetActiveConversationId()).toBe('conv-linked-99');
        saver.ResetForNewSession();
        expect(saver.GetActiveConversationId()).toBe('conv-linked-99');
    });

    it('guards against concurrent save races: new session mid-save, action edit mid-save, edit+resave mid-save, and late CreateConversation ID (F-1)', async () => {
        function createDeferred<T>() {
            let resolve!: (value: T) => void;
            let reject!: (reason?: unknown) => void;
            const promise = new Promise<T>((res, rej) => {
                resolve = res;
                reject = rej;
            });
            return { promise, resolve, reject };
        }

        // --- Case 1: New session started during an in-flight save + late CreateConversation ID ---
        {
            const firstCreate = createDeferred<{ id: string } | null>();
            let createCount = 0;
            const createConversation = vi.fn((_title: string) => {
                createCount += 1;
                if (createCount === 1) {
                    return firstCreate.promise;
                }
                return Promise.resolve({ id: `conv-fresh-${createCount}` });
            });
            const saveConversationNote = vi.fn(async () => ({ Success: true }));
            const saver = CreateNotetakerConversationSaver({
                InitialConversationId: undefined,
                CreateConversation: createConversation,
                SaveConversationNote: saveConversationNote,
            });
            const controller = CreateMobileNotetakerController();
            const presenter = new NotetakerSessionPresenter({
                Controller: controller,
                OnListener: () => {},
                ConfirmOverwrite: async () => true,
                OnSessionStarted: () => saver.ResetForNewSession(),
                SaveToConversation: (md, summary) => saver.Save(md, summary),
                CreateSessionId: () => `race-s-${createCount}`,
            });

            await presenter.Start({
                Title: 'Session One',
                DisclosureMethod: 'In-Person Written Notice',
                DisclosureNoticeText: DEFAULT_NOTETAKER_DISCLOSURE_TEXT,
                Confirmed: true,
            });
            presenter.AppendEntry({ Speaker: 'You', Text: 'First session note', Kind: 'note' });
            await presenter.Stop();

            // Begin saving Session One (suspended inside CreateConversation)
            const pendingSave = presenter.SaveSummaryToConversation();
            expect(presenter.GetSnapshot().SaveFeedback).toBe('saving');

            // User closes summary sheet and starts Session Two while Session One's save is still in flight
            presenter.DismissSummary();
            expect(
                await presenter.Start({
                    Title: 'Session Two',
                    DisclosureMethod: 'In-Person Written Notice',
                    DisclosureNoticeText: DEFAULT_NOTETAKER_DISCLOSURE_TEXT,
                    Confirmed: true,
                }),
            ).toBe(true);
            presenter.AppendEntry({ Speaker: 'You', Text: 'Second session note', Kind: 'note' });

            // Now Session One's deferred CreateConversation finally resolves
            firstCreate.resolve({ id: 'conv-stale-1' });
            await pendingSave;

            // Session Two must NOT be marked saved, and activeConversationId must NOT be polluted by conv-stale-1
            expect(presenter.GetSnapshot().SaveFeedback).toBe('idle');
            expect(HasUnsavedNotetakerSession(presenter.GetSnapshot())).toBe(true);
            expect(saver.GetActiveConversationId()).toBeUndefined();

            // Stop Session Two: still unsaved (swipe-back/beforeRemove guards stay active)
            await presenter.Stop();
            expect(presenter.GetSnapshot().SaveFeedback).toBe('idle');
            expect(HasUnsavedNotetakerSession(presenter.GetSnapshot())).toBe(true);

            // Saving Session Two must create a brand-new conversation (not reuse conv-stale-1!)
            await presenter.SaveSummaryToConversation();
            expect(createConversation).toHaveBeenCalledTimes(2);
            expect(saveConversationNote).toHaveBeenLastCalledWith(
                expect.objectContaining({ ConversationId: 'conv-fresh-2' }),
            );
            expect(presenter.GetSnapshot().SaveFeedback).toBe('saved');
            await presenter.Dispose();
        }

        // --- Cases 2 & 3: Action-item edit during an in-flight save, and edit + immediate re-save mid-save ---
        {
            const firstCreate = createDeferred<{ id: string } | null>();
            const createConversation = vi.fn((_title: string) => firstCreate.promise);
            const saveConversationNote = vi.fn(async () => ({ Success: true }));
            const saver = CreateNotetakerConversationSaver({
                InitialConversationId: undefined,
                CreateConversation: createConversation,
                SaveConversationNote: saveConversationNote,
            });
            const controller = CreateMobileNotetakerController();
            const presenter = new NotetakerSessionPresenter({
                Controller: controller,
                OnListener: () => {},
                OnSessionStarted: () => saver.ResetForNewSession(),
                SaveToConversation: (md, summary) => saver.Save(md, summary),
                CreateSessionId: () => 'race-edit',
            });

            await presenter.Start({
                Title: 'Design Critique',
                DisclosureMethod: 'In-Person Written Notice',
                DisclosureNoticeText: DEFAULT_NOTETAKER_DISCLOSURE_TEXT,
                Confirmed: true,
            });
            presenter.AppendEntry({ Speaker: 'You', Text: 'TODO: Ship dark mode polish', Kind: 'note' });
            await presenter.Stop();

            // Start save #1 (suspended in CreateConversation)
            const save1 = presenter.SaveSummaryToConversation();
            expect(presenter.GetSnapshot().SaveFeedback).toBe('saving');

            // Mid-save (Case 2): user toggles action item without tapping Save again -> save #1 settling leaves summary unsaved
            const actionId = presenter.GetSnapshot().Summary!.ActionItems[0].Id;
            presenter.ToggleActionItem(actionId);
            expect(presenter.GetSnapshot().SaveFeedback).toBe('idle');
            firstCreate.resolve({ id: 'conv-edit-1' });
            await save1;
            expect(presenter.GetSnapshot().SaveFeedback).toBe('idle');
            expect(HasUnsavedNotetakerSession(presenter.GetSnapshot())).toBe(true);
            expect(createConversation).toHaveBeenCalledTimes(1);
            expect(saveConversationNote).toHaveBeenCalledTimes(1);
            expect(saveConversationNote).toHaveBeenLastCalledWith(
                expect.objectContaining({
                    ConversationId: 'conv-edit-1',
                    Text: expect.stringContaining('- [ ] Ship dark mode polish'),
                }),
            );

            // Mid-save (Case 3): user starts another save, edits mid-save, and taps Save while still in flight ->
            // feedback shows 'saving', no concurrent CreateConversation, and one follow-up save persists the latest edit
            const deferredNoteSave = createDeferred<{ Success: boolean }>();
            saveConversationNote
                .mockImplementationOnce(() => deferredNoteSave.promise)
                .mockResolvedValue({ Success: true });
            const save2 = presenter.SaveSummaryToConversation();
            presenter.AddActionItem('Verify final build');
            expect(presenter.GetSnapshot().SaveFeedback).toBe('idle');
            await presenter.SaveSummaryToConversation();
            expect(presenter.GetSnapshot().SaveFeedback).toBe('saving');
            expect(createConversation).toHaveBeenCalledTimes(1);

            deferredNoteSave.resolve({ Success: true });
            await save2;
            expect(createConversation).toHaveBeenCalledTimes(1);
            expect(saveConversationNote).toHaveBeenCalledTimes(3);
            expect(saveConversationNote).toHaveBeenLastCalledWith(
                expect.objectContaining({
                    ConversationId: 'conv-edit-1',
                    Text: expect.stringContaining('- [ ] Verify final build'),
                }),
            );
            expect(presenter.GetSnapshot().SaveFeedback).toBe('saved');
            expect(HasUnsavedNotetakerSession(presenter.GetSnapshot())).toBe(false);
            await presenter.Dispose();
        }

        // --- Direct saver concurrency + route-change invalidation ---
        {
            const firstCreate = createDeferred<{ id: string } | null>();
            const createConversation = vi.fn(() => firstCreate.promise);
            const saveConversationNote = vi.fn(async () => ({ Success: true }));
            const saver = CreateNotetakerConversationSaver({
                InitialConversationId: undefined,
                CreateConversation: createConversation,
                SaveConversationNote: saveConversationNote,
            });
            const summary = BuildSessionSummary({
                SessionId: 's-concurrent',
                Title: 'Concurrent Save',
                DisclosureMethod: 'In-Person Written Notice',
                DurationMs: 10_000,
                BookmarkCount: 0,
                Entries: [],
            });

            // Two direct concurrent Save calls share one CreateConversation call
            const p1 = saver.Save('v1', summary);
            const p2 = saver.Save('v2', summary);
            expect(createConversation).toHaveBeenCalledTimes(1);
            firstCreate.resolve({ id: 'conv-shared' });
            await Promise.all([p1, p2]);
            expect(createConversation).toHaveBeenCalledTimes(1);
            expect(saveConversationNote).toHaveBeenNthCalledWith(1, { ConversationId: 'conv-shared', Text: 'v1' });
            expect(saveConversationNote).toHaveBeenNthCalledWith(2, { ConversationId: 'conv-shared', Text: 'v2' });

            // Late CreateConversation after SyncRouteConversationId does not overwrite the new route target
            const lateCreate = createDeferred<{ id: string } | null>();
            const create2 = vi.fn(() => lateCreate.promise);
            const saver2 = CreateNotetakerConversationSaver({
                InitialConversationId: undefined,
                CreateConversation: create2,
                SaveConversationNote: saveConversationNote,
            });
            const pending = saver2.Save('old', summary);
            saver2.SyncRouteConversationId('conv-route-new');
            lateCreate.resolve({ id: 'conv-late-stale' });
            await pending;
            expect(saver2.GetActiveConversationId()).toBe('conv-route-new');
        }
    });

    it('cleans up without leaking timer or calling OnSessionStarted when Dispose runs while StartCapture is awaiting (F-3)', async () => {
        vi.useFakeTimers();
        let resolveStart!: () => void;
        const startPromise = new Promise<void>((resolve) => {
            resolveStart = resolve;
        });
        const events: string[] = [];
        const endBackgroundSession = vi.fn(async (_sid: string) => {});
        const bgHost: MobileBackgroundCaptureHost = {
            Platform: 'ios',
            StartBackgroundSession: vi.fn(async () => {
                events.push('start:begin');
                await startPromise;
                events.push('start:resolved');
            }),
            UpdateBackgroundSession: vi.fn(async () => {}),
            EndBackgroundSession: vi.fn(async (sid: string) => {
                events.push(`end:${sid}`);
                await endBackgroundSession(sid);
            }),
            OnControlAction: () => () => {},
        };
        const controller = CreateMobileNotetakerController({ BackgroundHost: bgHost });
        const onSessionStarted = vi.fn();
        const onListener = vi.fn();
        const presenter = new NotetakerSessionPresenter({
            Controller: controller,
            OnListener: onListener,
            OnSessionStarted: onSessionStarted,
            CreateSessionId: () => 'dispose-race-session',
            TimerIntervalMs: 1000,
        });

        const startCall = presenter.Start({
            Title: 'Deferred Start',
            DisclosureMethod: 'In-Person Written Notice',
            DisclosureNoticeText: DEFAULT_NOTETAKER_DISCLOSURE_TEXT,
            Confirmed: true,
        });
        await presenter.Dispose();
        resolveStart();
        expect(await startCall).toBe(false);

        expect(onSessionStarted).not.toHaveBeenCalled();
        expect(controller.GetState().Status).toBe('idle');
        const resolvedIdx = events.indexOf('start:resolved');
        expect(resolvedIdx).toBeGreaterThanOrEqual(0);
        // EndBackgroundSession must be called AFTER StartBackgroundSession resolves so an async native host is never orphaned
        expect(events.slice(resolvedIdx + 1)).toContain('end:dispose-race-session');

        const listenerCallsAtDispose = onListener.mock.calls.length;
        vi.advanceTimersByTime(5000);
        expect(onListener.mock.calls.length).toBe(listenerCallsAtDispose);
    });

    it('restarts the elapsed timer when ResumeCapture rejects after status transitioned to recording (F-4)', async () => {
        vi.useFakeTimers();
        let nowMs = Date.parse('2026-12-24T15:00:00.000Z');
        let updateCalls = 0;
        const host: MobileBackgroundCaptureHost = {
            Platform: 'ios',
            StartBackgroundSession: vi.fn(async () => {}),
            UpdateBackgroundSession: vi.fn(async () => {
                updateCalls += 1;
                if (updateCalls === 2) {
                    throw new Error('Live Activity update timed out');
                }
            }),
            EndBackgroundSession: vi.fn(async () => {}),
            OnControlAction: () => () => {},
        };
        const controller = CreateMobileNotetakerController({
            BackgroundHost: host,
            Now: () => new Date(nowMs),
        });
        const presenter = new NotetakerSessionPresenter({
            Controller: controller,
            OnListener: () => {},
            CreateSessionId: () => 'resume-err-session',
            Now: () => new Date(nowMs),
            TimerIntervalMs: 1000,
        });

        await presenter.Start({
            Title: 'Resume Timer Test',
            DisclosureMethod: 'In-Person Written Notice',
            DisclosureNoticeText: DEFAULT_NOTETAKER_DISCLOSURE_TEXT,
            Confirmed: true,
        });
        nowMs += 2000;
        await presenter.Pause();
        nowMs += 5000;
        await presenter.Resume();

        expect(presenter.GetSnapshot().ControlState.Status).toBe('recording');
        expect(presenter.GetSnapshot().ErrorMessage).toContain('Live Activity update timed out');
        expect(presenter.GetSnapshot().ElapsedLabel).toBe('00:02');

        nowMs += 3000;
        vi.advanceTimersByTime(1000);
        expect(presenter.GetSnapshot().ElapsedLabel).toBe('00:05');

        await presenter.Dispose();
    });
});

describe('Notetaker UI component rendering & accessibility', () => {
    const baseSnapshot = (overrides: Partial<NotetakerUISnapshot> = {}): NotetakerUISnapshot => ({
        ControlState: {
            SessionId: 's-1',
            Title: 'Design Sync',
            Status: 'idle',
            ElapsedMs: 0,
            QueuedOfflineShards: 0,
            BookmarkCount: 0,
        },
        Entries: [],
        Summary: null,
        SummaryVisible: false,
        IsBusy: false,
        ErrorMessage: null,
        StatusLabel: 'Ready',
        ElapsedLabel: '00:00',
        CopyFeedback: 'idle',
        SaveFeedback: 'idle',
        SaveError: null,
        ...overrides,
    });

    it('NotetakerCaptureBar renders idle, active, and paused states with accessible controls and no unreachable queue UI', () => {
        const onStart = vi.fn();
        const onPause = vi.fn();
        const onResume = vi.fn();
        const onStop = vi.fn();
        const onBookmark = vi.fn();

        // Idle & disabled before disclosure
        const idleTree = renderTree(
            createElement(NotetakerCaptureBar, {
                ControlState: baseSnapshot().ControlState,
                ElapsedLabel: '00:00',
                IsBusy: false,
                CanStart: false,
                OnStart: onStart,
                OnPause: onPause,
                OnResume: onResume,
                OnBookmark: onBookmark,
                OnStop: onStop,
            }),
        );
        const startBtn = collectHosts(idleTree).find((n) => n.props.testID === 'notetaker-start-button');
        expect(startBtn?.props.disabled).toBe(true);
        expect(startBtn?.props.accessibilityLabel).toBe('Start note session');
        expect(collectText(idleTree)).toContain('audio is not recorded or transcribed');
        expect(collectHosts(idleTree).some((n) => n.type === 'Icon' && n.props.name === 'Mic')).toBe(false);

        // Active typed-note session renders status, elapsed timer, and bookmarks without dead queue/sync UI
        const recTree = renderTree(
            createElement(NotetakerCaptureBar, {
                ControlState: { ...baseSnapshot().ControlState, Status: 'recording', QueuedOfflineShards: 3, BookmarkCount: 2 },
                ElapsedLabel: '01:23',
                IsBusy: false,
                CanStart: true,
                OnStart: onStart,
                OnPause: onPause,
                OnResume: onResume,
                OnBookmark: onBookmark,
                OnStop: onStop,
            }),
        );
        const recText = collectText(recTree);
        expect(recText).toContain('TAKING NOTES');
        expect(recText).not.toContain('RECORDING');
        expect(recText).not.toContain('queued');
        expect(recText).toContain('01:23');
        expect(recText).toContain('2 bookmarks');
        const pauseBtn = collectHosts(recTree).find((n) => n.props.testID === 'notetaker-pause-button');
        (pauseBtn?.props.onPress as () => void)();
        expect(onPause).toHaveBeenCalledTimes(1);

        // Paused shows Resume button
        const pausedTree = renderTree(
            createElement(NotetakerCaptureBar, {
                ControlState: { ...baseSnapshot().ControlState, Status: 'paused' },
                ElapsedLabel: '01:23',
                IsBusy: false,
                CanStart: true,
                OnStart: onStart,
                OnPause: onPause,
                OnResume: onResume,
                OnBookmark: onBookmark,
                OnStop: onStop,
            }),
        );
        expect(collectText(pausedTree)).toContain('PAUSED');
        expect(collectHosts(pausedTree).find((n) => n.props.testID === 'notetaker-resume-button')).toBeDefined();
    });

    it('NotetakerTranscriptStream renders speaker and timestamp pills plus quick note composer when active', () => {
        const tree = renderTree(
            createElement(NotetakerTranscriptStream, {
                Entries: [
                    { Id: '1', Speaker: 'Alice', Text: 'Ship mobile UI Friday.', OffsetMs: 9_000, TimestampIso: '', Kind: 'transcript' },
                    { Id: '2', Speaker: 'Bookmark', Text: 'Launch decision', OffsetMs: 42_000, TimestampIso: '', Kind: 'bookmark' },
                ],
                IsActive: true,
                DraftNote: 'TODO: Verify Android build',
                OnChangeDraftNote: vi.fn(),
                OnAddNote: vi.fn(),
                OnAddBookmark: vi.fn(),
            }),
        );
        const text = collectText(tree);
        expect(text).toContain('SESSION NOTES');
        expect(text).not.toContain('TRANSCRIPT');
        expect(text).toContain('Alice');
        expect(text).toContain('00:09');
        expect(text).toContain('Bookmark');
        expect(text).toContain('00:42');
        expect(text).toContain('Launch decision');
        const addBtn = collectHosts(tree).find((n) => n.props.testID === 'notetaker-add-note-button');
        expect(addBtn?.props.disabled).toBe(false);

        const emptyActiveTree = renderTree(
            createElement(NotetakerTranscriptStream, {
                Entries: [],
                IsActive: true,
                DraftNote: '',
                OnChangeDraftNote: vi.fn(),
                OnAddNote: vi.fn(),
                OnAddBookmark: vi.fn(),
            }),
        );
        const emptyActiveText = collectText(emptyActiveTree);
        expect(emptyActiveText).toContain('Ready for notes & bookmarks');
        expect(emptyActiveText).toContain('Audio is not recorded');
        expect(emptyActiveText).not.toMatch(/listening/i);
    });

    it('NotetakerSummarySheet renders summary stats, checkboxes, copy & save controls', () => {
        const onToggle = vi.fn();
        const onCopy = vi.fn();
        const onSave = vi.fn();
        const tree = renderTree(
            createElement(NotetakerSummarySheet, {
                Visible: true,
                Summary: {
                    SessionId: 's-1',
                    Title: 'Weekly Sync',
                    DisclosureMethod: 'Calendar Invite Notice',
                    DurationMs: 120_000,
                    EntryCount: 4,
                    BookmarkCount: 1,
                    KeyPoints: ['00:15 · Approved launch scope'],
                    ActionItems: [
                        { Id: 'a1', Text: 'Share notes', Completed: false },
                        { Id: 'a2', Text: 'Book retro', Completed: true },
                    ],
                    EndedAtIso: '2026-12-24T12:00:00.000Z',
                },
                CopyFeedback: 'copied',
                SaveFeedback: 'idle',
                SaveError: null,
                DraftActionItem: '',
                OnChangeDraftActionItem: vi.fn(),
                OnAddActionItem: vi.fn(),
                OnToggleActionItem: onToggle,
                OnCopySummary: onCopy,
                OnSaveToConversation: onSave,
                OnDismiss: vi.fn(),
            }),
        );
        const text = collectText(tree);
        expect(text).toContain('Weekly Sync');
        expect(text).toContain('02:00');
        expect(text).toContain('Copied');
        expect(text).toContain('Save to conversation');
        const checkboxes = collectHosts(tree).filter((n) => n.props.accessibilityRole === 'checkbox');
        expect(checkboxes).toHaveLength(2);
        expect(checkboxes[0].props.accessibilityState).toEqual({ checked: false });
        expect(checkboxes[1].props.accessibilityState).toEqual({ checked: true });
        (checkboxes[0].props.onPress as () => void)();
        expect(onToggle).toHaveBeenCalledWith('a1');
    });

    it('NotetakerScreenBody displays error banner and reopen-summary banner when idle', () => {
        const onDismissError = vi.fn();
        const onReopen = vi.fn();
        const tree = renderTree(
            createElement(NotetakerScreenBody, {
                Snapshot: baseSnapshot({
                    ErrorMessage: 'Capture failed.',
                    Summary: {
                        SessionId: 's-1',
                        Title: 'Prior Call',
                        DisclosureMethod: 'In-Person Written Notice',
                        DurationMs: 30_000,
                        EntryCount: 1,
                        BookmarkCount: 0,
                        KeyPoints: [],
                        ActionItems: [],
                        EndedAtIso: '2026-12-24T12:00:00.000Z',
                    },
                    SummaryVisible: false,
                }),
                Title: 'Meeting',
                OnChangeTitle: vi.fn(),
                DisclosureMethod: 'In-Person Written Notice',
                OnSelectDisclosureMethod: vi.fn(),
                DisclosureNoticeText: DEFAULT_NOTETAKER_DISCLOSURE_TEXT,
                OnChangeDisclosureNoticeText: vi.fn(),
                DisclosureConfirmed: true,
                OnToggleDisclosureConfirmed: vi.fn(),
                DraftNote: '',
                OnChangeDraftNote: vi.fn(),
                DraftActionItem: '',
                OnChangeDraftActionItem: vi.fn(),
                OnStart: vi.fn(),
                OnPause: vi.fn(),
                OnResume: vi.fn(),
                OnStop: vi.fn(),
                OnBookmark: vi.fn(),
                OnAddNote: vi.fn(),
                OnDismissError: onDismissError,
                OnToggleActionItem: vi.fn(),
                OnAddActionItem: vi.fn(),
                OnCopySummary: vi.fn(),
                OnSaveToConversation: vi.fn(),
                OnDismissSummary: vi.fn(),
                OnReopenSummary: onReopen,
            }),
        );
        expect(collectText(tree)).toContain('Capture failed.');
        expect(collectText(tree)).toContain('Review summary · Prior Call');
        const reopenBtn = collectHosts(tree).find((n) => n.props.testID === 'notetaker-view-summary-button');
        (reopenBtn?.props.onPress as () => void)();
        expect(onReopen).toHaveBeenCalledTimes(1);

        // Idle body wraps setup/disclosure content in a ScrollView with keyboardShouldPersistTaps='handled' (F-2)
        const idleScroll = collectHosts(tree).find((n) => n.props.testID === 'notetaker-idle-scroll');
        expect(idleScroll?.type).toBe('ScrollView');
        expect(idleScroll?.props.keyboardShouldPersistTaps).toBe('handled');
    });

    it('NotetakerSummarySheet wraps modal content in KeyboardAvoidingView around add-action input and keeps ScrollView taps handled (F-1)', () => {
        const tree = renderTree(
            createElement(NotetakerSummarySheet, {
                Visible: true,
                Summary: {
                    SessionId: 's-kbd',
                    Title: 'Keyboard Review',
                    DisclosureMethod: 'In-Person Written Notice',
                    DurationMs: 60_000,
                    EntryCount: 1,
                    BookmarkCount: 0,
                    KeyPoints: [],
                    ActionItems: [],
                    EndedAtIso: '2026-12-24T12:00:00.000Z',
                },
                CopyFeedback: 'idle',
                SaveFeedback: 'idle',
                SaveError: null,
                DraftActionItem: '',
                OnChangeDraftActionItem: vi.fn(),
                OnAddActionItem: vi.fn(),
                OnToggleActionItem: vi.fn(),
                OnCopySummary: vi.fn(),
                OnSaveToConversation: vi.fn(),
                OnDismiss: vi.fn(),
            }),
        );

        const modalNode = collectHosts(tree).find((n) => n.type === 'Modal');
        expect(modalNode).toBeDefined();
        const modalDescendants = collectHosts(modalNode!.children);
        const kavNode = modalDescendants.find((n) => n.type === 'KeyboardAvoidingView');
        expect(kavNode).toBeDefined();
        expect(kavNode?.props.behavior).toBe('padding');

        const kavDescendants = collectHosts(kavNode!.children);
        const actionInput = kavDescendants.find((n) => n.props.testID === 'notetaker-add-action-input');
        expect(actionInput).toBeDefined();
        const scrollView = kavDescendants.find((n) => n.type === 'ScrollView');
        expect(scrollView?.props.keyboardShouldPersistTaps).toBe('handled');
    });

    it('NotetakerTranscriptStream shrinks cleanly without a 160pt minHeight and active NotetakerCaptureBar collapses secondary rows when keyboard is open (F-2)', () => {
        const streamTree = renderTree(
            createElement(NotetakerTranscriptStream, {
                Entries: [],
                IsActive: true,
                DraftNote: '',
                OnChangeDraftNote: vi.fn(),
                OnAddNote: vi.fn(),
                OnAddBookmark: vi.fn(),
            }),
        );
        const streamCard = collectHosts(streamTree).find((n) => n.props.testID === 'notetaker-stream-card');
        expect(streamCard).toBeDefined();
        const cardStyle = streamCard?.props.style as { minHeight?: number; flexShrink?: number } | undefined;
        expect(cardStyle?.minHeight ?? 0).toBe(0);
        expect(cardStyle?.flexShrink).toBe(1);
        const emptyScroll = collectHosts(streamTree).find((n) => n.props.testID === 'notetaker-empty-scroll');
        expect(emptyScroll?.type).toBe('ScrollView');
        expect(emptyScroll?.props.keyboardShouldPersistTaps).toBe('handled');

        const activeKbdTree = renderTree(
            createElement(NotetakerScreenBody, {
                Snapshot: baseSnapshot({
                    ControlState: {
                        SessionId: 's-1',
                        Title: 'Active Call',
                        Status: 'recording',
                        ElapsedMs: 12_000,
                        QueuedOfflineShards: 0,
                        BookmarkCount: 2,
                    },
                    StatusLabel: 'Taking notes',
                    ElapsedLabel: '00:12',
                }),
                Title: 'Active Call',
                OnChangeTitle: vi.fn(),
                DisclosureMethod: 'In-Person Written Notice',
                OnSelectDisclosureMethod: vi.fn(),
                DisclosureNoticeText: DEFAULT_NOTETAKER_DISCLOSURE_TEXT,
                OnChangeDisclosureNoticeText: vi.fn(),
                DisclosureConfirmed: true,
                OnToggleDisclosureConfirmed: vi.fn(),
                DraftNote: '',
                OnChangeDraftNote: vi.fn(),
                DraftActionItem: '',
                OnChangeDraftActionItem: vi.fn(),
                OnStart: vi.fn(),
                OnPause: vi.fn(),
                OnResume: vi.fn(),
                OnStop: vi.fn(),
                OnBookmark: vi.fn(),
                OnAddNote: vi.fn(),
                OnDismissError: vi.fn(),
                OnToggleActionItem: vi.fn(),
                OnAddActionItem: vi.fn(),
                OnCopySummary: vi.fn(),
                OnSaveToConversation: vi.fn(),
                OnDismissSummary: vi.fn(),
                OnReopenSummary: vi.fn(),
                KeyboardVisible: true,
            }),
        );
        const activeHosts = collectHosts(activeKbdTree);
        expect(activeHosts.find((n) => n.props.testID === 'notetaker-audio-notice')).toBeUndefined();
        expect(activeHosts.find((n) => n.props.testID === 'notetaker-pause-button')).toBeDefined();
        expect(activeHosts.find((n) => n.props.testID === 'notetaker-stop-button')).toBeDefined();
        expect(activeHosts.find((n) => n.props.testID === 'notetaker-note-input')).toBeDefined();
    });
});

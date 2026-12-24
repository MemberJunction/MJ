import { ParseRecordingShard } from '@memberjunction/ai-core-plus';

/** Disclosure methods supported by `MJ: Notetaker Sessions`. */
export type MobileNotetakerDisclosureMethod =
    | 'Posted To Meeting'
    | 'Calendar Invite Notice'
    | 'In-Person Written Notice'
    | 'Spoken Notice Confirmed By Owner'
    | 'Automated Call Announcement';

export type MobileNotetakerStatus = 'idle' | 'recording' | 'paused' | 'stopping';
export type MobileNotetakerPlatform = 'ios' | 'android';

/** Controls surfaced on iOS Live Activity / Dynamic Island and Android Foreground Service notification. */
export interface MobileBackgroundControlsState {
    readonly SessionId: string;
    readonly Title: string;
    readonly Status: MobileNotetakerStatus;
    readonly ElapsedMs: number;
    readonly QueuedOfflineShards: number;
    readonly BookmarkCount: number;
}

/**
 * Platform abstraction over:
 * - iOS: Live Activity / Dynamic Island + `AVAudioSession` background audio category
 * - Android: Foreground Service (`FOREGROUND_SERVICE_TYPE_MICROPHONE`) with persistent notification controls
 */
export interface MobileBackgroundCaptureHost {
    readonly Platform: MobileNotetakerPlatform;
    StartBackgroundSession(initial: MobileBackgroundControlsState): Promise<void>;
    UpdateBackgroundSession(state: MobileBackgroundControlsState): Promise<void>;
    EndBackgroundSession(sessionId: string): Promise<void>;
    OnControlAction(listener: (action: 'pause' | 'resume' | 'stop' | 'bookmark') => Promise<void> | void): () => void;
}

/** Encrypted local shard record stored while offline or awaiting server acknowledgement. */
export interface QueuedMobileShardRecord {
    readonly Key: string;
    readonly SessionId: string;
    readonly ShardIndex: number;
    readonly RecordedAtIso: string;
    readonly EncryptedPayloadBase64: string;
}

/**
 * Encrypted local storage seam (backed on device by Keychain/Keystore-keyed AES-GCM + MMKV/FileSystem).
 * Never stores plaintext audio bytes when offline.
 */
export interface IMobileEncryptedShardStore {
    EncryptAndSave(record: {
        Key: string;
        SessionId: string;
        ShardIndex: number;
        RecordedAtIso: string;
        PlaintextBytes: Uint8Array;
    }): Promise<QueuedMobileShardRecord>;
    ListPending(sessionId?: string): Promise<QueuedMobileShardRecord[]>;
    Decrypt(record: QueuedMobileShardRecord): Promise<Uint8Array>;
    Purge(key: string): Promise<void>;
}

/** Uploader callback sending one decrypted `MJOPUS1` shard to the MJ server (`NotetakerRecordingShard`). */
export type MobileShardUploadFn = (shard: {
    SessionId: string;
    AudioChannel: 'Mic' | 'Mixed';
    ShardIndex: number;
    ShardBytes: Uint8Array;
    RecordedAt: Date;
}) => Promise<{ Acknowledged: boolean }>;

/** Quick-bookmark / live scratchpad entry stamped against the mobile capture clock. */
export interface MobileScratchpadBookmark {
    readonly BookmarkId: string;
    readonly NoteLine: string;
    readonly RecordingOffsetMs: number;
    readonly AnchoredAtIso: string;
}

/** Mandatory disclosure confirmation payload required before starting mobile capture. */
export interface MobileDisclosureConfirmation {
    readonly DisclosureMethod: MobileNotetakerDisclosureMethod;
    readonly DisclosureNoticeText: string;
    readonly DisclosurePostedAt: Date;
}

/** Input to {@link MobileNotetakerController.StartCapture}. */
export interface MobileNotetakerStartRequest {
    readonly SessionId: string;
    readonly Title: string;
    readonly Disclosure: MobileDisclosureConfirmation;
    readonly AudioRetentionPolicy?: 'Delete After Transcription' | 'Retain Temporarily' | 'Retain Permanently';
    /** Bot-join is forbidden in this epic; always refused if `true`. */
    readonly BotJoin?: boolean;
}

/**
 * Offline-resilient encrypted `MJOPUS1` shard queue for iOS & Android Notetaker capture.
 * Buffers encrypted shards locally when offline/flaky, drains in strict `ShardIndex` order on
 * reconnect, and purges local encrypted copies immediately upon server acknowledgement under
 * default `'Delete After Transcription'` retention.
 */
export class EncryptedOfflineShardQueue {
    private readonly store: IMobileEncryptedShardStore;
    private readonly uploader: MobileShardUploadFn;

    constructor(store: IMobileEncryptedShardStore, uploader: MobileShardUploadFn) {
        this.store = store;
        this.uploader = uploader;
    }

    /** Validates `MJOPUS1` header and persists an encrypted local copy before attempting upload. */
    public async Enqueue(input: {
        SessionId: string;
        ShardBytes: Uint8Array;
        RecordedAt: Date;
    }): Promise<QueuedMobileShardRecord> {
        const parsed = ParseRecordingShard(input.ShardBytes);
        const key = `${input.SessionId}:${String(parsed.ShardIndex).padStart(6, '0')}`;
        return this.store.EncryptAndSave({
            Key: key,
            SessionId: input.SessionId,
            ShardIndex: parsed.ShardIndex,
            RecordedAtIso: input.RecordedAt.toISOString(),
            PlaintextBytes: input.ShardBytes,
        });
    }

    /**
     * Drains queued shards in ascending `ShardIndex` order. Stops on the first transient upload
     * failure so ordering is preserved, and purges every acknowledged shard locally when
     * `purgeLocalOnAck` is `true` (default).
     */
    public async Drain(options?: {
        SessionId?: string;
        PurgeLocalOnAck?: boolean;
    }): Promise<{ UploadedCount: number; RemainingCount: number; LastError: string | null }> {
        const purgeOnAck = options?.PurgeLocalOnAck ?? true;
        const pending = (await this.store.ListPending(options?.SessionId)).sort(
            (a, b) => a.ShardIndex - b.ShardIndex
        );
        let uploadedCount = 0;
        let lastError: string | null = null;

        for (const item of pending) {
            try {
                const plaintext = await this.store.Decrypt(item);
                const res = await this.uploader({
                    SessionId: item.SessionId,
                    AudioChannel: 'Mixed',
                    ShardIndex: item.ShardIndex,
                    ShardBytes: plaintext,
                    RecordedAt: new Date(item.RecordedAtIso),
                });
                if (!res.Acknowledged) {
                    lastError = `Server did not acknowledge shard ${item.ShardIndex}.`;
                    break;
                }
                if (purgeOnAck) {
                    await this.store.Purge(item.Key);
                }
                uploadedCount += 1;
            } catch (err) {
                lastError = err instanceof Error ? err.message : String(err);
                break;
            }
        }

        const remaining = await this.store.ListPending(options?.SessionId);
        return { UploadedCount: uploadedCount, RemainingCount: remaining.length, LastError: lastError };
    }
}

/**
 * Mobile Notetaker capture controller coordinating mandatory disclosure, iOS Live Activity /
 * Android Foreground Service background controls, quick-bookmark anchors, and encrypted offline
 * `MJOPUS1` shard queuing (Master Plan §8).
 */
export class MobileNotetakerController {
    private readonly backgroundHost: MobileBackgroundCaptureHost;
    private readonly queue: EncryptedOfflineShardQueue | null;
    private readonly nowFn: () => Date;
    private readonly onBookmark?: (sessionId: string, bookmark: MobileScratchpadBookmark) => Promise<void> | void;

    private status: MobileNotetakerStatus = 'idle';
    private sessionId: string | null = null;
    private title = '';
    private retentionPolicy: 'Delete After Transcription' | 'Retain Temporarily' | 'Retain Permanently' =
        'Delete After Transcription';
    private disclosurePostedAt: Date | null = null;
    private startedAtMs: number | null = null;
    private pausedAtMs: number | null = null;
    private accumulatedPauseMs = 0;
    private queuedCount = 0;
    private bookmarkSeq = 0;
    private readonly bookmarks: MobileScratchpadBookmark[] = [];
    private unsubControls: (() => void) | null = null;

    constructor(options: {
        BackgroundHost: MobileBackgroundCaptureHost;
        /** Optional encrypted offline audio shard queue; omit for typed-notes-only mode without audio capture. */
        Queue?: EncryptedOfflineShardQueue;
        OnBookmark?: (sessionId: string, bookmark: MobileScratchpadBookmark) => Promise<void> | void;
        Now?: () => Date;
    }) {
        this.backgroundHost = options.BackgroundHost;
        this.queue = options.Queue ?? null;
        this.onBookmark = options.OnBookmark;
        this.nowFn = options.Now ?? (() => new Date());
    }

    /** True when an encrypted audio shard pipeline is attached to this controller. */
    public get HasAudioShardQueue(): boolean {
        return this.queue != null;
    }

    public GetState(): MobileBackgroundControlsState {
        return {
            SessionId: this.sessionId ?? '',
            Title: this.title,
            Status: this.status,
            ElapsedMs: this.computeElapsedMs(),
            QueuedOfflineShards: this.queuedCount,
            BookmarkCount: this.bookmarks.length,
        };
    }

    public async StartCapture(request: MobileNotetakerStartRequest): Promise<MobileBackgroundControlsState> {
        if (request.BotJoin === true) {
            throw new Error('Bot-join capture is forbidden on MobileApp.');
        }
        if (this.status !== 'idle') {
            throw new Error(`Mobile Notetaker is already active (status: ${this.status}).`);
        }
        const trimmedSessionId = request.SessionId.trim();
        if (!trimmedSessionId) {
            throw new Error('SessionId is required to start mobile Notetaker capture.');
        }
        const noticeText = request.Disclosure?.DisclosureNoticeText?.trim() ?? '';
        const postedAt = request.Disclosure?.DisclosurePostedAt;
        if (!request.Disclosure?.DisclosureMethod || !noticeText || !(postedAt instanceof Date) || Number.isNaN(postedAt.getTime())) {
            throw new Error('Mandatory disclosure confirmation is required before starting mobile capture.');
        }

        this.sessionId = trimmedSessionId;
        this.title = request.Title.trim() || 'In-Person Meeting Notes';
        this.retentionPolicy = request.AudioRetentionPolicy ?? 'Delete After Transcription';
        this.disclosurePostedAt = postedAt;
        this.startedAtMs = this.nowFn().getTime();
        this.pausedAtMs = null;
        this.accumulatedPauseMs = 0;
        this.bookmarks.length = 0;
        this.status = 'recording';

        this.unsubControls = this.backgroundHost.OnControlAction(async (action) => {
            if (action === 'pause' && this.status === 'recording') {
                await this.PauseCapture();
            } else if (action === 'resume' && this.status === 'paused') {
                await this.ResumeCapture();
            } else if (action === 'stop' && this.status !== 'idle') {
                await this.StopCapture();
            } else if (action === 'bookmark' && (this.status === 'recording' || this.status === 'paused')) {
                await this.AddBookmark('Quick bookmark');
            }
        });

        try {
            await this.backgroundHost.StartBackgroundSession(this.GetState());
        } catch (err) {
            this.unsubControls?.();
            this.unsubControls = null;
            this.status = 'idle';
            this.sessionId = null;
            this.title = '';
            this.disclosurePostedAt = null;
            this.startedAtMs = null;
            this.pausedAtMs = null;
            this.accumulatedPauseMs = 0;
            this.bookmarks.length = 0;
            throw err;
        }
        // If StopCapture() ran while StartBackgroundSession was still awaiting, clean up the
        // newly-started native background session so it is never orphaned.
        if (this.sessionId !== trimmedSessionId || (this.status !== 'recording' && this.status !== 'paused')) {
            await this.backgroundHost.EndBackgroundSession(trimmedSessionId);
        }
        return this.GetState();
    }

    /** Captures one `MJOPUS1` shard into the encrypted offline queue and immediately attempts to drain when online. */
    public async CaptureShard(shardBytes: Uint8Array, isOnline: boolean): Promise<{ UploadedCount: number; RemainingCount: number }> {
        if (!this.queue) {
            throw new Error('Audio shard capture is not configured on this MobileNotetakerController instance.');
        }
        if (!this.sessionId || (this.status !== 'recording' && this.status !== 'paused')) {
            throw new Error('No active mobile capture session.');
        }
        const recordedAt = this.nowFn();
        if (this.disclosurePostedAt && recordedAt.getTime() < this.disclosurePostedAt.getTime()) {
            throw new Error('Refused shard recorded prior to DisclosurePostedAt.');
        }

        await this.queue.Enqueue({
            SessionId: this.sessionId,
            ShardBytes: shardBytes,
            RecordedAt: recordedAt,
        });

        if (!isOnline) {
            this.queuedCount += 1;
            await this.backgroundHost.UpdateBackgroundSession(this.GetState());
            return { UploadedCount: 0, RemainingCount: this.queuedCount };
        }

        return this.SyncOfflineQueue();
    }

    /**
     * Drains all encrypted offline shards upon network reconnect and updates Live Activity / Foreground Service.
     * Local device queue entries are always purged once acknowledged by the server — `AudioRetentionPolicy`
     * governs server-side retention (`MJ: Files`), never leaving redundant local device audio copies to re-upload.
     */
    public async SyncOfflineQueue(): Promise<{ UploadedCount: number; RemainingCount: number }> {
        if (!this.queue) {
            return { UploadedCount: 0, RemainingCount: 0 };
        }
        const res = await this.queue.Drain({
            SessionId: this.sessionId ?? undefined,
            PurgeLocalOnAck: true,
        });
        this.queuedCount = res.RemainingCount;
        if (this.status !== 'idle') {
            await this.backgroundHost.UpdateBackgroundSession(this.GetState());
        }
        return { UploadedCount: res.UploadedCount, RemainingCount: res.RemainingCount };
    }

    public async PauseCapture(): Promise<MobileBackgroundControlsState> {
        if (this.status !== 'recording') return this.GetState();
        this.pausedAtMs = this.nowFn().getTime();
        this.status = 'paused';
        await this.backgroundHost.UpdateBackgroundSession(this.GetState());
        return this.GetState();
    }

    public async ResumeCapture(): Promise<MobileBackgroundControlsState> {
        if (this.status !== 'paused') return this.GetState();
        if (this.pausedAtMs != null) {
            this.accumulatedPauseMs += Math.max(0, this.nowFn().getTime() - this.pausedAtMs);
            this.pausedAtMs = null;
        }
        this.status = 'recording';
        await this.backgroundHost.UpdateBackgroundSession(this.GetState());
        return this.GetState();
    }

    public async AddBookmark(noteLine: string): Promise<MobileScratchpadBookmark> {
        if (!this.sessionId || (this.status !== 'recording' && this.status !== 'paused')) {
            throw new Error('Cannot bookmark when mobile capture is not active.');
        }
        this.bookmarkSeq += 1;
        const bookmark: MobileScratchpadBookmark = {
            BookmarkId: `mb-${this.sessionId}-${this.bookmarkSeq}`,
            NoteLine: noteLine.trim() || 'Bookmark',
            RecordingOffsetMs: this.computeElapsedMs(),
            AnchoredAtIso: this.nowFn().toISOString(),
        };
        this.bookmarks.push(bookmark);
        if (this.onBookmark) {
            await this.onBookmark(this.sessionId, bookmark);
        }
        await this.backgroundHost.UpdateBackgroundSession(this.GetState());
        return bookmark;
    }

    public async StopCapture(): Promise<MobileBackgroundControlsState> {
        if (this.status === 'idle') return this.GetState();
        const activeSessionId = this.sessionId ?? '';
        this.status = 'stopping';
        this.unsubControls?.();
        this.unsubControls = null;
        await this.backgroundHost.EndBackgroundSession(activeSessionId);
        this.status = 'idle';
        this.startedAtMs = null;
        this.pausedAtMs = null;
        this.accumulatedPauseMs = 0;
        return this.GetState();
    }

    private computeElapsedMs(): number {
        if (this.startedAtMs == null) return 0;
        const refMs = this.pausedAtMs ?? this.nowFn().getTime();
        return Math.max(0, refMs - this.startedAtMs - this.accumulatedPauseMs);
    }
}

import { ParseRecordingShard } from '@memberjunction/ai-core-plus';

/** Disclosure methods accepted by `MJ: Notetaker Sessions`. */
export type BrowserNotetakerDisclosureMethod =
    | 'Posted To Meeting'
    | 'Calendar Invite Notice'
    | 'In-Person Written Notice'
    | 'Spoken Notice Confirmed By Owner'
    | 'Automated Call Announcement';

export type BrowserNotetakerCaptureState = 'idle' | 'recording' | 'paused' | 'stopped';

/**
 * The 13 server-managed fields on `MJ: Notetaker Sessions` that browser clients MUST NEVER write
 * directly through CRUD mutations (server `BaseNotetaker` stamps them; `MJNotetakerSessionEntityServer`
 * rejects any client attempt to forge them).
 */
export const BROWSER_FORBIDDEN_NOTETAKER_CLIENT_FIELDS: readonly string[] = Object.freeze([
    'OwnerUserID',
    'AudioRetentionPolicy',
    'VisibilityScope',
    'DisclosureMethod',
    'DisclosureNoticeText',
    'DisclosurePostedAt',
    'ShardsPurgedAt',
    'FailedShardRetentionUntil',
    'AudioDeleteAfterAt',
    'AudioFileID',
    'StartedAt',
    'EndedAt',
    'DurationMs',
]);

/** Browser media host abstraction for mic + optional browser tab audio fallback capture. */
export interface IBrowserNotetakerMediaHost {
    RequestTracks(options: { CaptureMic: boolean; CaptureTabAudio: boolean }): Promise<{
        MicAvailable: boolean;
        TabAudioAvailable: boolean;
    }>;
    Start(onShard: (track: 'Mic' | 'System' | 'Mixed', bytes: Uint8Array, recordedAt: Date) => Promise<void> | void): Promise<void>;
    Pause(): Promise<void>;
    Resume(): Promise<void>;
    Stop(): Promise<void>;
}

/** Browser-to-server transport for Notetaker session start, shard upload, and scratchpad anchors. */
export interface IBrowserNotetakerTransport {
    StartServerSession(input: {
        Title: string;
        NotetakerTypeCode: string;
        TemplateId?: string | null;
        DisclosureMethod: BrowserNotetakerDisclosureMethod;
        DisclosureNoticeText: string;
        DisclosurePostedAtIso: string;
    }): Promise<{ SessionId: string; DisclosurePostedAtIso: string }>;
    UploadShard(input: {
        SessionId: string;
        AudioChannel: 'Mic' | 'System' | 'Mixed';
        ShardIndex: number;
        ShardBytes: Uint8Array;
        RecordedAtIso: string;
    }): Promise<void>;
    AppendScratchpadAnchor(input: {
        SessionId: string;
        NoteLine: string;
        RecordingOffsetMs: number;
    }): Promise<void>;
}

/**
 * Browser fallback Notetaker capture controller used by `MJExplorer` when DesktopApp or MobileApp
 * is not installed (Master Plan §8).
 *
 * Guarantees:
 * - Refuses bot-join capture outright.
 * - Requires mandatory disclosure confirmation before requesting audio tracks or uploading shards.
 * - Validates client payload maps against {@link BROWSER_FORBIDDEN_NOTETAKER_CLIENT_FIELDS} so
 *   no browser code attempts to write the server-managed fields directly.
 * - Streams validated `MJOPUS1` shards (`Mic` + optional tab `System` audio) and timestamped
 *   human scratchpad anchors.
 */
export class NotetakerBrowserCaptureSession {
    private readonly mediaHost: IBrowserNotetakerMediaHost;
    private readonly transport: IBrowserNotetakerTransport;
    private readonly nowFn: () => Date;

    private state: BrowserNotetakerCaptureState = 'idle';
    private sessionId: string | null = null;
    private disclosurePostedAtMs: number | null = null;
    private startedAtMs: number | null = null;
    private uploadedShards = 0;

    constructor(options: {
        MediaHost: IBrowserNotetakerMediaHost;
        Transport: IBrowserNotetakerTransport;
        Now?: () => Date;
    }) {
        this.mediaHost = options.MediaHost;
        this.transport = options.Transport;
        this.nowFn = options.Now ?? (() => new Date());
    }

    public get State(): BrowserNotetakerCaptureState {
        return this.state;
    }

    public get SessionId(): string | null {
        return this.sessionId;
    }

    public get UploadedShards(): number {
        return this.uploadedShards;
    }

    /**
     * Validates that a direct browser CRUD patch on `MJ: Notetaker Sessions` does not include any
     * of the server-managed fields. Returns the first offending field name, or `null` if clean.
     */
    public static FindForbiddenClientMutationField(patch: Readonly<Record<string, unknown>>): string | null {
        for (const forbidden of BROWSER_FORBIDDEN_NOTETAKER_CLIENT_FIELDS) {
            if (Object.prototype.hasOwnProperty.call(patch, forbidden)) {
                return forbidden;
            }
        }
        return null;
    }

    public async Start(input: {
        Title: string;
        NotetakerTypeCode?: string;
        TemplateId?: string | null;
        CaptureMic?: boolean;
        CaptureTabAudio?: boolean;
        DisclosureMethod: BrowserNotetakerDisclosureMethod;
        DisclosureNoticeText: string;
        DisclosurePostedAt: Date;
        BotJoin?: boolean;
    }): Promise<{ SessionId: string }> {
        if (input.BotJoin === true) {
            throw new Error('Bot-join capture is forbidden in browser Notetaker fallback.');
        }
        if (this.state !== 'idle' && this.state !== 'stopped') {
            throw new Error(`Browser Notetaker capture is already active (state: ${this.state}).`);
        }
        const notice = input.DisclosureNoticeText.trim();
        if (!input.DisclosureMethod || !notice || Number.isNaN(input.DisclosurePostedAt.getTime())) {
            throw new Error('Mandatory disclosure confirmation is required before starting browser capture.');
        }

        const tracks = await this.mediaHost.RequestTracks({
            CaptureMic: input.CaptureMic ?? true,
            CaptureTabAudio: input.CaptureTabAudio ?? false,
        });
        if (!tracks.MicAvailable && !tracks.TabAudioAvailable) {
            throw new Error('No microphone or browser tab audio track is available.');
        }

        const serverRes = await this.transport.StartServerSession({
            Title: input.Title.trim() || 'Browser Meeting Notes',
            NotetakerTypeCode: input.NotetakerTypeCode?.trim() || 'Standard',
            TemplateId: input.TemplateId ?? null,
            DisclosureMethod: input.DisclosureMethod,
            DisclosureNoticeText: notice,
            DisclosurePostedAtIso: input.DisclosurePostedAt.toISOString(),
        });

        this.sessionId = serverRes.SessionId;
        this.disclosurePostedAtMs = Date.parse(serverRes.DisclosurePostedAtIso);
        this.startedAtMs = this.nowFn().getTime();
        this.uploadedShards = 0;
        this.state = 'recording';

        try {
            await this.mediaHost.Start(async (track, bytes, recordedAt) => {
                if (!this.sessionId) return;
                const parsed = ParseRecordingShard(bytes);
                if (this.disclosurePostedAtMs != null && recordedAt.getTime() < this.disclosurePostedAtMs) {
                    throw new Error('Refused shard recorded prior to server DisclosurePostedAt.');
                }
                await this.transport.UploadShard({
                    SessionId: this.sessionId,
                    AudioChannel: track,
                    ShardIndex: parsed.ShardIndex,
                    ShardBytes: bytes,
                    RecordedAtIso: recordedAt.toISOString(),
                });
                this.uploadedShards += 1;
            });
        } catch (err) {
            this.sessionId = null;
            this.disclosurePostedAtMs = null;
            this.startedAtMs = null;
            this.uploadedShards = 0;
            this.state = 'idle';
            throw err;
        }

        return { SessionId: this.sessionId };
    }

    public async AddScratchpadAnchor(noteLine: string): Promise<void> {
        if (!this.sessionId || (this.state !== 'recording' && this.state !== 'paused')) {
            throw new Error('Cannot add scratchpad anchor without an active browser capture session.');
        }
        const trimmed = noteLine.trim();
        if (!trimmed) {
            throw new Error('Scratchpad note line cannot be empty.');
        }
        const offsetMs = this.startedAtMs != null ? Math.max(0, this.nowFn().getTime() - this.startedAtMs) : 0;
        await this.transport.AppendScratchpadAnchor({
            SessionId: this.sessionId,
            NoteLine: trimmed,
            RecordingOffsetMs: offsetMs,
        });
    }

    public async Stop(): Promise<void> {
        if (this.state === 'idle' || this.state === 'stopped') return;
        await this.mediaHost.Stop();
        this.state = 'stopped';
    }
}

import {
    IRealtimeMediaHost,
    type RealtimeCaptureKind,
    IRealtimeSessionRecorder,
} from '@memberjunction/realtime-runtime';
import {
    type DisplayCaptureOptions,
    type DisplayCaptureResult,
    GreenRoomMediaPrefs,
    type ILocalMediaController,
    LocalMediaController,
    type LocalMediaKind,
    type LocalMediaResult,
} from '@memberjunction/ai-realtime-client/media';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { RealtimeAudioRecorder } from './realtime-audio-recorder';
import { RequestBrowserShare } from './realtime-tab-capture';

/**
 * {@link LocalMediaController} wrapper that remembers and reapplies the user's preferred
 * microphone and camera via `UserInfoEngine` (shared with the Meet Green Room preference key
 * `mj.meet.greenRoom.defaults.v1`, never `localStorage`/`sessionStorage`).
 *
 * - When `Start(kind)` is called without an explicit `deviceId`, the saved device is passed as
 *   an `ideal` constraint (so an unplugged device falls back to the system default without failing
 *   or overwriting the saved choice).
 * - When an explicit `deviceId` is requested via `Start(kind, deviceId)` or `SwitchDevice`, it is
 *   persisted only after the device opens successfully (`Status === 'started'`).
 */
export class PreferredDeviceLocalMediaController extends LocalMediaController {
    constructor(private readonly prefs: GreenRoomMediaPrefs) {
        super();
    }

    public override async Start(kind: LocalMediaKind, deviceId?: string): Promise<LocalMediaResult> {
        const explicitId = normalizeDeviceId(deviceId);
        const targetId = explicitId ?? this.getSavedDeviceId(kind);
        const result = await super.Start(kind, targetId);
        if (explicitId && result.Status === 'started') {
            this.saveDeviceId(kind, explicitId);
        }
        return result;
    }

    public override async SwitchDevice(kind: LocalMediaKind, deviceId: string): Promise<LocalMediaResult> {
        const explicitId = normalizeDeviceId(deviceId);
        const result = await super.SwitchDevice(kind, deviceId);
        if (explicitId && result.Status === 'started') {
            this.saveDeviceId(kind, explicitId);
        }
        return result;
    }

    private getSavedDeviceId(kind: LocalMediaKind): string | undefined {
        const saved = this.prefs.Load();
        const raw = kind === 'microphone' ? saved.MicrophoneDeviceID : saved.CameraDeviceID;
        return normalizeDeviceId(raw);
    }

    private saveDeviceId(kind: LocalMediaKind, deviceId: string): void {
        if (this.getSavedDeviceId(kind) === deviceId) {
            return;
        }
        if (kind === 'microphone') {
            this.prefs.Save({ MicrophoneDeviceID: deviceId });
        } else {
            this.prefs.Save({ CameraDeviceID: deviceId });
        }
    }
}

function normalizeDeviceId(deviceId: string | null | undefined): string | undefined {
    const trimmed = deviceId?.trim();
    return trimmed ? trimmed : undefined;
}

/**
 * The browser's implementation of the realtime runtime's media seam.
 *
 * Everything here is the half of a realtime session that genuinely *is* platform-specific:
 * how the microphone is requested, and how captured audio becomes Opus packets. The
 * orchestration around it — mint, connect, transcripts, tools, narration, channels, shard
 * upload, teardown — lives in `@memberjunction/realtime-runtime` and is identical on every host.
 */
export class BrowserRealtimeMediaHost implements IRealtimeMediaHost {
    private readonly mediaPrefs: GreenRoomMediaPrefs;

    constructor(mediaPrefs?: GreenRoomMediaPrefs) {
        this.mediaPrefs = mediaPrefs ?? new GreenRoomMediaPrefs(() => UserInfoEngine.Instance);
    }

    public SupportsCapture(kind: RealtimeCaptureKind): boolean {
        const devices = globalThis.navigator?.mediaDevices;
        return typeof (kind === 'screen' ? devices?.getDisplayMedia : devices?.getUserMedia) === 'function';
    }

    /**
     * Requests the microphone through the standard Web API, which surfaces the browser's own
     * permission prompt. A denial rejects, and the runtime treats that as a failed session start.
     * The runtime uses {@link CreateLocalMediaController} instead when it is present, as it is here.
     */
    public async AcquireMicrophone(): Promise<MediaStream> {
        return navigator.mediaDevices.getUserMedia({ audio: true });
    }

    /**
     * The browser's camera-and-microphone controller. The runtime starts the microphone through it,
     * so a call follows a device switch, remembers preferred mic/camera devices per user, and
     * keeps going when a headset is unplugged.
     */
    public CreateLocalMediaController(): ILocalMediaController {
        return new PreferredDeviceLocalMediaController(this.mediaPrefs);
    }

    /**
     * Opens the browser's share picker for the session's screen share: a screen, window or tab, or one panel of
     * this page where the browser can narrow a capture to it.
     */
    public RequestDisplayCapture(options?: DisplayCaptureOptions): Promise<DisplayCaptureResult> {
        return RequestBrowserShare(options);
    }

    /**
     * A fresh, unstarted 48 kHz Opus recorder for this call. {@link RealtimeAudioRecorder}
     * implements the runtime's recorder contract itself (packets out, sample count back), so no
     * adapter sits in between. When the browser cannot record, the recorder disables itself on
     * Start and the runtime sees `IsRecording === false`, which it treats as "recording is off".
     */
    public CreateRecorder(): IRealtimeSessionRecorder | null {
        return new RealtimeAudioRecorder();
    }
}

import { BehaviorSubject } from 'rxjs';
import type { BaseRealtimeClient, VideoSourceState } from '@memberjunction/ai-realtime-client';
import type { IRealtimeMediaHost } from '../hosts/IRealtimeMediaHost';
import { REALTIME_CAPTURE_SOURCE_IDS, type RealtimeCaptureAdmission, type RealtimeCaptureKind, type RealtimeCaptureState } from './realtime-captures';

export type CaptureDelivery = 'off' | 'starting' | 'hidden' | 'standby' | 'waiting' | 'transmitting' | 'stalled' | 'failed';
export interface CaptureCapability {
    Offered: boolean;
    BlockedBy: 'session' | 'transport' | 'host' | 'policy' | null;
    VisibleToAgent: boolean;
    Delivery: CaptureDelivery;
    FramesSent: number;
    LastFrameAtMs: number | null;
}
export interface CaptureCapabilities {
    Camera: CaptureCapability;
    Screen: CaptureCapability;
}

/** Non-capture sources (e.g. a static chart) have no continuous frame cadence. */
export interface SessionVideoSource extends VideoSourceState {
    Delivery?: CaptureDelivery;
}

export function IsVideoTransmitting(source: SessionVideoSource): boolean {
    return source.Active && source.Enabled && (source.Delivery === 'transmitting' ||
        (source.Delivery == null && source.FramesSent > 0));
}

const idle: CaptureCapability = {
    Offered: false, BlockedBy: 'session', VisibleToAgent: false, Delivery: 'off', FramesSent: 0, LastFrameAtMs: null,
};

/** Tolerate five missed samples to avoid mistaking irregular low-rate capture for a stalled source. */
const MISSED_FRAMES = 5;
// Even fast sources get five seconds for browser scheduling jitter and the first frame.
const MIN_STALL_MS = 5000;

/** One clock per continuous source. Pausing or changing selection requires fresh evidence on resume. */
class FrameClock {
    private start: number | null = null;
    private last: number | null = null;
    private lastActivity: number | null = null;
    private timer?: ReturnType<typeof setTimeout>;

    public Read(running: boolean, accepted: boolean, rate: number, refresh: () => void, skipped = false): Pick<CaptureCapability, 'LastFrameAtMs' | 'Delivery'> {
        clearTimeout(this.timer);
        if (!running) {
            this.start = this.last = this.lastActivity = null;
            return { LastFrameAtMs: null, Delivery: 'off' };
        }
        const now = Date.now();
        this.start ??= now;
        if (accepted) {
            this.last = now;
            this.lastActivity = now;
        } else if (skipped) {
            // An unchanged frame was deliberately skipped: keep the stall watchdog alive without advancing LastFrameAtMs.
            this.lastActivity = now;
        }
        const remaining = Math.max(MIN_STALL_MS, MISSED_FRAMES * 1000 / rate) - (now - (this.lastActivity ?? this.start));
        if (remaining > 0) this.timer = setTimeout(refresh, remaining);
        return { LastFrameAtMs: this.last, Delivery: remaining <= 0 ? 'stalled' : this.last == null ? 'waiting' : 'transmitting' };
    }
}

/** Negotiated tracks reflect both the selected provider and its connected transport. */
export class SessionCaptureCapabilities {
    private readonly clocks = { camera: new FrameClock(), screen: new FrameClock() };
    public readonly State = new BehaviorSubject<CaptureCapabilities>({ Camera: idle, Screen: idle });

    constructor(
        private readonly host: IRealtimeMediaHost,
        private readonly cameraAvailable: () => boolean,
        private readonly policy: (kind: RealtimeCaptureKind) => RealtimeCaptureAdmission,
        private readonly refresh: () => void,
    ) {}

    public Evaluate(kind: RealtimeCaptureKind, client: BaseRealtimeClient | null, capture: RealtimeCaptureState,
                    source: VideoSourceState | undefined, accepted: boolean, skipped = false): CaptureCapability {
        const policy = client ? this.policy(kind) : null;
        const supported = kind === 'camera' ? this.cameraAvailable() : !!this.host.RequestDisplayCapture;
        const blocked = !client ? 'session' : !client.SupportsInboundVideo ? 'transport' :
            !supported || this.host.SupportsCapture?.(kind) === false ? 'host' : !policy?.Admitted ? 'policy' : null;
        const visible = !blocked && !!policy?.Admitted && policy.VisibleToAgent;
        const running = capture.Status === 'on' && visible && !!source?.Enabled && source.Active;
        const clock = this.clocks[kind].Read(running, accepted, client?.InboundVideoRate ?? 1, this.refresh, skipped);
        return {
            Offered: !blocked, BlockedBy: blocked, VisibleToAgent: visible,
            Delivery: capture.Status !== 'on' ? capture.Status : !visible || !source?.Enabled ? 'hidden' :
                !source.Active ? 'standby' : clock.Delivery,
            FramesSent: source?.FramesSent ?? 0, LastFrameAtMs: clock.LastFrameAtMs,
        };
    }

    public Update(client: BaseRealtimeClient | null, captures: { Camera: RealtimeCaptureState; Screen: RealtimeCaptureState },
                  sources: readonly VideoSourceState[], accepted?: RealtimeCaptureKind, skipped?: RealtimeCaptureKind): SessionVideoSource[] {
        const read = (kind: RealtimeCaptureKind, capture: RealtimeCaptureState) =>
            this.Evaluate(kind, client, capture, sources.find(s => s.SourceID === REALTIME_CAPTURE_SOURCE_IDS[kind]), accepted === kind, skipped === kind);
        const Camera = read('camera', captures.Camera);
        const Screen = read('screen', captures.Screen);
        this.State.next({ Camera, Screen });
        return sources.map(source => {
            const capability = source.SourceID === REALTIME_CAPTURE_SOURCE_IDS.camera ? Camera :
                source.SourceID === REALTIME_CAPTURE_SOURCE_IDS.screen ? Screen : null;
            return capability ? { ...source, Delivery: capability.Delivery } : source;
        });
    }
}

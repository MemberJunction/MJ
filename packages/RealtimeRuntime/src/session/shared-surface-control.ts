import { BehaviorSubject, combineLatest, type Subscription } from 'rxjs';
import type { RealtimeSessionRuntime } from './RealtimeSessionRuntime';
import { REALTIME_CAPTURE_SOURCE_IDS, type RealtimeCaptureState } from './realtime-captures';

type ControlSession = Pick<RealtimeSessionRuntime,
    'Active$' | 'Captures$' | 'VideoSources$' | 'CurrentAgentSessionId' |
    'RegisterAppClientTools' | 'UnregisterAppClientTools' | 'SendContextNote'>;

/** A host can bind only the exact surface it is currently capturing. Never fall back to the foreground window. */
export interface SharedSurfaceTarget {
    readonly Scope: 'tab' | 'window' | 'screen' | 'panel';
    readonly Label: string;
    readonly Instructions: string;
    /** Recheck native identity and permissions at dispatch time, including immediately before asynchronous input. */
    IsCurrent(): boolean;
    /** Called once per explicit grant. Never reuse target IDs or pending input across grants. */
    CreateController(signal: AbortSignal): SharedSurfaceController;
}

export interface SharedSurfaceController {
    Execute(params: Record<string, unknown>): SharedSurfaceResult | Promise<SharedSurfaceResult>;
}

export interface SharedSurfaceResult {
    Success: boolean;
    Data?: object;
    ErrorMessage?: string;
}

export interface SharedSurfaceControlHost {
    /** Listen for source/authority changes until signal aborts. Invalidate even when the stream object survives. */
    Bind(capture: RealtimeCaptureState, invalidate: () => void, signal: AbortSignal): SharedSurfaceTarget | null;
    UnavailableMessage(capture: RealtimeCaptureState): string;
}

export interface SharedSurfaceControlState {
    Available: boolean;
    Enabled: boolean;
    Message: string;
    Scope?: SharedSurfaceTarget['Scope'];
    Label?: string;
}

const CONTROL_OWNER = 'realtime.shared-surface';
const TOOL = 'ControlSharedSurface';
const OFF: SharedSurfaceControlState = { Available: false, Enabled: false, Message: '' };
const REFUSED: SharedSurfaceResult = { Success: false, ErrorMessage: 'Shared surface control is no longer available.' };

/**
 * A short-lived user grant, independent of the UI displaying it. The model has one action while
 * authorized and no action to grant itself access. Source, call or exposure changes revoke it.
 * Browser, extension and native hosts supply the proof of identity and the actual input adapter.
 */
export class RealtimeSharedSurfaceControl {
    private readonly state = new BehaviorSubject<SharedSurfaceControlState>(OFF);
    public readonly State$ = this.state.asObservable();
    private readonly subscription: Subscription;
    private capture: RealtimeCaptureState = { Status: 'off' };
    private target: SharedSurfaceTarget | null = null;
    private binding?: AbortController;
    private grant?: AbortController;
    private sessionID: string | null = null;
    private sending = false;

    constructor(private readonly session: ControlSession, private readonly host: SharedSurfaceControlHost) {
        this.subscription = combineLatest([session.Active$, session.Captures$, session.VideoSources$])
            .subscribe(([active, captures, sources]) => {
                this.sending = active && sources.some(s => s.SourceID === REALTIME_CAPTURE_SOURCE_IDS.screen && s.Active && s.Enabled);
                const screen: RealtimeCaptureState = active ? captures.Screen : { Status: 'off' };
                if (this.capture.Stream !== screen.Stream || this.capture.Status !== screen.Status ||
                    this.capture.Surface !== screen.Surface || this.capture.PanelLabel !== screen.PanelLabel ||
                    this.sessionID !== session.CurrentAgentSessionId) {
                    this.bind(screen);
                }
                this.refresh();
            });
    }

    /** The host must call this directly from an explicit user approval, never from a model tool handler. */
    public Allow(): boolean {
        const target = this.target;
        if (!target || !this.available()) {
            this.Revoke();
            return false;
        }
        if (this.grant) return true;
        const grant = new AbortController();
        const controller = target.CreateController(grant.signal);
        this.grant = grant;
        this.session.RegisterAppClientTools([{
            Name: TOOL, Description: target.Instructions, IncludeInSurfaceSnapshot: true,
            Handler: params => this.dispatch(grant, controller, params),
        }], CONTROL_OWNER);
        this.refresh();
        this.note(`The user allowed control of ${target.Label}. Use ContextTool action ${TOOL}. ${target.Instructions}`);
        return true;
    }

    public Revoke(): void {
        this.withdraw();
        this.refresh();
    }

    public Dispose(): void {
        this.subscription.unsubscribe();
        this.binding?.abort();
        this.target = null;
        this.withdraw();
        this.state.next(OFF);
        this.state.complete();
    }

    private bind(screen: RealtimeCaptureState): void {
        this.binding?.abort();
        this.withdraw();
        this.capture = screen;
        this.target = null;
        this.sessionID = this.session.CurrentAgentSessionId;
        if (screen.Status !== 'on' || !screen.Stream) return;
        const binding = new AbortController();
        this.binding = binding;
        const target = this.host.Bind(screen, () => {
            if (!binding.signal.aborted) this.Revoke();
        }, binding.signal);
        // Even a host capable of controlling the desktop cannot widen a tab or panel share.
        const scope = screen.PanelLabel != null ? 'panel' : screen.Surface;
        if (target && target.Scope === scope) this.target = target;
        else binding.abort();
    }

    private available(): boolean {
        return this.sending && this.sessionID === this.session.CurrentAgentSessionId && this.target?.IsCurrent() === true;
    }

    private refresh(): void {
        const available = this.available();
        if (!available) this.withdraw();
        const target = this.target;
        this.state.next({
            Available: available, Enabled: !!this.grant, Scope: target?.Scope, Label: target?.Label,
            Message: available ? (this.grant ? 'Agent control is on.' : 'The agent can click, type and scroll here.')
                : this.host.UnavailableMessage(this.capture),
        });
    }

    private withdraw(): void {
        const current = this.grant;
        if (!current) return;
        this.grant = undefined;
        this.session.UnregisterAppClientTools(CONTROL_OWNER);
        current.abort();
        this.note('Shared surface control ended. Do not use it again unless explicitly re-enabled.');
    }

    private async dispatch(grant: AbortController, controller: SharedSurfaceController, params: Record<string, unknown>): Promise<SharedSurfaceResult> {
        if (grant !== this.grant || grant.signal.aborted) return REFUSED;
        if (!this.available()) {
            this.Revoke();
            return REFUSED;
        }
        const result = await controller.Execute(params);
        return grant.signal.aborted ? REFUSED : result;
    }

    private note(text: string): void {
        this.session.SendContextNote(text, { StateKey: CONTROL_OWNER });
    }
}

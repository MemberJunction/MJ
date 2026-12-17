import { IsVideoTransmitting } from './capture-capabilities';
import { ParseSurfaceCommand, type SharedSurfaceCommand, type SharedSurfaceResult, type SharedSurfaceAudit } from './shared-surface-command';
export type { SharedSurfaceResult } from './shared-surface-command';
import { BehaviorSubject, Subject, combineLatest, type Subscription } from 'rxjs';
import type { RealtimeSessionRuntime } from './RealtimeSessionRuntime';
import { REALTIME_CAPTURE_SOURCE_IDS, type RealtimeCaptureState } from './realtime-captures';

type ControlSession = Pick<RealtimeSessionRuntime,
    'Active$' | 'Captures$' | 'VideoSources$' | 'CurrentAgentSessionId' |
    'RegisterAppClientTools' | 'UnregisterAppClientTools' | 'SendContextNote'> & Partial<Pick<RealtimeSessionRuntime, 'ActiveToolPolicy'>>;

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
    Execute(params: SharedSurfaceCommand): SharedSurfaceResult | Promise<SharedSurfaceResult>;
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
    private readonly audit = new Subject<SharedSurfaceAudit>();
    public readonly Audit$ = this.audit.asObservable();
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
                this.sending = active && sources.some(s => s.SourceID === REALTIME_CAPTURE_SOURCE_IDS.screen && IsVideoTransmitting(s));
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
        let controller: SharedSurfaceController;
        try {
            controller = target.CreateController(grant.signal);
        } catch {
            grant.abort();
            return false;
        }
        if (target !== this.target || !this.available()) {
            grant.abort();
            return false;
        }
        let tail: Promise<SharedSurfaceResult> | undefined;
        this.grant = grant;
        this.session.RegisterAppClientTools([{
            Name: TOOL, Description: target.Instructions, IncludeInSurfaceSnapshot: true,
            Handler: params => {
                const command = ParseSurfaceCommand(params);
                if (!command || grant.signal.aborted) {
                    this.audit.next({ Operation: command?.operation ?? 'invalid', Outcome: 'denied' });
                    return Promise.resolve(REFUSED);
                }
                const run = () => this.dispatch(grant, controller, command);
                const pending = tail ? tail.then(run, run) : run();
                tail = pending;
                return pending;
            },
        }], CONTROL_OWNER);
        this.refresh();
        this.audit.next({ Operation: 'grant', Outcome: 'success' });
        this.note(`The user allowed control of the shared ${target.Scope}. Use ContextTool action ${TOOL}. ${target.Instructions}`);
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
        this.audit.complete();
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
        try {
            return this.session.ActiveToolPolicy !== 'read-only' && this.sending && !!this.sessionID &&
                this.sessionID === this.session.CurrentAgentSessionId && this.target?.IsCurrent() === true;
        } catch {
            return false;
        }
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
        this.audit.next({ Operation: 'revoke', Outcome: 'success' });
        this.note('Shared surface control ended. Do not use it again unless explicitly re-enabled.');
    }

    private authorized(grant: AbortController): boolean {
        if (grant !== this.grant || grant.signal.aborted) return false;
        if (this.available()) return true;
        this.Revoke();
        return false;
    }

    private async dispatch(grant: AbortController, controller: SharedSurfaceController, command: SharedSurfaceCommand): Promise<SharedSurfaceResult> {
        const Operation = command.operation;
        let Outcome: SharedSurfaceAudit['Outcome'] = 'denied';
        try {
            if (!this.authorized(grant)) return REFUSED;
            const result = await controller.Execute(command);
            if (!this.authorized(grant)) return REFUSED;
            Outcome = result.Success ? 'success' : 'failed';
            if (!result.Success) return { Success: false, ErrorMessage: 'Cannot perform that action. Inspect again.' };
            if (Operation !== 'inspect' || !result.Data) return { Success: true };
            const { Controls, Total, NextOffset } = result.Data;
            return { Success: true, Data: { Controls: Controls.map(({ target, role, label }) => ({ target, role, label })), Total, NextOffset } };
        } catch {
            Outcome = 'failed';
            return { Success: false, ErrorMessage: 'Shared surface action failed.' };
        } finally {
            this.audit.next({ Operation, Outcome });
        }
    }

    private note(text: string): void {
        this.session.SendContextNote(text, { StateKey: CONTROL_OWNER });
    }
}

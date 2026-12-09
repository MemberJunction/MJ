import {
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    EventEmitter,
    Input,
    OnDestroy,
    OnInit,
    Optional,
    Output,
} from '@angular/core';
import { Subscription } from 'rxjs';
import {
    FormatNotetakerRecordingElapsed,
    NotetakerActiveRecordingSnapshot,
    NotetakerActiveSessionService,
} from '@memberjunction/ng-base-application';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';

/** Interval (ms) for updating the global Explorer recording pill elapsed clock. */
const PILL_ELAPSED_TICK_MS = 1000;

/**
 * Compact pulsing recording indicator shown in MJ Explorer's global top header whenever a
 * Notetaker session is actively recording and the user is viewing another tab or application.
 *
 * Clicking the pill jumps straight back to the active Notetaker Studio tab in 1 click.
 */
@Component({
    standalone: true,
    selector: 'mj-notetaker-recording-pill',
    imports: [MJButtonDirective],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
        @if (ShowPill) {
            <span class="notetaker-recording-pill-host">
                <button
                    mjButton
                    type="button"
                    variant="outline"
                    size="sm"
                    [title]="TooltipText"
                    [attr.aria-label]="AriaLabel"
                    (click)="JumpRequested.emit()">
                    <span class="notetaker-recording-pill__dot" aria-hidden="true"></span>
                    <span class="notetaker-recording-pill__label">Recording {{ ElapsedLabel }}</span>
                    <span class="notetaker-recording-pill__sep" aria-hidden="true">·</span>
                    <span class="notetaker-recording-pill__app">Notetaker</span>
                </button>
            </span>
        }
    `,
    styles: [`
        .notetaker-recording-pill-host {
            display: inline-flex;
            align-items: center;
            flex-shrink: 0;
        }
        .notetaker-recording-pill-host > button {
            border-color: var(--mj-status-error-border);
            background: var(--mj-status-error-bg);
            color: var(--mj-status-error-text);
            gap: 6px;
        }
        .notetaker-recording-pill-host > button:hover {
            background: color-mix(in srgb, var(--mj-status-error) 16%, var(--mj-bg-surface));
            border-color: var(--mj-status-error);
        }
        .notetaker-recording-pill__dot {
            width: 8px;
            height: 8px;
            border-radius: 50%;
            flex-shrink: 0;
            background: var(--mj-status-error);
            box-shadow: 0 0 0 0 color-mix(in srgb, var(--mj-status-error) 50%, transparent);
            animation: notetaker-pill-pulse 1.5s ease-in-out infinite;
        }
        @keyframes notetaker-pill-pulse {
            0%, 100% {
                opacity: 1;
                box-shadow: 0 0 0 0 color-mix(in srgb, var(--mj-status-error) 50%, transparent);
            }
            50% {
                opacity: 0.6;
                box-shadow: 0 0 0 5px color-mix(in srgb, var(--mj-status-error) 0%, transparent);
            }
        }
        .notetaker-recording-pill__label {
            font-variant-numeric: tabular-nums;
            font-weight: 600;
            white-space: nowrap;
        }
        .notetaker-recording-pill__sep,
        .notetaker-recording-pill__app {
            opacity: 0.85;
            white-space: nowrap;
        }
        @media (max-width: 768px) {
            .notetaker-recording-pill__sep,
            .notetaker-recording-pill__app {
                display: none;
            }
        }
    `],
})
export class NotetakerRecordingPillComponent implements OnInit, OnDestroy {
    private readonly subs = new Subscription();
    private tickTimer: ReturnType<typeof setInterval> | null = null;
    private snapshot: NotetakerActiveRecordingSnapshot = {
        IsRecording: false,
        SessionID: null,
        Title: null,
        StartedAtMs: null,
    };

    constructor(
        @Optional() private readonly cdr?: ChangeDetectorRef,
        @Optional() private readonly activeSession?: NotetakerActiveSessionService,
    ) {}

    /** True while the user is already viewing the Notetaker Studio tab (hides the redundant pill). */
    @Input() public Hidden = false;

    /** Fired when the user clicks the pulsing pill to return immediately to Notetaker Studio. */
    @Output() public JumpRequested = new EventEmitter<void>();

    public ElapsedLabel = '00:00';

    public get ShowPill(): boolean {
        return !this.Hidden && this.snapshot.IsRecording;
    }

    public get TooltipText(): string {
        const title = this.snapshot.Title?.trim();
        return title
            ? `Notetaker recording in progress: ${title} (${this.ElapsedLabel}). Click to return to Notetaker.`
            : `Notetaker recording in progress (${this.ElapsedLabel}). Click to return to Notetaker.`;
    }

    public get AriaLabel(): string {
        return `Recording ${this.ElapsedLabel} in Notetaker. Return to Notetaker.`;
    }

    public ngOnInit(): void {
        if (!this.activeSession) {
            return;
        }
        this.subs.add(
            this.activeSession.State$.subscribe((state) => {
                this.snapshot = state;
                this.syncTimer();
                this.cdr?.markForCheck();
            }),
        );
    }

    public ngOnDestroy(): void {
        this.stopTimer();
        this.subs.unsubscribe();
    }

    private syncTimer(): void {
        if (!this.snapshot.IsRecording) {
            this.stopTimer();
            this.ElapsedLabel = '00:00';
            return;
        }
        this.ElapsedLabel = FormatNotetakerRecordingElapsed(this.snapshot.StartedAtMs);
        if (this.tickTimer === null) {
            this.tickTimer = setInterval(() => {
                this.ElapsedLabel = FormatNotetakerRecordingElapsed(this.snapshot.StartedAtMs);
                this.cdr?.markForCheck();
            }, PILL_ELAPSED_TICK_MS);
        }
    }

    private stopTimer(): void {
        if (this.tickTimer !== null) {
            clearInterval(this.tickTimer);
            this.tickTimer = null;
        }
    }
}

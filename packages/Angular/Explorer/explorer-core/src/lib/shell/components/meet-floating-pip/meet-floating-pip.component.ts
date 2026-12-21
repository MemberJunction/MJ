import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ElementRef,
  EventEmitter,
  Input,
  OnDestroy,
  OnInit,
  Output,
  ViewChild,
  inject,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import type { Subscription } from 'rxjs';
import {
  FormatMeetCallElapsed,
  MeetActiveSessionService,
  type MeetActiveSessionSnapshot,
} from '@memberjunction/ng-base-application';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';

/** Subset of the W3C Document Picture-in-Picture API typed explicitly without `any`. */
interface DocumentPictureInPictureApi {
  requestWindow(options?: { width?: number; height?: number }): Promise<Window>;
}

/** Browser `window` augmented with optional `documentPictureInPicture`. */
interface WindowWithDocumentPip extends Window {
  documentPictureInPicture?: DocumentPictureInPictureApi;
}

const PIP_TIMER_INTERVAL_MS = 1000; // 1-second tick for live MM:SS call duration display
const DOC_PIP_DEFAULT_WIDTH = 340; // Compact floating window width matching Explorer PiP proportions
const DOC_PIP_DEFAULT_HEIGHT = 220; // Compact floating window height accommodating controls and video preview

/**
 * Floating Explorer-wide Picture-in-Picture mini-controller for an active MJ Meet LiveKit call.
 * Stays visible across tab and application navigation (hidden while the Meet call tab itself is active)
 * and optionally pops out via the W3C `documentPictureInPicture` API when supported by the browser.
 */
@Component({
  selector: 'mj-meet-floating-pip',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CommonModule, MJButtonDirective],
  template: `
    @if (Session && !Hidden) {
      @if (Session.PreviewVideoStream) {
        <!-- Video mode: a compact preview card with Mic, Cam, Return and Leave. -->
        <aside
          class="mj-meet-pip mj-meet-pip--video"
          role="region"
          aria-label="Active meeting picture-in-picture"
          data-testid="mj-meet-floating-pip"
          data-mode="video"
        >
          <div class="mj-meet-pip__stage">
            <video #pipVideo class="mj-meet-pip__video" autoplay playsinline muted data-testid="mj-meet-pip-video"></video>
            <div class="mj-meet-pip__overlay">
              <span class="mj-meet-pip__live-dot" aria-hidden="true"></span>
              <span class="mj-meet-pip__title" data-testid="mj-meet-pip-title">{{ Session.Title }}</span>
              <span class="mj-meet-pip__elapsed" data-testid="mj-meet-pip-elapsed">{{ ElapsedLabel }}</span>
            </div>
            @if (Session.ActiveSpeakerName) {
              <div class="mj-meet-pip__speaker-pill" data-testid="mj-meet-pip-speaker">
                <i class="fa-solid fa-volume-high" aria-hidden="true"></i>
                <span>{{ Session.ActiveSpeakerName }}</span>
              </div>
            }
          </div>
          <div class="mj-meet-pip__actions">
            <ng-container *ngTemplateOutlet="micButton"></ng-container>
            <button
              type="button"
              mjButton
              [Variant]="Session.CameraEnabled ? 'secondary' : 'outline'"
              Size="sm"
              data-testid="mj-meet-pip-cam"
              [AriaLabel]="Session.CameraEnabled ? 'Turn off camera' : 'Turn on camera'"
              (click)="OnToggleCamera()"
            >
              <i [class]="Session.CameraEnabled ? 'fa-solid fa-video' : 'fa-solid fa-video-slash'" aria-hidden="true"></i>
            </button>
            <span class="mj-meet-pip__spacer"></span>
            <ng-container *ngTemplateOutlet="popoutButton"></ng-container>
            <ng-container *ngTemplateOutlet="returnButton"></ng-container>
            <ng-container *ngTemplateOutlet="leaveButton"></ng-container>
          </div>
        </aside>
      } @else {
        <!-- Audio-first mode: one sleek pill (live dot, title, timer, status, Mic, Return, Leave) — no blank stage box. -->
        <aside
          class="mj-meet-pip mj-meet-pip--pill"
          role="region"
          aria-label="Active meeting picture-in-picture"
          data-testid="mj-meet-floating-pip"
          data-mode="pill"
        >
          <span class="mj-meet-pip__live-dot" aria-hidden="true"></span>
          <div class="mj-meet-pip__titles">
            <span class="mj-meet-pip__title" data-testid="mj-meet-pip-title">{{ Session.Title }}</span>
            <span class="mj-meet-pip__meta" data-testid="mj-meet-pip-meta">
              <span data-testid="mj-meet-pip-elapsed">{{ ElapsedLabel }}</span> · <span data-testid="mj-meet-pip-status">{{ StatusLine }}</span>
            </span>
          </div>
          <ng-container *ngTemplateOutlet="micButton"></ng-container>
          <ng-container *ngTemplateOutlet="popoutButton"></ng-container>
          <ng-container *ngTemplateOutlet="returnButton"></ng-container>
          <ng-container *ngTemplateOutlet="leaveButton"></ng-container>
        </aside>
      }

      <ng-template #micButton>
        <button
          type="button"
          mjButton
          [Variant]="Session.MicrophoneEnabled ? 'secondary' : 'danger'"
          Size="sm"
          data-testid="mj-meet-pip-mic"
          [AriaLabel]="Session.MicrophoneEnabled ? 'Mute microphone' : 'Unmute microphone'"
          (click)="OnToggleMicrophone()"
        >
          <i [class]="Session.MicrophoneEnabled ? 'fa-solid fa-microphone' : 'fa-solid fa-microphone-slash'" aria-hidden="true"></i>
        </button>
      </ng-template>
      <ng-template #popoutButton>
        @if (SupportsDocumentPip) {
          <button
            type="button"
            mjButton
            Variant="icon"
            Size="sm"
            data-testid="mj-meet-pip-popout"
            [AriaLabel]="Session.DocumentPipOpen ? 'Close browser pop-out' : 'Pop out meeting window'"
            [title]="Session.DocumentPipOpen ? 'Close browser pop-out' : 'Pop out browser PiP'"
            (click)="OnToggleDocumentPip()"
          >
            <i [class]="Session.DocumentPipOpen ? 'fa-solid fa-compress' : 'fa-solid fa-up-right-from-square'" aria-hidden="true"></i>
          </button>
        }
      </ng-template>
      <ng-template #returnButton>
        <button type="button" mjButton Variant="primary" Size="sm" data-testid="mj-meet-pip-return" (click)="OnReturn()">
          <span>Return</span>
        </button>
      </ng-template>
      <ng-template #leaveButton>
        <button type="button" mjButton Variant="danger" Size="sm" data-testid="mj-meet-pip-leave" AriaLabel="Leave meeting" (click)="OnLeave()">
          <i class="fa-solid fa-phone-slash" aria-hidden="true"></i>
        </button>
      </ng-template>
    }
  `,
  styles: [
    `
      .mj-meet-pip {
        position: fixed;
        right: calc(var(--mj-space-5) + 68px);
        bottom: var(--mj-space-5);
        z-index: 1050;
        background: var(--mj-bg-surface-elevated, var(--mj-bg-surface));
        border: 1px solid color-mix(in srgb, var(--mj-brand-primary) 45%, var(--mj-border-default));
        box-shadow: var(--mj-shadow-lg);
        color: var(--mj-text-primary);
      }
      @media (max-width: 640px) {
        .mj-meet-pip {
          right: var(--mj-space-4);
          bottom: calc(var(--mj-space-5) + 64px);
        }
      }
      .mj-meet-pip--pill {
        display: flex;
        align-items: center;
        gap: var(--mj-space-2);
        max-width: min(440px, calc(100vw - 2 * var(--mj-space-5)));
        padding: var(--mj-space-2) var(--mj-space-2) var(--mj-space-2) var(--mj-space-3);
        border-radius: var(--mj-radius-full);
      }
      .mj-meet-pip--video {
        width: 300px;
        display: flex;
        flex-direction: column;
        gap: var(--mj-space-2);
        padding: var(--mj-space-2);
        border-radius: var(--mj-radius-lg);
      }
      .mj-meet-pip__live-dot {
        width: 8px;
        height: 8px;
        border-radius: var(--mj-radius-full);
        background: var(--mj-status-success);
        flex-shrink: 0;
      }
      .mj-meet-pip__titles {
        flex: 1 1 auto;
        min-width: 0;
        display: flex;
        flex-direction: column;
        line-height: 1.25;
      }
      .mj-meet-pip__title {
        font-size: var(--mj-text-sm);
        font-weight: var(--mj-font-semibold);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        min-width: 0;
      }
      .mj-meet-pip__meta {
        font-size: var(--mj-text-xs);
        color: var(--mj-text-muted);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .mj-meet-pip__stage {
        position: relative;
        aspect-ratio: 16 / 9;
        border-radius: var(--mj-radius-md);
        overflow: hidden;
        background: var(--mj-bg-surface-sunken);
      }
      .mj-meet-pip__video {
        width: 100%;
        height: 100%;
        object-fit: cover;
        display: block;
      }
      .mj-meet-pip__overlay {
        position: absolute;
        left: var(--mj-space-2);
        right: var(--mj-space-2);
        top: var(--mj-space-2);
        display: flex;
        align-items: center;
        gap: var(--mj-space-2);
        padding: 2px var(--mj-space-2);
        border-radius: var(--mj-radius-full);
        background: color-mix(in srgb, var(--mj-bg-surface) 85%, transparent);
        font-size: var(--mj-text-xs);
      }
      .mj-meet-pip__overlay .mj-meet-pip__title {
        flex: 1 1 auto;
        font-size: var(--mj-text-xs);
      }
      .mj-meet-pip__elapsed {
        color: var(--mj-text-muted);
        font-variant-numeric: tabular-nums;
      }
      .mj-meet-pip__speaker-pill {
        position: absolute;
        left: var(--mj-space-2);
        bottom: var(--mj-space-2);
        display: inline-flex;
        align-items: center;
        gap: var(--mj-space-1);
        padding: 2px var(--mj-space-2);
        border-radius: var(--mj-radius-full);
        background: var(--mj-bg-surface);
        color: var(--mj-text-primary);
        border: 1px solid var(--mj-border-subtle);
        font-size: var(--mj-text-xs);
      }
      .mj-meet-pip__actions {
        display: flex;
        align-items: center;
        gap: var(--mj-space-2);
      }
      .mj-meet-pip__spacer {
        flex: 1 1 auto;
      }
    `,
  ],
})
export class MeetFloatingPipComponent implements OnInit, OnDestroy {
  private readonly meetSession = inject(MeetActiveSessionService, { optional: true });
  private readonly cdr = inject(ChangeDetectorRef);

  @ViewChild('pipVideo')
  private set pipVideoRef(el: ElementRef<HTMLVideoElement> | undefined) {
    this.videoEl = el?.nativeElement ?? null;
    this.syncVideoElementStream();
  }

  private videoEl: HTMLVideoElement | null = null;
  private sub: Subscription | null = null;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private docPipWindow: Window | null = null;
  private readonly onDocPipPageHide = (): void => {
    this.docPipWindow = null;
    this.meetSession?.SetDocumentPipOpen(false);
    this.cdr.markForCheck();
  };

  /** Hide the overlay while the user is already viewing the live Meet tab. */
  @Input() public Hidden = false;

  /** Fires when the user clicks "Return" to jump back to the active Meet tab. */
  @Output() public ReturnRequested = new EventEmitter<void>();

  /** Latest active Meet session snapshot, or `null` when idle. */
  public Session: MeetActiveSessionSnapshot | null = null;
  /** Formatted elapsed call time (`MM:SS` or `H:MM:SS`). */
  public ElapsedLabel = '00:00';

  /**
   * The compact PiP's status line: the AI agent's live status when there is one, else who is speaking, else how many
   * people are in the call.
   */
  public get StatusLine(): string {
    const session = this.Session;
    if (!session) {
      return '';
    }
    const aiStatus = session.AiAgentStatus?.trim();
    if (aiStatus) {
      return aiStatus;
    }
    if (session.ActiveSpeakerName) {
      return `${session.ActiveSpeakerName} speaking`;
    }
    return `${session.ParticipantCount} in call`;
  }

  /** True when the current browser exposes the Document Picture-in-Picture API. */
  public get SupportsDocumentPip(): boolean {
    if (typeof window === 'undefined') {
      return false;
    }
    const pip = (window as WindowWithDocumentPip).documentPictureInPicture;
    return Boolean(pip && typeof pip.requestWindow === 'function');
  }

  public ngOnInit(): void {
    if (!this.meetSession) {
      return;
    }
    this.sub = this.meetSession.State$.subscribe((snapshot) => {
      this.Session = snapshot;
      this.refreshElapsed();
      if (snapshot) {
        this.ensureTimerRunning();
        this.syncDocumentPipContent();
      } else {
        this.stopTimer();
        this.closeDocumentPipWindow();
      }
      this.syncVideoElementStream();
      this.cdr.markForCheck();
    });
  }

  public ngOnDestroy(): void {
    this.sub?.unsubscribe();
    this.sub = null;
    this.stopTimer();
    this.closeDocumentPipWindow();
  }

  /** Toggles local microphone mute state through {@link MeetActiveSessionService}. */
  public OnToggleMicrophone(): void {
    void this.meetSession?.ToggleMicrophone();
  }

  /** Toggles local camera enabled state through {@link MeetActiveSessionService}. */
  public OnToggleCamera(): void {
    void this.meetSession?.ToggleCamera();
  }

  /** Requests focus back to the Explorer Meet call tab. */
  public OnReturn(): void {
    this.ReturnRequested.emit();
  }

  /** Leaves the active LiveKit room cleanly via {@link MeetActiveSessionService}. */
  public OnLeave(): void {
    this.closeDocumentPipWindow();
    void this.meetSession?.LeaveCall();
  }

  /** Opens or closes a standalone browser `documentPictureInPicture` popout window. */
  public async OnToggleDocumentPip(): Promise<boolean> {
    if (this.docPipWindow && !this.docPipWindow.closed) {
      this.closeDocumentPipWindow();
      return false;
    }
    if (typeof window === 'undefined' || !this.Session) {
      return false;
    }
    const api = (window as WindowWithDocumentPip).documentPictureInPicture;
    if (!api || typeof api.requestWindow !== 'function') {
      return false;
    }
    try {
      const pipWin = await api.requestWindow({
        width: DOC_PIP_DEFAULT_WIDTH,
        height: DOC_PIP_DEFAULT_HEIGHT,
      });
      this.docPipWindow = pipWin;
      pipWin.addEventListener('pagehide', this.onDocPipPageHide);
      this.meetSession?.SetDocumentPipOpen(true);
      this.syncDocumentPipContent();
      this.cdr.markForCheck();
      return true;
    } catch {
      return false;
    }
  }

  private ensureTimerRunning(): void {
    if (this.tickTimer !== null) {
      return;
    }
    this.tickTimer = setInterval(() => {
      this.refreshElapsed();
      this.cdr.markForCheck();
    }, PIP_TIMER_INTERVAL_MS);
  }

  private stopTimer(): void {
    if (this.tickTimer !== null) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
  }

  private refreshElapsed(): void {
    if (!this.Session) {
      this.ElapsedLabel = '00:00';
      return;
    }
    const seconds = Math.max(0, Math.floor((Date.now() - this.Session.StartedAt) / 1000));
    this.ElapsedLabel = FormatMeetCallElapsed(seconds);
  }

  private syncVideoElementStream(): void {
    if (!this.videoEl) {
      return;
    }
    const nextStream = this.Session?.PreviewVideoStream ?? null;
    if (this.videoEl.srcObject !== nextStream) {
      this.videoEl.srcObject = nextStream;
    }
  }

  private syncDocumentPipContent(): void {
    const pipWin = this.docPipWindow;
    const session = this.Session;
    if (!pipWin || pipWin.closed || !session) {
      return;
    }
    const doc = pipWin.document;
    doc.title = session.Title;
    const container = doc.body;
    container.replaceChildren();
    const wrapper = doc.createElement('div');
    wrapper.setAttribute('data-testid', 'mj-meet-doc-pip');
    wrapper.style.fontFamily = 'system-ui, sans-serif';
    wrapper.style.padding = '12px';

    const heading = doc.createElement('div');
    heading.textContent = session.Title;
    heading.style.fontWeight = '600';
    wrapper.appendChild(heading);

    const status = doc.createElement('div');
    status.textContent = `${this.ElapsedLabel} · ${this.StatusLine}`;
    status.style.fontSize = '12px';
    status.style.margin = '4px 0 10px';
    wrapper.appendChild(status);

    const returnBtn = doc.createElement('button');
    returnBtn.type = 'button';
    returnBtn.textContent = 'Return to Call';
    returnBtn.onclick = () => this.OnReturn();
    wrapper.appendChild(returnBtn);

    container.appendChild(wrapper);
  }

  private closeDocumentPipWindow(): void {
    const win = this.docPipWindow;
    if (!win) {
      return;
    }
    this.docPipWindow = null;
    win.removeEventListener('pagehide', this.onDocPipPageHide);
    try {
      if (!win.closed) {
        win.close();
      }
    } catch {
      // Ignore already-closed window cleanup errors.
    }
    this.meetSession?.SetDocumentPipOpen(false);
  }
}

import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output } from '@angular/core';
import type { LiveKitCaptionSegment } from '@memberjunction/livekit-room-core';
import { MJButtonDirective, MJEmptyStateComponent } from '@memberjunction/ng-ui-components';

/**
 * Displays live server-generated `lk.transcription` captions (`LiveKitRoomController.Captions$`),
 * opt-in scribe activation/stop controls, and linked `MJ: Transcripts` / WebVTT sidecar status.
 */
@Component({
  selector: 'mj-livekit-captions-panel',
  standalone: true,
  imports: [MJButtonDirective, MJEmptyStateComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="lk-captions" aria-label="Live Captions" data-testid="captions-panel">
      <header class="lk-captions__head">
        <span class="lk-captions__title">
          <i class="fa-solid fa-closed-captioning" aria-hidden="true"></i>
          Live Captions
          @if (Enabled) {
            <span class="lk-captions__live-badge" data-testid="captions-live-badge">LIVE</span>
          }
        </span>
        <div class="lk-captions__actions">
          <button
            type="button"
            mjButton
            Size="sm"
            [Variant]="Enabled ? 'danger' : 'primary'"
            data-testid="toggle-captions-scribe"
            [disabled]="IsFinalizing"
            (click)="ToggleCaptions.emit(!Enabled)"
          >
            {{ Enabled ? 'Stop Captions' : 'Start Captions' }}
          </button>
          <button
            type="button"
            class="lk-captions__close"
            aria-label="Close captions panel"
            title="Close captions"
            (click)="Close.emit()"
          >
            <i class="fa-solid fa-xmark" aria-hidden="true"></i>
          </button>
        </div>
      </header>

      @if (TranscriptID || CaptionsFileID) {
        <div class="lk-captions__meta" data-testid="captions-persistence-meta">
          @if (TranscriptID) {
            <span>Transcript linked</span>
          }
          @if (CaptionsFileID) {
            <span class="lk-captions__vtt-badge" data-testid="captions-webvtt-badge">WebVTT saved</span>
          }
        </div>
      }

      <div class="lk-captions__log" role="log" aria-live="polite" data-testid="live-captions-log">
        @for (seg of Captions; track seg.SegmentId) {
          <div class="lk-captions__cue" [class.lk-captions__cue--interim]="!seg.IsFinal" data-testid="caption-cue">
            <span class="lk-captions__speaker">{{ seg.SpeakerName || seg.SpeakerIdentity || 'Speaker' }}:</span>
            <span class="lk-captions__text">{{ seg.Text }}</span>
          </div>
        } @empty {
          <mj-empty-state
            class="lk-captions__empty"
            Size="compact"
            Icon="fa-solid fa-closed-captioning"
            [Title]="Enabled ? 'Listening for speech…' : 'Enable Live Captions to start server STT transcription.'"
          />
        }
      </div>
    </section>
  `,
  styles: [
    `
      :host {
        display: block;
        width: 100%;
      }
      .lk-captions {
        display: flex;
        flex-direction: column;
        background: var(--mj-bg-surface);
        border: 1px solid var(--mj-border-default);
        border-radius: 10px;
        overflow: hidden;
      }
      .lk-captions__head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 8px 12px;
        border-bottom: 1px solid var(--mj-border-subtle);
        color: var(--mj-text-primary);
        font-weight: 600;
        font-size: 0.85rem;
      }
      .lk-captions__title {
        display: inline-flex;
        align-items: center;
        gap: 6px;
      }
      .lk-captions__live-badge {
        padding: 1px 6px;
        border-radius: 999px;
        font-size: 0.68rem;
        font-weight: 700;
        background: var(--mj-status-error);
        color: var(--mj-status-on-error);
      }
      .lk-captions__actions {
        display: inline-flex;
        align-items: center;
        gap: 6px;
      }
      .lk-captions__close {
        border: none;
        background: transparent;
        cursor: pointer;
        color: var(--mj-text-muted);
      }
      .lk-captions__meta {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 4px 12px;
        font-size: 0.72rem;
        color: var(--mj-text-muted);
        background: var(--mj-bg-surface-card);
        border-bottom: 1px solid var(--mj-border-subtle);
      }
      .lk-captions__vtt-badge {
        padding: 1px 6px;
        border-radius: 4px;
        background: var(--mj-brand-primary);
        color: var(--mj-brand-on-primary);
      }
      .lk-captions__log {
        max-height: 150px;
        overflow-y: auto;
        padding: 8px 12px;
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .lk-captions__cue {
        font-size: 0.85rem;
        line-height: 1.35;
        color: var(--mj-text-primary);
      }
      .lk-captions__cue--interim {
        color: var(--mj-text-muted);
        font-style: italic;
      }
      .lk-captions__speaker {
        font-weight: 600;
        margin-right: 6px;
      }
    `,
  ],
})
export class LiveKitCaptionsPanelComponent {
  /** Chronological list of received live caption segments (`LiveKitRoomController.Captions$`). */
  @Input() public Captions: LiveKitCaptionSegment[] = [];
  /** Whether the server-side STT scribe is currently opted in / active. */
  @Input() public Enabled = false;
  /** True while stopping/finalizing the WebVTT sidecar. */
  @Input() public IsFinalizing = false;
  /** Linked `MJ: Transcripts` primary key when active or saved. */
  @Input() public TranscriptID: string | null = null;
  /** Linked `MJ: Files` WebVTT sidecar ID once persisted (`Meeting.CaptionsFileID`). */
  @Input() public CaptionsFileID: string | null = null;

  /** Emits when the user toggles server-backed live captions on/off. */
  @Output() public ToggleCaptions = new EventEmitter<boolean>();
  /** Emits when closing the captions panel. */
  @Output() public Close = new EventEmitter<void>();
}

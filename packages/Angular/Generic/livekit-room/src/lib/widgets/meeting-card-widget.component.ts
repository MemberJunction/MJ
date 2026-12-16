import { CommonModule } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  EventEmitter,
  Input,
  Output,
} from '@angular/core';
import {
  BuildMeetingIcs,
  type MeetingEmbedCardViewModel,
} from '@memberjunction/livekit-room-core';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import {
  AfterCopyGuestLinkEventArgs,
  AfterDownloadMeetingIcsEventArgs,
  AfterJoinMeetingEventArgs,
  AfterOpenReplayEventArgs,
  BeforeCopyGuestLinkEventArgs,
  BeforeDownloadMeetingIcsEventArgs,
  BeforeJoinMeetingEventArgs,
  BeforeOpenReplayEventArgs,
} from './meeting-widget-events';

/**
 * Pure L1 presentational Angular meeting card widget rendering a {@link MeetingEmbedCardViewModel}.
 *
 * Displays live status badge, meeting title, schedule/countdown, host, security pills,
 * one-tap `tel:+1...,,PIN#` dial-in pill, an honest artifact-readiness badge, and cancelable action CTAs
 * (Start/Join, Copy Guest Link, Download `.ics`, Open Replay). `Open Replay` shows only when playable media exists
 * (`CanOpenReplay`); a meeting that left only notes / a summary / a transcript / a whiteboard shows `View Recap`
 * instead, which raises the same `BeforeOpenReplay` / `AfterOpenReplay` events. Zero MJ Core or Router dependencies.
 */
@Component({
  selector: 'mj-meeting-card-widget',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CommonModule, MJButtonDirective],
  template: `
    @if (ViewModel; as vm) {
      <article
        class="mj-mcw"
        [class.mj-mcw--compact]="Compact"
        [class.mj-mcw--live]="vm.State === 'Live'"
        data-testid="meeting-card-widget">
        <header class="mj-mcw__header">
          <span
            class="mj-mcw__badge"
            [class.mj-mcw__badge--success]="vm.StatusBadgeTone === 'success'"
            [class.mj-mcw__badge--warning]="vm.StatusBadgeTone === 'warning'"
            [class.mj-mcw__badge--info]="vm.StatusBadgeTone === 'info'"
            [class.mj-mcw__badge--error]="vm.StatusBadgeTone === 'error'"
            [class.mj-mcw__badge--neutral]="vm.StatusBadgeTone === 'neutral'"
            data-testid="meeting-card-status-badge">
            @if (vm.State === 'Live') {
              <span class="mj-mcw__live-dot"></span>
            }
            {{ vm.StatusBadgeLabel }}
          </span>

          @if (vm.CountdownLabel) {
            <span class="mj-mcw__countdown" data-testid="meeting-card-countdown">
              {{ vm.CountdownLabel }}
            </span>
          }

          @if (vm.ArtifactBadgeLabel) {
            <!-- Honest artifact readiness: what the meeting actually left behind (video, notes only, processing, nothing). -->
            <span
              class="mj-mcw__artifact"
              [class.mj-mcw__artifact--video]="vm.ArtifactBadgeKind === 'video_recap' || vm.ArtifactBadgeKind === 'audio_recap'"
              [class.mj-mcw__artifact--notes]="vm.ArtifactBadgeKind === 'notes_only'"
              [class.mj-mcw__artifact--processing]="vm.ArtifactBadgeKind === 'processing'"
              [attr.data-kind]="vm.ArtifactBadgeKind"
              data-testid="meeting-card-artifact-badge">
              <i class="fa-solid {{ ArtifactBadgeIcon(vm) }}" aria-hidden="true"></i>
              {{ vm.ArtifactBadgeLabel }}
            </span>
          }
        </header>

        <h4 class="mj-mcw__title" data-testid="meeting-card-title">{{ vm.Title }}</h4>

        <div class="mj-mcw__meta">
          <div class="mj-mcw__meta-item" data-testid="meeting-card-schedule">
            <i class="fa-solid fa-clock"></i>
            <span>{{ vm.ScheduleLabel }}</span>
          </div>

          @if (vm.HostName) {
            <div class="mj-mcw__meta-item" data-testid="meeting-card-host">
              <i class="fa-solid fa-user"></i>
              <span>Host: {{ vm.HostName }}</span>
            </div>
          }

          @if (vm.ParticipantCount !== null) {
            <div class="mj-mcw__meta-item">
              <i class="fa-solid fa-users"></i>
              <span>{{ vm.ParticipantCount }} participant{{ vm.ParticipantCount === 1 ? '' : 's' }}</span>
            </div>
          }
        </div>

        @if (vm.WaitingRoomEnabled || vm.HasPasscode || vm.IsRecording || vm.DialInTelUri) {
          <div class="mj-mcw__pills">
            @if (vm.DialInTelUri && vm.DialInDisplay) {
              <a
                class="mj-mcw__dialin-pill"
                [href]="vm.DialInTelUri"
                data-testid="meeting-card-dialin-pill">
                <i class="fa-solid fa-phone"></i>
                <span>{{ vm.DialInDisplay }}</span>
              </a>
            }
            @if (vm.WaitingRoomEnabled) {
              <span class="mj-mcw__pill">
                <i class="fa-solid fa-door-closed"></i> Waiting Room
              </span>
            }
            @if (vm.HasPasscode) {
              <span class="mj-mcw__pill">
                <i class="fa-solid fa-key"></i> Passcode
              </span>
            }
            @if (vm.IsRecording) {
              <span class="mj-mcw__pill mj-mcw__pill--recording">
                <i class="fa-solid fa-record-vinyl"></i> Recording
              </span>
            }
          </div>
        }

        <footer class="mj-mcw__actions">
          @if (vm.CanJoin) {
            <button
              mjButton
              type="button"
              [Variant]="vm.State === 'Live' ? 'success' : 'primary'"
              Size="sm"
              data-testid="meeting-card-join-btn"
              [disabled]="Busy"
              (click)="OnJoinClicked(vm)">
              <i class="fa-solid fa-video"></i>
              {{ vm.PrimaryActionLabel }}
            </button>
          }

          @if (vm.CanOpenReplay) {
            <button
              mjButton
              type="button"
              Variant="primary"
              Size="sm"
              data-testid="meeting-card-replay-btn"
              [disabled]="Busy"
              (click)="OnOpenReplayClicked(vm)">
              <i class="fa-solid fa-circle-play"></i>
              Open Replay
            </button>
          } @else if (vm.CanOpenRecap) {
            <!-- No playable recording, but notes / summary / transcript / whiteboard exist: open the recap instead.
                 Reuses the Open Replay event contract so one host handler opens either view. -->
            <button
              mjButton
              type="button"
              Variant="primary"
              Size="sm"
              data-testid="meeting-card-recap-btn"
              [disabled]="Busy"
              (click)="OnOpenReplayClicked(vm)">
              <i class="fa-solid fa-file-lines"></i>
              View Recap
            </button>
          }

          @if (vm.CanCopyGuestLink && vm.JoinUrl) {
            <button
              mjButton
              type="button"
              Variant="outline"
              Size="sm"
              data-testid="meeting-card-copy-link-btn"
              [disabled]="Busy"
              (click)="OnCopyLinkClicked(vm)">
              <i class="fa-solid fa-link"></i>
              Copy Guest Link
            </button>
          }

          @if (vm.CanDownloadIcs) {
            <button
              mjButton
              type="button"
              Variant="outline"
              Size="sm"
              data-testid="meeting-card-download-ics-btn"
              [disabled]="Busy"
              (click)="OnDownloadIcsClicked(vm)">
              <i class="fa-solid fa-calendar-arrow-down"></i>
              .ics
            </button>
          }
        </footer>
      </article>
    }
  `,
  styles: [`
    .mj-mcw {
      display: flex;
      flex-direction: column;
      gap: 0.75rem;
      padding: 1rem 1.125rem;
      border-radius: 12px;
      background: var(--mj-bg-surface);
      border: 1px solid var(--mj-border-default);
      color: var(--mj-text-primary);
    }

    .mj-mcw--compact {
      padding: 0.75rem 0.875rem;
      gap: 0.5rem;
    }

    .mj-mcw--live {
      border-color: var(--mj-status-success-border);
    }

    .mj-mcw__header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
    }

    .mj-mcw__badge {
      display: inline-flex;
      align-items: center;
      gap: 0.375rem;
      padding: 0.1875rem 0.625rem;
      border-radius: 999px;
      font-size: 0.75rem;
      font-weight: 600;
    }

    .mj-mcw__badge--success {
      background: var(--mj-status-success-bg);
      color: var(--mj-status-success-text);
      border: 1px solid var(--mj-status-success-border);
    }

    .mj-mcw__badge--warning {
      background: var(--mj-status-warning-bg);
      color: var(--mj-status-warning-text);
      border: 1px solid var(--mj-status-warning-border);
    }

    .mj-mcw__badge--info {
      background: var(--mj-status-info-bg);
      color: var(--mj-status-info-text);
      border: 1px solid var(--mj-status-info-border);
    }

    .mj-mcw__badge--error {
      background: var(--mj-status-error-bg);
      color: var(--mj-status-error-text);
      border: 1px solid var(--mj-status-error-border);
    }

    .mj-mcw__badge--neutral {
      background: var(--mj-bg-surface-sunken);
      color: var(--mj-text-muted);
      border: 1px solid var(--mj-border-subtle);
    }

    .mj-mcw__live-dot {
      width: 0.5rem;
      height: 0.5rem;
      border-radius: 50%;
      background: var(--mj-status-success);
    }

    .mj-mcw__countdown {
      font-size: 0.75rem;
      font-weight: 600;
      color: var(--mj-status-warning-text);
    }

    .mj-mcw__artifact {
      display: inline-flex;
      align-items: center;
      gap: 0.3125rem;
      margin-left: auto;
      padding: 0.1875rem 0.5625rem;
      border-radius: 999px;
      font-size: 0.6875rem;
      font-weight: 600;
      background: var(--mj-bg-surface-sunken);
      border: 1px solid var(--mj-border-subtle);
      color: var(--mj-text-muted);
    }

    .mj-mcw__artifact--video {
      background: color-mix(in srgb, var(--mj-brand-primary) 10%, var(--mj-bg-surface));
      border-color: color-mix(in srgb, var(--mj-brand-primary) 35%, var(--mj-border-default));
      color: var(--mj-text-link);
    }

    .mj-mcw__artifact--notes {
      background: color-mix(in srgb, var(--mj-agent-accent-violet) 10%, var(--mj-bg-surface));
      border-color: color-mix(in srgb, var(--mj-agent-accent-violet) 35%, var(--mj-border-default));
      color: var(--mj-text-violet);
    }

    .mj-mcw__artifact--processing {
      background: var(--mj-status-info-bg);
      border-color: var(--mj-status-info-border);
      color: var(--mj-status-info-text);
    }

    .mj-mcw__title {
      margin: 0;
      font-size: 1rem;
      font-weight: 600;
      color: var(--mj-text-primary);
    }

    .mj-mcw__meta {
      display: flex;
      flex-wrap: wrap;
      gap: 0.5rem 1rem;
      font-size: 0.8125rem;
      color: var(--mj-text-secondary);
    }

    .mj-mcw__meta-item {
      display: inline-flex;
      align-items: center;
      gap: 0.375rem;
    }

    .mj-mcw__pills {
      display: flex;
      flex-wrap: wrap;
      gap: 0.375rem;
    }

    .mj-mcw__dialin-pill {
      display: inline-flex;
      align-items: center;
      gap: 0.375rem;
      padding: 0.25rem 0.625rem;
      border-radius: 999px;
      background: color-mix(in srgb, var(--mj-brand-primary) 10%, var(--mj-bg-surface));
      border: 1px solid var(--mj-border-default);
      color: var(--mj-text-link);
      font-size: 0.75rem;
      font-weight: 500;
      text-decoration: none;
    }

    .mj-mcw__dialin-pill:hover {
      background: color-mix(in srgb, var(--mj-brand-primary) 18%, var(--mj-bg-surface));
    }

    .mj-mcw__pill {
      display: inline-flex;
      align-items: center;
      gap: 0.3125rem;
      padding: 0.25rem 0.5rem;
      border-radius: 999px;
      background: var(--mj-bg-surface-sunken);
      border: 1px solid var(--mj-border-subtle);
      color: var(--mj-text-secondary);
      font-size: 0.75rem;
    }

    .mj-mcw__pill--recording {
      background: var(--mj-status-error-bg);
      border-color: var(--mj-status-error-border);
      color: var(--mj-status-error-text);
    }

    .mj-mcw__actions {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.5rem;
      padding-top: 0.375rem;
      border-top: 1px solid var(--mj-border-subtle);
    }
  `],
})
export class MJMeetingCardWidgetComponent {
  @Input() ViewModel: MeetingEmbedCardViewModel | null = null;
  @Input() Compact = false;
  @Input() Busy = false;
  /** Optional explicit `.ics` payload override supplied by an L2 wrapper. */
  @Input() IcsContentOverride: string | null = null;
  /** Optional start date used when generating a default `.ics` directly from the card. */
  @Input() IcsStartsAt: Date | string | null = null;
  /** Optional end date used when generating a default `.ics` directly from the card. */
  @Input() IcsEndsAt: Date | string | null = null;

  @Output() BeforeJoin = new EventEmitter<BeforeJoinMeetingEventArgs>();
  @Output() AfterJoin = new EventEmitter<AfterJoinMeetingEventArgs>();
  @Output() BeforeCopyLink = new EventEmitter<BeforeCopyGuestLinkEventArgs>();
  @Output() AfterCopyLink = new EventEmitter<AfterCopyGuestLinkEventArgs>();
  @Output() BeforeOpenReplay = new EventEmitter<BeforeOpenReplayEventArgs>();
  @Output() AfterOpenReplay = new EventEmitter<AfterOpenReplayEventArgs>();
  @Output() BeforeDownloadIcs = new EventEmitter<BeforeDownloadMeetingIcsEventArgs>();
  @Output() AfterDownloadIcs = new EventEmitter<AfterDownloadMeetingIcsEventArgs>();

  public OnJoinClicked(vm: MeetingEmbedCardViewModel): void {
    const before = new BeforeJoinMeetingEventArgs(vm.MeetingID, vm.JoinUrl, vm.JoinCode, vm.State);
    this.BeforeJoin.emit(before);
    if (before.Cancel) {
      return;
    }
    this.AfterJoin.emit(new AfterJoinMeetingEventArgs(vm.MeetingID, vm.JoinUrl, vm.JoinCode, vm.State));
  }

  public OnCopyLinkClicked(vm: MeetingEmbedCardViewModel): void {
    if (!vm.JoinUrl) {
      return;
    }
    const before = new BeforeCopyGuestLinkEventArgs(vm.MeetingID, vm.JoinUrl, vm.JoinCode);
    this.BeforeCopyLink.emit(before);
    if (before.Cancel) {
      return;
    }
    this.AfterCopyLink.emit(new AfterCopyGuestLinkEventArgs(vm.MeetingID, vm.JoinUrl, vm.JoinCode));
  }

  public OnOpenReplayClicked(vm: MeetingEmbedCardViewModel): void {
    const before = new BeforeOpenReplayEventArgs(vm.MeetingID);
    this.BeforeOpenReplay.emit(before);
    if (before.Cancel) {
      return;
    }
    this.AfterOpenReplay.emit(new AfterOpenReplayEventArgs(vm.MeetingID));
  }

  /** The Font Awesome icon for the card's artifact-readiness badge. */
  public ArtifactBadgeIcon(vm: MeetingEmbedCardViewModel): string {
    switch (vm.ArtifactBadgeKind) {
      case 'video_recap':
        return 'fa-film';
      case 'audio_recap':
        return 'fa-headphones';
      case 'notes_only':
        return 'fa-note-sticky';
      case 'processing':
        return 'fa-hourglass-half';
      case 'no_recording':
        return 'fa-video-slash';
      default:
        return 'fa-circle-info';
    }
  }

  public OnDownloadIcsClicked(vm: MeetingEmbedCardViewModel): void {
    const ics = this.resolveIcsContent(vm);
    const slug = vm.Title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'meeting';
    const fileName = `${slug}.ics`;

    const before = new BeforeDownloadMeetingIcsEventArgs(ics, fileName, vm.Title);
    this.BeforeDownloadIcs.emit(before);
    if (before.Cancel) {
      return;
    }
    this.AfterDownloadIcs.emit(new AfterDownloadMeetingIcsEventArgs(ics, fileName, vm.Title));
  }

  private resolveIcsContent(vm: MeetingEmbedCardViewModel): string {
    if (this.IcsContentOverride) {
      return this.IcsContentOverride;
    }
    const defaultDurationMs = 30 * 60 * 1000; // 30-minute fallback when only start time is available
    const parsedStart = this.IcsStartsAt ? new Date(this.IcsStartsAt) : null;
    const startsAt = parsedStart && Number.isFinite(parsedStart.getTime()) ? parsedStart : new Date();
    const parsedEnd = this.IcsEndsAt ? new Date(this.IcsEndsAt) : null;
    const endsAt =
      parsedEnd && Number.isFinite(parsedEnd.getTime()) && parsedEnd.getTime() > startsAt.getTime()
        ? parsedEnd
        : new Date(startsAt.getTime() + defaultDurationMs);

    return BuildMeetingIcs({
      Uid: `${vm.MeetingID}@mj-meet`,
      Title: vm.Title,
      StartsAt: startsAt,
      EndsAt: endsAt,
      JoinUrl: vm.JoinUrl,
    });
  }
}

import { CommonModule } from '@angular/common';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  EventEmitter,
  Input,
  OnChanges,
  OnInit,
  Output,
  SimpleChanges,
  inject,
} from '@angular/core';
import {
  GraphQLDataProvider,
  GraphQLMeetingClient,
  type MeetingInfo,
} from '@memberjunction/graphql-dataprovider';
import {
  BuildMeetingIcs,
  FormatMeetingJoinUrl,
  ResolveMeetingEmbedCardViewModel,
  type MeetingEmbedCardViewModel,
} from '@memberjunction/livekit-room-core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import {
  MJMeetingCardWidgetComponent,
  type AfterCopyGuestLinkEventArgs,
  type AfterDownloadMeetingIcsEventArgs,
  type AfterJoinMeetingEventArgs,
  type AfterOpenReplayEventArgs,
} from '@memberjunction/ng-livekit-room';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import {
  MeetAttachRequestedEventArgs,
  MeetJoinRequestedEventArgs,
  MeetReplayRequestedEventArgs,
  TriggerIcsFileDownload,
} from './meet-widget-events';

/** Default fallback duration (30 minutes) used when building an `.ics` for an unscheduled instant meeting. */
const DEFAULT_ICS_DURATION_MS = 30 * 60 * 1000; // 30-minute default event window when ScheduledEndAt is unset

/**
 * L2 MJ-connected embeddable meeting card wrapping `<mj-meeting-card-widget>`.
 *
 * Accepts either a preloaded `[Meeting]` object (zero network round trips) or a `[MeetingID]`
 * loaded via `GraphQLMeetingClient`. When neither is attached, renders a clean empty state with
 * an `Attach / Schedule Meeting` CTA emitting `AttachMeetingRequested`.
 *
 * Zero `@angular/router` and zero Explorer package imports.
 */
@Component({
  selector: 'mj-meet-embed-card',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CommonModule, MJButtonDirective, MJMeetingCardWidgetComponent],
  template: `
    <div class="mj-mec" data-testid="meet-embed-card">
      @if (Loading) {
        <div class="mj-mec__state" data-testid="meet-embed-card-loading">
          <i class="fa-solid fa-spinner fa-spin"></i>
          <span>Loading meeting…</span>
        </div>
      } @else if (ErrorMessage) {
        <div class="mj-mec__state mj-mec__state--error" role="alert" data-testid="meet-embed-card-error">
          <i class="fa-solid fa-triangle-exclamation"></i>
          <span>{{ ErrorMessage }}</span>
          @if (MeetingID) {
            <button mjButton type="button" Variant="outline" Size="sm" (click)="LoadMeeting()">
              Retry
            </button>
          }
        </div>
      } @else if (ResolvedViewModel; as vm) {
        <mj-meeting-card-widget
          [ViewModel]="vm"
          [Compact]="Compact"
          [IcsContentOverride]="ResolvedIcsContent"
          [IcsStartsAt]="ActiveMeeting?.ScheduledStartAt ?? ActiveMeeting?.StartedAt ?? null"
          [IcsEndsAt]="ActiveMeeting?.ScheduledEndAt ?? ActiveMeeting?.EndedAt ?? null"
          (AfterJoin)="OnJoin($event)"
          (AfterCopyLink)="OnCopyLink($event)"
          (AfterOpenReplay)="OnOpenReplay($event)"
          (AfterDownloadIcs)="OnDownloadIcs($event)" />
        @if (FeedbackMessage) {
          <div class="mj-mec__feedback" data-testid="meet-embed-card-feedback">
            <i class="fa-solid fa-check"></i>
            <span>{{ FeedbackMessage }}</span>
          </div>
        }
      } @else {
        <div class="mj-mec__empty" data-testid="meet-embed-card-empty">
          <div class="mj-mec__empty-copy">
            <i class="fa-solid fa-video"></i>
            <div>
              <strong>No MJ Meet linked yet</strong>
              <p>Attach an existing meeting or schedule a new one for this record.</p>
            </div>
          </div>
          <button
            mjButton
            type="button"
            Variant="primary"
            Size="sm"
            data-testid="meet-embed-attach-btn"
            (click)="OnAttachRequested()">
            <i class="fa-solid fa-calendar-plus"></i>
            Attach / Schedule Meeting
          </button>
        </div>
      }
    </div>
  `,
  styles: [`
    .mj-mec {
      display: flex;
      flex-direction: column;
      gap: 0.5rem;
    }

    .mj-mec__state {
      display: flex;
      align-items: center;
      gap: 0.625rem;
      padding: 0.875rem 1rem;
      border-radius: 12px;
      background: var(--mj-bg-surface);
      border: 1px solid var(--mj-border-default);
      color: var(--mj-text-secondary);
      font-size: 0.875rem;
    }

    .mj-mec__state--error {
      background: var(--mj-status-error-bg);
      border-color: var(--mj-status-error-border);
      color: var(--mj-status-error-text);
    }

    .mj-mec__empty {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.75rem;
      padding: 1rem 1.125rem;
      border-radius: 12px;
      background: var(--mj-bg-surface-card);
      border: 1px dashed var(--mj-border-strong);
      color: var(--mj-text-primary);
    }

    .mj-mec__empty-copy {
      display: flex;
      align-items: center;
      gap: 0.75rem;
    }

    .mj-mec__empty-copy p {
      margin: 0.125rem 0 0;
      font-size: 0.8125rem;
      color: var(--mj-text-secondary);
    }

    .mj-mec__feedback {
      display: inline-flex;
      align-items: center;
      gap: 0.375rem;
      font-size: 0.8125rem;
      color: var(--mj-status-success-text);
    }
  `],
})
export class MJMeetEmbedCardComponent extends BaseAngularComponent implements OnInit, OnChanges {
  @Input() MeetingID: string | null = null;
  @Input() Meeting: MeetingInfo | null = null;
  @Input() SourceEntityID: string | null = null;
  @Input() SourceRecordID: string | null = null;
  @Input() Compact = false;
  @Input() PublicBaseUrl: string | null = null;
  @Input() MeetingClientOverride: GraphQLMeetingClient | null = null;

  @Output() JoinRequested = new EventEmitter<MeetJoinRequestedEventArgs>();
  @Output() ReplayRequested = new EventEmitter<MeetReplayRequestedEventArgs>();
  @Output() AttachMeetingRequested = new EventEmitter<MeetAttachRequestedEventArgs>();
  @Output() GuestLinkCopied = new EventEmitter<string>();
  @Output() IcsDownloaded = new EventEmitter<AfterDownloadMeetingIcsEventArgs>();

  public Loading = false;
  public ErrorMessage: string | null = null;
  public ActiveMeeting: MeetingInfo | null = null;
  public ResolvedViewModel: MeetingEmbedCardViewModel | null = null;
  public ResolvedIcsContent: string | null = null;
  public FeedbackMessage: string | null = null;

  private readonly cdr = inject(ChangeDetectorRef);
  private hasInitialized = false;
  private loadRequestSeq = 0;

  ngOnInit(): void {
    this.hasInitialized = true;
    void this.syncFromInputs();
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (!this.hasInitialized) {
      return;
    }
    if (changes['Meeting'] || changes['MeetingID'] || changes['PublicBaseUrl']) {
      void this.syncFromInputs();
    }
  }

  public async LoadMeeting(): Promise<void> {
    const id = this.MeetingID?.trim();
    if (!id) {
      this.loadRequestSeq++;
      this.setMeeting(null);
      return;
    }
    const requestId = ++this.loadRequestSeq;
    this.Loading = true;
    this.ErrorMessage = null;
    this.cdr.markForCheck();

    try {
      const client = this.resolveMeetingClient();
      const loaded = await client.Meeting(id);
      if (requestId !== this.loadRequestSeq) {
        return;
      }
      if (!loaded) {
        this.ErrorMessage = 'Meeting could not be found or is no longer accessible.';
        this.setMeeting(null);
        return;
      }
      this.setMeeting(loaded);
    } catch (error) {
      if (requestId !== this.loadRequestSeq) {
        return;
      }
      this.ErrorMessage = error instanceof Error ? error.message : String(error);
      this.setMeeting(null);
    } finally {
      if (requestId === this.loadRequestSeq) {
        this.Loading = false;
        this.cdr.markForCheck();
      }
    }
  }

  public OnJoin(event: AfterJoinMeetingEventArgs): void {
    this.JoinRequested.emit(
      new MeetJoinRequestedEventArgs(event.MeetingID, event.JoinCode, event.JoinUrl),
    );
  }

  public async OnCopyLink(event: AfterCopyGuestLinkEventArgs): Promise<void> {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(event.JoinUrl);
      } catch {
        // Ignore clipboard permission errors in restricted headless contexts; still emit event.
      }
    }
    this.FeedbackMessage = 'Guest link copied to clipboard.';
    this.GuestLinkCopied.emit(event.JoinUrl);
    this.cdr.markForCheck();
  }

  public OnOpenReplay(event: AfterOpenReplayEventArgs): void {
    this.ReplayRequested.emit(new MeetReplayRequestedEventArgs(event.MeetingID));
  }

  public OnDownloadIcs(event: AfterDownloadMeetingIcsEventArgs): void {
    TriggerIcsFileDownload(event.IcsContent, event.FileName);
    this.IcsDownloaded.emit(event);
  }

  public OnAttachRequested(): void {
    this.AttachMeetingRequested.emit(
      new MeetAttachRequestedEventArgs(this.SourceEntityID, this.SourceRecordID),
    );
  }

  private async syncFromInputs(): Promise<void> {
    if (this.Meeting) {
      this.loadRequestSeq++;
      this.ErrorMessage = null;
      this.Loading = false;
      this.setMeeting(this.Meeting);
      return;
    }
    if (this.MeetingID?.trim()) {
      await this.LoadMeeting();
      return;
    }
    this.loadRequestSeq++;
    this.setMeeting(null);
  }

  private setMeeting(meeting: MeetingInfo | null): void {
    this.ActiveMeeting = meeting;
    if (!meeting) {
      this.ResolvedViewModel = null;
      this.ResolvedIcsContent = null;
      this.cdr.markForCheck();
      return;
    }

    this.ResolvedViewModel = ResolveMeetingEmbedCardViewModel({
      MeetingID: meeting.ID,
      Title: meeting.Title,
      Status: meeting.Status,
      ScheduledStartAt: meeting.ScheduledStartAt ?? null,
      ScheduledEndAt: meeting.ScheduledEndAt ?? null,
      StartedAt: meeting.StartedAt ?? null,
      EndedAt: meeting.EndedAt ?? null,
      HostName: meeting.HostUserName ?? null,
      JoinCode: meeting.JoinCode ?? null,
      BaseUrl: this.PublicBaseUrl,
      AllowPhoneDialIn: meeting.AllowPhoneDialIn,
      DialInPhoneNumber: meeting.DialInPhoneNumber ?? null,
      DialInCode: meeting.DialInCode ?? null,
      AccessPolicy: meeting.AccessPolicy ?? null,
      WaitingRoomEnabled: meeting.WaitingRoomEnabled,
      HasPasscode: meeting.HasPasscode,
      IsRecording: meeting.IsRecording,
      TranscriptID: meeting.TranscriptID ?? null,
      ParticipantCount: meeting.Participants?.length ?? null,
    });

    this.ResolvedIcsContent = this.buildMeetingIcs(meeting);
    this.cdr.markForCheck();
  }

  private buildMeetingIcs(meeting: MeetingInfo): string | null {
    const startRaw = meeting.ScheduledStartAt ?? meeting.StartedAt;
    if (!startRaw) {
      return null;
    }
    const startsAt = new Date(startRaw);
    if (!Number.isFinite(startsAt.getTime())) {
      return null;
    }
    const endRaw = meeting.ScheduledEndAt ?? meeting.EndedAt;
    const parsedEnd = endRaw ? new Date(endRaw) : null;
    const endsAt =
      parsedEnd && Number.isFinite(parsedEnd.getTime()) && parsedEnd.getTime() > startsAt.getTime()
        ? parsedEnd
        : new Date(startsAt.getTime() + DEFAULT_ICS_DURATION_MS);

    const joinUrl = meeting.JoinCode
      ? FormatMeetingJoinUrl(meeting.JoinCode, this.PublicBaseUrl)
      : null;

    return BuildMeetingIcs({
      Uid: `${meeting.ID}@mj-meet`,
      Title: meeting.Title,
      StartsAt: startsAt,
      EndsAt: endsAt,
      Description: meeting.Description ?? null,
      JoinUrl: joinUrl,
      DialInPhoneNumber: meeting.AllowPhoneDialIn ? meeting.DialInPhoneNumber ?? null : null,
      DialInCode: meeting.AllowPhoneDialIn ? meeting.DialInCode ?? null : null,
      Method: meeting.Status === 'Cancelled' ? 'CANCEL' : 'REQUEST',
    });
  }

  private resolveMeetingClient(): GraphQLMeetingClient {
    if (this.MeetingClientOverride) {
      return this.MeetingClientOverride;
    }
    const provider = this.Provider ?? (this.ProviderToUse as GraphQLDataProvider);
    return new GraphQLMeetingClient(provider || GraphQLDataProvider.Instance);
  }
}

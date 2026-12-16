import { CommonModule } from '@angular/common';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  EventEmitter,
  Input,
  Output,
  inject,
} from '@angular/core';
import {
  GraphQLDataProvider,
  GraphQLMeetingClient,
  type CreateMeetingInput,
  type MeetingInfo,
  type MeetingParticipantInput,
} from '@memberjunction/graphql-dataprovider';
import {
  BuildMeetingIcs,
  FormatMeetingJoinUrl,
  type MeetingScheduleDraft,
} from '@memberjunction/livekit-room-core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import {
  MJMeetingSchedulerWidgetComponent,
  type AfterDownloadMeetingIcsEventArgs,
  type AfterScheduleMeetingEventArgs,
} from '@memberjunction/ng-livekit-room';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import {
  AfterMeetSchedulePersistEventArgs,
  BeforeMeetSchedulePersistEventArgs,
  TriggerIcsFileDownload,
  type MeetIcsInviteSender,
} from './meet-widget-events';

/**
 * L2 MJ-connected scheduling panel wrapping `<mj-meeting-scheduler-widget>`.
 *
 * Persists Core `MJ: Meetings` records (preserving optional `SourceEntityID` / `SourceRecordID`
 * provenance), builds RFC-5545 `.ics` calendar invites via `BuildMeetingIcs()`, supports instant
 * `.ics` download, and invokes an optional `InviteSender` callback for MJ Communication email delivery.
 *
 * Zero `@angular/router` and zero Explorer package imports.
 */
@Component({
  selector: 'mj-meet-schedule-panel',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CommonModule, MJButtonDirective, MJMeetingSchedulerWidgetComponent],
  template: `
    <div class="mj-msp" data-testid="meet-schedule-panel">
      <mj-meeting-scheduler-widget
        [Heading]="Heading"
        [Subtitle]="Subtitle"
        [InitialDraft]="InitialDraft"
        [Submitting]="Submitting"
        [ErrorMessage]="ErrorMessage"
        [ShowCancelButton]="ShowCancelButton"
        [IcsJoinUrl]="LastCreatedJoinUrl"
        (AfterSchedule)="OnL1ScheduleSubmitted($event)"
        (AfterDownloadIcs)="OnL1DownloadIcs($event)"
        (CancelRequested)="CancelRequested.emit()" />

      @if (CreatedMeeting; as created) {
        <div class="mj-msp__confirmation" data-testid="meet-schedule-confirmation">
          <div class="mj-msp__confirmation-text">
            <i class="fa-solid fa-circle-check"></i>
            <div>
              <strong>{{ created.Title }}</strong> scheduled.
              @if (LastCreatedJoinUrl) {
                <span class="mj-msp__join-url">{{ LastCreatedJoinUrl }}</span>
              }
              @if (InviteStatusMessage) {
                <div class="mj-msp__invite-note">{{ InviteStatusMessage }}</div>
              }
            </div>
          </div>
          <div class="mj-msp__confirmation-actions">
            @if (LastIcsContent) {
              <button
                mjButton
                type="button"
                Variant="outline"
                Size="sm"
                data-testid="meet-schedule-download-ics-btn"
                (click)="DownloadLastIcs()">
                <i class="fa-solid fa-calendar-arrow-down"></i>
                Download .ics
              </button>
            }
          </div>
        </div>
      }
    </div>
  `,
  styles: [`
    .mj-msp {
      display: flex;
      flex-direction: column;
      gap: 0.75rem;
    }

    .mj-msp__confirmation {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.75rem;
      padding: 0.875rem 1rem;
      border-radius: 10px;
      background: var(--mj-status-success-bg);
      border: 1px solid var(--mj-status-success-border);
      color: var(--mj-status-success-text);
      font-size: 0.875rem;
    }

    .mj-msp__confirmation-text {
      display: flex;
      align-items: flex-start;
      gap: 0.5rem;
    }

    .mj-msp__join-url {
      display: block;
      font-size: 0.8125rem;
      color: var(--mj-text-secondary);
      word-break: break-all;
    }

    .mj-msp__invite-note {
      font-size: 0.8125rem;
      color: var(--mj-text-secondary);
      margin-top: 0.125rem;
    }

    .mj-msp__confirmation-actions {
      display: flex;
      align-items: center;
      gap: 0.5rem;
    }
  `],
})
export class MJMeetSchedulePanelComponent extends BaseAngularComponent {
  @Input() Heading = 'Schedule MJ Meet';
  @Input() Subtitle = 'Creates a Core MJ meeting with join link, security policy, and .ics calendar invite.';
  @Input() InitialDraft: Partial<MeetingScheduleDraft> | null = null;
  @Input() SourceEntityID: string | null = null;
  @Input() SourceRecordID: string | null = null;
  @Input() PublicBaseUrl: string | null = null;
  @Input() ShowCancelButton = false;
  @Input() SendCalendarInvites = true;
  @Input() InviteSender: MeetIcsInviteSender | null = null;
  @Input() MeetingClientOverride: GraphQLMeetingClient | null = null;

  @Output() BeforeSchedule = new EventEmitter<BeforeMeetSchedulePersistEventArgs>();
  @Output() AfterSchedule = new EventEmitter<AfterMeetSchedulePersistEventArgs>();
  @Output() IcsDownloaded = new EventEmitter<AfterDownloadMeetingIcsEventArgs>();
  @Output() CancelRequested = new EventEmitter<void>();

  public Submitting = false;
  public ErrorMessage: string | null = null;
  public CreatedMeeting: MeetingInfo | null = null;
  public LastCreatedJoinUrl: string | null = null;
  public LastIcsContent: string | null = null;
  public LastIcsFileName = 'meeting.ics';
  public InviteStatusMessage: string | null = null;

  private readonly cdr = inject(ChangeDetectorRef);

  public async OnL1ScheduleSubmitted(event: AfterScheduleMeetingEventArgs): Promise<void> {
    const before = new BeforeMeetSchedulePersistEventArgs(
      event.Draft,
      event.ResolvedStartUtc,
      event.ResolvedEndUtc,
      this.SourceEntityID,
      this.SourceRecordID,
    );
    this.BeforeSchedule.emit(before);
    if (before.Cancel) {
      this.ErrorMessage = before.CancelReason ?? null;
      this.cdr.markForCheck();
      return;
    }

    this.Submitting = true;
    this.ErrorMessage = null;
    this.InviteStatusMessage = null;
    this.cdr.markForCheck();

    try {
      const client = this.resolveMeetingClient();
      const participants: MeetingParticipantInput[] = event.Draft.Invitees.map((inv) => ({
        ExternalEmail: inv.Email,
        ExternalName: inv.DisplayName ?? undefined,
        // External invitees cannot claim the Host role; clamp to Attendee.
        Role: inv.Role === 'Host' ? 'Attendee' : (inv.Role ?? 'Attendee'),
      }));

      const passcode =
        event.Draft.AccessPolicy === 'Passcode'
          ? event.Draft.Passcode?.trim() || undefined
          : undefined;

      const createInput: CreateMeetingInput = {
        Title: event.Draft.Title.trim(),
        Description: event.Draft.Description?.trim() || undefined,
        ScheduledStartAt: event.ResolvedStartUtc,
        ScheduledEndAt: event.ResolvedEndUtc,
        AccessPolicy: event.Draft.AccessPolicy,
        WaitingRoomEnabled: event.Draft.WaitingRoomEnabled,
        Passcode: passcode,
        RecordingPolicy: event.Draft.RecordingPolicy,
        ChatPolicy: event.Draft.ChatPolicy,
        ScreenSharePolicy: event.Draft.ScreenSharePolicy,
        AllowPhoneDialIn: event.Draft.AllowPhoneDialIn,
        SourceEntityID: this.SourceEntityID?.trim() || undefined,
        SourceRecordID: this.SourceRecordID?.trim() || undefined,
        Participants: participants.length > 0 ? participants : undefined,
      };

      const res = await client.CreateMeeting(createInput);
      if (!res.Success || !res.Meeting) {
        this.ErrorMessage = res.ErrorMessage || 'Failed to schedule meeting.';
        return;
      }

      const created = res.Meeting;
      const joinUrl = created.JoinCode
        ? FormatMeetingJoinUrl(created.JoinCode, this.PublicBaseUrl)
        : null;
      const organizerEmail = this.ProviderToUse?.CurrentUser?.Email?.trim() || null;
      const organizerName =
        this.ProviderToUse?.CurrentUser?.Name?.trim() || created.HostUserName?.trim() || null;
      const icsContent = BuildMeetingIcs({
        Uid: `${created.ID}@mj-meet`,
        Title: created.Title,
        StartsAt: event.ResolvedStartUtc,
        EndsAt: event.ResolvedEndUtc,
        Description: created.Description ?? event.Draft.Description ?? null,
        JoinUrl: joinUrl,
        DialInPhoneNumber: created.DialInPhoneNumber ?? event.Draft.DialInPhoneNumber ?? null,
        DialInCode: created.DialInCode ?? event.Draft.DialInCode ?? null,
        PasscodeHint: passcode ?? null,
        Organizer: organizerEmail
          ? { Email: organizerEmail, DisplayName: organizerName }
          : null,
        Attendees: event.Draft.Invitees.map((inv) => ({
          Email: inv.Email,
          DisplayName: inv.DisplayName ?? null,
        })),
      });

      const slug =
        created.Title.toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '') || 'meeting';
      const fileName = `${slug}.ics`;

      this.CreatedMeeting = created;
      this.LastCreatedJoinUrl = joinUrl;
      this.LastIcsContent = icsContent;
      this.LastIcsFileName = fileName;

      let inviteSent = false;
      if (this.SendCalendarInvites && this.InviteSender && event.Draft.Invitees.length > 0) {
        try {
          const delivery = await this.InviteSender({
            Meeting: created,
            IcsContent: icsContent,
            FileName: fileName,
            Recipients: event.Draft.Invitees,
          });
          inviteSent = delivery.Success;
          this.InviteStatusMessage = delivery.Success
            ? `Calendar invite sent to ${event.Draft.Invitees.length} recipient(s).`
            : delivery.ErrorMessage || 'Meeting saved, but calendar invite email delivery failed.';
        } catch (inviteErr) {
          inviteSent = false;
          const inviteMsg = inviteErr instanceof Error ? inviteErr.message : String(inviteErr);
          this.InviteStatusMessage = `Meeting saved, but calendar invite delivery failed: ${inviteMsg}`;
        }
      }

      this.AfterSchedule.emit(
        new AfterMeetSchedulePersistEventArgs(
          created,
          icsContent,
          inviteSent,
          this.SourceEntityID,
          this.SourceRecordID,
        ),
      );
    } catch (error) {
      this.ErrorMessage = error instanceof Error ? error.message : String(error);
    } finally {
      this.Submitting = false;
      this.cdr.markForCheck();
    }
  }

  public OnL1DownloadIcs(event: AfterDownloadMeetingIcsEventArgs): void {
    TriggerIcsFileDownload(event.IcsContent, event.FileName);
    this.IcsDownloaded.emit(event);
  }

  public DownloadLastIcs(): void {
    if (!this.LastIcsContent) {
      return;
    }
    TriggerIcsFileDownload(this.LastIcsContent, this.LastIcsFileName);
  }

  private resolveMeetingClient(): GraphQLMeetingClient {
    if (this.MeetingClientOverride) {
      return this.MeetingClientOverride;
    }
    const provider = this.Provider ?? (this.ProviderToUse as GraphQLDataProvider);
    return new GraphQLMeetingClient(provider || GraphQLDataProvider.Instance);
  }
}

import { CommonModule } from '@angular/common';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  EventEmitter,
  Input,
  Output,
  ViewChild,
  inject,
} from '@angular/core';
import type { GraphQLMeetingClient, MeetingInfo } from '@memberjunction/graphql-dataprovider';
import type { MeetingScheduleDraft } from '@memberjunction/livekit-room-core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import type { AfterDownloadMeetingIcsEventArgs, AfterScheduleMeetingEventArgs } from '@memberjunction/ng-livekit-room';
import type { MeetAgentOption } from '../meetings/meet-agent-catalog';
import { MJMeetingScheduleFormComponent } from '../meetings/meeting-schedule-form.component';
import {
  AfterMeetSchedulePersistEventArgs,
  BeforeMeetSchedulePersistEventArgs,
  MeetJoinRequestedEventArgs,
  TriggerIcsFileDownload,
  type MeetIcsInviteSender,
} from './meet-widget-events';

/**
 * L2 MJ-connected scheduling panel — the **create** face of the shared `<mj-meeting-schedule-form>`, so scheduling from
 * Meet Home, a dashboard widget or a linked MJ record looks and behaves exactly like editing an existing meeting.
 *
 * Persists Core `MJ: Meetings` records (preserving optional `SourceEntityID` / `SourceRecordID` provenance), builds
 * RFC-5545 `.ics` invites via `BuildMeetingIcs()`, invokes an optional `InviteSender` callback for MJ Communication email
 * delivery, then shows the form's rich confirmation (local-time window, invitee delivery status, join link, `.ics`).
 * It never routes anywhere: `Done` asks the host to return to where the user came from, and only an explicit
 * `Join now` click emits `JoinRequested`.
 *
 * Zero `@angular/router` and zero Explorer package imports.
 */
@Component({
  selector: 'mj-meet-schedule-panel',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CommonModule, MJMeetingScheduleFormComponent],
  template: `
    <div class="mj-msp" data-testid="meet-schedule-panel">
      <mj-meeting-schedule-form
        [Mode]="'create'"
        [Provider]="Provider"
        [Heading]="Heading"
        [Subtitle]="Subtitle"
        [InitialDraft]="InitialDraft"
        [SourceEntityID]="SourceEntityID"
        [SourceRecordID]="SourceRecordID"
        [SourceEntityName]="SourceEntityName"
        [SourceRecordLabel]="SourceRecordLabel"
        [PublicBaseUrl]="PublicBaseUrl"
        [SendCalendarInvites]="SendCalendarInvites"
        [InviteSender]="InviteSender"
        [MeetingClientOverride]="MeetingClientOverride"
        [AgentOptions]="AgentOptions"
        [ShowCancelButton]="ShowCancelButton"
        [ShowJoinAfterSave]="ShowJoinAfterSave"
        (BeforeSave)="OnBeforeSave($event)"
        (AfterSave)="OnAfterSave($event)"
        (Cancelled)="CancelRequested.emit()"
        (Done)="Done.emit($event)"
        (JoinRequested)="JoinRequested.emit($event)"
        (IcsDownloaded)="IcsDownloaded.emit($event)"
      ></mj-meeting-schedule-form>
    </div>
  `,
  styles: [`
    .mj-msp {
      display: flex;
      flex-direction: column;
      gap: 0.75rem;
    }
  `],
})
export class MJMeetSchedulePanelComponent extends BaseAngularComponent {
  @ViewChild(MJMeetingScheduleFormComponent) private form?: MJMeetingScheduleFormComponent;

  /** Heading shown above the form. */
  @Input() Heading = 'Schedule meeting';
  /** Subtitle shown under the heading (plain language — no internal jargon). */
  @Input() Subtitle = 'Pick a time, invite people, and choose how the AI co-host helps.';
  /** Optional seed for the draft (title, agenda, start, duration, zone, policies, invitees). */
  @Input() InitialDraft: Partial<MeetingScheduleDraft> | null = null;
  /** Entity ID of the MJ record the new meeting links to. */
  @Input() SourceEntityID: string | null = null;
  /** Record ID of the MJ record the new meeting links to. */
  @Input() SourceRecordID: string | null = null;
  /** Display name of the linked record's entity (resolved from metadata when omitted). */
  @Input() SourceEntityName: string | null = null;
  /** Human label of the linked record. */
  @Input() SourceRecordLabel: string | null = null;
  /** Public base URL used to build absolute `/meet/<code>` join links. */
  @Input() PublicBaseUrl: string | null = null;
  /** Whether the form shows a Cancel button. */
  @Input() ShowCancelButton = false;
  /** Whether the confirmation offers `Join now` (explicit, user-initiated only). */
  @Input() ShowJoinAfterSave = true;
  /** Whether external invitees get `.ics` calendar invites through {@link InviteSender}. */
  @Input() SendCalendarInvites = true;
  /** Optional host callback that emails `.ics` invites (e.g. via MJ Communication). */
  @Input() InviteSender: MeetIcsInviteSender | null = null;
  /** Injection seam for the meeting client (tests / custom transports). */
  @Input() MeetingClientOverride: GraphQLMeetingClient | null = null;
  /** AI co-host choices; `null` loads the agent catalog from the provider's AI engine cache. */
  @Input() AgentOptions: readonly MeetAgentOption[] | null = null;

  /** Cancelable: fires before the meeting is persisted. */
  @Output() BeforeSchedule = new EventEmitter<BeforeMeetSchedulePersistEventArgs>();
  /** Fires after the meeting is persisted and invite delivery was attempted (the panel stays on its confirmation). */
  @Output() AfterSchedule = new EventEmitter<AfterMeetSchedulePersistEventArgs>();
  /** Fires after the confirmation's `.ics` download. */
  @Output() IcsDownloaded = new EventEmitter<AfterDownloadMeetingIcsEventArgs>();
  /** Fires when the user cancels the form. */
  @Output() CancelRequested = new EventEmitter<void>();
  /** Fires when the user clicks `Done` on the confirmation — return to the previous surface, NOT the lobby. */
  @Output() Done = new EventEmitter<MeetingInfo>();
  /** Fires only when the user explicitly clicks `Join now` on the confirmation. */
  @Output() JoinRequested = new EventEmitter<MeetJoinRequestedEventArgs>();

  private readonly cdr = inject(ChangeDetectorRef);
  private lastIcsFileName = 'meeting.ics';

  /** True while the meeting is being persisted. */
  public get Submitting(): boolean {
    return this.form?.Saving ?? false;
  }

  /** Persistence / cancellation error, if any. */
  public get ErrorMessage(): string | null {
    return this.form?.ErrorMessage ?? null;
  }

  /** The meeting created by the last successful submission. */
  public get CreatedMeeting(): MeetingInfo | null {
    return this.form?.Confirmation?.Meeting ?? null;
  }

  /** Join URL of the last created meeting. */
  public get LastCreatedJoinUrl(): string | null {
    return this.form?.Confirmation?.JoinUrl ?? null;
  }

  /** `.ics` content of the last created meeting. */
  public get LastIcsContent(): string | null {
    return this.form?.Confirmation?.IcsContent ?? null;
  }

  /** `.ics` file name of the last created meeting. */
  public get LastIcsFileName(): string {
    return this.form?.Confirmation?.IcsFileName ?? this.lastIcsFileName;
  }

  /** Calendar-invite delivery summary for the last submission. */
  public get InviteStatusMessage(): string | null {
    return this.form?.InviteStatusMessage ?? null;
  }

  public OnBeforeSave(event: BeforeMeetSchedulePersistEventArgs): void {
    this.BeforeSchedule.emit(event);
  }

  public OnAfterSave(event: AfterMeetSchedulePersistEventArgs): void {
    this.lastIcsFileName = this.form?.Confirmation?.IcsFileName ?? this.lastIcsFileName;
    this.AfterSchedule.emit(event);
    this.cdr.markForCheck();
  }

  /**
   * Programmatic entry for a validated L1 scheduler draft (`<mj-meeting-scheduler-widget>` `AfterSchedule`). Persists
   * through the shared form so the result, confirmation and events are identical to an in-form submission.
   * @deprecated The panel now renders the shared `<mj-meeting-schedule-form>`; prefer {@link SubmitDraft}.
   */
  public async OnL1ScheduleSubmitted(event: AfterScheduleMeetingEventArgs): Promise<void> {
    await this.SubmitDraft(event.Draft, event.ResolvedStartUtc, event.ResolvedEndUtc);
  }

  /** Persists a validated L0 scheduling draft through the shared form (create mode). */
  public async SubmitDraft(draft: MeetingScheduleDraft, startUtc: Date, endUtc: Date): Promise<MeetingInfo | null> {
    if (!this.form) {
      return null;
    }
    const saved = await this.form.SubmitScheduleDraft(draft, startUtc, endUtc);
    this.cdr.markForCheck();
    return saved;
  }

  /** Downloads the last created meeting's `.ics` invite. */
  public DownloadLastIcs(): void {
    const ics = this.LastIcsContent;
    if (!ics) {
      return;
    }
    TriggerIcsFileDownload(ics, this.LastIcsFileName);
  }
}

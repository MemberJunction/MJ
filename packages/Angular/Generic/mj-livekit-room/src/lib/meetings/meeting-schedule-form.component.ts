import { ChangeDetectionStrategy, ChangeDetectorRef, Component, EventEmitter, Input, OnDestroy, OnInit, Output, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { LogError } from '@memberjunction/core';
import type { MJMeetingEntity } from '@memberjunction/core-entities';
import { UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
  GraphQLMeetingClient,
  type CreateMeetingInput,
  type UpdateMeetingInput,
  type MeetingInfo,
  type MeetingParticipantInput,
  type DialInPhoneNumberInfo,
} from '@memberjunction/graphql-dataprovider';
import {
  BuildMeetingIcs,
  COMMON_MEETING_TIMEZONES,
  ComputeMeetingEndDate,
  ComputeNextMeetingSlot,
  DEFAULT_MEETING_DURATION_MINUTES,
  DEFAULT_MEET_AGENT_BEHAVIOR_MODE,
  FormatDateTimeInTimeZone,
  FormatMeetingJoinUrl,
  FormatMeetingRange,
  GetLocalTimeZone,
  IsValidIanaTimeZone,
  LocalDateTimeInTimeZoneToUtc,
  CheckWallClockInTimeZone,
  DescribeNonexistentWallClock,
  MAX_MEETING_DURATION_MINUTES,
  MAX_MEETING_TITLE_LENGTH,
  MEETING_DURATION_PRESET_MINUTES,
  MEET_AGENT_BEHAVIOR_PRESETS,
  MIN_MEETING_DURATION_MINUTES,
  MIN_MEETING_PASSCODE_LENGTH,
  type MeetAgentBehaviorMode,
  type MeetAgentBehaviorPreset,
  type MeetingScheduleDraft,
  type MeetingScheduleInvitee,
} from '@memberjunction/livekit-room-core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { AfterDownloadMeetingIcsEventArgs } from '@memberjunction/ng-livekit-room';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import { LoadMeetAgentCatalog, type MeetAgentOption } from './meet-agent-catalog';
import { MJMeetingParticipantPickerComponent } from './meeting-participant-picker.component';
import { ReadMeetScheduledAgentBehavior, SaveMeetScheduledAgentBehavior } from './meet-scheduled-behavior';
import {
  AfterMeetSchedulePersistEventArgs,
  BeforeMeetSchedulePersistEventArgs,
  MeetJoinRequestedEventArgs,
  TriggerIcsFileDownload,
  type MeetIcsInviteSender,
  type MeetScheduleCoHostChoice,
} from '../widgets/meet-widget-events';

/** Whether the shared schedule form creates a new meeting or edits an existing one. */
export type MeetScheduleFormMode = 'create' | 'edit';

/** Which face the shared schedule form shows. */
export type MeetScheduleFormPhase = 'form' | 'confirmation';

/** Per-invitee delivery state on the post-save confirmation. */
export type MeetScheduleRecipientStatus = 'sending' | 'sent' | 'failed' | 'notified' | 'not_sent';

/** One invitee row on the post-save confirmation, with honest delivery feedback. */
export interface MeetScheduleRecipientState {
  /** Name or email shown for the invitee. */
  Label: string;
  /** Email the calendar invite goes to (external invitees), or `null` for teammates notified inside MJ. */
  Email: string | null;
  Kind: 'teammate' | 'external';
  Status: MeetScheduleRecipientStatus;
  /** Human status copy (e.g. `Calendar invite sent`). */
  StatusLabel: string;
}

/** Everything the confirmation state renders after a successful save. */
export interface MeetScheduleConfirmation {
  Mode: MeetScheduleFormMode;
  Meeting: MeetingInfo;
  /** Meeting window in the viewer's local zone. */
  LocalRangeLabel: string;
  /** Meeting window in the meeting's own zone, when that differs from the viewer's; otherwise `null`. */
  MeetingZoneRangeLabel: string | null;
  JoinUrl: string | null;
  IcsContent: string;
  IcsFileName: string;
  Recipients: MeetScheduleRecipientState[];
}

/** Persistence plan shared by the form's own submit and the legacy draft entry point. */
interface SchedulePersistPlan {
  Draft: MeetingScheduleDraft;
  StartUtc: Date;
  EndUtc: Date;
  Participants: MeetingParticipantInput[];
  Passcode: string | undefined;
  DialInPhoneNumberID: string | undefined;
}

/** Access policies under which external guests use the meeting passcode (the passcode field shows for these). */
const PASSCODE_ACCESS_POLICIES: ReadonlyArray<MJMeetingEntity['AccessPolicy']> = ['Passcode', 'Open', 'MagicLink'];

/** Milliseconds per minute (unit conversion). */
const MS_PER_MINUTE = 60_000;
/** How long the `Copied` confirmation flashes on the copy button (1.6s — long enough to read, short enough to reset). */
const COPIED_FLASH_MS = 1_600;

/** Status copy per delivery state. */
const RECIPIENT_STATUS_LABELS: Readonly<Record<MeetScheduleRecipientStatus, string>> = {
  sending: 'Sending calendar invite…',
  sent: 'Calendar invite sent',
  failed: 'Calendar invite failed',
  notified: 'Notified in MemberJunction',
  not_sent: 'No email sent — share the link or .ics',
};

/** Builds a filesystem-safe `.ics` file name from a meeting title. */
export function BuildMeetingIcsFileName(title: string | null | undefined): string {
  const slug =
    (title ?? '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'meeting';
  return `${slug}.ics`;
}

/** Maps a roster onto the external calendar invitees (email recipients) — teammates and agents are notified in MJ. */
export function ResolveScheduleInvitees(participants: readonly MeetingParticipantInput[]): MeetingScheduleInvitee[] {
  const seen = new Set<string>();
  const invitees: MeetingScheduleInvitee[] = [];
  for (const p of participants) {
    const email = p.ExternalEmail?.trim();
    if (!email || p.UserID || p.AgentID || seen.has(email.toLowerCase())) {
      continue;
    }
    seen.add(email.toLowerCase());
    invitees.push({ Email: email, DisplayName: p.ExternalName?.trim() || null, Role: 'Attendee' });
  }
  return invitees;
}

/**
 * `mj-meeting-schedule-form` — the ONE calm, modal-friendly MJ Meet scheduling form, used for both **Create** and
 * **Edit** so time zones, participants, access policy, recording policy, the AI co-host preset and the linked MJ record
 * behave identically in both flows. `<mj-meet-schedule-panel>` wraps it for the create flow.
 *
 * - `Mode` (`'create' | 'edit'`; defaults to `'edit'` when `ExistingMeeting` / legacy `Meeting` is set) +
 *   `ExistingMeeting` seed the draft.
 * - Times are entered in an explicit IANA zone (defaults to the viewer's local zone) and confirmed in local time.
 * - After a successful save the form switches to a rich confirmation (local-time window, invitee delivery status,
 *   join link with copy, `.ics` download, `Done` / `Join now`). It NEVER routes anywhere itself: `Done` emits
 *   {@link Done}; only an explicit `Join now` click emits {@link JoinRequested}.
 */
@Component({
  selector: 'mj-meeting-schedule-form',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CommonModule, FormsModule, MJButtonDirective, MJMeetingParticipantPickerComponent],
  template: `
    <div class="mj-mtg-form" data-testid="meeting-schedule-form" [attr.data-mode]="EffectiveMode">
      @if (Phase === 'confirmation' && Confirmation; as conf) {
        <div class="mj-mtg-form__confirmation" data-testid="schedule-confirmation" role="status" aria-live="polite">
          <div class="mj-mtg-form__confirm-head">
            <span class="mj-mtg-form__confirm-icon"><i class="fa-solid fa-circle-check" aria-hidden="true"></i></span>
            <div>
              <h2 class="mj-mtg-form__title">{{ conf.Mode === 'edit' ? 'Changes saved' : 'Meeting scheduled' }}</h2>
              <p class="mj-mtg-form__subtitle" data-testid="schedule-confirmation-title">{{ conf.Meeting.Title }}</p>
            </div>
          </div>

          <div class="mj-mtg-form__confirm-grid">
            <div class="mj-mtg-form__confirm-row">
              <i class="fa-regular fa-clock" aria-hidden="true"></i>
              <div>
                <div data-testid="schedule-confirmation-time">{{ conf.LocalRangeLabel }} <span class="mj-mtg-form__muted">(your local time)</span></div>
                @if (conf.MeetingZoneRangeLabel) {
                  <div class="mj-mtg-form__muted" data-testid="schedule-confirmation-meeting-zone">{{ conf.MeetingZoneRangeLabel }}</div>
                }
              </div>
            </div>

            @if (conf.JoinUrl) {
              <div class="mj-mtg-form__confirm-row">
                <i class="fa-solid fa-link" aria-hidden="true"></i>
                <div class="mj-mtg-form__link-row">
                  <input class="mj-mtg-form__input mj-mtg-form__link-input" readonly [value]="conf.JoinUrl" aria-label="Join link" data-testid="schedule-confirmation-join-url" />
                  <button mjButton type="button" Variant="outline" Size="sm" data-testid="schedule-confirmation-copy" (click)="CopyJoinUrl()">
                    <i class="fa-regular fa-copy" aria-hidden="true"></i> {{ JoinUrlCopied ? 'Copied' : 'Copy' }}
                  </button>
                </div>
              </div>
            }

            <div class="mj-mtg-form__confirm-row">
              <i class="fa-solid fa-user-group" aria-hidden="true"></i>
              <div class="mj-mtg-form__recipients">
                @if (conf.Recipients.length === 0) {
                  <span class="mj-mtg-form__muted" data-testid="schedule-confirmation-no-invitees">No one else invited yet — share the join link or .ics.</span>
                } @else {
                  @for (r of conf.Recipients; track r.Label + r.Kind; let i = $index) {
                    <div class="mj-mtg-form__recipient" [attr.data-status]="r.Status" [attr.data-testid]="'schedule-confirmation-recipient-' + i">
                      <span class="mj-mtg-form__recipient-name">{{ r.Label }}</span>
                      <span class="mj-mtg-form__recipient-status mj-mtg-form__recipient-status--{{ r.Status }}">
                        @switch (r.Status) {
                          @case ('sending') { <i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i> }
                          @case ('sent') { <i class="fa-solid fa-check" aria-hidden="true"></i> }
                          @case ('notified') { <i class="fa-solid fa-bell" aria-hidden="true"></i> }
                          @case ('failed') { <i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i> }
                          @default { <i class="fa-solid fa-minus" aria-hidden="true"></i> }
                        }
                        {{ r.StatusLabel }}
                      </span>
                    </div>
                  }
                }
                @if (InviteStatusMessage) {
                  <div class="mj-mtg-form__muted" data-testid="schedule-confirmation-invite-note">{{ InviteStatusMessage }}</div>
                }
              </div>
            </div>
          </div>

          <!-- Affirmative LEFT, secondary actions RIGHT (MJ dialog convention). -->
          <div class="mj-mtg-form__actions">
            <button mjButton type="button" Variant="primary" data-testid="schedule-confirmation-done" (click)="OnDone()">
              <i class="fa-solid fa-check" aria-hidden="true"></i> Done
            </button>
            <button mjButton type="button" Variant="outline" data-testid="schedule-confirmation-ics" (click)="DownloadIcs()">
              <i class="fa-solid fa-calendar-arrow-down" aria-hidden="true"></i> Download .ics
            </button>
            @if (ShowJoinAfterSave) {
              <button mjButton type="button" Variant="flat" data-testid="schedule-confirmation-join" (click)="OnJoinNow()">
                <i class="fa-solid fa-right-to-bracket" aria-hidden="true"></i> Join now
              </button>
            }
          </div>
        </div>
      } @else {
        <div class="mj-mtg-form__header">
          <h2 class="mj-mtg-form__title">
            <i class="fa-regular" [class.fa-calendar-plus]="EffectiveMode === 'create'" [class.fa-pen-to-square]="EffectiveMode === 'edit'" aria-hidden="true"></i>
            {{ EffectiveHeading }}
          </h2>
          <p class="mj-mtg-form__subtitle">{{ EffectiveSubtitle }}</p>
        </div>

        @if (ErrorMessage || ValidationErrors.length > 0) {
          <div class="mj-mtg-form__alert" role="alert" data-testid="schedule-errors">
            <i class="fa-solid fa-circle-exclamation" aria-hidden="true"></i>
            <div>
              @if (ErrorMessage) {
                <div>{{ ErrorMessage }}</div>
              }
              @for (err of ValidationErrors; track err) {
                <div>{{ err }}</div>
              }
            </div>
          </div>
        }

        <form (ngSubmit)="OnSubmit()" class="mj-mtg-form__body">
          <div class="mj-mtg-form__field">
            <label class="mj-mtg-form__label" for="mtg-title">Meeting title</label>
            <input id="mtg-title" type="text" class="mj-mtg-form__input" placeholder="e.g. Q1 Architecture & AI Roadmap" required
              data-testid="schedule-title-input" [(ngModel)]="Title" name="Title" />
          </div>

          <div class="mj-mtg-form__field">
            <label class="mj-mtg-form__label" for="mtg-desc">Agenda <span class="mj-mtg-form__muted">(optional)</span></label>
            <textarea id="mtg-desc" class="mj-mtg-form__input mj-mtg-form__textarea" rows="2" placeholder="Topics, goals, or prep links…"
              [(ngModel)]="Description" name="Description"></textarea>
          </div>

          <fieldset class="mj-mtg-form__section">
            <legend class="mj-mtg-form__legend">When</legend>
            <div class="mj-mtg-form__grid mj-mtg-form__grid--when">
              <div class="mj-mtg-form__field">
                <label class="mj-mtg-form__label" for="mtg-start">Date &amp; start</label>
                <input id="mtg-start" type="datetime-local" class="mj-mtg-form__input" data-testid="schedule-start-input"
                  [(ngModel)]="StartAt" name="StartAt" />
              </div>
              <div class="mj-mtg-form__field">
                <label class="mj-mtg-form__label" for="mtg-duration">Duration</label>
                <select id="mtg-duration" class="mj-mtg-form__input" data-testid="schedule-duration-select" [(ngModel)]="DurationMinutes" name="DurationMinutes">
                  @for (m of EffectiveDurationPresets; track m) {
                    <option [ngValue]="m">{{ FormatDuration(m) }}</option>
                  }
                </select>
              </div>
              <div class="mj-mtg-form__field">
                <label class="mj-mtg-form__label" for="mtg-tz">Time zone</label>
                <select id="mtg-tz" class="mj-mtg-form__input" data-testid="schedule-timezone-select" [ngModel]="TimeZone" (ngModelChange)="OnTimeZoneChanged($event)" name="TimeZone">
                  @for (tz of EffectiveTimeZones; track tz) {
                    <option [value]="tz">{{ TimeZoneOptionLabel(tz) }}</option>
                  }
                </select>
              </div>
            </div>
            @if (StartTimeNotice) {
              <div class="mj-mtg-form__hint" role="status" data-testid="schedule-dst-notice">
                <i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i> {{ StartTimeNotice }}
              </div>
            }
            @if (LocalPreviewLabel) {
              <div class="mj-mtg-form__hint" data-testid="schedule-local-preview">
                <i class="fa-regular fa-clock" aria-hidden="true"></i> {{ LocalPreviewLabel }} in your local time
              </div>
            }
          </fieldset>

          <fieldset class="mj-mtg-form__section">
            <legend class="mj-mtg-form__legend">People</legend>
            <mj-meeting-participant-picker
              [Provider]="ProviderToUse"
              [InitialParticipants]="Participants"
              [KnownUserNames]="KnownUserNames"
              (ParticipantsChange)="OnParticipantsChange($event)"
              (UserAdded)="OnUserAdded($event)">
            </mj-meeting-participant-picker>
          </fieldset>

          <fieldset class="mj-mtg-form__section" data-testid="schedule-cohost-section">
            <legend class="mj-mtg-form__legend">AI co-host</legend>
            <div class="mj-mtg-form__field">
              <label class="mj-mtg-form__label" for="mtg-cohost">Agent</label>
              <select id="mtg-cohost" class="mj-mtg-form__input" data-testid="schedule-cohost-agent" [ngModel]="CoHostAgentID ?? ''" (ngModelChange)="OnCoHostAgentChanged($event)" name="CoHostAgentID">
                <option value="">No AI co-host</option>
                @for (a of CoHostAgentChoices; track a.ID) {
                  <option [value]="a.ID">{{ a.Name }}</option>
                }
              </select>
            </div>
            @if (CoHostAgentID) {
              <div class="mj-mtg-form__behavior-grid" role="radiogroup" aria-label="AI co-host behavior">
                @for (preset of BehaviorPresets; track preset.Mode) {
                  <button type="button" mjButton Size="sm" role="radio"
                    [attr.aria-checked]="preset.Mode === CoHostBehaviorMode"
                    [Variant]="preset.Mode === CoHostBehaviorMode ? 'primary' : 'secondary'"
                    [attr.data-testid]="'schedule-behavior-' + preset.Mode"
                    (click)="OnCoHostBehaviorChanged(preset.Mode)">
                    <i [class]="preset.Icon" aria-hidden="true"></i>
                    <span>{{ preset.Label }}</span>
                    <small>{{ preset.Hint }}</small>
                  </button>
                }
              </div>
              <div class="mj-mtg-form__hint" data-testid="schedule-behavior-note">
                <i class="fa-solid fa-circle-info" aria-hidden="true"></i>
                This behavior is your own preference as host: it applies when you launch the meeting.
              </div>
            }
          </fieldset>

          <fieldset class="mj-mtg-form__section">
            <legend class="mj-mtg-form__legend">Access &amp; recording</legend>
            <div class="mj-mtg-form__grid">
              <div class="mj-mtg-form__field">
                <label class="mj-mtg-form__label" for="mtg-access">Who can join</label>
                <select id="mtg-access" class="mj-mtg-form__input" data-testid="schedule-access-policy" [(ngModel)]="AccessPolicy" name="AccessPolicy">
                  <option value="AuthenticatedOnly">Signed-in teammates</option>
                  <option value="InvitedOnly">Invited people only</option>
                  <option value="Passcode">Guests with join code + passcode</option>
                  <option value="MagicLink">Guests with a magic link</option>
                  <option value="Open">Anyone with the join code</option>
                </select>
              </div>
              <div class="mj-mtg-form__field">
                <label class="mj-mtg-form__label" for="mtg-rec">Recording</label>
                <select id="mtg-rec" class="mj-mtg-form__input" data-testid="schedule-recording-policy" [(ngModel)]="RecordingPolicy" name="RecordingPolicy">
                  <option value="Off">Recording off</option>
                  <option value="Allowed">Recording allowed (host starts it)</option>
                  <option value="Automatic">Automatic recording (announced)</option>
                </select>
              </div>
              <div class="mj-mtg-form__field">
                <label class="mj-mtg-form__label" for="mtg-share-policy">Screen sharing</label>
                <select id="mtg-share-policy" class="mj-mtg-form__input" data-testid="schedule-share-policy" [(ngModel)]="ScreenSharePolicy" name="ScreenSharePolicy">
                  <option value="Everyone">Everyone</option>
                  <option value="HostOnly">Host only</option>
                  <option value="Disabled">Disabled</option>
                </select>
              </div>
              @if (ShowsPasscode) {
                <div class="mj-mtg-form__field">
                  <label class="mj-mtg-form__label" for="mtg-passcode">
                    {{ ExistingMeeting?.HasPasscode ? 'New passcode (optional)' : 'Passcode (' + MinPasscodeLength + '+ characters)' }}
                  </label>
                  <input id="mtg-passcode" type="password" class="mj-mtg-form__input" data-testid="schedule-passcode-input"
                    placeholder="Passcode for external guests" [(ngModel)]="Passcode" name="Passcode" />
                </div>
              }
            </div>
            <label class="mj-mtg-form__toggle">
              <input type="checkbox" data-testid="schedule-waiting-room-toggle" [(ngModel)]="WaitingRoomEnabled" name="WaitingRoomEnabled" />
              <span>Hold people in a waiting room until the host admits them</span>
            </label>
            <label class="mj-mtg-form__toggle">
              <input type="checkbox" data-testid="schedule-dialin-toggle" [ngModel]="AllowPhoneDialIn" (ngModelChange)="OnDialInToggled($event)" name="AllowPhoneDialIn" />
              <span>Allow phone dial-in</span>
            </label>
            @if (AllowPhoneDialIn) {
              <div class="mj-mtg-form__field mj-mtg-form__nested">
                @if (LoadingPhoneNumbers) {
                  <div class="mj-mtg-form__hint">Loading available numbers…</div>
                } @else if (PhoneNumbers.length === 0) {
                  <div class="mj-mtg-form__hint mj-mtg-form__hint--warn">No dial-in numbers are configured; the server assigns a default number if one exists.</div>
                } @else {
                  <label class="mj-mtg-form__label" for="mtg-phone">Dial-in number</label>
                  <select id="mtg-phone" class="mj-mtg-form__input" [(ngModel)]="SelectedPhoneNumberID" name="SelectedPhoneNumberID">
                    @for (p of PhoneNumbers; track p.ID) {
                      <option [value]="p.ID">{{ p.Number }} {{ p.Label ? '(' + p.Label + ')' : '' }}</option>
                    }
                  </select>
                }
                <div class="mj-mtg-form__hint">Callers get an automatically generated 6-digit PIN.</div>
              </div>
            }
          </fieldset>

          @if (LinkedRecordLabel) {
            <div class="mj-mtg-form__linked" data-testid="schedule-linked-record">
              <span class="mj-mtg-form__linked-chip">
                <i class="fa-solid fa-link" aria-hidden="true"></i>
                <span>Linked to {{ LinkedRecordLabel }}</span>
              </span>
              @if (EffectiveMode === 'create') {
                <button mjButton type="button" Variant="flat" Size="sm" data-testid="schedule-unlink-record" (click)="ClearLinkedRecord()">Remove link</button>
              }
            </div>
          }

          <!-- Affirmative LEFT, Cancel RIGHT (MJ dialog convention). -->
          <div class="mj-mtg-form__actions">
            <button mjButton type="submit" Variant="primary" data-testid="schedule-submit-btn" [disabled]="Saving || !Title.trim()">
              @if (Saving) {
                <i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i> Saving…
              } @else {
                <i class="fa-solid fa-check" aria-hidden="true"></i> {{ EffectiveMode === 'edit' ? 'Save changes' : 'Schedule meeting' }}
              }
            </button>
            @if (ShowCancelButton) {
              <button mjButton type="button" Variant="outline" data-testid="schedule-cancel-btn" [disabled]="Saving" (click)="OnCancel()">Cancel</button>
            }
          </div>
        </form>
      }
    </div>
  `,
  styles: [
    `
      :host {
        display: block;
        width: 100%;
        max-width: 680px;
        margin: 0 auto;
      }
      .mj-mtg-form {
        background: var(--mj-bg-surface);
        border: 1px solid var(--mj-border-default);
        border-radius: var(--mj-radius-lg);
        padding: var(--mj-space-5);
        box-shadow: var(--mj-shadow-sm);
        color: var(--mj-text-primary);
      }
      .mj-mtg-form__header {
        margin-bottom: var(--mj-space-4);
      }
      .mj-mtg-form__title {
        display: flex;
        align-items: center;
        gap: var(--mj-space-2);
        margin: 0;
        font-size: var(--mj-text-lg);
        font-weight: var(--mj-font-semibold);
        color: var(--mj-text-primary);
      }
      .mj-mtg-form__title i {
        color: var(--mj-brand-primary);
      }
      .mj-mtg-form__subtitle {
        margin: var(--mj-space-1) 0 0;
        font-size: var(--mj-text-sm);
        color: var(--mj-text-secondary);
      }
      .mj-mtg-form__muted {
        color: var(--mj-text-muted);
        font-size: var(--mj-text-xs);
      }
      .mj-mtg-form__alert {
        display: flex;
        gap: var(--mj-space-2);
        padding: var(--mj-space-2) var(--mj-space-3);
        border-radius: var(--mj-radius-md);
        margin-bottom: var(--mj-space-3);
        font-size: var(--mj-text-sm);
        background: var(--mj-status-error-bg);
        color: var(--mj-status-error-text);
        border: 1px solid var(--mj-status-error-border);
      }
      .mj-mtg-form__body {
        display: flex;
        flex-direction: column;
        gap: var(--mj-space-3);
      }
      .mj-mtg-form__field {
        display: flex;
        flex-direction: column;
        gap: var(--mj-space-1);
        min-width: 0;
      }
      .mj-mtg-form__label {
        font-size: var(--mj-text-sm);
        font-weight: var(--mj-font-medium);
        color: var(--mj-text-primary);
      }
      .mj-mtg-form__input {
        width: 100%;
        box-sizing: border-box;
        padding: var(--mj-space-2) var(--mj-space-3);
        border: 1px solid var(--mj-border-default);
        border-radius: var(--mj-radius-md);
        font-size: var(--mj-text-sm);
        background: var(--mj-bg-surface);
        color: var(--mj-text-primary);
      }
      .mj-mtg-form__input:focus {
        outline: 2px solid var(--mj-border-focus);
        outline-offset: 1px;
      }
      /* Inputs, selects and the Agenda textarea use the UI's sans-serif font, never the browser's monospace default. */
      .mj-mtg-form__input {
        font-family: inherit;
      }
      /* Selects keep room for their native arrow and ellipsize a long option instead of clipping it mid-word. */
      select.mj-mtg-form__input {
        padding-right: var(--mj-space-8, 32px);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .mj-mtg-form__textarea {
        resize: vertical;
        font-family: inherit;
        line-height: 1.45;
      }
      .mj-mtg-form__section {
        display: flex;
        flex-direction: column;
        gap: var(--mj-space-2);
        margin: 0;
        padding: var(--mj-space-3) 0 0;
        border: 0;
        border-top: 1px solid var(--mj-border-subtle);
      }
      .mj-mtg-form__legend {
        padding: 0 0 var(--mj-space-1);
        font-size: var(--mj-text-xs);
        font-weight: var(--mj-font-semibold);
        text-transform: uppercase;
        letter-spacing: 0.06em;
        color: var(--mj-text-muted);
      }
      .mj-mtg-form__grid {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: var(--mj-space-3);
      }
      /* Give Duration enough room for "90 min" / "2 hours" and Time zone enough for "America/Los_Angeles (local)". */
      .mj-mtg-form__grid--when {
        grid-template-columns: minmax(0, 1.35fr) minmax(116px, 0.85fr) minmax(0, 1.55fr);
      }
      @media (max-width: 560px) {
        .mj-mtg-form__grid,
        .mj-mtg-form__grid--when {
          grid-template-columns: minmax(0, 1fr);
        }
      }
      .mj-mtg-form__behavior-grid {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: var(--mj-space-2);
      }
      /* Behavior chips are stacked icon/label/hint cards: wrapper-scoped so mjButton defaults stay intact elsewhere. */
      .mj-mtg-form__behavior-grid > button {
        flex-direction: column;
        height: auto;
        padding: var(--mj-space-2);
        gap: var(--mj-space-1);
        white-space: normal;
      }
      .mj-mtg-form__behavior-grid small {
        font-size: var(--mj-text-xs);
        opacity: 0.85;
      }
      .mj-mtg-form__toggle {
        display: inline-flex;
        align-items: center;
        gap: var(--mj-space-2);
        font-size: var(--mj-text-sm);
        color: var(--mj-text-primary);
        cursor: pointer;
      }
      .mj-mtg-form__nested {
        margin-left: var(--mj-space-5);
      }
      .mj-mtg-form__hint {
        display: flex;
        align-items: center;
        gap: var(--mj-space-1);
        font-size: var(--mj-text-xs);
        color: var(--mj-text-secondary);
      }
      .mj-mtg-form__hint--warn {
        color: var(--mj-status-warning-text);
      }
      .mj-mtg-form__linked {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--mj-space-2);
      }
      .mj-mtg-form__linked-chip {
        display: inline-flex;
        align-items: center;
        gap: var(--mj-space-1);
        padding: var(--mj-space-1) var(--mj-space-2);
        border-radius: var(--mj-radius-full);
        font-size: var(--mj-text-xs);
        background: color-mix(in srgb, var(--mj-brand-primary) 10%, var(--mj-bg-surface));
        color: var(--mj-brand-primary);
      }
      .mj-mtg-form__actions {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--mj-space-2);
        margin-top: var(--mj-space-4);
        padding-top: var(--mj-space-3);
        border-top: 1px solid var(--mj-border-subtle);
      }
      .mj-mtg-form__confirmation {
        display: flex;
        flex-direction: column;
        gap: var(--mj-space-4);
      }
      .mj-mtg-form__confirm-head {
        display: flex;
        align-items: center;
        gap: var(--mj-space-3);
      }
      .mj-mtg-form__confirm-icon {
        font-size: var(--mj-text-2xl);
        color: var(--mj-status-success);
      }
      .mj-mtg-form__confirm-grid {
        display: flex;
        flex-direction: column;
        gap: var(--mj-space-3);
        padding: var(--mj-space-3) var(--mj-space-4);
        border-radius: var(--mj-radius-md);
        background: var(--mj-bg-surface-card);
        border: 1px solid var(--mj-border-subtle);
      }
      .mj-mtg-form__confirm-row {
        display: grid;
        grid-template-columns: 20px minmax(0, 1fr);
        gap: var(--mj-space-2);
        align-items: start;
        font-size: var(--mj-text-sm);
      }
      .mj-mtg-form__confirm-row > i {
        padding-top: 2px;
        color: var(--mj-text-muted);
      }
      .mj-mtg-form__link-row {
        display: flex;
        gap: var(--mj-space-2);
      }
      .mj-mtg-form__link-input {
        flex: 1 1 auto;
        font-family: var(--mj-font-mono, monospace);
        font-size: var(--mj-text-xs);
      }
      .mj-mtg-form__recipients {
        display: flex;
        flex-direction: column;
        gap: var(--mj-space-1);
      }
      .mj-mtg-form__recipient {
        display: flex;
        justify-content: space-between;
        gap: var(--mj-space-2);
      }
      .mj-mtg-form__recipient-name {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .mj-mtg-form__recipient-status {
        display: inline-flex;
        align-items: center;
        gap: var(--mj-space-1);
        font-size: var(--mj-text-xs);
        color: var(--mj-text-secondary);
        white-space: nowrap;
      }
      .mj-mtg-form__recipient-status--sent,
      .mj-mtg-form__recipient-status--notified {
        color: var(--mj-status-success-text);
      }
      .mj-mtg-form__recipient-status--failed {
        color: var(--mj-status-error-text);
      }
    `,
  ],
})
export class MJMeetingScheduleFormComponent extends BaseAngularComponent implements OnInit, OnDestroy {
  private readonly cdr = inject(ChangeDetectorRef, { optional: true });
  private _existingMeeting: MeetingInfo | null = null;
  private linkCleared = false;
  private phoneNumbersLoaded = false;
  private loadedAgentOptions: readonly MeetAgentOption[] = [];
  private copiedTimer: ReturnType<typeof setTimeout> | null = null;
  /** The agents on the roster when editing began, so replacing or clearing the AI co-host removes the old one. */
  private initialAgentIDs: string[] = [];
  /** Whether `ngOnInit` has seeded the draft (later identity changes re-seed it). */
  private initialized = false;
  /**
   * Draft generation: bumped every time the draft is re-seeded for a different meeting. An in-flight save captured the
   * generation it started under and never applies its completion state to a different meeting's draft.
   */
  private draftGeneration = 0;

  /** `'create'` or `'edit'`; when omitted the form edits {@link ExistingMeeting} if one is set, else creates. */
  @Input() Mode: MeetScheduleFormMode | null = null;
  /** The meeting being edited (seeds the draft; a different meeting re-seeds the whole draft). */
  @Input() set ExistingMeeting(value: MeetingInfo | null | undefined) {
    this.setExistingMeeting(value ?? null);
  }
  get ExistingMeeting(): MeetingInfo | null {
    return this._existingMeeting;
  }
  /** Legacy alias of {@link ExistingMeeting} (kept so existing `[Meeting]` bindings keep editing). */
  @Input() set Meeting(value: MeetingInfo | null | undefined) {
    this.setExistingMeeting(value ?? null);
  }
  get Meeting(): MeetingInfo | null {
    return this._existingMeeting;
  }
  /** Optional create-mode seed (title, agenda, start, duration, zone, policies, invitees). */
  @Input() InitialDraft: Partial<MeetingScheduleDraft> | null = null;
  /** Entity ID of the MJ record the new meeting links to (create mode). */
  @Input() SourceEntityID: string | null = null;
  /** Record ID of the MJ record the new meeting links to (create mode). */
  @Input() SourceRecordID: string | null = null;
  /** Display name of the linked record's entity (resolved from metadata when omitted). */
  @Input() SourceEntityName: string | null = null;
  /** Human label of the linked record. */
  @Input() SourceRecordLabel: string | null = null;
  /** Public base URL used to build absolute `/meet/<code>` join links. */
  @Input() PublicBaseUrl: string | null = null;
  /** Whether external invitees get `.ics` calendar invites through {@link InviteSender}. */
  @Input() SendCalendarInvites = true;
  /** Optional host callback that emails `.ics` invites (e.g. via MJ Communication). */
  @Input() InviteSender: MeetIcsInviteSender | null = null;
  /** Injection seam for the meeting client (tests / custom transports). */
  @Input() MeetingClientOverride: GraphQLMeetingClient | null = null;
  /** Show the confirmation state after a save (default). When `false` the host handles post-save UX. */
  @Input() ShowConfirmation = true;
  /** Whether the confirmation offers `Join now` (an explicit, user-initiated join — never automatic). */
  @Input() ShowJoinAfterSave = true;
  /** Whether the form renders its Cancel button. */
  @Input() ShowCancelButton = true;
  /** Heading override (defaults to `Schedule meeting` / `Edit meeting`). */
  @Input() Heading: string | null = null;
  /** Subtitle override. */
  @Input() Subtitle: string | null = null;
  /** AI co-host choices; when `null` the form loads the agent catalog from the provider's AI engine cache. */
  @Input() AgentOptions: readonly MeetAgentOption[] | null = null;
  /** Time zones offered (the viewer's own zone and the edited meeting's zone are always added). */
  @Input() TimeZones: readonly string[] = COMMON_MEETING_TIMEZONES;
  /** Duration presets in minutes. */
  @Input() DurationPresets: readonly number[] = MEETING_DURATION_PRESET_MINUTES;

  /** Emits the persisted meeting after a successful create or update. */
  @Output() MeetingSaved = new EventEmitter<MeetingInfo>();
  /** Emits when the user cancels the form. */
  @Output() Cancelled = new EventEmitter<void>();
  /** Cancelable: fires before a create/update is persisted. */
  @Output() BeforeSave = new EventEmitter<BeforeMeetSchedulePersistEventArgs>();
  /** Fires after persistence and invite delivery. */
  @Output() AfterSave = new EventEmitter<AfterMeetSchedulePersistEventArgs>();
  /** Fires when the user clicks Done on the confirmation (return to where they came from — never the lobby). */
  @Output() Done = new EventEmitter<MeetingInfo>();
  /** Fires only when the user explicitly clicks `Join now` on the confirmation. */
  @Output() JoinRequested = new EventEmitter<MeetJoinRequestedEventArgs>();
  /** Fires after the confirmation's `.ics` download. */
  @Output() IcsDownloaded = new EventEmitter<AfterDownloadMeetingIcsEventArgs>();

  public Title = '';
  public Description = '';
  /** Wall-clock start (`YYYY-MM-DDTHH:mm`) interpreted in {@link TimeZone}. */
  public StartAt = '';
  public DurationMinutes: number = DEFAULT_MEETING_DURATION_MINUTES;
  public TimeZone: string = GetLocalTimeZone() ?? 'UTC';
  public AllowPhoneDialIn = false;
  public SelectedPhoneNumberID = '';
  public RecordingPolicy: MJMeetingEntity['RecordingPolicy'] = 'Allowed';
  public AccessPolicy: MJMeetingEntity['AccessPolicy'] = 'AuthenticatedOnly';
  public ScreenSharePolicy: MJMeetingEntity['ScreenSharePolicy'] = 'Everyone';
  public ChatPolicy: MJMeetingEntity['ChatPolicy'] = 'Everyone';
  public WaitingRoomEnabled = false;
  public Passcode = '';
  public Participants: MeetingParticipantInput[] = [];
  public KnownUserNames: Array<{ UserID: string; Name: string }> = [];
  /** AI co-host (target agent) for the meeting, or `null` for none. */
  public CoHostAgentID: string | null = null;
  /** AI co-host behavior preset. */
  public CoHostBehaviorMode: MeetAgentBehaviorMode = DEFAULT_MEET_AGENT_BEHAVIOR_MODE;

  public PhoneNumbers: DialInPhoneNumberInfo[] = [];
  public LoadingPhoneNumbers = false;
  public Saving = false;
  public ErrorMessage: string | null = null;
  public ValidationErrors: string[] = [];
  public Phase: MeetScheduleFormPhase = 'form';
  public Confirmation: MeetScheduleConfirmation | null = null;
  /** Summary of calendar-invite delivery (e.g. `Calendar invite sent to 2 recipient(s).`). */
  public InviteStatusMessage: string | null = null;
  public JoinUrlCopied = false;
  public readonly BehaviorPresets: ReadonlyArray<MeetAgentBehaviorPreset> = MEET_AGENT_BEHAVIOR_PRESETS;
  public readonly LocalTimeZone: string | undefined = GetLocalTimeZone();
  public readonly MinPasscodeLength = MIN_MEETING_PASSCODE_LENGTH;

  /** Resolved form mode. */
  public get EffectiveMode(): MeetScheduleFormMode {
    return this.Mode ?? (this._existingMeeting ? 'edit' : 'create');
  }

  public get EffectiveHeading(): string {
    return this.Heading?.trim() || (this.EffectiveMode === 'edit' ? 'Edit meeting' : 'Schedule meeting');
  }

  public get EffectiveSubtitle(): string {
    if (this.Subtitle?.trim()) {
      return this.Subtitle.trim();
    }
    return this.EffectiveMode === 'edit'
      ? 'Update the time, people, access, and how the AI co-host helps.'
      : 'Pick a time, invite people, and choose how the AI co-host helps.';
  }

  /** Zones offered: the configured list plus the viewer's zone and the current choice. */
  /** A time zone's option label: the viewer's own zone carries a short "(local)" suffix so it never clips. */
  public TimeZoneOptionLabel(timeZone: string): string {
    return timeZone === this.LocalTimeZone ? `${timeZone} (local)` : timeZone;
  }

  public get EffectiveTimeZones(): readonly string[] {
    const zones = [...this.TimeZones];
    for (const extra of [this.TimeZone, this.LocalTimeZone]) {
      if (extra && !zones.includes(extra)) {
        zones.unshift(extra);
      }
    }
    return zones;
  }

  /** Duration presets plus the current (possibly custom) duration. */
  public get EffectiveDurationPresets(): readonly number[] {
    return this.DurationPresets.includes(this.DurationMinutes)
      ? this.DurationPresets
      : [...this.DurationPresets, this.DurationMinutes].sort((a, b) => a - b);
  }

  /** Agents offered as AI co-host. */
  public get CoHostAgentChoices(): readonly MeetAgentOption[] {
    const options = this.AgentOptions ?? this.loadedAgentOptions;
    const current = this.CoHostAgentID;
    if (current && !options.some((a) => UUIDsEqual(a.ID, current))) {
      return [{ ID: current, Name: 'Current AI co-host' }, ...options];
    }
    return options;
  }

  /** Whether the passcode field shows for the current access policy. */
  public get ShowsPasscode(): boolean {
    return PASSCODE_ACCESS_POLICIES.includes(this.AccessPolicy);
  }

  /** The chosen window rendered in the viewer's local zone, or `''` when the start is not valid yet. */
  public get LocalPreviewLabel(): string {
    const start = this.resolveStartUtc();
    return start ? FormatMeetingRange(start, ComputeMeetingEndDate(start, this.DurationMinutes)) : '';
  }

  /**
   * A daylight-saving warning for the picked start: a time the clocks skip cannot be scheduled (the form refuses it
   * instead of silently moving it), and a time that occurs twice uses its first occurrence. `null` otherwise.
   */
  public get StartTimeNotice(): string | null {
    const check = CheckWallClockInTimeZone(this.StartAt, this.TimeZone);
    if (check.Kind === 'nonexistent') {
      return DescribeNonexistentWallClock(this.TimeZone);
    }
    if (check.Kind === 'ambiguous') {
      return `That time happens twice in ${this.TimeZone} (the clocks fall back); the first occurrence is used.`;
    }
    return null;
  }

  /** The picked start as a UTC instant, validated by the local → UTC → local round trip (`null` in a DST gap). */
  private resolveStartUtc(): Date | null {
    const check = CheckWallClockInTimeZone(this.StartAt, this.TimeZone);
    if (check.Kind === 'nonexistent') {
      return null;
    }
    return check.Utc ?? LocalDateTimeInTimeZoneToUtc(this.StartAt, this.TimeZone);
  }

  public ngOnDestroy(): void {
    if (this.copiedTimer) {
      clearTimeout(this.copiedTimer);
      this.copiedTimer = null;
    }
  }

  /** `Deals: Acme Q4 Renewal`-style label of the linked MJ record, or `null` when not linked. */
  public get LinkedRecordLabel(): string | null {
    const link = this.resolveLink();
    if (!link.EntityID && !link.RecordID) {
      return null;
    }
    const entityName = this.SourceEntityName?.trim() || this.resolveEntityName(link.EntityID) || 'MJ record';
    const recordLabel = this.SourceRecordLabel?.trim();
    return recordLabel ? `${entityName}: ${recordLabel}` : entityName;
  }

  ngOnInit(): void {
    this.seedDraft();
    this.initialized = true;
    if (this.AllowPhoneDialIn) {
      void this.LoadPhoneNumbers();
    }
    if (!this.AgentOptions) {
      void this.loadAgentCatalog();
    }
  }

  /** Formats a duration preset (`30 min`, `1 hr`, `1 hr 30 min`). */
  public FormatDuration(minutes: number): string {
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    if (hours === 0) {
      return `${rest} min`;
    }
    return rest === 0 ? `${hours} hr` : `${hours} hr ${rest} min`;
  }

  /** Keeps the wall-clock start when the zone changes (the user picks "2 PM in that zone"). */
  public OnTimeZoneChanged(timeZone: string): void {
    this.TimeZone = timeZone;
    this.cdr?.markForCheck();
  }

  public OnDialInToggled(enabled: boolean): void {
    this.AllowPhoneDialIn = enabled;
    if (enabled && !this.phoneNumbersLoaded) {
      void this.LoadPhoneNumbers();
    }
    this.cdr?.markForCheck();
  }

  /**
   * The AI co-host dropdown changed. The previous co-host leaves the roster (it was replaced or cleared); every other
   * agent — e.g. one added through the People picker — stays exactly as the user left it.
   */
  public OnCoHostAgentChanged(agentId: string | null): void {
    const next = agentId?.trim() ? agentId.trim() : null;
    const previous = this.CoHostAgentID;
    if (previous && (!next || !UUIDsEqual(previous, next))) {
      this.Participants = RemoveFirstAgentSeat(this.Participants, previous);
    }
    this.CoHostAgentID = next;
    this.cdr?.markForCheck();
  }

  public OnCoHostBehaviorChanged(mode: MeetAgentBehaviorMode): void {
    this.CoHostBehaviorMode = mode;
    this.cdr?.markForCheck();
  }

  /** Drops the link to the source MJ record (create mode). */
  public ClearLinkedRecord(): void {
    this.linkCleared = true;
    this.cdr?.markForCheck();
  }

  public async LoadPhoneNumbers(): Promise<void> {
    this.LoadingPhoneNumbers = true;
    this.cdr?.markForCheck();
    try {
      this.PhoneNumbers = await this.resolveMeetingClient().AvailableDialInPhoneNumbers();
      this.phoneNumbersLoaded = true;
      if (!this.SelectedPhoneNumberID && this.PhoneNumbers.length > 0) {
        this.SelectedPhoneNumberID = this.PhoneNumbers[0].ID;
      }
    } catch {
      this.PhoneNumbers = [];
    } finally {
      this.LoadingPhoneNumbers = false;
      this.cdr?.markForCheck();
    }
  }

  /** Remembers an added teammate's name for the confirmation roster. */
  public OnUserAdded(user: { UserID: string; Name: string }): void {
    this.KnownUserNames = [...this.KnownUserNames, user];
  }

  public OnParticipantsChange(updated: MeetingParticipantInput[]): void {
    this.Participants = updated;
    this.cdr?.markForCheck();
  }

  /** Validates the form and persists it (create or update). */
  public async OnSubmit(): Promise<void> {
    const plan = this.buildPlanFromForm();
    if (!plan) {
      this.cdr?.markForCheck();
      return;
    }
    await this.persist(plan);
  }

  /**
   * Persists a pre-validated L0 scheduling draft (create mode) — the entry point used by `<mj-meet-schedule-panel>`'s
   * legacy `OnL1ScheduleSubmitted`. External invitees are clamped to `Attendee`; the passcode is kept only for the
   * `Passcode` access policy.
   */
  public async SubmitScheduleDraft(draft: MeetingScheduleDraft, startUtc: Date, endUtc: Date): Promise<MeetingInfo | null> {
    const participants: MeetingParticipantInput[] = draft.Invitees.map((inv) => ({
      ExternalEmail: inv.Email,
      ExternalName: inv.DisplayName ?? undefined,
      Role: inv.Role === 'Host' ? 'Attendee' : (inv.Role ?? 'Attendee'),
    }));
    const passcode = draft.AccessPolicy === 'Passcode' ? draft.Passcode?.trim() || undefined : undefined;
    return this.persist({
      Draft: draft,
      StartUtc: startUtc,
      EndUtc: endUtc,
      Participants: this.withCoHost(participants),
      Passcode: passcode,
      DialInPhoneNumberID: undefined,
    });
  }

  public OnCancel(): void {
    this.Cancelled.emit();
  }

  /** Confirmation `Done`: hands control back to the host (which returns to where the user came from). */
  public OnDone(): void {
    const meeting = this.Confirmation?.Meeting;
    if (meeting) {
      this.Done.emit(meeting);
    }
  }

  /** Confirmation `Join now`: an explicit user request to enter the meeting. */
  public OnJoinNow(): void {
    const conf = this.Confirmation;
    if (conf) {
      this.JoinRequested.emit(new MeetJoinRequestedEventArgs(conf.Meeting.ID, conf.Meeting.JoinCode ?? null, conf.JoinUrl));
    }
  }

  /** Downloads the confirmation's `.ics` invite. */
  public DownloadIcs(): void {
    const conf = this.Confirmation;
    if (!conf) {
      return;
    }
    TriggerIcsFileDownload(conf.IcsContent, conf.IcsFileName);
    this.IcsDownloaded.emit(new AfterDownloadMeetingIcsEventArgs(conf.IcsContent, conf.IcsFileName, conf.Meeting.Title));
  }

  /** Copies the join link and flashes `Copied`. */
  public async CopyJoinUrl(): Promise<boolean> {
    const url = this.Confirmation?.JoinUrl;
    if (!url || typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
      return false;
    }
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      return false;
    }
    this.JoinUrlCopied = true;
    this.cdr?.markForCheck();
    if (this.copiedTimer) {
      clearTimeout(this.copiedTimer);
    }
    this.copiedTimer = setTimeout(() => {
      this.JoinUrlCopied = false;
      this.copiedTimer = null;
      this.cdr?.markForCheck();
    }, COPIED_FLASH_MS);
    return true;
  }

  /** Returns from the confirmation to a fresh form (e.g. to schedule another meeting). */
  public ResetToForm(): void {
    this.Phase = 'form';
    this.Confirmation = null;
    this.InviteStatusMessage = null;
    this.cdr?.markForCheck();
  }

  // ---------------------------------------------------------------------------
  // Seeding
  // ---------------------------------------------------------------------------

  /**
   * Tracks the meeting being edited. When the identity changes after the draft was seeded (Angular reuses this form
   * when navigation goes straight from editing one meeting to another, or between create and edit), the WHOLE draft
   * is re-seeded from the new target, so no field of the previous meeting can ever be saved onto the new one.
   */
  private setExistingMeeting(value: MeetingInfo | null): void {
    const previousId = this._existingMeeting?.ID ?? null;
    const nextId = value?.ID ?? null;
    this._existingMeeting = value;
    const sameIdentity = previousId === nextId || (previousId !== null && nextId !== null && UUIDsEqual(previousId, nextId));
    if (!this.initialized || sameIdentity) {
      return;
    }
    this.draftGeneration++;
    this.resetDraftState();
    this.seedDraft();
    this.cdr?.markForCheck();
  }

  /** Seeds the draft from the edited meeting, or from {@link InitialDraft} for a new one. */
  private seedDraft(): void {
    if (this._existingMeeting) {
      this.seedFromMeeting(this._existingMeeting);
    } else {
      this.seedForCreate();
    }
  }

  /** Returns every draft field to its pristine default (before re-seeding for a different meeting). */
  private resetDraftState(): void {
    this.Title = '';
    this.Description = '';
    this.StartAt = '';
    this.DurationMinutes = DEFAULT_MEETING_DURATION_MINUTES;
    this.TimeZone = GetLocalTimeZone() ?? 'UTC';
    this.AllowPhoneDialIn = false;
    this.SelectedPhoneNumberID = '';
    this.RecordingPolicy = 'Allowed';
    this.AccessPolicy = 'AuthenticatedOnly';
    this.ScreenSharePolicy = 'Everyone';
    this.ChatPolicy = 'Everyone';
    this.WaitingRoomEnabled = false;
    this.Passcode = '';
    this.Participants = [];
    this.KnownUserNames = [];
    this.CoHostAgentID = null;
    this.CoHostBehaviorMode = DEFAULT_MEET_AGENT_BEHAVIOR_MODE;
    this.initialAgentIDs = [];
    this.linkCleared = false;
    this.ErrorMessage = null;
    this.ValidationErrors = [];
    this.InviteStatusMessage = null;
    this.Phase = 'form';
    this.Confirmation = null;
    this.Saving = false;
  }

  private seedFromMeeting(meeting: MeetingInfo): void {
    this.Title = meeting.Title;
    this.Description = meeting.Description || '';
    this.seedSchedule(meeting.ScheduledStartAt ?? null, meeting.ScheduledEndAt ?? null);
    this.AllowPhoneDialIn = meeting.AllowPhoneDialIn;
    this.SelectedPhoneNumberID = meeting.DialInPhoneNumberID || '';
    this.RecordingPolicy = meeting.RecordingPolicy;
    this.AccessPolicy = meeting.AccessPolicy ?? 'AuthenticatedOnly';
    this.ScreenSharePolicy = meeting.ScreenSharePolicy ?? 'Everyone';
    this.ChatPolicy = meeting.ChatPolicy ?? 'Everyone';
    this.WaitingRoomEnabled = Boolean(meeting.WaitingRoomEnabled);
    const roster = meeting.Participants ?? [];
    this.Participants = roster.map((p) => ({
      UserID: p.UserID,
      AgentID: p.AgentID,
      ExternalName: p.ExternalName,
      ExternalEmail: p.ExternalEmail,
      ExternalPhone: p.ExternalPhone,
      Role: p.Role,
    }));
    this.KnownUserNames = roster
      .filter((p) => p.UserID && p.UserName)
      .map((p) => ({ UserID: p.UserID as string, Name: p.UserName as string }));
    this.initialAgentIDs = roster.flatMap((p) => (p.AgentID ? [p.AgentID] : []));
    this.CoHostAgentID = this.initialAgentIDs[0] ?? null;
    this.CoHostBehaviorMode = ReadMeetScheduledAgentBehavior(meeting.ID) ?? DEFAULT_MEET_AGENT_BEHAVIOR_MODE;
  }

  private seedForCreate(): void {
    const draft = this.InitialDraft;
    this.Title = draft?.Title ?? '';
    this.Description = draft?.Description ?? '';
    if (draft?.TimeZone && IsValidIanaTimeZone(draft.TimeZone)) {
      this.TimeZone = draft.TimeZone;
    }
    this.DurationMinutes = draft?.DurationMinutes ?? DEFAULT_MEETING_DURATION_MINUTES;
    const start = draft?.StartAt ? new Date(draft.StartAt) : ComputeNextMeetingSlot(new Date());
    this.StartAt = FormatDateTimeInTimeZone(Number.isFinite(start.getTime()) ? start : ComputeNextMeetingSlot(new Date()), this.TimeZone);
    this.AccessPolicy = draft?.AccessPolicy ?? this.AccessPolicy;
    this.RecordingPolicy = draft?.RecordingPolicy ?? this.RecordingPolicy;
    this.ScreenSharePolicy = draft?.ScreenSharePolicy ?? this.ScreenSharePolicy;
    this.ChatPolicy = draft?.ChatPolicy ?? this.ChatPolicy;
    this.WaitingRoomEnabled = draft?.WaitingRoomEnabled ?? this.WaitingRoomEnabled;
    this.AllowPhoneDialIn = draft?.AllowPhoneDialIn ?? false;
    this.Participants = (draft?.Invitees ?? []).map((inv) => ({
      ExternalEmail: inv.Email,
      ExternalName: inv.DisplayName ?? undefined,
      Role: inv.Role === 'Host' ? 'Attendee' : (inv.Role ?? 'Attendee'),
    }));
  }

  private seedSchedule(startIso: string | null, endIso: string | null): void {
    const start = startIso ? new Date(startIso) : null;
    if (!start || !Number.isFinite(start.getTime())) {
      this.StartAt = FormatDateTimeInTimeZone(ComputeNextMeetingSlot(new Date()), this.TimeZone);
      return;
    }
    this.StartAt = FormatDateTimeInTimeZone(start, this.TimeZone);
    const end = endIso ? new Date(endIso) : null;
    if (end && Number.isFinite(end.getTime()) && end.getTime() > start.getTime()) {
      this.DurationMinutes = Math.round((end.getTime() - start.getTime()) / MS_PER_MINUTE);
    }
  }

  private async loadAgentCatalog(): Promise<void> {
    const provider = this.ProviderToUse;
    if (!provider) {
      return;
    }
    const catalog = await LoadMeetAgentCatalog(provider);
    this.loadedAgentOptions = catalog.Targets;
    this.cdr?.markForCheck();
  }

  // ---------------------------------------------------------------------------
  // Validation & persistence
  // ---------------------------------------------------------------------------

  private buildPlanFromForm(): SchedulePersistPlan | null {
    const errors: string[] = [];
    const title = this.Title.trim();
    if (!title) {
      errors.push('Please enter a meeting title.');
    } else if (title.length > MAX_MEETING_TITLE_LENGTH) {
      errors.push(`Meeting title must be ${MAX_MEETING_TITLE_LENGTH} characters or fewer.`);
    }
    const start = this.resolveStartUtc();
    if (!start) {
      errors.push(this.StartTimeNotice && CheckWallClockInTimeZone(this.StartAt, this.TimeZone).Kind === 'nonexistent'
        ? DescribeNonexistentWallClock(this.TimeZone)
        : 'Please choose a valid start date and time.');
    }
    const duration = Number(this.DurationMinutes);
    if (!Number.isFinite(duration) || duration < MIN_MEETING_DURATION_MINUTES || duration > MAX_MEETING_DURATION_MINUTES) {
      errors.push(`Duration must be between ${MIN_MEETING_DURATION_MINUTES} and ${MAX_MEETING_DURATION_MINUTES} minutes.`);
    }
    const passcode = this.ShowsPasscode ? this.Passcode.trim() : '';
    this.validatePasscode(passcode, errors);
    this.ValidationErrors = errors;
    this.ErrorMessage = null;
    if (errors.length > 0 || !start) {
      return null;
    }
    const end = ComputeMeetingEndDate(start, duration);
    return {
      Draft: this.buildDraft(title, start, end, duration, passcode),
      StartUtc: start,
      EndUtc: end,
      Participants: this.withCoHost(this.Participants),
      Passcode: passcode || undefined,
      DialInPhoneNumberID: this.AllowPhoneDialIn && this.SelectedPhoneNumberID ? this.SelectedPhoneNumberID : undefined,
    };
  }

  private validatePasscode(passcode: string, errors: string[]): void {
    const keepsExisting = this.EffectiveMode === 'edit' && Boolean(this._existingMeeting?.HasPasscode);
    if (this.AccessPolicy === 'Passcode' && !passcode && !keepsExisting) {
      errors.push(`Passcode must be at least ${MIN_MEETING_PASSCODE_LENGTH} characters for guests joining with a passcode.`);
    } else if (passcode && passcode.length < MIN_MEETING_PASSCODE_LENGTH) {
      errors.push(`Passcode must be at least ${MIN_MEETING_PASSCODE_LENGTH} characters.`);
    }
  }

  private buildDraft(title: string, start: Date, end: Date, duration: number, passcode: string): MeetingScheduleDraft {
    return {
      Title: title,
      Description: this.Description.trim() || null,
      StartAt: start.toISOString(),
      EndAt: end.toISOString(),
      DurationMinutes: duration,
      TimeZone: this.TimeZone,
      AccessPolicy: this.AccessPolicy,
      Passcode: passcode || null,
      WaitingRoomEnabled: this.WaitingRoomEnabled,
      RecordingPolicy: this.RecordingPolicy,
      ChatPolicy: this.ChatPolicy,
      ScreenSharePolicy: this.ScreenSharePolicy,
      AllowPhoneDialIn: this.AllowPhoneDialIn,
      Invitees: ResolveScheduleInvitees(this.Participants),
    };
  }

  /**
   * The roster to submit: everyone as edited — people AND every agent still on the roster (a second agent added
   * through the People picker is kept) — plus the chosen AI co-host when it is not already seated. Duplicate seats of
   * the same agent collapse to one. Only agents the user actually removed are dropped (see {@link agentsToRemove}).
   */
  private withCoHost(participants: readonly MeetingParticipantInput[]): MeetingParticipantInput[] {
    const agentId = this.CoHostAgentID;
    const seenAgents = new UUIDSet();
    const roster: MeetingParticipantInput[] = [];
    for (const p of participants) {
      if (p.AgentID) {
        if (seenAgents.Has(p.AgentID)) {
          continue;
        }
        seenAgents.Add(p.AgentID);
      }
      roster.push({ ...p });
    }
    if (agentId && !seenAgents.Has(agentId)) {
      roster.push({ AgentID: agentId, Role: 'Agent' });
    }
    return roster;
  }

  /** Agents seated when editing began that the final roster no longer has: `initial.filter(id => !final.includes(id))`. */
  private agentsToRemove(roster: readonly MeetingParticipantInput[]): string[] {
    const finalAgentIds = new UUIDSet(roster.flatMap((p) => (p.AgentID ? [p.AgentID] : [])));
    return this.initialAgentIDs.filter((id) => !finalAgentIds.Has(id));
  }

  private async persist(plan: SchedulePersistPlan): Promise<MeetingInfo | null> {
    const link = this.resolveLink();
    const before = new BeforeMeetSchedulePersistEventArgs(plan.Draft, plan.StartUtc, plan.EndUtc, link.EntityID, link.RecordID);
    this.BeforeSave.emit(before);
    if (before.Cancel) {
      this.ErrorMessage = before.CancelReason ?? null;
      this.cdr?.markForCheck();
      return null;
    }
    // The identity this save belongs to: if the form is re-targeted mid-flight, its completion is never applied.
    const generation = this.draftGeneration;
    const submittedMeetingId = this._existingMeeting?.ID ?? null;
    this.Saving = true;
    this.ErrorMessage = null;
    this.InviteStatusMessage = null;
    this.cdr?.markForCheck();
    try {
      const saved = await this.saveMeeting(plan, link);
      if (!this.isSaveTargetCurrent(generation, submittedMeetingId)) {
        return saved; // the user moved to another meeting: leave that meeting's draft untouched
      }
      if (!saved) {
        return null;
      }
      await this.completeSave(saved, plan, link, generation);
      return saved;
    } catch (err) {
      if (this.isSaveTargetCurrent(generation, submittedMeetingId)) {
        this.ErrorMessage = err instanceof Error ? err.message : String(err);
      }
      return null;
    } finally {
      if (this.isSaveTargetCurrent(generation, submittedMeetingId)) {
        this.Saving = false;
      }
      this.cdr?.markForCheck();
    }
  }

  /** Whether the form still edits the meeting (and draft generation) a save started under. */
  private isSaveTargetCurrent(generation: number, submittedMeetingId: string | null): boolean {
    if (generation !== this.draftGeneration) {
      return false;
    }
    const currentId = this._existingMeeting?.ID ?? null;
    return currentId === submittedMeetingId || (currentId !== null && submittedMeetingId !== null && UUIDsEqual(currentId, submittedMeetingId));
  }

  private async saveMeeting(plan: SchedulePersistPlan, link: { EntityID: string | null; RecordID: string | null }): Promise<MeetingInfo | null> {
    const client = this.resolveMeetingClient();
    const existing = this._existingMeeting;
    const generation = this.draftGeneration;
    const res =
      this.EffectiveMode === 'edit' && existing
        ? await client.UpdateMeeting(this.buildUpdateInput(existing.ID, plan))
        : await client.CreateMeeting(this.buildCreateInput(plan, link));
    if (generation !== this.draftGeneration) {
      return res.Success ? res.Meeting ?? null : null; // re-targeted mid-flight: report nothing onto the new draft
    }
    if (!res.Success || !res.Meeting) {
      this.ErrorMessage = res.ErrorMessage || (this.EffectiveMode === 'edit' ? 'Failed to update meeting.' : 'Failed to schedule meeting.');
      return null;
    }
    return res.Meeting;
  }

  private buildCreateInput(plan: SchedulePersistPlan, link: { EntityID: string | null; RecordID: string | null }): CreateMeetingInput {
    const draft = plan.Draft;
    return {
      Title: draft.Title.trim(),
      Description: draft.Description?.trim() || undefined,
      ScheduledStartAt: plan.StartUtc,
      ScheduledEndAt: plan.EndUtc,
      AllowPhoneDialIn: draft.AllowPhoneDialIn ?? false,
      DialInPhoneNumberID: plan.DialInPhoneNumberID,
      RecordingPolicy: draft.RecordingPolicy,
      ChatPolicy: draft.ChatPolicy,
      AccessPolicy: draft.AccessPolicy,
      ScreenSharePolicy: draft.ScreenSharePolicy,
      WaitingRoomEnabled: draft.WaitingRoomEnabled,
      Passcode: plan.Passcode,
      SourceEntityID: link.EntityID ?? undefined,
      SourceRecordID: link.RecordID ?? undefined,
      Participants: plan.Participants.length > 0 ? plan.Participants : undefined,
    };
  }

  private buildUpdateInput(meetingId: string, plan: SchedulePersistPlan): UpdateMeetingInput {
    const draft = plan.Draft;
    const removals = this.agentsToRemove(plan.Participants);
    return {
      MeetingID: meetingId,
      Title: draft.Title.trim(),
      Description: draft.Description?.trim() || undefined,
      ScheduledStartAt: plan.StartUtc,
      ScheduledEndAt: plan.EndUtc,
      AllowPhoneDialIn: draft.AllowPhoneDialIn ?? false,
      DialInPhoneNumberID: plan.DialInPhoneNumberID,
      RecordingPolicy: draft.RecordingPolicy,
      ChatPolicy: draft.ChatPolicy,
      AccessPolicy: draft.AccessPolicy,
      ScreenSharePolicy: draft.ScreenSharePolicy,
      WaitingRoomEnabled: draft.WaitingRoomEnabled,
      Passcode: plan.Passcode,
      Participants: plan.Participants,
      ...(removals.length > 0 ? { RemoveAgentIDs: removals } : {}),
    };
  }

  /** Builds the confirmation, delivers calendar invites with live per-invitee feedback, then emits the save events. */
  private async completeSave(
    saved: MeetingInfo,
    plan: SchedulePersistPlan,
    link: { EntityID: string | null; RecordID: string | null },
    generation: number,
  ): Promise<void> {
    // The host's behavior for this meeting's scheduled agent (no DB column: a per-host user setting, applied on launch).
    const coHost = this.coHostChoice();
    void SaveMeetScheduledAgentBehavior(saved.ID, coHost ? coHost.BehaviorMode : null);
    const joinUrl = saved.JoinCode ? FormatMeetingJoinUrl(saved.JoinCode, this.PublicBaseUrl) : null;
    const ics = this.buildIcs(saved, plan, joinUrl);
    const fileName = BuildMeetingIcsFileName(saved.Title);
    const invitees = plan.Draft.Invitees;
    const willSend = this.SendCalendarInvites && Boolean(this.InviteSender) && invitees.length > 0;
    this.Confirmation = {
      Mode: this.EffectiveMode,
      Meeting: saved,
      LocalRangeLabel: FormatMeetingRange(plan.StartUtc, plan.EndUtc),
      MeetingZoneRangeLabel:
        this.TimeZone && this.TimeZone !== this.LocalTimeZone ? `${FormatMeetingRange(plan.StartUtc, plan.EndUtc, this.TimeZone)} (${this.TimeZone})` : null,
      JoinUrl: joinUrl,
      IcsContent: ics,
      IcsFileName: fileName,
      Recipients: this.buildRecipients(plan.Participants, willSend ? 'sending' : 'not_sent'),
    };
    if (this.ShowConfirmation) {
      this.Phase = 'confirmation';
    }
    this.cdr?.markForCheck();
    const inviteSent = willSend ? await this.deliverInvites(saved, ics, fileName, invitees, generation) : false;
    this.MeetingSaved.emit(saved);
    this.AfterSave.emit(new AfterMeetSchedulePersistEventArgs(saved, ics, inviteSent, link.EntityID, link.RecordID, coHost));
  }

  private buildIcs(saved: MeetingInfo, plan: SchedulePersistPlan, joinUrl: string | null): string {
    const user = this.ProviderToUse?.CurrentUser;
    const organizerEmail = user?.Email?.trim() || null;
    const organizerName = user?.Name?.trim() || saved.HostUserName?.trim() || null;
    return BuildMeetingIcs({
      Uid: `${saved.ID}@mj-meet`,
      Title: saved.Title,
      StartsAt: plan.StartUtc,
      EndsAt: plan.EndUtc,
      Description: saved.Description ?? plan.Draft.Description ?? null,
      JoinUrl: joinUrl,
      DialInPhoneNumber: saved.DialInPhoneNumber ?? plan.Draft.DialInPhoneNumber ?? null,
      DialInCode: saved.DialInCode ?? plan.Draft.DialInCode ?? null,
      PasscodeHint: plan.Passcode ?? null,
      Organizer: organizerEmail ? { Email: organizerEmail, DisplayName: organizerName } : null,
      Attendees: plan.Draft.Invitees.map((inv) => ({ Email: inv.Email, DisplayName: inv.DisplayName ?? null })),
    });
  }

  private buildRecipients(participants: readonly MeetingParticipantInput[], externalStatus: MeetScheduleRecipientStatus): MeetScheduleRecipientState[] {
    const rows: MeetScheduleRecipientState[] = [];
    const namesByUser = new UUIDMap<string>(this.KnownUserNames.map((k) => [k.UserID, k.Name] as const));
    for (const p of participants) {
      if (p.AgentID) {
        continue;
      }
      if (p.UserID) {
        const name = namesByUser.Get(p.UserID) ?? 'Teammate';
        rows.push({ Label: name, Email: null, Kind: 'teammate', Status: 'notified', StatusLabel: RECIPIENT_STATUS_LABELS.notified });
      } else if (p.ExternalEmail?.trim()) {
        const email = p.ExternalEmail.trim();
        rows.push({
          Label: p.ExternalName?.trim() ? `${p.ExternalName.trim()} <${email}>` : email,
          Email: email,
          Kind: 'external',
          Status: externalStatus,
          StatusLabel: RECIPIENT_STATUS_LABELS[externalStatus],
        });
      }
    }
    return rows;
  }

  private async deliverInvites(
    saved: MeetingInfo,
    ics: string,
    fileName: string,
    invitees: readonly MeetingScheduleInvitee[],
    generation: number,
  ): Promise<boolean> {
    const sender = this.InviteSender;
    if (!sender) {
      return false;
    }
    let delivered = false;
    let failure: string | null = null;
    try {
      const result = await sender({ Meeting: saved, IcsContent: ics, FileName: fileName, Recipients: invitees });
      delivered = result.Success;
      failure = result.Success ? null : result.ErrorMessage || 'Meeting saved, but calendar invite email delivery failed.';
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      failure = `Meeting saved, but calendar invite delivery failed: ${msg}`;
      LogError(`MJMeetingScheduleFormComponent: invite delivery failed: ${msg}`);
    }
    if (generation === this.draftGeneration) {
      this.InviteStatusMessage = delivered ? `Calendar invite sent to ${invitees.length} recipient(s).` : failure;
      this.markExternalRecipients(delivered ? 'sent' : 'failed');
    }
    return delivered;
  }

  private markExternalRecipients(status: MeetScheduleRecipientStatus): void {
    const conf = this.Confirmation;
    if (!conf) {
      return;
    }
    this.Confirmation = {
      ...conf,
      Recipients: conf.Recipients.map((r) => (r.Kind === 'external' ? { ...r, Status: status, StatusLabel: RECIPIENT_STATUS_LABELS[status] } : r)),
    };
    this.cdr?.markForCheck();
  }

  private coHostChoice(): MeetScheduleCoHostChoice | null {
    return this.CoHostAgentID ? { AgentID: this.CoHostAgentID, BehaviorMode: this.CoHostBehaviorMode } : null;
  }

  private resolveLink(): { EntityID: string | null; RecordID: string | null } {
    if (this.EffectiveMode === 'edit') {
      return { EntityID: this._existingMeeting?.SourceEntityID ?? null, RecordID: this._existingMeeting?.SourceRecordID ?? null };
    }
    if (this.linkCleared) {
      return { EntityID: null, RecordID: null };
    }
    return { EntityID: this.SourceEntityID?.trim() || null, RecordID: this.SourceRecordID?.trim() || null };
  }

  private resolveEntityName(entityId: string | null): string | null {
    if (!entityId) {
      return null;
    }
    const match = (this.ProviderToUse?.Entities ?? []).find((e) => UUIDsEqual(e.ID, entityId));
    return match ? match.DisplayNameOrName : null;
  }

  private resolveMeetingClient(): GraphQLMeetingClient {
    return this.MeetingClientOverride ?? new GraphQLMeetingClient(this.ProviderToUse ?? undefined);
  }
}

/** Removes ONE seat of `agentId` from a roster (the replaced co-host), leaving every other participant untouched. */
export function RemoveFirstAgentSeat(participants: readonly MeetingParticipantInput[], agentId: string): MeetingParticipantInput[] {
  const index = participants.findIndex((p) => p.AgentID && UUIDsEqual(p.AgentID, agentId));
  return index < 0 ? [...participants] : [...participants.slice(0, index), ...participants.slice(index + 1)];
}

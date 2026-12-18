import { CommonModule } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  EventEmitter,
  Input,
  OnChanges,
  OnInit,
  Output,
  SimpleChanges,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import {
  BuildMeetingIcs,
  COMMON_MEETING_TIMEZONES,
  CreateDefaultMeetingScheduleDraft,
  FormatDateTimeInTimeZone,
  LocalDateTimeInTimeZoneToUtc,
  MEETING_DURATION_PRESET_MINUTES,
  ValidateMeetingScheduleDraft,
  type MeetingScheduleAccessPolicy,
  type MeetingScheduleDraft,
  type MeetingScheduleInvitee,
  type MeetingScheduleRecordingPolicy,
  type MeetingScheduleValidationError,
} from '@memberjunction/livekit-room-core';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import {
  AfterDownloadMeetingIcsEventArgs,
  AfterScheduleMeetingEventArgs,
  BeforeDownloadMeetingIcsEventArgs,
  BeforeScheduleMeetingEventArgs,
} from './meeting-widget-events';

/**
 * Pure L1 presentational Angular widget for composing, validating, and scheduling a meeting
 * with timezone, duration presets, access policy, passcode, waiting room, recording policy,
 * invitees, and RFC-5545 `.ics` export.
 *
 * Zero `@memberjunction/core`, zero `@memberjunction/ng-shared`, and zero `@angular/router` dependencies.
 */
@Component({
  selector: 'mj-meeting-scheduler-widget',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CommonModule, FormsModule, MJButtonDirective],
  template: `
    <section class="mj-msw" data-testid="meeting-scheduler-widget">
      <header class="mj-msw__header">
        <div class="mj-msw__heading-group">
          <h3 class="mj-msw__title">{{ Heading }}</h3>
          <p class="mj-msw__subtitle">{{ Subtitle }}</p>
        </div>
      </header>

      @if (ErrorMessage || ValidationErrors.length > 0) {
        <div class="mj-msw__alert" role="alert" data-testid="scheduler-validation-errors">
          <i class="fa-solid fa-circle-exclamation"></i>
          <div class="mj-msw__alert-body">
            @if (ErrorMessage) {
              <div>{{ ErrorMessage }}</div>
            }
            @for (err of ValidationErrors; track err.Field + err.Message) {
              <div>{{ err.Message }}</div>
            }
          </div>
        </div>
      }

      <form class="mj-msw__form" (ngSubmit)="SubmitSchedule()">
        <div class="mj-msw__field">
          <label class="mj-msw__label" for="mj-msw-title">Meeting Title *</label>
          <input
            id="mj-msw-title"
            name="Title"
            type="text"
            class="mj-msw__input"
            data-testid="scheduler-title-input"
            placeholder="e.g. Quarterly Architecture Review"
            [(ngModel)]="Draft.Title"
            required
          />
        </div>

        <div class="mj-msw__grid">
          <div class="mj-msw__field">
            <label class="mj-msw__label" for="mj-msw-start">Start Date &amp; Time *</label>
            <input
              id="mj-msw-start"
              name="StartAtLocal"
              type="datetime-local"
              class="mj-msw__input"
              data-testid="scheduler-start-input"
              [(ngModel)]="StartAtLocal"
              (ngModelChange)="OnStartAtLocalChanged($event)"
            />
          </div>

          <div class="mj-msw__field">
            <label class="mj-msw__label" for="mj-msw-timezone">Time Zone</label>
            <select
              id="mj-msw-timezone"
              name="TimeZone"
              class="mj-msw__input"
              data-testid="scheduler-timezone-select"
              [(ngModel)]="Draft.TimeZone"
              (ngModelChange)="OnTimeZoneChanged($event)">
              @for (tz of EffectiveTimeZones; track tz) {
                <option [value]="tz">{{ tz }}</option>
              }
            </select>
          </div>
        </div>

        <div class="mj-msw__field">
          <span class="mj-msw__label">Duration</span>
          <div class="mj-msw__presets" role="group" aria-label="Duration presets">
            @for (minutes of DurationPresets; track minutes) {
              <button
                mjButton
                type="button"
                Size="sm"
                [Variant]="Draft.DurationMinutes === minutes ? 'primary' : 'outline'"
                [attr.data-testid]="'scheduler-duration-' + minutes"
                (click)="SelectDuration(minutes)">
                {{ minutes }} min
              </button>
            }
          </div>
        </div>

        <div class="mj-msw__grid">
          <div class="mj-msw__field">
            <label class="mj-msw__label" for="mj-msw-access">Access Policy</label>
            <select
              id="mj-msw-access"
              name="AccessPolicy"
              class="mj-msw__input"
              data-testid="scheduler-access-select"
              [(ngModel)]="Draft.AccessPolicy">
              <option value="Open">Open (/meet/:code)</option>
              <option value="Passcode">Passcode Required</option>
              <option value="InvitedOnly">Invited Only</option>
              <option value="AuthenticatedOnly">Authenticated Users Only</option>
              <option value="MagicLink">Magic Link Only</option>
            </select>
          </div>

          <div class="mj-msw__field">
            <label class="mj-msw__label" for="mj-msw-recording">Recording Policy</label>
            <select
              id="mj-msw-recording"
              name="RecordingPolicy"
              class="mj-msw__input"
              data-testid="scheduler-recording-select"
              [(ngModel)]="Draft.RecordingPolicy">
              <option value="Off">Off</option>
              <option value="Allowed">Allowed (Host Controlled)</option>
              <option value="Automatic">Automatic</option>
            </select>
          </div>
        </div>

        @if (Draft.AccessPolicy === 'Passcode') {
          <div class="mj-msw__field">
            <label class="mj-msw__label" for="mj-msw-passcode">Passcode *</label>
            <input
              id="mj-msw-passcode"
              name="Passcode"
              type="text"
              class="mj-msw__input"
              data-testid="scheduler-passcode-input"
              placeholder="Minimum 4 characters"
              [(ngModel)]="Draft.Passcode"
            />
          </div>
        }

        <div class="mj-msw__toggle-row">
          <label class="mj-msw__checkbox-label">
            <input
              type="checkbox"
              name="WaitingRoomEnabled"
              data-testid="scheduler-waiting-room-toggle"
              [(ngModel)]="Draft.WaitingRoomEnabled"
            />
            <span>Enable Waiting Room (host admits guests before joining)</span>
          </label>
        </div>

        <div class="mj-msw__field">
          <label class="mj-msw__label" for="mj-msw-invitee">Invitees</label>
          <div class="mj-msw__invitee-row">
            <input
              id="mj-msw-invitee"
              name="NewInviteeEmail"
              type="email"
              class="mj-msw__input"
              data-testid="scheduler-invitee-input"
              placeholder="colleague@company.com"
              [(ngModel)]="NewInviteeEmail"
              (keydown.enter)="OnInviteeEnter($event)"
            />
            <button
              mjButton
              type="button"
              Variant="outline"
              Size="sm"
              data-testid="scheduler-add-invitee-btn"
              (click)="AddInvitee()">
              <i class="fa-solid fa-user-plus"></i> Add
            </button>
          </div>
          @if (Draft.Invitees.length > 0) {
            <div class="mj-msw__chips" data-testid="scheduler-invitee-list">
              @for (inv of Draft.Invitees; track inv.Email) {
                <span class="mj-msw__chip">
                  <span>{{ inv.DisplayName ? inv.DisplayName + ' (' + inv.Email + ')' : inv.Email }}</span>
                  <button
                    mjButton
                    type="button"
                    Variant="flat"
                    Size="sm"
                    [attr.aria-label]="'Remove ' + inv.Email"
                    (click)="RemoveInvitee(inv.Email)">
                    <i class="fa-solid fa-xmark"></i>
                  </button>
                </span>
              }
            </div>
          }
        </div>

        <div class="mj-msw__field">
          <label class="mj-msw__label" for="mj-msw-description">Description / Agenda</label>
          <textarea
            id="mj-msw-description"
            name="Description"
            rows="2"
            class="mj-msw__input mj-msw__textarea"
            data-testid="scheduler-description-input"
            placeholder="Agenda topics or links…"
            [(ngModel)]="Draft.Description">
          </textarea>
        </div>

        <footer class="mj-msw__actions">
          <button
            mjButton
            type="submit"
            Variant="primary"
            data-testid="scheduler-submit-btn"
            [disabled]="Submitting">
            <i class="fa-solid" [class.fa-calendar-plus]="!Submitting" [class.fa-spinner]="Submitting" [class.fa-spin]="Submitting"></i>
            {{ Submitting ? 'Scheduling…' : SubmitLabel }}
          </button>

          @if (ShowDownloadIcsButton) {
            <button
              mjButton
              type="button"
              Variant="outline"
              data-testid="scheduler-download-ics-btn"
              (click)="DownloadIcs()">
              <i class="fa-solid fa-calendar-arrow-down"></i>
              Download .ics
            </button>
          }

          @if (ShowCancelButton) {
            <button
              mjButton
              type="button"
              Variant="flat"
              data-testid="scheduler-cancel-btn"
              (click)="CancelRequested.emit()">
              Cancel
            </button>
          }
        </footer>
      </form>
    </section>
  `,
  styles: [`
    .mj-msw {
      display: flex;
      flex-direction: column;
      gap: 1rem;
      padding: 1.25rem;
      border-radius: 12px;
      background: var(--mj-bg-surface);
      border: 1px solid var(--mj-border-default);
      color: var(--mj-text-primary);
    }

    .mj-msw__header {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 0.75rem;
    }

    .mj-msw__heading-group {
      display: flex;
      flex-direction: column;
      gap: 0.25rem;
    }

    .mj-msw__title {
      margin: 0;
      font-size: 1.125rem;
      font-weight: 600;
      color: var(--mj-text-primary);
    }

    .mj-msw__subtitle {
      margin: 0;
      font-size: 0.875rem;
      color: var(--mj-text-secondary);
    }

    .mj-msw__alert {
      display: flex;
      align-items: flex-start;
      gap: 0.625rem;
      padding: 0.75rem 0.875rem;
      border-radius: 8px;
      background: var(--mj-status-error-bg);
      border: 1px solid var(--mj-status-error-border);
      color: var(--mj-status-error-text);
      font-size: 0.875rem;
    }

    .mj-msw__alert-body {
      display: flex;
      flex-direction: column;
      gap: 0.25rem;
    }

    .mj-msw__form {
      display: flex;
      flex-direction: column;
      gap: 0.875rem;
    }

    .mj-msw__grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
      gap: 0.875rem;
    }

    .mj-msw__field {
      display: flex;
      flex-direction: column;
      gap: 0.375rem;
    }

    .mj-msw__label {
      font-size: 0.8125rem;
      font-weight: 600;
      color: var(--mj-text-secondary);
    }

    .mj-msw__input {
      width: 100%;
      box-sizing: border-box;
      padding: 0.5rem 0.75rem;
      border-radius: 8px;
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface-card);
      color: var(--mj-text-primary);
      font-size: 0.875rem;
    }

    .mj-msw__input:focus {
      outline: 2px solid var(--mj-border-focus);
      outline-offset: 1px;
    }

    .mj-msw__textarea {
      resize: vertical;
      min-height: 3.5rem;
    }

    .mj-msw__presets {
      display: flex;
      flex-wrap: wrap;
      gap: 0.5rem;
    }

    .mj-msw__toggle-row {
      display: flex;
      align-items: center;
      padding: 0.5rem 0.75rem;
      border-radius: 8px;
      background: var(--mj-bg-surface-card);
      border: 1px solid var(--mj-border-subtle);
    }

    .mj-msw__checkbox-label {
      display: inline-flex;
      align-items: center;
      gap: 0.5rem;
      font-size: 0.875rem;
      color: var(--mj-text-primary);
      cursor: pointer;
    }

    .mj-msw__invitee-row {
      display: flex;
      align-items: center;
      gap: 0.5rem;
    }

    .mj-msw__chips {
      display: flex;
      flex-wrap: wrap;
      gap: 0.375rem;
      margin-top: 0.25rem;
    }

    .mj-msw__chip {
      display: inline-flex;
      align-items: center;
      gap: 0.25rem;
      padding: 0.125rem 0.5rem;
      border-radius: 999px;
      background: var(--mj-bg-surface-sunken);
      border: 1px solid var(--mj-border-subtle);
      color: var(--mj-text-primary);
      font-size: 0.8125rem;
    }

    .mj-msw__actions {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.625rem;
      padding-top: 0.5rem;
      border-top: 1px solid var(--mj-border-subtle);
    }
  `],
})
export class MJMeetingSchedulerWidgetComponent implements OnInit, OnChanges {
  @Input() Heading = 'Schedule Meeting';
  @Input() Subtitle = 'Configure time, access policy, waiting room, recording, and invitees.';
  @Input() InitialDraft: Partial<MeetingScheduleDraft> | null = null;
  @Input() TimeZones: readonly string[] = COMMON_MEETING_TIMEZONES;
  @Input() DurationPresets: readonly number[] = MEETING_DURATION_PRESET_MINUTES;
  @Input() Submitting = false;
  @Input() ErrorMessage: string | null = null;
  @Input() SubmitLabel = 'Schedule Meeting';
  @Input() ShowDownloadIcsButton = true;
  @Input() ShowCancelButton = false;
  @Input() IcsJoinUrl: string | null = null;

  @Output() BeforeSchedule = new EventEmitter<BeforeScheduleMeetingEventArgs>();
  @Output() AfterSchedule = new EventEmitter<AfterScheduleMeetingEventArgs>();
  @Output() BeforeDownloadIcs = new EventEmitter<BeforeDownloadMeetingIcsEventArgs>();
  @Output() AfterDownloadIcs = new EventEmitter<AfterDownloadMeetingIcsEventArgs>();
  @Output() CancelRequested = new EventEmitter<void>();

  public Draft: MeetingScheduleDraft = CreateDefaultMeetingScheduleDraft();
  public StartAtLocal = '';
  public NewInviteeEmail = '';
  public ValidationErrors: MeetingScheduleValidationError[] = [];

  public get EffectiveTimeZones(): readonly string[] {
    if (this.Draft.TimeZone && !this.TimeZones.includes(this.Draft.TimeZone)) {
      return [this.Draft.TimeZone, ...this.TimeZones];
    }
    return this.TimeZones;
  }

  ngOnInit(): void {
    this.applyInitialDraft();
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['InitialDraft'] && !changes['InitialDraft'].firstChange) {
      this.applyInitialDraft();
    }
  }

  public OnStartAtLocalChanged(localValue: string): void {
    this.StartAtLocal = localValue;
    const parsed = LocalDateTimeInTimeZoneToUtc(localValue, this.Draft.TimeZone);
    if (parsed) {
      this.Draft.StartAt = parsed.toISOString();
      this.Draft.EndAt = null;
    } else {
      this.Draft.StartAt = localValue;
      this.Draft.EndAt = null;
    }
  }

  public OnTimeZoneChanged(timeZone: string): void {
    this.Draft.TimeZone = timeZone;
    if (this.StartAtLocal) {
      const parsed = LocalDateTimeInTimeZoneToUtc(this.StartAtLocal, timeZone);
      if (parsed) {
        this.Draft.StartAt = parsed.toISOString();
        this.Draft.EndAt = null;
      }
    }
  }

  public SelectDuration(minutes: number): void {
    this.Draft.DurationMinutes = minutes;
    this.Draft.EndAt = null;
  }

  public OnInviteeEnter(event: Event): void {
    event.preventDefault();
    this.AddInvitee();
  }

  public AddInvitee(): void {
    const email = this.NewInviteeEmail.trim();
    if (!email) {
      return;
    }
    const alreadyExists = this.Draft.Invitees.some(
      (i) => i.Email.toLowerCase() === email.toLowerCase(),
    );
    if (!alreadyExists) {
      const next: MeetingScheduleInvitee = { Email: email, Role: 'Attendee' };
      this.Draft.Invitees = [...this.Draft.Invitees, next];
    }
    this.NewInviteeEmail = '';
  }

  public RemoveInvitee(email: string): void {
    const lower = email.toLowerCase();
    this.Draft.Invitees = this.Draft.Invitees.filter((i) => i.Email.toLowerCase() !== lower);
  }

  public SubmitSchedule(): void {
    const draftCopy = this.cloneDraft();
    const validation = ValidateMeetingScheduleDraft(draftCopy);
    this.ValidationErrors = validation.Errors;
    if (!validation.Valid || !validation.ResolvedStartUtc || !validation.ResolvedEndUtc) {
      return;
    }

    const before = new BeforeScheduleMeetingEventArgs(
      draftCopy,
      validation.ResolvedStartUtc,
      validation.ResolvedEndUtc,
    );
    this.BeforeSchedule.emit(before);
    if (before.Cancel) {
      return;
    }

    this.AfterSchedule.emit(
      new AfterScheduleMeetingEventArgs(
        draftCopy,
        validation.ResolvedStartUtc,
        validation.ResolvedEndUtc,
      ),
    );
  }

  public DownloadIcs(): void {
    const draftCopy = this.cloneDraft();
    const validation = ValidateMeetingScheduleDraft(draftCopy);
    this.ValidationErrors = validation.Errors;
    if (!validation.Valid || !validation.ResolvedStartUtc || !validation.ResolvedEndUtc) {
      return;
    }

    const ics = BuildMeetingIcs({
      Uid: `mj-meet-draft-${validation.ResolvedStartUtc.getTime()}@mj-meet`,
      Title: draftCopy.Title,
      StartsAt: validation.ResolvedStartUtc,
      EndsAt: validation.ResolvedEndUtc,
      Description: draftCopy.Description ?? null,
      JoinUrl: this.IcsJoinUrl ?? null,
      DialInPhoneNumber: draftCopy.DialInPhoneNumber ?? null,
      DialInCode: draftCopy.DialInCode ?? null,
      PasscodeHint: draftCopy.AccessPolicy === 'Passcode' ? draftCopy.Passcode ?? null : null,
      Attendees: draftCopy.Invitees.map((inv) => ({
        Email: inv.Email,
        DisplayName: inv.DisplayName ?? null,
      })),
    });

    const slug = draftCopy.Title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'meeting';
    const fileName = `${slug}.ics`;

    const before = new BeforeDownloadMeetingIcsEventArgs(ics, fileName, draftCopy.Title);
    this.BeforeDownloadIcs.emit(before);
    if (before.Cancel) {
      return;
    }

    this.AfterDownloadIcs.emit(new AfterDownloadMeetingIcsEventArgs(ics, fileName, draftCopy.Title));
  }

  private applyInitialDraft(): void {
    const defaults = CreateDefaultMeetingScheduleDraft();
    const merged: MeetingScheduleDraft = {
      ...defaults,
      ...(this.InitialDraft ?? {}),
      AccessPolicy: (this.InitialDraft?.AccessPolicy ?? defaults.AccessPolicy) as MeetingScheduleAccessPolicy,
      RecordingPolicy: (this.InitialDraft?.RecordingPolicy ?? defaults.RecordingPolicy) as MeetingScheduleRecordingPolicy,
      Invitees: [...(this.InitialDraft?.Invitees ?? defaults.Invitees)],
    };
    this.Draft = merged;
    const parsedStart = LocalDateTimeInTimeZoneToUtc(merged.StartAt, merged.TimeZone);
    if (parsedStart) {
      this.Draft.StartAt = parsedStart.toISOString();
      this.StartAtLocal = FormatDateTimeInTimeZone(parsedStart, merged.TimeZone);
    } else {
      this.StartAtLocal = merged.StartAt;
    }
    this.ValidationErrors = [];
  }

  private cloneDraft(): MeetingScheduleDraft {
    return {
      ...this.Draft,
      Invitees: this.Draft.Invitees.map((i) => ({ ...i })),
    };
  }
}

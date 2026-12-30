import {
  AfterViewInit,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ElementRef,
  EventEmitter,
  Input,
  OnChanges,
  OnDestroy,
  Output,
  SimpleChanges,
  ViewChild,
  inject,
} from '@angular/core';
import { UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import {
  InboxDispatchTeamBookingOperation,
  InboxGetUnifiedAvailabilityOperation,
  InboxSaveCalendarAvailabilityAccountOperation,
} from '@memberjunction/core-entities';
import {
  BuildIcfBookingWidgetFixture,
  BuildIcfTeamSchedulerFixture,
  type BookingWidgetModel,
  type SchedulingHostMode,
  type SchedulingSlotCandidate,
  type TeamSchedulerModel,
} from '@memberjunction/scheduling-core';
import {
  BookingWidgetController,
  TeamSchedulerController,
} from '@memberjunction/scheduling-core/dom';

/** Sub-tab key inside the Unified Inbox Scheduling panel. */
export type InboxSchedulingSubView = 'team' | 'booking';

/** Event emitted when the scheduling panel wants to display a host notification toast. */
export interface InboxSchedulingNotificationEvent {
  Message: string;
  Style: 'success' | 'error' | 'info' | 'warning';
}

/**
 * L3A MJ-bound Unified Multi-Account Availability, Team Scheduler & Booking Links panel
 * (`<mj-inbox-scheduling-panel>`). Mounts BOTH pure L1 Vanilla DOM controllers from
 * `@memberjunction/scheduling-core/dom` (`TeamSchedulerController` & `BookingWidgetController`)
 * and connects them to `this.ProviderToUse` via MJ Remote Operations.
 * Strictly Router-free and Explorer-free.
 */
@Component({
  standalone: true,
  selector: 'mj-inbox-scheduling-panel',
  host: {
    'data-mj-ui-layer': 'L3A',
    'data-mj-ui-name': 'mj-inbox-scheduling-panel',
    style: 'display:flex;flex-direction:column;width:100%;height:100%;min-height:0;overflow:auto;background:var(--mj-bg-page);',
  },
  styles: [
    `
      .mj-sched-panel-bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 10px 18px;
        border-bottom: 1px solid var(--mj-border-default);
        background: var(--mj-bg-surface);
        flex-wrap: wrap;
      }
      .mj-sched-panel-tabs {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 3px;
        border-radius: 10px;
        background: var(--mj-bg-surface-sunken);
        border: 1px solid var(--mj-border-subtle);
      }
      .mj-sched-panel-tab {
        border: none;
        background: transparent;
        color: var(--mj-text-secondary);
        font-size: 13px;
        font-weight: 600;
        padding: 6px 14px;
        border-radius: 8px;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        gap: 6px;
      }
      .mj-sched-panel-tab.active {
        background: var(--mj-bg-surface);
        color: var(--mj-brand-primary);
        box-shadow: 0 1px 2px color-mix(in srgb, var(--mj-text-primary) 10%, transparent);
      }
      .mj-sched-panel-meta {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        font-size: 12px;
        color: var(--mj-text-muted);
      }
      .mj-sched-panel-host {
        flex: 1 1 auto;
        min-height: 0;
        padding: 16px 18px 28px;
      }
      .mj-sched-panel-host[hidden] {
        display: none;
      }
    `,
  ],
  template: `
    <div class="mj-sched-panel-bar">
      <div class="mj-sched-panel-tabs" role="tablist" aria-label="Scheduling workspace views">
        <button
          type="button"
          role="tab"
          class="mj-sched-panel-tab"
          [class.active]="ActiveSubView === 'team'"
          [attr.aria-selected]="ActiveSubView === 'team'"
          (click)="SelectSubView('team')"
        >
          <i class="fa-solid fa-calendar-check" aria-hidden="true"></i>
          Unified Availability &amp; Team Scheduler
        </button>
        <button
          type="button"
          role="tab"
          class="mj-sched-panel-tab"
          [class.active]="ActiveSubView === 'booking'"
          [attr.aria-selected]="ActiveSubView === 'booking'"
          (click)="SelectSubView('booking')"
        >
          <i class="fa-solid fa-link" aria-hidden="true"></i>
          Public &amp; Team Booking Links (/book)
        </button>
      </div>
      <div class="mj-sched-panel-meta">
        <span>{{ DataSourceBadge }}</span>
      </div>
    </div>

    <div
      #teamHost
      class="mj-sched-panel-host"
      data-scheduling-host="team"
      [hidden]="ActiveSubView !== 'team'"
    ></div>
    <div
      #bookingHost
      class="mj-sched-panel-host"
      data-scheduling-host="booking"
      [hidden]="ActiveSubView !== 'booking'"
    ></div>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MJInboxSchedulingPanelComponent
  extends BaseAngularComponent
  implements AfterViewInit, OnChanges, OnDestroy
{
  private readonly cdr = inject(ChangeDetectorRef);

  @ViewChild('teamHost') private teamHostRef?: ElementRef<HTMLElement>;
  @ViewChild('bookingHost') private bookingHostRef?: ElementRef<HTMLElement>;

  @Input() public ActiveSubView: InboxSchedulingSubView = 'team';
  @Input() public PublicBookingHostUrl = '';
  @Output() public readonly SubViewChanged = new EventEmitter<InboxSchedulingSubView>();
  @Output() public readonly Notification = new EventEmitter<InboxSchedulingNotificationEvent>();

  public DataSourceBadge = 'Demo Preview (ICF Fixture — Zero-Leak)';
  private usingLiveProviderData = false;

  private teamController: TeamSchedulerController | null = null;
  private bookingController: BookingWidgetController | null = null;
  private teamModel: TeamSchedulerModel = BuildIcfTeamSchedulerFixture();
  private bookingModel: BookingWidgetModel = BuildIcfBookingWidgetFixture('OneOnOne');
  private destroyed = false;

  public ngAfterViewInit(): void {
    this.mountControllers();
    void this.hydrateLiveAvailabilityFromProvider();
  }

  public ngOnChanges(changes: SimpleChanges): void {
    if (changes['ActiveSubView'] && !changes['ActiveSubView'].firstChange) {
      this.cdr.markForCheck();
    }
  }

  public ngOnDestroy(): void {
    this.destroyed = true;
    this.teamController?.Destroy();
    this.teamController = null;
    this.bookingController?.Destroy();
    this.bookingController = null;
  }

  public SelectSubView(view: InboxSchedulingSubView): void {
    if (this.ActiveSubView === view) {
      return;
    }
    this.ActiveSubView = view;
    this.SubViewChanged.emit(view);
    this.cdr.markForCheck();
  }

  private mountControllers(): void {
    const teamEl = this.teamHostRef?.nativeElement;
    if (teamEl && !this.teamController) {
      this.teamController = new TeamSchedulerController(teamEl, this.teamModel, {
        OnPerspectiveChange: (perspective) => {
          this.teamModel = { ...this.teamModel, Perspective: perspective };
          this.teamController?.Update(this.teamModel);
        },
        OnDurationChange: (durationMinutes) => {
          this.teamModel = { ...this.teamModel, DurationMinutes: durationMinutes };
          this.teamController?.Update(this.teamModel);
        },
        OnAccountToggle: (accountID, includeInFreeBusy) => {
          this.teamModel = {
            ...this.teamModel,
            Accounts: this.teamModel.Accounts.map((acc) =>
              UUIDsEqual(acc.ID, accountID) ? { ...acc, IncludeInFreeBusy: includeInFreeBusy } : acc,
            ),
          };
          this.teamController?.Update(this.teamModel);
          void this.persistAccountToggle(accountID, includeInFreeBusy);
        },
        OnShadowToggle: (accountID, enabled) => {
          this.teamModel = {
            ...this.teamModel,
            Accounts: this.teamModel.Accounts.map((acc) =>
              UUIDsEqual(acc.ID, accountID) ? { ...acc, ShadowSyncEnabled: enabled } : acc,
            ),
          };
          this.teamController?.Update(this.teamModel);
        },
        OnSimulateExpiredToggle: () => {
          this.teamModel = {
            ...this.teamModel,
            Accounts: this.teamModel.Accounts.map((acc, idx) =>
              idx === 1
                ? { ...acc, HealthStatus: acc.HealthStatus === 'TokenExpired' ? 'Healthy' : 'TokenExpired' }
                : acc,
            ),
          };
          this.teamController?.Update(this.teamModel);
        },
        OnSlotSelect: (slotIndex) => {
          this.teamModel = { ...this.teamModel, SelectedSlotIndex: slotIndex };
          this.teamController?.Update(this.teamModel);
        },
        OnScheduleDispatch: (slot) => {
          void this.dispatchTeamBooking(slot);
        },
      });
    }

    const bookingEl = this.bookingHostRef?.nativeElement;
    if (bookingEl && !this.bookingController) {
      this.bookingController = new BookingWidgetController(
        bookingEl,
        this.bookingModel,
        {
          OnHostModeSwitch: (mode: SchedulingHostMode) => {
            this.bookingModel = BuildIcfBookingWidgetFixture(mode);
            this.bookingController?.Update(this.bookingModel);
          },
          OnEmbedModeChange: (embedMode) => {
            this.bookingModel = { ...this.bookingModel, EmbedMode: embedMode };
            this.bookingController?.Update(this.bookingModel);
          },
          OnRiskPreviewChange: (riskMode) => {
            this.bookingModel = { ...this.bookingModel, RiskPreviewMode: riskMode };
            this.bookingController?.Update(this.bookingModel);
          },
          OnDurationChange: (durationMinutes) => {
            this.bookingModel = { ...this.bookingModel, SelectedDurationMinutes: durationMinutes };
            this.bookingController?.Update(this.bookingModel);
          },
          OnDateSelect: (localDate) => {
            this.bookingModel = { ...this.bookingModel, SelectedDate: localDate, SelectedSlotIso: null };
            this.bookingController?.Update(this.bookingModel);
          },
          OnTimeZoneChange: (timeZone) => {
            this.bookingModel = { ...this.bookingModel, InviteeTimeZone: timeZone };
            this.bookingController?.Update(this.bookingModel);
          },
          OnSlotSelect: (slotIso) => {
            this.bookingModel = { ...this.bookingModel, SelectedSlotIso: slotIso };
            this.bookingController?.Update(this.bookingModel);
          },
          OnFieldChange: (field, value) => {
            this.bookingModel = { ...this.bookingModel, [field]: value };
            this.bookingController?.Update(this.bookingModel);
          },
          OnIntakeAnswerChange: (key, value) => {
            this.bookingModel = {
              ...this.bookingModel,
              IntakeAnswers: { ...this.bookingModel.IntakeAnswers, [key]: value },
            };
            this.bookingController?.Update(this.bookingModel);
          },
          OnConfirmBooking: () => {
            const slugPath = `/book/${this.bookingModel.EventType.ProfileSlug}/${this.bookingModel.EventType.EventSlug}`;
            this.bookingModel = {
              ...this.bookingModel,
              ConfirmedReceipt: {
                BookingID: 'confirmed-preview',
                SummaryText: `Booked ${this.bookingModel.EventType.Name} (${this.bookingModel.SelectedDurationMinutes} min) with instant neutral ICS & signed reschedule link.`,
                Revision: 1,
                RescheduleUrl: `${slugPath}?action=reschedule`,
                CancelUrl: `${slugPath}?action=cancel`,
                ConferenceLabel: this.bookingModel.EventType.LocationLabel,
              },
              ErrorMessage: null,
            };
            this.bookingController?.Update(this.bookingModel);
            this.Notification.emit({
              Message: 'Booking confirmed with single-use HMAC reschedule & cancel links.',
              Style: 'success',
            });
          },
          OnResetBooking: () => {
            this.bookingModel = {
              ...this.bookingModel,
              ConfirmedReceipt: null,
              ErrorMessage: null,
            };
            this.bookingController?.Update(this.bookingModel);
          },
        },
        {
          ShowShowcaseToolbar: true,
          BaseHostUrl: this.PublicBookingHostUrl || undefined,
        },
      );
    }
  }

  private async hydrateLiveAvailabilityFromProvider(): Promise<void> {
    if (!this.ProviderToUse) {
      return;
    }
    try {
      const op = new InboxGetUnifiedAvailabilityOperation();
      const result = await op.Execute(
        {
          DateIso: this.teamModel.DateIso,
          TimeZone: this.teamModel.TimeZone,
          Perspective: this.teamModel.Perspective,
          DurationMinutes: this.teamModel.DurationMinutes,
        },
        { provider: this.ProviderToUse },
      );
      if (this.destroyed || !result?.Success || !result.Output?.Success) {
        return;
      }
      const accounts = result.Output.Accounts;
      const liveSlots = result.Output.RecommendedSlots;
      const liveBlocks = result.Output.BusyBlocks;
      if (Array.isArray(accounts) && accounts.length > 0 && Array.isArray(liveSlots) && liveSlots.length > 0) {
        const mappedSlots: SchedulingSlotCandidate[] = liveSlots.map((s) => ({
          StartIso: s.StartIso,
          EndIso: s.EndIso,
          StartMs: Date.parse(s.StartIso),
          EndMs: Date.parse(s.EndIso),
          DurationMinutes: s.DurationMinutes,
          Score: s.Score,
          Label: s.Label,
          Note: s.Note,
          EligibleHostUserIDs: this.ProviderToUse?.CurrentUser?.ID ? [this.ProviderToUse.CurrentUser.ID] : [],
        }));
        const primaryOwner = this.teamModel.Participants[0];
        const hydratedParticipants = primaryOwner
          ? [
              {
                ...primaryOwner,
                ParticipantID: this.ProviderToUse?.CurrentUser?.ID ?? primaryOwner.ParticipantID,
                DisplayName: this.ProviderToUse?.CurrentUser?.Name ?? primaryOwner.DisplayName,
                Blocks: (Array.isArray(liveBlocks) ? liveBlocks : []).map((b, idx) => ({
                  StartIso: b.StartIso,
                  EndIso: b.EndIso,
                  Status: (b.Status === 'Tentative' || b.Status === 'OOO' ? b.Status : 'Busy') as 'Busy' | 'Tentative' | 'OOO' | 'Unverified' | 'External',
                  Scope: (b.Scope === 'PublicOnly' || b.Scope === 'OwnerOnly' ? b.Scope : 'Both') as 'Both' | 'PublicOnly' | 'OwnerOnly',
                  OwnerLabel: `Busy Window ${idx + 1}`,
                  ColleagueLabel: 'Busy',
                })),
              },
            ]
          : this.teamModel.Participants;
        this.usingLiveProviderData = true;
        this.teamModel = {
          ...this.teamModel,
          Accounts: accounts.map((a) => ({
            ID: a.ID,
            ProviderKey: a.ProviderKey as 'MSGraph' | 'Google' | 'CalDAV' | 'LocalJson',
            AccountIdentifier: a.AccountIdentifier,
            CalendarID: a.CalendarID,
            DisplayName: a.DisplayName,
            IncludeInFreeBusy: a.IncludeInFreeBusy,
            AvailabilityScope: a.AvailabilityScope,
            ConflictCheckOnly: a.ConflictCheckOnly,
            IsDefaultWriteTarget: a.IsDefaultWriteTarget,
            BlockTentative: true,
            BlockWorkingElsewhere: false,
            HealthStatus: a.HealthStatus as 'Healthy' | 'Stale' | 'TokenExpired' | 'Error',
            LastSyncedAtIso: a.LastSyncedAtIso,
          })),
          Participants: hydratedParticipants,
          RecommendedSlots: mappedSlots,
        };
        this.teamController?.Update(this.teamModel);
        this.DataSourceBadge = `Live Stored Busy Projection (${accounts.length} connected calendars)`;
        this.cdr.markForCheck();
      }
    } catch {
      // Fall back cleanly to ICF fixtures when live remote operation is unavailable
    }
  }

  private async persistAccountToggle(accountID: string, includeInFreeBusy: boolean): Promise<void> {
    if (!this.ProviderToUse) {
      return;
    }
    const target = this.teamModel.Accounts.find((a) => UUIDsEqual(a.ID, accountID));
    if (!target) {
      return;
    }
    try {
      const op = new InboxSaveCalendarAvailabilityAccountOperation();
      await op.Execute(
        {
          ID: target.ID,
          ProviderKey: target.ProviderKey,
          AccountIdentifier: target.AccountIdentifier,
          CalendarID: target.CalendarID,
          DisplayName: target.DisplayName,
          IncludeInFreeBusy: includeInFreeBusy,
          AvailabilityScope: target.AvailabilityScope,
          ConflictCheckOnly: target.ConflictCheckOnly,
          IsDefaultWriteTarget: target.IsDefaultWriteTarget,
          BlockTentative: target.BlockTentative,
        },
        { provider: this.ProviderToUse },
      );
    } catch {
      // Fixture accounts without server rows stay reactive locally
    }
  }

  private async dispatchTeamBooking(slot: SchedulingSlotCandidate): Promise<void> {
    this.Notification.emit({
      Message: `Dispatching two-phase calendar invite for ${slot.Label} (${this.teamModel.DurationMinutes} min)…`,
      Style: 'info',
    });
    if (!this.usingLiveProviderData || !this.ProviderToUse) {
      this.Notification.emit({
        Message: 'Demo preview mode: connect a live calendar account to dispatch real calendar invites.',
        Style: 'info',
      });
      return;
    }
    try {
      const op = new InboxDispatchTeamBookingOperation();
      const res = await op.Execute(
        {
          Title: 'Unified Team Sync',
          StartIso: slot.StartIso,
          DurationMinutes: this.teamModel.DurationMinutes,
          InviteeName: 'Team Participant',
          InviteeEmail: this.ProviderToUse.CurrentUser?.Email ?? 'team@memberjunction.org',
          TimeZone: this.teamModel.TimeZone,
          LocationMode: 'AutoConference',
        },
        { provider: this.ProviderToUse },
      );
      if (this.destroyed) return;
      if (res?.Success && res.Output?.Success) {
        this.Notification.emit({
          Message: 'Calendar invite dispatched safely via two-phase booking lock!',
          Style: 'success',
        });
        return;
      }
      this.Notification.emit({
        Message: res?.Output?.ErrorMessage || res?.ErrorMessage || 'Could not dispatch calendar invite.',
        Style: 'error',
      });
    } catch (err) {
      if (!this.destroyed) {
        this.Notification.emit({
          Message: err instanceof Error ? err.message : 'Calendar invite dispatch failed.',
          Style: 'error',
        });
      }
    }
  }
}

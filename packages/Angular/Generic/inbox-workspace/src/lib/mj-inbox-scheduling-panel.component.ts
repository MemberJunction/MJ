import {
  AfterViewInit,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ElementRef,
  EventEmitter,
  Input,
  OnDestroy,
  Output,
  ViewChild,
  inject,
} from '@angular/core';
import { RunView } from '@memberjunction/core';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import {
  InboxDispatchTeamBookingOperation,
  InboxFindMutualMeetingTimesOperation,
  InboxGetUnifiedAvailabilityOperation,
  InboxListChannelsOperation,
  InboxSaveCalendarAvailabilityAccountOperation,
  type MJSchedulingEventTypeEntity,
  type MJSchedulingHostPoolEntity,
  type MJSchedulingHostPoolMemberEntity,
} from '@memberjunction/core-entities';
import { OpenConnectedAccountsRequestedEventArgs } from '@memberjunction/inbox-core';
import type {
  BookingWidgetModel,
  SchedulingSlotCandidate,
  TeamSchedulerModel,
} from '@memberjunction/scheduling-core';
import {
  BookingWidgetController,
  TeamSchedulerController,
} from '@memberjunction/scheduling-core/dom';
import {
  BOOKING_PREVIEW_HORIZON_DAYS,
  BOOKING_SLUG_REGEX,
  BuildLiveBookingWidgetModel,
  BuildLiveTeamSchedulerModel,
  DEFAULT_MEETING_DURATION_MINUTES,
  DeriveDefaultProfileSlug,
  EscapeSqlLikePattern,
  ExtractDiscoverableCalendarAccounts,
  FormatTodayIsoDate,
  HasColleagueWithId,
  ResolveLocalTimeZone,
  SanitizeBookingSlug,
  ShiftIsoDate,
  type DiscoverableCalendarAccount,
  type NewBookingLinkDraft,
  type SchedulingColleagueSummary,
} from './scheduling-panel-helpers';

/** Sub-tab key inside the Unified Inbox Scheduling panel. */
export type InboxSchedulingSubView = 'team' | 'booking';

/** Event emitted when the scheduling panel wants to display a host notification toast. */
export interface InboxSchedulingNotificationEvent {
  Message: string;
  Style: 'success' | 'error' | 'info' | 'warning';
}

const COLLEAGUE_SEARCH_MAX_ROWS = 8; // Limits autocomplete dropdown suggestions per keystroke
const COLLEAGUE_SEARCH_DEBOUNCE_MS = 220; // Debounce delay before issuing MJ: Users RunView search
const COPY_CONFIRMATION_DURATION_MS = 2000; // Visual "Copied!" confirmation duration in milliseconds
const MS_PER_DAY = 24 * 60 * 60 * 1000; // Standard 24-hour day in milliseconds

/**
 * L3A MJ-bound Unified Multi-Account Availability, Team Scheduler & Booking Links panel
 * (`<mj-inbox-scheduling-panel>`). Wired 100% to live MJ data via `this.ProviderToUse`
 * (Remote Operations + `RunView` / `GetEntityObject`), with zero demo or ICF fixtures.
 * Strictly Router-free and Explorer-free.
 */
function IsSimpleEmail(value: string): boolean {
  if (!value || /\s/.test(value)) {
    return false;
  }
  const atIndex = value.indexOf('@');
  if (atIndex <= 0 || atIndex !== value.lastIndexOf('@')) {
    return false;
  }
  const domain = value.slice(atIndex + 1);
  const dotIndex = domain.lastIndexOf('.');
  return dotIndex > 0 && dotIndex < domain.length - 1;
}

@Component({
  standalone: true,
  selector: 'mj-inbox-scheduling-panel',
  host: {
    'data-mj-ui-layer': 'L3A',
    'data-mj-ui-name': 'mj-inbox-scheduling-panel',
    style:
      'display:flex;flex-direction:column;width:100%;height:100%;min-height:0;overflow:auto;background:var(--mj-bg-page);',
  },
  templateUrl: './mj-inbox-scheduling-panel.component.html',
  styleUrls: ['./mj-inbox-scheduling-panel.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MJInboxSchedulingPanelComponent
  extends BaseAngularComponent
  implements AfterViewInit, OnDestroy
{
  private readonly cdr = inject(ChangeDetectorRef);

  @ViewChild('teamHost') private teamHostRef?: ElementRef<HTMLElement>;
  @ViewChild('bookingHost') private bookingHostRef?: ElementRef<HTMLElement>;

  private _activeSubView: InboxSchedulingSubView = 'team';
  private _publicBookingHostUrl = '';
  private initialized = false;
  private destroyed = false;
  private availabilityLoadSeq = 0;
  private bookingLinksLoadSeq = 0;
  private previewLoadSeq = 0;
  private colleagueSearchSeq = 0;
  private colleagueSearchTimer: ReturnType<typeof setTimeout> | null = null;
  private copiedFeedbackTimer: ReturnType<typeof setTimeout> | null = null;
  private eventSlugEditedManually = false;

  private teamController: TeamSchedulerController | null = null;
  private bookingController: BookingWidgetController | null = null;
  private teamModel: TeamSchedulerModel | null = null;
  private bookingModel: BookingWidgetModel | null = null;
  private teamPerspective: 'Owner' | 'Colleague' = 'Owner';
  private teamDurationMinutes = DEFAULT_MEETING_DURATION_MINUTES;
  private teamSelectedSlotIndex = 0;

  @Input()
  public set ActiveSubView(value: InboxSchedulingSubView) {
    if (value !== this._activeSubView) {
      this._activeSubView = value;
      if (this.initialized && value === 'booking' && !this.hasLoadedBookingLinks) {
        void this.LoadBookingLinks();
      } else if (this.initialized && value === 'team' && !this.hasLoadedAvailability) {
        void this.RefreshLiveAvailability();
      }
      this.cdr.markForCheck();
    }
  }
  public get ActiveSubView(): InboxSchedulingSubView {
    return this._activeSubView;
  }

  @Input()
  public set PublicBookingHostUrl(value: string) {
    if (value !== this._publicBookingHostUrl) {
      this._publicBookingHostUrl = value;
      this.cdr.markForCheck();
    }
  }
  public get PublicBookingHostUrl(): string {
    return this._publicBookingHostUrl;
  }

  @Output() public readonly SubViewChanged = new EventEmitter<InboxSchedulingSubView>();
  @Output() public readonly OpenConnectedAccountsRequested =
    new EventEmitter<OpenConnectedAccountsRequestedEventArgs>();
  @Output() public readonly Notification = new EventEmitter<InboxSchedulingNotificationEvent>();

  public TimeZone = ResolveLocalTimeZone();
  public SelectedDateIso = FormatTodayIsoDate(this.TimeZone);

  public IsLoadingAvailability = true;
  public AvailabilityError: string | null = null;
  public ColleagueConsentWarning: string | null = null;
  public DiscoverableAccounts: DiscoverableCalendarAccount[] = [];
  public EnablingAccountIdentifier: string | null = null;

  public ColleagueSearchQuery = '';
  public ColleagueSearchResults: SchedulingColleagueSummary[] = [];
  public SelectedColleagues: SchedulingColleagueSummary[] = [];

  public DispatchTitle = 'Team Sync';
  public DispatchInviteeName = '';
  public DispatchInviteeEmail = '';

  public IsLoadingBookingLinks = false;
  public BookingLinksError: string | null = null;
  public BookingLinks: MJSchedulingEventTypeEntity[] = [];
  public SelectedBookingLink: MJSchedulingEventTypeEntity | null = null;
  public IsLoadingPreviewSlots = false;
  public ShowCreateLinkForm = false;
  public IsCreatingLink = false;
  public TogglingBookingLinkID: string | null = null;
  public CopiedBookingLinkID: string | null = null;
  public CopyStatusAnnouncement = '';
  public CreateLinkError: string | null = null;
  public NewLinkDraft: NewBookingLinkDraft = this.createInitialLinkDraft();

  private hasLoadedBookingLinks = false;
  private hasLoadedAvailability = false;
  private loadedAvailabilityScopeKey: string | null = null;
  private loadedPreviewScopeKey: string | null = null;
  private pendingPreviewScopeKey: string | null = null;

  private computeCurrentAvailabilityScopeKey(): string {
    const colleagueIds = this.SelectedColleagues.map((c) => c.ID.trim().toLowerCase())
      .sort()
      .join(',');
    return `${this.SelectedDateIso}|${this.TimeZone}|${this.teamPerspective}|${this.teamDurationMinutes}|${colleagueIds}`;
  }

  public get HasLiveAvailabilityAccounts(): boolean {
    return Boolean(this.teamModel && this.teamModel.Accounts.length > 0);
  }

  /**
   * True on initial empty load OR when loading a different availability scope (date, timezone,
   * perspective, duration, or colleague set) so stale busy/free slots from another scope are never clickable.
   */
  public get IsInitialLoadingAvailability(): boolean {
    if (!this.IsLoadingAvailability) return false;
    const isSameScope =
      this.loadedAvailabilityScopeKey !== null &&
      this.loadedAvailabilityScopeKey === this.computeCurrentAvailabilityScopeKey();
    if (!isSameScope) return true;
    return !this.HasLiveAvailabilityAccounts && this.DiscoverableAccounts.length === 0;
  }

  /** True during stale-while-revalidate refresh of the same availability scope. */
  public get IsRefreshingAvailability(): boolean {
    return this.IsLoadingAvailability && !this.IsInitialLoadingAvailability;
  }

  /** True only on initial empty load before any booking links have rendered. */
  public get IsInitialLoadingBookingLinks(): boolean {
    return this.IsLoadingBookingLinks && this.BookingLinks.length === 0;
  }

  /** True during stale-while-revalidate refresh when booking links are already visible. */
  public get IsRefreshingBookingLinks(): boolean {
    return this.IsLoadingBookingLinks && this.BookingLinks.length > 0;
  }

  /**
   * True while loading preview slots for a newly selected link OR a changed duration/timezone
   * so stale slots from another duration or timezone cannot be booked.
   */
  public get ShowPreviewSlotsSkeleton(): boolean {
    if (!this.IsLoadingPreviewSlots) return false;
    if (!this.bookingModel) return true;
    return this.loadedPreviewScopeKey === null || this.loadedPreviewScopeKey !== this.pendingPreviewScopeKey;
  }

  public get IsLiveBadgeActive(): boolean {
    return this._activeSubView === 'booking'
      ? this.BookingLinks.length > 0
      : this.HasLiveAvailabilityAccounts;
  }

  public get ShowLiveTeamScheduler(): boolean {
    return !this.IsInitialLoadingAvailability && !this.AvailabilityError && this.HasLiveAvailabilityAccounts;
  }

  public get DataSourceBadge(): string {
    if (this._activeSubView === 'booking') {
      if (this.IsInitialLoadingBookingLinks) {
        return 'Loading booking links…';
      }
      if (this.BookingLinksError) {
        return 'Booking links unavailable';
      }
      const n = this.BookingLinks.length;
      return n === 0 ? 'No booking links configured' : `${n} live booking ${n === 1 ? 'link' : 'links'}`;
    }
    if (this.IsInitialLoadingAvailability) {
      return 'Loading live availability…';
    }
    if (this.AvailabilityError) {
      return 'Availability unavailable';
    }
    const count = this.teamModel?.Accounts.length ?? 0;
    return count === 0
      ? 'No connected calendars'
      : `Live Availability · ${count} connected ${count === 1 ? 'calendar' : 'calendars'}`;
  }

  public ngAfterViewInit(): void {
    this.initialized = true;
    this.NewLinkDraft = this.createInitialLinkDraft();
    if (this._activeSubView === 'booking') {
      void this.LoadBookingLinks();
    } else {
      void this.RefreshLiveAvailability();
    }
  }

  public ngOnDestroy(): void {
    this.destroyed = true;
    if (this.colleagueSearchTimer !== null) {
      clearTimeout(this.colleagueSearchTimer);
      this.colleagueSearchTimer = null;
    }
    if (this.copiedFeedbackTimer !== null) {
      clearTimeout(this.copiedFeedbackTimer);
      this.copiedFeedbackTimer = null;
    }
    this.destroyTeamController();
    this.destroyBookingController();
  }

  public SelectSubView(view: InboxSchedulingSubView): void {
    if (this._activeSubView === view) {
      return;
    }
    this._activeSubView = view;
    this.SubViewChanged.emit(view);
    if (view === 'booking' && !this.hasLoadedBookingLinks) {
      void this.LoadBookingLinks();
    } else if (view === 'team' && !this.hasLoadedAvailability) {
      void this.RefreshLiveAvailability();
    }
    this.cdr.markForCheck();
  }

  public RequestConnectCalendarAccount(reason: 'EmptyOnboarding' | 'ChannelRegistry' | 'AccountReconnect'): void {
    this.OpenConnectedAccountsRequested.emit(new OpenConnectedAccountsRequestedEventArgs(reason));
  }

  public ShiftSelectedDate(deltaDays: number): void {
    this.SelectedDateIso = ShiftIsoDate(this.SelectedDateIso, deltaDays);
    this.teamSelectedSlotIndex = 0;
    void this.RefreshLiveAvailability();
  }

  public JumpToToday(): void {
    this.SelectedDateIso = FormatTodayIsoDate(this.TimeZone);
    this.teamSelectedSlotIndex = 0;
    void this.RefreshLiveAvailability();
  }

  public OnDateInputChanged(event: Event): void {
    const val = (event.target as HTMLInputElement).value.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(val)) {
      this.SelectedDateIso = val;
      this.teamSelectedSlotIndex = 0;
      void this.RefreshLiveAvailability();
    }
  }

  public OnDispatchFieldInput(field: 'Title' | 'InviteeName' | 'InviteeEmail', event: Event): void {
    const value = (event.target as HTMLInputElement).value;
    if (field === 'Title') {
      this.DispatchTitle = value;
    } else if (field === 'InviteeName') {
      this.DispatchInviteeName = value;
    } else {
      this.DispatchInviteeEmail = value;
    }
  }

  public OnColleagueSearchInput(event: Event): void {
    const query = (event.target as HTMLInputElement).value;
    this.ColleagueSearchQuery = query;
    const seq = ++this.colleagueSearchSeq;
    if (this.colleagueSearchTimer !== null) {
      clearTimeout(this.colleagueSearchTimer);
      this.colleagueSearchTimer = null;
    }
    if (query.trim().length < 2) {
      this.ColleagueSearchResults = [];
      this.cdr.markForCheck();
      return;
    }
    this.colleagueSearchTimer = setTimeout(() => {
      void this.searchColleagues(query.trim(), seq);
    }, COLLEAGUE_SEARCH_DEBOUNCE_MS);
  }

  public AddColleague(colleague: SchedulingColleagueSummary): void {
    ++this.colleagueSearchSeq;
    if (this.colleagueSearchTimer !== null) {
      clearTimeout(this.colleagueSearchTimer);
      this.colleagueSearchTimer = null;
    }
    if (!HasColleagueWithId(this.SelectedColleagues, colleague.ID)) {
      this.SelectedColleagues = [...this.SelectedColleagues, colleague];
      if (!this.DispatchInviteeName && !this.DispatchInviteeEmail) {
        this.DispatchInviteeName = colleague.Name;
        this.DispatchInviteeEmail = colleague.Email;
      }
    }
    this.ColleagueSearchQuery = '';
    this.ColleagueSearchResults = [];
    this.cdr.markForCheck();
    void this.RefreshLiveAvailability();
  }

  public RemoveColleague(userID: string): void {
    this.SelectedColleagues = this.SelectedColleagues.filter((c) => !UUIDsEqual(c.ID, userID));
    this.ColleagueConsentWarning = null;
    this.cdr.markForCheck();
    void this.RefreshLiveAvailability();
  }

  public async RefreshLiveAvailability(): Promise<void> {
    if (!this.ProviderToUse) {
      this.IsLoadingAvailability = false;
      this.AvailabilityError = null;
      this.loadedAvailabilityScopeKey = null;
      this.teamModel = null;
      this.destroyTeamController();
      this.cdr.markForCheck();
      return;
    }

    const seq = ++this.availabilityLoadSeq;
    this.hasLoadedAvailability = true;
    this.IsLoadingAvailability = true;
    this.AvailabilityError = null;
    this.ColleagueConsentWarning = null;
    this.cdr.markForCheck();

    const currentUser = this.ProviderToUse.CurrentUser;
    const ownerID = currentUser?.ID ?? '';
    const participantIDs = ownerID
      ? [ownerID, ...this.SelectedColleagues.map((c) => c.ID)]
      : undefined;

    try {
      const availOp = new InboxGetUnifiedAvailabilityOperation();
      const channelsOp = new InboxListChannelsOperation();
      const [availRes, channelsRes] = await Promise.all([
        availOp.Execute(
          {
            DateIso: this.SelectedDateIso,
            TimeZone: this.TimeZone,
            Perspective: this.teamPerspective,
            DurationMinutes: this.teamDurationMinutes,
            ParticipantUserIDs: participantIDs,
          },
          { provider: this.ProviderToUse },
        ),
        channelsOp.Execute({ IncludeInactive: false }, { provider: this.ProviderToUse }).catch(() => null),
      ]);

      if (this.destroyed || seq !== this.availabilityLoadSeq) {
        return;
      }

      if (!availRes?.Success || !availRes.Output?.Success) {
        const errMsg = availRes?.Output?.ErrorMessage ?? availRes?.ErrorMessage ?? 'Unable to load live availability.';
        if (errMsg.includes('CONSENT_REQUIRED') && this.SelectedColleagues.length > 0) {
          this.ColleagueConsentWarning =
            'One or more selected colleagues have not accepted availability-sharing consent in a shared Host Pool yet. Showing your own unified availability.';
          await this.loadOwnerOnlyAvailabilityFallback(seq, channelsRes?.Output ?? null);
          return;
        }
        this.IsLoadingAvailability = false;
        this.AvailabilityError = errMsg;
        this.loadedAvailabilityScopeKey = null;
        this.teamModel = null;
        this.destroyTeamController();
        this.cdr.markForCheck();
        return;
      }

      this.applyLiveAvailabilityOutput(availRes.Output, channelsRes?.Output ?? null);
    } catch (err) {
      if (this.destroyed || seq !== this.availabilityLoadSeq) {
        return;
      }
      this.IsLoadingAvailability = false;
      this.AvailabilityError = err instanceof Error ? err.message : 'Unable to load live availability.';
      this.loadedAvailabilityScopeKey = null;
      this.teamModel = null;
      this.destroyTeamController();
      this.cdr.markForCheck();
    }
  }

  public async EnableDiscoveredCalendarAccount(account: DiscoverableCalendarAccount): Promise<void> {
    if (!this.ProviderToUse || this.EnablingAccountIdentifier) {
      return;
    }
    this.EnablingAccountIdentifier = account.AccountIdentifier;
    this.cdr.markForCheck();
    try {
      const op = new InboxSaveCalendarAvailabilityAccountOperation();
      const res = await op.Execute(
        {
          ProviderKey: account.ProviderKey,
          AccountIdentifier: account.AccountIdentifier,
          CalendarID: 'primary',
          DisplayName: account.DisplayName,
          IncludeInFreeBusy: true,
          AvailabilityScope: 'Both',
          ConflictCheckOnly: false,
          IsDefaultWriteTarget: !this.HasLiveAvailabilityAccounts,
          BlockTentative: true,
        },
        { provider: this.ProviderToUse },
      );
      if (this.destroyed) {
        return;
      }
      if (!res?.Success || !res.Output?.Success) {
        this.Notification.emit({
          Message: res?.Output?.ErrorMessage ?? res?.ErrorMessage ?? 'Could not enable calendar account.',
          Style: 'error',
        });
        return;
      }
      this.Notification.emit({
        Message: `Enabled ${account.DisplayName} for unified availability.`,
        Style: 'success',
      });
      await this.RefreshLiveAvailability();
    } catch (err) {
      if (!this.destroyed) {
        this.Notification.emit({
          Message: err instanceof Error ? err.message : 'Could not enable calendar account.',
          Style: 'error',
        });
      }
    } finally {
      if (!this.destroyed) {
        this.EnablingAccountIdentifier = null;
        this.cdr.markForCheck();
      }
    }
  }

  public async LoadBookingLinks(): Promise<void> {
    if (!this.ProviderToUse) {
      this.IsLoadingBookingLinks = false;
      this.BookingLinks = [];
      this.cdr.markForCheck();
      return;
    }

    const currentUser = this.ProviderToUse.CurrentUser;
    if (!currentUser?.ID) {
      this.IsLoadingBookingLinks = false;
      this.BookingLinks = [];
      this.cdr.markForCheck();
      return;
    }

    const seq = ++this.bookingLinksLoadSeq;
    this.IsLoadingBookingLinks = true;
    this.BookingLinksError = null;
    this.hasLoadedBookingLinks = true;
    this.cdr.markForCheck();

    try {
      const rv = RunView.FromMetadataProvider(this.ProviderToUse);
      const res = await rv.RunView<MJSchedulingEventTypeEntity>({
        EntityName: 'MJ: Scheduling Event Types',
        ExtraFilter: `OwnerUserID = '${EscapeSQLString(currentUser.ID)}' AND Status <> 'Archived'`,
        OrderBy: '__mj_UpdatedAt DESC, Name ASC',
        ResultType: 'entity_object',
      });

      if (this.destroyed || seq !== this.bookingLinksLoadSeq) {
        return;
      }
      this.IsLoadingBookingLinks = false;
      if (!res.Success) {
        this.BookingLinksError = res.ErrorMessage || 'Could not load booking links.';
        this.BookingLinks = [];
        this.cdr.markForCheck();
        return;
      }
      this.BookingLinks = res.Results ?? [];
      if (this.SelectedBookingLink) {
        const updated = this.BookingLinks.find((l) => UUIDsEqual(l.ID, this.SelectedBookingLink!.ID)) ?? null;
        this.SelectedBookingLink = updated;
        if (!updated) {
          this.destroyBookingController();
        }
      }
      this.cdr.markForCheck();
    } catch (err) {
      if (this.destroyed || seq !== this.bookingLinksLoadSeq) {
        return;
      }
      this.IsLoadingBookingLinks = false;
      this.BookingLinksError = err instanceof Error ? err.message : 'Could not load booking links.';
      this.BookingLinks = [];
      this.cdr.markForCheck();
    }
  }

  public OpenCreateBookingLinkForm(): void {
    this.NewLinkDraft = this.createInitialLinkDraft();
    this.eventSlugEditedManually = false;
    this.CreateLinkError = null;
    this.ShowCreateLinkForm = true;
    this.cdr.markForCheck();
  }

  public CancelCreateBookingLink(): void {
    this.ShowCreateLinkForm = false;
    this.CreateLinkError = null;
    this.cdr.markForCheck();
  }

  public OnNewLinkNameInput(event: Event): void {
    const name = (event.target as HTMLInputElement).value;
    this.NewLinkDraft = {
      ...this.NewLinkDraft,
      Name: name,
      EventSlug: this.eventSlugEditedManually ? this.NewLinkDraft.EventSlug : SanitizeBookingSlug(name),
    };
  }

  public OnNewLinkEventSlugInput(event: Event): void {
    this.eventSlugEditedManually = true;
    const slug = SanitizeBookingSlug((event.target as HTMLInputElement).value);
    this.NewLinkDraft = { ...this.NewLinkDraft, EventSlug: slug };
  }

  public OnNewLinkFieldInput(field: 'ProfileSlug' | 'Description', event: Event): void {
    const raw = (event.target as HTMLInputElement).value;
    const value = field === 'ProfileSlug' ? SanitizeBookingSlug(raw) : raw;
    this.NewLinkDraft = { ...this.NewLinkDraft, [field]: value };
  }

  public OnNewLinkDurationChange(event: Event): void {
    const num = Number((event.target as HTMLSelectElement).value);
    if (Number.isFinite(num) && num >= 5 && num <= 480) {
      this.NewLinkDraft = { ...this.NewLinkDraft, DurationMinutes: num };
    }
  }

  public OnNewLinkHostModeChange(event: Event): void {
    const raw = (event.target as HTMLSelectElement).value;
    if (raw === 'OneOnOne' || raw === 'Collective' || raw === 'RoundRobin') {
      this.NewLinkDraft = { ...this.NewLinkDraft, HostMode: raw };
    }
  }

  public OnNewLinkLocationModeChange(event: Event): void {
    const raw = (event.target as HTMLSelectElement).value;
    if (
      raw === 'AutoConference' ||
      raw === 'Teams' ||
      raw === 'GoogleMeet' ||
      raw === 'MJMeet' ||
      raw === 'InPerson' ||
      raw === 'Phone' ||
      raw === 'Custom'
    ) {
      this.NewLinkDraft = { ...this.NewLinkDraft, LocationMode: raw };
    }
  }

  public async SubmitCreateBookingLink(): Promise<void> {
    if (!this.ProviderToUse?.CurrentUser?.ID) {
      this.CreateLinkError = 'You must be signed in to create a booking link.';
      this.cdr.markForCheck();
      return;
    }
    const validationError = this.validateNewLinkDraft(this.NewLinkDraft);
    if (validationError) {
      this.CreateLinkError = validationError;
      this.cdr.markForCheck();
      return;
    }

    this.IsCreatingLink = true;
    this.CreateLinkError = null;
    this.cdr.markForCheck();

    try {
      const poolID = await this.ensureOwnerHostPool(this.NewLinkDraft.HostMode);
      if (!poolID) {
        return;
      }
      const created = await this.createSchedulingEventTypeRecord(poolID);
      if (!created) {
        return;
      }
      this.ShowCreateLinkForm = false;
      this.Notification.emit({
        Message: `Created booking link /book/${created.ProfileSlug}/${created.EventSlug}`,
        Style: 'success',
      });
      await this.LoadBookingLinks();
      const fresh = this.BookingLinks.find((l) => UUIDsEqual(l.ID, created.ID)) ?? created;
      await this.SelectBookingLinkForPreview(fresh);
    } catch (err) {
      if (!this.destroyed) {
        this.CreateLinkError = err instanceof Error ? err.message : 'Failed creating booking link.';
      }
    } finally {
      if (!this.destroyed) {
        this.IsCreatingLink = false;
        this.cdr.markForCheck();
      }
    }
  }

  public BuildBookingLinkUrl(profileSlug: string, eventSlug: string): string {
    const origin = this.resolvePublicBookingOrigin();
    return `${origin}/book/${profileSlug}/${eventSlug}`;
  }

  public async CopyBookingLink(link: MJSchedulingEventTypeEntity): Promise<void> {
    const url = this.BuildBookingLinkUrl(link.ProfileSlug, link.EventSlug);
    const copied = await this.copyTextToClipboard(url);
    if (this.destroyed) {
      return;
    }
    if (copied) {
      this.markBookingLinkCopied(link.ID, url);
      this.Notification.emit({ Message: `Copied ${url}`, Style: 'success' });
    } else {
      this.clearCopiedFeedback();
      this.CopyStatusAnnouncement = `Unable to copy automatically. Booking link: ${url}`;
      this.Notification.emit({ Message: `Booking link: ${url}`, Style: 'info' });
      this.cdr.markForCheck();
    }
  }

  public IsBookingLinkCopied(link: MJSchedulingEventTypeEntity): boolean {
    return Boolean(this.CopiedBookingLinkID && UUIDsEqual(this.CopiedBookingLinkID, link.ID));
  }

  private markBookingLinkCopied(linkID: string, url: string): void {
    if (this.copiedFeedbackTimer !== null) {
      clearTimeout(this.copiedFeedbackTimer);
      this.copiedFeedbackTimer = null;
    }
    this.CopiedBookingLinkID = linkID;
    // Clear then re-apply on next microtask when repeating the exact same text so aria-live re-announces
    const announcement = `Copied booking link ${url}`;
    if (this.CopyStatusAnnouncement === announcement) {
      this.CopyStatusAnnouncement = '';
      this.cdr.markForCheck();
      queueMicrotask(() => {
        if (!this.destroyed) {
          this.CopyStatusAnnouncement = announcement;
          this.cdr.markForCheck();
        }
      });
    } else {
      this.CopyStatusAnnouncement = announcement;
    }
    this.copiedFeedbackTimer = setTimeout(() => {
      this.copiedFeedbackTimer = null;
      if (!this.destroyed) {
        this.CopiedBookingLinkID = null;
        this.cdr.markForCheck();
      }
    }, COPY_CONFIRMATION_DURATION_MS);
    this.cdr.markForCheck();
  }

  private clearCopiedFeedback(): void {
    if (this.copiedFeedbackTimer !== null) {
      clearTimeout(this.copiedFeedbackTimer);
      this.copiedFeedbackTimer = null;
    }
    this.CopiedBookingLinkID = null;
  }

  private async copyTextToClipboard(text: string): Promise<boolean> {
    if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        // Fall back to execCommand when Clipboard API rejects (e.g. HTTP, Electron, sandbox)
      }
    }
    return this.copyViaLegacyExecCommand(text);
  }

  private copyViaLegacyExecCommand(text: string): boolean {
    if (typeof document === 'undefined' || !document.body || typeof document.execCommand !== 'function') {
      return false;
    }
    const previousActive = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.setAttribute('aria-hidden', 'true');
    textarea.tabIndex = -1;
    textarea.style.position = 'fixed';
    textarea.style.top = '0';
    textarea.style.left = '-9999px';
    textarea.style.opacity = '0';
    textarea.style.pointerEvents = 'none';
    document.body.appendChild(textarea);
    try {
      textarea.focus({ preventScroll: true });
      textarea.select();
      textarea.setSelectionRange(0, text.length);
      return Boolean(document.execCommand('copy'));
    } catch {
      return false;
    } finally {
      textarea.remove();
      if (previousActive && typeof previousActive.focus === 'function') {
        try {
          previousActive.focus({ preventScroll: true });
        } catch {
          // Ignore focus restore failures on detached elements
        }
      }
    }
  }

  public async ToggleBookingLinkStatus(link: MJSchedulingEventTypeEntity): Promise<void> {
    if (this.TogglingBookingLinkID) {
      return;
    }
    const nextStatus: MJSchedulingEventTypeEntity['Status'] =
      link.Status === 'Published' ? 'Paused' : 'Published';
    const prevStatus = link.Status;
    this.TogglingBookingLinkID = link.ID;
    this.cdr.markForCheck();
    try {
      link.Status = nextStatus;
      const saved = await link.Save();
      if (this.destroyed) {
        return;
      }
      if (!saved) {
        link.Status = prevStatus;
        this.Notification.emit({
          Message: `Could not update status: ${link.LatestResult?.CompleteMessage ?? 'unknown error'}`,
          Style: 'error',
        });
        return;
      }
      this.Notification.emit({
        Message: `${link.Name} is now ${nextStatus}.`,
        Style: 'success',
      });
    } catch (err) {
      link.Status = prevStatus;
      if (!this.destroyed) {
        this.Notification.emit({
          Message: err instanceof Error ? err.message : 'Could not update booking link status.',
          Style: 'error',
        });
      }
    } finally {
      if (!this.destroyed) {
        this.TogglingBookingLinkID = null;
        this.cdr.markForCheck();
      }
    }
  }

  public IsBookingLinkSelected(link: MJSchedulingEventTypeEntity): boolean {
    return Boolean(this.SelectedBookingLink && UUIDsEqual(this.SelectedBookingLink.ID, link.ID));
  }

  public IsTogglingBookingLink(link: MJSchedulingEventTypeEntity): boolean {
    return Boolean(this.TogglingBookingLinkID && UUIDsEqual(this.TogglingBookingLinkID, link.ID));
  }

  public async SelectBookingLinkForPreview(link: MJSchedulingEventTypeEntity): Promise<void> {
    this.SelectedBookingLink = link;
    this.loadedPreviewScopeKey = null;
    this.bookingModel = null;
    this.cdr.markForCheck();
    await this.loadLivePreviewSlotsForLink(link, link.DefaultDurationMinutes, this.TimeZone);
  }

  public CloseBookingLinkPreview(): void {
    ++this.previewLoadSeq;
    this.IsLoadingPreviewSlots = false;
    this.loadedPreviewScopeKey = null;
    this.pendingPreviewScopeKey = null;
    this.SelectedBookingLink = null;
    this.bookingModel = null;
    this.destroyBookingController();
    this.cdr.markForCheck();
  }

  private async loadOwnerOnlyAvailabilityFallback(
    seq: number,
    channelsOutput: { ChannelTypesJSON: string; AccountsJSON: string; ConnectedAccountsJSON: string } | null,
  ): Promise<void> {
    if (!this.ProviderToUse?.CurrentUser?.ID) {
      return;
    }
    const op = new InboxGetUnifiedAvailabilityOperation();
    const res = await op.Execute(
      {
        DateIso: this.SelectedDateIso,
        TimeZone: this.TimeZone,
        Perspective: this.teamPerspective,
        DurationMinutes: this.teamDurationMinutes,
        ParticipantUserIDs: [this.ProviderToUse.CurrentUser.ID],
      },
      { provider: this.ProviderToUse },
    );
    if (this.destroyed || seq !== this.availabilityLoadSeq) {
      return;
    }
    if (!res?.Success || !res.Output?.Success) {
      this.IsLoadingAvailability = false;
      this.AvailabilityError = res?.Output?.ErrorMessage ?? res?.ErrorMessage ?? 'Unable to load availability.';
      this.cdr.markForCheck();
      return;
    }
    this.applyLiveAvailabilityOutput(res.Output, channelsOutput, []);
  }

  private applyLiveAvailabilityOutput(
    output: NonNullable<Awaited<ReturnType<InboxGetUnifiedAvailabilityOperation['Execute']>>['Output']>,
    channelsOutput: { ChannelTypesJSON: string; AccountsJSON: string; ConnectedAccountsJSON: string } | null,
    colleaguesOverride?: readonly SchedulingColleagueSummary[],
  ): void {
    const user = this.ProviderToUse?.CurrentUser;
    const model = BuildLiveTeamSchedulerModel({
      Output: output,
      OwnerUserID: user?.ID ?? 'current-user',
      OwnerDisplayName: user?.Name || user?.Email || 'You',
      OwnerEmail: user?.Email ?? '',
      SelectedColleagues: colleaguesOverride ?? this.SelectedColleagues,
      DurationMinutes: this.teamDurationMinutes,
      SelectedSlotIndex: this.teamSelectedSlotIndex,
      StatusMessage: null,
      IsDispatching: false,
    });
    this.teamModel = model;
    this.loadedAvailabilityScopeKey = this.computeCurrentAvailabilityScopeKey();
    this.DiscoverableAccounts = channelsOutput
      ? ExtractDiscoverableCalendarAccounts(channelsOutput, model.Accounts)
      : [];
    this.IsLoadingAvailability = false;
    this.AvailabilityError = null;
    if (model.Accounts.length > 0) {
      this.syncTeamController(model);
    } else {
      this.destroyTeamController();
    }
    this.cdr.markForCheck();
  }

  private syncTeamController(model: TeamSchedulerModel): void {
    const hostEl = this.teamHostRef?.nativeElement;
    if (!hostEl) {
      return;
    }
    if (!this.teamController) {
      this.teamController = new TeamSchedulerController(hostEl, model, {
        OnPerspectiveChange: (perspective) => {
          this.teamPerspective = perspective;
          void this.RefreshLiveAvailability();
        },
        OnDurationChange: (durationMinutes) => {
          this.teamDurationMinutes = durationMinutes;
          this.teamSelectedSlotIndex = 0;
          void this.RefreshLiveAvailability();
        },
        OnAccountToggle: (accountID, includeInFreeBusy) => {
          void this.persistAccountRuleChange(accountID, { IncludeInFreeBusy: includeInFreeBusy });
        },
        OnShadowToggle: (accountID, enabled) => {
          void this.persistAccountRuleChange(accountID, { ShadowSyncEnabled: enabled });
        },
        OnSlotSelect: (slotIndex) => {
          this.teamSelectedSlotIndex = slotIndex;
          if (this.teamModel) {
            this.teamModel = { ...this.teamModel, SelectedSlotIndex: slotIndex };
            this.teamController?.Update(this.teamModel);
          }
        },
        OnScheduleDispatch: (slot) => {
          void this.dispatchTeamBooking(slot);
        },
      });
    } else {
      this.teamController.Update(model);
    }
  }

  private async persistAccountRuleChange(
    accountID: string,
    patch: { IncludeInFreeBusy?: boolean; ShadowSyncEnabled?: boolean },
  ): Promise<void> {
    if (!this.ProviderToUse || !this.teamModel) {
      return;
    }
    const target = this.teamModel.Accounts.find((a) => UUIDsEqual(a.ID, accountID));
    if (!target) {
      return;
    }
    const previousModel = this.teamModel;
    const nextInclude = patch.IncludeInFreeBusy ?? target.IncludeInFreeBusy;
    const nextShadow = patch.ShadowSyncEnabled ?? Boolean(target.ShadowSyncEnabled);

    this.teamModel = {
      ...this.teamModel,
      Accounts: this.teamModel.Accounts.map((acc) =>
        UUIDsEqual(acc.ID, accountID)
          ? { ...acc, IncludeInFreeBusy: nextInclude, ShadowSyncEnabled: nextShadow }
          : acc,
      ),
    };
    this.teamController?.Update(this.teamModel);

    try {
      const op = new InboxSaveCalendarAvailabilityAccountOperation();
      const res = await op.Execute(
        {
          ID: target.ID,
          ProviderKey: target.ProviderKey,
          AccountIdentifier: target.AccountIdentifier,
          CalendarID: target.CalendarID,
          DisplayName: target.DisplayName,
          IncludeInFreeBusy: nextInclude,
          AvailabilityScope: target.AvailabilityScope,
          ConflictCheckOnly: target.ConflictCheckOnly,
          IsDefaultWriteTarget: target.IsDefaultWriteTarget,
          BlockTentative: target.BlockTentative,
          ShadowSyncConfigJSON: nextShadow ? JSON.stringify({ Enabled: true }) : null,
        },
        { provider: this.ProviderToUse },
      );
      if (this.destroyed) {
        return;
      }
      if (!res?.Success || !res.Output?.Success) {
        this.teamModel = previousModel;
        this.teamController?.Update(previousModel);
        this.Notification.emit({
          Message: res?.Output?.ErrorMessage ?? res?.ErrorMessage ?? 'Failed updating calendar account setting.',
          Style: 'error',
        });
        return;
      }
      await this.RefreshLiveAvailability();
    } catch (err) {
      if (!this.destroyed) {
        this.teamModel = previousModel;
        this.teamController?.Update(previousModel);
        this.Notification.emit({
          Message: err instanceof Error ? err.message : 'Failed updating calendar account setting.',
          Style: 'error',
        });
      }
    }
  }

  private async dispatchTeamBooking(slot: SchedulingSlotCandidate): Promise<void> {
    if (!this.ProviderToUse || !this.teamModel || this.IsLoadingAvailability) {
      return;
    }
    const inviteeEmail = this.DispatchInviteeEmail.trim() || this.SelectedColleagues[0]?.Email || '';
    const inviteeName = this.DispatchInviteeName.trim() || this.SelectedColleagues[0]?.Name || inviteeEmail;
    if (!IsSimpleEmail(inviteeEmail)) {
      this.Notification.emit({
        Message: 'Enter a valid invitee email or select a colleague before scheduling.',
        Style: 'warning',
      });
      return;
    }

    this.teamModel = { ...this.teamModel, IsDispatching: true, StatusMessage: 'Dispatching calendar invite…' };
    this.teamController?.Update(this.teamModel);

    try {
      const op = new InboxDispatchTeamBookingOperation();
      const res = await op.Execute(
        {
          Title: this.DispatchTitle.trim() || 'Team Sync',
          StartIso: slot.StartIso,
          DurationMinutes: this.teamModel.DurationMinutes,
          InviteeName: inviteeName,
          InviteeEmail: inviteeEmail,
          HostUserIDs: this.SelectedColleagues.map((c) => c.ID),
          TimeZone: this.teamModel.TimeZone,
          LocationMode: 'AutoConference',
        },
        { provider: this.ProviderToUse },
      );
      if (this.destroyed) {
        return;
      }
      if (res?.Success && res.Output?.Success) {
        this.Notification.emit({
          Message: `Scheduled "${this.DispatchTitle.trim() || 'Team Sync'}" (${res.Output.BookingID ?? 'confirmed'}).`,
          Style: 'success',
        });
        await this.RefreshLiveAvailability();
        return;
      }
      const errMsg = res?.Output?.ErrorMessage ?? res?.ErrorMessage ?? 'Could not dispatch calendar invite.';
      this.teamModel = { ...this.teamModel, IsDispatching: false, StatusMessage: errMsg };
      this.teamController?.Update(this.teamModel);
      this.Notification.emit({ Message: errMsg, Style: 'error' });
    } catch (err) {
      if (!this.destroyed) {
        const errMsg = err instanceof Error ? err.message : 'Calendar invite dispatch failed.';
        this.teamModel = { ...this.teamModel, IsDispatching: false, StatusMessage: errMsg };
        this.teamController?.Update(this.teamModel);
        this.Notification.emit({ Message: errMsg, Style: 'error' });
      }
    }
  }

  private async searchColleagues(query: string, seq: number): Promise<void> {
    if (!this.ProviderToUse) {
      return;
    }
    const currentUserID = this.ProviderToUse.CurrentUser?.ID ?? '';
    const safeLike = EscapeSqlLikePattern(query);
    try {
      const rv = RunView.FromMetadataProvider(this.ProviderToUse);
      const res = await rv.RunView<SchedulingColleagueSummary>({
        EntityName: 'MJ: Users',
        Fields: ['ID', 'Name', 'Email'],
        ExtraFilter: `IsActive = 1 AND (Name LIKE '%${safeLike}%' ESCAPE '\\' OR Email LIKE '%${safeLike}%' ESCAPE '\\')`,
        OrderBy: 'Name ASC',
        MaxRows: COLLEAGUE_SEARCH_MAX_ROWS,
        ResultType: 'simple',
      });
      if (this.destroyed || seq !== this.colleagueSearchSeq) {
        return;
      }
      if (!res.Success) {
        this.ColleagueSearchResults = [];
        this.cdr.markForCheck();
        return;
      }
      this.ColleagueSearchResults = (res.Results ?? []).filter(
        (u) => !UUIDsEqual(u.ID, currentUserID) && !HasColleagueWithId(this.SelectedColleagues, u.ID),
      );
      this.cdr.markForCheck();
    } catch {
      if (!this.destroyed && seq === this.colleagueSearchSeq) {
        this.ColleagueSearchResults = [];
        this.cdr.markForCheck();
      }
    }
  }

  private async ensureOwnerHostPool(
    hostMode: MJSchedulingEventTypeEntity['HostMode'],
  ): Promise<string | null> {
    const provider = this.ProviderToUse;
    const currentUser = provider?.CurrentUser;
    if (!provider || !currentUser?.ID) {
      return null;
    }
    const rv = RunView.FromMetadataProvider(provider);
    const existing = await rv.RunView<{ ID: string }>({
      EntityName: 'MJ: Scheduling Host Pools',
      Fields: ['ID'],
      ExtraFilter: `OwnerUserID = '${EscapeSQLString(currentUser.ID)}' AND HostMode = '${EscapeSQLString(hostMode)}' AND Status = 'Active'`,
      MaxRows: 1,
      ResultType: 'simple',
    });
    if (!existing.Success) {
      this.CreateLinkError = `Could not look up scheduling host pool: ${existing.ErrorMessage || 'unknown error'}`;
      return null;
    }
    if (existing.Results.length > 0) {
      return existing.Results[0]!.ID;
    }

    const pool = await provider.GetEntityObject<MJSchedulingHostPoolEntity>(
      'MJ: Scheduling Host Pools',
      currentUser,
    );
    pool.OwnerUserID = currentUser.ID;
    pool.Name = `${currentUser.Name || currentUser.Email || 'Personal'} (${hostMode})`;
    pool.HostMode = hostMode;
    pool.DistributionPolicy = 'Balanced';
    pool.FairnessWindowDays = 30;
    pool.PolicyRevision = 1;
    pool.Status = 'Active';
    const poolSaved = await pool.Save();
    if (!poolSaved) {
      this.CreateLinkError = `Could not create host pool: ${pool.LatestResult?.CompleteMessage ?? 'unknown error'}`;
      return null;
    }

    const member = await provider.GetEntityObject<MJSchedulingHostPoolMemberEntity>(
      'MJ: Scheduling Host Pool Members',
      currentUser,
    );
    member.HostPoolID = pool.ID;
    member.UserID = currentUser.ID;
    member.HostRole = 'Organizer';
    member.Weight = 1;
    member.Priority = 100;
    member.ConsentStatus = 'Accepted';
    member.ConsentedPolicyRevision = pool.PolicyRevision;
    member.ConsentedAt = new Date();
    member.ColdStartBaselineCount = 0;
    member.Status = 'Active';
    const memberSaved = await member.Save();
    if (!memberSaved) {
      this.CreateLinkError = `Could not add organizer to host pool: ${member.LatestResult?.CompleteMessage ?? 'unknown error'}`;
      return null;
    }
    return pool.ID;
  }

  private async createSchedulingEventTypeRecord(
    hostPoolID: string,
  ): Promise<MJSchedulingEventTypeEntity | null> {
    const provider = this.ProviderToUse;
    const currentUser = provider?.CurrentUser;
    if (!provider || !currentUser?.ID) {
      return null;
    }
    const entity = await provider.GetEntityObject<MJSchedulingEventTypeEntity>(
      'MJ: Scheduling Event Types',
      currentUser,
    );
    const durationMinutes = Math.round(this.NewLinkDraft.DurationMinutes);
    entity.OwnerUserID = currentUser.ID;
    entity.HostPoolID = hostPoolID;
    entity.Name = this.NewLinkDraft.Name.trim();
    entity.ProfileSlug = this.NewLinkDraft.ProfileSlug.trim();
    entity.EventSlug = this.NewLinkDraft.EventSlug.trim();
    entity.Description = this.NewLinkDraft.Description.trim() || null;
    entity.HostMode = this.NewLinkDraft.HostMode;
    entity.DefaultDurationMinutes = durationMinutes;
    entity.AllowedDurationsJSON = JSON.stringify([durationMinutes]);
    entity.LocationMode = this.NewLinkDraft.LocationMode;
    entity.VerificationPolicy = 'RiskBased';
    entity.Status = 'Published';
    const saved = await entity.Save();
    if (!saved) {
      this.CreateLinkError = `Could not save booking link: ${entity.LatestResult?.CompleteMessage ?? 'unknown error'}`;
      return null;
    }
    return entity;
  }

  private async loadLivePreviewSlotsForLink(
    link: MJSchedulingEventTypeEntity,
    durationMinutes: number,
    timeZone: string,
  ): Promise<void> {
    if (!this.ProviderToUse?.CurrentUser?.ID) {
      return;
    }
    const seq = ++this.previewLoadSeq;
    const scopeKey = `${link.ID.trim().toLowerCase()}|${durationMinutes}|${timeZone}`;
    this.pendingPreviewScopeKey = scopeKey;
    this.IsLoadingPreviewSlots = true;
    this.cdr.markForCheck();

    const nowMs = Date.now();
    const horizonDays = Math.min(Math.max(1, link.RollingHorizonDays || BOOKING_PREVIEW_HORIZON_DAYS), BOOKING_PREVIEW_HORIZON_DAYS);
    const startIso = new Date(nowMs).toISOString();
    const endIso = new Date(nowMs + horizonDays * MS_PER_DAY).toISOString();

    let slotStartIsos: string[] = [];
    try {
      const op = new InboxFindMutualMeetingTimesOperation();
      const res = await op.Execute(
        {
          ParticipantUserIDs: [this.ProviderToUse.CurrentUser.ID],
          StartIso: startIso,
          EndIso: endIso,
          DurationMinutes: durationMinutes,
          BufferMinutes: Math.max(link.BufferBeforeMinutes, link.BufferAfterMinutes),
          TimeZone: timeZone,
        },
        { provider: this.ProviderToUse },
      );
      if (res?.Success && res.Output?.Success && Array.isArray(res.Output.Slots)) {
        slotStartIsos = res.Output.Slots.map((s) => s.StartIso);
      }
    } catch {
      slotStartIsos = [];
    }

    if (
      this.destroyed ||
      seq !== this.previewLoadSeq ||
      !this.SelectedBookingLink ||
      !UUIDsEqual(this.SelectedBookingLink.ID, link.ID)
    ) {
      return;
    }
    const user = this.ProviderToUse.CurrentUser;
    const model = BuildLiveBookingWidgetModel({
      EventType: link,
      HostDisplayName: user?.Name || user?.Email || 'Host',
      HostEmail: user?.Email ?? '',
      InviteeTimeZone: timeZone,
      SelectedDurationMinutes: durationMinutes,
      SlotStartIsos: slotStartIsos,
      PreviousModel: this.bookingModel,
    });
    this.bookingModel = model;
    this.loadedPreviewScopeKey = scopeKey;
    this.IsLoadingPreviewSlots = false;
    this.syncBookingController(model);
    this.cdr.markForCheck();
  }

  private syncBookingController(model: BookingWidgetModel): void {
    const hostEl = this.bookingHostRef?.nativeElement;
    if (!hostEl) {
      return;
    }
    if (!this.bookingController) {
      this.bookingController = new BookingWidgetController(
        hostEl,
        model,
        this.buildBookingControllerCallbacks(),
        {
          ShowShowcaseToolbar: false,
          BaseHostUrl: this.resolvePublicBookingOrigin(),
        },
      );
    } else {
      this.bookingController.Update(model);
    }
  }

  private buildBookingControllerCallbacks(): ConstructorParameters<typeof BookingWidgetController>[2] {
    return {
      OnDurationChange: (durationMinutes) => {
        if (this.SelectedBookingLink && this.bookingModel) {
          void this.loadLivePreviewSlotsForLink(
            this.SelectedBookingLink,
            durationMinutes,
            this.bookingModel.InviteeTimeZone,
          );
        }
      },
      OnDateSelect: (localDate) => {
        if (this.bookingModel) {
          const firstSlot = this.bookingModel.EventType.AvailableSlotsByDate[localDate]?.[0] ?? null;
          this.bookingModel = { ...this.bookingModel, SelectedDate: localDate, SelectedSlotIso: firstSlot };
          this.bookingController?.Update(this.bookingModel);
        }
      },
      OnTimeZoneChange: (timeZone) => {
        if (this.SelectedBookingLink && this.bookingModel) {
          void this.loadLivePreviewSlotsForLink(
            this.SelectedBookingLink,
            this.bookingModel.SelectedDurationMinutes,
            timeZone,
          );
        }
      },
      OnSlotSelect: (slotIso) => {
        if (this.bookingModel) {
          this.bookingModel = { ...this.bookingModel, SelectedSlotIso: slotIso };
          this.bookingController?.Update(this.bookingModel);
        }
      },
      OnFieldChange: (field, value) => {
        if (this.bookingModel) {
          this.bookingModel = { ...this.bookingModel, [field]: value, ErrorMessage: null };
          this.bookingController?.Update(this.bookingModel);
        }
      },
      OnIntakeAnswerChange: (key, value) => {
        if (this.bookingModel) {
          this.bookingModel = {
            ...this.bookingModel,
            IntakeAnswers: { ...this.bookingModel.IntakeAnswers, [key]: value },
          };
          this.bookingController?.Update(this.bookingModel);
        }
      },
      OnConfirmBooking: () => {
        void this.confirmBookingFromLivePreview();
      },
      OnResetBooking: () => {
        if (this.bookingModel) {
          this.bookingModel = { ...this.bookingModel, ConfirmedReceipt: null, ErrorMessage: null };
          this.bookingController?.Update(this.bookingModel);
        }
      },
    };
  }

  private async confirmBookingFromLivePreview(): Promise<void> {
    if (!this.ProviderToUse || !this.bookingModel || !this.SelectedBookingLink || this.IsLoadingPreviewSlots) {
      return;
    }
    const chosenSlot = this.bookingModel.SelectedSlotIso;
    const inviteeName = this.bookingModel.InviteeName.trim();
    const inviteeEmail = this.bookingModel.InviteeEmail.trim();
    if (!chosenSlot || !inviteeName || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(inviteeEmail)) {
      this.bookingModel = {
        ...this.bookingModel,
        ErrorMessage: 'Select a slot and enter invitee name and valid email to book.',
      };
      this.bookingController?.Update(this.bookingModel);
      return;
    }

    this.bookingModel = { ...this.bookingModel, IsSubmitting: true, ErrorMessage: null };
    this.bookingController?.Update(this.bookingModel);

    try {
      const op = new InboxDispatchTeamBookingOperation();
      const res = await op.Execute(
        {
          Title: this.SelectedBookingLink.Name,
          StartIso: chosenSlot,
          DurationMinutes: this.bookingModel.SelectedDurationMinutes,
          InviteeName: inviteeName,
          InviteeEmail: inviteeEmail,
          TimeZone: this.bookingModel.InviteeTimeZone,
          LocationMode: this.SelectedBookingLink.LocationMode,
        },
        { provider: this.ProviderToUse },
      );
      if (this.destroyed || !this.bookingModel) {
        return;
      }
      if (!res?.Success || !res.Output?.Success || !res.Output.BookingID) {
        this.bookingModel = {
          ...this.bookingModel,
          IsSubmitting: false,
          ErrorMessage: res?.Output?.ErrorMessage ?? res?.ErrorMessage ?? 'Booking failed.',
        };
        this.bookingController?.Update(this.bookingModel);
        return;
      }
      const slugPath = `/book/${this.SelectedBookingLink.ProfileSlug}/${this.SelectedBookingLink.EventSlug}`;
      this.bookingModel = {
        ...this.bookingModel,
        IsSubmitting: false,
        ErrorMessage: null,
        ConfirmedReceipt: {
          BookingID: res.Output.BookingID,
          SummaryText: `Confirmed ${this.SelectedBookingLink.Name} (${this.bookingModel.SelectedDurationMinutes} min) · ID ${res.Output.BookingID}`,
          Revision: res.Output.Revision ?? 1,
          RescheduleUrl: `${slugPath}?action=reschedule`,
          CancelUrl: `${slugPath}?action=cancel`,
          ConferenceLabel: res.Output.ConferenceURL ?? this.bookingModel.EventType.LocationLabel,
        },
      };
      this.bookingController?.Update(this.bookingModel);
      this.Notification.emit({
        Message: `Booking confirmed (${res.Output.BookingID}).`,
        Style: 'success',
      });
    } catch (err) {
      if (!this.destroyed && this.bookingModel) {
        this.bookingModel = {
          ...this.bookingModel,
          IsSubmitting: false,
          ErrorMessage: err instanceof Error ? err.message : 'Booking confirmation failed.',
        };
        this.bookingController?.Update(this.bookingModel);
      }
    }
  }

  private createInitialLinkDraft(): NewBookingLinkDraft {
    const user = this.ProviderToUse?.CurrentUser;
    return {
      Name: '',
      ProfileSlug: DeriveDefaultProfileSlug(user?.Name, user?.Email),
      EventSlug: '',
      Description: '',
      DurationMinutes: DEFAULT_MEETING_DURATION_MINUTES,
      HostMode: 'OneOnOne',
      LocationMode: 'AutoConference',
    };
  }

  private validateNewLinkDraft(draft: NewBookingLinkDraft): string | null {
    if (!draft.Name.trim()) {
      return 'Enter an event name for this booking link.';
    }
    if (!BOOKING_SLUG_REGEX.test(draft.ProfileSlug.trim())) {
      return 'Profile slug must contain only lowercase letters, numbers, and hyphens.';
    }
    if (!BOOKING_SLUG_REGEX.test(draft.EventSlug.trim())) {
      return 'Event slug must contain only lowercase letters, numbers, and hyphens.';
    }
    if (!Number.isFinite(draft.DurationMinutes) || draft.DurationMinutes < 5 || draft.DurationMinutes > 480) {
      return 'Duration must be between 5 and 480 minutes.';
    }
    return null;
  }

  /** Copy Link button helper: resolves base origin + optional base href sub-path (e.g. `/explorer`). */
  private resolvePublicBookingOrigin(): string {
    if (this._publicBookingHostUrl.trim()) {
      return this._publicBookingHostUrl.trim().replace(/\/+$/, '');
    }
    if (typeof document !== 'undefined' && document.baseURI) {
      try {
        const parsed = new URL(document.baseURI);
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
          const basePath = parsed.pathname.replace(/\/+$/, '');
          return `${parsed.origin}${basePath}`;
        }
      } catch {
        // Fall through to location.origin
      }
    }
    if (typeof globalThis.location !== 'undefined' && globalThis.location?.origin) {
      return globalThis.location.origin;
    }
    return '';
  }

  private destroyTeamController(): void {
    this.teamController?.Destroy();
    this.teamController = null;
  }

  private destroyBookingController(): void {
    this.bookingController?.Destroy();
    this.bookingController = null;
  }
}

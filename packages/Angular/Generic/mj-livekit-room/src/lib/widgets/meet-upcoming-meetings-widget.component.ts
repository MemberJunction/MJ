import { CommonModule } from '@angular/common';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  EventEmitter,
  Input,
  Output,
} from '@angular/core';
import { RunView } from '@memberjunction/core';
import type { MJMeetingEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, RegisterClass } from '@memberjunction/global';
import type { JsonObject, WidgetHostProps } from '@memberjunction/interactive-component-types';
import {
  ResolveMeetingEmbedCardViewModel,
  type MeetingEmbedCardViewModel,
} from '@memberjunction/livekit-room-core';
import {
  BaseDashboardPart,
  BuildWidgetDiscoveryFromCompiledClass,
  type WidgetDiscoveryMetadata,
} from '@memberjunction/ng-dashboard-viewer';
import {
  MJMeetingCardWidgetComponent,
  type AfterDownloadMeetingIcsEventArgs,
  type AfterJoinMeetingEventArgs,
  type AfterOpenReplayEventArgs,
} from '@memberjunction/ng-livekit-room';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import {
  MeetJoinRequestedEventArgs,
  MeetReplayRequestedEventArgs,
  MeetScheduleRequestedEventArgs,
  TriggerIcsFileDownload,
} from './meet-widget-events';

/** Registered ClassFactory key for {@link MeetUpcomingMeetingsWidgetComponent}. */
export const MEET_UPCOMING_MEETINGS_WIDGET_CLASS = 'MeetUpcomingMeetingsWidget' as const;

/** Default maximum number of upcoming meetings loaded by {@link MeetUpcomingMeetingsWidgetComponent}. */
const DEFAULT_MAX_UPCOMING_MEETINGS = 5; // Keeps dashboard card height compact on Home/Dashboard/Tray surfaces

/** Projected row returned by `RunView` on `MJ: Meetings` with `ResultType: 'simple'`. */
export interface UpcomingMeetingSummaryRow {
  ID: string;
  Title: string;
  Status: MJMeetingEntity['Status'];
  ScheduledStartAt?: Date | string | null;
  ScheduledEndAt?: Date | string | null;
  StartedAt?: Date | string | null;
  EndedAt?: Date | string | null;
  HostUser?: string | null;
  JoinCode?: string | null;
  AllowPhoneDialIn?: boolean;
  DialInPhoneNumber?: string | null;
  DialInCode?: string | null;
  WaitingRoomEnabled?: boolean;
  AccessPolicy?: MJMeetingEntity['AccessPolicy'] | null;
  TranscriptID?: string | null;
}

/**
 * L2 compiled `BaseDashboardPart` widget loading upcoming & live Core `MJ: Meetings` via
 * `RunView.FromMetadataProvider(this.ProviderToUse)` (`ResultType: 'simple'`) and rendering
 * them with compact L1 `<mj-meeting-card-widget>` cards.
 *
 * Strictly L2: emits `NavigationRequested` via `BaseDashboardPart.RequestOpenNavItem` and
 * typed outputs with zero `@angular/router` or `@memberjunction/ng-shared` dependencies.
 */
@RegisterClass(BaseDashboardPart, 'MeetUpcomingMeetingsWidget')
@Component({
  standalone: true,
  selector: 'mj-meet-upcoming-meetings-widget',
  imports: [CommonModule, MJButtonDirective, MJMeetingCardWidgetComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="mj-mumw" data-testid="meet-upcoming-meetings-widget">
      <header class="mj-mumw__header">
        <div class="mj-mumw__title-group">
          <i class="fa-solid fa-calendar-days"></i>
          <h4 class="mj-mumw__title">{{ WidgetTitle }}</h4>
        </div>
        <div class="mj-mumw__header-actions">
          <button
            mjButton
            type="button"
            Variant="flat"
            Size="sm"
            data-testid="upcoming-meetings-refresh-btn"
            [disabled]="IsLoading"
            (click)="loadContent()">
            <i class="fa-solid fa-rotate" [class.fa-spin]="IsLoading"></i>
            Refresh
          </button>
          <button
            mjButton
            type="button"
            Variant="outline"
            Size="sm"
            data-testid="upcoming-meetings-schedule-btn"
            (click)="OnScheduleClicked()">
            <i class="fa-solid fa-plus"></i>
            Schedule
          </button>
        </div>
      </header>

      @if (IsLoading && UpcomingCards.length === 0) {
        <div class="mj-mumw__state" data-testid="upcoming-meetings-loading">
          <i class="fa-solid fa-spinner fa-spin"></i>
          <span>Loading upcoming meetings…</span>
        </div>
      } @else if (ErrorMessage) {
        <div class="mj-mumw__state mj-mumw__state--error" role="alert" data-testid="upcoming-meetings-error">
          <i class="fa-solid fa-triangle-exclamation"></i>
          <span>{{ ErrorMessage }}</span>
        </div>
      } @else if (UpcomingCards.length === 0) {
        <div class="mj-mumw__empty" data-testid="upcoming-meetings-empty">
          <p>No upcoming or live meetings scheduled.</p>
          <button
            mjButton
            type="button"
            Variant="primary"
            Size="sm"
            (click)="OnScheduleClicked()">
            <i class="fa-solid fa-calendar-plus"></i>
            Schedule a Meeting
          </button>
        </div>
      } @else {
        <div class="mj-mumw__list" data-testid="upcoming-meetings-list">
          @for (item of UpcomingCards; track item.ViewModel.MeetingID) {
            <mj-meeting-card-widget
              [ViewModel]="item.ViewModel"
              [Compact]="true"
              [IcsStartsAt]="item.Row.ScheduledStartAt ?? item.Row.StartedAt ?? null"
              [IcsEndsAt]="item.Row.ScheduledEndAt ?? item.Row.EndedAt ?? null"
              (AfterJoin)="OnJoinClicked($event)"
              (AfterOpenReplay)="OnReplayClicked($event)"
              (AfterDownloadIcs)="OnDownloadIcs($event)" />
          }
        </div>
      }
    </section>
  `,
  styles: [`
    .mj-mumw {
      display: flex;
      flex-direction: column;
      gap: 0.75rem;
      padding: 1rem;
      border-radius: 12px;
      background: var(--mj-bg-surface);
      border: 1px solid var(--mj-border-default);
      color: var(--mj-text-primary);
      height: 100%;
      box-sizing: border-box;
    }

    .mj-mumw__header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
    }

    .mj-mumw__title-group {
      display: flex;
      align-items: center;
      gap: 0.5rem;
      color: var(--mj-text-primary);
    }

    .mj-mumw__title {
      margin: 0;
      font-size: 1rem;
      font-weight: 600;
    }

    .mj-mumw__header-actions {
      display: flex;
      align-items: center;
      gap: 0.375rem;
    }

    .mj-mumw__list {
      display: flex;
      flex-direction: column;
      gap: 0.625rem;
    }

    .mj-mumw__state {
      display: flex;
      align-items: center;
      gap: 0.5rem;
      padding: 0.75rem;
      border-radius: 8px;
      background: var(--mj-bg-surface-card);
      color: var(--mj-text-secondary);
      font-size: 0.875rem;
    }

    .mj-mumw__state--error {
      background: var(--mj-status-error-bg);
      border: 1px solid var(--mj-status-error-border);
      color: var(--mj-status-error-text);
    }

    .mj-mumw__empty {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 0.625rem;
      padding: 0.875rem;
      border-radius: 10px;
      background: var(--mj-bg-surface-card);
      border: 1px dashed var(--mj-border-default);
      color: var(--mj-text-secondary);
      font-size: 0.875rem;
    }

    .mj-mumw__empty p {
      margin: 0;
    }
  `],
})
export class MeetUpcomingMeetingsWidgetComponent extends BaseDashboardPart {
  public static readonly WidgetDiscoveryMetadata: WidgetDiscoveryMetadata =
    BuildWidgetDiscoveryFromCompiledClass('MeetUpcomingMeetingsWidget', {
      Title: 'Upcoming Meetings',
      Description: 'Displays live and upcoming MJ Meet sessions with one-click join and dial-in.',
      Icon: 'fa-solid fa-calendar-days',
      SupportedSurfaces: ['home', 'dashboard', 'tray'],
      DefaultSizeClass: 'md',
      DefaultColSpan: 6, // Half-width card pairing cleanly beside MeetQuickLaunchWidget
      DefaultRowSpan: 2, // Fits header plus up to 5 compact meeting cards
      Properties: [
        {
          name: 'maxMeetings',
          type: 'number',
          required: false,
          defaultValue: DEFAULT_MAX_UPCOMING_MEETINGS,
          description: 'Maximum number of upcoming meetings displayed.',
        },
      ],
      SettingsSchema: {
        type: 'object',
        title: 'Upcoming Meetings Settings',
        properties: {
          maxMeetings: {
            type: 'number',
            title: 'Maximum upcoming meetings shown',
            default: DEFAULT_MAX_UPCOMING_MEETINGS,
          },
        },
        additionalProperties: false,
      },
    });

  @Input() WidgetHostProps: WidgetHostProps | null = null;
  @Input() UserStateScope: string | null = null;
  @Input() WidgetTitle = 'Upcoming Meetings';
  @Input() MaxMeetings: number = DEFAULT_MAX_UPCOMING_MEETINGS;
  @Input() PublicBaseUrl: string | null = null;

  @Output() UserSettingsChanged = new EventEmitter<JsonObject>();
  @Output() JoinRequested = new EventEmitter<MeetJoinRequestedEventArgs>();
  @Output() ReplayRequested = new EventEmitter<MeetReplayRequestedEventArgs>();
  @Output() ScheduleRequested = new EventEmitter<MeetScheduleRequestedEventArgs>();

  public UpcomingCards: Array<{
    Row: UpcomingMeetingSummaryRow;
    ViewModel: MeetingEmbedCardViewModel;
  }> = [];

  constructor(cdr: ChangeDetectorRef) {
    super(cdr);
  }

  protected override initialize(): void {
    void this.loadContent();
  }

  public override async loadContent(): Promise<void> {
    this.IsLoading = true;
    this.ErrorMessage = null;
    this.cdr.markForCheck();

    try {
      const rv = RunView.FromMetadataProvider(this.ProviderToUse);
      const maxRows = Math.max(1, Math.floor(this.MaxMeetings || DEFAULT_MAX_UPCOMING_MEETINGS));
      const now = new Date();
      const nowIso = EscapeSQLString(now.toISOString());
      const extraFilter =
        `(Status = 'Live' OR (Status = 'Scheduled' AND (ScheduledEndAt >= '${nowIso}' OR (ScheduledEndAt IS NULL AND ScheduledStartAt >= '${nowIso}'))))`;
      const result = await rv.RunView<UpcomingMeetingSummaryRow>(
        {
          EntityName: 'MJ: Meetings',
          ExtraFilter: extraFilter,
          OrderBy: 'ScheduledStartAt ASC, __mj_CreatedAt DESC',
          Fields: [
            'ID',
            'Title',
            'Status',
            'ScheduledStartAt',
            'ScheduledEndAt',
            'StartedAt',
            'EndedAt',
            'HostUser',
            'JoinCode',
            'AllowPhoneDialIn',
            'DialInPhoneNumber',
            'DialInCode',
            'WaitingRoomEnabled',
            'AccessPolicy',
            'TranscriptID',
          ],
          MaxRows: maxRows,
          ResultType: 'simple',
        },
        this.ProviderToUse?.CurrentUser,
      );

      if (!result.Success) {
        this.ErrorMessage = result.ErrorMessage || 'Failed to load upcoming meetings.';
        this.UpcomingCards = [];
        return;
      }

      this.UpcomingCards = (result.Results ?? []).map((row) => ({
        Row: row,
        ViewModel: ResolveMeetingEmbedCardViewModel(
          {
            MeetingID: row.ID,
            Title: row.Title,
            Status: row.Status,
            ScheduledStartAt: row.ScheduledStartAt ?? null,
            ScheduledEndAt: row.ScheduledEndAt ?? null,
            StartedAt: row.StartedAt ?? null,
            EndedAt: row.EndedAt ?? null,
            HostName: row.HostUser ?? null,
            JoinCode: row.JoinCode ?? null,
            BaseUrl: this.PublicBaseUrl,
            AllowPhoneDialIn: row.AllowPhoneDialIn,
            DialInPhoneNumber: row.DialInPhoneNumber ?? null,
            DialInCode: row.DialInCode ?? null,
            WaitingRoomEnabled: row.WaitingRoomEnabled,
            AccessPolicy: row.AccessPolicy ?? null,
            // Upcoming / live rows have no post-call artifacts yet; only the transcript link is passed through, so the
            // card never advertises a replay or recap it cannot back.
            TranscriptID: row.TranscriptID ?? null,
          },
          now,
        ),
      }));
    } catch (error) {
      this.ErrorMessage = error instanceof Error ? error.message : String(error);
      this.UpcomingCards = [];
    } finally {
      this.IsLoading = false;
      this.cdr.markForCheck();
    }
  }

  public OnJoinClicked(event: AfterJoinMeetingEventArgs): void {
    this.JoinRequested.emit(
      new MeetJoinRequestedEventArgs(event.MeetingID, event.JoinCode, event.JoinUrl),
    );
    this.EmitPartEvent('MeetingSelected', {
      meetingId: event.MeetingID,
      joinCode: event.JoinCode ?? '',
    });
    this.RequestOpenNavItem('Meetings', 'Meet', {
      meetingId: event.MeetingID,
      ...(event.JoinCode ? { joinCode: event.JoinCode } : {}),
    });
  }

  public OnReplayClicked(event: AfterOpenReplayEventArgs): void {
    this.ReplayRequested.emit(new MeetReplayRequestedEventArgs(event.MeetingID));
    this.RequestOpenNavItem('Meetings', 'Meet', {
      meetingId: event.MeetingID,
      phase: 'replay',
    });
  }

  public OnDownloadIcs(event: AfterDownloadMeetingIcsEventArgs): void {
    TriggerIcsFileDownload(event.IcsContent, event.FileName);
  }

  public OnScheduleClicked(): void {
    this.ScheduleRequested.emit(new MeetScheduleRequestedEventArgs('upcoming-meetings'));
    this.RequestOpenNavItem('Meetings', 'Meet', { phase: 'schedule' });
  }
}

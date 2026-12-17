import { CommonModule } from '@angular/common';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  EventEmitter,
  Input,
  Output,
} from '@angular/core';
import { LogError } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import {
  GraphQLDataProvider,
  GraphQLMeetingClient,
} from '@memberjunction/graphql-dataprovider';
import type { JsonObject, WidgetHostProps } from '@memberjunction/interactive-component-types';
import { FormatMeetingJoinUrl } from '@memberjunction/livekit-room-core';
import {
  BaseDashboardPart,
  BuildWidgetDiscoveryFromCompiledClass,
  type WidgetDiscoveryMetadata,
} from '@memberjunction/ng-dashboard-viewer';
import {
  MJQuickMeetWidgetComponent,
  type AfterJoinByCodeEventArgs,
  type AfterMeetNowEventArgs,
  type AfterQuickScheduleEventArgs,
} from '@memberjunction/ng-livekit-room';
import {
  MeetJoinRequestedEventArgs,
  MeetScheduleRequestedEventArgs,
} from './meet-widget-events';
import { MeetPendingInstantMeetings } from './meet-pending-instant-meetings';

/** Registered ClassFactory key for {@link MeetQuickLaunchWidgetComponent}. */
export const MEET_QUICK_LAUNCH_WIDGET_CLASS = 'MeetQuickLaunchWidget' as const;

/**
 * L2 compiled `BaseDashboardPart` widget providing 1-click **Meet Now**, **Join by Code**, and
 * **Schedule Meeting** actions on Home, Dashboard, and Tray surfaces.
 *
 * Strictly L2: emits `NavigationRequested` via `BaseDashboardPart.RequestOpenNavItem` and
 * `PartEvent` / typed outputs without importing `@angular/router` or `@memberjunction/ng-shared`.
 */
@RegisterClass(BaseDashboardPart, 'MeetQuickLaunchWidget')
@Component({
  standalone: true,
  selector: 'mj-meet-quick-launch-widget',
  imports: [CommonModule, MJQuickMeetWidgetComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="mj-mqlw" data-testid="meet-quick-launch-widget">
      <mj-quick-meet-widget
        [Title]="WidgetTitle"
        [DefaultInstantTitle]="DefaultInstantTitle"
        [StartingInstant]="StartingInstant"
        [ErrorMessage]="ErrorMessage"
        (AfterMeetNow)="OnMeetNow($event)"
        (AfterJoinByCode)="OnJoinByCode($event)"
        (AfterSchedule)="OnSchedule($event)" />
    </div>
  `,
  styles: [`
    .mj-mqlw {
      display: block;
      height: 100%;
    }
  `],
})
export class MeetQuickLaunchWidgetComponent extends BaseDashboardPart {
  public static readonly WidgetDiscoveryMetadata: WidgetDiscoveryMetadata =
    BuildWidgetDiscoveryFromCompiledClass('MeetQuickLaunchWidget', {
      Title: 'Quick Meet',
      Description: 'Start an instant MJ Meet room, join by code, or schedule a meeting.',
      Icon: 'fa-solid fa-video',
      SupportedSurfaces: ['home', 'dashboard', 'tray'],
      DefaultSizeClass: 'sm',
      DefaultColSpan: 4, // Compact 1/3-width quick-launch card on 12-column dashboard grids
      DefaultRowSpan: 2, // Fits header, instant/schedule CTAs, and join-by-code input
      Properties: [
        {
          name: 'defaultInstantTitle',
          type: 'string',
          required: false,
          defaultValue: 'Instant Meeting',
          description: 'Default meeting title used when clicking Meet Now.',
        },
      ],
      SettingsSchema: {
        type: 'object',
        title: 'Quick Meet Settings',
        properties: {
          defaultInstantTitle: {
            type: 'string',
            title: 'Default Instant Meeting Title',
            default: 'Instant Meeting',
          },
        },
        additionalProperties: false,
      },
    });

  @Input() WidgetHostProps: WidgetHostProps | null = null;
  @Input() UserStateScope: string | null = null;
  @Input() WidgetTitle = 'Quick Meet';
  @Input() DefaultInstantTitle = 'Instant Meeting';
  @Input() PublicBaseUrl: string | null = null;
  @Input() MeetingClientOverride: GraphQLMeetingClient | null = null;

  @Output() UserSettingsChanged = new EventEmitter<JsonObject>();
  @Output() JoinRequested = new EventEmitter<MeetJoinRequestedEventArgs>();
  @Output() ScheduleRequested = new EventEmitter<MeetScheduleRequestedEventArgs>();

  public StartingInstant = false;
  /** Set when the widget is torn down (a create still in flight then ends its meeting instead of navigating). */
  private widgetDestroyed = false;

  constructor(cdr: ChangeDetectorRef) {
    super(cdr);
  }

  protected override cleanup(): void {
    this.widgetDestroyed = true;
    super.cleanup();
  }

  public override async loadContent(): Promise<void> {
    this.IsLoading = false;
    this.ErrorMessage = null;
    this.cdr.markForCheck();
  }

  public async OnMeetNow(event: AfterMeetNowEventArgs): Promise<void> {
    this.StartingInstant = true;
    this.ErrorMessage = null;
    this.cdr.markForCheck();

    try {
      const client = this.resolveMeetingClient();
      const res = await client.CreateInstantMeeting({
        Title: event.DefaultTitle || this.DefaultInstantTitle,
      });
      if (!res.Success || !res.Meeting) {
        this.ErrorMessage = res.ErrorMessage || 'Failed to start instant meeting.';
        return;
      }

      const meeting = res.Meeting;
      if (this.widgetDestroyed) {
        // The widget went away while the meeting was being created: nobody will open its Green Room, so end it.
        this.endAbandonedInstantMeeting(client, meeting.ID);
        return;
      }
      // Hand the not-yet-joined meeting to the Meet surface, which ends it if its Green Room is abandoned.
      MeetPendingInstantMeetings.Instance.Register(meeting.ID);
      const joinCode = meeting.JoinCode ?? null;
      const joinUrl = joinCode ? FormatMeetingJoinUrl(joinCode, this.PublicBaseUrl) : null;

      this.JoinRequested.emit(new MeetJoinRequestedEventArgs(meeting.ID, joinCode, joinUrl));
      this.EmitPartEvent('MeetingCreated', {
        meetingId: meeting.ID,
        joinCode: joinCode ?? '',
      });
      this.RequestOpenNavItem('Meetings', 'Meet', {
        meetingId: meeting.ID,
        ...(joinCode ? { joinCode } : {}),
      });
    } catch (error) {
      this.ErrorMessage = error instanceof Error ? error.message : String(error);
    } finally {
      this.StartingInstant = false;
      this.cdr.markForCheck();
    }
  }

  public OnJoinByCode(event: AfterJoinByCodeEventArgs): void {
    const joinUrl = FormatMeetingJoinUrl(event.JoinCode, this.PublicBaseUrl);
    this.JoinRequested.emit(new MeetJoinRequestedEventArgs(null, event.JoinCode, joinUrl));
    this.EmitPartEvent('JoinByCodeRequested', { joinCode: event.JoinCode });
    this.RequestOpenNavItem('Meetings', 'Meet', { joinCode: event.JoinCode });
  }

  public OnSchedule(_event: AfterQuickScheduleEventArgs): void {
    this.ScheduleRequested.emit(new MeetScheduleRequestedEventArgs('quick-launch'));
    this.EmitPartEvent('ScheduleRequested', { phase: 'schedule' });
    this.RequestOpenNavItem('Meetings', 'Meet', { phase: 'schedule' });
  }

  /** Ends an instant meeting that was created but will never reach a Green Room (best-effort, logged). */
  private endAbandonedInstantMeeting(client: GraphQLMeetingClient, meetingId: string): void {
    void client
      .EndMeeting(meetingId)
      .then((res) => {
        if (!res.Success) {
          LogError(`MeetQuickLaunchWidget: ending abandoned instant meeting ${meetingId} failed: ${res.ErrorMessage ?? 'unknown error'}`);
        }
      })
      .catch((err) => LogError(`MeetQuickLaunchWidget: ending abandoned instant meeting ${meetingId} failed: ${err instanceof Error ? err.message : String(err)}`));
  }

  private resolveMeetingClient(): GraphQLMeetingClient {
    if (this.MeetingClientOverride) {
      return this.MeetingClientOverride;
    }
    const provider = this.Provider ?? (this.ProviderToUse as GraphQLDataProvider);
    return new GraphQLMeetingClient(provider || GraphQLDataProvider.Instance);
  }
}

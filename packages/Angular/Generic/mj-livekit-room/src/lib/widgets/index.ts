import { MeetQuickLaunchWidgetComponent } from './meet-quick-launch-widget.component';
import { MeetUpcomingMeetingsWidgetComponent } from './meet-upcoming-meetings-widget.component';

export * from './meet-widget-events';
export * from './meet-schedule-panel.component';
export * from './meet-embed-card.component';
export * from './meet-quick-launch-widget.component';
export * from './meet-upcoming-meetings-widget.component';
export * from './meet-home-rows';
export * from './meet-pending-instant-meetings';

/**
 * Tree-shaking retention helper ensuring the compiled `BaseDashboardPart` widgets
 * (`MeetQuickLaunchWidget` and `MeetUpcomingMeetingsWidget`) retain their `@RegisterClass`
 * decorators at runtime startup.
 */
export function LoadMeetDashboardWidgets(): void {
  void MeetQuickLaunchWidgetComponent;
  void MeetUpcomingMeetingsWidgetComponent;
}

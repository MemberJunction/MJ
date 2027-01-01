import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { OSNotificationPermissionBannerComponent } from '@memberjunction/ng-notifications';
import {
  MJInboxConnectedWorkspaceComponent,
  MJInboxRecordTimelineComponent,
} from '@memberjunction/ng-inbox-workspace';
import {
  InboxDashboardResourceComponent,
  LoadInboxDashboardResource,
} from './Inbox/inbox-dashboard-resource.component';
import {
  InboxMessageRecordOpener,
  InboxThreadRecordOpener,
  LoadInboxRecordOpeners,
} from './Inbox/inbox-record-openers';

export { InboxMessageRecordOpener, InboxThreadRecordOpener, LoadInboxRecordOpeners };

/**
 * InboxDashboardsModule — lazy-loadable Explorer surface module for the `Inbox` application.
 * Wraps the L3A `<mj-inbox-connected-workspace>` with thin L4A shell routing & query-param round-trip.
 */
@NgModule({
  declarations: [InboxDashboardResourceComponent],
  imports: [
    CommonModule,
    OSNotificationPermissionBannerComponent,
    MJInboxConnectedWorkspaceComponent,
    MJInboxRecordTimelineComponent,
  ],
  exports: [InboxDashboardResourceComponent],
})
export class InboxDashboardsModule {
  constructor() {
    LoadInboxDashboardResource();
    LoadInboxRecordOpeners();
  }
}

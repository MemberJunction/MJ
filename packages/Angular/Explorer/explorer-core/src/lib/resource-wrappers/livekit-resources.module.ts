import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MJAlertComponent, MJButtonDirective, MJDialogComponent, MJDropdownComponent } from '@memberjunction/ng-ui-components';
import { MJConversationOffersComponent } from '@memberjunction/ng-conversation-offers';
import {
  MJLiveKitRoomComponent,
  MJMeetingListComponent,
  MJMeetingScheduleFormComponent,
  MJMeetingLobbyComponent,
  MJMeetSchedulePanelComponent,
  MJMeetEmbedCardComponent,
  MeetQuickLaunchWidgetComponent,
  MJMeetingReplayComponent,
  MJMeetAgentPickerComponent,
  MJMeetModelVoicePickerComponent,
} from '@memberjunction/ng-mj-livekit-room';

import { LiveKitRoomResource } from './livekit-room-resource.component';
import { HumanHandoffConsoleResource } from './human-handoff-console-resource.component';
import { MeetingsResource, LoadMeetingsResource } from './meetings-resource.component';

/**
 * Lazy-loaded module containing the unified Meet Home hub (`MeetingsResource`),
 * LiveKit room wrapper (`LiveKitRoomResource`), and human-handoff console so
 * `livekit-client` (~6 MB) stays out of the initial Explorer shell bundle until
 * a realtime/meetings tab is opened.
 */
@NgModule({
  declarations: [
    LiveKitRoomResource,
    HumanHandoffConsoleResource,
    MeetingsResource,
  ],
  imports: [
    CommonModule,
    FormsModule,
    MJDialogComponent,
    MJAlertComponent,
    MJButtonDirective,
    MJConversationOffersComponent,
    MJLiveKitRoomComponent,
    MJMeetingListComponent,
    MJMeetingScheduleFormComponent,
    MJMeetingLobbyComponent,
    MJMeetSchedulePanelComponent,
    MJMeetEmbedCardComponent,
    MeetQuickLaunchWidgetComponent,
    MJMeetingReplayComponent,
    MJMeetAgentPickerComponent,
    MJMeetModelVoicePickerComponent,
    MJDropdownComponent,
  ],
  exports: [
    LiveKitRoomResource,
    HumanHandoffConsoleResource,
    MeetingsResource,
  ],
})
export class LiveKitResourcesModule {}

export { LiveKitRoomResource } from './livekit-room-resource.component';
export { HumanHandoffConsoleResource } from './human-handoff-console-resource.component';
export { MeetingsResource, LoadMeetingsResource } from './meetings-resource.component';
export * from './meet-home-bizapps-merge';

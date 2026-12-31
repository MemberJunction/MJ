import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MJAlertComponent, MJButtonDirective, MJDialogComponent, MJDropdownComponent } from '@memberjunction/ng-ui-components';
import { MJConversationOffersComponent } from '@memberjunction/ng-conversation-offers';
import { SharedGenericModule } from '@memberjunction/ng-shared-generic';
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
  MJMeetInviteDialogComponent,
} from '@memberjunction/ng-mj-livekit-room';

import { LiveKitRoomResource } from './livekit-room-resource.component';
import { HumanHandoffConsoleResource } from './human-handoff-console-resource.component';
import { MeetingsResource, LoadMeetingsResource } from './meetings-resource.component';
import { MeetLibraryResource } from './meet-library-resource.component';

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
    MeetLibraryResource,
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
    MJMeetInviteDialogComponent,
    MJDropdownComponent,
    SharedGenericModule,
  ],
  exports: [
    LiveKitRoomResource,
    HumanHandoffConsoleResource,
    MeetingsResource,
    MeetLibraryResource,
  ],
})
export class LiveKitResourcesModule {}

export { LiveKitRoomResource } from './livekit-room-resource.component';
export { HumanHandoffConsoleResource } from './human-handoff-console-resource.component';
export { MeetingsResource, LoadMeetingsResource } from './meetings-resource.component';
export { MeetLibraryResource, LoadMeetLibraryResource } from './meet-library-resource.component';
export * from './meet-home-bizapps-merge';
export {
  BaseMeetingFollowUpTaskWriter,
  CORE_MEETING_FOLLOW_UP_TASK_WRITER_KEY,
  DEFAULT_MEETING_FOLLOW_UP_TASK_WRITER_LAZY_KEY,
  CoreMeetingFollowUpTaskWriter,
  ExecuteMeetProposedActionAsTask,
  MEET_ACTION_TASK_TYPE_NAMES,
  MEET_PROPOSAL_DECISIONS_SETTING_PREFIX,
  MeetProposedActionLedger,
  ResolveMeetingFollowUpTaskWriter,
  ResolveMeetingFollowUpTaskWriterAsync,
  type IBaseMeetingFollowUpTaskWriter,
  type MeetActionExecutionResult,
  type MeetingFollowUpTaskInput,
  type MeetProposalSettingsStore,
} from './meet-ai-memory-operations';

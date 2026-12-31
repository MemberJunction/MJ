import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule, ReactiveFormsModule } from '@angular/forms';
import { ConversationsModule } from '@memberjunction/ng-conversations';
import { AIDashboardsModule } from '@memberjunction/ng-dashboards/ai-dashboards.module';
import { ArtifactsModule } from '@memberjunction/ng-artifacts';
import { FileStorageModule } from '@memberjunction/ng-file-storage';
import { SharedGenericModule } from '@memberjunction/ng-shared-generic';
import { PaginationComponent } from '@memberjunction/ng-pagination';
import {
  MJAlertComponent,
  MJButtonDirective,
  MJEmptyStateComponent,
  MJPageBodyComponent,
  MJPageHeaderComponent,
  MJPageLayoutComponent,
  MjSlidePanelComponent,
} from '@memberjunction/ng-ui-components';

import { ChatConversationsResource } from './chat-conversations-resource.component';
import { ChatCollectionsResource } from './chat-collections-resource.component';
import { LibraryResource, LibraryDriveResource } from './library-resource.component';
import { ChatTasksResource } from './chat-tasks-resource.component';
import { ArtifactResource } from './artifact-resource.component';
import { ConversationFeedbackResource } from '../conversation-feedback/conversation-feedback';
import { FileBrowserResource } from './file-browser-resource.component';
import { DashboardCopilotChatHostComponent } from './dashboard-copilot-chat-host.component';

/**
 * Lazy-loaded module containing the Conversations, Library, Artifact, Tasks, and
 * Conversation Feedback resource wrappers so `@memberjunction/ng-conversations` stays
 * out of the initial Explorer shell bundle until opened or prefetched during browser idle.
 */
@NgModule({
  declarations: [
    ChatConversationsResource,
    ChatCollectionsResource,
    LibraryResource,
    LibraryDriveResource,
    ChatTasksResource,
    ArtifactResource,
    ConversationFeedbackResource,
    FileBrowserResource,
    DashboardCopilotChatHostComponent,
  ],
  imports: [
    CommonModule,
    FormsModule,
    ReactiveFormsModule,
    ConversationsModule,
    AIDashboardsModule,
    ArtifactsModule,
    FileStorageModule,
    SharedGenericModule,
    PaginationComponent,
    MJAlertComponent,
    MJButtonDirective,
    MJEmptyStateComponent,
    MJPageBodyComponent,
    MJPageHeaderComponent,
    MJPageLayoutComponent,
    MjSlidePanelComponent,
  ],
  exports: [
    ChatConversationsResource,
    ChatCollectionsResource,
    LibraryResource,
    LibraryDriveResource,
    ChatTasksResource,
    ArtifactResource,
    ConversationFeedbackResource,
    FileBrowserResource,
    DashboardCopilotChatHostComponent,
  ],
})
export class ConversationsResourcesModule {}

export { ChatConversationsResource } from './chat-conversations-resource.component';
export { ChatCollectionsResource } from './chat-collections-resource.component';
export { LibraryResource, LibraryDriveResource } from './library-resource.component';
export { ChatTasksResource } from './chat-tasks-resource.component';
export { ArtifactResource } from './artifact-resource.component';
export { ConversationFeedbackResource } from '../conversation-feedback/conversation-feedback';
export { FileBrowserResource } from './file-browser-resource.component';
export { DashboardCopilotChatHostComponent } from './dashboard-copilot-chat-host.component';

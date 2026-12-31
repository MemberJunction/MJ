import { Component, EventEmitter, Input, Output } from '@angular/core';
import type { CompositeKey, IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { MJConversationEntity } from '@memberjunction/core-entities';
import type { NavigationRequest } from '@memberjunction/ng-artifacts';
import type { PendingAttachment } from '@memberjunction/ng-composer';
import type { OpenAppNavigationEvent } from '@memberjunction/ng-conversations';

type DashboardCopilotConversationCreatedPayload = {
  conversation: MJConversationEntity;
  pendingMessage?: string;
  pendingAttachments?: PendingAttachment[];
};

/**
 * Lazy-loaded host component declared inside `ConversationsResourcesModule` that wraps
 * `<mj-conversation-chat-area>` for the Dashboard Studio AI copilot drawer so
 * `DashboardResource` does not pull `ConversationsModule` into the eager shell bundle.
 */
@Component({
  standalone: false,
  selector: 'mj-dashboard-copilot-chat-host',
  template: `
    @if (AgentId && CurrentUser) {
      <mj-conversation-chat-area
        [Provider]="Provider"
        [EnvironmentId]="EnvironmentId"
        [CurrentUser]="CurrentUser"
        [Conversation]="Conversation"
        [ConversationId]="ConversationId"
        [IsNewConversation]="IsNewConversation"
        [PendingMessage]="PendingMessage"
        [PendingAttachments]="PendingAttachments"
        [SuppressNewConversationEmptyState]="true"
        [AllowMentions]="false"
        [OverlayMode]="false"
        [ShowExportButton]="false"
        [ShowShareButton]="false"
        [ShowArtifactIndicator]="false"
        [ShowAgentPicker]="false"
        [ShowAgentModePicker]="false"
        [DefaultAgentId]="AgentId"
        [AllowedAgentIDs]="[AgentId]"
        ApplicationScope="Application"
        [ApplicationId]="ApplicationId"
        [AppContext]="AppContext"
        EmptyStateGreeting="What should this dashboard show?"
        (ConversationCreated)="ConversationCreated.emit($event)"
        (RealtimeConversationReady)="RealtimeConversationReady.emit($event)"
        (PendingMessageConsumed)="PendingMessageConsumed.emit()"
        (navigationRequest)="NavigationRequest.emit($event)"
        (OpenEntityRecord)="OpenEntityRecord.emit($event)"
        (OpenApp)="OpenApp.emit($event)">
      </mj-conversation-chat-area>
    }
  `,
  styles: [
    `
      :host {
        display: flex;
        flex-direction: column;
        flex: 1;
        min-height: 0;
        width: 100%;
        height: 100%;
      }
    `,
  ],
})
export class DashboardCopilotChatHostComponent {
  @Input() Provider: IMetadataProvider | null = null;
  @Input() EnvironmentId = '';
  @Input() CurrentUser: UserInfo | null = null;
  @Input() Conversation: MJConversationEntity | null = null;
  @Input() ConversationId: string | null = null;
  @Input() IsNewConversation = false;
  @Input() PendingMessage: string | null = null;
  @Input() PendingAttachments: PendingAttachment[] | null = null;
  @Input() AgentId: string | null = null;
  @Input() ApplicationId = '';
  @Input() AppContext: Record<string, unknown> | null = null;

  @Output() ConversationCreated = new EventEmitter<DashboardCopilotConversationCreatedPayload>();
  @Output() RealtimeConversationReady = new EventEmitter<{ conversationId: string; select: boolean }>();
  @Output() PendingMessageConsumed = new EventEmitter<void>();
  @Output() NavigationRequest = new EventEmitter<NavigationRequest>();
  @Output() OpenEntityRecord = new EventEmitter<{ entityName: string; compositeKey: CompositeKey }>();
  @Output() OpenApp = new EventEmitter<OpenAppNavigationEvent>();
}

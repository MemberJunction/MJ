import {
  Component,
  ComponentRef,
  EnvironmentInjector,
  EventEmitter,
  Input,
  NgModuleRef,
  OnChanges,
  OnDestroy,
  OnInit,
  Output,
  ViewChild,
  ViewContainerRef,
  createNgModule,
  inject,
} from '@angular/core';
import type { CompositeKey, IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { MJConversationEntity } from '@memberjunction/core-entities';
import type { NavigationRequest } from '@memberjunction/ng-artifacts';
import type { PendingAttachment } from '@memberjunction/ng-composer';
import type { OpenAppNavigationEvent } from '@memberjunction/ng-conversations';
import { Subscription } from 'rxjs';
import type { DashboardCopilotChatHostComponent } from './dashboard-copilot-chat-host.component';

type DashboardCopilotConversationCreatedPayload = {
  conversation: MJConversationEntity;
  pendingMessage?: string;
  pendingAttachments?: PendingAttachment[];
};

/**
 * Lightweight eager shell placeholder that dynamically loads `ConversationsResourcesModule`
 * and instantiates `DashboardCopilotChatHostComponent` only when the Dashboard AI copilot
 * drawer is opened. Keeps `@memberjunction/ng-conversations` out of `ExplorerCoreModule`.
 */
@Component({
  standalone: false,
  selector: 'mj-lazy-dashboard-copilot-chat',
  template: `<ng-container #host></ng-container>`,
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
export class LazyDashboardCopilotChatComponent implements OnInit, OnChanges, OnDestroy {
  @ViewChild('host', { read: ViewContainerRef, static: true }) HostRef!: ViewContainerRef;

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

  private readonly envInjector = inject(EnvironmentInjector);
  private componentRef: ComponentRef<DashboardCopilotChatHostComponent> | null = null;
  private moduleRef: NgModuleRef<unknown> | null = null;
  private readonly subs: Subscription[] = [];
  private destroyed = false;

  public async ngOnInit(): Promise<void> {
    // Category #1 (Angular lazy-loaded chunk): load ConversationsResourcesModule on demand when
    // the Dashboard copilot drawer opens instead of bundling ConversationsModule into initial boot.
    const mod = await import('./conversations-resources.module');
    if (this.destroyed) return;
    this.moduleRef = createNgModule(mod.ConversationsResourcesModule, this.envInjector);
    const ref = this.HostRef.createComponent(mod.DashboardCopilotChatHostComponent, {
      ngModuleRef: this.moduleRef,
    });
    this.componentRef = ref;
    this.syncInputs();
    this.subs.push(
      ref.instance.ConversationCreated.subscribe((e) => this.ConversationCreated.emit(e)),
      ref.instance.RealtimeConversationReady.subscribe((e) => this.RealtimeConversationReady.emit(e)),
      ref.instance.PendingMessageConsumed.subscribe(() => this.PendingMessageConsumed.emit()),
      ref.instance.NavigationRequest.subscribe((e) => this.NavigationRequest.emit(e)),
      ref.instance.OpenEntityRecord.subscribe((e) => this.OpenEntityRecord.emit(e)),
      ref.instance.OpenApp.subscribe((e) => this.OpenApp.emit(e)),
    );
    ref.changeDetectorRef.detectChanges();
  }

  public ngOnChanges(): void {
    this.syncInputs();
  }

  public ngOnDestroy(): void {
    this.destroyed = true;
    for (const sub of this.subs) {
      sub.unsubscribe();
    }
    this.subs.length = 0;
    this.componentRef?.destroy();
    this.componentRef = null;
    this.moduleRef?.destroy();
    this.moduleRef = null;
  }

  private syncInputs(): void {
    const ref = this.componentRef;
    if (!ref) return;
    ref.setInput('Provider', this.Provider);
    ref.setInput('EnvironmentId', this.EnvironmentId);
    ref.setInput('CurrentUser', this.CurrentUser);
    ref.setInput('Conversation', this.Conversation);
    ref.setInput('ConversationId', this.ConversationId);
    ref.setInput('IsNewConversation', this.IsNewConversation);
    ref.setInput('PendingMessage', this.PendingMessage);
    ref.setInput('PendingAttachments', this.PendingAttachments);
    ref.setInput('AgentId', this.AgentId);
    ref.setInput('ApplicationId', this.ApplicationId);
    ref.setInput('AppContext', this.AppContext);
  }
}

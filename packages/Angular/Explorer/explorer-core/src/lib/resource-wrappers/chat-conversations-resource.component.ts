import { Component, inject, ViewEncapsulation, OnDestroy, ViewChild, ChangeDetectorRef, HostListener } from '@angular/core';
import { BaseEntity, BaseEntityEvent, Metadata, CompositeKey, UserInfo } from '@memberjunction/core';
import { MJEvent, MJEventType, MJGlobal, RegisterClass, UUIDsEqual, IsValidUUID } from '@memberjunction/global';
import { BaseResourceComponent, NavigationService } from '@memberjunction/ng-shared';
import { ResourceData, MJEnvironmentEntityExtended, MJConversationEntity, MJProjectEntity, MJUserSettingEntity, UserInfoEngine, ConversationEngine, DashboardEngine } from '@memberjunction/core-entities';
import { ResolveDeepLinkParam } from './chat-deeplink-params.js';
import { ResolveChatSearchRoute } from './chat-search-routing.js';
import { BuildExportArtifactLink } from './chat-export-artifact-link.js';
import { ResolveComposeEmailDraft, BuildComposeEmailFallbackNotice } from './compose-email-fallback.js';
import { ConversationChatAreaComponent, ConversationListComponent, ConversationStreamingService, ActiveTasksService, UICommandHandlerService, ConversationBridgeService, ConversationAgentService, HomeConversationService, SearchResult, ActionableCommandRequest, ExportArtifactLinkTarget, AgentPreviewDataService, type AgentPreviewActionEvent, type OpenAppNavigationEvent } from '@memberjunction/ng-conversations';
import { DefaultAgentResolver } from '@memberjunction/conversations-runtime';
import { PendingAttachment } from '@memberjunction/ng-composer';
import { MentionAutocompleteService, LibraryPrefetchService } from '@memberjunction/ng-conversations';
import { MJAuthBase } from '@memberjunction/ng-auth-services';
import { ScheduleLibraryWarmup } from './library-warmup';
import { ComposeEmailCommand, MJAIAgentEntityExtended, OpenResourceCommand } from '@memberjunction/ai-core-plus';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { NavigationRequest } from '@memberjunction/ng-artifacts';
import type { ApplicationManager, BaseApplication } from '@memberjunction/ng-base-application';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { firstValueFrom, Subject, takeUntil } from 'rxjs';
import { debounceTime, filter, take } from 'rxjs/operators';
/**
 * Chat Conversations Resource - wraps the conversation chat area for tab-based display
 * Extends BaseResourceComponent to work with the resource type system
 * Displays conversation list sidebar + active conversation chat interface
 * Designed to work with the tab system for multi-tab conversation management
 *
 * This component manages its own selection state locally, following the encapsulation pattern:
 * - ConversationEngine singleton is used for shared DATA (caching, loading, saving)
 * - Local state variables manage SELECTION state (which conversation is active)
 * - State flows down to children via @Input, events flow up via @Output
 */
@RegisterClass(BaseResourceComponent, 'ChatConversationsResource')
@Component({
  standalone: false,
  selector: 'mj-chat-conversations-resource',
  template: `
    @if (isReady) {
      <div class="chat-conversations-container">
        <!-- Mobile backdrop: tap to close the slide-over sidebar -->
        @if (isMobileView && !isSidebarCollapsed && isSidebarSettingsLoaded) {
          <div class="mobile-sidebar-backdrop" (click)="collapseSidebar()"></div>
        }
        <!-- Left sidebar: Conversation list -->
        @if (isSidebarSettingsLoaded) {
          <div class="conversation-sidebar"
            [class.collapsed]="isSidebarCollapsed"
            [class.no-transition]="!sidebarTransitionsEnabled"
            [style.width.px]="isSidebarCollapsed ? 0 : sidebarWidth">
            @if (currentUser) {
              <mj-conversation-list
                #conversationList
                [environmentId]="environmentId"
                [currentUser]="currentUser"
                [selectedConversationId]="selectedConversationId"
                [renamedConversationId]="renamedConversationId"
                [isSidebarPinned]="isSidebarPinned"
                [isMobileView]="isMobileView"
                (conversationSelected)="onConversationSelected($event)"
                (conversationDeleted)="onConversationDeleted($event)"
                (newConversationRequested)="onNewConversationRequested()"
                (NewConversationInProjectRequested)="OnNewConversationInProjectRequested($event)"
                (pinSidebarRequested)="pinSidebar()"
                (unpinSidebarRequested)="unpinSidebar()"
                (refreshRequested)="onRefreshRequested()"
                (SearchEscalated)="OpenSearch($event)">
              </mj-conversation-list>
              <!-- Routines — pinned at the very bottom of the sidebar. Gated inside the
                   section component by Read permission on 'MJ: User Routines'. -->
              <mj-conversation-routines-section
                (openEntityRecord)="onOpenEntityRecord($event)"
                (openConversation)="onConversationSelected($event)">
              </mj-conversation-routines-section>
            }
          </div>
        }
        <!-- Resize handle for sidebar (only when expanded and settings loaded) -->
        @if (!isSidebarCollapsed && isSidebarSettingsLoaded) {
          <div class="sidebar-resize-handle"
          (mousedown)="onSidebarResizeStart($event)"></div>
        }
        <!-- Main area: Chat interface -->
        <div class="conversation-main">
          @if (currentUser) {
            <mj-conversation-chat-area
              #chatArea
              [Provider]="ProviderToUse"
              [environmentId]="environmentId"
              [currentUser]="currentUser"
              [conversationId]="selectedConversationId"
              [conversation]="selectedConversation"
              [DefaultAgentId]="DefaultChatAgentId"
              [AccessDeniedMessage]="ConversationAccessDeniedMessage"
              [isNewConversation]="isNewUnsavedConversation"
              [PendingProjectId]="PendingProjectId"
              [pendingMessage]="pendingMessageToSend"
              [pendingAttachments]="pendingAttachmentsToSend"
              [pendingArtifactId]="pendingArtifactId"
              [pendingArtifactConversationId]="pendingArtifactConversationId"
              [pendingArtifactVersionNumber]="pendingArtifactVersionNumber"
              [ExportArtifactLink]="ExportArtifactLink"
              [showSidebarToggle]="isSidebarCollapsed && isSidebarSettingsLoaded"
              (sidebarToggleClicked)="expandSidebar()"
              (NewConversationRequested)="OnNewConversationRequested()"
              (conversationRenamed)="onConversationRenamed($event)"
              (conversationCreated)="onConversationCreated($event)"
              (pendingArtifactConsumed)="onPendingArtifactConsumed()"
              (pendingMessageConsumed)="onPendingMessageConsumed()"
              (pendingMessageRequested)="onPendingMessageRequested($event)"
              (artifactLinkClicked)="onArtifactLinkClicked($event)"
              (openEntityRecord)="onOpenEntityRecord($event)"
              (OpenApp)="OnOpenApp($event)"
              (ConfigureAgentBindings)="OnConfigureAgentBindings($event)"
              (navigationRequest)="onNavigationRequest($event)"
              [composerAgentMention]="pendingComposerAgentMention"
              (composerAgentMentionConsumed)="onComposerAgentMentionConsumed()">
            </mj-conversation-chat-area>
          }
        </div>
      </div>
    } @else {
      <div class="initializing-container">
        <mj-loading text="Initializing..." size="large"></mj-loading>
      </div>
    }
    
    <!-- Cross-entity search panel (conversations / messages / artifacts / collections / tasks) -->
    @if (CurrentUser) {
      <mj-search-panel
        [InitialQuery]="SearchSeedQuery"
        [IsOpen]="IsSearchPanelOpen"
        [EnvironmentId]="EnvironmentId"
        [CurrentUser]="CurrentUser"
        (close)="CloseSearch()"
        (ResultSelected)="OnSearchResultSelected($event)">
      </mj-search-panel>
    }

    <!-- Toast notifications container -->
    <mj-toast></mj-toast>

    <!-- Access & Bindings slide-in drawer launched from inline @Agent hover preview cards -->
    @if (ActiveBindingsAgent; as bindingsAgent) {
      <mj-slide-panel
        [Visible]="true"
        Mode="slide"
        [Title]="'Access & Bindings — ' + bindingsAgent.AgentName"
        [WidthPx]="600"
        [MinWidthPx]="420"
        (Closed)="OnAgentBindingsDrawerClosed()">
        <div class="chat-agent-bindings-drawer-body" data-testid="chat-agent-bindings-drawer">
          <mj-agent-connected-accounts-panel
            [AgentID]="bindingsAgent.AgentID"
            [AgentName]="bindingsAgent.AgentName"
            [Provider]="ProviderToUse"
            (OpenConnectedAccountsRequested)="OnOpenConnectedAccountsApp()">
          </mj-agent-connected-accounts-panel>
        </div>
      </mj-slide-panel>
    }
    `,
  styles: [`
    :host {
      display: flex;
      flex-direction: column;
      width: 100%;
      height: 100%;
    }

    .chat-conversations-container {
      --mj-chat-font-sans: var(--mj-inbox-font-sans, -apple-system, BlinkMacSystemFont, 'Segoe UI', Inter, Roboto, 'Helvetica Neue', Arial, sans-serif);
      display: flex;
      width: 100%;
      height: 100%;
      flex: 1;
      overflow: hidden;
      position: relative;
      font-family: var(--mj-chat-font-sans);
      font-size: 0.875rem;
      line-height: 1.5;
      -webkit-font-smoothing: antialiased;
      -moz-osx-font-smoothing: grayscale;
      text-rendering: optimizeLegibility;
    }

    .chat-conversations-container button,
    .chat-conversations-container input,
    .chat-conversations-container textarea,
    .chat-conversations-container select {
      font-family: inherit;
    }

    .conversation-sidebar {
      flex-shrink: 0;
      border-right: 1px solid var(--mj-border-default);
      display: flex;
      flex-direction: column;
      overflow: hidden;
      background: var(--mj-bg-surface-sunken);
      transition: width 0.3s ease;
    }

    /* Conversation list scrolls; the routines section stays pinned at the bottom */
    .conversation-sidebar mj-conversation-list {
      flex: 1 1 auto;
      min-height: 0;
      overflow-y: auto;
    }

    .conversation-sidebar mj-conversation-routines-section {
      flex-shrink: 0;
    }

    /* Disable transitions during initial load to prevent jarring animation */
    .conversation-sidebar.no-transition {
      transition: none !important;
    }

    .conversation-sidebar.collapsed {
      width: 0 !important;
      min-width: 0;
      border-right: none;
      overflow: hidden;
    }

    /* Resize handle for sidebar */
    .sidebar-resize-handle {
      width: 4px;
      background: transparent;
      cursor: ew-resize;
      flex-shrink: 0;
      position: relative;
      transition: background-color 0.2s;
    }

    .sidebar-resize-handle:hover {
      background: var(--mj-brand-primary);
    }

    .sidebar-resize-handle:active {
      background: var(--mj-brand-primary-hover);
    }

    .sidebar-resize-handle::before {
      content: '';
      position: absolute;
      left: -4px;
      right: -4px;
      top: 0;
      bottom: 0;
      cursor: ew-resize;
    }

    .conversation-main {
      flex: 1;
      overflow: hidden;
      display: flex;
      flex-direction: column;
    }

    .initializing-container {
      display: flex;
      align-items: center;
      justify-content: center;
      width: 100%;
      height: 100%;
      flex: 1;
    }

    .chat-agent-bindings-drawer-body {
      padding: 16px 20px;
      height: 100%;
      box-sizing: border-box;
      overflow-y: auto;
      background: var(--mj-bg-page);
    }

    /* Mobile: sidebar slides over the chat instead of squishing it.
       The chat area always fills the full width; the sidebar overlays on
       top and is dismissed by tapping the backdrop. */
    @media (max-width: 767px) {
      .conversation-sidebar {
        position: absolute;
        top: 0;
        bottom: 0;
        left: 0;
        height: 100%;
        width: min(85%, 320px) !important;
        z-index: 1000;
        transform: translateX(-100%);
        transition: transform 0.3s ease;
        box-shadow: 2px 0 12px color-mix(in srgb, var(--mj-text-primary) 25%, transparent);
      }

      /* Keep a fixed width in both states so only the transform animates
         (avoids text reflow during the slide). */
      .conversation-sidebar.collapsed {
        width: min(85%, 320px) !important;
        border-right: 1px solid var(--mj-border-default);
        overflow-y: auto;
      }

      .conversation-sidebar:not(.collapsed) {
        transform: translateX(0);
      }

      /* No drag-resize on mobile */
      .sidebar-resize-handle {
        display: none;
      }

      .mobile-sidebar-backdrop {
        position: absolute;
        inset: 0;
        background: var(--mj-bg-overlay);
        z-index: 999;
        border: none;
        padding: 0;
        cursor: pointer;
        animation: chatBackdropFade 0.2s ease;
      }

      @keyframes chatBackdropFade {
        from { opacity: 0; }
        to { opacity: 1; }
      }
    }
  `],
  encapsulation: ViewEncapsulation.None
})
export class ChatConversationsResource extends BaseResourceComponent implements OnDestroy {
  @ViewChild('conversationList') ConversationList?: ConversationListComponent;

  /** @deprecated Use {@link ConversationList}. */
  get conversationList(): ConversationListComponent | undefined {
    return this.ConversationList;
  }
  /** @deprecated Use {@link ConversationList}. */
  set conversationList(value: ConversationListComponent | undefined) {
    this.ConversationList = value;
  }
  @ViewChild('chatArea') ChatArea?: ConversationChatAreaComponent;

  /** @deprecated Use {@link ChatArea}. */
  get chatArea(): ConversationChatAreaComponent | undefined {
    return this.ChatArea;
  }
  /** @deprecated Use {@link ChatArea}. */
  set chatArea(value: ConversationChatAreaComponent | undefined) {
    this.ChatArea = value;
  }

  public CurrentUser: UserInfo | null = null;

  /** @deprecated Use {@link CurrentUser}. */
  public get currentUser(): UserInfo | null {
    return this.CurrentUser;
  }
  /** @deprecated Use {@link CurrentUser}. */
  public set currentUser(value: UserInfo | null) {
    this.CurrentUser = value;
  }
  private skipUrlUpdate = true; // Skip URL updates during initialization

  // Ready flag - blocks child rendering until AIEngine is initialized
  public IsReady: boolean = false;

  /** @deprecated Use {@link IsReady}. */
  public get isReady(): boolean {
    return this.IsReady;
  }
  /** @deprecated Use {@link IsReady}. */
  public set isReady(value: boolean) {
    this.IsReady = value;
  }

  // LOCAL SELECTION STATE - each wrapper instance manages its own selection
  public SelectedConversationId: string | null = null;

  /** @deprecated Use {@link SelectedConversationId}. */
  public get selectedConversationId(): string | null {
    return this.SelectedConversationId;
  }
  /** @deprecated Use {@link SelectedConversationId}. */
  public set selectedConversationId(value: string | null) {
    this.SelectedConversationId = value;
  }
  public SelectedConversation: MJConversationEntity | null = null;
  /** Non-null when a conversation deep link is denied (for example after owner revocation). */
  public ConversationAccessDeniedMessage: string | null = null;

  /** @deprecated Use {@link SelectedConversation}. */
  public get selectedConversation(): MJConversationEntity | null {
    return this.SelectedConversation;
  }
  /** @deprecated Use {@link SelectedConversation}. */
  public set selectedConversation(value: MJConversationEntity | null) {
    this.SelectedConversation = value;
  }
  public IsNewUnsavedConversation: boolean = false;

  /** @deprecated Use {@link IsNewUnsavedConversation}. */
  public get isNewUnsavedConversation(): boolean {
    return this.IsNewUnsavedConversation;
  }
  /** @deprecated Use {@link IsNewUnsavedConversation}. */
  public set isNewUnsavedConversation(value: boolean) {
    this.IsNewUnsavedConversation = value;
  }
  public RenamedConversationId: string | null = null;

  /** @deprecated Use {@link RenamedConversationId}. */
  public get renamedConversationId(): string | null {
    return this.RenamedConversationId;
  }
  /** @deprecated Use {@link RenamedConversationId}. */
  public set renamedConversationId(value: string | null) {
    this.RenamedConversationId = value;
  }
  public IsSidebarCollapsed: boolean = false;

  /** @deprecated Use {@link IsSidebarCollapsed}. */
  public get isSidebarCollapsed(): boolean {
    return this.IsSidebarCollapsed;
  }
  /** @deprecated Use {@link IsSidebarCollapsed}. */
  public set isSidebarCollapsed(value: boolean) {
    this.IsSidebarCollapsed = value;
  }
  public IsSidebarPinned: boolean = true;

  /** @deprecated Use {@link IsSidebarPinned}. */
  public get isSidebarPinned(): boolean {
    return this.IsSidebarPinned;
  }
  /** @deprecated Use {@link IsSidebarPinned}. */
  public set isSidebarPinned(value: boolean) {
    this.IsSidebarPinned = value;
  } // Whether sidebar stays open after selection
  public IsMobileView: boolean = false;

  /** @deprecated Use {@link IsMobileView}. */
  public get isMobileView(): boolean {
    return this.IsMobileView;
  }
  /** @deprecated Use {@link IsMobileView}. */
  public set isMobileView(value: boolean) {
    this.IsMobileView = value;
  }
  public SidebarTransitionsEnabled: boolean = false;

  /** @deprecated Use {@link SidebarTransitionsEnabled}. */
  public get sidebarTransitionsEnabled(): boolean {
    return this.SidebarTransitionsEnabled;
  }
  /** @deprecated Use {@link SidebarTransitionsEnabled}. */
  public set sidebarTransitionsEnabled(value: boolean) {
    this.SidebarTransitionsEnabled = value;
  } // Disabled during initial load to prevent jarring animation
  public IsSidebarSettingsLoaded: boolean = false;

  /** @deprecated Use {@link IsSidebarSettingsLoaded}. */
  public get isSidebarSettingsLoaded(): boolean {
    return this.IsSidebarSettingsLoaded;
  }
  /** @deprecated Use {@link IsSidebarSettingsLoaded}. */
  public set isSidebarSettingsLoaded(value: boolean) {
    this.IsSidebarSettingsLoaded = value;
  } // Prevents UI flash while loading settings

  // Sidebar resize state
  public SidebarWidth: number = 300;

  /** @deprecated Use {@link SidebarWidth}. */
  public get sidebarWidth(): number {
    return this.SidebarWidth;
  }
  /** @deprecated Use {@link SidebarWidth}. */
  public set sidebarWidth(value: number) {
    this.SidebarWidth = value;
  } // Default width in pixels
  private isSidebarResizing: boolean = false;
  private sidebarResizeStartX: number = 0;
  private sidebarResizeStartWidth: number = 0;
  private readonly SIDEBAR_MIN_WIDTH = 200;
  private readonly SIDEBAR_MAX_WIDTH = 500;

  // Pending navigation state
  public PendingArtifactId: string | null = null;

  /** @deprecated Use {@link PendingArtifactId}. */
  public get pendingArtifactId(): string | null {
    return this.PendingArtifactId;
  }
  /** @deprecated Use {@link PendingArtifactId}. */
  public set pendingArtifactId(value: string | null) {
    this.PendingArtifactId = value;
  }
  public PendingArtifactConversationId: string | null = null;

  /** @deprecated Use {@link PendingArtifactConversationId}. */
  public get pendingArtifactConversationId(): string | null {
    return this.PendingArtifactConversationId;
  }
  /** @deprecated Use {@link PendingArtifactConversationId}. */
  public set pendingArtifactConversationId(value: string | null) {
    this.PendingArtifactConversationId = value;
  }
  /**
   * A pending request to open the REALTIME SESSION REVIEW overlay (deep link /
   * cross-resource nav with `realtimeSessionId`, e.g. the AI Agent Session form's
   * "open session" pill). Applied once after the chat area renders — this is also the
   * reference example for invoking an EXISTING realtime session programmatically:
   * `await chatArea.OpenRealtimeSessionReview(agentSessionId)` (a NEW session starts
   * through the composer's phone button / `RealtimeSessionService.StartRealtimeSession`).
   */
  public PendingRealtimeSessionId: string | null = null;

  /** @deprecated Use {@link PendingRealtimeSessionId}. */
  public get pendingRealtimeSessionId(): string | null {
    return this.PendingRealtimeSessionId;
  }
  /** @deprecated Use {@link PendingRealtimeSessionId}. */
  public set pendingRealtimeSessionId(value: string | null) {
    this.PendingRealtimeSessionId = value;
  }
  public PendingArtifactVersionNumber: number | null = null;

  /** @deprecated Use {@link PendingArtifactVersionNumber}. */
  public get pendingArtifactVersionNumber(): number | null {
    return this.PendingArtifactVersionNumber;
  }
  /** @deprecated Use {@link PendingArtifactVersionNumber}. */
  public set pendingArtifactVersionNumber(value: number | null) {
    this.PendingArtifactVersionNumber = value;
  }
  public PendingMessageToSend: string | null = null;

  /** @deprecated Use {@link PendingMessageToSend}. */
  public get pendingMessageToSend(): string | null {
    return this.PendingMessageToSend;
  }
  /** @deprecated Use {@link PendingMessageToSend}. */
  public set pendingMessageToSend(value: string | null) {
    this.PendingMessageToSend = value;
  }
  public PendingAttachmentsToSend: PendingAttachment[] | null = null;

  /** @deprecated Use {@link PendingAttachmentsToSend}. */
  public get pendingAttachmentsToSend(): PendingAttachment[] | null {
    return this.PendingAttachmentsToSend;
  }
  /** @deprecated Use {@link PendingAttachmentsToSend}. */
  public set pendingAttachmentsToSend(value: PendingAttachment[] | null) {
    this.PendingAttachmentsToSend = value;
  }

  // User Settings persistence
  private readonly USER_SETTING_SIDEBAR_KEY = 'Conversations.SidebarState';
  private readonly USER_SETTING_DEFAULT_CHAT_AGENT_KEY = DefaultAgentResolver.SETTING_NAME;
  private readonly LEGACY_USER_SETTING_DEFAULT_CHAT_AGENT_KEY = DefaultAgentResolver.LEGACY_USER_SETTING_NAME;
  private saveSettingsTimeout: ReturnType<typeof setTimeout> | null = null;

  /** Per-user preferred default chat agent ID from `UserInfoEngine` (`Conversations.DefaultAgentID`), or null for org default. */
  public DefaultChatAgentId: string | null = null;

  private engine = ConversationEngine.Instance;
  private readonly libraryPrefetch = inject(LibraryPrefetchService);
  private readonly auth = inject(MJAuthBase);
  private readonly agentPreviewData = inject(AgentPreviewDataService, { optional: true });

  /** Active agent whose connected-account bindings slide-in drawer is currently open over Chat. */
  public ActiveBindingsAgent: AgentPreviewActionEvent | null = null;

  /** Deep link written into conversation exports for each artifact; opens it in this resource. */
  public readonly ExportArtifactLink = (target: ExportArtifactLinkTarget): string | null =>
    typeof window === 'undefined' ? null : BuildExportArtifactLink(window.location.href, target);

  // Shared AI mention/suggestion engine (BaseSingleton — same instance the composer plugins use)
  private mentionAutocompleteService = MentionAutocompleteService.Instance;

  constructor(
    private cdr: ChangeDetectorRef,
    private streamingService: ConversationStreamingService,
    private activeTasksService: ActiveTasksService,
    private uiCommandHandler: UICommandHandlerService,
    private bridge: ConversationBridgeService,
    private agentService: ConversationAgentService,
    private homeConversationService?: HomeConversationService
  ) {
    super();
  }

  async ngOnInit() {
    super.ngOnInit();
    // Runs before the first await, so ngOnDestroy always comes after it
    this.bridge.NotifyWorkspaceActive(true, this);
    const md = this.ProviderToUse;
    this.CurrentUser = md.CurrentUser;
    if (this.CurrentUser) {
      void this.homeConversationService?.LoadUserHomeConversations(this.CurrentUser);
    }

    // Check initial mobile state and set default collapsed
    this.checkMobileView();
    if (this.IsMobileView) {
      this.IsSidebarCollapsed = true;
      this.IsSidebarSettingsLoaded = true; // Mobile uses defaults, no need to load from server
      // Enable transitions after a brief delay to ensure initial state is applied
      setTimeout(() => {
        this.SidebarTransitionsEnabled = true;
      }, 50);
    } else {
      // Load sidebar state from User Settings (non-blocking)
      this.loadSidebarState().then(() => {
        this.cdr.detectChanges();
        // Enable transitions after state is loaded and applied
        setTimeout(() => {
          this.SidebarTransitionsEnabled = true;
        }, 50);
      });
    }

    // CRITICAL: Initialize AIEngine and mention service BEFORE children render
    // This prevents the slow first-load issue where each child would trigger initialization
    await this.initializeEngines();

    // Initialize global streaming service for PubSub updates
    // This enables reconnection to in-progress agents after browser refresh
    this.streamingService.initialize();

    // Apply initial state from tab configuration (populated by shell from URL or nav params)
    this.applyConfigurationParams();

    // Subscribe to actionable commands (open:resource) from the UI command handler service.
    // open:url commands are handled directly by the service; open:resource needs NavigationService.
    this.uiCommandHandler.ActionableCommandRequested
      .pipe(takeUntil(this.destroy$))
      .subscribe(request => this.handleActionableCommand(request));

    // Subscribe to bridge switch events so the overlay can hand off a conversation to this workspace
    this.bridge.SwitchEvent$
      .pipe(takeUntil(this.destroy$))
      .subscribe(event => {
        if (event.Target === 'workspace' && event.ConversationID) {
          void this.selectConversation(event.ConversationID);
          this.updateTabTitle();
          this.cdr.detectChanges();
        }
      });

    // React live when user changes their Default Chat Agent in My Agents (or archives an agent)
    this.subscribeToDefaultChatAgentChanges();

    // Enable URL updates after initialization
    this.skipUrlUpdate = false;

    // Update URL to reflect current state
    this.updateUrl();

    // Defer the first Library page until Conversations is usable. Never stall this tab on Library I/O.
    const idle = ScheduleLibraryWarmup(md, () => {
      if (this.ProviderToUse !== md || this.navigationService.IsResourceDetached(this)
          || this.auth.GetSessionScope()?.restrictedToApplicationId) return null;
      return this.navigationService.AppManager.GetActiveApp();
    }, environmentId => this.libraryPrefetch.Prewarm(md, environmentId));
    this.destroy$.pipe(take(1)).subscribe(() => idle.unsubscribe());

    // Notify load complete after user is set
    setTimeout(() => {
      this.NotifyLoadComplete();
    }, 100);
  }

  private renameAnimationTimeout: ReturnType<typeof setTimeout> | null = null;

  ngOnDestroy() {
    super.ngOnDestroy();
    this.bridge.NotifyWorkspaceActive(false, this);

    // Clear any pending save timeout
    if (this.saveSettingsTimeout) {
      clearTimeout(this.saveSettingsTimeout);
    }
    if (this.renameAnimationTimeout) {
      clearTimeout(this.renameAnimationTimeout);
      this.renameAnimationTimeout = null;
    }

    // Clean up resize event listeners
    document.removeEventListener('mousemove', this.onSidebarResizeMove);
    document.removeEventListener('mouseup', this.onSidebarResizeEnd);
  }

  /**
   * Initialize AI Engine, conversations, and services BEFORE child components render.
   * This prevents the slow first-load issue where initialization would block conversation loading.
   * The `false` parameter means "don't force refresh if already initialized".
   */
  private async initializeEngines(): Promise<void> {
    try {
      const currentUser = this.CurrentUser;
      // Initialize AIEngine, UserInfoEngine, conversations, and mention service in parallel
      await Promise.all([
        AIEngineBase.Instance.Config(false),
        UserInfoEngine.Instance.Config(false),
        ...(currentUser ? [
          this.engine.LoadConversations(this.EnvironmentId, currentUser, false),
          this.mentionAutocompleteService.initialize(currentUser)
        ] : [])
      ]);

      // Resolve user's preferred Default Chat Agent (falls back to null -> Sage)
      this.refreshDefaultChatAgentId();

      // Restore active tasks AFTER conversations are cached (uses in-memory lookup)
      if (currentUser) {
        await this.activeTasksService.restoreFromDatabase(currentUser);
      }

      // Mark as ready - child components can now render
      this.IsReady = true;
      this.cdr.detectChanges();
    } catch (error) {
      console.error('Failed to initialize AI engines:', error);
      // Still mark as ready so UI isn't blocked forever
      this.IsReady = true;
      this.cdr.detectChanges();
    }
  }

  /**
   * Resolves the user's preferred Default Chat Agent ID from `UserInfoEngine`
   * (`Conversations.DefaultAgentID`, with read-only fallback to legacy `chat.defaultAgentId`),
   * validating that it points to an active, runnable top-level agent in `AIEngineBase`.
   * Returns `null` when unset or invalid so `DefaultAgentResolver` falls back to primary instance / org default.
   */
  private resolveDefaultChatAgentId(explicitRawValue?: string | null): string | null {
    const raw = (
      explicitRawValue !== undefined
        ? explicitRawValue
        : (UserInfoEngine.Instance.GetSetting(this.USER_SETTING_DEFAULT_CHAT_AGENT_KEY) ||
            UserInfoEngine.Instance.GetSetting(this.LEGACY_USER_SETTING_DEFAULT_CHAT_AGENT_KEY))
    )?.trim() ?? '';
    if (!raw || !IsValidUUID(raw)) {
      return null;
    }
    const aiEngine = AIEngineBase.GetProviderInstance<AIEngineBase>(this.ProviderToUse, AIEngineBase) as AIEngineBase;
    const agent = aiEngine.GetAgentByID(raw);
    if (!agent || agent.Status !== 'Active' || agent.ParentID != null || agent.InstantiationMode === 'Required') {
      return null;
    }
    const user = this.CurrentUser ?? this.ProviderToUse.CurrentUser;
    if (user && !aiEngine.CanUserRunAgentSync(agent, user)) {
      return null;
    }
    return agent.ID;
  }

  private refreshDefaultChatAgentId(explicitRawValue?: string | null): void {
    const nextId = this.resolveDefaultChatAgentId(explicitRawValue);
    if (nextId !== this.DefaultChatAgentId) {
      this.DefaultChatAgentId = nextId;
      this.agentService.ClearConversationManagerCache();
      this.cdr.markForCheck();
    }
  }

  /**
   * Listens for BaseEntity save/delete/remote-invalidate events on `MJ: User Settings`
   * (`Conversations.DefaultAgentID` / legacy `chat.defaultAgentId`) and `MJ: AI Agents` /
   * `MJ: AI Agent Permissions` so updating Default Chat Agent in My Agents or Chat updates open tabs live.
   */
  private subscribeToDefaultChatAgentChanges(): void {
    MJGlobal.Instance.GetEventListener(false)
      .pipe(
        filter((event: MJEvent) => {
          if (
            event.event !== MJEventType.ComponentEvent ||
            event.eventCode !== BaseEntity.BaseEventCode ||
            !event.args
          ) {
            return false;
          }
          const args = event.args as BaseEntityEvent;
          const entityName =
            args.type === 'remote-invalidate'
              ? args.entityName
              : args.baseEntity?.EntityInfo?.Name;
          const norm = entityName?.trim().toLowerCase() ?? '';
          if (norm === 'mj: user settings') {
            if (args.type === 'remote-invalidate') {
              return true;
            }
            const settingEntity = args.baseEntity as MJUserSettingEntity | null | undefined;
            return (
              settingEntity?.Setting === this.USER_SETTING_DEFAULT_CHAT_AGENT_KEY ||
              settingEntity?.Setting === this.LEGACY_USER_SETTING_DEFAULT_CHAT_AGENT_KEY
            );
          }
          return norm === 'mj: ai agents' || norm === 'mj: ai agent permissions';
        }),
        debounceTime(75),
        takeUntil(this.destroy$)
      )
      .subscribe((event: MJEvent) => {
        const args = event.args as BaseEntityEvent;
        if (args.type === 'save' || args.type === 'delete') {
          const entityName = args.baseEntity?.EntityInfo?.Name?.trim().toLowerCase() ?? '';
          if (entityName === 'mj: user settings') {
            const settingEntity = args.baseEntity as MJUserSettingEntity;
            if (settingEntity.Setting === this.USER_SETTING_DEFAULT_CHAT_AGENT_KEY) {
              this.refreshDefaultChatAgentId(args.type === 'delete' ? null : (settingEntity.Value ?? null));
              return;
            }
          }
        }
        this.refreshDefaultChatAgentId();
      });
  }

  /**
   * Load the conversation entity asynchronously (non-blocking).
   * The conversationId is already set synchronously, this just loads the full entity.
   */
  private async loadConversationEntity(conversationId: string | undefined): Promise<void> {
    if (!conversationId) return;

    this.ConversationAccessDeniedMessage = null;
    const cached = this.engine.GetConversation(conversationId);
    const isOwnedCached = Boolean(
      cached?.UserID && this.CurrentUser?.ID && UUIDsEqual(cached.UserID, this.CurrentUser.ID),
    );
    if (cached && isOwnedCached) {
      this.SelectedConversation = cached;
      this.updateTabTitle();
      this.cdr.detectChanges();
      return;
    }

    await this.loadUnlistedConversation(conversationId, true);
  }

  /**
   * Apply initial state from tab configuration.
   * The shell populates queryParams from the URL, and nav params come from cross-resource linking.
   * Sets state synchronously so child components see values immediately.
   */
  /**
   * The omnibar's '@' mode lands here with ?agent=<AgentName>: start a NEW
   * conversation with the composer pre-addressed to that agent. The mention chip
   * itself is typed by the user's send; prefilling '@"Name" ' is the plain-text
   * form the composer's agent-mention provider recognizes.
   */
  private applyAgentParam(agentName: string | null | undefined, requestNonce?: string | null): void {
    if (!agentName) {
      return;
    }
    // The pre-address is a one-shot INSTRUCTION keyed by agent|nonce (the omnibar
    // stamps ?agentReq=<nonce> alongside ?agent=). The shell's URL↔tab-config sync
    // can echo an already-consumed param back at us — an in-flight navigation that
    // settles AFTER our consume-clear backfills the tab config from the URL ("URL
    // is source of truth"). A value-only guard can't tell that echo apart from a
    // genuine re-tag of the same agent; the nonce can. Nonce-less deliveries (hand
    // typed deep links) still apply once per session.
    const requestKey = `${agentName}|${requestNonce ?? ''}`;
    if (requestKey === this.lastAppliedAgentParamKey) {
      // Stale echo. Re-issue the clear so tab config and URL converge to clean —
      // otherwise the echoed param persists into the saved workspace and re-applies
      // on every boot, wiping whatever draft the composer restored.
      console.log(`[Omnibar→Chat] wrapper: agent param '${agentName}' (req=${requestNonce ?? 'none'}) already applied — ignoring echo, re-clearing`);
      this.clearAgentParamDeferred();
      return;
    }
    console.log(`[Omnibar→Chat] wrapper: agent param '${agentName}' (req=${requestNonce ?? 'none'}) received — staging composer pre-address`);
    this.lastAppliedAgentParamKey = requestKey;
    this.IsNewUnsavedConversation = true;
    this.SelectedConversationId = null;
    this.SelectedConversation = null;
    // Resolved mention PILL (composerAgentMention) — matching the UX of typing
    // '@agent' and picking from the dropdown; pendingMessage would AUTO-SEND.
    this.PendingComposerAgentMention = agentName;
    this.cdr.detectChanges();
  }

  public PendingComposerAgentMention: string | null = null;

  /** @deprecated Use {@link PendingComposerAgentMention}. */
  public get pendingComposerAgentMention(): string | null {
    return this.PendingComposerAgentMention;
  }
  /** @deprecated Use {@link PendingComposerAgentMention}. */
  public set pendingComposerAgentMention(value: string | null) {
    this.PendingComposerAgentMention = value;
  }
  private lastAppliedAgentParamKey: string | null = null;

  public OnComposerAgentMentionConsumed(): void {
    this.PendingComposerAgentMention = null;
    // Consume-and-clear: drop the agent params from the tab/URL so boots and
    // back/forward can't re-stage the pill. lastAppliedAgentParamKey is
    // intentionally NOT reset — a fresh omnibar re-tag (even of the same agent)
    // carries a new agentReq nonce and forms a new key, so anything re-delivering
    // the OLD key is by definition a stale echo.
    console.log(`[Omnibar→Chat] wrapper: pill applied — clearing agent param from URL`);
    this.clearAgentParamDeferred();
  }

  /** @deprecated Use {@link OnComposerAgentMentionConsumed}. */
  public onComposerAgentMentionConsumed(): void {
    return this.OnComposerAgentMentionConsumed();
  }

  /**
   * Clears the agent pre-address params OUTSIDE any OnQueryParamsChanged delivery:
   * UpdateQueryParams is suppressed synchronously during delivery, so an inline
   * call from the echo path would silently no-op.
   */
  private clearAgentParamDeferred(): void {
    setTimeout(() => this.UpdateQueryParams({ agent: null, agentReq: null }), 0);
  }

  private applyConfigurationParams(): void {
    const config = this.Data?.Configuration;
    if (!config) return;

    // Check queryParams first (shell populates these from the URL for deep-linking)
    const qp = config['queryParams'] as Record<string, string> | undefined;
    this.applyAgentParam(qp?.['agent'], qp?.['agentReq']);

    const search = typeof window !== 'undefined' ? window.location.search : '';
    const conversationId = ResolveDeepLinkParam('conversationId', search, qp, config.conversationId as string);
    const artifactId = ResolveDeepLinkParam('artifactId', search, qp, config.artifactId as string);
    // Resolved the same URL-first way as artifactId above: pairing a URL artifact with the
    // previous visit's version number would open the wrong version of the right artifact.
    const rawVersion = ResolveDeepLinkParam(
      'versionNumber', search, qp, config.versionNumber != null ? String(config.versionNumber) : undefined);
    const versionNumber = rawVersion ? parseInt(rawVersion, 10) : null;

    // Set pending artifact if provided
    if (artifactId) {
      this.PendingArtifactId = artifactId;
      this.PendingArtifactConversationId = conversationId || null;
      this.PendingArtifactVersionNumber = versionNumber;
    }

    // Set conversationId synchronously so child components see it immediately
    if (conversationId) {
      this.SelectedConversationId = conversationId;
      this.bridge.SetActiveFromWorkspace(conversationId);
      this.IsNewUnsavedConversation = false;
      // Load entity asynchronously
      this.loadConversationEntity(conversationId);
    }

    const realtimeSessionId = qp?.['realtimeSessionId'] || (config['realtimeSessionId'] as string);
    if (realtimeSessionId) {
      this.PendingRealtimeSessionId = realtimeSessionId;
      this.applyPendingRealtimeSessionReview();
    }
  }

  /** Opens the pending realtime session review once the chat area exists (retries next tick while it renders). */
  private applyPendingRealtimeSessionReview(): void {
    const sessionId = this.PendingRealtimeSessionId;
    if (!sessionId) {
      return;
    }
    if (!this.ChatArea) {
      setTimeout(() => this.applyPendingRealtimeSessionReview(), 50);
      return;
    }
    this.PendingRealtimeSessionId = null;
    void this.ChatArea.OpenRealtimeSessionReview(sessionId).then((opened) => {
      if (!opened) {
        console.warn(`Chat: could not open realtime session review for '${sessionId}'`);
      }
    });
  }

  /**
   * React to query param changes that arrive AFTER initial load — e.g. clicking a
   * Home pin for a different conversation, or browser back/forward — when this tab
   * already exists and is simply re-focused (so ngOnInit / applyConfigurationParams
   * does NOT run again). Without this, every pin would land on whatever conversation
   * was already open instead of the pinned one.
   */
  protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
    this.applyAgentParam(params['agent'], params['agentReq']);
    const realtimeSessionId = params['realtimeSessionId'] || null;
    if (realtimeSessionId) {
      this.PendingRealtimeSessionId = realtimeSessionId;
      this.applyPendingRealtimeSessionReview();
    }
    const conversationId = params['conversationId'] || null;
    const artifactId = params['artifactId'] || null;
    const versionNumber = params['versionNumber'] ? parseInt(params['versionNumber'], 10) : null;

    // Reflect any artifact intent so the chat area can open it.
    this.PendingArtifactId = artifactId;
    this.PendingArtifactConversationId = artifactId ? conversationId : null;
    this.PendingArtifactVersionNumber = versionNumber;

    this.ConversationAccessDeniedMessage = null;
    if (conversationId && (conversationId !== this.SelectedConversationId || _source === 'deeplink')) {
      // The URL is already the source of truth here — suppress the echo back to it.
      // selectConversation()'s body is synchronous up to its URL-update check, so
      // toggling the flag around the call reliably gates that check.
      const prevSkip = this.skipUrlUpdate;
      this.skipUrlUpdate = true;
      void this.selectConversation(conversationId, true);
      this.skipUrlUpdate = prevSkip;
      this.cdr.detectChanges();
    }
  }

  /**
   * Apply navigation state to local selection state.
   * Sets state synchronously so child components see values immediately.
   */
  /**
   * Select a conversation by ID - loads the entity and updates local state
   */
  private async selectConversation(conversationId: string, verifyRemote = false): Promise<void> {
    this.ConversationAccessDeniedMessage = null;
    this.SelectedConversationId = conversationId;
    this.IsNewUnsavedConversation = false;

    // Keep bridge in sync so other consumers (toast suppression, overlay) know
    // which conversation the workspace is viewing
    this.bridge.SetActiveFromWorkspace(conversationId);

    // Load the conversation entity from the engine's list; non-owned or unlisted deep-linked
    // conversations must remain unbound until VerifyConversationAccess resolves (fail closed).
    const conversation = this.engine.GetConversation(conversationId);
    const isOwnedCached = Boolean(
      conversation?.UserID && this.CurrentUser?.ID && UUIDsEqual(conversation.UserID, this.CurrentUser.ID),
    );
    const hasOtherOwner = Boolean(
      conversation?.UserID && (!this.CurrentUser?.ID || !UUIDsEqual(conversation.UserID, this.CurrentUser.ID)),
    );
    const needsRemoteCheck = !conversation || (verifyRemote && !isOwnedCached) || hasOtherOwner;
    this.SelectedConversation = needsRemoteCheck ? null : (conversation ?? null);

    // Update URL if not skipping
    if (!this.skipUrlUpdate) {
      this.updateUrl();
    }

    if (needsRemoteCheck) {
      await this.loadUnlistedConversation(conversationId, verifyRemote || hasOtherOwner);
    }
  }

  /**
   * Loads a selected conversation the engine's list does not hold (for example, an explicitly
   * shared `ParentID` side thread or app-scoped deep link) and verifies access on the server.
   * If access has been revoked or denied, clears selection and sets {@link ConversationAccessDeniedMessage}.
   */
  private async loadUnlistedConversation(conversationId: string, forceVerify = false): Promise<void> {
    let loaded: MJConversationEntity | null = null;
    try {
      const currentUser = this.CurrentUser;
      if (currentUser && forceVerify && typeof this.engine.VerifyConversationAccess === 'function') {
        loaded = await this.engine.VerifyConversationAccess(conversationId, currentUser);
      } else if (currentUser && typeof this.engine.EnsureConversationLoaded === 'function') {
        loaded = await this.engine.EnsureConversationLoaded(conversationId, currentUser);
      }
    } catch {
      loaded = null;
    }

    if (!loaded) {
      if (UUIDsEqual(this.SelectedConversationId, conversationId)) {
        this.SelectedConversationId = null;
        this.SelectedConversation = null;
        this.ConversationAccessDeniedMessage =
          'You do not have permission to access this conversation. Access may have been revoked by the owner.';
        this.updateTabTitle();
        this.cdr.detectChanges();
      }
      return;
    }

    if (!UUIDsEqual(this.SelectedConversationId, conversationId)) {
      return;
    }
    this.ConversationAccessDeniedMessage = null;
    this.SelectedConversation = loaded;
    this.updateTabTitle();
    this.cdr.detectChanges();
  }

  /**
   * Update URL query string to reflect current state.
   * Uses NavigationService for proper URL management that respects app-scoped routes.
   */
  private updateUrl(): void {
    const queryParams: Record<string, string | null> = {};

    // Add conversation ID
    if (this.SelectedConversationId) {
      queryParams['conversationId'] = this.SelectedConversationId;
    } else {
      queryParams['conversationId'] = null;
    }

    // Add artifact ID if we have a pending artifact (will be cleared once opened)
    if (this.PendingArtifactId) {
      queryParams['artifactId'] = this.PendingArtifactId;
      if (this.PendingArtifactVersionNumber) {
        queryParams['versionNumber'] = this.PendingArtifactVersionNumber.toString();
      }
    } else {
      queryParams['artifactId'] = null;
      queryParams['versionNumber'] = null;
    }

    // realtimeSessionId is a one-shot deep-link trigger (e.g. from the AI Agent Session
    // form). Always clear it from the tab params here — leaving it lingering re-delivers
    // it on every tab re-focus / popstate, which reopened the review overlay forever
    // (the live-tested "stuck overlay" bug).
    queryParams['realtimeSessionId'] = null;

    // Use the resource-scoped helper so a cached conversation component cannot
    // write conversation params onto a tab that has since been reused for a record.
    this.UpdateQueryParams(queryParams);
  }

  /**
   * Update the tab/browser title based on the currently selected conversation.
   */
  private updateTabTitle(): void {
    if (this.IsNewUnsavedConversation || !this.SelectedConversation) {
      this.NotifyDisplayNameChanged('Conversations');
      return;
    }
    const name = this.SelectedConversation.Name;
    if (name) {
      this.NotifyDisplayNameChanged(name);
    }
  }


  /**
   * Get the environment ID from configuration or use default
   */
  get EnvironmentId(): string {
    return this.Data?.Configuration?.environmentId || MJEnvironmentEntityExtended.DefaultEnvironmentID;
  }

  /** @deprecated Use {@link EnvironmentId}. */
  get environmentId(): string {
    return this.EnvironmentId;
  }

  /**
   * Get the display name for chat conversations
   */
  async GetResourceDisplayName(data: ResourceData): Promise<string> {
    // If we have a specific conversation ID, we could load the conversation name
    // For now, just return a generic name
    if (data.Configuration?.conversationId) {
      return `Conversation: ${(data.Configuration.conversationId as string).substring(0, 8)}...`;
    }
    return 'Conversations';
  }

  /**
   * Get the icon class for chat conversations
   */
  async GetResourceIconClass(data: ResourceData): Promise<string> {
    return 'fa-solid fa-comments';
  }

  // ============================================
  // EVENT HANDLERS FROM CHILD COMPONENTS
  // ============================================

  /**
   * Handle refresh request from the conversation list.
   * After the list refreshes, also reload messages in the active chat area so any
   * new agent responses are visible without a full page reload.
   */
  OnRefreshRequested(): void {
    void this.ChatArea?.reloadMessages();
  }

  /** @deprecated Use {@link OnRefreshRequested}. */
  onRefreshRequested(): void {
    return this.OnRefreshRequested();
  }

  /**
   * Handle conversation deletion from the list.
   * If the deleted conversation was selected, navigate to the first remaining conversation.
   */
  OnConversationDeleted(deletedId: string): void {
    if (this.SelectedConversationId === deletedId) {
      const remaining = this.engine.Conversations.filter(c => !UUIDsEqual(c.ID, deletedId));
      if (remaining.length > 0) {
        void this.selectConversation(remaining[0].ID);
        this.updateUrl();
      } else {
        this.SelectedConversationId = null;
        this.SelectedConversation = null;
        this.IsNewUnsavedConversation = true;
        this.updateUrl();
      }
    }
  }

  /** @deprecated Use {@link OnConversationDeleted}. */
  onConversationDeleted(deletedId: string): void {
    return this.OnConversationDeleted(deletedId);
  }

  /**
   * Handle conversation selection from the list
   */
  async OnConversationSelected(conversationId: string): Promise<void> {
    this.PendingProjectId = null;
    await this.selectConversation(conversationId);
    this.IsNewUnsavedConversation = false;
    this.updateUrl();
    this.updateTabTitle();

    // Auto-collapse if mobile OR if sidebar is not pinned
    if (this.IsMobileView || !this.IsSidebarPinned) {
      this.CollapseSidebar();
    }
  }

  /** @deprecated Use {@link OnConversationSelected}. */
  async onConversationSelected(conversationId: string): Promise<void> {
    return this.OnConversationSelected(conversationId);
  }

  @HostListener('window:resize')
  onWindowResize(): void {
    this.checkMobileView();
  }

  /**
   * Handle clicks outside the sidebar to auto-collapse when unpinned
   */
  @HostListener('document:click', ['$event'])
  onDocumentClick(event: MouseEvent): void {
    // Only handle when sidebar is expanded but unpinned
    if (this.IsSidebarCollapsed || this.IsSidebarPinned) {
      return;
    }

    // Check if click is outside the sidebar
    const target = event.target as HTMLElement;
    const sidebarElement = target.closest('.conversation-sidebar');
    const expandHandle = target.closest('.sidebar-expand-handle');

    // If click is outside sidebar and expand handle, collapse it
    if (!sidebarElement && !expandHandle) {
      this.CollapseSidebar();
    }
  }

  /**
   * Check if we're in mobile view and handle state accordingly
   */
  private checkMobileView(): void {
    const wasMobile = this.IsMobileView;
    this.IsMobileView = window.innerWidth < 768;

    if (this.IsMobileView && !wasMobile) {
      // Switched to mobile - default to collapsed
      this.IsSidebarCollapsed = true;
    }
  }

  /**
   * Collapse sidebar
   */
  CollapseSidebar(): void {
    this.IsSidebarCollapsed = true;
  }

  /** @deprecated Use {@link CollapseSidebar}. */
  collapseSidebar(): void {
    return this.CollapseSidebar();
  }

  /**
   * Expand sidebar (pinned - stays open until unpinned)
   */
  ExpandSidebar(): void {
    this.IsSidebarCollapsed = false;
    this.IsSidebarPinned = true; // Pin it so it stays open
    this.saveSidebarState();
  }

  /** @deprecated Use {@link ExpandSidebar}. */
  expandSidebar(): void {
    return this.ExpandSidebar();
  }

  /**
   * Handle sidebar resize start
   */
  OnSidebarResizeStart(event: MouseEvent): void {
    event.preventDefault();
    this.isSidebarResizing = true;
    this.sidebarResizeStartX = event.clientX;
    this.sidebarResizeStartWidth = this.SidebarWidth;

    // Disable transitions during resize for immediate feedback
    this.SidebarTransitionsEnabled = false;

    // Add event listeners for mousemove and mouseup
    document.addEventListener('mousemove', this.onSidebarResizeMove);
    document.addEventListener('mouseup', this.onSidebarResizeEnd);
  }

  /** @deprecated Use {@link OnSidebarResizeStart}. */
  onSidebarResizeStart(event: MouseEvent): void {
    return this.OnSidebarResizeStart(event);
  }

  /**
   * Handle sidebar resize move (bound method for proper 'this' context)
   */
  private onSidebarResizeMove = (event: MouseEvent): void => {
    if (!this.isSidebarResizing) return;

    const delta = event.clientX - this.sidebarResizeStartX;
    const newWidth = this.sidebarResizeStartWidth + delta;

    // Clamp to min/max bounds
    this.SidebarWidth = Math.max(this.SIDEBAR_MIN_WIDTH, Math.min(this.SIDEBAR_MAX_WIDTH, newWidth));
    this.cdr.detectChanges();
  };

  /**
   * Handle sidebar resize end (bound method for proper 'this' context)
   */
  private onSidebarResizeEnd = (): void => {
    if (!this.isSidebarResizing) return;

    this.isSidebarResizing = false;

    // Re-enable transitions for collapse/expand animations
    this.SidebarTransitionsEnabled = true;

    // Remove event listeners
    document.removeEventListener('mousemove', this.onSidebarResizeMove);
    document.removeEventListener('mouseup', this.onSidebarResizeEnd);

    // Save the new width to User Settings
    this.saveSidebarState();
  };

  /**
   * Pin sidebar - keep it open after selection
   */
  PinSidebar(): void {
    this.IsSidebarPinned = true;
    this.saveSidebarState();
  }

  /** @deprecated Use {@link PinSidebar}. */
  pinSidebar(): void {
    return this.PinSidebar();
  }

  /**
   * Unpin sidebar - will auto-collapse on next selection
   */
  UnpinSidebar(): void {
    this.IsSidebarPinned = false;
    this.CollapseSidebar();
    this.saveSidebarState();
  }

  /** @deprecated Use {@link UnpinSidebar}. */
  unpinSidebar(): void {
    return this.UnpinSidebar();
  }

  /**
   * Save sidebar state to User Settings (server only - no localStorage fallback)
   * Uses debouncing to avoid excessive database writes
   */
  private saveSidebarState(): void {
    // Debounce the server save to avoid excessive writes
    if (this.saveSettingsTimeout) {
      clearTimeout(this.saveSettingsTimeout);
    }
    this.saveSettingsTimeout = setTimeout(() => {
      this.saveSidebarStateToServer();
    }, 1000); // 1 second debounce
  }

  /**
   * Save sidebar state to User Settings entity on server using UserInfoEngine for cached lookup
   */
  private async saveSidebarStateToServer(): Promise<void> {
    try {
      const userId = this.CurrentUser?.ID;
      if (!userId) {
        return;
      }

      const stateToSave = {
        collapsed: this.IsSidebarCollapsed,
        pinned: this.IsSidebarPinned,
        width: this.SidebarWidth
      };

      const engine = UserInfoEngine.Instance;
      const md = this.ProviderToUse;

      // Find existing setting from cached user settings
      let setting = engine.UserSettings.find(s => s.Setting === this.USER_SETTING_SIDEBAR_KEY);

      if (!setting) {
        // Create new setting
        setting = await md.GetEntityObject<MJUserSettingEntity>('MJ: User Settings');
        setting.UserID = userId;
        setting.Setting = this.USER_SETTING_SIDEBAR_KEY;
      }

      setting.Value = JSON.stringify(stateToSave);
      await setting.Save();
    } catch (error) {
      console.warn('Failed to save sidebar state to User Settings:', error);
    }
  }

  /**
   * Load sidebar state from User Settings (server) using UserInfoEngine
   * For new users with no saved state, defaults to collapsed with new conversation
   */
  private async loadSidebarState(): Promise<void> {
    try {
      const userId = this.CurrentUser?.ID;
      if (userId) {
        // Load from cached User Settings
        const engine = UserInfoEngine.Instance;
        const setting = engine.UserSettings.find(s => s.Setting === this.USER_SETTING_SIDEBAR_KEY);

        if (setting?.Value) {
          const state = JSON.parse(setting.Value);
          this.IsSidebarCollapsed = state.collapsed ?? true;
          this.IsSidebarPinned = state.pinned ?? false;
          this.SidebarWidth = state.width ?? 300;
          // Clamp width to valid range
          this.SidebarWidth = Math.max(this.SIDEBAR_MIN_WIDTH, Math.min(this.SIDEBAR_MAX_WIDTH, this.SidebarWidth));
          this.IsSidebarSettingsLoaded = true;
          return;
        }
      }

      // No saved state found - NEW USER DEFAULT:
      // Start with sidebar collapsed and show new conversation screen
      this.IsSidebarCollapsed = true;
      this.IsSidebarPinned = false;
      this.SidebarWidth = 300;
      this.IsNewUnsavedConversation = true;
      this.IsSidebarSettingsLoaded = true;
    } catch (error) {
      console.warn('Failed to load sidebar state:', error);
      // Default to collapsed for new users on error
      this.IsSidebarCollapsed = true;
      this.IsSidebarPinned = false;
      this.SidebarWidth = 300;
      this.IsSidebarSettingsLoaded = true;
    }
  }

  /** Optional target Project ID queued when starting a new unsaved conversation inside a project. */
  public PendingProjectId: string | null = null;

  /**
   * Handle new conversation request from the list
   */
  OnNewConversationRequested(): void {
    this.SelectedConversationId = null;
    this.SelectedConversation = null;
    this.PendingProjectId = null;
    this.IsNewUnsavedConversation = true;
    this.updateUrl();
    this.NotifyDisplayNameChanged('New Conversation');

    // Auto-collapse if mobile OR if sidebar is not pinned
    if (this.IsMobileView || !this.IsSidebarPinned) {
      this.CollapseSidebar();
    }
    this.cdr.detectChanges();
  }

  /**
   * Handle "New chat in project" from the list: opens the unsaved new-chat view
   * scoped to `project.ID` so no DB record is written until the first message is sent.
   */
  OnNewConversationInProjectRequested(project: MJProjectEntity): void {
    this.OnNewConversationRequested();
    this.PendingProjectId = project.ID;
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link OnNewConversationRequested}. */
  onNewConversationRequested(): void {
    return this.OnNewConversationRequested();
  }

  /**
   * Opens (or lazily creates on the server) the user's durable home conversation for this
   * agent via `ResolveOrCreateHomeConversation` (Master Plan §6.2 & §6.5), replacing the
   * legacy client-side guess.
   */
  async OnStartChatWithAgent(agent: MJAIAgentEntityExtended): Promise<void> {
    if (!this.CurrentUser || !this.EnvironmentId) {
      return;
    }

    if (this.homeConversationService) {
      const resolved = await this.homeConversationService.ResolveOrCreateHomeConversation(
        agent.ID,
        this.EnvironmentId
      );
      if (resolved.Success && resolved.ConversationID) {
        await this.engine.EnsureConversationLoaded(resolved.ConversationID, this.CurrentUser);
        await this.OnConversationSelected(resolved.ConversationID);
        return;
      }
    }

    // Fallback when running without GraphQLDataProvider (e.g., offline unit harness)
    const existing = this.engine.Conversations
      .filter(
        (c) =>
          !c.IsArchived &&
          c.DefaultAgentID != null &&
          UUIDsEqual(c.DefaultAgentID, agent.ID)
      )
      .sort((a, b) => {
        const tA = new Date(a.__mj_UpdatedAt ?? a.__mj_CreatedAt ?? 0).getTime();
        const tB = new Date(b.__mj_UpdatedAt ?? b.__mj_CreatedAt ?? 0).getTime();
        return tB - tA;
      })[0];

    if (existing) {
      await this.OnConversationSelected(existing.ID);
      return;
    }

    await this.OnStartNewChatWithAgent(agent);
  }

  /**
   * Explicitly creates a brand-new conversation pinned to a personal agent instance
   * (triggered by the hover '+' action in My Agents or when no existing thread exists).
   */
  async OnStartNewChatWithAgent(agent: MJAIAgentEntityExtended): Promise<void> {
    if (!this.CurrentUser || !this.EnvironmentId) {
      return;
    }
    const conversation = await this.engine.CreateConversation(
      `Chat with ${agent.Name}`,
      this.EnvironmentId,
      this.CurrentUser,
      undefined,
      undefined,
      { defaultAgentId: agent.ID }
    );
    if (!conversation) {
      MJNotificationService.Instance?.CreateSimpleNotification(
        `Could not start a conversation with ${agent.Name}.`,
        'error',
        4000
      );
      return;
    }
    this.PendingMessageToSend = null;
    this.PendingAttachmentsToSend = null;
    this.SelectedConversationId = conversation.ID;
    this.SelectedConversation = conversation;
    this.IsNewUnsavedConversation = false;
    this.bridge.SetActiveFromWorkspace(conversation.ID);
    this.updateUrl();
    this.NotifyDisplayNameChanged(conversation.Name || `Chat with ${agent.Name}`);
    if (this.IsMobileView || !this.IsSidebarPinned) {
      this.CollapseSidebar();
    }
    this.cdr.detectChanges();
  }

  /**
   * Starts a guided conversational onboarding chat pinned to an instantiable template agent
   * (e.g., Chief of Staff) so the agent walks the user through minting their personal instance.
   */
  async OnStartOnboardingWithTemplate(template: MJAIAgentEntityExtended): Promise<void> {
    if (!this.CurrentUser || !this.EnvironmentId) {
      return;
    }
    const conversation = await this.engine.CreateConversation(
      `Set up My ${template.Name}`,
      this.EnvironmentId,
      this.CurrentUser,
      undefined,
      undefined,
      { defaultAgentId: template.ID }
    );
    if (!conversation) {
      MJNotificationService.Instance?.CreateSimpleNotification(
        `Could not start onboarding with ${template.Name}.`,
        'error',
        4000
      );
      return;
    }
    this.PendingMessageToSend = `Hi! Help me personalize and set up my own ${template.Name}.`;
    this.PendingAttachmentsToSend = null;
    this.SelectedConversationId = conversation.ID;
    this.SelectedConversation = conversation;
    this.IsNewUnsavedConversation = false;
    this.bridge.SetActiveFromWorkspace(conversation.ID);
    this.updateUrl();
    this.NotifyDisplayNameChanged(conversation.Name || `Set up My ${template.Name}`);
    if (this.IsMobileView || !this.IsSidebarPinned) {
      this.CollapseSidebar();
    }
    this.cdr.detectChanges();
  }

  /**
   * Handle conversation created from chat area (after first message in new conversation).
   * The event now includes pending message and attachments for atomic state update.
   */
  async OnConversationCreated(event: {
    conversation: MJConversationEntity;
    pendingMessage?: string;
    pendingAttachments?: PendingAttachment[];
  }): Promise<void> {
    // Set ALL state atomically before Angular change detection runs
    this.PendingMessageToSend = event.pendingMessage || null;
    this.PendingAttachmentsToSend = event.pendingAttachments || null;
    this.SelectedConversationId = event.conversation.ID;
    this.SelectedConversation = event.conversation;
    this.IsNewUnsavedConversation = false;
    this.PendingProjectId = null;
    this.bridge.SetActiveFromWorkspace(event.conversation.ID);
    this.updateUrl();
    this.updateTabTitle();
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link OnConversationCreated}. */
  async onConversationCreated(event: {
    conversation: MJConversationEntity;
    pendingMessage?: string;
    pendingAttachments?: PendingAttachment[];
  }): Promise<void> {
    return this.OnConversationCreated(event);
  }

  /**
   * Handle conversation rename event
   */
  OnConversationRenamed(event: { conversationId: string; name: string; description: string }): void {
    // Trigger rename animation in the list
    this.RenamedConversationId = event.conversationId;

    // Update tab title with the new name
    if (event.name) {
      this.NotifyDisplayNameChanged(event.name);
    }

    this.cdr.detectChanges();

    if (this.renameAnimationTimeout) {
      clearTimeout(this.renameAnimationTimeout);
    }

    // Clear the animation trigger after it completes
    this.renameAnimationTimeout = setTimeout(() => {
      this.renameAnimationTimeout = null;
      this.RenamedConversationId = null;
      this.cdr.detectChanges();
    }, 1500);
  }

  /** @deprecated Use {@link OnConversationRenamed}. */
  onConversationRenamed(event: { conversationId: string; name: string; description: string }): void {
    return this.OnConversationRenamed(event);
  }

  /**
   * Handle pending artifact consumed event
   */
  OnPendingArtifactConsumed(): void {
    this.PendingArtifactId = null;
    this.PendingArtifactConversationId = null;
    this.PendingArtifactVersionNumber = null;
    // Update URL to remove artifact params
    this.updateUrl();
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link OnPendingArtifactConsumed}. */
  onPendingArtifactConsumed(): void {
    return this.OnPendingArtifactConsumed();
  }

  /**
   * Handle pending message consumed event
   */
  OnPendingMessageConsumed(): void {
    this.PendingMessageToSend = null;
    this.PendingAttachmentsToSend = null;
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link OnPendingMessageConsumed}. */
  onPendingMessageConsumed(): void {
    return this.OnPendingMessageConsumed();
  }

  /**
   * Handle pending message requested event (from empty state creating conversation).
   * @deprecated Use onConversationCreated with pendingMessage instead - this is kept for backwards compatibility.
   */
  onPendingMessageRequested(event: {text: string; attachments: PendingAttachment[]}): void {
    this.PendingMessageToSend = event.text;
    this.PendingAttachmentsToSend = event.attachments || null;
  }

  /**
   * Handle navigation request from artifact viewer panel within the chat area.
   * Converts the link event to a generic navigation request and uses NavigationService.
   */
  OnArtifactLinkClicked(event: {
    type: 'conversation' | 'collection';
    id: string;
    artifactId?: string;
    versionNumber?: number;
  }): void {
    if (event.type === 'collection') {
      const queryParams: Record<string, string> = { collectionId: event.id };
      if (event.artifactId) {
        queryParams['artifactId'] = event.artifactId;
        if (event.versionNumber) {
          queryParams['version'] = String(event.versionNumber);
        }
      }
      void this.navigateToDriverClassOrFallback(
        ['LibraryResource', 'ChatCollectionsResource'],
        'Library',
        queryParams,
        'Collections',
      );
      return;
    }

    // Build configuration params to pass to the Conversations resource
    const params: Record<string, string | number> = { conversationId: event.id };
    const queryParams: Record<string, string> = { conversationId: event.id };
    if (event.artifactId) {
      params['artifactId'] = event.artifactId;
      queryParams['artifactId'] = event.artifactId;
      if (event.versionNumber) {
        params['versionNumber'] = event.versionNumber;
        queryParams['version'] = String(event.versionNumber);
      }
    }

    void this.navigationService.OpenNavItemByName('Conversations', params, undefined, { queryParams });
  }

  /** @deprecated Use {@link OnArtifactLinkClicked}. */
  onArtifactLinkClicked(event: {
    type: 'conversation' | 'collection';
    id: string;
    artifactId?: string;
    versionNumber?: number;
  }): void {
    return this.OnArtifactLinkClicked(event);
  }

  /**
   * Handle entity record open request from chat area (from React component grids).
   * Uses NavigationService to open the record in a new tab.
   */
  OnOpenEntityRecord(event: {entityName: string; compositeKey: CompositeKey}): void {
    this.navigationService.OpenEntityRecord(event.entityName, event.compositeKey, {
      Provider: this.ProviderToUse,
    });
  }

  /**
   * Opens the `#8304` Access & Bindings slide-in drawer pre-focused on the hovered agent
   * right over Chat without navigating away from the active conversation.
   */
  public OnConfigureAgentBindings(event: AgentPreviewActionEvent): void {
    if (!event?.AgentID) {
      return;
    }
    this.ActiveBindingsAgent = event;
    this.cdr.markForCheck();
  }

  /** Closes the agent bindings slide-in drawer and invalidates the hover preview cache for that agent. */
  public OnAgentBindingsDrawerClosed(): void {
    const closedAgent = this.ActiveBindingsAgent;
    this.ActiveBindingsAgent = null;
    if (closedAgent?.AgentID) {
      this.agentPreviewData?.InvalidateAgent(closedAgent.AgentID, this.ProviderToUse);
    }
    this.cdr.markForCheck();
  }

  /** Navigates to the full My Connected Accounts app when requested from inside the agent bindings slide-in. */
  public OnOpenConnectedAccountsApp(): void {
    this.OnAgentBindingsDrawerClosed();
    void this.navigateToDriverClassOrFallback(
      ['ConnectedAccountsResource'],
      'Connected Accounts',
      {},
    );
  }

  // ========================================
  // CROSS-ENTITY SEARCH PANEL
  // ========================================

  /** Whether the cross-entity search panel is open. */
  public IsSearchPanelOpen = false;

  /** Term the panel opens with, handed over from the conversation list's own filter. */
  public SearchSeedQuery = '';

  /**
   * Open the cross-entity search panel, carrying over the term the user had already typed
   * into the conversation list's filter so they do not retype it.
   */
  OpenSearch(query: string = ''): void {
    this.SearchSeedQuery = query;
    this.IsSearchPanelOpen = true;
  }

  /** Close the cross-entity search panel. */
  CloseSearch(): void {
    this.IsSearchPanelOpen = false;
  }

  /**
   * Route a search result to the right Explorer surface.
   *
   * Explorer renders each chat surface as a separate resource, so results for another
   * surface go through NavigationService. Conversations and messages resolve to a
   * conversation, which this component owns, so they are selected in place; a message then
   * opens on its branch at its sequence.
   */
  OnSearchResultSelected(result: SearchResult): void {
    this.CloseSearch();

    const route = ResolveChatSearchRoute(result);
    switch (route?.Kind) {
      case 'conversation':
        void this.OnConversationSelected(route.ConversationId);
        break;
      case 'message':
        this.openMessageResult(route.ConversationId, route.BranchId, route.Sequence)
          .catch((error: Error | string) => console.error('Failed to open the message from search:', error));
        break;
      case 'artifact':
        this.navigationService.OpenArtifact(route.ArtifactId, route.Title);
        break;
      case 'nav-item':
        if (route.NavItemName === 'Library' || route.NavItemName === 'Collections') {
          void this.navigateToDriverClassOrFallback(
            ['LibraryResource', 'ChatCollectionsResource'],
            'Library',
            route.Configuration,
            'Collections',
          );
        } else if (route.NavItemName === 'Agent Activity') {
          void this.navigateToDriverClassOrFallback(
            ['ChatTasksResource'],
            'Agent Activity',
            route.Configuration,
            'Tasks',
          );
        } else {
          void this.navigationService.OpenNavItemByName(route.NavItemName, route.Configuration);
        }
        break;
    }
  }

  /**
   * Resolves a destination application and nav item across `appManager.Applications` (falling back
   * to `ProviderToUse.Applications`) by `DriverClass` so `Library`, `Collections`, and
   * `Agent Activity` navigation never depends on hardcoded application names.
   */
  private async navigateToDriverClassOrFallback(
    driverClasses: readonly string[],
    fallbackNavItemName: string,
    queryParams: Record<string, string>,
    legacyFallbackNavItemName?: string,
  ): Promise<void> {
    const resolved = await this.resolveNavTargetByDriverClass(driverClasses);
    if (resolved) {
      await this.navigationService.SwitchToApp(resolved.AppId, resolved.NavLabel, queryParams);
      return;
    }

    const tabId = await this.navigationService.OpenNavItemByName(
      fallbackNavItemName,
      queryParams,
      undefined,
      { queryParams },
    );
    if (!tabId && legacyFallbackNavItemName) {
      await this.navigationService.OpenNavItemByName(
        legacyFallbackNavItemName,
        queryParams,
        undefined,
        { queryParams },
      );
    }
  }

  private async resolveNavTargetByDriverClass(
    driverClasses: readonly string[],
  ): Promise<{ AppId: string; NavLabel: string } | null> {
    const manager = this.navigationService?.AppManager;

    if (manager) {
      const activeApps: BaseApplication[] =
        typeof manager.GetAllApps === 'function' && manager.GetAllApps().length > 0
          ? manager.GetAllApps()
          : manager.Applications
            ? await firstValueFrom(manager.Applications).catch(() => [])
            : [];

      if (activeApps.length > 0) {
        const navLists = await Promise.all(
          activeApps.map(async (app) => ({
            app,
            items: await app.GetNavItems().catch(() => []),
          })),
        );

        for (const driverClass of driverClasses) {
          for (const entry of navLists) {
            const match = entry.items.find(
              (item) =>
                item.DriverClass === driverClass && (item.Status ?? 'Active') === 'Active',
            );
            if (match?.Label) {
              return { AppId: entry.app.ID, NavLabel: match.Label };
            }
          }
        }
        return null;
      }
    }

    // Fallback when appManager is not attached in isolated harnesses
    const apps = this.ProviderToUse?.Applications ?? [];
    for (const driverClass of driverClasses) {
      for (const app of apps) {
        if ((app.Status ?? 'Active') !== 'Active' || !app.DefaultNavItems) {
          continue;
        }
        try {
          const parsed = JSON.parse(app.DefaultNavItems) as Array<{
            Label?: string;
            DriverClass?: string;
            Status?: string;
          }>;
          const match = parsed.find(
            (item) =>
              item.DriverClass === driverClass && (item.Status ?? 'Active') === 'Active',
          );
          if (match?.Label) {
            return { AppId: app.ID, NavLabel: match.Label };
          }
        } catch {
          // Ignore malformed DefaultNavItems JSON
        }
      }
    }
    return null;
  }

  /**
   * Selects the message's conversation, renders it into the chat area, then has the chat area
   * switch to the message's branch and scroll to it.
   */
  private async openMessageResult(conversationId: string, branchId: string | null, sequence: number): Promise<void> {
    await this.OnConversationSelected(conversationId);
    this.cdr.detectChanges();
    await this.ChatArea?.OpenMessage(conversationId, branchId, sequence);
  }

  /** @deprecated Use {@link OnOpenEntityRecord}. */
  onOpenEntityRecord(event: {entityName: string; compositeKey: CompositeKey}): void {
    return this.OnOpenEntityRecord(event);
  }

  /** Opens an application directly when a user clicks an inline App Navigation chip in Chat. */
  public async OnOpenApp(event: OpenAppNavigationEvent): Promise<void> {
    await this.navigationService.OpenAppFromChat(event);
  }

  /**
   * Handle navigation request from artifact viewer plugins or actionable commands.
   * Opens the requested artifact in its own tab, or the target nav item or application (switching apps
   * if needed) then applies query params to the URL.
   */
  async OnNavigationRequest(event: NavigationRequest): Promise<void> {
    if (event.ArtifactID) {
      this.navigationService.OpenArtifact(event.ArtifactID, event.ArtifactName);
      return;
    }
    const appId = event.appName ? this.resolveAppId(event.appName) : undefined;
    if (appId && (!event.navItemName || this.normalizeNavToken(event.navItemName) === this.normalizeNavToken(event.appName))) {
      await this.navigationService.SwitchToApp(appId, undefined, event.queryParams);
      return;
    }
    const resolvedNavName = appId && event.navItemName
      ? (this.resolveNavItemLabelInApp(appId, event.navItemName) ?? event.navItemName)
      : event.navItemName;
    let canceled = false;
    const cancelSub = this.navigationService.BeforeNavigate$?.subscribe((navEvent) => {
      if (
        navEvent.Cancel &&
        navEvent.Target.Kind === 'nav-item-by-name' &&
        (!appId || UUIDsEqual(navEvent.Target.AppId, appId)) &&
        navEvent.Target.NavItemName === resolvedNavName
      ) {
        canceled = true;
      }
    });
    let tabId: string | null;
    try {
      tabId = await this.navigationService.OpenNavItemByName(resolvedNavName, undefined, appId, {
        queryParams: event.queryParams
      });
    } finally {
      cancelSub?.unsubscribe();
    }
    if (!tabId && !canceled && appId) {
      await this.navigationService.SwitchToApp(appId, resolvedNavName || undefined, event.queryParams);
    }
  }

  /** @deprecated Use {@link OnNavigationRequest}. */
  async onNavigationRequest(event: NavigationRequest): Promise<void> {
    return this.OnNavigationRequest(event);
  }

  private normalizeNavToken(value: string | null | undefined): string {
    return String(value ?? '')
      .toLowerCase()
      .replace(/[-_]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  private stripActionVerbPrefix(label: string | null | undefined): string {
    return String(label ?? '')
      .replace(/^(open|view|go\s+to|launch|show|explore)\s+/i, '')
      .trim();
  }

  /**
   * Resolve an application name, URL slug/path, or UUID to its ID.
   */
  private resolveAppId(appNameOrId: string): string | undefined {
    const raw = String(appNameOrId ?? '').trim();
    if (!raw) {
      return undefined;
    }
    const md = this.ProviderToUse;
    const apps = md.Applications || [];
    const lower = raw.toLowerCase();
    const normalized = this.normalizeNavToken(raw);
    const app = apps.find(a =>
      UUIDsEqual(a.ID, raw) ||
      a.Name?.toLowerCase() === lower ||
      a.Path?.toLowerCase() === lower ||
      this.normalizeNavToken(a.Name) === normalized ||
      this.normalizeNavToken(a.Path) === normalized
    );
    return app?.ID;
  }

  /**
   * Resolves a nav item label inside a specific application's DefaultNavItems by case/slug-insensitive match.
   */
  private resolveNavItemLabelInApp(appId: string, navItemTarget: string): string | undefined {
    const raw = String(navItemTarget ?? '').trim();
    if (!raw) {
      return undefined;
    }
    const app = (this.ProviderToUse.Applications || []).find(a => UUIDsEqual(a.ID, appId));
    if (!app?.DefaultNavItems) {
      return undefined;
    }
    try {
      const items = JSON.parse(app.DefaultNavItems) as Array<{ Label?: string; Route?: string }>;
      const normalized = this.normalizeNavToken(raw);
      const matched = items.find(item =>
        this.normalizeNavToken(item.Label) === normalized ||
        this.normalizeNavToken(item.Route) === normalized
      );
      return matched?.Label;
    } catch {
      return undefined;
    }
  }

  private toQueryParamsRecord(params?: OpenResourceCommand['parameters']): Record<string, string> | undefined {
    if (!params || Object.keys(params).length === 0) {
      return undefined;
    }
    const result: Record<string, string> = {};
    for (const [k, v] of Object.entries(params)) {
      if (v != null) {
        result[k] = String(v);
      }
    }
    return Object.keys(result).length > 0 ? result : undefined;
  }

  /**
   * Navigates to an Application or NavItem referenced by an `open:resource` command,
   * matching by ID, Name, URL Path slug (e.g. `"data-explorer"` -> `"Data Explorer"`),
   * or NavItem label across applications.
   */
  private async handleAppOrNavItemCommand(command: OpenResourceCommand): Promise<void> {
    const queryParams = this.toQueryParamsRecord(command.parameters);
    const rt = (command.resourceType ?? '').trim().toLowerCase();
    const strippedLabel = this.stripActionVerbPrefix(command.label);

    // 1. Try resolving as an Application directly
    const appCandidates = rt === 'navitem'
      ? [command.entityName, command.resourceId, strippedLabel]
      : [command.resourceId, command.entityName, strippedLabel];

    for (const candidate of appCandidates) {
      if (!candidate) continue;
      const appId = this.resolveAppId(candidate);
      if (appId) {
        const navHint = rt === 'navitem' ? command.resourceId : command.entityName;
        const resolvedNavLabel = navHint ? this.resolveNavItemLabelInApp(appId, navHint) : undefined;
        await this.navigationService.SwitchToApp(appId, resolvedNavLabel, queryParams);
        return;
      }
    }

    // 2. Search across all applications' DefaultNavItems for a matching NavItem label or route slug
    const navCandidates = [command.resourceId, command.entityName, strippedLabel].filter(
      (c): c is string => !!c && c.trim().length > 0
    );
    for (const candidate of navCandidates) {
      for (const app of this.ProviderToUse.Applications || []) {
        const matchedLabel = this.resolveNavItemLabelInApp(app.ID, candidate);
        if (matchedLabel) {
          await this.navigationService.SwitchToApp(app.ID, matchedLabel, queryParams);
          return;
        }
      }
    }

    // 3. Fallback to OpenNavItemByName in the active app
    for (const candidate of navCandidates) {
      const tabId = await this.navigationService.OpenNavItemByName(
        candidate,
        command.parameters,
        undefined,
        queryParams ? { queryParams } : undefined
      );
      if (tabId) {
        return;
      }
    }

    MJNotificationService.Instance?.CreateSimpleNotification(
      `Unable to open "${command.label || command.resourceId}": destination was not found.`,
      'info',
      4000
    );
  }

  /**
   * Handle actionable commands that require app-specific navigation (open:resource, and the
   * compose:email over-length fallback). open:url commands are already handled directly by
   * UICommandHandlerService.
   */
  private handleActionableCommand(request: ActionableCommandRequest): void {
    const command = request.command;
    if (command.type === 'open:resource') {
      const resourceCommand = command as OpenResourceCommand;
      const rt = (resourceCommand.resourceType ?? '').trim().toLowerCase();
      if (rt === 'record') {
        // Record opens are emitted as openEntityRecord from mj-conversation-chat-area
        // (composite-key aware). Handling them here too would open the record twice.
        return;
      }
      const resourceId = resourceCommand.resourceId;
      if (rt === 'artifact' || rt === 'file') {
        if (this.ChatArea?.OpenConversationArtifactForCommand(resourceCommand)) {
          return;
        }
        if (resourceId && IsValidUUID(resourceId)) {
          this.navigationService.OpenArtifact(resourceId, resourceCommand.label);
          return;
        }
        this.openMostRecentArtifact();
        return;
      }
      if (rt === 'dashboard') {
        if (resourceId && IsValidUUID(resourceId)) {
          if (request.Handled) {
            return; // the dashboard tab whose AI pane shows the button opens it
          }
          request.Handled = true;
          void this.openDashboardAfterRefresh(resourceId, resourceCommand.label || 'Dashboard');
          return;
        }
        if (this.ChatArea?.OpenConversationArtifactForCommand(resourceCommand)) {
          return;
        }
        this.openMostRecentArtifact();
        return;
      }
      if (rt === 'report') {
        if (this.ChatArea?.OpenConversationArtifactForCommand(resourceCommand)) {
          return;
        }
        this.openMostRecentArtifact();
        return;
      }
      if (rt === 'app' || rt === 'navitem') {
        void this.handleAppOrNavItemCommand(resourceCommand);
        return;
      }
      if (rt === 'view') {
        if (resourceId && IsValidUUID(resourceId)) {
          this.navigationService.OpenView(resourceId, resourceCommand.label || 'View');
        } else if (resourceCommand.entityName) {
          const extraFilter = typeof resourceCommand.parameters?.['ExtraFilter'] === 'string'
            ? resourceCommand.parameters['ExtraFilter']
            : undefined;
          this.navigationService.OpenDynamicView(resourceCommand.entityName, extraFilter);
        } else {
          void this.handleAppOrNavItemCommand(resourceCommand);
        }
        return;
      }
      if (rt === 'query') {
        if (resourceId && IsValidUUID(resourceId)) {
          this.navigationService.OpenQuery(resourceId, resourceCommand.label || 'Query');
        } else {
          void this.handleAppOrNavItemCommand(resourceCommand);
        }
        return;
      }
      if (rt === 'search') {
        const query = String(
          resourceCommand.resourceId ||
          resourceCommand.parameters?.['query'] ||
          this.stripActionVerbPrefix(resourceCommand.label) ||
          ''
        ).trim();
        if (query) {
          this.navigationService.OpenSearch(query);
        }
        return;
      }
      if (rt === 'form') {
        if (resourceCommand.entityName) {
          this.navigationService.OpenNewEntityRecord(resourceCommand.entityName, {
            newRecordValues: resourceCommand.parameters
          });
        } else {
          void this.handleAppOrNavItemCommand(resourceCommand);
        }
        return;
      }
      // Fallback for any unrecognized open:resource type
      void this.handleAppOrNavItemCommand(resourceCommand);
    } else if (command.type === 'compose:email') {
      // The service handles compose:email directly whenever the draft fits in a mailto: URL, so
      // reaching here means it did NOT fit. Opening the mail client would hand the user a draft
      // with the body silently truncated, so the service declined and handed it to us instead —
      // our job is to show the full draft, which lives in the artifact.
      this.openComposeEmailDraft(command, request.DraftCopiedToClipboard === true);
    }
  }

  /**
   * Refreshes the client DashboardEngine cache before opening a dashboard referenced by a chat command
   * so newly created or server-updated dashboards load immediately without a browser reload.
   */
  private async openDashboardAfterRefresh(dashboardId: string, label: string): Promise<void> {
    try {
      await DashboardEngine.Instance.Config(true, this.currentUser ?? undefined);
    } catch (error) {
      console.warn('[ChatConversationsResource] Failed to refresh DashboardEngine before opening dashboard:', error);
    }
    this.navigationService.OpenDashboard(dashboardId, label);
  }

  /**
   * The compose:email over-length fallback: open the draft artifact and tell the user why their
   * mail client did not open.
   *
   * With no artifactId (it is optional) the conversation's latest artifact opens, since for a
   * single-artifact turn that IS the draft. A stated artifactId that is not loaded opens nothing:
   * a different artifact would be passed off as the draft. Every outcome, including "nothing to
   * open", ends in one notification, so the button never does nothing visible.
   */
  private openComposeEmailDraft(command: ComposeEmailCommand, copiedToClipboard: boolean): void {
    const target = ResolveComposeEmailDraft(this.ChatArea?.ArtifactsByDetailId.values() ?? [], command.artifactId);
    if (this.ChatArea && (target.Kind === 'stated' || target.Kind === 'most-recent')) {
      void this.ChatArea.OnArtifactClicked({ artifactId: target.Artifact.ArtifactId, versionId: target.Artifact.ArtifactVersionId });
    }
    const notice = BuildComposeEmailFallbackNotice(target, copiedToClipboard);
    // Longer than the default: the notice is two sentences and explains a changed clipboard.
    MJNotificationService.Instance?.CreateSimpleNotification(notice.Message, notice.Style, 7000);
  }

  /**
   * Open the most recent artifact in the active conversation's artifact viewer.
   * Used for open:resource commands with resourceType Report/Dashboard where
   * the resourceId is an agent-internal ID, not a database artifact ID.
   */
  private openMostRecentArtifact(): void {
    if (!this.ChatArea) return;

    // Find the last artifact across all messages
    const artifactMap = this.ChatArea.artifactsByDetailId;
    let latestArtifact: { artifactId: string; versionId?: string } | null = null;
    for (const artifacts of artifactMap.values()) {
      if (artifacts.length > 0) {
        const last = artifacts[artifacts.length - 1];
        latestArtifact = {
          artifactId: last.artifactId,
          versionId: last.artifactVersionId
        };
      }
    }

    if (latestArtifact) {
      this.ChatArea.onArtifactClicked(latestArtifact);
    } else {
      console.warn('No artifacts found in conversation to open for Report/Dashboard command');
      MJNotificationService.Instance?.CreateSimpleNotification(
        'No artifact found in this conversation to open.',
        'info',
        3500
      );
    }
  }
}

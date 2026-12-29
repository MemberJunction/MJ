import { CommonModule } from '@angular/common';
import { OverlayModule } from '@angular/cdk/overlay';
import { Component, EventEmitter, type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { BehaviorSubject, Subject } from 'rxjs';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { ConversationChatAreaComponent } from './conversation-chat-area.component';
import { ConversationModePickerComponent } from './conversation-mode-picker.component';
import { ConversationAgentPickerComponent } from './conversation-agent-picker.component';
import { MessageInputComponent } from '../message/message-input.component';
import { AgentStateService } from '../../services/agent-state.service';
import { ConversationLivenessDomService } from '../../services/conversation-liveness-dom.service';
import { ConversationAgentService } from '../../services/conversation-agent.service';
import { ActiveTasksService } from '../../services/active-tasks.service';
import { ArtifactPermissionService } from '../../services/artifact-permission.service';
import { ConversationAttachmentService } from '../../services/conversation-attachment.service';
import { ConversationStreamingService } from '../../services/conversation-streaming.service';
import { DialogService as ConversationsDialogService } from '../../services/dialog.service';
import { ConversationBridgeService } from '../../services/conversation-bridge.service';
import { HomeConversationService } from '../../services/home-conversation.service';
import { AnalyzeArtifactService, InteractiveFormApplyService } from '@memberjunction/ng-artifacts';
import { UICommandHandlerService } from '../../services/ui-command-handler.service';
import { AgentClientService } from '@memberjunction/ng-agent-client';
import {
  BUILT_IN_CONVERSATION_DETAIL_SOURCE_TYPE_IDS,
  ConversationEngine,
  UserInfoEngine,
  type MJConversationDetailEntity,
  type MJConversationEntity,
} from '@memberjunction/core-entities';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { ConversationsRuntime } from '@memberjunction/conversations-runtime';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import type { UserInfo } from '@memberjunction/core';

function stubChild(selector: string, inputs: string[], outputs: string[]): Type<object> {
  @Component({ selector, template: '', standalone: false, inputs, outputs })
  class ChildStub {
    constructor() {
      for (const output of outputs) {
        Reflect.set(this, output, new EventEmitter<void>());
      }
    }
  }
  return ChildStub;
}

const CHAT_AREA_STUBS: Type<object>[] = [
  stubChild('mj-artifact-collection-picker-modal', ['artifactName', 'artifactVersionId', 'artifactVersionNumber', 'currentUser', 'environmentId', 'excludeCollectionIds', 'isOpen'], ['cancelled', 'completed']),
  stubChild('mj-artifact-share-modal', ['artifact', 'currentUser', 'isOpen', 'Provider'], ['cancelled', 'saved']),
  stubChild('mj-artifact-viewer-panel', ['Scope', 'artifactId', 'canEdit', 'canShare', 'currentUser', 'environmentId', 'isMaximized', 'refreshTrigger', 'versionNumber', 'viewContext'], ['analyzeRequested', 'applyFormRequested', 'closed', 'maximizeToggled', 'navigateToLink', 'navigationRequest', 'openEntityRecord', 'saveToCollectionRequested', 'shareRequested']),
  stubChild('mj-chat-agent-presence-default', ['AgentName', 'AvatarUrl', 'Mode', 'State'], []),
  stubChild('mj-conversation-empty-state', ['AllowedAgentIDs', 'ComposerExtraTemplate', 'MentionPeople', 'ModePickerTargetAgentId', 'ShowAgentModePicker', 'acceptedFileTypes', 'currentUser', 'disabled', 'enableAgentMentions', 'enableAttachments', 'enableEntityMentions', 'enableMentions', 'enableSkillCommands', 'greeting', 'initialDraft', 'maxAttachmentSizeBytes', 'maxAttachments', 'overlayMode', 'showSidebarToggle', 'showSuggestedPrompts'], ['AgentModePresetChanged', 'ComposerBlurred', 'DraftStateChanged', 'initialDraftApplied', 'messageSent', 'sidebarToggleClicked']),
  stubChild('mj-conversation-forks-popover', ['CurrentUserID', 'PanelID', 'Summaries'], ['Closed', 'ForkSelected']),
  stubChild('mj-conversation-message-list', ['AllowStopRun', 'CanFork', 'CitationTransform', 'CitedSourcePillTemplate', 'CitedSourcesTemplate', 'EnableInlineCitations', 'ForkChipMap', 'ForkLayout', 'HandoffMap', 'HasMoreAbove', 'InFlightCount', 'InPlaceTurn', 'IsLoadingOlder', 'OpenLinksInNewTab', 'Provider', 'ReadOnly', 'ScrollRoot', 'ShowCitedSources', 'StoppableDetailIds', 'agentRunMap', 'allowMessageDelete', 'allowMessageEdit', 'allowPinning', 'artifactMap', 'assistantAvatarUrl', 'assistantDisplayName', 'attachmentsMap', 'conversation', 'currentUser', 'isProcessing', 'messageExtraTemplate', 'messageRendererTemplate', 'messages', 'ratingsMap', 'sessionMetaMap', 'showAgentRunDetails', 'showDateNavigation', 'showEmptyFill', 'showMessageRating', 'showReactions', 'userAvatarMap'], ['BeforeStopClicked', 'DateJumpRequested', 'EditResendRequested', 'ForkOpenRequested', 'ForkRequested', 'LivenessCheckRequested', 'OlderRequested', 'RegenerateRequested', 'ResendInPlaceRequested', 'ScrollToMessageRequested', 'StopMessage', 'TaskGraphPanelRequested', 'afterResponseFormSubmitted', 'artifactClicked', 'attachmentClicked', 'beforeResponseFormSubmitted', 'deleteMessage', 'diagnosticRequested', 'messageEdited', 'messagePinToggled', 'openEntityRecord', 'ConfigureAgentBindings', 'realtimeSessionOpenRequested', 'suggestedResponseSelected', 'testFeedbackMessage']),
  stubChild('mj-empty-state', ['Icon', 'Title'], []),
  stubChild('mj-export-modal', ['ArtifactLink', 'Scope', 'branding', 'conversation', 'currentUser', 'isVisible'], ['cancelled', 'exported']),
  stubChild('mj-image-viewer', ['alt', 'fileName', 'imageUrl', 'visible'], ['closed']),
  stubChild('mj-loading', ['size', 'text'], []),
  stubChild('mj-members-modal', ['conversation', 'currentUser', 'isVisible'], ['cancelled', 'membersChanged']),
  stubChild('mj-message-input', ['AgentHistoryFrom', 'AgentReplyMode', 'AgentTurnHandler', 'AllowedAgentIDs', 'AutoNameConversation', 'Conversation', 'EnableDecisionRouting', 'EnableEdgePreDiscovery', 'MentionPeople', 'ModePickerTargetAgentId', 'Placeholder', 'ReadOnly', 'ResolveTargetBranch', 'SendSlotMode', 'ShowAgentModePicker', 'ShowAgentPicker', 'StatusElapsed', 'StatusText', 'StopCount', 'StopLabel', 'TargetBranchID', 'acceptedFileTypes', 'agentConfigurationPresetId', 'agentRunsByDetailId', 'appContext', 'applicationId', 'artifactsByDetailId', 'conversationDefaultAgentId', 'conversationHistory', 'conversationId', 'conversationName', 'currentUser', 'defaultAgentId', 'disabled', 'emptyStateMode', 'enableAgentMentions', 'enableAttachments', 'enableEntityMentions', 'enableMentions', 'enablePlanMode', 'enableRealtime', 'enableSkillCommands', 'hidden', 'inProgressMessageIds', 'initialAttachments', 'initialDraft', 'initialMessage', 'maxAttachmentSizeBytes', 'maxAttachments', 'systemArtifactsByDetailId'], ['AgentModePresetChanged', 'ComposerBlurred', 'ConversationAgentChanged', 'DraftStateChanged', 'MessageStreamed', 'StopClicked', 'afterAgentTurn', 'agentResponse', 'agentRunDetected', 'agentRunUpdate', 'artifactCreated', 'beforeAgentTurn', 'conversationRenamed', 'emptyStateSubmit', 'initialDraftApplied', 'initialMessageAutoSendFailed', 'initialMessageAutoSendStarted', 'intentCheckCompleted', 'intentCheckStarted', 'messageComplete', 'messageSent', 'uploadStateChanged']),
  stubChild('mj-pinned-messages-panel', ['AllowUnpin', 'isLoading', 'pinnedMessages'], ['closed', 'jumpRequested', 'unpinRequested']),
  stubChild('mj-project-selector', ['currentUser', 'environmentId', 'selectedProjectId'], ['projectSelected']),
  stubChild('mj-realtime-remote-browser-surface', [], []),
  stubChild('mj-realtime-session-overlay', ['AgentName', 'AllowStartLive', 'Chrome', 'Compact', 'CurrentUser', 'EnvironmentID', 'Hidden', 'OpenLinksInNewTab', 'ReviewData', 'ShowDensityPicker', 'ShowDevLinks'], ['NavigateRequest', 'ReviewClosed', 'StartLiveRequested']),
  stubChild('mj-resource-share-dialog', ['Adapter', 'Context', 'Visible'], ['Result']),
  stubChild('mj-task-graph-run-view', ['Height', 'LiveUpdates', 'ParentTaskID', 'ShowVariables', 'WorkflowName'], []),
  stubChild('mj-test-feedback-dialog', ['data', 'visible'], ['closed']),
];

const CONV_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const USER_ID = '11111111-1111-4111-8111-111111111111';
const JUAN_ID = '22222222-2222-4222-8222-222222222222';
const SAGE_ID = '33333333-3333-4333-8333-333333333333';
const RESEARCH_ID = '44444444-4444-4444-8444-444444444444';

function makeDetail(id: string, sourceTypeId: string | null, role: 'User' | 'AI' = 'User', agentId: string | null = null): MJConversationDetailEntity {
  return {
    ID: id,
    ConversationID: CONV_ID,
    Role: role,
    Message: `Message ${id}`,
    SourceTypeID: sourceTypeId,
    AgentID: agentId,
    __mj_CreatedAt: new Date('2026-12-07T12:00:00Z'),
  } as Partial<MJConversationDetailEntity> as MJConversationDetailEntity;
}

function makeConversation(overrides: Partial<MJConversationEntity> = {}): MJConversationEntity {
  return {
    ID: CONV_ID,
    Name: 'Juan',
    UserID: USER_ID,
    DefaultAgentID: JUAN_ID,
    IsArchived: false,
    ...overrides,
  } as Partial<MJConversationEntity> as MJConversationEntity;
}

describe('Outer bounding chrome cleanup — header & composer (DOM + unit)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  function setupChatAreaTestBed(homeServiceOverrides: {
    homeAgent?: { AgentID: string; AgentName: string } | null;
    isHomeForAgent?: boolean;
  } = {}) {
    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
    vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => undefined);
    vi.spyOn(ConversationEngine.Instance, 'GetConversation').mockReturnValue(undefined);
    vi.spyOn(AIEngineBase.Instance, 'Agents', 'get').mockReturnValue([
      { ID: JUAN_ID, Name: 'Juan' } as unknown as AIEngineBase['Agents'][number],
      { ID: SAGE_ID, Name: 'Sage' } as unknown as AIEngineBase['Agents'][number],
    ]);
    vi.spyOn(ConversationsRuntime, 'Instance', 'get').mockReturnValue({
      Bridge: {
        Attach: vi.fn(),
        Detach: vi.fn(),
        SetConversation: vi.fn(),
        OpenArtifact$: new Subject(),
      } as Partial<ConversationsRuntime['Bridge']> as ConversationsRuntime['Bridge'],
      Liveness: {
        ReconciliationRequired$: new Subject(),
      } as Partial<ConversationsRuntime['Liveness']> as ConversationsRuntime['Liveness'],
      Sessions: {
        SessionLifecycle$: new Subject(),
        SessionStarted$: new Subject(),
        SessionEnded$: new Subject(),
        Captions$: new BehaviorSubject([]),
        AgentAudioLevel$: new BehaviorSubject(0),
        UserAudioLevel$: new BehaviorSubject(0),
        State$: new BehaviorSubject('idle'),
        ToolExecuted$: new Subject(),
        ToolEvent$: new Subject(),
        CallEnded$: new Subject(),
        Active$: new BehaviorSubject(false),
      } as Partial<ConversationsRuntime['Sessions']> as ConversationsRuntime['Sessions'],
    } as Partial<ConversationsRuntime> as ConversationsRuntime);

    const setHomeConversation = vi.fn(async () => ({ Success: true, Message: '' }));

    TestBed.configureTestingModule({
      declarations: [ConversationChatAreaComponent, ...CHAT_AREA_STUBS],
      imports: [CommonModule, OverlayModule],
      providers: [
        {
          provide: AgentStateService,
          useValue: {
            State$: new BehaviorSubject(null),
            activeAgents$: new BehaviorSubject([]),
            StartPolling: vi.fn(),
            startPolling: vi.fn(),
            StopPolling: vi.fn(),
            stopPolling: vi.fn(),
            IsPolling: false,
            RegisterInProgressMessage: vi.fn(),
          },
        },
        { provide: ConversationLivenessDomService, useValue: { Start: vi.fn(), Stop: vi.fn(), Reset: vi.fn() } },
        { provide: ConversationAgentService, useValue: { GetConversationManagerAgent: vi.fn(), getConversationManagerAgent: vi.fn() } },
        {
          provide: ActiveTasksService,
          useValue: { ActiveTasks$: new BehaviorSubject([]), Tasks$: new BehaviorSubject([]), GetActiveTasksForConversation: vi.fn(() => []) },
        },
        { provide: ArtifactPermissionService, useValue: { checkPermission: vi.fn(async () => true) } },
        { provide: ConversationAttachmentService, useValue: { LoadAttachmentsForDetails: vi.fn(async () => new Map()) } },
        {
          provide: ConversationStreamingService,
          useValue: {
            MessagesUpdated$: new Subject(),
            MessageCompleted$: new Subject(),
            StreamingMessage$: new Subject(),
            AgentRunUpdated$: new Subject(),
            completionEvents$: new Subject(),
          },
        },
        { provide: ConversationsDialogService, useValue: { Confirm: vi.fn() } },
        {
          provide: ConversationBridgeService,
          useValue: {
            NotifyArtifactOpened: vi.fn(),
            SwitchEvent$: new Subject(),
          },
        },
        { provide: AnalyzeArtifactService, useValue: {} },
        {
          provide: UICommandHandlerService,
          useValue: {
            ActionableCommandRequested: new Subject(),
            actionableCommandRequested: new Subject(),
            AutomaticCommandRequested: new Subject(),
          },
        },
        { provide: InteractiveFormApplyService, useValue: {} },
        {
          provide: AgentClientService,
          useValue: {
            IsActive: false,
            SessionId: null,
            ToolRequested$: new Subject(),
            ToolExecuted$: new Subject(),
            RegisterTool: vi.fn(),
            UnregisterTool: vi.fn(),
            GetRegisteredTools: vi.fn(() => []),
            StartSession: vi.fn(),
          },
        },
        {
          provide: HomeConversationService,
          useValue: {
            HomeByAgentId$: new BehaviorSubject(new Map()),
            LoadUserHomeConversations: vi.fn(async () => undefined),
            GetHomeAgentForConversation: vi.fn(() => homeServiceOverrides.homeAgent ?? null),
            IsHomeConversationForAgent: vi.fn(() => homeServiceOverrides.isHomeForAgent ?? false),
            SetHomeConversation: setHomeConversation,
          },
        },
      ],
    });

    return { setHomeConversation };
  }

  describe('Top header identity deduplication & mode/agent picker removal', () => {
    it('suppresses the redundant .with-chip on a Primary thread and keeps mode/agent pickers out of .chat-header', () => {
      setupChatAreaTestBed({ homeAgent: { AgentID: JUAN_ID, AgentName: 'Juan' }, isHomeForAgent: true });
      const fixture = TestBed.createComponent(ConversationChatAreaComponent);
      const comp = fixture.componentInstance;
      comp.CurrentUser = { ID: USER_ID } as UserInfo;
      comp.ConversationId = CONV_ID;
      comp.Conversation = makeConversation();
      comp.IsLoadingConversation = false;
      comp.messages = [makeDetail('m1', null, 'User')];

      fixture.detectChanges();

      const el = fixture.nativeElement as HTMLElement;
      const primaryBadge = el.querySelector('[data-testid="primary-thread-header-badge"]');
      expect(primaryBadge).not.toBeNull();
      expect(primaryBadge?.textContent).toContain('Primary');
      expect(primaryBadge?.getAttribute('title')).toContain('Your primary conversation with Juan');
      expect(el.querySelector('.with-chip')).toBeNull();

      // Mode and agent pickers must NOT live in .chat-header anymore
      const header = el.querySelector('.chat-header') as HTMLElement;
      expect(header.querySelector('mj-conversation-mode-picker')).toBeNull();
      expect(header.querySelector('mj-conversation-agent-picker')).toBeNull();
    });

    it('renders .with-chip on a non-primary thread when CurrentOwnerAgent is resolved', () => {
      setupChatAreaTestBed({ homeAgent: null, isHomeForAgent: false });
      const fixture = TestBed.createComponent(ConversationChatAreaComponent);
      const comp = fixture.componentInstance;
      comp.CurrentUser = { ID: USER_ID } as UserInfo;
      comp.ConversationId = CONV_ID;
      comp.Conversation = makeConversation({ Name: 'Q4 Analysis' });
      comp.IsLoadingConversation = false;
      comp.messages = [makeDetail('m1', null, 'AI', JUAN_ID)];

      fixture.detectChanges();

      const el = fixture.nativeElement as HTMLElement;
      expect(el.querySelector('[data-testid="primary-thread-header-badge"]')).toBeNull();
      expect(el.querySelector('.with-chip')).not.toBeNull();
    });

    it('keeps the new chat title in place until automatic naming and waits for a record before enabling actions', () => {
      setupChatAreaTestBed();
      const fixture = TestBed.createComponent(ConversationChatAreaComponent);
      const comp = fixture.componentInstance;
      const el: HTMLElement = fixture.nativeElement;
      comp.CurrentUser = { ID: USER_ID } as UserInfo;
      comp.IsNewConversation = true;
      comp.ShowSidebarToggle = false;
      comp.ShowExportButton = true;
      // Simulate counts retained by the view from its previous conversation.
      comp.ArtifactCountDisplay = 1;
      comp.MemberCount = 2;
      fixture.detectChanges();

      const title = el.querySelector('.chat-header .chat-title');
      expect(title?.textContent?.trim()).toBe('New Conversation');
      expect(el.querySelector('.chat-title-rename, .chat-actions button')).toBeNull();
      expect(comp.CanShareConversation).toBe(false);
      expect(comp.Conversation).toBeFalsy();

      fixture.componentRef.setInput('IsNewConversation', false);
      fixture.componentRef.setInput('ConversationId', CONV_ID);
      fixture.componentRef.setInput('Conversation', makeConversation({ Name: '' }));
      fixture.detectChanges();
      expect(el.querySelector('.chat-title')).toBe(title);
      expect(title?.textContent?.trim()).toBe('New Conversation');
      expect(el.querySelector('.chat-header-overflow-btn')).not.toBeNull();

      fixture.componentRef.setInput('Conversation', makeConversation({ Name: 'Workshop plans' }));
      fixture.detectChanges();
      expect(el.querySelector('.chat-title')).toBe(title);
      expect(title?.textContent?.trim()).toBe('Workshop plans');
    });

    it('offers direct compose only to a listening host with a collapsed sidebar and an existing chat', () => {
      setupChatAreaTestBed();
      const fixture = TestBed.createComponent(ConversationChatAreaComponent);
      const comp = fixture.componentInstance;
      const el: HTMLElement = fixture.nativeElement;
      comp.CurrentUser = { ID: USER_ID } as UserInfo;
      comp.ConversationId = CONV_ID;
      comp.Conversation = makeConversation();
      comp.messages = [makeDetail('m1', null)];
      comp.ShowSidebarToggle = true;
      const compose = () => el.querySelector<HTMLButtonElement>('.chat-navigation [aria-label="New conversation"]');
      fixture.detectChanges();
      expect(compose()).toBeNull();

      const start = vi.fn();
      const expand = vi.fn();
      comp.NewConversationRequested.subscribe(start);
      comp.SidebarToggleClicked.subscribe(expand);
      fixture.changeDetectorRef.markForCheck();
      fixture.detectChanges();
      compose()?.click();
      expect(start).toHaveBeenCalledOnce();
      expect(expand).not.toHaveBeenCalled();

      fixture.componentRef.setInput('ShowSidebarToggle', false);
      fixture.detectChanges();
      expect(compose()).toBeNull();
      fixture.componentRef.setInput('ShowSidebarToggle', true);
      fixture.componentRef.setInput('Conversation', null);
      fixture.componentRef.setInput('ConversationId', null);
      fixture.componentRef.setInput('IsNewConversation', true);
      fixture.detectChanges();
      expect(compose()).toBeNull();
      expect(el.querySelector('.sidebar-toggle-btn')).not.toBeNull();
    });

    it('does not render an empty pre-conversation header bar when no sidebar toggle or headerActions slot is set', () => {
      setupChatAreaTestBed();
      const fixture = TestBed.createComponent(ConversationChatAreaComponent);
      const comp = fixture.componentInstance;
      comp.ShowAgentModePicker = true;
      comp.DefaultAgentId = JUAN_ID;
      comp.Conversation = null;
      comp.ShowSidebarToggle = false;

      expect(comp.HasPreConversationHeader).toBe(false);
    });
  });

  describe('Smart progressive Filter button & collapsible filter bar', () => {
    it('hides Filter button and filter bar on a chat-only Primary thread', () => {
      setupChatAreaTestBed({ homeAgent: { AgentID: JUAN_ID, AgentName: 'Juan' }, isHomeForAgent: true });
      const fixture = TestBed.createComponent(ConversationChatAreaComponent);
      const comp = fixture.componentInstance;
      comp.CurrentUser = { ID: USER_ID } as UserInfo;
      comp.ConversationId = CONV_ID;
      comp.Conversation = makeConversation();
      comp.IsLoadingConversation = false;
      comp.messages = [
        makeDetail('m1', null, 'User'),
        makeDetail('m2', null, 'AI', JUAN_ID),
      ];

      fixture.detectChanges();

      const el = fixture.nativeElement as HTMLElement;
      expect(comp.HasMixedMessageSources).toBe(false);
      expect(comp.ShowThreadSourceFilterButton).toBe(false);
      expect(comp.ShowThreadSourceFilterBar).toBe(false);
      expect(el.querySelector('[data-testid="thread-source-filter-toggle-btn"]')).toBeNull();
      expect(el.querySelector('[data-testid="thread-source-filter-bar"]')).toBeNull();
    });

    it('hides Filter button on a proactive-only thread (no interactive chats)', () => {
      setupChatAreaTestBed({ homeAgent: { AgentID: JUAN_ID, AgentName: 'Juan' }, isHomeForAgent: true });
      const fixture = TestBed.createComponent(ConversationChatAreaComponent);
      const comp = fixture.componentInstance;
      comp.CurrentUser = { ID: USER_ID } as UserInfo;
      comp.ConversationId = CONV_ID;
      comp.Conversation = makeConversation();
      comp.IsLoadingConversation = false;
      comp.messages = [
        makeDetail('m1', BUILT_IN_CONVERSATION_DETAIL_SOURCE_TYPE_IDS.ROUTINE, 'AI', JUAN_ID),
        makeDetail('m2', BUILT_IN_CONVERSATION_DETAIL_SOURCE_TYPE_IDS.WAKE, 'AI', JUAN_ID),
      ];

      fixture.detectChanges();

      const el = fixture.nativeElement as HTMLElement;
      expect(comp.HasMixedMessageSources).toBe(false);
      expect(el.querySelector('[data-testid="thread-source-filter-toggle-btn"]')).toBeNull();
      expect(el.querySelector('[data-testid="thread-source-filter-bar"]')).toBeNull();
    });

    it('shows Filter button collapsed by default when BOTH chat and proactive turns exist, and toggles the inline filter bar', () => {
      setupChatAreaTestBed({ homeAgent: { AgentID: JUAN_ID, AgentName: 'Juan' }, isHomeForAgent: true });
      const fixture = TestBed.createComponent(ConversationChatAreaComponent);
      const comp = fixture.componentInstance;
      comp.CurrentUser = { ID: USER_ID } as UserInfo;
      comp.ConversationId = CONV_ID;
      comp.Conversation = makeConversation();
      comp.IsLoadingConversation = false;
      comp.messages = [
        makeDetail('m1', null, 'User'),
        makeDetail('m2', BUILT_IN_CONVERSATION_DETAIL_SOURCE_TYPE_IDS.ROUTINE, 'AI', JUAN_ID),
      ];

      fixture.detectChanges();

      const el = fixture.nativeElement as HTMLElement;
      const toggleBtn = el.querySelector('[data-testid="thread-source-filter-toggle-btn"]') as HTMLButtonElement;
      expect(toggleBtn).not.toBeNull();
      expect(toggleBtn.getAttribute('aria-expanded')).toBe('false');
      expect(el.querySelector('[data-testid="thread-source-filter-bar"]')).toBeNull();

      // Expand
      toggleBtn.click();
      fixture.detectChanges();
      expect(toggleBtn.getAttribute('aria-expanded')).toBe('true');
      expect(el.querySelector('[data-testid="thread-source-filter-bar"]')).not.toBeNull();

      // Collapse
      toggleBtn.click();
      fixture.detectChanges();
      expect(toggleBtn.getAttribute('aria-expanded')).toBe('false');
      expect(el.querySelector('[data-testid="thread-source-filter-bar"]')).toBeNull();
    });

    it('keeps Filter button visible when a non-all filter is active even if messages become single-source', () => {
      setupChatAreaTestBed();
      const fixture = TestBed.createComponent(ConversationChatAreaComponent);
      const comp = fixture.componentInstance;
      comp.CurrentUser = { ID: USER_ID } as UserInfo;
      comp.ConversationId = CONV_ID;
      comp.Conversation = makeConversation();
      comp.IsLoadingConversation = false;
      comp.messages = [makeDetail('m1', null, 'User')];
      comp.SetSourceFilterMode('chats');

      fixture.detectChanges();

      const el = fixture.nativeElement as HTMLElement;
      const toggleBtn = el.querySelector('[data-testid="thread-source-filter-toggle-btn"]') as HTMLButtonElement;
      expect(toggleBtn).not.toBeNull();
      expect(toggleBtn.classList.contains('has-active-filter')).toBe(true);
    });
  });

  describe('Header ⋯ overflow popover menu', () => {
    it('moves Export and Set as primary into the ⋯ overflow popover with ARIA menu semantics and Escape close', () => {
      const { setHomeConversation } = setupChatAreaTestBed({ homeAgent: null, isHomeForAgent: false });
      const fixture = TestBed.createComponent(ConversationChatAreaComponent);
      const comp = fixture.componentInstance;
      comp.CurrentUser = { ID: USER_ID } as UserInfo;
      comp.ConversationId = CONV_ID;
      comp.Conversation = makeConversation();
      comp.ShowExportButton = true;
      comp.IsLoadingConversation = false;

      fixture.detectChanges();

      const el = fixture.nativeElement as HTMLElement;
      const headerActions = el.querySelector('.chat-actions-buttons') as HTMLElement;
      // Neither Set as primary nor Export sits directly in the top bar
      expect(headerActions.querySelector('[data-testid="set-primary-conversation-btn"]')).toBeNull();
      expect(headerActions.querySelector('[data-testid="chat-header-export-menu-item"]')).toBeNull();

      const overflowBtn = headerActions.querySelector('[data-testid="chat-header-overflow-btn"]') as HTMLButtonElement;
      expect(overflowBtn).not.toBeNull();
      expect(overflowBtn.getAttribute('aria-haspopup')).toBe('menu');
      expect(overflowBtn.getAttribute('aria-expanded')).toBe('false');

      // Open overflow menu
      overflowBtn.click();
      fixture.detectChanges();

      expect(overflowBtn.getAttribute('aria-expanded')).toBe('true');
      const menu = document.body.querySelector('[data-testid="chat-header-overflow-menu"]') as HTMLElement;
      expect(menu).not.toBeNull();
      expect(menu.getAttribute('role')).toBe('menu');

      const setPrimaryItem = menu.querySelector('[data-testid="set-primary-conversation-btn"]') as HTMLButtonElement;
      const exportItem = menu.querySelector('[data-testid="chat-header-export-menu-item"]') as HTMLButtonElement;
      expect(setPrimaryItem).not.toBeNull();
      expect(exportItem).not.toBeNull();

      // Escape closes the menu
      comp.OnHeaderOverflowKeydown(new KeyboardEvent('keydown', { key: 'Escape' }));
      fixture.detectChanges();
      expect(comp.ShowHeaderOverflowMenu).toBe(false);
      expect(document.body.querySelector('[data-testid="chat-header-overflow-menu"]')).toBeNull();

      // Reopen and click Export
      overflowBtn.click();
      fixture.detectChanges();
      const exportItem2 = document.body.querySelector('[data-testid="chat-header-export-menu-item"]') as HTMLButtonElement;
      exportItem2.click();
      fixture.detectChanges();
      expect(comp.ShowHeaderOverflowMenu).toBe(false);
      expect(comp.ShowExportModal).toBe(true);

      // Reopen and click Set as primary
      overflowBtn.click();
      fixture.detectChanges();
      const setPrimaryItem2 = document.body.querySelector('[data-testid="set-primary-conversation-btn"]') as HTMLButtonElement;
      setPrimaryItem2.click();
      fixture.detectChanges();
      expect(comp.ShowHeaderOverflowMenu).toBe(false);
      expect(setHomeConversation).toHaveBeenCalledWith(JUAN_ID, CONV_ID);
    });

    it('renders ⋯ with Export when showExportButton is true and no other overflow items exist, and hides ⋯ when none exist', () => {
      setupChatAreaTestBed({ homeAgent: { AgentID: JUAN_ID, AgentName: 'Juan' }, isHomeForAgent: true });
      const fixture = TestBed.createComponent(ConversationChatAreaComponent);
      const comp = fixture.componentInstance;
      comp.CurrentUser = { ID: USER_ID } as UserInfo;
      comp.ConversationId = CONV_ID;
      comp.Conversation = makeConversation();
      comp.ShowExportButton = true;
      comp.IsLoadingConversation = false;

      fixture.detectChanges();

      const el = fixture.nativeElement as HTMLElement;
      expect(comp.CanMakeHomeConversationTarget).toBeNull();
      expect(comp.HasHeaderOverflowActions).toBe(true);
      expect(el.querySelector('[data-testid="chat-header-overflow-btn"]')).not.toBeNull();

      comp.ShowExportButton = false;
      fixture.changeDetectorRef.markForCheck();
      fixture.detectChanges();
      expect(comp.HasHeaderOverflowActions).toBe(false);
      expect(el.querySelector('[data-testid="chat-header-overflow-btn"]')).toBeNull();
    });
  });

  describe('Composer-docked pickers — ghost styling & upward CDK overlay placement', () => {
    it('renders ConversationModePickerComponent in ghost appearance with upward overlay positions', () => {
      vi.spyOn(AIEngineBase.Instance, 'Config').mockResolvedValue(undefined);
      vi.spyOn(AIEngineBase.Instance, 'GetAgentConfigurationPresets').mockReturnValue([
        { ID: 'p1', Name: 'Fast', DisplayName: 'Draft', IsDefault: false } as unknown as ReturnType<typeof AIEngineBase.Instance.GetAgentConfigurationPresets>[number],
        { ID: 'p2', Name: 'Standard', DisplayName: 'Standard', IsDefault: true } as unknown as ReturnType<typeof AIEngineBase.Instance.GetAgentConfigurationPresets>[number],
      ]);
      vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);

      TestBed.configureTestingModule({
        declarations: [ConversationModePickerComponent],
        imports: [CommonModule, OverlayModule],
      });

      const fixture = TestBed.createComponent(ConversationModePickerComponent);
      const comp = fixture.componentInstance;
      comp.Appearance = 'ghost';
      comp.Placement = 'above';
      comp.AgentID = JUAN_ID;
      fixture.detectChanges();

      expect(comp.OverlayPositions[0].originY).toBe('top');
      expect(comp.OverlayPositions[0].overlayY).toBe('bottom');
      expect(comp.OverlayPositions[0].offsetY).toBeLessThan(0);
    });

    it('switches presets when AgentID changes and hides the picker when the target agent has fewer than 2 active configs', async () => {
      const SINGLE_MODE_ID = '55555555-5555-4555-8555-555555555555';
      const ZERO_MODE_ID = '66666666-6666-4666-8666-666666666666';
      const sagePresets = [
        { ID: 'sage-fast', AgentID: SAGE_ID, Name: 'Fast', DisplayName: 'Draft', IsDefault: false },
        { ID: 'sage-std', AgentID: SAGE_ID, Name: 'Standard', DisplayName: 'Standard', IsDefault: true },
      ];
      const researchPresets = [
        { ID: 'res-fast', AgentID: RESEARCH_ID, Name: 'Fast', DisplayName: 'Quick', IsDefault: false },
        { ID: 'res-deep', AgentID: RESEARCH_ID, Name: 'Deep', DisplayName: 'Deep', IsDefault: true },
      ];
      const singlePreset = [
        { ID: 'single-only', AgentID: SINGLE_MODE_ID, Name: 'Default', DisplayName: 'Default', IsDefault: true },
      ];

      vi.spyOn(AIEngineBase.Instance, 'Config').mockResolvedValue(undefined);
      vi.spyOn(AIEngineBase.Instance, 'GetAgentConfigurationPresets').mockImplementation((agentId: string) => {
        if (agentId === SAGE_ID) return sagePresets as unknown as ReturnType<typeof AIEngineBase.Instance.GetAgentConfigurationPresets>;
        if (agentId === RESEARCH_ID) return researchPresets as unknown as ReturnType<typeof AIEngineBase.Instance.GetAgentConfigurationPresets>;
        if (agentId === SINGLE_MODE_ID) return singlePreset as unknown as ReturnType<typeof AIEngineBase.Instance.GetAgentConfigurationPresets>;
        return [];
      });
      vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);

      TestBed.configureTestingModule({
        declarations: [ConversationModePickerComponent],
        imports: [CommonModule, OverlayModule],
      });

      const fixture = TestBed.createComponent(ConversationModePickerComponent);
      const comp = fixture.componentInstance;
      const emitted: Array<string | null> = [];
      comp.PresetChanged.subscribe(id => emitted.push(id));

      // 1. Default agent (Sage, 2 presets) — picker is visible and selects Sage's default
      comp.AgentID = SAGE_ID;
      fixture.detectChanges();
      await Promise.resolve();
      fixture.detectChanges();
      const el = fixture.nativeElement as HTMLElement;
      expect(el.querySelector('.mj-cv-mode-picker')).not.toBeNull();
      expect(comp.CurrentLabel).toBe('Standard');
      expect(emitted.at(-1)).toBe('sage-std');

      // 2. Switch to Research (2 presets) — picker stays visible and swaps to Research's presets
      comp.AgentID = RESEARCH_ID;
      await Promise.resolve();
      fixture.detectChanges();
      expect(el.querySelector('.mj-cv-mode-picker')).not.toBeNull();
      expect(comp.CurrentLabel).toBe('Deep');
      expect(emitted.at(-1)).toBe('res-deep');

      // 3. Switch to single-config agent (1 preset) — picker hides, emits its single preset (never stale Sage/Research)
      comp.AgentID = SINGLE_MODE_ID;
      await Promise.resolve();
      fixture.detectChanges();
      expect(el.querySelector('.mj-cv-mode-picker')).toBeNull();
      expect(emitted.at(-1)).toBe('single-only');

      // 4. Switch to zero-config agent (0 presets) — picker stays hidden and emits null
      comp.AgentID = ZERO_MODE_ID;
      await Promise.resolve();
      fixture.detectChanges();
      expect(el.querySelector('.mj-cv-mode-picker')).toBeNull();
      expect(emitted.at(-1)).toBeNull();

      // 5. Revert back to Sage — picker reappears with Sage's preset
      comp.AgentID = SAGE_ID;
      await Promise.resolve();
      fixture.detectChanges();
      expect(el.querySelector('.mj-cv-mode-picker')).not.toBeNull();
      expect(comp.CurrentLabel).toBe('Standard');
      expect(emitted.at(-1)).toBe('sage-std');
    });

    it('renders ConversationAgentPickerComponent in ghost appearance with upward overlay positions', () => {
      vi.spyOn(AIEngineBase.Instance, 'Config').mockResolvedValue(undefined);
      vi.spyOn(AIEngineBase.Instance, 'ReadableAgents', 'get').mockReturnValue([
        { ID: JUAN_ID, Name: 'Juan', Status: 'Active', ParentID: null, InvocationMode: 'Top-Level' } as unknown as AIEngineBase['ReadableAgents'][number],
      ]);
      vi.spyOn(UserInfoEngine.Instance, 'Config').mockResolvedValue(undefined);
      vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);

      TestBed.configureTestingModule({
        declarations: [ConversationAgentPickerComponent],
        imports: [CommonModule, OverlayModule],
        providers: [
          { provide: MJNotificationService, useValue: { CreateSimpleNotification: vi.fn() } },
        ],
      });

      const fixture = TestBed.createComponent(ConversationAgentPickerComponent);
      const comp = fixture.componentInstance;
      comp.Appearance = 'ghost';
      comp.Placement = 'above';
      comp.Conversation = makeConversation();
      fixture.detectChanges();

      const el = fixture.nativeElement as HTMLElement;
      expect(el.querySelector('.mj-cv-agent-picker--ghost')).not.toBeNull();
      expect(comp.OverlayPositions[0].originY).toBe('top');
      expect(comp.OverlayPositions[0].overlayY).toBe('bottom');
      expect(comp.OverlayPositions[0].offsetY).toBeLessThan(0);
    });

    it('Scenario 6: MyEligibleAgents includes only user-owned personal instances and routes shared peers & L2 Optional templates to CatalogEligibleAgents', async () => {
      const ALICE_ID = 'aaaa0000-0000-4000-8000-000000000001';
      const BOB_ID = 'aaaa0000-0000-4000-8000-000000000002';
      const L1_ID = 'bbbb0000-0000-4000-8000-000000000001';
      const L2_OPT_ID = 'bbbb0000-0000-4000-8000-000000000002';
      const ALICE_L3_ID = 'bbbb0000-0000-4000-8000-000000000003';
      const BOB_SHARED_L3_ID = 'bbbb0000-0000-4000-8000-000000000004';

      vi.spyOn(AIEngineBase.Instance, 'Config').mockResolvedValue(undefined);
      vi.spyOn(AIEngineBase.Instance, 'ReadableAgents', 'get').mockReturnValue([
        { ID: L1_ID, Name: 'Core CoS', Status: 'Active', ParentID: null, BaseAgentID: null, InstantiationMode: 'Optional', InvocationMode: 'Top-Level' },
        { ID: L2_OPT_ID, Name: 'Org Optional Template', Status: 'Active', ParentID: null, BaseAgentID: L1_ID, OwnerUserID: ALICE_ID, InstantiationMode: 'Optional', InvocationMode: 'Top-Level' },
        { ID: ALICE_L3_ID, Name: 'Alice Pepper', Status: 'Active', ParentID: null, BaseAgentID: L2_OPT_ID, OwnerUserID: ALICE_ID, InstantiationMode: 'None', InvocationMode: 'Top-Level' },
        { ID: BOB_SHARED_L3_ID, Name: 'Bob Shared Agent', Status: 'Active', ParentID: null, BaseAgentID: L2_OPT_ID, OwnerUserID: BOB_ID, InstantiationMode: 'None', InvocationMode: 'Top-Level' },
      ] as unknown as AIEngineBase['ReadableAgents']);
      vi.spyOn(UserInfoEngine.Instance, 'Config').mockResolvedValue(undefined);
      vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);

      TestBed.configureTestingModule({
        declarations: [ConversationAgentPickerComponent],
        imports: [CommonModule, OverlayModule],
        providers: [
          { provide: MJNotificationService, useValue: { CreateSimpleNotification: vi.fn() } },
        ],
      });

      const fixture = TestBed.createComponent(ConversationAgentPickerComponent);
      const comp = fixture.componentInstance;
      comp.CurrentUser = { ID: ALICE_ID, Name: 'Alice' } as unknown as ConversationAgentPickerComponent['CurrentUser'];
      comp.Conversation = makeConversation();
      await comp.ngOnInit();
      fixture.detectChanges();

      expect(comp.MyEligibleAgents.map((a) => a.ID)).toEqual([ALICE_L3_ID]);
      expect(comp.CatalogEligibleAgents.map((a) => a.ID).sort()).toEqual(
        [L1_ID, L2_OPT_ID, BOB_SHARED_L3_ID].sort()
      );
    });
  });

  describe('MessageInputComponent — deduplicated Replying to banner & dynamic placeholder', () => {
    function makeMessageInputHarness(opts: {
      routeAgent: { ID: string; Name: string; IsConversationManager: boolean } | null;
      conversationDefaultAgentId?: string | null;
      defaultAgentId?: string | null;
      managerAgent?: { ID: string; Name: string } | null;
      emptyStateMode?: boolean;
      placeholder?: string;
    }): MessageInputComponent {
      const comp = Object.create(MessageInputComponent.prototype) as MessageInputComponent;
      const open = comp as unknown as Record<string, unknown>;
      open['_placeholder'] = 'Type a message... (Ctrl+Enter to send)';
      open['hasCustomPlaceholder'] = false;
      comp.EmptyStateMode = opts.emptyStateMode ?? false;
      comp.ConversationDefaultAgentId = opts.conversationDefaultAgentId ?? null;
      comp.DefaultAgentId = opts.defaultAgentId ?? null;
      comp.ConverationManagerAgent = (opts.managerAgent ?? { ID: SAGE_ID, Name: 'Sage' }) as unknown as MessageInputComponent['ConverationManagerAgent'];
      if (opts.placeholder !== undefined) {
        comp.Placeholder = opts.placeholder;
      }
      Object.defineProperty(comp, 'CurrentRouteAgent', {
        get: () => opts.routeAgent,
        configurable: true,
      });
      return comp;
    }

    it('hides Replying to banner when route matches primary/pinned agent (Juan) and defaults placeholder to Message Juan…', () => {
      const comp = makeMessageInputHarness({
        routeAgent: { ID: JUAN_ID, Name: 'Juan', IsConversationManager: false },
        conversationDefaultAgentId: JUAN_ID,
      });

      expect(comp.ShowReturnToSage).toBe(false);
      expect(comp.ShowComposerRouteBanner).toBe(false);
      expect(comp.EffectivePlaceholder).toBe('Message Juan…');
    });

    it('hides Replying to banner on default Sage conversation and defaults placeholder to Message Sage…', () => {
      const comp = makeMessageInputHarness({
        routeAgent: { ID: SAGE_ID, Name: 'Sage', IsConversationManager: true },
        conversationDefaultAgentId: null,
      });

      expect(comp.ShowReturnToSage).toBe(false);
      expect(comp.ShowComposerRouteBanner).toBe(false);
      expect(comp.EffectivePlaceholder).toBe('Message Sage…');
    });

    it('shows Replying to banner + Return to Sage on mid-thread specialist handoff in a Sage conversation', () => {
      const comp = makeMessageInputHarness({
        routeAgent: { ID: RESEARCH_ID, Name: 'Research Agent', IsConversationManager: false },
        conversationDefaultAgentId: null,
      });

      expect(comp.ShowReturnToSage).toBe(true);
      expect(comp.ShowComposerRouteBanner).toBe(true);
    });

    it('shows Replying to banner when routing diverges from pinned primary agent (e.g. @mention override)', () => {
      const comp = makeMessageInputHarness({
        routeAgent: { ID: RESEARCH_ID, Name: 'Research Agent', IsConversationManager: false },
        conversationDefaultAgentId: JUAN_ID,
      });

      expect(comp.ShowComposerRouteBanner).toBe(true);
    });

    it('shows Replying to banner when @Sage overrides a pinned Juan conversation', () => {
      const comp = makeMessageInputHarness({
        routeAgent: { ID: SAGE_ID, Name: 'Sage', IsConversationManager: true },
        conversationDefaultAgentId: JUAN_ID,
      });

      expect(comp.ShowReturnToSage).toBe(false);
      expect(comp.ShowComposerRouteBanner).toBe(true);
    });

    it('preserves explicit custom placeholders while defaulting to Message <AgentName>… for generic default', () => {
      const forkComp = makeMessageInputHarness({
        routeAgent: { ID: JUAN_ID, Name: 'Juan', IsConversationManager: false },
        conversationDefaultAgentId: JUAN_ID,
        placeholder: 'Message this fork',
      });
      expect(forkComp.EffectivePlaceholder).toBe('Message this fork');

      const genericComp = makeMessageInputHarness({
        routeAgent: { ID: JUAN_ID, Name: 'Juan', IsConversationManager: false },
        conversationDefaultAgentId: JUAN_ID,
        placeholder: 'Type a message... (Ctrl+Enter to send)',
      });
      expect(genericComp.EffectivePlaceholder).toBe('Message Juan…');
    });

    it('EffectiveModePickerTargetAgentId prioritizes explicit @Agent mention over ModePickerTargetAgentId and reverts when mention is removed', () => {
      const chips: Array<{ type: string; id: string; name: string }> = [];
      const markForCheck = vi.fn();
      const comp = Object.create(MessageInputComponent.prototype) as MessageInputComponent;
      const open = comp as unknown as Record<string, unknown>;
      open['InputBox'] = {
        getMentionChipsData: () => chips,
        getPlainTextWithJsonMentions: () => '',
      };
      open['cdr'] = { markForCheck };
      open['DraftStateChanged'] = new EventEmitter<string>();
      open['mentionedAgentId'] = undefined;
      comp.ModePickerTargetAgentId = SAGE_ID;
      comp.ConverationManagerAgent = { ID: SAGE_ID, Name: 'Sage' } as unknown as MessageInputComponent['ConverationManagerAgent'];

      // 1. No mention chip -> uses host ModePickerTargetAgentId (Sage / conversation owner)
      expect(comp.EffectiveModePickerTargetAgentId).toBe(SAGE_ID);

      // 2. Adding an explicit @Research mention chip overrides ModePickerTargetAgentId immediately
      chips.push({ type: 'agent', id: RESEARCH_ID, name: 'Research' });
      comp.OnComposerValueChanged('@Research ');
      expect(markForCheck).toHaveBeenCalled();
      expect(comp.EffectiveModePickerTargetAgentId).toBe(RESEARCH_ID);

      // 3. Replacing the chip with @Juan switches target to Juan
      chips.length = 0;
      chips.push({ type: 'agent', id: JUAN_ID, name: 'Juan' });
      comp.OnComposerValueChanged('@Juan ');
      expect(comp.EffectiveModePickerTargetAgentId).toBe(JUAN_ID);

      // 4. Removing the mention chip reverts back to ModePickerTargetAgentId (Sage)
      chips.length = 0;
      comp.OnComposerValueChanged('');
      expect(comp.EffectiveModePickerTargetAgentId).toBe(SAGE_ID);
    });
  });
});

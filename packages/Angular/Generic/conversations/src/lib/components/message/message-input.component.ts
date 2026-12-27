import { Component, Input, Output, EventEmitter, ViewChild, OnInit, OnDestroy, OnChanges, SimpleChanges, AfterViewInit, ChangeDetectorRef, inject } from '@angular/core';
import { ConnectedPosition } from '@angular/cdk/overlay';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { UserInfo, Metadata, LogStatusEx } from '@memberjunction/core';
import { MJConversationEntity, MJConversationDetailEntity, ConversationEngine, UserInfoEngine } from '@memberjunction/core-entities';
import { MJAIAgentEntityExtended, MJAIAgentRunEntityExtended, AppContextSnapshot } from "@memberjunction/ai-core-plus";
import { DialogService } from '../../services/dialog.service';
import { ToastService } from '../../services/toast.service';
import { ConversationAgentService, type SubAgentThreading } from '../../services/conversation-agent.service';
import { BeforeAgentTurnEventArgs, AfterAgentTurnEventArgs } from '../../events/chat-events';
import type { AgentReplyMode, AgentTurnHandler, AgentTurnRequest, AgentTurnResult, AgentTurnTarget } from '../../models/agent-turn.model';
import { IsAddressedToHuman, ResolveAgentTurn, FindContinuityAgentMessage, type AgentTurnCandidates, type AgentTurnRules } from '../../utils/agent-turn-routing';
import { ExpectedAgentID, type ChatSendProgress } from './send-progress';
import { AgentAccentVar } from './agent-handoff-card.component';
import {
  ApplyRoutingDecision,
  ArtifactVersionForTurn,
  RunRoutingDecision,
  ShouldRunRoutingDecision
} from '../../utils/decision-routing';
import {
  BuildRecentTurns,
  BuildRoutingArtifactVersions,
  CanAskRoutingDecision,
  CollectRoutingParticipants,
  IsAgentAllowed,
  type RoutingArtifactVersion,
  type RoutingCatalogAgent,
  type RoutingDecisionInput,
  type RoutingDecisionOutcome,
  type RoutingParticipant
} from '@memberjunction/ai-core-plus';
import type { MentionPerson } from '@memberjunction/conversations-runtime';
import { DataCacheService } from '../../services/data-cache.service';
import { ActiveTasksService, type ActiveTask } from '../../services/active-tasks.service';
import { ConversationStreamingService, MessageProgressUpdate, MessageProgressMetadata } from '../../services/conversation-streaming.service';
import { GraphQLDataProvider, GraphQLAIClient, type AgentReplyAcknowledgement } from '@memberjunction/graphql-dataprovider';
import { GenerateAndApplyConversationName } from '../../services/conversation-naming';
import { AIEngineBase, ResolveConversationAgentPreset } from '@memberjunction/ai-engine-base';
import { ExecuteAgentResult, AgentExecutionProgressCallback, AgentResponseForm, ActionableCommand, AutomaticCommand, agentFailureDisposition, agentFailureMessage, ContinuationAnnouncementText, type EdgePreDiscoveryHint } from '@memberjunction/ai-core-plus';
import { EdgeAgentPreDiscoveryService } from '../../services/edge-ai/edge-agent-pre-discovery.service';
import { PendingAttachment, SendSlotMode } from '@memberjunction/ng-composer';
import { AiComposerComponent } from '../composer/ai-composer.component';
import { MentionAutocompleteService } from '../../services/mention-autocomplete.service';
import { MentionParserService } from '../../services/mention-parser.service';
import { ConversationAttachmentService } from '../../services/conversation-attachment.service';
import { Mention, MentionParseResult } from '../../models/conversation-state.model';
import { PlanModePreference } from '../../utils/plan-mode-preference';
import { LazyArtifactInfo } from '../../models/lazy-artifact-info';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { ConversationBridgeService } from '../../services/conversation-bridge.service';
import { RealtimeSessionService } from '../../services/realtime-session.service';
import { RealtimeAgentPick } from '../realtime/realtime-agent-picker.component';
import { ConversationCallStartOptions } from '../realtime/capture/realtime-capture-channel';
import {
  BuildRealtimeConfigOverridesJson,
  FilterRealtimeCoAgents,
  LoadCoAgentPairings,
  PairingsAllowTarget
} from '../../services/realtime-pairing';
import { Subscription } from 'rxjs';
import { IndexByUUID, NormalizeUUID, UUIDSet, UUIDsEqual, CleanAndParseJSON } from '@memberjunction/global';
import { InjectFrameZone } from '../../util/frame-zone';

// Unique across cached composers for this page, independent of the eventual entity ID.
let nextSendAttempt = 0;

type SendSource = 'initial' | 'composer' | 'legacy' | 'programmatic' | 'retry' | 'resend';
type ReportRouting = (stage: 'routing' | 'preparing' | 'settled', agentId?: string) => void;

/** Streamed-delta render cadence where no animation frame will come (hidden tab, no rAF). */
const STREAMED_FRAME_FALLBACK_MS = 50;

@Component({
  standalone: false,
  selector: 'mj-message-input',
  templateUrl: './message-input.component.html',
  styleUrl: './message-input.component.css'
})
export class MessageInputComponent extends BaseAngularComponent implements OnInit, OnDestroy, OnChanges, AfterViewInit  {
  // Default artifact type ID for JSON (when agent doesn't specify DefaultArtifactTypeID)
  private readonly JSON_ARTIFACT_TYPE_ID = 'ae674c7e-ea0d-49ea-89e4-0649f5eb20d4';

  @Input() ConversationId!: string;

  /** @deprecated Use {@link ConversationId}. */
  @Input() set conversationId(value: string) {
    this.ConversationId = value;
  }
  /** @deprecated Use {@link ConversationId}. */
  get conversationId(): string {
    return this.ConversationId;
  }
  @Input() ConversationName?: string | null;

  /** @deprecated Use {@link ConversationName}. */
  @Input() set conversationName(value: string | null | undefined) {
    this.ConversationName = value;
  }
  /** @deprecated Use {@link ConversationName}. */
  get conversationName(): string | null | undefined {
    return this.ConversationName;
  } // For task tracking display
  @Input() CurrentUser!: UserInfo;

  /** @deprecated Use {@link CurrentUser}. */
  @Input() set currentUser(value: UserInfo) {
    this.CurrentUser = value;
  }
  /** @deprecated Use {@link CurrentUser}. */
  get currentUser(): UserInfo {
    return this.CurrentUser;
  }
  @Input() Disabled: boolean = false;

  /** @deprecated Use {@link Disabled}. */
  @Input() set disabled(value: boolean) {
    this.Disabled = value;
  }
  /** @deprecated Use {@link Disabled}. */
  get disabled(): boolean {
    return this.Disabled;
  }
  /**
   * Blocks sending. Distinct from {@link Disabled}, which means the composer is busy.
   */
  @Input() ReadOnly = false;

  // ── The send slot as a stop control (pass-through to the composer; the chat area decides) ──
  /** What the send slot is doing; see `SendSlotMode` in `@memberjunction/ng-composer`. */
  @Input() SendSlotMode: SendSlotMode = 'send';
  /** How many things a stop would stop; above 1 the slot reads "Stop all". */
  @Input() StopCount: number = 0;
  /** Tooltip and accessible name of the slot in `stop` mode. */
  @Input() StopLabel: string = 'Stop';
  /** Status line shown bottom-left inside the composer while non-null. */
  @Input() StatusText: string | null = null;
  /** Elapsed time after the status text, kept out of the live region and dropped on narrow screens. */
  @Input() StatusElapsed: string | null = null;
  private static readonly defaultPlaceholder = 'Type a message... (Ctrl+Enter to send)';
  private _placeholder: string = MessageInputComponent.defaultPlaceholder;
  private hasCustomPlaceholder: boolean = false;

  @Input()
  set Placeholder(value: string) {
    const normalized = value ?? '';
    this._placeholder = normalized;
    this.hasCustomPlaceholder =
      normalized.trim().length > 0 &&
      normalized !== MessageInputComponent.defaultPlaceholder;
  }
  get Placeholder(): string {
    return this._placeholder;
  }

  /**
   * Placeholder rendered by `<mj-ai-composer>`: respects any explicit custom
   * `Placeholder` input, and otherwise defaults cleanly to `Message <AgentName>…`
   * when a target agent is known.
   */
  public get EffectivePlaceholder(): string {
    if (this.hasCustomPlaceholder) {
      return this._placeholder;
    }
    const agentName = this.CurrentRouteAgent?.Name?.trim();
    if (agentName) {
      return `Message ${agentName}…`;
    }
    return this._placeholder || MessageInputComponent.defaultPlaceholder;
  }

  /** @deprecated Use {@link Placeholder}. */
  @Input() set placeholder(value: string) {
    this.Placeholder = value;
  }
  /** @deprecated Use {@link Placeholder}. */
  get placeholder(): string {
    return this.Placeholder;
  }
  @Input() ParentMessageId?: string;

  /** @deprecated Use {@link ParentMessageId}. */
  @Input() set parentMessageId(value: string | undefined) {
    this.ParentMessageId = value;
  }
  /** @deprecated Use {@link ParentMessageId}. */
  get parentMessageId(): string | undefined {
    return this.ParentMessageId;
  } // Optional: for replying in threads
  @Input() EnableAttachments: boolean = true;

  /** @deprecated Use {@link EnableAttachments}. */
  @Input() set enableAttachments(value: boolean) {
    this.EnableAttachments = value;
  }
  /** @deprecated Use {@link EnableAttachments}. */
  get enableAttachments(): boolean {
    return this.EnableAttachments;
  } // Whether to show attachment button (based on agent modality support)
  @Input() EnableMentions: boolean = true;

  /** @deprecated Use {@link EnableMentions}. */
  @Input() set enableMentions(value: boolean) {
    this.EnableMentions = value;
  }
  /** @deprecated Use {@link EnableMentions}. */
  get enableMentions(): boolean {
    return this.EnableMentions;
  } // Whether to enable @-mention autocomplete (agents/users). Hosts addressing a single fixed agent (e.g. Form Builder cockpit) typically set false.
  // Per-type caps under enableMentions (all default true) — forwarded to the AI composer's
  // EnableAgentMentions/EnableEntityMentions/EnableSkillCommands. Let a host keep '/' skill
  // commands while dropping '@' agent mentions (which would override a pinned default agent).
  @Input() EnableAgentMentions: boolean = true;

  /** @deprecated Use {@link EnableAgentMentions}. */
  @Input() set enableAgentMentions(value: boolean) {
    this.EnableAgentMentions = value;
  }
  /** @deprecated Use {@link EnableAgentMentions}. */
  get enableAgentMentions(): boolean {
    return this.EnableAgentMentions;
  }
  @Input() EnableEntityMentions: boolean = true;

  /** @deprecated Use {@link EnableEntityMentions}. */
  @Input() set enableEntityMentions(value: boolean) {
    this.EnableEntityMentions = value;
  }
  /** @deprecated Use {@link EnableEntityMentions}. */
  get enableEntityMentions(): boolean {
    return this.EnableEntityMentions;
  }
  @Input() EnableSkillCommands: boolean = true;

  /** @deprecated Use {@link EnableSkillCommands}. */
  @Input() set enableSkillCommands(value: boolean) {
    this.EnableSkillCommands = value;
  }
  /** @deprecated Use {@link EnableSkillCommands}. */
  get enableSkillCommands(): boolean {
    return this.EnableSkillCommands;
  }
  @Input() EnablePlanMode: boolean = true;

  /** @deprecated Use {@link EnablePlanMode}. */
  @Input() set enablePlanMode(value: boolean) {
    this.EnablePlanMode = value;
  }
  /** @deprecated Use {@link EnablePlanMode}. */
  get enablePlanMode(): boolean {
    return this.EnablePlanMode;
  } // Whether the composer shows the Plan Mode toggle. Hosts that don't expose plan-mode workflows set false.
  /** A transient host can remove its composer while the shared voice session continues. */
  @Input() PreserveRealtimeSessionOnDestroy = false;

  @Input() EnableRealtime: boolean = true;

  /** @deprecated Use {@link EnableRealtime}. */
  @Input() set enableRealtime(value: boolean) {
    this.EnableRealtime = value;
  }
  /** @deprecated Use {@link EnableRealtime}. */
  get enableRealtime(): boolean {
    return this.EnableRealtime;
  } // Whether the composer shows the realtime voice-call launcher/options. Hosts without a voice experience set false.
  @Input() MaxAttachments: number = 10;

  /** @deprecated Use {@link MaxAttachments}. */
  @Input() set maxAttachments(value: number) {
    this.MaxAttachments = value;
  }
  /** @deprecated Use {@link MaxAttachments}. */
  get maxAttachments(): number {
    return this.MaxAttachments;
  } // Maximum number of attachments per message
  @Input() MaxAttachmentSizeBytes: number = 20 * 1024 * 1024;

  /** @deprecated Use {@link MaxAttachmentSizeBytes}. */
  @Input() set maxAttachmentSizeBytes(value: number) {
    this.MaxAttachmentSizeBytes = value;
  }
  /** @deprecated Use {@link MaxAttachmentSizeBytes}. */
  get maxAttachmentSizeBytes(): number {
    return this.MaxAttachmentSizeBytes;
  } // Maximum size per attachment (20MB default)
  @Input() AcceptedFileTypes: string = 'image/*';

  /** @deprecated Use {@link AcceptedFileTypes}. */
  @Input() set acceptedFileTypes(value: string) {
    this.AcceptedFileTypes = value;
  }
  /** @deprecated Use {@link AcceptedFileTypes}. */
  get acceptedFileTypes(): string {
    return this.AcceptedFileTypes;
  } // Accepted MIME types pattern
  @Input() ArtifactsByDetailId?: Map<string, LazyArtifactInfo[]>;

  /** @deprecated Use {@link ArtifactsByDetailId}. */
  @Input() set artifactsByDetailId(value: Map<string, LazyArtifactInfo[]> | undefined) {
    this.ArtifactsByDetailId = value;
  }
  /** @deprecated Use {@link ArtifactsByDetailId}. */
  get artifactsByDetailId(): Map<string, LazyArtifactInfo[]> | undefined {
    return this.ArtifactsByDetailId;
  } // Pre-loaded artifact data for performance
  @Input() SystemArtifactsByDetailId?: Map<string, LazyArtifactInfo[]>;

  /** @deprecated Use {@link SystemArtifactsByDetailId}. */
  @Input() set systemArtifactsByDetailId(value: Map<string, LazyArtifactInfo[]> | undefined) {
    this.SystemArtifactsByDetailId = value;
  }
  /** @deprecated Use {@link SystemArtifactsByDetailId}. */
  get systemArtifactsByDetailId(): Map<string, LazyArtifactInfo[]> | undefined {
    return this.SystemArtifactsByDetailId;
  } // Pre-loaded system artifact data (Visibility='System Only')
  @Input() AgentRunsByDetailId?: Map<string, MJAIAgentRunEntityExtended>;

  /** @deprecated Use {@link AgentRunsByDetailId}. */
  @Input() set agentRunsByDetailId(value: Map<string, MJAIAgentRunEntityExtended> | undefined) {
    this.AgentRunsByDetailId = value;
  }
  /** @deprecated Use {@link AgentRunsByDetailId}. */
  get agentRunsByDetailId(): Map<string, MJAIAgentRunEntityExtended> | undefined {
    return this.AgentRunsByDetailId;
  } // Pre-loaded agent run data for performance
  @Input() EmptyStateMode: boolean = false;

  /** @deprecated Use {@link EmptyStateMode}. */
  @Input() set emptyStateMode(value: boolean) {
    this.EmptyStateMode = value;
  }
  /** @deprecated Use {@link EmptyStateMode}. */
  get emptyStateMode(): boolean {
    return this.EmptyStateMode;
  } // When true, emits emptyStateSubmit instead of creating messages directly
  @Input() AppContext: Record<string, unknown> | null = null;

  /** @deprecated Use {@link AppContext}. */
  @Input() set appContext(value: Record<string, unknown> | null) {
    this.AppContext = value;
  }
  /** @deprecated Use {@link AppContext}. */
  get appContext(): Record<string, unknown> | null {
    return this.AppContext;
  } // Application context for AI agent awareness

  /**
   * Plan Mode toggle state — sticky PER CONVERSATION, OFF by default (no behavior change unless
   * the user turns it on). When on, the user's next message(s) in THIS conversation request Plan
   * Mode: the routed root agent must present a plan for approval before executing Actions/
   * Sub-Agents. The toggle is always shown and the server enforces the `AIAgent.SupportsPlanMode`
   * capability — a plan-mode request to an agent that doesn't support it simply no-ops the gate
   * (see resolvePlanModeGate), so we don't need to resolve "the current agent" client-side.
   *
   * IMPORTANT: this is a GETTER over {@link PlanModePreference} (UserInfoEngine-backed), NOT a
   * local field. The composer is mounted in multiple places at once (empty-state, chat-area,
   * thread panel) — a local boolean per instance goes stale the moment another instance toggles.
   * On the new-conversation composer (no conversationId yet) the value lives in a pending bucket
   * that transfers to the real conversation on its first message. Approving a plan turns the
   * conversation's flag OFF automatically (see message-item's plan-decision handling).
   */
  public get PlanModeEnabled(): boolean {
    return PlanModePreference.IsEnabled(this.ConversationId);
  }

  /**
   * Skill IDs the user requested via `/skill-name` mentions in the message being routed. Collected
   * once per send from the composer's mention chips and forwarded to every agent-invocation path so
   * whichever agent handles the message receives them as `RequestedSkillIDs`. The server intersects
   * them with the agent's accepted skills AND the user's Run permission before any activate, so a
   * skill the user can't run (or the agent doesn't accept) is silently dropped. Reset each send.
   */
  private _pendingRequestedSkillIDs: string[] = [];

  /**
   * Collects the skill IDs from `/skill` mention chips currently in the composer. Called at the
   * start of routing so the value is stable for the whole message dispatch.
   */
  private collectRequestedSkillIDs(): string[] {
    const chipData = this.InputBox?.getMentionChipsData() || [];
    return chipData.filter(chip => chip.type === 'skill').map(chip => chip.id);
  }

  /**
   * Optional default agent ID for the conversation. When set, the FIRST
   * message routes directly to this agent — skipping Sage's default
   * delegation — provided the user did not @mention a different agent
   * and there is no prior agent in the conversation history. After the
   * first message, the existing "last non-Sage agent" continuity rule
   * keeps subsequent messages on the same agent.
   *
   * Used by embedded chat surfaces (Form Builder cockpit, future
   * domain-specific chats) that have an obvious specialist agent for the
   * context and don't need Sage to route. Leave unset to preserve the
   * standard Sage-fronted UX of the main Chat app.
   */
  @Input() DefaultAgentId: string | null = null;

  /** @deprecated Use {@link DefaultAgentId}. */
  @Input() set defaultAgentId(value: string | null) {
    this.DefaultAgentId = value;
  }
  /** @deprecated Use {@link DefaultAgentId}. */
  get defaultAgentId(): string | null {
    return this.DefaultAgentId;
  }

  /**
   * Per-conversation pinned default agent — sourced from the loaded
   * `MJConversationEntity.DefaultAgentID`. When set, this agent is used in
   * preference to the embedder-supplied {@link defaultAgentId} so a user
   * who pins a conversation to e.g. Research Agent gets that routing even
   * inside an embedded surface whose embedder defaults to a different
   * specialist. Routing precedence:
   *   1. @mention
   *   2. continuity (last responder)
   *   3. **conversationDefaultAgentId** (this input — user's per-conversation pin)
   *   4. defaultAgentId (embedder-supplied)
   *   5. Sage fallback
   */
  @Input() ConversationDefaultAgentId: string | null = null;

  /** @deprecated Use {@link ConversationDefaultAgentId}. */
  @Input() set conversationDefaultAgentId(value: string | null) {
    this.ConversationDefaultAgentId = value;
  }
  /** @deprecated Use {@link ConversationDefaultAgentId}. */
  get conversationDefaultAgentId(): string | null {
    return this.ConversationDefaultAgentId;
  }

  /**
   * The `MJ: AI Agent Configurations.ID` selected via the composer's
   * mode picker (Draft / Standard / High). Applied to non-mention
   * routes AND to `@mention` turns that do not carry an explicit
   * per-chip preset, provided the selected preset belongs to the
   * target agent.
   *
   * Mentioned-route turns still prioritize a preset embedded directly
   * in the mention chip (e.g. `@Form Builder /high`) because that is
   * an explicit per-message intent. Continuity-route turns also honor
   * this input when the preset belongs to the continued agent.
   *
   * Picker writes are forward-only: changing the mode does NOT re-route
   * messages already in flight or already in history. Affects "what
   * happens next."
   */
  @Input() AgentConfigurationPresetId: string | null = null;

  /** Active conversation entity (bound for the composer-docked agent picker). */
  @Input() Conversation: MJConversationEntity | null = null;

  /** Whether to render the per-conversation agent picker in the composer bottom-left toolbar. */
  @Input() ShowAgentPicker: boolean = false;

  /** Whether to render the per-agent mode/preset picker in the composer bottom-left toolbar. */
  @Input() ShowAgentModePicker: boolean = false;

  /** Optional host-provided agent ID for the composer-docked mode picker (used when no explicit `@Agent` draft mention overrides it). */
  @Input() ModePickerTargetAgentId: string | null = null;

  /** Emitted when the user picks a new mode/configuration preset from the composer-docked mode picker. */
  @Output() AgentModePresetChanged = new EventEmitter<string | null>();

  /** Emitted after the composer-docked agent picker saves a new default agent on the conversation. */
  @Output() ConversationAgentChanged = new EventEmitter<string | null>();

  /** True when the composer bottom-left agent picker should render. */
  public get ShowComposerAgentPicker(): boolean {
    return Boolean(this.ShowAgentPicker && this.Conversation);
  }

  /**
   * Agent ID targeted by the composer-docked mode picker.
   * Priority:
   * 1. Explicit `@Agent` mention chip in the current composer draft,
   * 2. Host-provided {@link ModePickerTargetAgentId} (active conversation owner / pinned default / default agent),
   * 3. Composer's {@link PickerTargetAgentId} continuity/default fallback,
   * 4. `null`.
   */
  public get EffectiveModePickerTargetAgentId(): string | null {
    return this.getActiveMentionedAgentId()
      ?? this.ModePickerTargetAgentId
      ?? this.PickerTargetAgentId
      ?? null;
  }

  /** True when the composer bottom-left mode picker should render. */
  public get ShowComposerModePicker(): boolean {
    return Boolean(this.ShowAgentModePicker && this.EffectiveModePickerTargetAgentId && !this.ReadOnly);
  }

  /** @deprecated Use {@link AgentConfigurationPresetId}. */
  @Input() set agentConfigurationPresetId(value: string | null) {
    this.AgentConfigurationPresetId = value;
  }
  /** @deprecated Use {@link AgentConfigurationPresetId}. */
  get agentConfigurationPresetId(): string | null {
    return this.AgentConfigurationPresetId;
  }

  // Initial message to send automatically - using getter/setter for precise control
  private _initialMessage: string | null = null;
  private _initialAttachments: PendingAttachment[] | null = null;
  private _isComponentReady = false; // Track if component is ready to send
  /** Conversation this input has already auto-sent its pending first message for. */
  private _autoSentForConversationId: string | null = null;

  @Input()
  set InitialMessage(value: string | null) {
    // Handle case where an object with {text, attachments} is passed instead of just a string
    // This can happen if there's a type mismatch in the binding chain
    let actualValue = value;
    if (value && typeof value === 'object' && 'text' in value) {
      actualValue = (value as { text: string }).text;
    }

    const previousValue = this._initialMessage;
    this._initialMessage = actualValue;

    // If component is ready and we have a new non-null message, trigger send
    if (this._isComponentReady && actualValue && actualValue !== previousValue) {
      this.triggerInitialSend();
    }
  }
  get InitialMessage(): string | null {
    return this._initialMessage;
  }

  /** @deprecated Use {@link InitialMessage}. */
  get initialMessage(): string | null {
    return this.InitialMessage;
  }
  /** @deprecated Use {@link InitialMessage}. */
  @Input() set initialMessage(value: string | null) {
    this.InitialMessage = value;
  }

  @Input()
  set InitialAttachments(value: PendingAttachment[] | null) {
    this._initialAttachments = value;
    if (this._isComponentReady && value?.length) {
      this.triggerInitialSend();
    }
  }
  get InitialAttachments(): PendingAttachment[] | null {
    return this._initialAttachments;
  }

  /** @deprecated Use {@link InitialAttachments}. */
  get initialAttachments(): PendingAttachment[] | null {
    return this.InitialAttachments;
  }
  /** @deprecated Use {@link InitialAttachments}. */
  @Input() set initialAttachments(value: PendingAttachment[] | null) {
    this.InitialAttachments = value;
  }

  private _conversationHistory: MJConversationDetailEntity[] = [];
  @Input()
  public get ConversationHistory(): MJConversationDetailEntity[] {
    return this._conversationHistory;
  }
  public set ConversationHistory(value: MJConversationDetailEntity[]) {
    this._conversationHistory = value;
  }

  /** @deprecated Use {@link ConversationHistory}. */
  public get conversationHistory(): MJConversationDetailEntity[] {
    return this.ConversationHistory;
  }
  /** @deprecated Use {@link ConversationHistory}. */
  @Input() public set conversationHistory(value: MJConversationDetailEntity[]) {
    this.ConversationHistory = value;
  }

  // Message IDs that are in-progress and need streaming reconnection
  // Using getter/setter to react immediately when value changes (avoids timing issues with ngOnChanges)
  private _inProgressMessageIds?: string[];
  @Input()
  set InProgressMessageIds(value: string[] | undefined) {
    this._inProgressMessageIds = value;
    // React immediately when input changes (after component initialized)
    // This ensures callbacks are registered without relying on ngOnChanges timing
    if (this.streamingService && value && value.length > 0) {
      this.ReconnectInProgressMessages();
    } else if (this.streamingService) {
      // Empty/undefined — e.g. this input was backgrounded by a conversation swap
      // ([] is bound to non-active inputs). Drop any streaming callbacks so a hidden
      // input isn't left subscribed; reconnectInProgressMessages re-registers when it
      // becomes active again with a non-empty list.
      this.unregisterAllCallbacks();
    }
  }
  get InProgressMessageIds(): string[] | undefined {
    return this._inProgressMessageIds;
  }

  /** @deprecated Use {@link InProgressMessageIds}. */
  get inProgressMessageIds(): string[] | undefined {
    return this.InProgressMessageIds;
  }
  /** @deprecated Use {@link InProgressMessageIds}. */
  @Input() set inProgressMessageIds(value: string[] | undefined) {
    this.InProgressMessageIds = value;
  }

  /**
   * Application context for the current conversation. Threaded through from the
   * chat-area component for inclusion in the {@link beforeAgentTurn} event payload —
   * lets listeners reason about which app's chat surface is invoking the agent.
   * Optional; defaults to null for surfaces with no app context.
   */
  @Input() ApplicationId: string | null = null;

  /** @deprecated Use {@link ApplicationId}. */
  @Input() set applicationId(value: string | null) {
    this.ApplicationId = value;
  }
  /** @deprecated Use {@link ApplicationId}. */
  get applicationId(): string | null {
    return this.ApplicationId;
  }

  // ── Host rules for agent turns ──────────────────────────────────────────
  // All opt-in. Left at their defaults, every message is answered exactly as before.

  /**
   * When a message starts an agent turn. `'Always'` (the default) answers every message, as
   * before. `'MentionOnly'` answers only a message that tags an agent; any other message is
   * posted with no turn at all — no reply row, no placeholder, no turn events — which is what a
   * chat between several people needs.
   */
  @Input() AgentReplyMode: AgentReplyMode = 'Always';

  /**
   * The agents that may answer here. Narrows the composer's '@' list, every route (a tagged
   * agent, continuity, the pinned and host default agents, the conversation manager) and the
   * conversation manager's delegation, including each agent step of a workflow it plans. A tagged
   * agent outside the list is ignored. Null (the default) allows every agent the user can run;
   * an empty list allows none.
   */
  @Input() AllowedAgentIDs: readonly string[] | null = null;

  /**
   * The people the composer's '@' list offers, such as the chat's members. Null (the default)
   * offers only the current user, as before.
   */
  @Input() MentionPeople: readonly MentionPerson[] | null = null;

  /**
   * The first moment of the conversation an agent turn may read. The server loads the agent's
   * history from there and uses no summary of earlier messages; the run's own reads of the
   * conversation (history tools, attached artifacts, the previous output it continues from)
   * start there too, and so does the continuity route, which considers only replies written at
   * or after it. Sent to the server only when set, so leaving it null keeps working against an
   * MJAPI that predates it (one that predates it rejects a turn that sets it, rather than
   * reading past the floor). Null (the default) reads the whole conversation.
   */
  @Input() AgentHistoryFrom: Date | null = null;

  /**
   * The fork new messages from this composer go to; null (the default) is Main. The agent turn of a
   * message, and the agent-history reads it makes, use the message's branch.
   */
  @Input() TargetBranchID: string | null = null;

  /**
   * When set, called once at the start of each send to get the branch of the new user row; undefined
   * stops the send and nothing is written. A host uses it to create a draft fork on its first send.
   */
  @Input() ResolveTargetBranch: (() => Promise<string | null | undefined>) | null = null;

  /**
   * Runs agent turns on the host's server instead of MJ's own path. The chat area still picks
   * the agent and fires {@link BeforeAgentTurn}; it then calls the handler once per turn, before
   * any reply row exists, and shows the rows the handler reports. Null (the default) runs turns
   * on MJ's path.
   */
  @Input() AgentTurnHandler: AgentTurnHandler | null = null;

  /**
   * Whether MJ names a new conversation from its first message. True (the default) keeps
   * today's behavior; a host that names its own chats turns it off.
   */
  @Input() AutoNameConversation: boolean = true;

  /**
   * Whether an unmentioned message asks one typed decision which agent in the conversation should
   * answer it, instead of always going back to the last agent that answered. The same call can
   * name the artifact version the message modifies. The answer replaces continuity only when it
   * is confident and arrives in time; an error, a slow or unsure answer keeps today's routing, and
   * a tagged message or a form response makes no call (see `decision-routing.ts`). On by default:
   * the routing calibration is fitted for a chat's mix, so the decision leaves the last agent only
   * when it is at least 70% likely the person moved on. False makes no call and keeps today's
   * routing.
   *
   * What goes to the model: each qualifying message sends these to the model behind the
   * `Calibrated Decision` prompt, which can be a different vendor from the agents' own: the first
   * 1,000 characters of the new message, the last 6 turns (150 characters each), each participant's
   * name, description and last reply, and the names of their artifact versions. Each call writes an
   * `MJ: AI Prompt Runs` row, even when the answer comes too late to be used.
   */
  @Input() EnableDecisionRouting: boolean = true;

  /**
   * Opt-in Stage 6C.1 client-side Edge AI Pre-Discovery (`bge-small-en-v1.5` Top-5 ->
   * `ms-marco-MiniLM-L-6-v2` in a lazy WASM Web Worker). When enabled (via this input or
   * the `'mj.ai.edgePreDiscovery.enabled'` User Setting), warms up non-blockingly after mount
   * and attaches an untrusted advisory `EdgePreDiscoveryHint` on opening conversation-manager
   * turns. Server remains guard of truth; cold/offline workers fail open with zero delay.
   */
  @Input() EnableEdgePreDiscovery: boolean = false;

  /** The send slot was clicked in `stop` mode; the chat area stops the run(s). */
  @Output() StopClicked = new EventEmitter<void>();
  /**
   * A host tracking sends across input teardown. Captured once per attempt.
   * Only a detached confirmation includes the detail, since live hosts receive MessageSent.
   */
  @Input() TrackSend?: (turn: ChatSendProgress, detachedDetail?: MJConversationDetailEntity) => void;

  /** Local progress for a new top-level message, separate from persisted transcript rows. */
  @Output() SendProgress = new EventEmitter<ChatSendProgress>();

  @Output() MessageSent = new EventEmitter<MJConversationDetailEntity>();

  /**
   * @deprecated Use {@link MessageSent}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (messageSent) keeps working. Must stay AFTER MessageSent: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() messageSent = this.MessageSent;
  /**
   * A streamed final-response delta was applied to an in-progress message: `Message` holds the
   * full reply so far. Informational, so no Before/After pair; coalesced to at most one emission
   * per animation frame; silent once the message has settled, because the completion path owns
   * the final render. Hosts refresh the bubble in place on this, while {@link MessageSent} keeps
   * announcing new and status-changed messages.
   */
  @Output() MessageStreamed = new EventEmitter<MJConversationDetailEntity>();
  @Output() AgentResponse = new EventEmitter<{message: MJConversationDetailEntity, agentResult: any}>();

  /**
   * @deprecated Use {@link AgentResponse}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (agentResponse) keeps working. Must stay AFTER AgentResponse: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() agentResponse = this.AgentResponse;

  /**
   * Cancelable — fired once per agent turn, on every route, after routing has picked the agent
   * and BEFORE any reply row exists. Listeners may set `event.Cancel = true` to stop the turn
   * (nothing more is written, and {@link AfterAgentTurn} does not fire) or set
   * `event.RedirectAgentId` to send it to another allowed agent. A message that starts no turn
   * fires nothing. Follows MJ's established Before/After cancelable event pattern.
   */
  @Output() BeforeAgentTurn = new EventEmitter<BeforeAgentTurnEventArgs>();

  /**
   * @deprecated Use {@link BeforeAgentTurn}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (beforeAgentTurn) keeps working. Must stay AFTER BeforeAgentTurn: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() beforeAgentTurn = this.BeforeAgentTurn;

  /**
   * Fired AFTER a successful agent turn, on every route. Carries the agent run id and the
   * full agent result. Not fired when {@link BeforeAgentTurn} was canceled, when the turn
   * failed, or when a host {@link AgentTurnHandler} reported no result.
   */
  @Output() AfterAgentTurn = new EventEmitter<AfterAgentTurnEventArgs>();

  /**
   * @deprecated Use {@link AfterAgentTurn}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (afterAgentTurn) keeps working. Must stay AFTER AfterAgentTurn: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() afterAgentTurn = this.AfterAgentTurn;
  // conversationId is carried on every agent-lifecycle event so the parent chat-area can drop
  // events emitted by a BACKGROUND conversation's (hidden, still-streaming) input after the user
  // has swapped conversations — preventing cross-conversation state/cache bleed. Sourced from the
  // ConversationDetail entity's ConversationID (the captured, immutable value), never this.conversationId.
  @Output() AgentRunDetected = new EventEmitter<{conversationId: string; conversationDetailId: string; agentRunId: string}>();

  /**
   * @deprecated Use {@link AgentRunDetected}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (agentRunDetected) keeps working. Must stay AFTER AgentRunDetected: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() agentRunDetected = this.AgentRunDetected;
  @Output() AgentRunUpdate = new EventEmitter<{conversationId: string; conversationDetailId: string; agentRun?: any, agentRunId?: string}>();

  /**
   * @deprecated Use {@link AgentRunUpdate}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (agentRunUpdate) keeps working. Must stay AFTER AgentRunUpdate: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() agentRunUpdate = this.AgentRunUpdate; // Emits when agent run data updates during progress
  @Output() MessageComplete = new EventEmitter<{conversationId: string; conversationDetailId: string; agentId?: string}>();

  /**
   * @deprecated Use {@link MessageComplete}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (messageComplete) keeps working. Must stay AFTER MessageComplete: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() messageComplete = this.MessageComplete; // Emits when message completes (success or error)
  @Output() ArtifactCreated = new EventEmitter<{conversationId: string; artifactId: string; versionId: string; versionNumber: number; conversationDetailId: string; name: string}>();

  /**
   * @deprecated Use {@link ArtifactCreated}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (artifactCreated) keeps working. Must stay AFTER ArtifactCreated: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() artifactCreated = this.ArtifactCreated;
  @Output() ConversationRenamed = new EventEmitter<{conversationId: string; name: string; description: string}>();

  /**
   * @deprecated Use {@link ConversationRenamed}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (conversationRenamed) keeps working. Must stay AFTER ConversationRenamed: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() conversationRenamed = this.ConversationRenamed;
  @Output() IntentCheckStarted = new EventEmitter<{conversationId: string}>();

  /**
   * @deprecated Use {@link IntentCheckStarted}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (intentCheckStarted) keeps working. Must stay AFTER IntentCheckStarted: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() intentCheckStarted = this.IntentCheckStarted; // Emits when intent checking starts
  @Output() IntentCheckCompleted = new EventEmitter<{conversationId: string}>();

  /**
   * @deprecated Use {@link IntentCheckCompleted}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (intentCheckCompleted) keeps working. Must stay AFTER IntentCheckCompleted: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() intentCheckCompleted = this.IntentCheckCompleted; // Emits when intent checking completes (carries conversationId so the parent can drop a background conversation's completion after a swap — symmetric with intentCheckStarted)
  @Output() InitialMessageAutoSendStarted = new EventEmitter<{conversationId: string}>();

  /**
   * @deprecated Use {@link InitialMessageAutoSendStarted}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (initialMessageAutoSendStarted) keeps working. Must stay AFTER InitialMessageAutoSendStarted: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() initialMessageAutoSendStarted = this.InitialMessageAutoSendStarted; // Emitted when this input latches the pending first message for auto-send
  @Output() InitialMessageAutoSendFailed = new EventEmitter<{conversationId: string}>();

  /**
   * @deprecated Use {@link InitialMessageAutoSendFailed}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (initialMessageAutoSendFailed) keeps working. Must stay AFTER InitialMessageAutoSendFailed: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() initialMessageAutoSendFailed = this.InitialMessageAutoSendFailed; // Emitted when a latched pending first message fails before messageSent
  @Output() EmptyStateSubmit = new EventEmitter<{text: string; attachments: PendingAttachment[]}>();

  /**
   * @deprecated Use {@link EmptyStateSubmit}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (emptyStateSubmit) keeps working. Must stay AFTER EmptyStateSubmit: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() emptyStateSubmit = this.EmptyStateSubmit; // Emitted when in emptyStateMode
  @Output() UploadStateChanged = new EventEmitter<{isUploading: boolean; message: string}>();

  /**
   * @deprecated Use {@link UploadStateChanged}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (uploadStateChanged) keeps working. Must stay AFTER UploadStateChanged: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() uploadStateChanged = this.UploadStateChanged; // Emits when attachment upload state changes

  @ViewChild('inputBox') InputBox!: AiComposerComponent;

  /** @deprecated Use {@link InputBox}. */
  get inputBox(): AiComposerComponent {
    return this.InputBox;
  }
  /** @deprecated Use {@link InputBox}. */
  set inputBox(value: AiComposerComponent) {
    this.InputBox = value;
  }

  private _messageText: string = '';
  /**
   * The composer's text. An accessor pair rather than a plain field because every write reaches the
   * editor through `[value]` -> `ngModel.writeValue`, which rebuilds or empties the chip DOM WITHOUT
   * emitting `valueChange` — so a write is exactly the event {@link mentionedAgentId} has to hear
   * about, and the setter is the one place that cannot be bypassed.
   *
   * Bypassing it is not hypothetical: `clearSentDraft` and the empty-state submit clear the
   * text without touching the editor, and `conversation-chat-area` assigns `messageText` on this
   * component from the outside (three call sites). Invalidating at the individual call sites instead
   * would leave every future one to remember.
   *
   * Read is a plain field read; there is no two-way `ngModel` on this property (the template binds
   * `[value]="messageText"` one-way), so the pair is transparent to callers.
   */
  public get MessageText(): string {
    return this._messageText;
  }
  public set MessageText(value: string) {
    this._messageText = value;
    this.mentionedAgentId = undefined;
    this.cdr?.markForCheck();
  }

  /** @deprecated Use {@link MessageText}. */
  public get messageText(): string {
    return this.MessageText;
  }
  /** @deprecated Use {@link MessageText}. */
  public set messageText(value: string) {
    this.MessageText = value;
  }

  /**
   * Prefills the composer with draft text WITHOUT sending (unlike pendingMessage,
   * which auto-sends) and focuses the input — e.g. the omnibar's '@agent' flow
   * lands in chat with '@AgentName ' staged so the user just types their ask.
   */
  /**
   * Draft text to stage in the composer when this input mounts (NOT sent — unlike
   * pendingMessage). Applied once per distinct value, view-readiness-proof: if the
   * view isn't up yet, ngAfterViewInit applies it. Emits initialDraftApplied so the
   * host can clear its pending state.
   */
  @Input()
  set InitialDraft(value: string | null) {
    if (value && value !== this.appliedInitialDraft) {
      this.appliedInitialDraft = value;
      if (this.InputBox) {
        this.SetDraft(value, true);
        this.InitialDraftApplied.emit();
      } else {
        this.pendingInitialDraft = value;
      }
    }
  }
  get InitialDraft(): string | null {
    return this.appliedInitialDraft;
  }

  /** @deprecated Use {@link InitialDraft}. */
  get initialDraft(): string | null {
    return this.InitialDraft;
  }
  /** @deprecated Use {@link InitialDraft}. */
  @Input() set initialDraft(value: string | null) {
    this.InitialDraft = value;
  }
  private appliedInitialDraft: string | null = null;
  private pendingInitialDraft: string | null = null;

  @Output() InitialDraftApplied = new EventEmitter<void>();

  /**
   * @deprecated Use {@link InitialDraftApplied}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (initialDraftApplied) keeps working. Must stay AFTER InitialDraftApplied: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() initialDraftApplied = this.InitialDraftApplied;

  /**
   * Live draft-state signal: fires on every composer value change with the
   * SERIALIZED content (mention pills encoded via getPlainTextWithJsonMentions,
   * so hosts can persist drafts losslessly). Empty string = draft cleared.
   */
  @Output() DraftStateChanged = new EventEmitter<string>();

  /** The composer lost focus — hosts flush persisted drafts on this. */
  @Output() ComposerBlurred = new EventEmitter<void>();

  /** Handles the composer's value stream: keeps messageText in sync + emits draft state. */
  public OnComposerValueChanged(value: string): void {
    this.MessageText = value;
    this.DraftStateChanged.emit(this.GetSerializedDraft());
    this.cdr?.markForCheck();
  }

  /** Current composer content in the lossless serialized form ('' when empty). */
  public GetSerializedDraft(): string {
    const serialized = this.InputBox?.getPlainTextWithJsonMentions() ?? this.MessageText ?? '';
    return serialized.trim().length === 0 ? '' : serialized;
  }

  /**
   * Pre-addresses the composer to an agent as a RESOLVED mention pill (+ trailing
   * space, caret after, focused) — identical to the user typing '@agent' and picking
   * it from the dropdown. Resolves the agent through MentionAutocompleteService so
   * the chip carries the agent's real id/icon/presets; falls back to a plain-text
   * '@Name ' draft when the agent can't be resolved (e.g. name mismatch).
   *
   * @returns false while the composer view isn't mounted yet — callers may retry.
   */
  public async InsertAgentMention(agentName: string, focus: boolean = true, clearExisting: boolean = true): Promise<boolean> {
    if (!this.InputBox) {
      LogStatusEx({ message: `[Omnibar→Chat] InsertAgentMention('${agentName}'): input box not mounted yet — caller will retry`, verboseOnly: true });
      return false;
    }
    if (clearExisting) {
      // Pre-addressing REPLACES any un-sent draft (tagging agent B after agent A
      // must not stack pills).
      this.InputBox.mentionEditor?.clear();
      this.MessageText = '';
    }
    try {
      if (!this.mentionAutocomplete.IsInitialized && this.CurrentUser) {
        LogStatusEx({ message: `[Omnibar→Chat] InsertAgentMention('${agentName}'): initializing mention autocomplete…`, verboseOnly: true });
        await this.mentionAutocomplete.initialize(this.CurrentUser);
      }
      const wanted = agentName.trim().toLowerCase();
      const suggestion = this.mentionAutocomplete
        .getSuggestions(agentName, false, '@')
        .find(s => s.type === 'agent' && s.name.trim().toLowerCase() === wanted);
      if (suggestion) {
        const inserted = this.InputBox.InsertMention(suggestion, focus);
        LogStatusEx({ message: `[Omnibar→Chat] InsertAgentMention('${agentName}'): resolved to pill (id=${suggestion.id}) — insert ${inserted ? 'OK' : 'FAILED (editor view not ready)'}`, verboseOnly: true });
        if (inserted) {
          this.mentionedAgentId = suggestion.id;
          this.cdr?.markForCheck();
          if (focus) {
            this.scheduleFocusReassert(agentName);
          }
          return true;
        }
        return false; // editor view not mounted — caller retries
      }
      console.warn(`[Omnibar→Chat] InsertAgentMention('${agentName}'): agent NOT found in autocomplete (initialized=${this.mentionAutocomplete.IsInitialized}) — falling back to plain text`);
    } catch (e) {
      console.warn(`[Omnibar→Chat] InsertAgentMention('${agentName}'): resolution error — falling back to plain text`, e);
    }
    const mention = agentName.includes(' ') ? `@"${agentName}" ` : `@${agentName} `;
    this.SetDraft(mention, focus);
    return true;
  }

  /**
   * The insert happens mid-tab-mount; late-arriving chat UI (lists, empty-state
   * autofocus, tab chrome) can steal focus AFTER we set it. Re-assert at settle
   * points — only when focus genuinely left the editor, so we never fight the user.
   */
  private scheduleFocusReassert(context: string): void {
    for (const delay of [300, 900, 1800]) {
      setTimeout(() => {
        const editor = this.InputBox?.mentionEditor;
        if (editor && !editor.HasFocus) {
          const ok = editor.FocusCaretAtEnd();
          LogStatusEx({ message: `[Omnibar→Chat] focus re-assert (+${delay}ms) for '${context}': ${ok ? 'refocused' : 'editor gone'}`, verboseOnly: true });
        }
      }, delay);
    }
  }

  public SetDraft(text: string, focus: boolean = true): void {
    this.MessageText = text;
    if (focus) {
      // The composer mounts/binds on the next tick after messageText flows down.
      setTimeout(() => this.InputBox?.focus(), 50);
    }
  }

  /**
   * Puts the text of a send that did not go out back into the composer. Text the composer holds
   * already stays first, and the returned text follows it on a new line.
   */
  private restoreUnsentDraft(text: string, attachments: PendingAttachment[]): void {
    const current = this.GetSerializedDraft();
    const restored = [current, text].filter(Boolean).join('\n');
    this.SetDraft(restored);
    if (attachments.length) {
      const files = new Map([...this.pendingAttachments, ...attachments].map(file => [file.id, file]));
      const editor = this.InputBox?.MentionEditor;
      if (editor) {
        editor.PendingAttachments = [...files.values()];
        editor.AttachmentsChanged.emit([...files.values()]);
      }
    }
    this.DraftStateChanged?.emit(restored);
  }

  public IsSending: boolean = false;
  private sendsInFlight = 0;

  /** @deprecated Use {@link IsSending}. */
  public get isSending(): boolean {
    return this.IsSending;
  }
  /** @deprecated Use {@link IsSending}. */
  public set isSending(value: boolean) {
    this.IsSending = value;
  }
  public IsProcessing: boolean = false;

  /** @deprecated Use {@link IsProcessing}. */
  public get isProcessing(): boolean {
    return this.IsProcessing;
  }
  /** @deprecated Use {@link IsProcessing}. */
  public set isProcessing(value: boolean) {
    this.IsProcessing = value;
  } // True when waiting for agent/naming response
  public ProcessingMessage: string = 'AI is responding...';

  /** @deprecated Use {@link ProcessingMessage}. */
  public get processingMessage(): string {
    return this.ProcessingMessage;
  }
  /** @deprecated Use {@link ProcessingMessage}. */
  public set processingMessage(value: string) {
    this.ProcessingMessage = value;
  } // Message shown during processing
  public IsUploadingAttachments: boolean = false;

  /** @deprecated Use {@link IsUploadingAttachments}. */
  public get isUploadingAttachments(): boolean {
    return this.IsUploadingAttachments;
  }
  /** @deprecated Use {@link IsUploadingAttachments}. */
  public set isUploadingAttachments(value: boolean) {
    this.IsUploadingAttachments = value;
  } // True when uploading attachments to server
  public UploadingMessage: string = 'Uploading attachments...';

  /** @deprecated Use {@link UploadingMessage}. */
  public get uploadingMessage(): string {
    return this.UploadingMessage;
  }
  /** @deprecated Use {@link UploadingMessage}. */
  public set uploadingMessage(value: string) {
    this.UploadingMessage = value;
  } // Message shown during upload
  public ConverationManagerAgent: MJAIAgentEntityExtended | null = null;

  /** @deprecated Use {@link ConverationManagerAgent}. */
  public get converationManagerAgent(): MJAIAgentEntityExtended | null {
    return this.ConverationManagerAgent;
  }
  /** @deprecated Use {@link ConverationManagerAgent}. */
  public set converationManagerAgent(value: MJAIAgentEntityExtended | null) {
    this.ConverationManagerAgent = value;
  }

  // Track completion timestamps to prevent race conditions with late progress updates
  private completionTimestamps = new Map<string, number>();
  private readonly ngZone = InjectFrameZone();
  // Track registered streaming callbacks for cleanup
  private registeredCallbacks = new Map<string, (progress: MessageProgressUpdate) => Promise<void>>();
  // After a post-ACK disconnect, keep observing ConversationDetail.Status until
  // the *server* writes Complete/Error (MaxTimePerRun terminates the run).
  // Back off 5s → 15s → 60s so we bound polling cost, not invent a client
  // verdict. Do not paint Error here — that would unregister the streaming
  // callback and make a later server Complete sticky-wrong until reload.
  private static readonly IN_FLIGHT_WATCH_BACKOFF_MS = [5_000, 15_000, 60_000] as const;
  private inFlightWatches = new Map<string, ReturnType<typeof setTimeout>>();

  // Track pending attachments from the input box
  private pendingAttachments: PendingAttachment[] = [];

  private engine = ConversationEngine.Instance;
  // Shared AI mention/suggestion engine (BaseSingleton — same instance the composer plugins use)
  private mentionAutocomplete = MentionAutocompleteService.Instance;
  private readonly cdr = inject(ChangeDetectorRef, { optional: true });

  constructor(
    private dialogService: DialogService,
    private toastService: ToastService,
    private agentService: ConversationAgentService,
    private dataCache: DataCacheService,
    private activeTasks: ActiveTasksService,
    private streamingService: ConversationStreamingService,
    private mentionParser: MentionParserService,
    private attachmentService: ConversationAttachmentService,
    private bridge: ConversationBridgeService,
    private realtimeSession: RealtimeSessionService
  ) {
  super();}

  // ── Voice session (Realtime Co-Agent) ───────────────────────────────
  /** True while a live voice session is active — drives the overlay + mic state. */
  public VoiceActive: boolean = false;
  /** True when THIS composer instance initiated the currently-open realtime call. */
  private startedRealtimeSession: boolean = false;

  /**
   * True when this composer owns active work or unsent attachments that would be
   * disrupted or lost if the parent chat area unmounted this hidden instance.
   */
  public get HasActiveWork(): boolean {
    return Boolean(
      this.IsSending ||
      this.IsProcessing ||
      this.IsUploadingAttachments ||
      (this.registeredCallbacks?.size ?? 0) > 0 ||
      (this.inFlightWatches?.size ?? 0) > 0 ||
      (this.pendingAttachments?.length ?? 0) > 0 ||
      (this.ConversationId && this.realtimeSession?.IsActiveFor?.(this.ConversationId))
    );
  }

  /** @deprecated Use {@link VoiceActive}. */
  public get voiceActive(): boolean {
    return this.VoiceActive;
  }
  /** @deprecated Use {@link VoiceActive}. */
  public set voiceActive(value: boolean) {
    this.VoiceActive = value;
  }
  private realtimeActiveSub?: Subscription;
  private edgeWarmUpTimer: ReturnType<typeof setTimeout> | null = null;

  async ngOnInit() {
    // Bind provider-aware services to this component's provider.
    const p = this.ProviderToUse;
    this.agentService.Provider = p;
    this.dataCache.Provider = p;
    this.activeTasks.Provider = p;
    this.attachmentService.Provider = p;
    this.realtimeSession.Provider = p;

    // Reflect the live voice-session Active flag into a local field for the template.
    this.realtimeActiveSub = this.realtimeSession.Active$.subscribe(active => {
      this.VoiceActive = active;
      if (!active) {
        this.startedRealtimeSession = false;
      }
    });

    this.ConverationManagerAgent = await this.agentService.getConversationManagerAgent();

    // Warm UserInfoEngine so the PlanModeEnabled getter has the cached settings available
    // (no-op when already loaded; failure just leaves the toggle at its default OFF).
    PlanModePreference.Warm();

    // Initialize mention autocomplete (needed for parsing mentions in messages)
    await this.mentionAutocomplete.initialize(this.CurrentUser);

    // Reconnect to any in-progress messages for streaming updates (via global streaming service)
    this.ReconnectInProgressMessages();

    // Non-blocking post-mount warm-up for opt-in Stage 6C.1 Edge AI pre-discovery
    this.scheduleEdgePreDiscoveryWarmUp();
  }

  ngOnChanges(changes: SimpleChanges) {
    // When conversation changes, focus the input
    if (changes['conversationId'] && !changes['conversationId'].firstChange) {
      this.focusInput();
    }
    // Note: initialMessage/initialAttachments handled by setters, inProgressMessageIds handled by setter
  }

  ngAfterViewInit() {
    if (this.pendingInitialDraft) {
      const draft = this.pendingInitialDraft;
      this.pendingInitialDraft = null;
      // next tick — the composer's own view finishes mounting first
      setTimeout(() => {
        this.SetDraft(draft, true);
        this.InitialDraftApplied.emit();
      }, 50);
    }
    // Focus input on initial load
    this.focusInput();

    // Mark component as ready
    this._isComponentReady = true;

    // If there's an initial message to send (from empty state), send it automatically
    if (this._initialMessage || (this._initialAttachments && this._initialAttachments.length > 0)) {
      this.triggerInitialSend();
    }
  }

  /**
   * Triggers sending of initial message and attachments.
   * Called from setter or ngAfterViewInit when conditions are met.
   */
  private triggerInitialSend(): void {
    if (this.ReadOnly) {
      return;
    }
    const message = this._initialMessage;
    const attachments = this._initialAttachments;
    const hasContent = !!message || !!(attachments && attachments.length > 0);

    if (!hasContent || !this.ConversationId || UUIDsEqual(this._autoSentForConversationId, this.ConversationId)) {
      return;
    }
    const conversationId = this.ConversationId;
    this._autoSentForConversationId = conversationId;

    // Defer past input binding so text and attachments arrive together, without
    // an extra timer or copying the first message into the live draft.
    void Promise.resolve().then(async () => {
      if (!UUIDsEqual(conversationId, this.ConversationId) || !this._isComponentReady) {
        return;
      }
      const files = this._initialAttachments ?? attachments ?? [];
      const text = this._initialMessage ?? message ?? '';
      this.InitialMessageAutoSendStarted.emit({ conversationId });
      const sent = await this.sendUserMessage(text, [...files], 'initial');
      if (!sent) {
        if (UUIDsEqual(this._autoSentForConversationId, conversationId)) {
          this._autoSentForConversationId = null;
        }
        this.InitialMessageAutoSendFailed.emit({ conversationId });
      }
    });
  }

  ngOnDestroy() {
    this._isComponentReady = false;
    if (this.edgeWarmUpTimer !== null) {
      clearTimeout(this.edgeWarmUpTimer);
      this.edgeWarmUpTimer = null;
    }
    // Unregister all streaming callbacks
    this.unregisterAllCallbacks();
    this.clearInFlightWatches();
    this.realtimeActiveSub?.unsubscribe();
    // Only end a live voice session if THIS composer owns it — cached hidden composers
    // for older conversations are unmounted on LRU eviction and must not hang up a
    // minimized call running on another conversation (or one minted from the empty state).
    const ownsActiveCall = this.ConversationId
      ? Boolean(this.realtimeSession?.IsActiveFor?.(this.ConversationId))
      : Boolean(
          this.startedRealtimeSession &&
          this.realtimeSession?.IsActive &&
          !this.realtimeSession.SessionCreatedConversationId
        );
    if (ownsActiveCall && !this.PreserveRealtimeSessionOnDestroy) {
      void this.realtimeSession.EndRealtimeSession();
    }
  }

  /**
   * Resolve the agent the voice session should front for THIS conversation.
   * Mirrors the routing precedence used for text turns ({@link routeMessage}):
   *   1. last non-Sage agent (continuity)
   *   2. per-conversation pinned default
   *   3. embedder-supplied default
   *   4. Sage fallback
   * skipping any agent outside {@link AllowedAgentIDs}. {@link AgentReplyMode} does not apply:
   * starting a call is itself a choice to talk to an agent. Returns null when Sage failed to
   * load, or when the host allows none of these agents.
   */
  public ResolveCurrentAgentId(): string | null {
    const target = ResolveAgentTurn(
      this.agentTurnCandidates([]),
      { ReplyMode: 'Always', AllowedAgentIDs: this.AllowedAgentIDs },
      () => true
    );
    return target?.AgentId ?? null;
  }

  /** @deprecated Use {@link ResolveCurrentAgentId}. */
  public resolveCurrentAgentId(): string | null {
    return this.ResolveCurrentAgentId();
  }

  /**
   * Returns the agent ID of the first explicit `@Agent` mention chip in the composer draft,
   * or `null` if none is present. Lazily recomputes from `InputBox.getMentionChipsData()`
   * whenever {@link mentionedAgentId} has been invalidated (`undefined`).
   */
  private getActiveMentionedAgentId(): string | null {
    if (this.mentionedAgentId === undefined) {
      if (!this.InputBox) {
        return null;
      }
      const chips = this.InputBox.getMentionChipsData() || [];
      this.mentionedAgentId = chips.find(chip => chip.type === 'agent')?.id ?? null;
    }
    return this.mentionedAgentId;
  }

  /**
   * The agent the '/' skill picker should narrow to. Mirrors routing's priority: an explicit
   * `@agent` chip already in the draft wins (routeMessage's Priority 1), else the agent the message
   * would otherwise go to ({@link resolveCurrentAgentId}). Bound to `mj-ai-composer`'s
   * `TargetAgentId`; null = unknown, no narrowing.
   */
  public get PickerTargetAgentId(): string | null {
    return this.getActiveMentionedAgentId() ?? this.ResolveCurrentAgentId();
  }

  /** @deprecated Use {@link PickerTargetAgentId}. */
  public get pickerTargetAgentId(): string | null {
    return this.PickerTargetAgentId;
  }

  private _cachedRouteAgentKey?: string;
  private _cachedRouteAgent: { ID: string; Name: string; IsConversationManager: boolean } | null = null;
  private _inThreadAgentIdsKey = '';
  private _inThreadAgentIds: string[] = [];

  /**
   * Distinct agent IDs participating in the current conversation thread (conversation's pinned
   * `DefaultAgentID` plus any message `AgentID`s), memoized for Smart `@Mention` ranking.
   */
  public get InThreadAgentIDs(): readonly string[] {
    const history = this.ConversationHistory ?? [];
    const lastId = history.length > 0 ? (history[history.length - 1]?.ID ?? '') : '';
    const key = `${history.length}|${lastId}|${this.ConversationDefaultAgentId ?? ''}`;
    if (key === this._inThreadAgentIdsKey) {
      return this._inThreadAgentIds;
    }
    const seen = new Set<string>();
    const ids: string[] = [];
    if (this.ConversationDefaultAgentId) {
      seen.add(this.ConversationDefaultAgentId.toLowerCase());
      ids.push(this.ConversationDefaultAgentId);
    }
    for (const msg of history) {
      if (msg.AgentID) {
        const lower = msg.AgentID.toLowerCase();
        if (!seen.has(lower)) {
          seen.add(lower);
          ids.push(msg.AgentID);
        }
      }
    }
    this._inThreadAgentIdsKey = key;
    this._inThreadAgentIds = ids;
    return ids;
  }

  /**
   * Agent that will receive the next turn based on an explicit `@agent` draft chip
   * or continuity / default routing ({@link PickerTargetAgentId}).
   * Memoized by message count and routing inputs so template evaluation does not
   * scan `ConversationHistory` on every change-detection cycle.
   */
  public get CurrentRouteAgent(): { ID: string; Name: string; IsConversationManager: boolean } | null {
    const activeMentionedAgentId = this.getActiveMentionedAgentId();
    const history = this.ConversationHistory ?? [];
    const lastRow = history.length > 0 ? history[history.length - 1] : null;
    const manager = this.ConverationManagerAgent;
    const floorMs = this.AgentHistoryFrom ? new Date(this.AgentHistoryFrom).getTime() : '';
    const allowedKey = this.AllowedAgentIDs ? this.AllowedAgentIDs.join(',') : '';
    const cacheKey = `${history.length}|${lastRow?.ID ?? ''}|${lastRow?.AgentID ?? ''}|${activeMentionedAgentId ?? ''}|${this.ConversationDefaultAgentId ?? ''}|${this.DefaultAgentId ?? ''}|${manager?.ID ?? ''}|${floorMs}|${allowedKey}`;
    if (this._cachedRouteAgentKey === cacheKey) {
      return this._cachedRouteAgent ?? null;
    }

    const targetId = this.PickerTargetAgentId;
    let resolved: { ID: string; Name: string; IsConversationManager: boolean } | null = null;
    if (!targetId) {
      if (manager?.ID) {
        resolved = { ID: manager.ID, Name: manager.Name || 'Assistant', IsConversationManager: true };
      }
    } else if (manager?.ID && UUIDsEqual(targetId, manager.ID)) {
      resolved = { ID: manager.ID, Name: manager.Name || 'Assistant', IsConversationManager: true };
    } else {
      const found = AIEngineBase.Instance.ReadableAgents?.find(a => UUIDsEqual(a.ID, targetId));
      if (found) {
        resolved = { ID: found.ID, Name: found.Name || 'Agent', IsConversationManager: false };
      } else {
        const chips = this.InputBox?.getMentionChipsData() || [];
        const chipMatch = chips.find(c => c.type === 'agent' && UUIDsEqual(c.id, targetId));
        if (chipMatch) {
          resolved = { ID: targetId, Name: chipMatch.name || 'Agent', IsConversationManager: false };
        } else {
          const lastReply = this.findLastNonSageReply();
          if (lastReply?.AgentID && UUIDsEqual(lastReply.AgentID, targetId)) {
            resolved = { ID: targetId, Name: lastReply.Agent || 'Agent', IsConversationManager: false };
          } else {
            resolved = { ID: targetId, Name: 'Agent', IsConversationManager: false };
          }
        }
      }
    }
    this._cachedRouteAgentKey = cacheKey;
    this._cachedRouteAgent = resolved;
    return resolved;
  }

  public get CurrentRouteAgentName(): string {
    return this.CurrentRouteAgent?.Name || this.ConverationManagerAgent?.Name || 'Assistant';
  }

  public get CurrentRouteAccentVar(): string {
    return AgentAccentVar(this.CurrentRouteAgent?.ID);
  }

  public get ShowReturnToSage(): boolean {
    const route = this.CurrentRouteAgent;
    if (this.EmptyStateMode || !route || route.IsConversationManager || !this.ConverationManagerAgent) {
      return false;
    }
    const pinnedDefaultId = this.ConversationDefaultAgentId ?? this.DefaultAgentId;
    if (pinnedDefaultId && UUIDsEqual(route.ID, pinnedDefaultId)) {
      return false;
    }
    return true;
  }

  /**
   * True when the `• Replying to <Agent>` strip above the composer should render.
   * Hidden whenever the active route matches the conversation's default/primary agent
   * (avoiding redundant identity chrome); shown only when routing diverges via a
   * mid-thread handoff, explicit `@mention` override, or active `ShowReturnToSage`.
   */
  public get ShowComposerRouteBanner(): boolean {
    if (this.EmptyStateMode || !this.CurrentRouteAgent) {
      return false;
    }
    const baselineDefaultId =
      this.ConversationDefaultAgentId ??
      this.DefaultAgentId ??
      this.ConverationManagerAgent?.ID ??
      null;
    const divergesFromDefault =
      baselineDefaultId != null && !UUIDsEqual(this.CurrentRouteAgent.ID, baselineDefaultId);
    return divergesFromDefault || this.ShowReturnToSage;
  }

  /**
   * Inserts a `@Sage` mention chip into the composer (preserving any typed draft text)
   * and focuses the editor so the next turn routes back to the conversation manager.
   */
  public async ReturnToSage(): Promise<boolean> {
    const manager = this.ConverationManagerAgent;
    if (!manager) {
      return false;
    }
    const name = manager.Name || 'Assistant';
    if (this.InputBox) {
      const inserted = this.InputBox.InsertMention(
        {
          id: manager.ID,
          type: 'agent',
          name,
          displayName: name,
          icon: manager.IconClass || undefined,
          imageUrl: manager.LogoURL || undefined,
        },
        true
      );
      if (inserted) {
        this.mentionedAgentId = manager.ID;
        this.cdr?.markForCheck();
        return true;
      }
    }
    const prefix = name.includes(' ') ? `@"${name}" ` : `@${name} `;
    const existing = this.MessageText ?? '';
    this.SetDraft(`${prefix}${existing}`, true);
    this.mentionedAgentId = manager.ID;
    this.cdr?.markForCheck();
    return true;
  }

  /**
   * Handles explicit selection from the composer bottom-left agent picker pill.
   * Forwards `ConversationAgentChanged` and, when the thread is currently routed to a
   * different agent (e.g. via mid-thread continuity after `@Demo Loop Agent`), inserts
   * an `@<PickedAgent>` mention so the user can smoothly switch back to the picked agent.
   */
  public OnComposerAgentPicked(agentId: string | null): void {
    this.ConversationAgentChanged.emit(agentId);
    if (!agentId) {
      this._cachedRouteAgentKey = undefined;
      this.cdr?.markForCheck();
      return;
    }
    const currentRoute = this.CurrentRouteAgent;
    if (currentRoute && UUIDsEqual(currentRoute.ID, agentId)) {
      return;
    }
    const picked = AIEngineBase.Instance.ReadableAgents?.find((a) => UUIDsEqual(a.ID, agentId));
    if (!picked) {
      return;
    }
    const name = picked.Name || 'Agent';
    if (this.InputBox) {
      const inserted = this.InputBox.InsertMention(
        {
          id: picked.ID,
          type: 'agent',
          name,
          displayName: name,
          icon: picked.IconClass || undefined,
          imageUrl: picked.LogoURL || undefined,
        },
        true
      );
      if (inserted) {
        this.mentionedAgentId = picked.ID;
        this._cachedRouteAgentKey = undefined;
        this.cdr?.markForCheck();
        return;
      }
    }
    this.mentionedAgentId = picked.ID;
    this._cachedRouteAgentKey = undefined;
    this.cdr?.markForCheck();
  }

  /**
   * Memo for the first `@agent` chip in the draft, so the template-bound
   * {@link pickerTargetAgentId} does not walk the editor DOM on every change-detection cycle.
   *
   * `undefined` = dirty, recompute on next read; `null` = computed, no `@agent` chip present.
   * The two are NOT interchangeable — collapsing them to `null` is what makes a cleared or restored
   * draft read as "no chip" forever.
   *
   * Invalidated from {@link messageText}'s setter, which is the only choke point every chip change
   * passes through. Chips reach the editor by two kinds of path and only one announces itself:
   *
   *   - user editing (autocomplete insert, backspace-delete, `InsertMention`) and `clear()` all end
   *     in the editor's `onInput()`, which emits `valueChange` -> {@link OnComposerValueChanged},
   *     which assigns `messageText`;
   *   - a programmatic write — a restored draft (`[initialDraft]` -> {@link SetDraft}), a post-send
   *     reset, or a host assigning `messageText` directly — goes `[value]` ->
   *     `ngModel.writeValue` -> `setEditorContent`, which rebuilds the chips with `appendChild` (or
   *     empties the editor) and never calls `onInput()`. No `valueChange`, so no hook fires.
   *
   * Invalidate-and-lazy rather than eager refresh, because an eager read in the setter would be too
   * early: `ngModel` writes the editor on a later change-detection pass, so the read would predate
   * the chips it wants. Marking dirty is timing-independent — the recompute happens on the next
   * read, by which point the editor holds the new content.
   *
   * The picker can be opened by the Skills button as well as by typing `/`, so "the next keystroke
   * would repair it" is not a defence: the button path takes whatever the memo holds.
   */
  private mentionedAgentId: string | null | undefined = undefined;

  /** True when the mic button should be enabled (have an agent + not disabled). */
  public get CanStartRealtime(): boolean {
    return !this.ReadOnly && !this.Disabled && !this.VoiceActive && !!this.ResolveCurrentAgentId();
  }

  /** @deprecated Use {@link CanStartRealtime}. */
  public get canStartRealtime(): boolean {
    return this.CanStartRealtime;
  }

  /**
   * Display name of the agent the voice session fronts. Resolved here (this component
   * owns the conversation's routing context) and passed to RealtimeSessionService at
   * session start so the chat-area-hosted overlay can read it from the service.
   */
  private resolveRealtimeAgentName(): string {
    const agentId = this.ResolveCurrentAgentId();
    if (agentId) {
      const match = this.mentionAutocomplete
        .getAvailableAgents()
        .find(a => UUIDsEqual(a.ID, agentId));
      if (match?.Name) {
        return match.Name;
      }
    }
    return this.ConverationManagerAgent?.Name ?? 'Assistant';
  }

  /** True while the "Start a voice call with…" agent picker popover is open. */
  public ShowRealtimeAgentPicker: boolean = false;

  /** @deprecated Use {@link ShowRealtimeAgentPicker}. */
  public get showRealtimeAgentPicker(): boolean {
    return this.ShowRealtimeAgentPicker;
  }
  /** @deprecated Use {@link ShowRealtimeAgentPicker}. */
  public set showRealtimeAgentPicker(value: boolean) {
    this.ShowRealtimeAgentPicker = value;
  }

  /**
   * CDK connected-overlay positions for the voice agent picker. Preferred: open UPWARD,
   * right edge aligned to the composer's right edge (matching the old absolute placement).
   * Fallback: open downward when there isn't room above. Because the popover renders in the
   * body-level CDK overlay container (with `cdkConnectedOverlayPush`), it escapes the chat
   * overlay's `overflow: hidden` border and can never clip at the top of a narrow overlay.
   */
  public readonly PickerOverlayPositions: ConnectedPosition[] = [
    { originX: 'end', originY: 'top', overlayX: 'end', overlayY: 'bottom', offsetY: -8 },
    { originX: 'end', originY: 'bottom', overlayX: 'end', overlayY: 'top', offsetY: 8 },
  ];

  /** @deprecated Use {@link PickerOverlayPositions}. */
  public get pickerOverlayPositions(): ConnectedPosition[] {
    return this.PickerOverlayPositions;
  }

  /**
   * `MJ: User Settings` key persisting the user's co-agent choice for realtime calls
   * (server-side, cross-device — never localStorage). Stored shape: `{"coAgentId":
   * string | null}` — `null` is an explicit "Auto" choice that overwrites an older pick.
   */
  private static readonly coAgentPrefKey = 'mj.realtimeVoice.coAgent.v1';

  /**
   * The persisted co-agent preference, loaded just before the picker opens (and read by
   * the instant-start path). `null` = no preference / explicit "Auto".
   */
  public VoicePickerDefaultCoAgentId: string | null = null;

  /** @deprecated Use {@link VoicePickerDefaultCoAgentId}. */
  public get voicePickerDefaultCoAgentId(): string | null {
    return this.VoicePickerDefaultCoAgentId;
  }
  /** @deprecated Use {@link VoicePickerDefaultCoAgentId}. */
  public set voicePickerDefaultCoAgentId(value: string | null) {
    this.VoicePickerDefaultCoAgentId = value;
  }

  /**
   * Agents the voice picker offers — the same cached set the @mention
   * autocomplete and {@link resolveRealtimeAgentName} use, narrowed to
   * {@link AllowedAgentIDs}, so the picker can never offer an agent the
   * conversation couldn't otherwise route to.
   */
  public get VoicePickerAgents(): MJAIAgentEntityExtended[] {
    const agents = this.mentionAutocomplete.getAvailableAgents();
    const allowed = this.AllowedAgentIDs;
    if (allowed == null) {
      return agents;
    }
    // Memoized on both inputs: the picker binds this getter, and a fresh array on every
    // change-detection pass would look like a new input each time.
    const memo = this.voicePickerAgentsMemo;
    if (memo && memo.Source === agents && memo.Allowed === allowed) {
      return memo.Result;
    }
    const result = agents.filter(agent => IsAgentAllowed(agent.ID, allowed));
    this.voicePickerAgentsMemo = { Source: agents, Allowed: allowed, Result: result };
    return result;
  }
  private voicePickerAgentsMemo: {
    Source: MJAIAgentEntityExtended[];
    Allowed: readonly string[];
    Result: MJAIAgentEntityExtended[];
  } | null = null;

  /** @deprecated Use {@link VoicePickerAgents}. */
  public get voicePickerAgents(): MJAIAgentEntityExtended[] {
    return this.VoicePickerAgents;
  }

  /**
   * The ACTIVE Realtime-type co-agent candidates — the same run-permission-filtered
   * cached set as {@link voicePickerAgents}, narrowed to the Realtime agent type. The
   * picker shows its co-agent selector only when more than one exists.
   */
  public get VoicePickerCoAgents(): MJAIAgentEntityExtended[] {
    return FilterRealtimeCoAgents(this.mentionAutocomplete.getAvailableAgents());
  }

  /** @deprecated Use {@link VoicePickerCoAgents}. */
  public get voicePickerCoAgents(): MJAIAgentEntityExtended[] {
    return this.VoicePickerCoAgents;
  }

  /** The agent the default resolution would call — preselected in the picker. */
  public get VoicePickerDefaultAgentId(): string | null {
    return this.ResolveCurrentAgentId();
  }

  /** @deprecated Use {@link VoicePickerDefaultAgentId}. */
  public get voicePickerDefaultAgentId(): string | null {
    return this.VoicePickerDefaultAgentId;
  }

  /**
   * Start a real-time voice session fronting the conversation's current agent.
   * Client-direct: the RealtimeSessionService mints an ephemeral token and connects
   * the browser straight to the realtime provider over WebRTC. The "call mode"
   * overlay itself is hosted by the conversation chat area (driven by Active$).
   *
   * NEW vs EXISTING conversation:
   * - When an agent has already participated (a prior non-Sage AI turn exists),
   *   start immediately with the resolved agent — zero added friction.
   * - When the conversation has NO prior agent participation (new / empty
   *   conversation), the resolution would silently fall through to a default
   *   the user never chose — so show a compact agent picker instead and start
   *   with whichever agent they pick.
   */
  public async OnStartRealtime(): Promise<void> {
    if (!this.CanStartRealtime) {
      return;
    }
    // New/empty conversation (no prior agent turn): let the user choose who
    // to call. Falls through to the immediate path if the agent cache is
    // empty (nothing to pick from — the resolved default is the only option).
    if (!this.findLastNonSageAgentId() && this.VoicePickerAgents.length > 0) {
      await this.openRealtimeAgentPicker();
      return;
    }
    const targetAgentId = this.ResolveCurrentAgentId();
    if (!targetAgentId) {
      this.toastService.error('No agent available for a voice session.');
      return;
    }
    const coAgentId = await this.resolveInstantCoAgentId(targetAgentId);
    await this.startRealtimeWithAgent(targetAgentId, this.resolveRealtimeAgentName(), null, coAgentId);
  }

  /** @deprecated Use {@link OnStartRealtime}. */
  public async onStartRealtime(): Promise<void> {
    return this.OnStartRealtime();
  }

  /**
   * Caret-next-to-the-phone click: open the agent/co-agent/model picker ON DEMAND, even
   * when the conversation already has agent history (where the plain phone click
   * instant-starts). The resolved agent is preselected, so "open → Start" matches the
   * instant path while keeping the co-agent (and, for authorized users, voice-model)
   * choice one click away. Falls through to the instant path when there is nothing to
   * pick from.
   */
  public async OnRealtimeOptions(): Promise<void> {
    if (!this.CanStartRealtime) {
      return;
    }
    if (this.VoicePickerAgents.length > 0) {
      await this.openRealtimeAgentPicker();
      return;
    }
    void this.OnStartRealtime();
  }

  /** @deprecated Use {@link OnRealtimeOptions}. */
  public async onRealtimeOptions(): Promise<void> {
    return this.OnRealtimeOptions();
  }

  /** Loads the persisted co-agent preference, then shows the picker (pref preselected). */
  private async openRealtimeAgentPicker(): Promise<void> {
    this.VoicePickerDefaultCoAgentId = await this.loadPersistedCoAgentId();
    this.ShowRealtimeAgentPicker = true;
  }

  /** User confirmed an agent (+ optional co-agent / voice model / voice and its avatar) in the voice picker — start the call. */
  public async OnRealtimeAgentPicked(pick: RealtimeAgentPick): Promise<void> {
    this.ShowRealtimeAgentPicker = false;
    this.persistCoAgentChoice(pick.CoAgentId);
    await this.startRealtimeWithAgent(
      pick.Agent.ID,
      pick.Agent.Name || this.resolveRealtimeAgentName(),
      pick.PreferredModelId,
      pick.CoAgentId,
      BuildRealtimeConfigOverridesJson(pick.PreferredModelId, pick.PreferredVoice, pick.PreferredAvatarId),
      pick.RecordingConsent
    );
  }

  /** @deprecated Use {@link OnRealtimeAgentPicked}. */
  public async onRealtimeAgentPicked(pick: RealtimeAgentPick): Promise<void> {
    return this.OnRealtimeAgentPicked(pick);
  }

  /**
   * Reads the persisted co-agent preference from `MJ: User Settings` (via
   * `UserInfoEngine`'s cached settings). Defensive: any failure or malformed payload
   * resolves to `null` (Auto — the server's co-agent resolution chain).
   */
  private async loadPersistedCoAgentId(): Promise<string | null> {
    try {
      await UserInfoEngine.Instance.Config();
      const raw = UserInfoEngine.Instance.GetSetting(MessageInputComponent.coAgentPrefKey);
      if (!raw) {
        return null;
      }
      const parsed = JSON.parse(raw) as { coAgentId?: string | null };
      return typeof parsed.coAgentId === 'string' && parsed.coAgentId.length > 0 ? parsed.coAgentId : null;
    } catch {
      return null;
    }
  }

  /** Persists the user's co-agent choice (including explicit "Auto" = null) cross-device. */
  private persistCoAgentChoice(coAgentId: string | null): void {
    try {
      UserInfoEngine.Instance.SetSettingDebounced(
        MessageInputComponent.coAgentPrefKey,
        JSON.stringify({ coAgentId: coAgentId ?? null })
      );
    } catch (error) {
      console.warn('[MessageInput] Failed to persist co-agent preference:', error);
    }
  }

  /**
   * Co-agent for the INSTANT start path (plain phone click, no picker): the persisted
   * preference is honored when it's still a valid candidate AND its pairing rows (if
   * any) allow the resolved target. Anything else falls back to `null` — the server's
   * co-agent resolution chain — so a stale/deactivated/incompatible preference can never
   * block the friction-free start (pairings constrain a chosen co-agent; they never
   * mandate one).
   */
  private async resolveInstantCoAgentId(targetAgentId: string): Promise<string | null> {
    const preferred = await this.loadPersistedCoAgentId();
    if (!preferred) {
      return null;
    }
    const isValidCandidate = this.VoicePickerCoAgents.some(a => UUIDsEqual(a.ID, preferred));
    if (!isValidCandidate) {
      return null;
    }
    const pairings = await LoadCoAgentPairings(this.ProviderToUse, preferred);
    return PairingsAllowTarget(pairings, targetAgentId) ? preferred : null;
  }

  /** User dismissed the voice picker without starting a call. */
  public OnRealtimeAgentPickerCancelled(): void {
    this.ShowRealtimeAgentPicker = false;
  }

  /** @deprecated Use {@link OnRealtimeAgentPickerCancelled}. */
  public onRealtimeAgentPickerCancelled(): void {
    return this.OnRealtimeAgentPickerCancelled();
  }

  /**
   * Shared session-start path for both the immediate (existing conversation)
   * and picker (new conversation / caret options) flows. The agent NAME is passed
   * through to RealtimeSessionService so the chat-area-hosted overlay banner (AgentName$)
   * shows who the call fronts without re-resolving. An explicit voice-model choice
   * (authorization-gated, picker only) rides along as `preferredModelId` — the server
   * uses exactly that model or fails with a clear reason (no silent fallback) — and is
   * mirrored into `configOverridesJson` (`{"realtime":{"modelPreference":…}}`, the
   * pinned override envelope). An explicit co-agent choice (picker pick or persisted
   * preference) rides along as `coAgentId`. The session runs on {@link TargetBranchID}.
   *
   * Interactive-channel tools (e.g. the live whiteboard's `Whiteboard_*` set) are NOT
   * passed here — the session service resolves the active channel plugins from the
   * `MJ: AI Agent Channels` registry and aggregates their tool sets at mint itself.
   */
  private async startRealtimeWithAgent(
    agentId: string,
    agentName: string,
    preferredModelId?: string | null,
    coAgentId?: string | null,
    configOverridesJson?: string | null,
    recordingConsent?: boolean | null
  ): Promise<void> {
    try {
      this.startedRealtimeSession = true;
      await this.realtimeSession.StartRealtimeSession(
        agentId,
        this.ConversationId,
        null,
        agentName,
        preferredModelId ?? null,
        null,
        coAgentId ?? null,
        configOverridesJson ?? null,
        recordingConsent ?? null,
        null,
        // App awareness: the app the session runs in + the live app-context snapshot (where the
        // user is, what they see, capability manifest) — drives the server-side app cascade + the
        // mint-time prompt injection, and seeds the ClientContextChannel's streaming.
        this.ApplicationId,
        this.AppContext as AppContextSnapshot | null,
        // The channels this UI brings to its calls (the camera and screen share), on the fork it posts to.
        { ...ConversationCallStartOptions(), ConversationBranchID: this.TargetBranchID }
      );
    } catch (error) {
      this.startedRealtimeSession = false;
      console.error('Failed to start voice session:', error);
      this.toastService.error('Could not start the voice session.');
    }
  }

  /**
   * Focus the message input textarea
   */
  private focusInput(): void {
    // Use setTimeout to ensure DOM is ready
    setTimeout(() => {
      if (this.InputBox) {
        this.InputBox.focus();
      }
    }, 100);
  }

  /**
   * Reconnect to in-progress messages for streaming updates via global streaming service.
   * This is called when:
   * 1. Component initializes (ngOnInit)
   * 2. Conversation changes (ngOnChanges)
   * 3. User returns to a conversation with in-progress messages
   * 4. Parent component explicitly triggers reconnection
   */
  public ReconnectInProgressMessages(): void {
    if (!this.InProgressMessageIds || this.InProgressMessageIds.length === 0) {
      return;
    }

    // Unregister any previously registered callbacks for this component
    this.unregisterAllCallbacks();

    // Register new callbacks for each in-progress message
    for (const messageId of this.InProgressMessageIds) {
      // Create callback bound to this message ID
      const callback = this.createMessageProgressCallback(messageId);

      // Store reference for cleanup
      this.registeredCallbacks.set(messageId, callback);

      // Register with streaming service
      this.streamingService.registerMessageCallback(messageId, callback);
    }
  }

  /** @deprecated Use {@link ReconnectInProgressMessages}. */
  public reconnectInProgressMessages(): void {
    return this.ReconnectInProgressMessages();
  }

  /**
   * Create a progress callback for a specific message ID.
   * This callback will be invoked by the streaming service when progress updates arrive.
   */
  /**
   * Emits {@link MessageStreamed} for a coalesced frame of streamed deltas, unless the message
   * settled in the meantime: then the completion path has already reconciled the bubble and a
   * late frame has nothing to add. Settled is read off the captured entity's status and off the
   * callback registration, which markMessageComplete drops: a frame can sleep through completion
   * in a hidden tab, and the registration outlasts every other trace of it.
   */
  private emitStreamedUpdate(messageId: string, message: MJConversationDetailEntity): void {
    if (message.Status !== 'In-Progress' || !this.registeredCallbacks.has(messageId)) {
      return;
    }
    if (this.MessageStreamed.observed) {
      this.MessageStreamed.emit(message);
    } else {
      // TRANSITIONAL: a host that still binds only the old output keeps streaming on MessageSent at
      // the coalesced cadence. Remove once direct hosts bind MessageStreamed. Re-enters the zone
      // because MessageSent handlers replace template-bound state.
      this.ngZone.run(() => this.MessageSent.emit(message));
    }
  }

  /**
   * Runs `callback` on the next animation frame, outside Angular: the in-place render checks its
   * own child view, so a zone-triggered application tick per frame would be pure waste, and the
   * paths that do touch template-bound state re-enter the zone themselves. A hidden tab never
   * paints a frame, so there (and without requestAnimationFrame) a short timer stands in; the
   * browser throttles it in the background, the right cadence for a bubble nobody is looking at.
   */
  private scheduleFrame(callback: () => void): void {
    this.ngZone.runOutsideAngular(() => {
      if (typeof requestAnimationFrame === 'function' && !document.hidden) {
        requestAnimationFrame(callback);
      } else {
        setTimeout(callback, STREAMED_FRAME_FALLBACK_MS);
      }
    });
  }

  private createMessageProgressCallback(messageId: string): (progress: MessageProgressUpdate) => Promise<void> {
    // Resolve the message once and reuse it for the callback's lifetime: streamed
    // final-response updates arrive per content delta, and re-awaiting the cache on
    // every delta both wastes work and (on a cold cache) races concurrent loads.
    let resolvedMessage: Awaited<ReturnType<DataCacheService['getConversationDetail']>> = null;
    // One pending frame per message: deltas arriving inside a frame collapse into one emission.
    let streamedFramePending = false;
    return async (progress: MessageProgressUpdate) => {
      try {
        // Get message from cache (single source of truth)
        const message = (resolvedMessage ??= await this.dataCache.getConversationDetail(messageId, this.CurrentUser));

        if (!message) {
          console.warn(`[StreamingCallback] Message ${messageId} not found in cache`);
          return;
        }

        // Skip if already complete or errored
        if (message.Status === 'Complete' || message.Status === 'Error') {
          LogStatusEx({ message: `[StreamingCallback] Message ${messageId} is ${message.Status}, ignoring progress update`, verboseOnly: true });
          return;
        }

        // Check if message was marked as completed (prevents race condition)
        const completionTime = this.completionTimestamps.get(messageId);
        if (completionTime) {
          LogStatusEx({ message: `[StreamingCallback] Message ${messageId} marked complete at ${new Date(completionTime).toISOString()}, ignoring late progress update`, verboseOnly: true });
          return;
        }

        // Streamed final-response content: the service accumulates deltas, so
        // progress.streaming.content is always the full reply text so far — assign it.
        // The completion flow (above guards + the 'complete' path) reconciles the
        // bubble with the server-saved final message, so no append/merge is needed here.
        if (progress.streaming) {
          message.Message = progress.streaming.content;
          if (!streamedFramePending) {
            streamedFramePending = true;
            this.scheduleFrame(() => {
              streamedFramePending = false;
              this.emitStreamedUpdate(messageId, message);
            });
            // Keep the tasks dropdown on a stable status line rather than the growing reply text.
            this.activeTasks.updateStatusByConversationDetailId(message.ID, 'Responding…');
          }
          return;
        }

        // Default: plain message (used by RunAIAgentResolver and TaskOrchestrator without step info)
        message.Message = progress.message;

        // TaskOrchestrator with step info: add formatted header
        // Prefer hierarchical step (e.g., "2.1.3") over flat stepCount
        if (progress.resolver === 'TaskOrchestrator') {
          const stepDisplay = progress.metadata?.progress?.hierarchicalStep || progress.stepCount;
          if (stepDisplay != null) {
            message.Message = `**Step ${stepDisplay}**\n\n${progress.message}`;
          }
        }

        // Server now saves progress - client only updates in-memory and emits for UI
        // (Prevents race condition where client's late save overwrites server's final Status)

        // CRITICAL: Emit update to trigger UI refresh
        this.MessageSent.emit(message);

        // CRITICAL: Update ActiveTasksService to keep the tasks dropdown in sync
        this.activeTasks.updateStatusByConversationDetailId(message.ID, progress.message);

        LogStatusEx({ message: `[StreamingCallback] Updated message ${messageId}: ${progress.taskName || 'Agent'}`, verboseOnly: true });
      } catch (error) {
        console.error(`[StreamingCallback] Error updating message ${messageId}:`, error);
      }
    };
  }

  /**
   * Unregister all callbacks registered by this component.
   * Called during cleanup and when switching conversations.
   */
  private unregisterAllCallbacks(): void {
    if (this.registeredCallbacks.size === 0) {
      return;
    }

    LogStatusEx({ message: `🧹 Unregistering ${this.registeredCallbacks.size} message callbacks`, verboseOnly: true });

    for (const [messageId, callback] of this.registeredCallbacks) {
      this.streamingService.unregisterMessageCallback(messageId, callback);
    }

    this.registeredCallbacks.clear();
  }

  get CanSend(): boolean {
    return !this.ReadOnly && !this.Disabled && !this.IsSending && this.MessageText.trim().length > 0;
  }

  /** @deprecated Use {@link CanSend}. */
  get canSend(): boolean {
    return this.CanSend;
  }

  /**
   * Handle attachments changed from the input box
   */
  OnAttachmentsChanged(attachments: PendingAttachment[]): void {
    this.pendingAttachments = attachments;
  }

  /** @deprecated Use {@link OnAttachmentsChanged}. */
  onAttachmentsChanged(attachments: PendingAttachment[]): void {
    return this.OnAttachmentsChanged(attachments);
  }

  /**
   * Handle attachment errors from the input box
   */
  OnAttachmentError(error: string): void {
    this.toastService.error(error);
  }

  /** @deprecated Use {@link OnAttachmentError}. */
  onAttachmentError(error: string): void {
    return this.OnAttachmentError(error);
  }

  /**
   * Handle text submitted from the input box
   */
  async OnTextSubmitted(text: string): Promise<void> {
    if (this.ReadOnly) {
      return;
    }
    // Check if we have either text or attachments
    const hasText = text && text.trim().length > 0;
    const hasAttachments = this.pendingAttachments.length > 0;

    if (!hasText && !hasAttachments) {
      return;
    }

    // In empty state mode, just emit the data and let parent handle conversation creation
    if (this.EmptyStateMode) {
      const attachmentsToEmit = [...this.pendingAttachments];
      this.pendingAttachments = [];
      this.MessageText = '';
      this.EmptyStateSubmit.emit({ text: text?.trim() || '', attachments: attachmentsToEmit });
      return;
    }

    await this.sendUserMessage(text, [...this.pendingAttachments], 'composer');
  }

  /** @deprecated Use {@link OnTextSubmitted}. */
  async onTextSubmitted(text: string): Promise<void> {
    return this.OnTextSubmitted(text);
  }

  /**
   * Toggle sticky Plan Mode for THIS conversation (or the pending-new bucket on the
   * new-conversation composer). Writes through {@link PlanModePreference} — the
   * {@link PlanModeEnabled} getter reads the same cached setting, so ALL live composer
   * instances flip together, and the value survives component recreation and sessions
   * until the user turns it off or approves a plan.
   */
  public TogglePlanMode(): void {
    PlanModePreference.Set(this.ConversationId, !this.PlanModeEnabled);
  }

  async OnSend(): Promise<void> {
    if (this.CanSend) {
      await this.sendUserMessage(this.MessageText, [...this.pendingAttachments], 'legacy');
    }
  }

  /** @deprecated Use {@link OnSend}. */
  async onSend(): Promise<void> {
    return this.OnSend();
  }

  /**
   * Send a message with custom text WITHOUT modifying the visible messageText input
   * Used for suggested responses and initial messages from empty state.
   * Also saves any pending attachments.
   *
   * `extraAttachments` is an escape hatch for callers that programmatically
   * attached something via `AddArtifactAttachment` and want to send in the same
   * tick — the `attachmentsChanged` event chain hasn't propagated yet, so
   * `this.pendingAttachments` may not contain the attachment. Pass it in
   * explicitly and we merge + dedupe (by `id`) before saving.
   *
   * `options.IsResend` sends an edited copy of an earlier message. The composer's draft is left
   * alone: only `extraAttachments` are saved with the message, and the pending attachments and
   * editor text are not cleared. The send never counts as the conversation's first message, so
   * it does not name the conversation or claim a pending Plan Mode choice.
   *
   * `options.TargetBranchID` writes the message to that fork (null is Main) instead of the
   * composer's own target.
   */
  public async SendMessageWithText(
    text: string,
    extraAttachments?: PendingAttachment[],
    options?: { IsResend?: boolean; IsRetry?: boolean; TargetBranchID?: string | null }
  ): Promise<boolean> {
    // Retries replay only the supplied payload and leave newer drafts alone.
    const source = options?.IsResend ? 'resend' : options?.IsRetry ? 'retry' : 'programmatic';
    const draft = source === 'programmatic' ? this.pendingAttachments : [];
    const attachments = new Map([...draft, ...(extraAttachments ?? [])].map(file => [file.id, file]));
    return this.sendUserMessage(text, [...attachments.values()], source, options?.TargetBranchID);
  }

  /** Restore only if the user has not begun another draft. */
  public EditFailedSend(text: string, attachments: PendingAttachment[]): boolean {
    const editor = this.InputBox?.MentionEditor;
    if (this.ReadOnly || this.Disabled || !editor || this.GetSerializedDraft() || this.MessageText?.trim()
        || this.pendingAttachments.length || editor.PendingAttachments.length) {
      return false;
    }
    this.restoreUnsentDraft(text, attachments);
    return true;
  }

  private async sendUserMessage(
    text: string, attachments: PendingAttachment[], source: SendSource, targetBranch?: string | null
  ): Promise<boolean> {
    const message = text?.trim() ?? '';
    // Ordinary composer turns can overlap on different forks. Programmatic
    // sends (including retries) retain the existing single-send guard.
    if (this.ReadOnly || (this.IsSending && source !== 'composer') || (!message && !attachments.length)) {
      return false;
    }
    const user = this.CurrentUser;
    const parentId = this.ParentMessageId;
    // A cached composer receives empty history and different bindings when hidden.
    const first = source !== 'resend' && this.ConversationHistory.length === 0;
    const trackSend = this.TrackSend;
    const originalDraft = this.MessageText;
    const attempt: ChatSendProgress = {
      AttemptID: String(++nextSendAttempt), ConversationID: this.ConversationId, UserID: user.ID,
      BranchID: targetBranch !== undefined ? targetBranch : (this.TargetBranchID ?? null),
      Text: message, Attachments: attachments, Stage: 'sending'
    };
    if (!parentId && source !== 'resend' && !this.AgentTurnHandler) {
      attempt.ExpectedAgentID = ExpectedAgentID({
        ...this.agentTurnRules, Text: message, EnableDecisionRouting: this.EnableDecisionRouting,
        Candidates: () => {
          const mentions = this.parseMentionsFromMessage(message);
          return this.agentTurnCandidates(this.agentMentionIds(mentions), this.userMentionIds(mentions));
        }
      });
    }
    let settled = false;
    const report = (stage: ChatSendProgress['Stage'], detail?: MJConversationDetailEntity, error?: string) => {
      if (settled || source === 'resend' || parentId) return;
      settled = stage === 'settled';
      const turn = { ...attempt, Stage: stage, DetailID: detail?.ID ?? attempt.DetailID, ErrorMessage: error };
      try {
        if (stage === 'saved' && this.MessageSent.observed === false) {
          trackSend?.(turn, detail);
        } else {
          trackSend?.(turn);
        }
      } catch (trackingError) {
        // A host rendering failure must not interrupt persistence or agent dispatch.
        console.error('Could not report send progress:', trackingError);
      }
      this.SendProgress?.emit(turn);
    };

    this.sendsInFlight = (this.sendsInFlight ?? 0) + 1;
    this.IsSending = true;
    report('sending');
    try {
      const branchId = await this.resolveSendBranch(targetBranch);
      if (branchId === undefined) {
        report('cancelled');
        if ((source === 'composer' || source === 'initial' || source === 'retry')
            && UUIDsEqual(this.ConversationId, attempt.ConversationID)) {
          this.restoreUnsentDraft(text, attachments);
        }
        return false;
      }
      attempt.BranchID = branchId;
      const detail = await this.saveUserDetail(attempt, user, parentId, branchId);
      let route = true;
      if (attachments.length) {
        // Realtime can deliver the row while files are uploading. Only publish
        // its provisional ID here, since an upload rejection may delete that row.
        report('uploading', detail);
        route = await this.uploadForSend(detail, attachments, user);
      }
      attempt.DetailID = detail.ID;
      const current = UUIDsEqual(attempt.ConversationID, this.ConversationId);
      report('saved', detail);
      this.MessageSent.emit(detail);
      if (current) {
        this.clearSentDraft(source, originalDraft, attachments);
      }
      if (route && current) {
        const mentions = this.parseMentionsFromMessage(detail.Message);
        await this.routeMessage(detail, mentions, first, undefined, (stage, agentId) => {
          attempt.ExpectedAgentID = agentId;
          report(stage);
        });
        if (source === 'composer' || source === 'legacy') {
          this.refocusTextarea();
        }
      }
      report('settled');
      return true;
    } catch (error) {
      console.error('Error sending message:', error);
      if (attempt.DetailID) {
        // A persisted row must never be offered for retry if agent dispatch fails.
        report('settled');
        this.toastService.error('Message saved, but the reply could not be started.');
        return true;
      }
      const reason = error instanceof Error ? error.message : 'Could not send the message.';
      report('failed', undefined, reason);
      // Standalone and thread composers have no transcript retry control.
      if (source === 'composer' && (parentId || (!trackSend && !this.SendProgress?.observed))
          && UUIDsEqual(this.ConversationId, attempt.ConversationID)) {
        this.restoreUnsentDraft(text, attachments);
      }
      // The chat area already announces its recoverable error inline.
      if (!trackSend || parentId || source === 'resend') this.toastService.error(reason);
      return false;
    } finally {
      this.IsSending = --this.sendsInFlight > 0;
    }
  }

  private async saveUserDetail(
    attempt: ChatSendProgress, user: UserInfo, parentId: string | null | undefined, branchId: string | null
  ): Promise<MJConversationDetailEntity> {
    const detail = await this.dataCache.createConversationDetail(user);
    detail.ConversationID = attempt.ConversationID;
    detail.Message = attempt.Text;
    detail.Role = 'User';
    detail.UserID = attempt.UserID;
    detail.BranchID = branchId;
    if (parentId) {
      detail.ParentID = parentId;
    }
    if (!await detail.Save()) {
      console.error('Failed to send message:', detail.LatestResult?.CompleteMessage);
      throw new Error('Failed to send message. Please try again.');
    }
    return detail;
  }

  private clearSentDraft(source: SendSource, text: string, attachments: PendingAttachment[]): void {
    // TextSubmitted clears itself synchronously. A later value belongs to a new draft.
    if (source !== 'programmatic' && source !== 'legacy') {
      return;
    }
    if (this.pendingAttachments.some(file => !attachments.some(sent => sent.id === file.id))) {
      return;
    }
    this.pendingAttachments = [];
    if (source === 'programmatic' && this.MessageText === text) {
      this.InputBox?.mentionEditor?.clear();
    } else if (this.MessageText === text) {
      this.MessageText = '';
    }
  }

  /** A rejected upload is retryable only after the saved user row is removed. */
  private async uploadForSend(detail: MJConversationDetailEntity, attachments: PendingAttachment[], user: UserInfo): Promise<boolean> {
    this.IsUploadingAttachments = true;
    this.UploadingMessage = 'Uploading ' + attachments.length + (attachments.length > 1 ? ' attachments...' : ' attachment...');
    this.UploadStateChanged.emit({ isUploading: true, message: this.UploadingMessage });
    try {
      await this.attachmentService.saveAttachments(detail.ID, attachments, user);
      return true;
    } catch (error) {
      let removed = false;
      try {
        removed = await detail.Delete();
        if (!removed) {
          console.error('Could not roll back message:', detail.LatestResult?.CompleteMessage);
        }
      } catch (rollbackError) {
        console.error('Could not roll back message:', rollbackError);
      }
      if (removed) {
        throw error;
      }
      const reason = error instanceof Error ? error.message : 'Attachment upload failed.';
      this.toastService.error(reason + ' The message could not be removed. Check the conversation before sending again.');
      return false;
    } finally {
      this.IsUploadingAttachments = false;
      this.UploadStateChanged.emit({ isUploading: false, message: '' });
    }
  }

  /** @deprecated Use {@link SendMessageWithText}. */
  public async sendMessageWithText(text: string, extraAttachments?: PendingAttachment[]): Promise<boolean> {
    return this.SendMessageWithText(text, extraAttachments);
  }

  /**
   * Routes an existing user message through the agent path again, so the agent writes a new reply
   * on `targetBranchId` (default: the message's own branch). No message is saved, and the
   * composer's draft and pending attachments are left alone. The rerun never counts as the
   * conversation's first message. `IsSending` stays true until the agent turn ends, so no other
   * send starts meanwhile.
   *
   * @returns false, with no agent turn, when the composer is read-only or already sending.
   */
  public async RerunAgentForMessage(userMessage: MJConversationDetailEntity, targetBranchId?: string | null): Promise<boolean> {
    if (this.ReadOnly || this.IsSending) {
      return false;
    }
    this.IsSending = true;
    try {
      const mentionResult = this.parseMentionsFromMessage(userMessage.Message || '');
      await this.routeMessage(userMessage, mentionResult, false, targetBranchId !== undefined ? targetBranchId : (userMessage.BranchID ?? null));
      return true;
    } finally {
      this.IsSending = false;
    }
  }

  /**
   * The branch of a new user row: `explicit` when given, else the {@link ResolveTargetBranch} answer
   * when set, else {@link TargetBranchID}. Undefined when the resolver declined or failed.
   */
  private async resolveSendBranch(explicit: string | null | undefined): Promise<string | null | undefined> {
    if (explicit !== undefined) {
      return explicit;
    }
    const resolve = this.ResolveTargetBranch;
    if (!resolve) {
      return this.TargetBranchID ?? null;
    }
    try {
      return await resolve();
    } catch (error) {
      console.error('Could not resolve the fork of the message:', error);
      return undefined;
    }
  }

  /**
   * Parses mentions from the message for routing decisions
   */
  private parseMentionsFromMessage(message: string): MentionParseResult {
    const mentionResult = this.mentionParser.parseMentions(
      message,
      this.mentionAutocomplete.getAvailableAgents(),
      this.mentionAutocomplete.getAvailableUsers()
    );

    return mentionResult;
  }

  /**
   * Routes a saved message to the agent that answers it — or to none.
   *
   * Routing picks the agent ({@link resolveAgentTurnTarget}): a tagged agent, then (under
   * `AgentReplyMode` `'Always'`) the last agent that answered, the conversation's pinned agent,
   * the host's default agent, and the conversation manager, each only if the host allows it.
   * With {@link EnableDecisionRouting} on, a routing decision may first put another agent in the
   * last agent's place ({@link decideAgentRouting}).
   * {@link BeforeAgentTurn} is then fired once, before any reply row exists, and the turn runs on
   * MJ's path or through the host's {@link AgentTurnHandler}.
   *
   * `turnBranchId` overrides the turn's branch (a rerun into a new fork); else the turn runs on
   * the message's branch. The branch is fixed here and passed down the turn, so every row and
   * agent-history read of this turn uses it, whatever the composer targets later.
   */
  private async routeMessage(
    messageDetail: MJConversationDetailEntity,
    mentionResult: MentionParseResult,
    isFirstMessage: boolean,
    turnBranchId?: string | null,
    report?: ReportRouting
  ): Promise<void> {
    const branchId = turnBranchId !== undefined ? turnBranchId : (messageDetail.BranchID ?? null);

    // A Plan Mode choice made on the new-conversation composer (no conversation yet) lives in a
    // pending bucket — the FIRST routed message claims it onto the real conversation so the
    // toggle carries across the empty-state → chat-area transition without bleeding into other
    // conversations.
    if (isFirstMessage && messageDetail.ConversationID) {
      PlanModePreference.ClaimPendingNew(messageDetail.ConversationID);
    }

    // Snapshot user-requested skills once, before any routing branch, so every invocation path
    // forwards the same set for this message. Derived from the SAVED MESSAGE TEXT via the shared
    // MentionParser (`@{"type":"skill",…}` JSON mentions — same encoding as @agent/#entity), so the
    // source of truth is the message itself, not composer DOM state. Chip-DOM read is the fallback
    // for any path where the parsed result isn't available.
    this._pendingRequestedSkillIDs = mentionResult.skillMentions?.length
      ? mentionResult.skillMentions.map(m => m.id)
      : this.collectRequestedSkillIDs();

    // Naming is about the conversation, not the turn, so it doesn't wait on (or depend on) one.
    // It runs in the background: naming can take minutes to time out.
    if (isFirstMessage && this.AutoNameConversation) {
      void this.nameConversation(messageDetail.Message, messageDetail.ConversationID)
        .catch(error => console.error('Conversation naming failed:', error));
    }

    // Read the candidates before any await. This composer stays cached while the person opens
    // another conversation, and the chat area then rebinds its history and pinned agent, so a
    // read after the routing decision could see another conversation's state (or none).
    const candidates = this.agentTurnCandidates(
      this.agentMentionIds(mentionResult),
      this.userMentionIds(mentionResult),
      messageDetail.ParentID ?? null,
      messageDetail.UserID ?? this.CurrentUser?.ID ?? null
    );
    const routing = await this.decideAgentRouting(messageDetail, candidates, branchId, report);
    const appliedCandidates = ApplyRoutingDecision(candidates, routing);
    const target = this.resolveAgentTurnTarget(appliedCandidates);
    if (!target) {
      report?.('settled');
      const reason = IsAddressedToHuman(appliedCandidates) ? 'AddressedToHuman' : 'NoAgent';
      await this.finishWithoutAgentTurn(messageDetail, reason);
      return;
    }
    const turn = this.announceAgentTurn(messageDetail, target);
    if (!turn) {
      report?.('settled');
      await this.finishWithoutAgentTurn(messageDetail, 'Declined');
      return;
    }
    // Only MJ's built-in path will emit a reply placeholder. Host handlers own their own UI.
    if (this.AgentTurnHandler) {
      report?.('settled');
    } else {
      report?.('preparing', turn.AgentId);
    }
    await this.runAgentTurn(messageDetail, mentionResult, turn, branchId, routing, isFirstMessage);
  }

  /**
   * Asks the routing decision for this message when {@link EnableDecisionRouting} is on and the
   * message qualifies (see `ShouldRunRoutingDecision`). Returns null, with no call, otherwise, and
   * when anything fails: the message then keeps today's routing.
   *
   * @param candidates The turn's candidates, read before any await (see {@link routeMessage}).
   * @param branchId The turn's branch (null is Main); the artifact versions are read on its path.
   */
  private async decideAgentRouting(
    message: MJConversationDetailEntity,
    candidates: AgentTurnCandidates,
    branchId: string | null,
    report?: ReportRouting
  ): Promise<RoutingDecisionOutcome | null> {
    const continuityAgentId = candidates.ContinuityAgentId;
    const qualifies = ShouldRunRoutingDecision({
      Enabled: this.EnableDecisionRouting,
      ReplyMode: this.AgentReplyMode,
      MentionedAgentIds: candidates.MentionedAgentIds,
      MentionedUserIds: candidates.MentionedUserIds,
      ReplyParentAgentId: candidates.ReplyParentAgentId,
      ReplyParentIsHuman: candidates.ReplyParentIsHuman,
      Message: message.Message ?? '',
      ContinuityAgentId: continuityAgentId
    });
    if (!qualifies || !continuityAgentId) {
      return null;
    }
    try {
      // Built before the first await, so it reads the same conversation as the candidates.
      const input = this.buildRoutingDecisionInput(message, continuityAgentId);
      if (!CanAskRoutingDecision(input)) {
        return null;
      }
      report?.('routing');
      input.ArtifactVersions = this.AgentReplyMode === 'Always'
        ? await this.loadRoutingArtifactVersions(message.ConversationID, branchId, input.Participants)
        : [];
      const outcome = await RunRoutingDecision(input, params => this.agentService.RunDecision(params));
      LogStatusEx({
        message: `Decision routing: ${outcome.Verdict}, ${outcome.Reason} (prompt run ${outcome.PromptRunID ?? 'none'})`,
        verboseOnly: true
      });
      return outcome;
    } catch (error) {
      console.warn('Decision routing failed, so the message keeps continuity:', error);
      return null;
    }
  }

  /**
   * The routing decision's input, rebuilt from the conversation as it is now: the agents that
   * have answered within the history floor, the last few turns, and the conversation manager.
   * Artifact versions are added after, once the input is known to be worth asking about.
   *
   * Participants come only from the '@' list's agents (`GetAvailableAgents`) or restricted agents
   * the host explicitly granted in `AllowedAgentIDs`. An agent that answered here but that the
   * person can't run (a shared conversation, a revoked permission) is never offered, so routing
   * can't send the turn to an agent the server would refuse.
   */
  private buildRoutingDecisionInput(message: MJConversationDetailEntity, continuityAgentId: string): RoutingDecisionInput {
    const history = this.ConversationHistory.filter(row => this.isWithinHistoryFloor(row) && !UUIDsEqual(row.ID, message.ID));
    const findAgent = (agentId: string): MJAIAgentEntityExtended | undefined => AIEngineBase.Instance.ReadableAgents.find(a => UUIDsEqual(a.ID, agentId));
    const runnable = (this.mentionAutocomplete ?? MentionAutocompleteService.Instance).GetAvailableAgents();
    const findRunnable = (agentId: string): RoutingCatalogAgent | undefined => this.findRoutingRunnableAgent(agentId, runnable, findAgent);
    const allowNoAgentOption = this.AgentReplyMode === 'MentionOnly';
    const peopleById = this.MentionPeople?.length ? IndexByUUID(this.MentionPeople) : null;
    const findPersonName = peopleById
      ? (userId: string): string | undefined => peopleById.Get(userId)?.Name
      : undefined;
    const manager = this.ConverationManagerAgent;
    const managerIdToExclude = this.AgentReplyMode === 'Always' ? (manager?.ID ?? null) : null;
    return {
      Message: message.Message ?? '',
      ContinuityAgentId: continuityAgentId,
      Participants: CollectRoutingParticipants(history, managerIdToExclude, this.AllowedAgentIDs, findRunnable),
      ConversationManager: this.AgentReplyMode === 'Always' && manager?.ID && IsAgentAllowed(manager.ID, this.AllowedAgentIDs) ? manager : null,
      RecentTurns: BuildRecentTurns(history, findAgent, findPersonName),
      ArtifactVersions: [],
      AllowedAgentIDs: this.AllowedAgentIDs,
      AllowNoAgentOption: allowNoAgentOption
    };
  }

  private findRoutingRunnableAgent(
    agentId: string,
    runnable: readonly MJAIAgentEntityExtended[],
    findAgent: (id: string) => MJAIAgentEntityExtended | undefined
  ): RoutingCatalogAgent | undefined {
    const fromAutocomplete = runnable.find(a => UUIDsEqual(a.ID, agentId));
    if (fromAutocomplete) {
      return fromAutocomplete;
    }
    if (this.AllowedAgentIDs != null && IsAgentAllowed(agentId, this.AllowedAgentIDs)) {
      const candidate = findAgent(agentId);
      if (candidate && this.isRunnableRestrictedAgent(candidate)) {
        return candidate;
      }
    }
    return undefined;
  }

  /**
   * True when a restricted agent (`IsRestricted`) passes the same runnability checks the '@' list
   * (`MentionAutocomplete._initializeInternal`) applies to unrestricted agents: active, top-level,
   * not a sub-agent, and runnable by the current user.
   */
  private isRunnableRestrictedAgent(candidate: MJAIAgentEntityExtended): boolean {
    if (!candidate.IsRestricted || candidate.ParentID || candidate.Status !== 'Active' || candidate.InvocationMode === 'Sub-Agent') {
      return false;
    }
    return this.canCurrentUserRunAgent(candidate);
  }

  private canCurrentUserRunAgent(agent: MJAIAgentEntityExtended): boolean {
    const user = this.CurrentUser;
    if (!user) {
      return false;
    }
    if (UUIDsEqual(agent.OwnerUserID, user.ID)) {
      return true;
    }
    try {
      const agentPermissions = AIEngineBase.Instance.AgentPermissions.filter(p => UUIDsEqual(p.AgentID, agent.ID));
      if (agentPermissions.length === 0) {
        return true;
      }
      const userRoleIds = new UUIDSet(user.UserRoles?.map(ur => ur.RoleID) ?? []);
      return agentPermissions.some(
        p =>
          (UUIDsEqual(p.UserID, user.ID) || (p.RoleID != null && userRoleIds.Has(p.RoleID))) &&
          (p.CanDelete === true || p.CanEdit === true || p.CanRun === true)
      );
    } catch {
      return false;
    }
  }

  /** Every participant's artifact versions on the path of `branchId` in this conversation, for the artifact question. */
  private async loadRoutingArtifactVersions(
    conversationId: string,
    branchId: string | null,
    participants: readonly RoutingParticipant[]
  ): Promise<RoutingArtifactVersion[]> {
    const artifactsByAgent = await Promise.all(participants.map(async participant => ({
      Agent: participant.Agent,
      Artifacts: await this.agentService.FindAgentArtifacts(conversationId, participant.Agent.ID, this.AgentHistoryFrom, branchId)
    })));
    return BuildRoutingArtifactVersions(artifactsByAgent);
  }

  /** The host's rules, as the routing functions take them. */
  private get agentTurnRules(): AgentTurnRules {
    return { ReplyMode: this.AgentReplyMode, AllowedAgentIDs: this.AllowedAgentIDs };
  }

  /** The agent each route would use for this conversation, before the host's rules apply. */
  private agentTurnCandidates(
    mentionedAgentIds: string[],
    mentionedUserIds: string[] = [],
    parentId: string | null = null,
    senderUserId: string | null = this.CurrentUser?.ID ?? null
  ): AgentTurnCandidates {
    const parentRow = parentId
      ? this.ConversationHistory.find(row => this.isWithinHistoryFloor(row) && UUIDsEqual(row.ID, parentId))
      : undefined;
    return {
      MentionedAgentIds: mentionedAgentIds,
      MentionedUserIds: mentionedUserIds,
      ReplyParentAgentId: parentRow?.Role === 'AI' ? (parentRow.AgentID ?? null) : null,
      ReplyParentIsHuman:
        parentRow?.Role === 'User' &&
        !!parentRow.UserID &&
        (!senderUserId || !UUIDsEqual(parentRow.UserID, senderUserId)),
      ContinuityAgentId: this.AgentReplyMode === 'MentionOnly' ? this.findLastReplyAgentId() : this.findLastNonSageAgentId(),
      ConversationDefaultAgentId: this.ConversationDefaultAgentId,
      HostDefaultAgentId: this.DefaultAgentId,
      ConversationManagerAgentId: this.ConverationManagerAgent?.ID ?? null
    };
  }

  /**
   * Picks the agent that answers this message and the route that chose it, or null for no turn.
   */
  private resolveAgentTurnTarget(candidates: AgentTurnCandidates): AgentTurnTarget | null {
    return ResolveAgentTurn(
      candidates,
      this.agentTurnRules,
      agentId => this.isKnownAgent(agentId),
      agentId => this.isRunnableAgent(agentId)
    );
  }

  /** The agents a message tags, in the order they appear. */
  private agentMentionIds(mentionResult: MentionParseResult): string[] {
    return mentionResult.mentions.filter(m => m.type === 'agent').map(m => m.id);
  }

  /** The people a message tags (`@Person`), in the order they appear. */
  private userMentionIds(mentionResult: MentionParseResult): string[] {
    const fromMentions = mentionResult.mentions.filter(m => m.type === 'user').map(m => m.id);
    return fromMentions.length > 0 ? fromMentions : (mentionResult.userMentions ?? []).map(m => m.id);
  }

  /**
   * Fires {@link BeforeAgentTurn} for the turn routing picked — before any reply row exists —
   * and applies what its listeners decided. Returns the turn to run, or null when a listener
   * canceled it or redirected it to an agent this chat can't use.
   */
  private announceAgentTurn(userMessage: MJConversationDetailEntity, target: AgentTurnTarget): AgentTurnTarget | null {
    const args = new BeforeAgentTurnEventArgs(
      userMessage.ConversationID,
      userMessage.Message ?? '',
      this.ApplicationId,
      { ...target, AgentName: this.agentNameFor(target.AgentId), UserMessageId: userMessage.ID }
    );
    this.BeforeAgentTurn.emit(args);
    if (args.Cancel) {
      LogStatusEx({ message: `Agent turn canceled by a BeforeAgentTurn listener${args.CancelReason ? `: ${args.CancelReason}` : ''}` });
      return null;
    }
    const redirectAgentId = args.RedirectAgentId;
    if (!redirectAgentId || UUIDsEqual(redirectAgentId, target.AgentId)) {
      return target;
    }
    if (!IsAgentAllowed(redirectAgentId, this.AllowedAgentIDs) || !this.isKnownAgent(redirectAgentId)) {
      this.notifyAgentTurnProblem('That agent isn\'t available in this chat, so it didn\'t answer.', 'warning');
      return null;
    }
    return { AgentId: redirectAgentId, Route: 'Redirect' };
  }

  /**
   * Settles a message that starts no agent turn — `MentionOnly` with no tagged agent, a message
   * addressed to a person, no allowed agent left, or a turn declined in {@link BeforeAgentTurn}.
   * Nothing new is written; the person's own row is only confirmed Complete.
   */
  private async finishWithoutAgentTurn(
    userMessage: MJConversationDetailEntity,
    reason: 'NoAgent' | 'Declined' | 'AddressedToHuman'
  ): Promise<void> {
    // Under the default rules a turn always has somewhere to go, so reaching here with no agent
    // means MJ's conversation manager failed to load. Say so rather than sit silent.
    if (reason === 'NoAgent' && this.AgentReplyMode === 'Always' && this.AllowedAgentIDs == null) {
      this.notifyAgentTurnProblem('No agent is available to answer this message.', 'error');
    }
    await this.updateConversationDetail(userMessage, userMessage.Message, 'Complete');
  }

  /**
   * Runs a turn that {@link BeforeAgentTurn} let through, on the host's handler or MJ's path.
   * The routing decision, when there was one, supplies the artifact version the turn's agent
   * continues from; a host's handler receives it as `TargetArtifactVersionId`.
   *
   * @param branchId The turn's branch (null is Main): every row the turn writes and every
   *   agent-history read it makes uses it.
   */
  private async runAgentTurn(
    userMessage: MJConversationDetailEntity,
    mentionResult: MentionParseResult,
    turn: AgentTurnTarget,
    branchId: string | null,
    routing: RoutingDecisionOutcome | null = null,
    isFirstMessage = false
  ): Promise<void> {
    const mention = turn.Route === 'Mention' ? this.findAgentMention(mentionResult, turn.AgentId) : null;
    const targetArtifactVersionId = ArtifactVersionForTurn(routing, turn.AgentId);
    const isManagerTurn = turn.Route === 'ConversationManager' || (turn.Route === 'Redirect' && this.isConversationManager(turn.AgentId));
    const edgePreDiscoveryHint = isManagerTurn
      ? await this.computeEdgePreDiscoveryHint(userMessage, mentionResult)
      : null;
    if (this.AgentTurnHandler) {
      await this.runHostAgentTurn(this.AgentTurnHandler, userMessage, turn, mention, targetArtifactVersionId, branchId, edgePreDiscoveryHint);
      return;
    }
    if (mention) {
      await this.invokeAgentDirectly(userMessage, mention, userMessage.ConversationID, branchId);
    } else if (isManagerTurn) {
      await this.runConversationManagerTurn(userMessage, mentionResult, branchId, edgePreDiscoveryHint, isFirstMessage);
    } else {
      // Pinned and host defaults keep their direct call even when they name the manager, as before.
      await this.handleAgentContinuity(userMessage, turn.AgentId, branchId, targetArtifactVersionId);
    }
  }

  /**
   * The tagged agent's mention, with its configuration preset. A mention saved without one
   * (legacy text format) takes the preset from its chip in the composer, when there is one.
   */
  private findAgentMention(mentionResult: MentionParseResult, agentId: string): Mention | null {
    const mention = mentionResult.mentions.find(m => m.type === 'agent' && UUIDsEqual(m.id, agentId));
    if (!mention) {
      return null;
    }
    if (!mention.configurationId) {
      const chipData = this.InputBox?.getMentionChipsData() || [];
      const agentChip = chipData.find(chip => chip.type === 'agent' && UUIDsEqual(chip.id, mention.id));
      if (agentChip?.presetId) {
        mention.configurationId = agentChip.presetId;
      }
    }
    return mention;
  }

  /**
   * Continues with an agent chosen without a mention: the last agent that answered, the pinned
   * or host default agent, or a redirect.
   *
   * LATENCY OPTIMIZATION (PR #2309 / plans/agent-latency-optimization.md — Opt #1):
   * This used to make a separate LLM call via checkContinuityIntent() to decide whether the
   * user's new message was still directed at the previous agent or should be routed to Sage.
   * That call added ~300ms of latency on every message in a conversation with an active agent —
   * the single largest source of non-inference overhead on the client.
   *
   * The heuristic replacement is simple: if a previous non-Sage agent exists, always continue
   * with it. The user can @mention a different agent (or Sage) to explicitly switch. This is
   * more predictable and eliminates a common source of confusion where the intent check
   * incorrectly rerouted messages away from the active agent.
   *
   * Intent checking came back as a typed routing decision rather than an LLM call: with
   * {@link EnableDecisionRouting} on (the default), {@link decideAgentRouting} runs before routing,
   * in a few hundred milliseconds, and a confident answer may send the message to another agent or
   * name the artifact version this agent should continue from. The old prompt-based check is gone
   * from this component; `ConversationAgentService.CheckAgentContinuityIntent` is deprecated.
   *
   * @param branchId The turn's branch (null is Main).
   * @param targetArtifactVersionId The artifact version the routing decision named, or null.
   */
  private async handleAgentContinuity(
    messageDetail: MJConversationDetailEntity,
    agentId: string,
    branchId: string | null,
    targetArtifactVersionId: string | null = null
  ): Promise<void> {
    await this.continueWithAgent(
      messageDetail,
      agentId,
      messageDetail.ConversationID,
      branchId,
      targetArtifactVersionId ?? undefined // set only by a confident routing decision
    );
  }

  /**
   * The conversation manager's turn. When an earlier message @mentioned the manager with a
   * configuration preset, the preset keeps applying and the manager answers directly;
   * otherwise it evaluates the message and may delegate.
   *
   * @param branchId The turn's branch (null is Main).
   */
  private async runConversationManagerTurn(
    messageDetail: MJConversationDetailEntity,
    mentionResult: MentionParseResult,
    branchId: string | null,
    edgePreDiscoveryHint: EdgePreDiscoveryHint | null = null,
    isFirstMessage = false
  ): Promise<void> {
    const manager = this.ConverationManagerAgent;
    // An empty window alone proves nothing. The saved ordinal confirms no earlier message
    // can pin a preset, and the fresh-send flag excludes reruns of an old first row.
    const unmentionedFirst = isFirstMessage && messageDetail.Sequence === 1 && !branchId && !messageDetail.ParentID
      && !mentionResult.mentions.length && !messageDetail.Message?.includes('@');
    const managerPreset = !unmentionedFirst && manager?.ID && messageDetail.ConversationID
      ? await this.agentService.FindConfigurationPresetForAgent(messageDetail.ConversationID, manager.ID, branchId)
      : undefined;
    if (manager?.ID && managerPreset) {
      await this.executeAgentContinuation(
        messageDetail,
        manager.ID,
        manager.Name || 'Assistant',
        messageDetail.ConversationID,
        branchId,
        null, // Sage doesn't use payload continuity
        null, // Sage doesn't use artifact info
        managerPreset // Pass the already-found config preset
      );
      return;
    }
    await this.processMessageThroughAgent(messageDetail, mentionResult, branchId, edgePreDiscoveryHint);
  }

  private _cachedContinuityReplyKey?: string;
  private _cachedContinuityReply: MJConversationDetailEntity | null = null;

  /**
   * The newest reply from an agent other than the conversation manager — among the replies a
   * turn may read, so from {@link AgentHistoryFrom} onward when it's set. Resets to null when
   * a newer user message `@`-mentions the conversation manager or when the conversation manager
   * received a handback from another agent.
   */
  private findLastNonSageReply(): MJConversationDetailEntity | null {
    const history = this.ConversationHistory ?? [];
    const lastRow = history.length > 0 ? history[history.length - 1] : null;
    const managerId = this.ConverationManagerAgent?.ID ?? null;
    const floorMs = this.AgentHistoryFrom ? new Date(this.AgentHistoryFrom).getTime() : '';
    const cacheKey = `${history.length}|${lastRow?.ID ?? ''}|${lastRow?.AgentID ?? ''}|${managerId ?? ''}|${floorMs}`;
    if (this._cachedContinuityReplyKey === cacheKey) {
      return this._cachedContinuityReply ?? null;
    }

    const reply = FindContinuityAgentMessage(
      history,
      managerId,
      {
        conversationManagerName: this.ConverationManagerAgent?.Name ?? null,
        isWithinFloor: msg => this.isWithinHistoryFloor(msg),
      }
    );
    this._cachedContinuityReplyKey = cacheKey;
    this._cachedContinuityReply = reply;
    return reply;
  }

  /**
   * Finds the last agent ID that isn't Sage (see {@link findLastNonSageReply}).
   */
  private findLastNonSageAgentId(): string | null {
    return this.findLastNonSageReply()?.AgentID || null;
  }

  /**
   * The newest reply from any agent (including Sage) within {@link AgentHistoryFrom} — used under
   * `MentionOnly`, where the conversation manager is not an implicit fallback and is only present
   * when explicitly tagged.
   */
  private findLastReplyAgentId(): string | null {
    return this.ConversationHistory
      .slice()
      .reverse()
      .find(msg => msg.Role === 'AI' && !!msg.AgentID && this.isWithinHistoryFloor(msg))?.AgentID || null;
  }

  /** True when a row was written at or after {@link AgentHistoryFrom}; always true without one. */
  private isWithinHistoryFloor(detail: MJConversationDetailEntity): boolean {
    const floor = this.AgentHistoryFrom;
    if (!floor) {
      return true;
    }
    const createdAt = detail.__mj_CreatedAt;
    return createdAt != null && new Date(createdAt).getTime() >= floor.getTime();
  }

  /** True when the agent is in the client's agent catalog. */
  private isKnownAgent(agentId: string): boolean {
    return AIEngineBase.Instance.ReadableAgents.some(a => UUIDsEqual(a.ID, agentId));
  }

  /**
   * True when the current user can run the agent directly in this chat: it is in the '@' list
   * (`GetAvailableAgents`) or is an allowed restricted agent that passes the same active,
   * top-level, non-sub-agent, and run-permission checks.
   */
  private isRunnableAgent(agentId: string): boolean {
    const runnable = (this.mentionAutocomplete ?? MentionAutocompleteService.Instance).GetAvailableAgents();
    const findAgent = (id: string): MJAIAgentEntityExtended | undefined =>
      AIEngineBase.Instance.ReadableAgents.find(a => UUIDsEqual(a.ID, id));
    return this.findRoutingRunnableAgent(agentId, runnable, findAgent) != null;
  }

  /** The agent's name, when the client's agent catalog has it. */
  private agentNameFor(agentId: string): string | null {
    return AIEngineBase.Instance.ReadableAgents.find(a => UUIDsEqual(a.ID, agentId))?.Name ?? null;
  }

  /** True when the agent is MJ's conversation manager. */
  private isConversationManager(agentId: string): boolean {
    return !!this.ConverationManagerAgent?.ID && UUIDsEqual(agentId, this.ConverationManagerAgent.ID);
  }

  /** Shows the person why an agent turn didn't happen, or didn't finish. */
  private notifyAgentTurnProblem(message: string, style: 'warning' | 'error'): void {
    MJNotificationService.Instance?.CreateSimpleNotification(message, style, 5000);
  }

  /**
   * Runs the turn through the host's {@link AgentTurnHandler} instead of MJ's path. Nothing is
   * written here: the host writes the reply rows and reports them, and each is shown like a row
   * MJ wrote — one still In-Progress is followed like any other in-progress reply.
   *
   * @param branchId The turn's branch (null is Main), sent to the handler as `BranchID`.
   */
  private async runHostAgentTurn(
    handler: AgentTurnHandler,
    userMessage: MJConversationDetailEntity,
    turn: AgentTurnTarget,
    mention: Mention | null,
    targetArtifactVersionId: string | null,
    branchId: string | null,
    edgePreDiscoveryHint: EdgePreDiscoveryHint | null = null
  ): Promise<void> {
    const request = this.buildAgentTurnRequest(userMessage, turn, mention, targetArtifactVersionId, branchId, edgePreDiscoveryHint);
    const result = await this.callAgentTurnHandler(handler, request);
    if (!result.Success) {
      this.notifyAgentTurnProblem(result.ErrorMessage || 'The agent could not answer this message.', 'error');
    } else {
      await this.showHostTurnRows(result.ReplyDetailIds ?? []);
    }
    await this.updateConversationDetail(userMessage, userMessage.Message, 'Complete');
    if (result.Success && result.Result) {
      this.emitAfterAgentTurn(userMessage.ConversationID, result.Result, result.AgentRunId);
    }
  }

  /** Calls the host's handler; a throw is reported as a failed turn, never swallowed. */
  private async callAgentTurnHandler(handler: AgentTurnHandler, request: AgentTurnRequest): Promise<AgentTurnResult> {
    try {
      return await handler(request);
    } catch (error) {
      console.error('AgentTurnHandler failed:', error);
      return { Success: false, ErrorMessage: error instanceof Error ? error.message : String(error) };
    }
  }

  /**
   * What the host's handler is told about the turn.
   *
   * @param targetArtifactVersionId The artifact version the routing decision named for this
   *   turn's agent, or null.
   * @param branchId The turn's branch (null is Main).
   */
  private buildAgentTurnRequest(
    userMessage: MJConversationDetailEntity,
    turn: AgentTurnTarget,
    mention: Mention | null,
    targetArtifactVersionId: string | null,
    branchId: string | null,
    edgePreDiscoveryHint: EdgePreDiscoveryHint | null = null
  ): AgentTurnRequest {
    return {
      ConversationId: userMessage.ConversationID,
      BranchID: branchId,
      UserMessageId: userMessage.ID,
      MessageText: userMessage.Message ?? '',
      AgentId: turn.AgentId,
      AgentName: this.agentNameFor(turn.AgentId),
      Route: turn.Route,
      ApplicationId: this.ApplicationId,
      AppContext: this.AppContext,
      AgentHistoryFrom: this.AgentHistoryFrom,
      // An explicit mention chip preset wins; otherwise apply the mode picker preset if it belongs to the mentioned agent.
      ConfigurationPresetId: turn.Route === 'Mention'
        ? this.resolveMentionConfigurationPresetId(mention, turn.AgentId)
        : this.AgentConfigurationPresetId,
      RequestedSkillIDs: [...this._pendingRequestedSkillIDs],
      PlanMode: this.PlanModeEnabled,
      TargetArtifactVersionId: targetArtifactVersionId,
      ...(edgePreDiscoveryHint ? { EdgePreDiscoveryHint: edgePreDiscoveryHint } : {})
    };
  }

  /** Shows the rows a host's handler reported for its turn, oldest first. */
  private async showHostTurnRows(detailIds: readonly string[]): Promise<void> {
    for (const detailId of detailIds) {
      const detail = await this.dataCache.getConversationDetail(detailId, this.CurrentUser);
      if (detail) {
        this.MessageSent.emit(detail);
      } else {
        console.warn(`AgentTurnHandler reported conversation detail ${detailId}, but it could not be loaded`);
      }
    }
  }

  /** Fires {@link AfterAgentTurn} for a turn that succeeded. */
  private emitAfterAgentTurn(conversationId: string, result: ExecuteAgentResult, agentRunId?: string): void {
    this.AfterAgentTurn.emit(new AfterAgentTurnEventArgs(conversationId, agentRunId ?? result.agentRun?.ID ?? '', result));
  }

  /** Opt-in gate for Stage 6C.1 local Edge AI pre-discovery. */
  private isEdgePreDiscoveryEnabled(): boolean {
    if (this.EnableEdgePreDiscovery) {
      return true;
    }
    try {
      return UserInfoEngine.Instance.GetSetting('mj.ai.edgePreDiscovery.enabled') === 'true';
    } catch {
      return false;
    }
  }

  /** Schedules non-blocking catalog embedding warm-up strictly after mount when opted in. */
  private scheduleEdgePreDiscoveryWarmUp(): void {
    if (!this.isEdgePreDiscoveryEnabled() || this.edgeWarmUpTimer !== null) {
      return;
    }
    this.edgeWarmUpTimer = setTimeout(() => {
      this.edgeWarmUpTimer = null;
      const agents = AIEngineBase.Instance.ReadableAgents;
      if (agents.length > 0) {
        void EdgeAgentPreDiscoveryService.Instance.WarmUpCatalog(
          agents,
          this.CurrentUser?.ID ?? '__default__'
        );
      }
    }, 1200);
  }

  /**
   * Computes an untrusted advisory pre-discovery hint on opening turns with no `@Agent` mention.
   * Never blocks message sending if the worker is cold, offline, or over its deadline.
   */
  private async computeEdgePreDiscoveryHint(
    userMessage: MJConversationDetailEntity,
    mentionResult: MentionParseResult
  ): Promise<EdgePreDiscoveryHint | null> {
    if (!this.isEdgePreDiscoveryEnabled()) {
      return null;
    }
    if (mentionResult.mentions.some(m => m.type === 'agent')) {
      return null;
    }
    const userTurns = (this.ConversationHistory ?? []).filter(m => m.Role === 'User').length;
    if (userTurns > 1) {
      return null;
    }
    try {
      return await EdgeAgentPreDiscoveryService.Instance.PreDiscover(
        userMessage.Message ?? '',
        AIEngineBase.Instance.ReadableAgents,
        {
          UserId: this.CurrentUser?.ID ?? '__default__',
          AllowedAgentIDs: this.AllowedAgentIDs,
          ExcludedAgentID: this.ConverationManagerAgent?.ID ?? null,
        }
      );
    } catch {
      return null;
    }
  }

  /**
   * Returns focus to the message textarea
   */
  private refocusTextarea(): void {
    setTimeout(() => {
      if (this.InputBox) {
        this.InputBox.focus();
      }
    }, 100);
  }

  /**
   * Create a progress callback for agent execution
   * This callback updates both the active task and the ConversationDetail message
   * IMPORTANT: Filters by agentRunId to prevent cross-contamination when multiple agents run in parallel
   */
  private createProgressCallback(
    conversationDetail: MJConversationDetailEntity,
    agentName: string
  ): AgentExecutionProgressCallback {
    // Use closure to capture the agent run ID from the first progress message
    // This allows us to filter out progress messages from other concurrent agents
    let capturedAgentRunId: string | null = null;

    return async (progress) => {
      const metadata = progress.metadata as MessageProgressMetadata | undefined;
      const progressAgentRun = metadata?.agentRun;
      const progressAgentRunId = metadata?.agentRun?.ID || metadata?.agentRunId;

      // Capture the agent run ID from the first progress message
      if (!capturedAgentRunId && progressAgentRunId) {
        capturedAgentRunId = progressAgentRunId;
      }

      // Filter out progress messages from other concurrent agents
      // This prevents cross-contamination when multiple agents run in parallel
      if (capturedAgentRunId && progressAgentRunId && progressAgentRunId !== capturedAgentRunId) {
        return;
      }

      // Format progress message with visual indicator
      const progressText = progress.message;

      // Update the active task with progress details (if it exists)
      this.activeTasks.updateStatusByConversationDetailId(conversationDetail.ID, progressText);

      // Update the ConversationDetail message in real-time
      try {
        if (conversationDetail) {
          // Check 1: Skip if message is already complete or errored
          if (conversationDetail.Status === 'Complete' || conversationDetail.Status === 'Error') {
            return;
          }

          // Check 2: Skip if message was marked as completed (prevents race condition)
          // Once a message is marked complete, we reject ALL further progress updates
          const completionTime = this.completionTimestamps.get(conversationDetail.ID);
          if (completionTime) {
            return;
          }

          // CRITICAL FIX: Emit FULL agent run object for incremental updates
          // This contains live timestamps, status, and other fields that change during execution
          if (progressAgentRun || progressAgentRunId) {
            this.AgentRunUpdate.emit({
              conversationId: conversationDetail.ConversationID,
              conversationDetailId: conversationDetail.ID,
              agentRun: progressAgentRun,
              agentRunId: progressAgentRunId
            });
          } else if (progressAgentRunId && !capturedAgentRunId) {
            // Fallback: If we don't have the full object but have the ID, emit agentRunDetected
            // This will trigger a database query to load the agent run
            this.AgentRunDetected.emit({
              conversationId: conversationDetail.ConversationID,
              conversationDetailId: conversationDetail.ID,
              agentRunId: progressAgentRunId
            });
          }

          if (conversationDetail.Status === 'In-Progress') {
            conversationDetail.Message = progressText;
            // Server now saves progress - client only updates in-memory and emits for UI
            // (Prevents race condition where client's late save overwrites server's final Status)
            this.MessageSent.emit(conversationDetail);
          }
        }
      } catch (error) {
        console.warn('Failed to update progress in ConversationDetail:', error);
      }
    };
  }

  /**
   * Process the message through agents (multi-stage: Sage -> possible sub-agent)
   * Only called when there's no @mention and no implicit agent context.
   * {@link BeforeAgentTurn} has already fired — routing announces the turn before any row exists.
   *
   * @param branchId The turn's branch (null is Main).
   */
  private async processMessageThroughAgent(
    userMessage: MJConversationDetailEntity,
    mentionResult: MentionParseResult,
    branchId: string | null,
    edgePreDiscoveryHint: EdgePreDiscoveryHint | null = null
  ): Promise<void> {
    let conversationManagerMessage: MJConversationDetailEntity | null = null;

    // CRITICAL: Capture conversationId from user message at start
    // This prevents race condition when user switches conversations during async processing
    const conversationId = userMessage.ConversationID;

    try {
      const managerName = this.ConverationManagerAgent?.Name || 'Assistant';
      // The manager's reply shows as a local placeholder until the server creates the row and names it.
      conversationManagerMessage = await this.createReplyPlaceholder(conversationId, branchId, userMessage.ID, this.ConverationManagerAgent?.ID ?? null);

      // Use conversation manager to evaluate and route
      const result = await this.agentService.ProcessMessage(
        conversationId,
        userMessage,
        this.ConversationHistory,
        this.adoptReplyRow(conversationManagerMessage, {
          agentName: managerName,
          status: 'Evaluating message...',
          relatedMessageId: userMessage.ID,
          conversationId,
          conversationName: this.ConversationName
        }),
        this.createProgressCallback(conversationManagerMessage, managerName),
        this.AppContext,
        this.PlanModeEnabled, // per-request Plan Mode toggle
        this._pendingRequestedSkillIDs, // user-requested skills (/skill mentions)
        this.AllowedAgentIDs, // the agents the manager may delegate to
        this.AgentHistoryFrom, // the first moment of the conversation the run may read
        branchId,
        ...(edgePreDiscoveryHint ? ([edgePreDiscoveryHint] as const) : ([] as const)),
      );

      // Emit afterAgentTurn on the happy path only — the error/failure branch
      // immediately below handles its own cleanup and skips this emit.
      if (result && result.success) {
        this.emitAfterAgentTurn(conversationId, result);
      }

      if (!result || !result.success) {
        await this.applyAgentFailureToDetail(
          conversationManagerMessage,
          userMessage,
          managerName,
          result,
          'failed',
        );
        console.warn(`⚠️ ${managerName} failed:`, agentFailureMessage(result, 'Agent evaluation failed'));
        return;
      }

      // The server wrote the manager's reply; show it as the server left it before routing on.
      // A silent manager steps aside for a specialist and has no reply to announce.
      const announceCompletion = !!result.agentRun.Message && this.shouldAnnounceCompletion(result);
      await this.settleReply(conversationManagerMessage, `❌ ${managerName} could not start.`, announceCompletion);
      await this.routeConversationManagerResult(userMessage, result, conversationId, branchId, conversationManagerMessage);
    } catch (error) {
      console.error('❌ Error processing message through agents:', error);
      if (conversationManagerMessage) {
        await this.settleReply(conversationManagerMessage, `❌ Error: ${String(error)}`, false);
      }
      // Mark user message as complete
      await this.updateConversationDetail(userMessage, userMessage.Message, 'Complete');
    }
  }

  /**
   * Acts on the conversation manager's settled reply: a chat answer or silence (its reply is
   * hidden and the last agent may continue). Handoffs and task graphs execute server-side.
   */
  private async routeConversationManagerResult(
    userMessage: MJConversationDetailEntity,
    result: ExecuteAgentResult,
    conversationId: string,
    branchId: string | null,
    managerReply: MJConversationDetailEntity
  ): Promise<void> {
    if (result.agentRun.FinalStep === 'Chat' && result.agentRun.Message) {
      // Handle artifacts if any (but NOT task graphs - those are intermediate work products)
      // Server already created artifacts - just emit event to trigger UI reload
      if (result.payload && Object.keys(result.payload).length > 0) {
        this.emitArtifactReload(managerReply);
        this.MessageSent.emit(managerReply);
      }
      await this.updateConversationDetail(userMessage, userMessage.Message, 'Complete');
    } else if (result.agentRun.Message) {
      await this.updateConversationDetail(userMessage, userMessage.Message, 'Complete');
    } else {
      await this.hideReply(managerReply);
      await this.handleSilentObservation(userMessage, conversationId, branchId);
    }
  }

  /**
   * Saves the person's own message with its text and status (in MJ's chat, marking it Complete once its turn is
   * over). Never used for an agent's reply: only the server writes those, and the chat shows them with
   * {@link settleReply}.
   */
  protected async updateConversationDetail(convoDetail: MJConversationDetailEntity, message: string, status: 'In-Progress' | 'Complete' | 'Error', result?: ExecuteAgentResult): Promise<void> {
    // Mark as completing FIRST if status is Complete or Error
    // This ensures task cleanup happens even if we return early due to guard clause
    if (status === 'Complete' || status === 'Error') {
      this.markMessageComplete(convoDetail, this.shouldAnnounceCompletion(result));
    }

    // Race condition guard: Before writing Error *or* In-Progress, reload from DB.
    // The In-Progress disconnect branch is the path that most needs this: a dropped
    // socket leaves the in-memory Status stale (still In-Progress from creation), and
    // without a reload we can overwrite a server Complete with the "still running"
    // placeholder. If the server already finished, emit that record and stop the timer.
    if ((status === 'Error' || status === 'In-Progress') && convoDetail.ID) {
      await convoDetail.Load(convoDetail.ID);
      if (convoDetail.Status === 'Complete' || convoDetail.Status === 'Error') {
        this.markMessageComplete(convoDetail, this.shouldAnnounceCompletion(result));
        this.MessageSent.emit(convoDetail);
        return;
      }
    }

    // Guard clause: Don't re-save if already complete/errored (prevents duplicate saves)
    // Task has already been removed by markMessageComplete() above
    if (convoDetail.Status === 'Complete' || convoDetail.Status === 'Error') {
      return; // Already complete, no need to save again
    }

    const maxAttempts = 2;
    let attempts = 0, done = false;
    while (attempts < maxAttempts && !done) {
      // Set response form and command fields before saving
      if (result?.responseForm) {
        convoDetail.ResponseForm = JSON.stringify(result.responseForm);
      }
      if (result?.actionableCommands) {
        convoDetail.ActionableCommands = JSON.stringify(result.actionableCommands);
      }
      if (result?.automaticCommands) {
        convoDetail.AutomaticCommands = JSON.stringify(result.automaticCommands);
      }

      convoDetail.Message = message;
      convoDetail.Status = status;

      await convoDetail.Save();

      if (convoDetail.Message === message && convoDetail.Status === status) {
        done = true;
        this.MessageSent.emit(convoDetail);
      }
      else {
        console.warn(`   ⚠️ ConversationDetail update attempt ${attempts + 1} did not persist. ${attempts + 1 < maxAttempts ? 'Retrying...' : 'Giving up.'}`);
      }
      attempts++;
    }

    // Clean up completion timestamp after delay
    if (status === 'Complete' || status === 'Error') {
      this.cleanupCompletionTimestamp(convoDetail.ID);
    }
  }

  /**
   * Load previous payload for an agent from its most recent OUTPUT artifact.
   *
   * Resolved by QUERY rather than by scanning `conversationHistory`. That array is now the
   * loaded transcript WINDOW, not the full conversation, so a scan silently misses any
   * artifact below the window's oldest row — and a null payload is a legal agent input, so
   * the miss surfaces as the agent regenerating from scratch instead of modifying. Covers
   * system-visibility artifacts (Agent Manager and friends) for free: the query filters on
   * Direction, not on Visibility. Only the path of `branchId` (null is Main) is read.
   */
  private async loadPreviousPayloadForAgent(agentId: string, branchId: string | null): Promise<{
    payload: Record<string, unknown> | null;
    artifactInfo: {artifactId: string; versionId: string; versionNumber: number} | null;
  }> {
    if (!this.ConversationId) {
      return { payload: null, artifactInfo: null };
    }

    const source = await this.agentService.FindLatestAgentOutputVersion(this.ConversationId, agentId, this.AgentHistoryFrom, branchId);
    if (!source || source.payload == null) {
      LogStatusEx({ message: `📦 No previous payload found for agent ${agentId}`, verboseOnly: true });
      return { payload: null, artifactInfo: null };
    }

    LogStatusEx({ message: `📦 Loaded previous payload for agent ${agentId} from artifact version ${source.versionId}`, verboseOnly: true });
    return {
      payload: source.payload,
      artifactInfo: {
        artifactId: source.artifactId,
        versionId: source.versionId,
        versionNumber: source.versionNumber
      }
    };
  }

  /**
   * Shows a delegate's successful reply as the server wrote it, reloads its artifacts (the server
   * may have created some even when the result payload is empty, e.g. a remote stage server), and
   * completes the user's message.
   */
  private async showDelegateReply(reply: MJConversationDetailEntity, userMessage: MJConversationDetailEntity, result: ExecuteAgentResult): Promise<void> {
    await this.settleReply(reply, '❌ The agent could not start.', this.shouldAnnounceCompletion(result));
    this.emitArtifactReload(reply);
    this.MessageSent.emit(reply);
    await this.updateConversationDetail(userMessage, userMessage.Message, 'Complete');
  }

  /**
   * Handle silent observation - when Sage stays silent,
   * check if we should continue with the last agent for iterative refinement
   *
   * @param branchId The turn's branch (null is Main).
   */
  private async handleSilentObservation(
    userMessage: MJConversationDetailEntity,
    conversationId: string,
    branchId: string | null
  ): Promise<void> {
    // Find the last AI message (excluding Sage) this turn may read
    const lastAIMessage = this.findLastNonSageReply();

    if (!lastAIMessage || !lastAIMessage.AgentID) {
      // No previous specialist agent - just mark user message as complete
      LogStatusEx({ message: '🔇 No previous specialist agent found - marking complete', verboseOnly: true });
      await this.updateConversationDetail(userMessage, userMessage.Message, 'Complete');
      return;
    }

    if (!IsAgentAllowed(lastAIMessage.AgentID, this.AllowedAgentIDs)) {
      LogStatusEx({ message: '🔇 Previous specialist agent is not allowed in this chat - marking complete', verboseOnly: true });
      await this.updateConversationDetail(userMessage, userMessage.Message, 'Complete');
      return;
    }

    // Load the agent entity to get its name
    const previousAgent = AIEngineBase.Instance.ReadableAgents.find(a => UUIDsEqual(a.ID, lastAIMessage.AgentID));
    if (!previousAgent) {
      console.warn('⚠️ Could not load previous agent - marking complete');
      await this.updateConversationDetail(userMessage, userMessage.Message, 'Complete');
      return;
    }

    const agentName = previousAgent.Name || 'Agent';

    let previousPayload: Record<string, unknown> | null = null;
    let previousArtifactInfo: {artifactId: string; versionId: string; versionNumber: number} | null = null;

    // Resolved by QUERY, not from the window's artifact maps: `lastAIMessage` can sit inside
    // the loaded window while its artifact does not, and this path silently degrades to a
    // null payload when the lookup misses.
    const source = await this.agentService.FindLatestAgentOutputVersion(
      conversationId, lastAIMessage.AgentID, this.AgentHistoryFrom, branchId
    );
    if (source && source.payload != null) {
      previousPayload = source.payload;
      previousArtifactInfo = {
        artifactId: source.artifactId,
        versionId: source.versionId,
        versionNumber: source.versionNumber
      };
      LogStatusEx({ message: '📦 Loaded previous OUTPUT artifact as payload for continuity', verboseOnly: true, additionalArgs: [previousArtifactInfo] });
    }

    // The manager's line "Continuing with X for refinement..." and the continuing agent's reply, threaded under it,
    // both written by the server. Until it acknowledges the run they show as local placeholders.
    const managerId = this.ConverationManagerAgent?.ID ?? null;
    const announcement = managerId
      ? await this.createReplyPlaceholder(conversationId, branchId, userMessage.ID, managerId, { Message: ContinuationAnnouncementText(agentName), Status: 'Complete' })
      : undefined;
    const reply = await this.createReplyPlaceholder(conversationId, branchId, announcement?.ID ?? userMessage.ID, lastAIMessage.AgentID);
    const threading: SubAgentThreading | null =
      managerId || branchId
        ? {
            ...(managerId ? { AnnouncedByAgentId: managerId } : {}),
            ...(branchId ? { ReplyBranchId: branchId } : {}),
          }
        : null;

    try {
      // Invoke the agent with the previous payload
      const continuityResult = await this.agentService.invokeSubAgent(
        agentName,
        conversationId,
        userMessage,
        this.ConversationHistory,
        'Continuing previous work based on user feedback',
        this.adoptReplyRow(reply, { agentName, status: 'Processing refinement...', relatedMessageId: userMessage.ID, conversationId, conversationName: this.ConversationName }, announcement),
        previousPayload,
        this.createProgressCallback(reply, agentName),
        previousArtifactInfo?.artifactId,
        previousArtifactInfo?.versionId,
        undefined, // configurationPresetId not used in this path
        this.AppContext, // Embedder-supplied app/form context
        this.PlanModeEnabled, // per-request Plan Mode toggle
        this._pendingRequestedSkillIDs, // user-requested skills (/skill mentions)
        this.AgentHistoryFrom, // the first moment of the conversation the run may read
        threading,
      );

      if (continuityResult && continuityResult.success) {
        await this.showDelegateReply(reply, userMessage, continuityResult);
      } else {
        await this.applyAgentFailureToDetail(reply, userMessage, agentName, continuityResult, 'failed during refinement');
      }
    } catch (error) {
      console.error(`❌ Error in agent continuity with ${agentName}:`, error);
      await this.applyAgentFailureToDetail(
        reply,
        userMessage,
        agentName,
        { success: false, errorMessage: error instanceof Error ? error.message : String(error) } as ExecuteAgentResult,
        'encountered an error',
      );
    }
  }
 

  /**
   * Invoke an agent directly when mentioned with @ symbol
   * Bypasses Sage completely - no status messages
   *
   * @param branchId The turn's branch (null is Main).
   */
  private async invokeAgentDirectly(
    userMessage: MJConversationDetailEntity,
    agentMention: Mention,
    conversationId: string,
    branchId: string | null
  ): Promise<void> {
    const agentName = agentMention.name;

    // Declare agentResponseMessage outside try block so it's accessible in catch
    let agentResponseMessage: MJConversationDetailEntity | undefined = undefined;

    try {
      // User message is sent successfully - mark complete immediately
      // (No UI uses User message 'In-Progress' - only AI messages need that status)
      userMessage.Status = 'Complete';
      await userMessage.Save();
      this.MessageSent.emit(userMessage);

      // Look up the agent to get its ID
      const agent = AIEngineBase.Instance.ReadableAgents.find(a => a.Name === agentName);

      // The reply shows as a local placeholder until the server creates the row and names it.
      agentResponseMessage = await this.createReplyPlaceholder(conversationId, branchId, userMessage.ID, agent?.ID ?? null);

      // Load previous payload if agent has been invoked before
      const { payload: previousPayload, artifactInfo } = agent?.ID
        ? await this.loadPreviousPayloadForAgent(agent.ID, branchId)
        : { payload: null, artifactInfo: null };

      // Resolve preset: explicit chip preset wins, else mode picker preset if it belongs to the mentioned agent.
      const configurationPresetId = this.resolveMentionConfigurationPresetId(agentMention, agent?.ID ?? agentMention.id) ?? undefined;

      // Invoke the agent directly
      const result = await this.agentService.invokeSubAgent(
        agentName,
        conversationId,
        userMessage,
        this.ConversationHistory,
        `User mentioned agent directly with @${agentName}`,
        this.adoptReplyRow(agentResponseMessage, { agentName, status: 'Processing...', relatedMessageId: userMessage.ID, conversationId, conversationName: this.ConversationName }),
        previousPayload, // Pass previous payload for continuity
        this.createProgressCallback(agentResponseMessage, agentName),
        artifactInfo?.artifactId,
        artifactInfo?.versionId,
        configurationPresetId, // Pass configuration preset ID
        this.AppContext, // Embedder-supplied app/form context
        this.PlanModeEnabled, // per-request Plan Mode toggle
        this._pendingRequestedSkillIDs, // user-requested skills (/skill mentions)
        this.AgentHistoryFrom, // the first moment of the conversation the run may read
        branchId ? { ReplyBranchId: branchId } : null,
      );

      if (result && result.success) {
        this.emitAfterAgentTurn(conversationId, result);
        await this.settleReply(agentResponseMessage, `❌ **${agentName}** could not start.`, this.shouldAnnounceCompletion(result));

        // Normal chat response (handoffs and task graphs now execute server-side in AgentRunner)
        // Server created artifacts - emit event to trigger UI reload
        if (result.payload && Object.keys(result.payload).length > 0) {
          this.emitArtifactReload(agentResponseMessage);
          this.MessageSent.emit(agentResponseMessage);
        }

        // Mark user message as complete
        await this.updateConversationDetail(userMessage, userMessage.Message, 'Complete');
      } else {
        await this.applyAgentFailureToDetail(agentResponseMessage, userMessage, agentName, result);
      }
    } catch (error) {
      console.error(`❌ Error invoking mentioned agent ${agentName}:`, error);

      if (agentResponseMessage) {
        await this.applyAgentFailureToDetail(
          agentResponseMessage,
          userMessage,
          agentName,
          { success: false, errorMessage: error instanceof Error ? error.message : String(error) } as ExecuteAgentResult,
        );
      } else {
        await this.updateConversationDetail(userMessage, userMessage.Message, 'Complete');
      }
    }
  }

  /**
   * Resolves the configuration preset for an implicit continuation turn on `agentId` using
   * `ResolveConversationAgentPreset`. Uses `this.AgentConfigurationPresetId` only when that
   * preset belongs to `agentId` (`preset.AgentID`), else falls back to `agentId`'s resolved preset.
   */
  private async resolveContinuationPresetForAgent(
    conversationId: string,
    agentId: string,
    branchId: string | null
  ): Promise<string | undefined> {
    const resolved = await ResolveConversationAgentPreset({
      ConversationID: conversationId,
      AgentID: agentId,
      BranchID: branchId,
      ContextUser: this.CurrentUser,
      Provider: this.ProviderToUse,
    });
    if (resolved?.Preset?.ID && resolved.Source !== 'Default') {
      return resolved.Preset.ID;
    }

    const headerPresetId = this.headerPresetForAgent(agentId);
    if (headerPresetId) {
      return headerPresetId;
    }

    return resolved?.Preset?.ID ?? undefined;
  }

  /**
   * Resolves the configuration preset ID for a `@Mention` turn:
   * 1. Explicit inline preset carried on the mention/chip (`mention.configurationId`) always wins;
   * 2. Otherwise falls back to the composer mode picker's `AgentConfigurationPresetId` when it
   *    belongs to `agentId` (or its `BaseAgentID` inheritance chain);
   * 3. Otherwise `null` so the server uses the mentioned agent's default configuration.
   */
  private resolveMentionConfigurationPresetId(mention: Mention | null, agentId: string): string | null {
    if (mention?.configurationId) {
      return mention.configurationId;
    }
    return this.headerPresetForAgent(agentId) ?? null;
  }

  /**
   * Returns `this.AgentConfigurationPresetId` only when it belongs to `agentId`
   * (directly or via its `BaseAgentID` inheritance chain).
   */
  private headerPresetForAgent(agentId: string): string | undefined {
    const candidateId = this.AgentConfigurationPresetId;
    if (!candidateId) {
      return undefined;
    }
    const allForAgent = AIEngineBase.Instance.GetAgentConfigurationPresets(agentId, false);
    const chain = AIEngineBase.Instance.GetAgentInheritanceChain?.(agentId) ?? [];
    const validOwnerIds = new UUIDSet(chain.length > 0 ? chain.map(a => a.ID) : [agentId]);
    const matched = (allForAgent ?? []).find(
      p => UUIDsEqual(p.ID, candidateId) && (!p.AgentID || validOwnerIds.Has(p.AgentID))
    );
    return matched?.ID ?? undefined;
  }

  /**
   * Continue with the same agent from previous message (implicit continuation)
   * Bypasses Sage - no status messages
   *
   * @param branchId The turn's branch (null is Main).
   * @param targetArtifactVersionId Optional specific artifact version to use as payload (from intent check)
   */
  private async continueWithAgent(
    userMessage: MJConversationDetailEntity,
    agentId: string,
    conversationId: string,
    branchId: string | null,
    targetArtifactVersionId?: string
  ): Promise<void> {
    // Load the agent entity to get its name
    const agent = AIEngineBase.Instance.ReadableAgents.find(a => UUIDsEqual(a.ID, agentId));
    if (!agent) {
      if (!IsAgentAllowed(this.ConverationManagerAgent?.ID, this.AllowedAgentIDs)) {
        console.warn('⚠️ Could not load agent for continuation, and Sage is not allowed in this chat');
        await this.finishWithoutAgentTurn(userMessage, 'Declined');
        return;
      }
      console.warn('⚠️ Could not load agent for continuation - falling back to Sage');
      await this.processMessageThroughAgent(userMessage, { mentions: [], agentMention: null, userMentions: [], entityMentions: [], skillMentions: [] }, branchId);
      return;
    }

    const agentName = agent.Name || 'Agent';

    let previousPayload: Record<string, unknown> | null = null;
    let previousArtifactInfo: {artifactId: string; versionId: string; versionNumber: number} | null = null;

    // Use targetArtifactVersionId if specified (from intent check).
    // Resolved by ID against the database, not against artifactsByDetailId: the intent check
    // may well have named a version attached to a message BELOW the loaded window, which is
    // precisely when continuity matters and precisely what the window's maps cannot see.
    if (targetArtifactVersionId) {
      const target = await this.agentService.FindArtifactVersionById(targetArtifactVersionId);
      if (target && target.payload != null) {
        previousPayload = target.payload;
        previousArtifactInfo = {
          artifactId: target.artifactId,
          versionId: target.versionId,
          versionNumber: target.versionNumber
        };
        LogStatusEx({ message: '📦 Loaded target artifact version as payload', verboseOnly: true, additionalArgs: [previousArtifactInfo] });
      } else {
        console.warn('⚠️ Could not load target artifact version:', targetArtifactVersionId);
      }
    }

    // Resolve a preset for the continued agent via ResolveConversationAgentPreset (which checks
    // @mention pins first, then user settings, then the agent's default preset).
    // The header mode-picker selection (this.AgentConfigurationPresetId) is used only when it
    // belongs to this agent (preset.AgentID === agentId); otherwise the agent's own default
    // preset is resolved so a pre-handoff picker selection from another agent never leaks.
    const previousConfigurationId = await this.resolveContinuationPresetForAgent(conversationId, agentId, branchId);

    // Fall back to searching through all agent messages for an artifact
    // This ensures payload continuity even after clarifying exchanges without artifacts
    // Fall back to this agent's newest OUTPUT artifact when the intent check named no
    // version (or named one that no longer resolves). Queried, not scanned: the array this
    // used to walk is the loaded window, so the artifact it is looking for is exactly the
    // one most likely to be missing from it.
    if (!previousPayload) {
      const source = await this.agentService.FindLatestAgentOutputVersion(conversationId, agentId, this.AgentHistoryFrom, branchId);
      if (source && source.payload != null) {
        previousPayload = source.payload;
        previousArtifactInfo = {
          artifactId: source.artifactId,
          versionId: source.versionId,
          versionNumber: source.versionNumber
        };
        LogStatusEx({ message: '📦 Loaded artifact as payload for continuation', verboseOnly: true, additionalArgs: [previousArtifactInfo] });
      } else {
        LogStatusEx({ message: `📦 No artifact found for agent ${agentId} in this conversation`, verboseOnly: true });
      }
    }

    // Execute the agent with the gathered context
    await this.executeAgentContinuation(
      userMessage,
      agentId,
      agentName,
      conversationId,
      branchId,
      previousPayload,
      previousArtifactInfo,
      previousConfigurationId
    );
  }

  /**
   * Executes agent continuation with all context already gathered.
   * This is the shared execution logic used by both continueWithAgent and direct Sage config path.
   *
   * @param userMessage The user's message entity
   * @param agentId The agent ID to invoke
   * @param agentName The agent's display name
   * @param conversationId The conversation ID
   * @param branchId The turn's branch (null is Main); the reply row is written there
   * @param previousPayload Optional payload from previous artifact
   * @param previousArtifactInfo Optional artifact info (id, versionId, versionNumber)
   * @param configurationId Optional configuration preset ID to use
   */
  private async executeAgentContinuation(
    userMessage: MJConversationDetailEntity,
    agentId: string,
    agentName: string,
    conversationId: string,
    branchId: string | null,
    previousPayload: Record<string, unknown> | null,
    previousArtifactInfo: {artifactId: string; versionId: string; versionNumber: number} | null,
    configurationId?: string
  ): Promise<void> {
    // Declare agentResponseMessage outside try block so it's accessible in catch
    let agentResponseMessage: MJConversationDetailEntity | undefined = undefined;

    try {
      // User message is sent successfully - mark complete immediately
      // (No UI uses User message 'In-Progress' - only AI messages need that status)
      userMessage.Status = 'Complete';
      await userMessage.Save();
      this.MessageSent.emit(userMessage);

      // The reply shows as a local placeholder until the server creates the row and names it.
      agentResponseMessage = await this.createReplyPlaceholder(conversationId, branchId, userMessage.ID, agentId);

      // Invoke the agent directly (continuation) with previous payload if available.
      // `this.appContext` is forwarded so direct-routed sub-agents (e.g. Form
      // Builder via [defaultAgentId]) see the embedder's ActiveForm/Schema/
      // OverrideID block in their prompt — same flow Sage gets via
      // `processMessage`.
      const result = await this.agentService.invokeSubAgent(
        agentName,
        conversationId,
        userMessage,
        this.ConversationHistory,
        'Continuing previous conversation with user',
        this.adoptReplyRow(agentResponseMessage, { agentName, status: 'Processing...', relatedMessageId: userMessage.ID, conversationId, conversationName: this.ConversationName }),
        previousPayload, // Pass previous OUTPUT artifact payload for continuity
        this.createProgressCallback(agentResponseMessage, agentName),
        previousArtifactInfo?.artifactId,
        previousArtifactInfo?.versionId,
        configurationId, // Pass configuration for continuity
        this.AppContext, // Embedder-supplied app/form context
        this.PlanModeEnabled, // per-request Plan Mode toggle
        this._pendingRequestedSkillIDs, // user-requested skills (/skill mentions)
        this.AgentHistoryFrom, // the first moment of the conversation the run may read
        branchId ? { ReplyBranchId: branchId } : null,
      );

      if (result && result.success) {
        this.emitAfterAgentTurn(conversationId, result);
        await this.settleReply(agentResponseMessage, `❌ **${agentName}** could not start.`, this.shouldAnnounceCompletion(result));

        // Server created artifacts (handles versioning) - emit event to trigger UI reload
        if (result.payload && Object.keys(result.payload).length > 0) {
          this.emitArtifactReload(agentResponseMessage);
          this.MessageSent.emit(agentResponseMessage);
        }

        // Mark user message as complete
        await this.updateConversationDetail(userMessage, userMessage.Message, 'Complete');
      } else {
        await this.applyAgentFailureToDetail(agentResponseMessage, userMessage, agentName, result);
      }
    } catch (error) {
      console.error(`❌ Error continuing with agent ${agentName}:`, error);

      if (agentResponseMessage) {
        await this.applyAgentFailureToDetail(
          agentResponseMessage,
          userMessage,
          agentName,
          { success: false, errorMessage: error instanceof Error ? error.message : String(error) } as ExecuteAgentResult,
        );
      } else {
        await this.updateConversationDetail(userMessage, userMessage.Message, 'Complete');
      }
    }
  }

  /**
   * Names the conversation from its first message via the SHARED naming helper
   * ({@link GenerateAndApplyConversationName}) — the same implementation the realtime
   * session path uses. This wrapper keeps the composer-specific concerns local:
   * mention stripping and the sidebar rename animation event.
   */
  private async nameConversation(message: string, conversationId: string): Promise<void> {
    // Convert message to plain text (strips JSON-encoded mentions like @{"id":"...","name":"Sage"} to @Sage)
    const plainTextMessage = this.mentionParser.toPlainText(
      message,
      this.mentionAutocomplete.getAvailableAgents(),
      this.mentionAutocomplete.getAvailableUsers()
    );

    // Use the captured conversationId (not this.conversationId): naming runs fire-and-forget
    // in the background, so the user may have swapped conversations before it resolves.
    const result = await GenerateAndApplyConversationName({
      ConversationId: conversationId,
      MessageText: plainTextMessage,
      Provider: this.ProviderToUse as GraphQLDataProvider,
      CurrentUser: this.CurrentUser
    });

    if (result) {
      // Emit event for animation in conversation list
      this.ConversationRenamed.emit({
        conversationId,
        name: result.Name,
        description: result.Description
      });
      LogStatusEx({ message: `✅ Conversation renamed to: "${result.Name}"`, verboseOnly: true });
    }
  }

  /**
   * An unsaved, local "Starting…" reply, shown from the moment the turn starts until the server
   * acknowledges the run and names the reply row it created. The chat never writes an agent's
   * reply: only the server does (A19). The placeholder is never saved; {@link adoptReplyRow}
   * turns it into the server's row.
   */
  private async createReplyPlaceholder(
    conversationId: string,
    branchId: string | null,
    parentId: string,
    agentId: string | null,
    line: { Message: string; Status: MJConversationDetailEntity['Status'] } = { Message: '⏳ Starting...', Status: 'In-Progress' }
  ): Promise<MJConversationDetailEntity> {
    const placeholder = await this.dataCache.createConversationDetail(this.CurrentUser);
    placeholder.ConversationID = conversationId;
    placeholder.BranchID = branchId; // the server writes the reply on its message's branch; the placeholder shows there too
    placeholder.Role = 'AI';
    placeholder.Message = line.Message;
    placeholder.ParentID = parentId;
    placeholder.Status = line.Status;
    placeholder.HiddenToUser = false;
    placeholder.AgentID = agentId;
    this.MessageSent.emit(placeholder);
    return placeholder;
  }

  /**
   * The acknowledgement callback for a placeholder's run. When the server accepts the run it names
   * the reply row it created: the placeholder takes that row's ID and creation time (so the bubble's
   * timer starts when the server's row did), and the turn's active task is keyed by that ID, which
   * is what its progress and completion carry. Runs synchronously, before any progress is routed.
   */
  private adoptReplyRow(
    placeholder: MJConversationDetailEntity,
    task: Omit<ActiveTask, 'id' | 'startTime' | 'conversationDetailId'>,
    announcement?: MJConversationDetailEntity
  ): (reply: AgentReplyAcknowledgement) => void {
    return (reply) => {
      if (announcement && reply.AnnouncementDetailId) {
        this.adoptRow(announcement, reply.AnnouncementDetailId, reply.CreatedAt);
      }
      this.adoptRow(placeholder, reply.ConversationDetailId, reply.CreatedAt);
      this.activeTasks.add({ ...task, conversationDetailId: reply.ConversationDetailId });
    };
  }

  /** Makes a local placeholder the server's row: its ID and creation time. Synchronous, so nothing routes in between. */
  private adoptRow(placeholder: MJConversationDetailEntity, id: string, createdAt: Date): void {
    void placeholder.LoadFromData({ ...placeholder.GetAll(), ID: id, __mj_CreatedAt: createdAt }, true);
    this.MessageSent.emit(placeholder);
  }

  /**
   * A settled reply may be a handoff to another agent or a question the server announces
   * separately. Chat and AwaitingFeedback alone also occur on ordinary answers.
   */
  private shouldAnnounceCompletion(result?: ExecuteAgentResult | null): boolean {
    return !result?.feedbackRequestId && !result?.handoff;
  }

  /**
   * Shows a reply as the server left it once its run has returned. The server wrote the reply's
   * text and status (the chat no longer saves it), so the row is reloaded. A row still In-Progress
   * is watched until the server settles it. A placeholder the server never acknowledged has no row:
   * it is marked failed on screen only, with `failureText`, and never saved.
   */
  private async settleReply(reply: MJConversationDetailEntity, failureText: string, announceCompletion: boolean): Promise<void> {
    if (!reply.IsSaved) {
      this.markMessageComplete(reply, announceCompletion);
      reply.Status = 'Error';
      reply.Message = failureText;
      this.MessageSent.emit(reply);
      this.cleanupCompletionTimestamp(reply.ID);
      return;
    }
    await reply.Load(reply.ID);
    if (reply.Status === 'In-Progress') {
      this.MessageSent.emit(reply);
      this.startInFlightDetailWatch(reply, announceCompletion);
      return;
    }
    this.markMessageComplete(reply, announceCompletion);
    this.MessageSent.emit(reply);
    this.cleanupCompletionTimestamp(reply.ID);
  }

  /**
   * Hides a reply from the transcript (bookkeeping a person may still write; what the reply says
   * stays the server's). Used for a manager's silent turn and for a delegate's failed first attempt
   * once its retry takes over.
   */
  private async hideReply(reply: MJConversationDetailEntity): Promise<void> {
    reply.HiddenToUser = true;
    if (reply.IsSaved && !(await reply.Save())) {
      console.warn(`Could not hide reply ${reply.ID}:`, reply.LatestResult?.CompleteMessage);
    }
    this.MessageSent.emit(reply);
  }

  /**
   * Shows an agent failure on the reply bubble.
   *
   * The server writes the reply, failures included (the chat never saves it), so this reloads the
   * row the server wrote. A dropped HTTP/WebSocket path after the server ACKed the run may leave the
   * run still executing: the bubble then says so, on screen only, and {@link startInFlightDetailWatch}
   * follows the row until the server writes a terminal status. A placeholder the server never
   * acknowledged shows the failure on screen only.
   *
   * A run in AwaitingFeedback/Paused is not a failure at all — the agent asked this user a
   * question, or is parked on a workflow. It only reaches here because the envelope says
   * `success: false`, and because such a run usually carries no ErrorMessage it used to render as
   * "❌ failed — Unknown error": a verdict the server never returned. That branch surfaces the
   * agent's question and completes the bubble instead.
   *
   * Always completes the user message — the user turn finished regardless of what the agent is doing.
   */
  private async applyAgentFailureToDetail(
    agentResponseMessage: MJConversationDetailEntity,
    userMessage: MJConversationDetailEntity,
    agentName: string,
    result: ExecuteAgentResult | null | undefined,
    failedVerb = 'failed',
  ): Promise<void> {
    const disposition = agentFailureDisposition(result);
    if (disposition.status === 'Awaiting-Input') {
      // Complete, not Error: the turn is over (the timer must stop) and the agent's question is
      // the reply. `result` is passed through so any ResponseForm the agent attached to its
      // question still renders. The user's answer resumes the run, which re-enters
      // AgentStateService's active set as Running.
      await this.updateConversationDetail(
        agentResponseMessage,
        disposition.message || `**${agentName}** needs more information to continue — please reply with details.`,
        'Complete',
        result ?? undefined,
      );
      await this.updateConversationDetail(userMessage, userMessage.Message, 'Complete');
      return;
    }
    const announceCompletion = this.shouldAnnounceCompletion(result);
    if (disposition.status === 'In-Progress' && agentResponseMessage.IsSaved) {
      await agentResponseMessage.Load(agentResponseMessage.ID);
      if (agentResponseMessage.Status === 'In-Progress') {
        agentResponseMessage.Message = `⏳ **${agentName}** is still running on the server.\n\n${disposition.message}`;
        this.MessageSent.emit(agentResponseMessage);
        this.startInFlightDetailWatch(agentResponseMessage, announceCompletion);
      } else {
        this.markMessageComplete(agentResponseMessage, announceCompletion);
        this.MessageSent.emit(agentResponseMessage);
      }
    } else {
      await this.settleReply(agentResponseMessage, `❌ **${agentName}** ${failedVerb}\n\n${disposition.message}`, announceCompletion);
    }
    await this.updateConversationDetail(userMessage, userMessage.Message, 'Complete');
  }

  private startInFlightDetailWatch(detail: MJConversationDetailEntity, announceCompletion: boolean): void {
    if (!detail.ID) {
      return;
    }
    this.stopInFlightDetailWatch(detail.ID);
    this.scheduleInFlightDetailPoll(detail, 0, announceCompletion);
  }

  private scheduleInFlightDetailPoll(detail: MJConversationDetailEntity, step: number, announceCompletion: boolean): void {
    const delays = MessageInputComponent.IN_FLIGHT_WATCH_BACKOFF_MS;
    const delay = delays[Math.min(step, delays.length - 1)];
    const handle = setTimeout(() => {
      void this.pollInFlightDetail(detail, step, announceCompletion);
    }, delay);
    this.inFlightWatches.set(detail.ID, handle);
  }

  private async pollInFlightDetail(detail: MJConversationDetailEntity, step: number, announceCompletion: boolean): Promise<void> {
    if (!this.inFlightWatches.has(detail.ID)) {
      return;
    }
    try {
      await detail.Load(detail.ID);
      if (detail.Status === 'Complete' || detail.Status === 'Error') {
        this.stopInFlightDetailWatch(detail.ID);
        this.markMessageComplete(detail, announceCompletion);
        this.MessageSent.emit(detail);
        return;
      }
    } catch (e) {
      console.warn(`[InFlightWatch] Failed to reload conversation detail ${detail.ID}:`, e);
    }
    if (!this.inFlightWatches.has(detail.ID)) {
      return;
    }
    this.scheduleInFlightDetailPoll(detail, step + 1, announceCompletion);
  }

  private stopInFlightDetailWatch(detailId: string): void {
    const handle = this.inFlightWatches.get(detailId);
    if (handle) {
      clearTimeout(handle);
      this.inFlightWatches.delete(detailId);
    }
  }

  private clearInFlightWatches(): void {
    for (const handle of this.inFlightWatches.values()) {
      clearTimeout(handle);
    }
    this.inFlightWatches.clear();
  }

  /**
   * Marks a conversation detail as complete and records timestamp to prevent race conditions
   * Emits event to parent to refresh agent run data from database
   */
  private markMessageComplete(conversationDetail: MJConversationDetailEntity, announceCompletion: boolean): void {
    const now = Date.now();
    this.completionTimestamps.set(conversationDetail.ID, now);
    this.stopInFlightDetailWatch(conversationDetail.ID);

    // Unregister streaming callback for this message (no more updates needed)
    const callback = this.registeredCallbacks.get(conversationDetail.ID);
    if (callback) {
      this.streamingService.unregisterMessageCallback(conversationDetail.ID, callback);
      this.registeredCallbacks.delete(conversationDetail.ID);
      LogStatusEx({ message: `[MarkComplete] Unregistered streaming callback for completed message ${conversationDetail.ID}`, verboseOnly: true });
    }

    // Remove task from active tasks if it exists
    const task = this.activeTasks.getByConversationDetailId(conversationDetail.ID);
    if (task) {
      LogStatusEx({
        message: `✅ Task found for message ${conversationDetail.ID} - removing from active tasks:`,
        additionalArgs: [{
          taskId: task.id,
          agentName: task.agentName,
          conversationId: task.conversationId,
          conversationName: task.conversationName
        }],
        verboseOnly: true,
      });

      this.activeTasks.remove(task.id);

      // Show toast only if the user isn't currently viewing this conversation.
      // If they're watching, the inline completion is sufficient.
      const isConvoVisible = UUIDsEqual(this.bridge.ActiveConversationID$.value, task.conversationId)
        && (this.bridge.OverlayActive$.value || this.bridge.WorkspaceActive$.value);
      if (announceCompletion && !isConvoVisible) {
        // The server announces the same completion through its Agent Completion notification
        // (when the run produced an artifact); the shared dedupe key folds the two into one
        // toast, and this wording — the later of the two — is what stays on screen.
        const agent = task.agentId
          ? AIEngineBase.Instance.ReadableAgents.find(a => UUIDsEqual(a.ID, task.agentId))
          : undefined;
        // The task carries the name from send time; the engine has the current one (the
        // first exchange auto-names the conversation). The placeholder a brand-new
        // conversation starts with is not a name worth announcing.
        const currentName = this.engine.Conversations.find(c => UUIDsEqual(c.ID, task.conversationId))?.Name
          ?? task.conversationName;
        const conversationName = currentName && currentName !== 'New Conversation' ? currentName : null;
        const conversationId = task.conversationId ?? conversationDetail.ConversationID;
        const messageId = conversationDetail.ID;
        const AGENT_COMPLETION_DEDUPE_WINDOW_MS = 8000; // Matches MJNotificationService push dedupe window to prevent duplicate agent-completion toasts
        MJNotificationService.Instance?.CreateRichNotification({
          title: `${task.agentName} finished`,
          message: conversationName ? `in ${conversationName}` : null,
          imageUrl: agent?.LogoURL ?? null,
          iconClass: agent?.IconClass ?? 'fa-solid fa-robot',
          hideAfter: 5000,
          dedupeKey: `agent-completion:${NormalizeUUID(conversationId ?? task.id)}`,
          dedupeWindowMs: AGENT_COMPLETION_DEDUPE_WINDOW_MS,
          context: {
            conversationId,
            messageId,
            agentId: task.agentId,
            agentName: task.agentName
          },
          onClick: conversationId
            ? () => {
                const notifSvc = MJNotificationService.Instance;
                if (notifSvc?.OnPushNotificationClick) {
                  notifSvc.OnPushNotificationClick({
                    conversationId,
                    ...(messageId ? { messageId } : {}),
                  });
                } else {
                  this.bridge.NavigateToConversation({
                    ConversationID: conversationId,
                    ...(messageId ? { MessageID: messageId } : {}),
                  });
                }
              }
            : undefined
        });
      }
    } else {
      // verboseOnly, and no longer a warning. A turn registers ONE task, against whichever message
      // its flow chose — activeTasks.add() is called with the user message, a Sage delegation
      // message, a status message or the agent response depending on the path — while this method
      // runs for EVERY message in the turn reaching Complete or Error. Most calls therefore land
      // here, so it is the normal case rather than the lifecycle race the old text described
      // ("task may have been removed prematurely or not added"). Kept for tracing, off by default.
      LogStatusEx({ message: `[MarkComplete] No task registered against completed message ${conversationDetail.ID} — expected for any message that did not start the turn`, verboseOnly: true });
    }

    // Emit completion event to parent so it can refresh agent run data
    this.MessageComplete.emit({
      conversationId: conversationDetail.ConversationID,
      conversationDetailId: conversationDetail.ID,
      agentId: conversationDetail.AgentID || undefined
    });
  }

  /**
   * Emit an artifact-reload signal for {@link detail}. The artifact metadata fields are
   * placeholders — the parent reloads the real artifacts from the DB; the only fields it
   * consumes are conversationDetailId and conversationId (the latter lets it drop events from
   * a background conversation after a conversation swap). conversationId is taken from the
   * detail entity's immutable ConversationID, never this.conversationId.
   */
  private emitArtifactReload(detail: MJConversationDetailEntity): void {
    this.ArtifactCreated.emit({
      conversationId: detail.ConversationID,
      artifactId: '',
      versionId: '',
      versionNumber: 0,
      conversationDetailId: detail.ID,
      name: ''
    });
  }

  /**
   * Cleans up completion timestamps for completed messages (prevents memory leak)
   */
  private cleanupCompletionTimestamp(conversationDetailId: string): void {
    // Keep timestamp for a short period to catch any late progress updates
    setTimeout(() => {
      this.completionTimestamps.delete(conversationDetailId);
    }, 5000); // 5 seconds should be more than enough
  }
}

/**
 * @fileoverview Headless Guided Tour realtime channel (`TourChannel`) for Voice-directed tours
 * (§10.3 & §18 Phase 5).
 *
 * Paired with the generic `ClientOnlyChannelServer` (`MJ: AI Agent Channels.ServerPluginClass = 'ClientOnlyChannelServer'`).
 * Never renders a tab surface (`DisplayPolicy: 'headless'`). Streams active-step and visible-anchor
 * state into the live realtime session via {@link RecordChange}, forwards step-completion updates via
 * {@link RealtimeChannelContext.RequestSpokenResponse}, and exposes `highlight`, `goToStep`,
 * `prepareStep`, `selectChoice`, `advanceStep`, `goBack`, and `demonstrateStep` verbs routed to the
 * active tour session.
 *
 * @module @memberjunction/ng-conversations
 */

import { JSONObject, JSONValue, RealtimeToolDefinition } from '@memberjunction/ai';
import {
  REALTIME_CHANNEL_CONTRACT_VERSION,
  type AppContextSnapshot,
  type RealtimeChannelActor,
  type RealtimeChannelDescriptor,
} from '@memberjunction/ai-core-plus';
import { GetGlobalObjectStore, RegisterClass } from '@memberjunction/global';
import {
  BaseRealtimeChannelClient,
  type RealtimeChannelVerbResult,
} from '@memberjunction/realtime-runtime';
import { Subscription } from 'rxjs';
import { distinctUntilChanged } from 'rxjs/operators';

/** Global store key where `@memberjunction/ng-tours` mounts the active tour voice bridge. */
export const TOUR_REALTIME_BRIDGE_STORE_KEY = '___MJ_TOUR_REALTIME_BRIDGE';

/** Global store key holding late-binding listener callbacks notified when the tour bridge registers/unregisters. */
export const TOUR_REALTIME_BRIDGE_LISTENERS_KEY = '___MJ_TOUR_REALTIME_BRIDGE_LISTENERS';

/** Choice option exposed on Choice steps so Sage never has to guess `choiceKey`. */
export interface TourChannelChoiceOption {
  ChoiceKey: string;
  Label: string;
  Description?: string;
}

/** Outgoing target step exposed on `activeStep` so `goToStep` uses exact authored keys. */
export interface TourChannelOutgoingStep {
  StepKey: string;
  Title: string;
}

/** Read-only snapshot of the active tour step exposed as the `activeStep` noun. */
export interface TourChannelActiveStepState {
  TourKey: string;
  TourName: string;
  StepKey: string;
  StepTitle: string;
  AnchorKey?: string;
  StepBody?: string;
  StepType?: string;
  StepIndex: number;
  StepCount: number;
  CanGoBack?: boolean;
  IsLastStep?: boolean;
  Mode: string;
  DirectorType: string;
  GuideNotes?: string;
  VoiceScript?: string;
  Choices?: TourChannelChoiceOption[];
  OutgoingSteps?: TourChannelOutgoingStep[];
}

/** Visible anchor entry exposed as the `visibleAnchors` noun. */
export interface TourChannelVisibleAnchor {
  AnchorKey: string;
  Strategy: string;
  AccessibleName: string;
  Role?: string;
}

/** Event emitted by the tour runtime into the Voice channel. */
export interface TourChannelBridgeEvent {
  Kind: 'tour_started' | 'step_entered' | 'step_completed' | 'tour_ended';
  TourKey: string;
  StepKey?: string;
  StepTitle?: string;
  StepBody?: string;
  GuideNotes?: string;
  VoiceScript?: string;
  Outcome?: string;
}

/**
 * Bridge registered in `GetGlobalObjectStore()[TOUR_REALTIME_BRIDGE_STORE_KEY]` by `@memberjunction/ng-tours`
 * so `@memberjunction/ng-conversations` never takes a compile-time dependency on `tours-runtime` or `ng-tours`.
 */
export interface TourRealtimeBridge {
  GetActiveStep(): TourChannelActiveStepState | null;
  GetVisibleAnchors(): TourChannelVisibleAnchor[];
  Highlight(anchorKey: string, caption?: string, durationMs?: number): Promise<{ Success: boolean; ErrorMessage?: string }>;
  GoToStep(stepKey: string): Promise<{ Success: boolean; ErrorMessage?: string }>;
  PrepareStep(consentGranted?: boolean): Promise<{ Success: boolean; ErrorMessage?: string }>;
  SelectChoice?(choiceKey: string): Promise<{ Success: boolean; ErrorMessage?: string }>;
  AdvanceStep?(): Promise<{ Success: boolean; ErrorMessage?: string }>;
  GoBack?(): Promise<{ Success: boolean; ErrorMessage?: string }>;
  DemonstrateStep?(confirmedMutation?: boolean): Promise<{
    Success: boolean;
    RequiresConfirmation?: boolean;
    ConfirmationPrompt?: string;
    ErrorMessage?: string;
  }>;
  SubscribeEvents(listener: (event: TourChannelBridgeEvent) => void): () => void;
}

/** Registers (or clears) the active tour realtime bridge in the process-wide global object store. */
export function RegisterTourRealtimeBridge(bridge: TourRealtimeBridge | null): void {
  const store = GetGlobalObjectStore();
  if (!store) {
    return;
  }
  if (bridge === null) {
    delete store[TOUR_REALTIME_BRIDGE_STORE_KEY];
  } else {
    store[TOUR_REALTIME_BRIDGE_STORE_KEY] = bridge;
  }
  const listeners = store[TOUR_REALTIME_BRIDGE_LISTENERS_KEY];
  if (listeners instanceof Set) {
    for (const fn of listeners) {
      if (typeof fn === 'function') {
        (fn as (b: TourRealtimeBridge | null) => void)(bridge);
      }
    }
  }
}

function subscribeBridgeRegistration(listener: (bridge: TourRealtimeBridge | null) => void): () => void {
  const store = GetGlobalObjectStore();
  if (!store) {
    return () => undefined;
  }
  let listeners = store[TOUR_REALTIME_BRIDGE_LISTENERS_KEY];
  if (!(listeners instanceof Set)) {
    listeners = new Set<(b: TourRealtimeBridge | null) => void>();
    store[TOUR_REALTIME_BRIDGE_LISTENERS_KEY] = listeners;
  }
  const set = listeners as Set<(b: TourRealtimeBridge | null) => void>;
  set.add(listener);
  return () => {
    set.delete(listener);
  };
}

function readTourRealtimeBridge(): TourRealtimeBridge | null {
  const store = GetGlobalObjectStore();
  const candidate = store ? store[TOUR_REALTIME_BRIDGE_STORE_KEY] : undefined;
  if (candidate && typeof candidate === 'object' && 'GetActiveStep' in candidate) {
    return candidate as TourRealtimeBridge;
  }
  return null;
}

const TOUR_CHANNEL_DESCRIPTOR: RealtimeChannelDescriptor = {
  Key: 'Tour',
  Version: REALTIME_CHANNEL_CONTRACT_VERSION,
  DisplayName: 'Guided Tour',
  Instructions:
    'Headless Guided Tour voice-guide channel for Sage. While `activeStep` is non-null, follow the authored Guided ' +
    'Tour using these `Tour` channel verbs rather than opening ScreenShare or improvising an unscripted walkthrough. ' +
    'When the user asks to advance, go back, or pick a choice, call the matching `Tour` verb immediately without ' +
    'speaking a filler transition sentence first, then speak 1–2 natural conversational sentences about the returned ' +
    '`activeStep` using `VoiceScript`, `GuideNotes`, or `StepBody` rather than reading text verbatim, and pause for ' +
    'user questions or action. Only cite anchors currently present in `visibleAnchors`. Use `highlight` (param ' +
    '`anchorKey`) to point at a visible anchor with a short caption, `prepareStep` to reveal or navigate to the step ' +
    'target, `selectChoice` (param `choiceKey`, using the exact value from `activeStep.Choices[].ChoiceKey`) when the ' +
    'user picks a branch by voice, `advanceStep` or `goBack` (when `activeStep.CanGoBack` is true) for pacing, ' +
    '`goToStep` (param `stepKey`, using an exact value from `activeStep.OutgoingSteps[].StepKey` or completed steps), ' +
    'and `demonstrateStep` when the user asks to be shown.',
  Nouns: [
    {
      Name: 'activeStep',
      Description: 'Current Guided Tour session and active step state (including authored Choices and OutgoingSteps), or null when no tour is running.',
      Schema: {
        type: ['object', 'null'],
        properties: {
          TourKey: { type: 'string' },
          TourName: { type: 'string' },
          StepKey: { type: 'string' },
          StepTitle: { type: 'string' },
          AnchorKey: { type: 'string' },
          StepBody: { type: 'string' },
          StepType: { type: 'string' },
          StepIndex: { type: 'number' },
          StepCount: { type: 'number' },
          CanGoBack: { type: 'boolean' },
          IsLastStep: { type: 'boolean' },
          Mode: { type: 'string' },
          DirectorType: { type: 'string' },
          GuideNotes: { type: 'string' },
          VoiceScript: { type: 'string' },
          Choices: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                ChoiceKey: { type: 'string' },
                Label: { type: 'string' },
                Description: { type: 'string' },
              },
              required: ['ChoiceKey', 'Label'],
            },
          },
          OutgoingSteps: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                StepKey: { type: 'string' },
                Title: { type: 'string' },
              },
              required: ['StepKey', 'Title'],
            },
          },
        },
      },
    },
    {
      Name: 'visibleAnchors',
      Description: 'UI anchors currently visible on screen with accessible names. The only UI targets you may cite.',
      Schema: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            AnchorKey: { type: 'string' },
            Strategy: { type: 'string' },
            AccessibleName: { type: 'string' },
            Role: { type: 'string' },
          },
          required: ['AnchorKey', 'AccessibleName'],
        },
      },
    },
  ],
  Verbs: [
    {
      Name: 'highlight',
      Description:
        'Spotlight a currently visible anchor with an optional short caption. Defaults to the current step anchor when anchorKey is omitted. Fails if the anchor is not visible.',
      ParametersSchema: {
        type: 'object',
        properties: {
          anchorKey: {
            type: 'string',
            description: 'Optional AnchorKey from visibleAnchors; defaults to the active step anchor when omitted.',
          },
          caption: { type: 'string', description: 'Optional concise caption to display.' },
          durationMs: { type: 'number', description: 'Optional spotlight duration in milliseconds.' },
        },
      },
      InvokableBy: 'agent',
    },
    {
      Name: 'goToStep',
      Description: 'Move the active tour cursor to an authored outgoing step or previously completed step.',
      ParametersSchema: {
        type: 'object',
        properties: {
          stepKey: { type: 'string', description: 'Target StepKey.' },
        },
        required: ['stepKey'],
      },
      InvokableBy: 'agent',
    },
    {
      Name: 'prepareStep',
      Description: 'Run the current step Prepare navigation and make-visible instructions.',
      ParametersSchema: {
        type: 'object',
        properties: {
          consentGranted: { type: 'boolean', description: 'Whether the user consented to cross-screen navigation.' },
        },
      },
      InvokableBy: 'agent',
    },
    {
      Name: 'selectChoice',
      Description: 'Select an authored choice branch on the current step when the user picks an option by voice.',
      ParametersSchema: {
        type: 'object',
        properties: {
          choiceKey: { type: 'string', description: 'Authored ChoiceKey to select.' },
        },
        required: ['choiceKey'],
      },
      InvokableBy: 'agent',
    },
    {
      Name: 'advanceStep',
      Description: 'Advance the active tour along the next outgoing step transition when the user is ready to proceed.',
      ParametersSchema: {
        type: 'object',
        properties: {},
      },
      InvokableBy: 'agent',
    },
    {
      Name: 'goBack',
      Description: 'Move the active tour back to the previous step when the user asks to revisit it.',
      ParametersSchema: {
        type: 'object',
        properties: {},
      },
      InvokableBy: 'agent',
    },
    {
      Name: 'demonstrateStep',
      Description:
        'Request a demonstration of the current step when the user asks Sage to show them. ' +
        'Mutating demonstrations require the user to click Confirm in the tour UI and cannot be self-confirmed by the agent.',
      ParametersSchema: {
        type: 'object',
        properties: {},
      },
      InvokableBy: 'agent',
    },
  ],
  Events: [
    { Name: 'tour_started', Description: 'A Guided Tour session started.' },
    { Name: 'step_entered', Description: 'The tour entered a step.' },
    { Name: 'step_completed', Description: 'The user or director completed a step.' },
    { Name: 'tour_ended', Description: 'The Guided Tour session ended.' },
  ],
  DisplayPolicy: 'headless',
  DefaultAvailability: 'all-sessions',
  MaxExposure: 'state',
};

interface AppContextActiveTourSnapshot {
  TourKey: string;
  Name: string;
  StepKey: string;
  StepTitle: string;
  StepIndex: number;
  StepCount: number;
  Mode: string;
  DirectorType: string;
}

type AppContextSnapshotWithTour = AppContextSnapshot & {
  ActiveTour?: AppContextActiveTourSnapshot | null;
};

/**
 * Headless Guided Tour realtime channel client.
 * Paired on the server with `ClientOnlyChannelServer` (`ServerPluginClass: 'ClientOnlyChannelServer'`).
 */
@RegisterClass(BaseRealtimeChannelClient, 'TourChannel')
export class TourChannel extends BaseRealtimeChannelClient<object> {
  private appContextSub: Subscription | null = null;
  private unsubscribeBridge: (() => void) | null = null;
  private unregisterBridgeListener: (() => void) | null = null;
  private fallbackActiveTour: AppContextActiveTourSnapshot | null = null;
  private lastNarratedStepKey: string | null = null;
  private pendingCompletedStepTitle: string | null = null;
  private activeAgentNavigationDepth = 0;
  private agentNavObservedBridgeEvent = false;
  private agentNavEmittedStepEntered = false;

  /** Matches the seeded `MJ: AI Agent Channels` row's `Name`. */
  public get ChannelName(): string {
    return 'Tour';
  }

  public override get TabTitle(): string {
    return 'Guided Tour';
  }

  public override get TabIcon(): string {
    return 'fa-solid fa-route';
  }

  /** V2 headless channel: verbs are invoked via the `ContextTool` proxy. */
  public override GetToolDefinitions(): RealtimeToolDefinition[] {
    return [];
  }

  public override GetDescriptor(): RealtimeChannelDescriptor {
    return TOUR_CHANNEL_DESCRIPTOR;
  }

  public override GetState(): JSONObject {
    const bridge = readTourRealtimeBridge();
    if (bridge) {
      const step = bridge.GetActiveStep();
      const anchors = bridge.GetVisibleAnchors();
      return {
        activeStep: step ? toActiveStepJson(step) : null,
        visibleAnchors: anchors.map(toVisibleAnchorJson),
      };
    }

    const active = this.fallbackActiveTour ?? null;
    return {
      activeStep: active
        ? {
            TourKey: active.TourKey,
            TourName: active.Name,
            StepKey: active.StepKey,
            StepTitle: active.StepTitle,
            StepIndex: active.StepIndex,
            StepCount: active.StepCount,
            Mode: active.Mode,
            DirectorType: active.DirectorType,
          }
        : null,
      visibleAnchors: [],
    };
  }

  public override async ApplyVerb(
    verb: string,
    args: JSONObject,
    _actor: RealtimeChannelActor,
  ): Promise<RealtimeChannelVerbResult> {
    const normalized = verb.trim().toLowerCase();
    const bridge = readTourRealtimeBridge();

    switch (normalized) {
      case 'highlight':
        return this.applyHighlightVerb(args, bridge);
      case 'gotostep':
        return this.applyGoToStepVerb(args, bridge);
      case 'preparestep':
        return this.applyPrepareStepVerb(args, bridge);
      case 'selectchoice':
        return this.applySelectChoiceVerb(args, bridge);
      case 'advancestep':
        return this.applyAdvanceStepVerb(bridge);
      case 'goback':
        return this.applyGoBackVerb(bridge);
      case 'demonstratestep':
        return this.applyDemonstrateStepVerb(bridge);
      default:
        return {
          Success: false,
          ErrorCode: 'unknown_verb',
          Error: `Unknown Tour channel verb '${verb}'.`,
        };
    }
  }

  private async applyHighlightVerb(
    args: JSONObject,
    bridge: TourRealtimeBridge | null,
  ): Promise<RealtimeChannelVerbResult> {
    const rawAnchorKey = args['anchorKey'] ?? args['AnchorKey'];
    const explicitAnchorKey = typeof rawAnchorKey === 'string' ? rawAnchorKey.trim() : '';
    const activeStep = bridge?.GetActiveStep() ?? null;
    const stepAnchorKey = activeStep?.AnchorKey?.trim() ?? '';
    const anchorKey = explicitAnchorKey || stepAnchorKey;
    const rawCaption = args['caption'] ?? args['Caption'];
    const caption =
      typeof rawCaption === 'string'
        ? rawCaption
        : !explicitAnchorKey && stepAnchorKey && activeStep?.StepTitle
          ? activeStep.StepTitle
          : undefined;
    const rawDuration = args['durationMs'] ?? args['DurationMs'];
    const durationMs = typeof rawDuration === 'number' ? rawDuration : undefined;

    if (bridge) {
      if (!anchorKey) {
        const visible = bridge.GetVisibleAnchors();
        const hint =
          visible.length > 0
            ? ` Visible anchors: ${visible
                .slice(0, 12)
                .map((a) => `${a.AnchorKey} ("${a.AccessibleName}")`)
                .join(', ')}.`
            : '';
        return { Success: false, ErrorCode: 'invalid_params', Error: `highlight requires anchorKey.${hint}` };
      }
      const res = await bridge.Highlight(anchorKey, caption, durationMs);
      return res.Success
        ? {
            Success: true,
            Result: {
              highlighted: true,
              anchorKey,
              ...(caption !== undefined ? { caption } : {}),
              __mj_scheduling: 'WHEN_IDLE',
            },
          }
        : { Success: false, ErrorCode: 'anchor_not_visible', Error: res.ErrorMessage ?? 'Anchor is not visible.' };
    }

    return this.forwardToClientTool('TourHighlight', {
      ...(anchorKey ? { AnchorKey: anchorKey } : {}),
      Caption: caption,
      DurationMs: durationMs,
    });
  }

  private async applyGoToStepVerb(
    args: JSONObject,
    bridge: TourRealtimeBridge | null,
  ): Promise<RealtimeChannelVerbResult> {
    const stepKey = typeof args['stepKey'] === 'string' ? args['stepKey'] : '';
    if (!stepKey) {
      return { Success: false, ErrorCode: 'invalid_params', Error: 'goToStep requires stepKey.' };
    }
    if (!bridge) {
      return this.forwardToClientTool('TourGoToStep', { StepKey: stepKey });
    }
    return this.runAgentNavigationVerb(
      () => bridge.GoToStep(stepKey),
      () => {
        if (!this.agentNavObservedBridgeEvent) {
          const changeId = this.RecordChange({ Author: 'agent' });
          if (!this.agentNavEmittedStepEntered) {
            this.EmitChannelEvent('step_entered', { stepKey }, changeId);
          }
        }
        return this.buildNavigationVerbResult(bridge, { movedToStepKey: stepKey });
      },
      'invalid_step_transition',
      'Could not move to step.',
    );
  }

  private async applyPrepareStepVerb(
    args: JSONObject,
    bridge: TourRealtimeBridge | null,
  ): Promise<RealtimeChannelVerbResult> {
    const consentGranted = typeof args['consentGranted'] === 'boolean' ? args['consentGranted'] : undefined;
    if (!bridge) {
      return this.forwardToClientTool('TourPrepareStep', { ConsentGranted: consentGranted });
    }
    const res = await bridge.PrepareStep(consentGranted);
    return res.Success
      ? { Success: true, Result: { prepared: true, __mj_scheduling: 'WHEN_IDLE' } }
      : { Success: false, ErrorCode: 'prepare_failed', Error: res.ErrorMessage ?? 'Could not prepare step.' };
  }

  private async applySelectChoiceVerb(
    args: JSONObject,
    bridge: TourRealtimeBridge | null,
  ): Promise<RealtimeChannelVerbResult> {
    const choiceKey = typeof args['choiceKey'] === 'string' ? args['choiceKey'].trim() : '';
    if (!choiceKey) {
      return { Success: false, ErrorCode: 'invalid_params', Error: 'selectChoice requires choiceKey.' };
    }
    if (!bridge?.SelectChoice) {
      return this.forwardToClientTool('TourSelectChoice', { ChoiceKey: choiceKey });
    }
    return this.runAgentNavigationVerb(
      () => bridge.SelectChoice!(choiceKey),
      () => {
        if (!this.agentNavObservedBridgeEvent) {
          this.RecordChange({ Author: 'agent' });
        }
        return this.buildNavigationVerbResult(bridge, { selectedChoiceKey: choiceKey });
      },
      'select_choice_failed',
      'Could not select choice.',
    );
  }

  private async applyAdvanceStepVerb(bridge: TourRealtimeBridge | null): Promise<RealtimeChannelVerbResult> {
    if (!bridge?.AdvanceStep) {
      return this.forwardToClientTool('TourAdvanceStep', {});
    }
    return this.runAgentNavigationVerb(
      () => bridge.AdvanceStep!(),
      () => {
        if (!this.agentNavObservedBridgeEvent) {
          this.RecordChange({ Author: 'agent' });
        }
        return this.buildNavigationVerbResult(bridge, { advanced: true });
      },
      'advance_failed',
      'Could not advance step.',
    );
  }

  private async applyGoBackVerb(bridge: TourRealtimeBridge | null): Promise<RealtimeChannelVerbResult> {
    if (!bridge?.GoBack) {
      return this.forwardToClientTool('TourGoBack', {});
    }
    return this.runAgentNavigationVerb(
      () => bridge.GoBack!(),
      () => {
        if (!this.agentNavObservedBridgeEvent) {
          this.RecordChange({ Author: 'agent' });
        }
        return this.buildNavigationVerbResult(bridge, { movedBack: true });
      },
      'go_back_failed',
      'Could not go back.',
    );
  }

  private async applyDemonstrateStepVerb(bridge: TourRealtimeBridge | null): Promise<RealtimeChannelVerbResult> {
    // Mutation consent is strictly UI-enforced; agent verb calls never pass ConfirmedMutation=true.
    if (!bridge?.DemonstrateStep) {
      return this.forwardToClientTool('TourDemonstrateStep', {});
    }
    return this.withAgentNavigationScope(async () => {
      const res = await bridge.DemonstrateStep!(false);
      if (res.Success) {
        if (!this.agentNavObservedBridgeEvent) {
          this.RecordChange({ Author: 'agent' });
        }
        return {
          Success: true,
          Result: this.buildNavigationVerbResult(bridge, {
            demonstrated: true,
            ...(res.RequiresConfirmation !== undefined ? { requiresConfirmation: res.RequiresConfirmation } : {}),
            ...(res.ConfirmationPrompt !== undefined ? { confirmationPrompt: res.ConfirmationPrompt } : {}),
          }),
        };
      }
      if (res.RequiresConfirmation) {
        return {
          Success: false,
          ErrorCode: 'confirmation_required',
          Error: res.ConfirmationPrompt ?? res.ErrorMessage ?? 'User confirmation is required to demonstrate this step.',
          Details: ['Ask the user to click Confirm in the tour UI to approve this demonstration.'],
        };
      }
      return {
        Success: false,
        ErrorCode: 'demonstrate_failed',
        Error: res.ErrorMessage ?? 'Could not demonstrate step.',
      };
    });
  }

  private buildNavigationVerbResult(bridge: TourRealtimeBridge, fields: JSONObject): JSONObject {
    this.SyncPerceptionBaseline();
    const nextStep = bridge.GetActiveStep();
    return {
      ...fields,
      activeStep: nextStep ? toActiveStepJson(nextStep) : null,
      ...(nextStep === null ? { tourCompleted: true } : {}),
      visibleAnchors: bridge.GetVisibleAnchors().map(toVisibleAnchorJson),
      __mj_scheduling: 'WHEN_IDLE',
    };
  }

  protected override OnInitialize(): void {
    const existingBridge = readTourRealtimeBridge();
    if (existingBridge) {
      this.bindBridge(existingBridge, true);
    }

    this.unregisterBridgeListener = subscribeBridgeRegistration((nextBridge) => {
      if (nextBridge) {
        this.bindBridge(nextBridge, true);
      } else {
        this.unsubscribeBridge?.();
        this.unsubscribeBridge = null;
      }
    });

    const stream = this.Context?.AppContext$;
    if (stream) {
      this.appContextSub = stream
        .pipe(
          distinctUntilChanged(
            (a, b) =>
              JSON.stringify((a as AppContextSnapshotWithTour | null)?.ActiveTour ?? null) ===
              JSON.stringify((b as AppContextSnapshotWithTour | null)?.ActiveTour ?? null),
          ),
        )
        .subscribe((snapshot: AppContextSnapshot | null) => {
          const withTour = snapshot as AppContextSnapshotWithTour | null;
          this.fallbackActiveTour = withTour?.ActiveTour ?? null;
          const liveBridge = readTourRealtimeBridge();
          if (liveBridge && !this.unsubscribeBridge) {
            this.bindBridge(liveBridge, false);
          } else if (!liveBridge) {
            this.RecordChange({ Author: 'system' });
          }
        });
    }
  }

  public override OnControlChannelLive(): void {
    const liveStep = readTourRealtimeBridge()?.GetActiveStep() ?? this.fallbackActiveTour;
    if (!liveStep) {
      return;
    }
    // Initial RecordChange() from OnInitialize() may have flushed (and been dropped) while the
    // control channel was still connecting. Clear the baseline and flush immediately now that
    // the control channel is live so Sage receives activeStep + visibleAnchors before speaking.
    this.ResetPerceptionBaseline();
    this.RecordChange({ Author: 'system' });
    this.FlushPerception();
  }

  public override Dispose(): void {
    this.unregisterBridgeListener?.();
    this.unregisterBridgeListener = null;
    this.unsubscribeBridge?.();
    this.unsubscribeBridge = null;
    this.appContextSub?.unsubscribe();
    this.appContextSub = null;
    this.lastNarratedStepKey = null;
    this.pendingCompletedStepTitle = null;
    this.activeAgentNavigationDepth = 0;
    this.agentNavObservedBridgeEvent = false;
    this.agentNavEmittedStepEntered = false;
    super.Dispose();
  }

  private bindBridge(bridge: TourRealtimeBridge, narrateCurrent: boolean): void {
    this.unsubscribeBridge?.();
    this.unsubscribeBridge = bridge.SubscribeEvents((event) => this.handleBridgeEvent(event));
    const currentStep = bridge.GetActiveStep();
    if (!currentStep) {
      return;
    }
    this.RecordChange({ Author: 'system' });
    if (
      narrateCurrent &&
      this.Context?.RequestSpokenResponse &&
      currentStep.StepKey !== this.lastNarratedStepKey
    ) {
      this.lastNarratedStepKey = currentStep.StepKey;
      const choiceHint = formatChoiceHint(currentStep.Choices);
      const basePrompt =
        currentStep.VoiceScript ??
        (currentStep.GuideNotes
          ? `Guide the user on step "${currentStep.StepTitle}": ${currentStep.GuideNotes}`
          : currentStep.StepBody
            ? `Briefly and warmly introduce the current tour step "${currentStep.StepTitle}" (${currentStep.StepIndex + 1} of ${currentStep.StepCount}) in 1–2 short conversational sentences based on this context without reading word-for-word: ${currentStep.StepBody}. Then invite the user to proceed or ask a question.`
            : `Briefly and warmly introduce the current tour step "${currentStep.StepTitle}" (${currentStep.StepIndex + 1} of ${currentStep.StepCount}) in one or two short sentences, then invite the user to proceed or ask a question.`);
      this.Context.RequestSpokenResponse(choiceHint ? `${basePrompt} ${choiceHint}` : basePrompt);
    }
  }

  private async withAgentNavigationScope<T>(fn: () => Promise<T>): Promise<T> {
    this.activeAgentNavigationDepth += 1;
    if (this.activeAgentNavigationDepth === 1) {
      this.agentNavObservedBridgeEvent = false;
      this.agentNavEmittedStepEntered = false;
    }
    try {
      return await fn();
    } finally {
      this.activeAgentNavigationDepth = Math.max(0, this.activeAgentNavigationDepth - 1);
      if (this.activeAgentNavigationDepth === 0) {
        this.agentNavObservedBridgeEvent = false;
        this.agentNavEmittedStepEntered = false;
      }
    }
  }

  private async runAgentNavigationVerb(
    invoke: () => Promise<{ Success: boolean; ErrorMessage?: string }>,
    buildResult: () => JSONObject,
    errorCode: string,
    defaultError: string,
  ): Promise<RealtimeChannelVerbResult> {
    return this.withAgentNavigationScope(async () => {
      const res = await invoke();
      if (res.Success) {
        return { Success: true, Result: buildResult() };
      }
      return { Success: false, ErrorCode: errorCode, Error: res.ErrorMessage ?? defaultError };
    });
  }

  private handleBridgeEvent(event: TourChannelBridgeEvent): void {
    const isAgentInitiated = this.activeAgentNavigationDepth > 0;
    if (isAgentInitiated) {
      this.agentNavObservedBridgeEvent = true;
      if (event.Kind === 'step_entered') {
        this.agentNavEmittedStepEntered = true;
      }
    }
    const changeId = this.RecordChange({ Author: isAgentInitiated ? 'agent' : 'user' });
    this.EmitChannelEvent(
      event.Kind,
      {
        tourKey: event.TourKey,
        ...(event.StepKey ? { stepKey: event.StepKey } : {}),
        ...(event.Outcome ? { outcome: event.Outcome } : {}),
      },
      changeId,
    );

    if (event.Kind === 'tour_started') {
      // Switching tours mid-flight or restarting the same tour should always narrate Step 1 fresh.
      this.lastNarratedStepKey = null;
      this.pendingCompletedStepTitle = null;
      return;
    }

    if (event.Kind === 'step_completed') {
      // Do not fire a separate RequestSpokenResponse here: step_entered arrives immediately
      // afterward for the next step, and firing both collides in the live voice session.
      this.pendingCompletedStepTitle = event.StepTitle ?? event.StepKey ?? null;
      return;
    }

    if (event.Kind === 'tour_ended') {
      this.lastNarratedStepKey = null;
      this.pendingCompletedStepTitle = null;
      if (event.Outcome !== 'Completed') {
        this.cancelActiveSpeech();
        this.FlushPerception();
      } else if (!isAgentInitiated && this.Context?.RequestSpokenResponse) {
        this.cancelActiveSpeech();
        this.FlushPerception();
        this.Context.RequestSpokenResponse(
          'The user completed the guided tour. Offer a brief, warm one-sentence wrap-up and invite any follow-up questions.',
        );
      } else if (!isAgentInitiated) {
        this.FlushPerception();
      }
      return;
    }

    if (event.Kind === 'step_entered') {
      const completedTitle = this.pendingCompletedStepTitle;
      this.pendingCompletedStepTitle = null;

      if (isAgentInitiated) {
        this.lastNarratedStepKey = event.StepKey ?? null;
        return;
      }

      if (event.StepKey && event.StepKey === this.lastNarratedStepKey) {
        return;
      }
      this.lastNarratedStepKey = event.StepKey ?? null;

      if (this.Context?.RequestSpokenResponse) {
        const liveStep = readTourRealtimeBridge()?.GetActiveStep();
        const choiceHint = formatChoiceHint(liveStep?.Choices);
        const ackPrefix = completedTitle ? `Briefly acknowledge that the user finished "${completedTitle}", then ` : '';
        const basePrompt = event.VoiceScript
          ? ackPrefix
            ? `deliver this naturally in your own voice: ${event.VoiceScript}`
            : event.VoiceScript
          : event.GuideNotes
            ? `guide the user on step "${event.StepTitle ?? event.StepKey ?? 'this step'}": ${event.GuideNotes}`
            : event.StepBody
              ? `in 1–2 concise conversational sentences, guide the user through "${event.StepTitle ?? 'this step'}" (${event.StepBody}), without reading word-for-word.`
              : `briefly introduce step "${event.StepTitle ?? event.StepKey ?? 'this step'}" in one short sentence.`;
        const prompt = ackPrefix
          ? `${ackPrefix}${basePrompt}`
          : event.VoiceScript
            ? basePrompt
            : basePrompt.charAt(0).toUpperCase() + basePrompt.slice(1);
        // Stop stale narration from the previous step immediately, then flush fresh activeStep
        // and visibleAnchors perception BEFORE starting the next spoken turn (on Gemini Live, a
        // debounced context note fired after RequestSpokenUpdate queues behind the active turn).
        this.cancelActiveSpeech();
        this.FlushPerception();
        this.Context.RequestSpokenResponse(choiceHint ? `${prompt} ${choiceHint}` : prompt);
      }
    }
  }

  private cancelActiveSpeech(): void {
    if (this.Context?.CancelActiveResponse) {
      this.Context.CancelActiveResponse();
      return;
    }
    this.Context?.Client?.CancelActiveResponse?.();
  }

  private async forwardToClientTool(
    toolName: string,
    params: Record<string, unknown>,
  ): Promise<RealtimeChannelVerbResult> {
    const executor = this.Context?.ExecuteClientTool;
    if (!executor) {
      return {
        Success: false,
        ErrorCode: 'tour_unavailable',
        Error: 'No active Guided Tour bridge or client tool executor is available.',
      };
    }
    const result = await executor(toolName, params);
    if (!result.Success) {
      return {
        Success: false,
        ErrorCode: 'verb_failed',
        Error: result.ErrorMessage ?? `Tool ${toolName} failed.`,
      };
    }
    const rawResult = result.Result as JSONValue | undefined;
    const resultWithScheduling: JSONValue =
      rawResult && typeof rawResult === 'object' && !Array.isArray(rawResult)
        ? { ...(rawResult as JSONObject), __mj_scheduling: 'WHEN_IDLE' }
        : rawResult ?? { ok: true, __mj_scheduling: 'WHEN_IDLE' };
    return {
      Success: true,
      Result: resultWithScheduling,
    };
  }
}

function formatChoiceHint(choices: TourChannelChoiceOption[] | undefined): string {
  if (!choices || choices.length === 0) {
    return '';
  }
  const labels = choices.map((c) => `"${c.Label}" (choiceKey: "${c.ChoiceKey}")`).join(', ');
  return `Present these authored options briefly and call selectChoice with the matching lowercase choiceKey parameter when the user chooses: ${labels}.`;
}

function toActiveStepJson(step: TourChannelActiveStepState): JSONObject {
  const out: JSONObject = {
    TourKey: step.TourKey,
    TourName: step.TourName,
    StepKey: step.StepKey,
    StepTitle: step.StepTitle,
    StepIndex: step.StepIndex,
    StepCount: step.StepCount,
    Mode: step.Mode,
    DirectorType: step.DirectorType,
  };
  if (step.AnchorKey != null) {
    out['AnchorKey'] = step.AnchorKey;
  }
  if (step.StepType != null) {
    out['StepType'] = step.StepType;
  }
  if (step.StepBody != null) {
    out['StepBody'] = step.StepBody;
  }
  if (step.CanGoBack != null) {
    out['CanGoBack'] = step.CanGoBack;
  }
  if (step.IsLastStep != null) {
    out['IsLastStep'] = step.IsLastStep;
  }
  if (step.GuideNotes != null) {
    out['GuideNotes'] = step.GuideNotes;
  }
  if (step.VoiceScript != null) {
    out['VoiceScript'] = step.VoiceScript;
  }
  if (step.Choices && step.Choices.length > 0) {
    out['Choices'] = step.Choices.map((c) => ({
      ChoiceKey: c.ChoiceKey,
      Label: c.Label,
      ...(c.Description != null ? { Description: c.Description } : {}),
    }));
  }
  if (step.OutgoingSteps && step.OutgoingSteps.length > 0) {
    out['OutgoingSteps'] = step.OutgoingSteps.map((s) => ({
      StepKey: s.StepKey,
      Title: s.Title,
    }));
  }
  return out;
}

function toVisibleAnchorJson(anchor: TourChannelVisibleAnchor): JSONObject {
  const out: JSONObject = {
    AnchorKey: anchor.AnchorKey,
    Strategy: anchor.Strategy,
    AccessibleName: anchor.AccessibleName,
  };
  if (anchor.Role != null) {
    out['Role'] = anchor.Role;
  }
  return out;
}

/**
 * Tree-shaking prevention for {@link TourChannel}'s `@RegisterClass` registration.
 */
export function LoadTourChannel(): void {
  // no-op: static import reference keeps @RegisterClass intact
}

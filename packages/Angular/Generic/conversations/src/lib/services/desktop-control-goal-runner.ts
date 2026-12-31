/**
 * @fileoverview Model-agnostic single-screenshot desktop-control planner loop.
 *
 * Keeps the single-realtime-model architecture intact: any realtime agent can call
 * `ControlDesktop { operation: "run_goal", goal: "..." }` alongside its normal tools.
 * On each step this runner captures ONE fresh screenshot of the shared monitor (never
 * forwarded over WebRTC) alongside an optional OS Accessibility Tree grounding catalog,
 * runs the metadata-driven `Desktop Control - Vision Planner` `MJ: AI Prompts` record via
 * MJAPI's `RunAIPrompt` for ONE structured JSON action (or short micro-batch), executes it
 * through the ADR-6-guarded Electron bridge with post-click frame-stability settling and
 * automatic 1:1 native zoom-crop fallback on missed small targets, and repeats until done,
 * needs_user, stopped/paused, or step cap — returning one truthful outcome to narrate.
 */

import { AIEngineBase } from '@memberjunction/ai-engine-base';
import {
  ComputeLumaDiff,
  ComputeZoomCropRect,
  CreateDefaultFrameProcessor,
  FormatAccessibilityCatalog,
  INITIAL_CLICK_SETTLE_MS,
  MapNormalizedToLogical,
  MapZoomCropToNormalized,
  WaitForPostClickSettle,
  type AccessibilityTreeNodeLike,
  type DesktopGoalFrameProcessor,
  type PreparedDesktopFrame,
  type RenderedZoomCrop,
  type SharedDisplayRect,
} from './desktop-control-precision-helpers';

/** Seeded `MJ: AI Prompts.Name` for the vision-based desktop computer-use planner. */
export const DESKTOP_CONTROL_VISION_PLANNER_PROMPT_NAME = 'Desktop Control - Vision Planner';

/** Deterministic primary key of `Desktop Control - Vision Planner` in `metadata/prompts/.realtime-prompts.json`. */
export const DESKTOP_CONTROL_VISION_PLANNER_PROMPT_ID = '0979949B-3043-4E77-B918-61F5586E4588';

const DEFAULT_EFFORT_LEVEL = 'minimal'; // Minimal thinking for ~1s responsive step-by-step computer use
const ESCALATION_MODEL_NAME = 'Gemini Helium'; // Higher spatial precision fallback when default clicks miss a target
const ESCALATION_EFFORT_LEVEL = 'minimal'; // Minimal thinking keeps Gemini Helium escalation responsive (~3.3s vs ~27s at low)
const NEAR_CLICK_DISTANCE_UNITS = 25; // Treat repeat clicks within ~25 normalized units (0..1000) as targeting the same control
const ESCALATION_REGION_BUCKET_UNITS = 50; // Quantize target coordinates into 50-unit buckets for per-target escalation tracking
const MAX_ESCALATIONS_PER_TARGET = 2; // Cap zoom/model escalations per screen region so a single stuck target cannot loop
const MAX_ESCALATIONS_PER_GOAL = 6; // Cap total zoom/model escalations across a multi-step goal
const AX_TREE_MAX_DEPTH = 10; // Deep enough for macOS SwiftUI System Settings radio groups/swatches, bounded by host budget
const MAX_HISTORY_ITEMS = 12; // Keep prompt compact while preserving recent multi-pane navigation context
const MAX_CONSECUTIVE_IDENTICAL_ACTIONS = 2; // Stop looping if the planner repeats the exact same target consecutively
const MAX_TOTAL_IDENTICAL_ACTIONS = 3; // Stop looping if the planner repeats the exact same target across a goal
const MICRO_BATCH_STEP_DELAY_MS = 150; // Brief inter-action delay within deterministic micro-batches
const MAX_WAIT_ACTION_MS = 2000; // Upper bound on a single explicit planner wait action
const WINDOW_ON_DISPLAY_MIN_OVERLAP_RATIO = 0.5; // Window stays put only if center is inside and >=50% area overlaps shared display
const DRAG_MIDPOINT_ZOOM_SPAN_UNITS = 200; // Center drag miss zoom-crop on midpoint when normalized drag span fits comfortably in crop
const NORMALIZED_POINT_HINT_SIZE_PX = 2; // Tiny bounds hint around normalized (x,y) for AX element disambiguation

const RUN_AI_PROMPT_MUTATION = `
  mutation RunDesktopControlVisionPlanner(
    $promptId: String!,
    $messages: String,
    $overrideModelId: String,
    $effortLevel: String
  ) {
    RunAIPrompt(
      promptId: $promptId,
      messages: $messages,
      overrideModelId: $overrideModelId,
      effortLevel: $effortLevel
    ) {
      success
      output
      parsedResult
      rawResult
      chatResult
      modelName
      error
    }
  }
`;

const RUN_AI_PROMPT_LEGACY_MUTATION = `
  mutation RunDesktopControlVisionPlannerLegacy(
    $promptId: String!,
    $messages: String,
    $overrideModelId: String
  ) {
    RunAIPrompt(
      promptId: $promptId,
      messages: $messages,
      overrideModelId: $overrideModelId
    ) {
      success
      output
      parsedResult
      rawResult
      chatResult
      error
    }
  }
`;

/** Minimal bridge surface needed by {@link RunDesktopControlGoal}. */
export interface DesktopGoalBridge {
  GetState(): Promise<Record<string, unknown>>;
  ExecuteAction(payload: Record<string, unknown>): Promise<Record<string, unknown>>;
}

/** Structured action returned by the vision planner model (matches wire JSON schema). */
interface DesktopPlannerAction {
  action:
    | 'click'
    | 'double_click'
    | 'zoom_click'
    | 'zoom'
    | 'move_mouse'
    | 'drag'
    | 'set_element_value'
    | 'type_text'
    | 'key_press'
    | 'scroll'
    | 'wait'
    | 'done'
    | 'needs_user';
  x?: number;
  y?: number;
  endX?: number;
  endY?: number;
  button?: 'left' | 'right' | 'middle';
  text?: string;
  key?: string;
  modifiers?: string[];
  deltaY?: number;
  role?: string;
  name?: string;
  value?: number;
  normalized?: boolean;
  ms?: number;
  summary: string;
}

interface DragTargetCoords {
  readonly fromX: number;
  readonly fromY: number;
  readonly toX: number;
  readonly toY: number;
}

/** Narrow GraphQL execution contract satisfied structurally by `GraphQLDataProvider`. */
export interface DesktopGoalPromptProvider {
  ExecuteGQL<T>(query: string, variables?: Record<string, unknown>): Promise<T>;
  /**
   * Reports whether the current user may choose the planner model for a single call. The server
   * accepts a per-call model override only from users who can update `MJ: AI Prompts`, so when this
   * returns `false` the runner omits the override and the prompt's configured model is used.
   * When the method is not implemented the override is sent and the server decides.
   */
  CanOverridePromptModel?(): boolean;
}

/** Type guard checking whether a metadata provider exposes `ExecuteGQL`. */
export function IsDesktopGoalPromptProvider(candidate: object | null | undefined): candidate is DesktopGoalPromptProvider {
  return (
    typeof candidate === 'object' &&
    candidate !== null &&
    'ExecuteGQL' in candidate &&
    typeof (candidate as { ExecuteGQL?: unknown }).ExecuteGQL === 'function'
  );
}

/** Options controlling a single `run_goal` execution. */
export interface RunDesktopControlGoalOptions {
  readonly Goal: string;
  /** Optional corrective context from the live realtime observer describing what is visibly on screen or off-target. */
  readonly VisualGuidance?: string;
  readonly Bridge: DesktopGoalBridge;
  readonly Provider: DesktopGoalPromptProvider;
  /** Optional explicit `MJ: AI Prompts.ID` override; defaults to resolving `Desktop Control - Vision Planner` from metadata. */
  readonly PromptId?: string;
  readonly PreferredModels?: readonly string[];
  readonly EffortLevel?: string;
  readonly MaxSteps?: number;
  readonly Signal?: AbortSignal;
  /** Optional callback fired after each executed round settles so live voice hosts can push an immediate screen frame. */
  readonly OnStepExecuted?: () => void;
  /** Optional image preparation and 1:1 zoom-crop processor override (defaults to DOM canvas). */
  readonly FrameProcessor?: DesktopGoalFrameProcessor;
  /** Optional egress and retention policy gating visual planner calls (G18). */
  readonly EgressPolicy?: {
    readonly AllowVisualEgress: boolean;
    readonly RequireOmitRunLog?: boolean;
  };
}

/** Final summary returned to the realtime voice model after `run_goal` finishes. */
export interface DesktopControlGoalResult {
  readonly Success: boolean;
  readonly Status: 'done' | 'needs_user' | 'stopped' | 'max_steps' | 'error';
  readonly StepsExecuted: number;
  readonly ModelName: string | null;
  readonly Summary: string;
  readonly LastActiveWindow?: Record<string, unknown>;
  readonly Steps: readonly string[];
}

interface RunAIPromptGqlPayload {
  success?: boolean;
  output?: string | null;
  parsedResult?: string | null;
  rawResult?: string | null;
  chatResult?: string | null;
  modelName?: string | null;
  error?: string | null;
}

interface RunAIPromptGqlResponse {
  RunAIPrompt?: RunAIPromptGqlPayload | null;
}

interface CapturedRoundObservation {
  readonly Snapshot: Record<string, unknown>;
  readonly ActiveWindowRes: Record<string, unknown>;
  readonly AccessibilityTreeRes: Record<string, unknown> | null;
  readonly PreparedFrame: PreparedDesktopFrame | null;
}

interface PendingZoomRequest {
  readonly CenterX: number;
  readonly CenterY: number;
  readonly MissedClick: boolean;
  readonly ReuseObservation?: CapturedRoundObservation;
}

interface GoalLoopState {
  readonly History: string[];
  readonly ActionCounts: Map<string, number>;
  readonly EscalationsByRegion: Map<string, number>;
  readonly RelocatedWindowKeys: Set<string>;
  TotalEscalations: number;
  LastActionKey: string | null;
  LastClickCoords: { x: number; y: number } | null;
  PendingScrollVerificationHint: string | null;
  EscalateNextRound: boolean;
  PendingZoom: PendingZoomRequest | null;
  CarriedObservation: CapturedRoundObservation | null;
  ConsecutiveSameAction: number;
  LastModelName: string | null;
  LastActiveWindow: Record<string, unknown> | undefined;
  StepsExecuted: number;
  /** Set once the runner has warned that a requested model override was omitted for this goal. */
  ModelOverrideOmittedWarned: boolean;
}

/** Executes the observe -> plan -> act -> verify loop (unbounded by default; guarded by lease TTL, mouse takeover, AbortSignal, and repeat detection). */
export async function RunDesktopControlGoal(
  options: RunDesktopControlGoalOptions
): Promise<DesktopControlGoalResult> {
  if (options.EgressPolicy && !options.EgressPolicy.AllowVisualEgress) {
    return buildGoalResult(false, 'stopped', 0, null, 'Visual desktop planning is disabled by egress policy.', undefined, []);
  }
  const goal = options.Goal.trim();
  if (!goal) {
    return buildGoalResult(false, 'error', 0, null, 'goal is required.', undefined, []);
  }
  const maxSteps = parseOptionalMaxSteps(options.MaxSteps);
  const effortLevel = options.EffortLevel?.trim() || DEFAULT_EFFORT_LEVEL;
  const visualGuidance = options.VisualGuidance?.trim() || undefined;
  const promptId = await ResolveDesktopVisionPlannerPromptId(options.PromptId);
  const overrideModelId = resolveOverrideModelId(options.PreferredModels);
  const canOverrideModel = options.Provider.CanOverridePromptModel?.() ?? true;
  const frameProcessor = options.FrameProcessor ?? CreateDefaultFrameProcessor();
  const loopState = createInitialLoopState();

  for (let round = 1; maxSteps === null || loopState.StepsExecuted < maxSteps; round += 1) {
    const preCheckStop = await checkLeaseAndAbort(options, loopState);
    if (preCheckStop) {
      return preCheckStop;
    }

    const activeZoomRequest = loopState.PendingZoom;
    loopState.PendingZoom = null;

    let obs = await acquireRoundObservation(options, loopState, activeZoomRequest);
    if (options.Signal?.aborted) {
      return buildAbortedResult(loopState);
    }
    if (obs.ActiveWindowRes['ActiveWindow'] && typeof obs.ActiveWindowRes['ActiveWindow'] === 'object') {
      loopState.LastActiveWindow = obs.ActiveWindowRes['ActiveWindow'] as Record<string, unknown>;
    }
    const rawScreenshot = obs.Snapshot['ScreenshotBase64'];
    if (obs.Snapshot['Allowed'] !== true || obs.Snapshot['Executed'] !== true || typeof rawScreenshot !== 'string') {
      return buildGoalResult(
        false,
        'stopped',
        loopState.StepsExecuted,
        loopState.LastModelName,
        typeof obs.Snapshot['Reason'] === 'string' ? obs.Snapshot['Reason'] : 'Failed to capture screen snapshot.',
        loopState.LastActiveWindow,
        loopState.History
      );
    }

    const state = await options.Bridge.GetState();
    if (options.Signal?.aborted) {
      return buildAbortedResult(loopState);
    }
    let prepared = obs.PreparedFrame ?? (await frameProcessor.PrepareFrame(rawScreenshot));
    if (options.Signal?.aborted) {
      return buildAbortedResult(loopState);
    }
    let displayRect = resolveSharedDisplayRect(obs.Snapshot['SharedDisplayBounds'] ?? state['SharedDisplayBounds'], prepared);

    if (!activeZoomRequest) {
      const relocatedObs = await maybeRelocateActiveWindowToSharedDisplay(options, loopState, displayRect, obs);
      if (options.Signal?.aborted) {
        return buildAbortedResult(loopState);
      }
      if (relocatedObs) {
        obs = relocatedObs;
        if (obs.ActiveWindowRes['ActiveWindow'] && typeof obs.ActiveWindowRes['ActiveWindow'] === 'object') {
          loopState.LastActiveWindow = obs.ActiveWindowRes['ActiveWindow'] as Record<string, unknown>;
        }
        const refreshedShot = obs.Snapshot['ScreenshotBase64'];
        if (obs.Snapshot['Allowed'] === true && obs.Snapshot['Executed'] === true && typeof refreshedShot === 'string') {
          prepared = await frameProcessor.PrepareFrame(refreshedShot);
          displayRect = resolveSharedDisplayRect(obs.Snapshot['SharedDisplayBounds'] ?? state['SharedDisplayBounds'], prepared);
        }
      }
    }

    const effectiveRawScreenshot = typeof obs.Snapshot['ScreenshotBase64'] === 'string' ? obs.Snapshot['ScreenshotBase64'] : rawScreenshot;
    const renderedZoom = await renderPendingZoomCrop(activeZoomRequest, effectiveRawScreenshot, prepared, displayRect, frameProcessor);
    if (options.Signal?.aborted) {
      return buildAbortedResult(loopState);
    }

    const axCatalog = renderedZoom
      ? ''
      : buildAccessibilityCatalogFromResponse(obs.AccessibilityTreeRes, displayRect);
    const requestedModelId = loopState.EscalateNextRound ? resolveOverrideModelId([ESCALATION_MODEL_NAME]) : overrideModelId;
    const roundOverrideModelId = applyModelOverridePermission(requestedModelId, canOverrideModel, loopState);
    const roundEffortLevel = loopState.EscalateNextRound ? ESCALATION_EFFORT_LEVEL : effortLevel;
    loopState.EscalateNextRound = false;

    const planned = await requestNextActions({
      provider: options.Provider,
      promptId,
      overrideModelId: roundOverrideModelId,
      effortLevel: roundEffortLevel,
      goal,
      visualGuidance,
      round,
      stepsExecuted: loopState.StepsExecuted,
      maxSteps,
      logicalWidth: displayRect.Width,
      logicalHeight: displayRect.Height,
      activeWindow: loopState.LastActiveWindow,
      accessibilityCatalog: axCatalog,
      history: loopState.History.slice(-MAX_HISTORY_ITEMS),
      imageBase64: renderedZoom ? renderedZoom.Base64 : prepared.Base64,
      mimeType: renderedZoom ? renderedZoom.MimeType : prepared.MimeType,
      zoomContext: renderedZoom
        ? { MissedClick: activeZoomRequest?.MissedClick === true, Crop: renderedZoom.Crop }
        : undefined,
    });
    if (options.Signal?.aborted) {
      return buildAbortedResult(loopState);
    }
    if (planned.ModelName) {
      loopState.LastModelName = planned.ModelName;
    }
    if (!planned.Actions || planned.Actions.length === 0) {
      return buildGoalResult(
        false,
        'error',
        loopState.StepsExecuted,
        loopState.LastModelName,
        planned.Error ?? 'Planner did not return a valid action.',
        loopState.LastActiveWindow,
        loopState.History
      );
    }

    const stepsBeforeRound = loopState.StepsExecuted;
    const batchOutcome = await executePlannedActionBatch({
      options,
      loopState,
      round,
      maxSteps,
      actions: planned.Actions,
      displayRect,
      renderedZoom,
      currentObs: { ...obs, PreparedFrame: prepared },
    });
    if (batchOutcome.TerminalResult) {
      if (loopState.StepsExecuted > stepsBeforeRound) {
        options.OnStepExecuted?.();
      }
      return batchOutcome.TerminalResult;
    }
    if (batchOutcome.SkipPostRoundSettle) {
      continue;
    }

    if (maxSteps === null || loopState.StepsExecuted < maxSteps) {
      const settleStop = await runPostRoundSettleAndMissCheck({
        options,
        loopState,
        frameProcessor,
        previousBounds: displayRect,
        previousFrame: prepared,
        executedWait: batchOutcome.ExecutedWait,
        executedClickCoords: batchOutcome.ExecutedClickCoords,
        executedDragTarget: batchOutcome.ExecutedDragTarget,
        executedScrollCoords: batchOutcome.ExecutedScrollCoords,
        executedAppLaunchSequence: batchOutcome.ExecutedAppLaunchSequence,
        wasZoomRound: renderedZoom !== null,
      });
      if (settleStop) {
        return settleStop;
      }
    }
    if (loopState.StepsExecuted > stepsBeforeRound) {
      options.OnStepExecuted?.();
    }
  }

  return buildGoalResult(
    false,
    'max_steps',
    maxSteps ?? loopState.StepsExecuted,
    loopState.LastModelName,
    `Reached step limit (${maxSteps ?? loopState.StepsExecuted}) before confirming completion. You can invoke run_goal again to continue from the current screen.`,
    loopState.LastActiveWindow,
    loopState.History
  );
}

// ─── Round Observation, Batch Execution & Post-Click Verification ────────────

function createInitialLoopState(): GoalLoopState {
  return {
    History: [],
    ActionCounts: new Map<string, number>(),
    EscalationsByRegion: new Map<string, number>(),
    RelocatedWindowKeys: new Set<string>(),
    TotalEscalations: 0,
    LastActionKey: null,
    LastClickCoords: null,
    PendingScrollVerificationHint: null,
    EscalateNextRound: false,
    PendingZoom: null,
    CarriedObservation: null,
    ConsecutiveSameAction: 0,
    LastModelName: null,
    LastActiveWindow: undefined,
    StepsExecuted: 0,
    ModelOverrideOmittedWarned: false,
  };
}

function parseOptionalMaxSteps(raw: number | undefined): number | null {
  return typeof raw === 'number' && Number.isFinite(raw) && Math.floor(raw) > 0 ? Math.floor(raw) : null;
}

async function acquireRoundObservation(
  options: RunDesktopControlGoalOptions,
  loopState: GoalLoopState,
  activeZoom: PendingZoomRequest | null
): Promise<CapturedRoundObservation> {
  if (activeZoom?.ReuseObservation) {
    return activeZoom.ReuseObservation;
  }
  const carried = loopState.CarriedObservation;
  loopState.CarriedObservation = null;
  if (carried) {
    const axTreeRes = await fetchAccessibilityTreeOptional(options.Bridge);
    return {
      Snapshot: carried.Snapshot,
      ActiveWindowRes: carried.ActiveWindowRes,
      AccessibilityTreeRes: axTreeRes,
      PreparedFrame: carried.PreparedFrame,
    };
  }
  const [snap, activeWinRes, axTreeRes] = await Promise.all([
    options.Bridge.ExecuteAction({ Kind: 'snapshot' }),
    options.Bridge.ExecuteAction({ Kind: 'getActiveWindowInfo' }),
    fetchAccessibilityTreeOptional(options.Bridge),
  ]);
  return {
    Snapshot: snap,
    ActiveWindowRes: activeWinRes,
    AccessibilityTreeRes: axTreeRes,
    PreparedFrame: null,
  };
}

async function fetchAccessibilityTreeOptional(bridge: DesktopGoalBridge): Promise<Record<string, unknown> | null> {
  try {
    const res = await bridge.ExecuteAction({ Kind: 'getAccessibilityTree', MaxDepth: AX_TREE_MAX_DEPTH });
    return res && typeof res === 'object' ? res : null;
  } catch {
    return null;
  }
}

function resolveSharedDisplayRect(rawBounds: unknown, prepared: PreparedDesktopFrame): SharedDisplayRect {
  const rec = rawBounds && typeof rawBounds === 'object' ? (rawBounds as Record<string, unknown>) : null;
  const width = typeof rec?.['Width'] === 'number' && rec['Width'] > 0 ? rec['Width'] : prepared.Width;
  const height = typeof rec?.['Height'] === 'number' && rec['Height'] > 0 ? rec['Height'] : prepared.Height;
  const x = typeof rec?.['X'] === 'number' && Number.isFinite(rec['X']) ? rec['X'] : 0;
  const y = typeof rec?.['Y'] === 'number' && Number.isFinite(rec['Y']) ? rec['Y'] : 0;
  return { X: x, Y: y, Width: width, Height: height };
}

async function renderPendingZoomCrop(
  pendingZoom: PendingZoomRequest | null,
  rawScreenshot: string,
  prepared: PreparedDesktopFrame,
  displayRect: SharedDisplayRect,
  frameProcessor: DesktopGoalFrameProcessor
): Promise<RenderedZoomCrop | null> {
  if (!pendingZoom) {
    return null;
  }
  const cropRect = ComputeZoomCropRect({
    CenterNormX: pendingZoom.CenterX,
    CenterNormY: pendingZoom.CenterY,
    LogicalWidth: displayRect.Width,
    LogicalHeight: displayRect.Height,
    RawImageWidth: prepared.NaturalWidth,
    RawImageHeight: prepared.NaturalHeight,
  });
  return frameProcessor.RenderZoomCrop(
    rawScreenshot,
    cropRect,
    pendingZoom.MissedClick ? { X: pendingZoom.CenterX, Y: pendingZoom.CenterY } : undefined
  );
}

function buildAccessibilityCatalogFromResponse(
  axTreeRes: Record<string, unknown> | null,
  displayRect: SharedDisplayRect
): string {
  if (!axTreeRes || axTreeRes['Allowed'] !== true || axTreeRes['Executed'] !== true) {
    return '';
  }
  const tree = axTreeRes['AccessibilityTree'];
  if (!tree || typeof tree !== 'object') {
    return '';
  }
  return FormatAccessibilityCatalog(tree as AccessibilityTreeNodeLike, displayRect);
}

interface BatchExecutionOutcome {
  readonly TerminalResult?: DesktopControlGoalResult;
  readonly ExecutedWait: boolean;
  readonly ExecutedClickCoords: { readonly x: number; readonly y: number } | null;
  readonly ExecutedDragTarget: DragTargetCoords | null;
  readonly ExecutedScrollCoords: { readonly x: number; readonly y: number } | null;
  readonly ExecutedAppLaunchSequence: boolean;
  readonly SkipPostRoundSettle: boolean;
}

const EMPTY_BATCH_FLAGS = {
  ExecutedWait: false,
  ExecutedClickCoords: null,
  ExecutedDragTarget: null,
  ExecutedScrollCoords: null,
  ExecutedAppLaunchSequence: false,
  SkipPostRoundSettle: false,
} as const;

async function executePlannedActionBatch(params: {
  readonly options: RunDesktopControlGoalOptions;
  readonly loopState: GoalLoopState;
  readonly round: number;
  readonly maxSteps: number | null;
  readonly actions: readonly DesktopPlannerAction[];
  readonly displayRect: SharedDisplayRect;
  readonly renderedZoom: RenderedZoomCrop | null;
  readonly currentObs: CapturedRoundObservation;
}): Promise<BatchExecutionOutcome> {
  const { options, loopState, round, maxSteps, actions, displayRect, renderedZoom, currentObs } = params;
  let executedWait = false;
  let executedClickCoords: { readonly x: number; readonly y: number } | null = null;
  let executedDragTarget: DragTargetCoords | null = null;
  let executedScrollCoords: { readonly x: number; readonly y: number } | null = null;
  let executedAppLaunchSequence = false;

  for (let i = 0; i < actions.length; i += 1) {
    if (options.Signal?.aborted) {
      return { TerminalResult: buildAbortedResult(loopState), ...EMPTY_BATCH_FLAGS };
    }
    if (maxSteps !== null && loopState.StepsExecuted >= maxSteps) {
      break;
    }
    if (i > 0) {
      const midBatchStop = await checkLeaseAndAbort(options, loopState);
      if (midBatchStop) {
        return { TerminalResult: midBatchStop, ...EMPTY_BATCH_FLAGS };
      }
    }

    const action = remapActionFromZoomCrop(actions[i], renderedZoom);
    const controlOutcome = await handleNonMutatingControlAction(action, options, loopState, renderedZoom !== null, currentObs);
    if (controlOutcome) {
      if (controlOutcome.ContinueLoop) {
        executedWait = controlOutcome.ExecutedWait;
        continue;
      }
      return controlOutcome.Outcome;
    }

    const blockedReason = getBlockedWindowHideShortcutReason(action);
    if (blockedReason) {
      console.warn(`[ControlDesktop:run_goal] round ${round} blocked: ${blockedReason}`);
      loopState.History.push(`Step ${loopState.StepsExecuted + 1}: blocked (${formatActionSpec(action, null)}) — ${blockedReason}`);
      break;
    }

    const payload = buildBridgePayload(action, displayRect, loopState.LastActiveWindow);
    if (!payload) {
      loopState.History.push(`Step ${loopState.StepsExecuted + 1}: skipped invalid ${action.action}`);
      break;
    }

    const clickCoords = extractClickCoordinates(action);
    if (maybeEscalateNearRepeatClick(clickCoords, options, loopState, round, currentObs, renderedZoom !== null)) {
      return { ...EMPTY_BATCH_FLAGS, SkipPostRoundSettle: true };
    }

    const spec = formatActionSpec(action, payload);
    const repeatKey = formatActionSpec(action, null);
    const repeatStop = recordAndCheckActionRepeats(loopState, repeatKey, spec, clickCoords);
    if (repeatStop) {
      return { TerminalResult: repeatStop, ...EMPTY_BATCH_FLAGS };
    }

    if (options.Signal?.aborted) {
      return { TerminalResult: buildAbortedResult(loopState), ...EMPTY_BATCH_FLAGS };
    }
    const outcome = await options.Bridge.ExecuteAction(payload);
    loopState.StepsExecuted += 1;
    const ok = outcome['Allowed'] === true && outcome['Executed'] === true;
    const detail = ok ? 'ok' : String(outcome['Reason'] ?? outcome['ErrorCode'] ?? 'blocked');
    console.warn(`[ControlDesktop:run_goal] round ${round} step ${loopState.StepsExecuted}${maxSteps !== null ? `/${maxSteps}` : ''} ${spec} (${detail})`);
    loopState.History.push(`Step ${loopState.StepsExecuted}: ${spec} (${detail})`);
    if (options.Signal?.aborted) {
      return { TerminalResult: buildAbortedResult(loopState), ...EMPTY_BATCH_FLAGS };
    }
    if (!ok) {
      if (
        outcome['Allowed'] === false ||
        outcome['ErrorCode'] === 'lease_paused' ||
        outcome['ErrorCode'] === 'mouse_takeover_paused'
      ) {
        return {
          TerminalResult: buildGoalResult(
            false,
            'stopped',
            loopState.StepsExecuted,
            loopState.LastModelName,
            String(outcome['Reason'] ?? 'Desktop control paused.'),
            loopState.LastActiveWindow,
            loopState.History
          ),
          ...EMPTY_BATCH_FLAGS,
        };
      }
      break;
    }

    if (action.action !== 'scroll') {
      loopState.PendingScrollVerificationHint = null;
    }
    if (clickCoords) {
      executedClickCoords = clickCoords;
    }
    const dragCoords = extractDragCoordinates(action);
    if (dragCoords) {
      executedDragTarget = dragCoords;
    }
    if (action.action === 'scroll') {
      executedScrollCoords = extractNormalizedScrollPoint(action, payload, displayRect);
    }
    if (isAppLaunchKeyAction(action)) {
      executedAppLaunchSequence = true;
    }
    executedWait = false;
    const nextAction = actions[i + 1];
    if (nextAction && isExecutableMutatingKind(nextAction.action)) {
      await delay(MICRO_BATCH_STEP_DELAY_MS, options.Signal);
      if (options.Signal?.aborted) {
        return { TerminalResult: buildAbortedResult(loopState), ...EMPTY_BATCH_FLAGS };
      }
    }
  }

  return {
    ExecutedWait: executedWait,
    ExecutedClickCoords: executedClickCoords,
    ExecutedDragTarget: executedDragTarget,
    ExecutedScrollCoords: executedScrollCoords,
    ExecutedAppLaunchSequence: executedAppLaunchSequence,
    SkipPostRoundSettle: false,
  };
}

function remapActionFromZoomCrop(action: DesktopPlannerAction, renderedZoom: RenderedZoomCrop | null): DesktopPlannerAction {
  if (!renderedZoom) {
    return action;
  }
  const hasPoint = typeof action.x === 'number' && typeof action.y === 'number';
  const mappedStart = hasPoint ? MapZoomCropToNormalized(renderedZoom.Crop, action.x!, action.y!) : null;
  const hasEnd = typeof action.endX === 'number' && typeof action.endY === 'number';
  const mappedEnd = hasEnd ? MapZoomCropToNormalized(renderedZoom.Crop, action.endX!, action.endY!) : null;
  if (!mappedStart && !mappedEnd) {
    return action;
  }
  return {
    ...action,
    ...(mappedStart ? { x: mappedStart.X, y: mappedStart.Y } : {}),
    ...(mappedEnd ? { endX: mappedEnd.X, endY: mappedEnd.Y } : {}),
  };
}

async function handleNonMutatingControlAction(
  action: DesktopPlannerAction,
  options: RunDesktopControlGoalOptions,
  loopState: GoalLoopState,
  inZoomMode: boolean,
  currentObs: CapturedRoundObservation
): Promise<
  | { readonly ContinueLoop: true; readonly ExecutedWait: boolean }
  | { readonly ContinueLoop: false; readonly Outcome: BatchExecutionOutcome }
  | null
> {
  if (action.action === 'done') {
    if (loopState.PendingScrollVerificationHint) {
      const hint = loopState.PendingScrollVerificationHint;
      loopState.PendingScrollVerificationHint = null;
      loopState.History.push(
        `Hint: Cannot mark done immediately after an unverified zero-diff scroll. ${hint}`
      );
      return {
        ContinueLoop: false,
        Outcome: { ...EMPTY_BATCH_FLAGS, SkipPostRoundSettle: true },
      };
    }
    loopState.History.push(`Step ${loopState.StepsExecuted + 1}: done`);
    return {
      ContinueLoop: false,
      Outcome: {
        TerminalResult: buildGoalResult(
          true,
          'done',
          loopState.StepsExecuted,
          loopState.LastModelName,
          'Desktop control goal completed.',
          loopState.LastActiveWindow,
          loopState.History
        ),
        ...EMPTY_BATCH_FLAGS,
      },
    };
  }
  if (action.action === 'needs_user') {
    loopState.History.push(`Step ${loopState.StepsExecuted + 1}: needs_user`);
    return {
      ContinueLoop: false,
      Outcome: {
        TerminalResult: buildGoalResult(
          false,
          'needs_user',
          loopState.StepsExecuted,
          loopState.LastModelName,
          'User confirmation or manual intervention is required to continue.',
          loopState.LastActiveWindow,
          loopState.History
        ),
        ...EMPTY_BATCH_FLAGS,
      },
    };
  }
  if (action.action === 'wait') {
    const waitMs = clampWaitDurationMs(action.ms);
    loopState.History.push(`Step ${loopState.StepsExecuted + 1}: wait(${waitMs}ms)`);
    await delay(waitMs, options.Signal);
    if (options.Signal?.aborted) {
      return {
        ContinueLoop: false,
        Outcome: { TerminalResult: buildAbortedResult(loopState), ...EMPTY_BATCH_FLAGS, ExecutedWait: true },
      };
    }
    return { ContinueLoop: true, ExecutedWait: true };
  }
  if (action.action === 'zoom_click' || action.action === 'zoom') {
    if (!inZoomMode && typeof action.x === 'number' && typeof action.y === 'number') {
      loopState.PendingZoom = {
        CenterX: action.x,
        CenterY: action.y,
        MissedClick: false,
        ReuseObservation: currentObs,
      };
      loopState.History.push(`Zoom requested at (${Math.round(action.x)},${Math.round(action.y)})`);
    }
    return {
      ContinueLoop: false,
      Outcome: { ...EMPTY_BATCH_FLAGS, SkipPostRoundSettle: true },
    };
  }
  return null;
}

function extractClickCoordinates(action: DesktopPlannerAction): { x: number; y: number } | null {
  if ((action.action === 'click' || action.action === 'double_click') && typeof action.x === 'number' && typeof action.y === 'number') {
    return { x: action.x, y: action.y };
  }
  return null;
}

function extractDragCoordinates(action: DesktopPlannerAction): DragTargetCoords | null {
  if (
    action.action === 'drag' &&
    typeof action.x === 'number' &&
    typeof action.y === 'number' &&
    typeof action.endX === 'number' &&
    typeof action.endY === 'number'
  ) {
    return { fromX: action.x, fromY: action.y, toX: action.endX, toY: action.endY };
  }
  return null;
}

function isAppLaunchKeyAction(action: DesktopPlannerAction): boolean {
  if (action.action !== 'key_press' || typeof action.key !== 'string') {
    return false;
  }
  const key = action.key.trim().toLowerCase();
  if (key === 'return' || key === 'enter') {
    return true;
  }
  if (key === 'space') {
    return (action.modifiers ?? []).some((m) => {
      const lower = m.trim().toLowerCase();
      return lower === 'command' || lower === 'cmd' || lower === 'meta' || lower === 'controlormeta';
    });
  }
  return false;
}

function chooseDragZoomCenter(drag: DragTargetCoords): { readonly X: number; readonly Y: number } {
  const span = Math.hypot(drag.toX - drag.fromX, drag.toY - drag.fromY);
  if (span <= DRAG_MIDPOINT_ZOOM_SPAN_UNITS) {
    return { X: Math.round((drag.fromX + drag.toX) / 2), Y: Math.round((drag.fromY + drag.toY) / 2) };
  }
  return { X: drag.fromX, Y: drag.fromY };
}

function getOffDisplayWindowKey(
  activeWindow: Record<string, unknown> | undefined,
  displayRect: SharedDisplayRect
): string | null {
  if (!activeWindow || displayRect.Width <= 0 || displayRect.Height <= 0) {
    return null;
  }
  const rawBounds = activeWindow['Bounds'];
  if (!rawBounds || typeof rawBounds !== 'object') {
    return null;
  }
  const b = rawBounds as Record<string, unknown>;
  const bx = b['X'];
  const by = b['Y'];
  const bw = b['Width'];
  const bh = b['Height'];
  if (
    typeof bx !== 'number' ||
    typeof by !== 'number' ||
    typeof bw !== 'number' ||
    typeof bh !== 'number' ||
    bw <= 0 ||
    bh <= 0
  ) {
    return null;
  }
  const centerX = bx + bw / 2;
  const centerY = by + bh / 2;
  const centerInside =
    centerX >= displayRect.X &&
    centerX < displayRect.X + displayRect.Width &&
    centerY >= displayRect.Y &&
    centerY < displayRect.Y + displayRect.Height;
  const overlapW = Math.max(0, Math.min(bx + bw, displayRect.X + displayRect.Width) - Math.max(bx, displayRect.X));
  const overlapH = Math.max(0, Math.min(by + bh, displayRect.Y + displayRect.Height) - Math.max(by, displayRect.Y));
  const overlapRatio = (overlapW * overlapH) / (bw * bh);
  if (centerInside && overlapRatio >= WINDOW_ON_DISPLAY_MIN_OVERLAP_RATIO) {
    return null;
  }
  const app = typeof activeWindow['AppName'] === 'string' ? activeWindow['AppName'] : '';
  const title = typeof activeWindow['WindowTitle'] === 'string' ? activeWindow['WindowTitle'] : '';
  return `${app}:${title}:${Math.round(bx)},${Math.round(by)},${Math.round(bw)},${Math.round(bh)}`;
}

async function maybeRelocateActiveWindowToSharedDisplay(
  options: RunDesktopControlGoalOptions,
  loopState: GoalLoopState,
  displayRect: SharedDisplayRect,
  currentObs: CapturedRoundObservation
): Promise<CapturedRoundObservation | null> {
  const activeWin =
    currentObs.ActiveWindowRes['ActiveWindow'] && typeof currentObs.ActiveWindowRes['ActiveWindow'] === 'object'
      ? (currentObs.ActiveWindowRes['ActiveWindow'] as Record<string, unknown>)
      : undefined;
  const key = getOffDisplayWindowKey(activeWin, displayRect);
  if (!key || loopState.RelocatedWindowKeys.has(key)) {
    return null;
  }
  loopState.RelocatedWindowKeys.add(key);
  let moveRes: Record<string, unknown>;
  try {
    moveRes = await options.Bridge.ExecuteAction({ Kind: 'moveActiveWindowToDisplay' });
  } catch {
    return null;
  }
  if (moveRes['Allowed'] !== true || moveRes['Executed'] !== true || moveRes['WindowMoved'] !== true) {
    return null;
  }
  const appLabel = typeof activeWin?.['AppName'] === 'string' && activeWin['AppName'].trim() ? activeWin['AppName'].trim() : 'active window';
  loopState.History.push(`Auto-moved "${appLabel}" onto the shared display.`);
  await delay(INITIAL_CLICK_SETTLE_MS, options.Signal);
  if (options.Signal?.aborted) {
    return null;
  }
  const [snap, activeWinRes, axTreeRes] = await Promise.all([
    options.Bridge.ExecuteAction({ Kind: 'snapshot' }),
    options.Bridge.ExecuteAction({ Kind: 'getActiveWindowInfo' }),
    fetchAccessibilityTreeOptional(options.Bridge),
  ]);
  return {
    Snapshot: snap,
    ActiveWindowRes: activeWinRes,
    AccessibilityTreeRes: axTreeRes,
    PreparedFrame: null,
  };
}

function getTargetRegionKey(x: number, y: number): string {
  return `${Math.round(x / ESCALATION_REGION_BUCKET_UNITS)}:${Math.round(y / ESCALATION_REGION_BUCKET_UNITS)}`;
}

function consumeEscalationBudget(loopState: GoalLoopState, x: number, y: number): boolean {
  if (loopState.TotalEscalations >= MAX_ESCALATIONS_PER_GOAL) {
    return false;
  }
  const key = getTargetRegionKey(x, y);
  const used = loopState.EscalationsByRegion.get(key) ?? 0;
  if (used >= MAX_ESCALATIONS_PER_TARGET) {
    return false;
  }
  loopState.EscalationsByRegion.set(key, used + 1);
  loopState.TotalEscalations += 1;
  return true;
}

function maybeEscalateNearRepeatClick(
  clickCoords: { x: number; y: number } | null,
  options: RunDesktopControlGoalOptions,
  loopState: GoalLoopState,
  round: number,
  currentObs: CapturedRoundObservation,
  inZoomMode: boolean
): boolean {
  if (inZoomMode) {
    return false;
  }
  const isNearRepeatClick =
    clickCoords !== null &&
    loopState.LastClickCoords !== null &&
    Math.hypot(clickCoords.x - loopState.LastClickCoords.x, clickCoords.y - loopState.LastClickCoords.y) <=
      NEAR_CLICK_DISTANCE_UNITS;
  if (!isNearRepeatClick || !loopState.LastClickCoords || !clickCoords || options.PreferredModels?.length) {
    return false;
  }
  const escalationModelId = resolveOverrideModelId([ESCALATION_MODEL_NAME]);
  if (!escalationModelId || !consumeEscalationBudget(loopState, clickCoords.x, clickCoords.y)) {
    return false;
  }
  loopState.EscalateNextRound = true;
  loopState.PendingZoom = {
    CenterX: clickCoords.x,
    CenterY: clickCoords.y,
    MissedClick: true,
    ReuseObservation: currentObs,
  };
  loopState.History.push(
    `Hint: Previous click at (${Math.round(loopState.LastClickCoords.x)},${Math.round(loopState.LastClickCoords.y)}) had no visible effect — inspect the exact clickable element bounds carefully or try an alternative interaction like keyboard navigation / different coordinates.`
  );
  console.warn(
    `[ControlDesktop:run_goal] round ${round} escalating near-duplicate click (${Math.round(clickCoords.x)},${Math.round(clickCoords.y)}) to ${ESCALATION_MODEL_NAME} (${ESCALATION_EFFORT_LEVEL})`
  );
  return true;
}

function recordAndCheckActionRepeats(
  loopState: GoalLoopState,
  repeatKey: string,
  spec: string,
  clickCoords: { x: number; y: number } | null
): DesktopControlGoalResult | null {
  loopState.ConsecutiveSameAction = repeatKey === loopState.LastActionKey ? loopState.ConsecutiveSameAction + 1 : 1;
  loopState.LastActionKey = repeatKey;
  loopState.LastClickCoords = clickCoords;
  const totalRepeats = (loopState.ActionCounts.get(repeatKey) ?? 0) + 1;
  loopState.ActionCounts.set(repeatKey, totalRepeats);

  // G3: summary-based early completion removed; actions must execute and be verified.
  if (loopState.ConsecutiveSameAction > MAX_CONSECUTIVE_IDENTICAL_ACTIONS || totalRepeats > MAX_TOTAL_IDENTICAL_ACTIONS) {
    loopState.History.push(`Step ${loopState.StepsExecuted + 1}: stopped repeating ${spec}`);
    return buildGoalResult(
      false,
      'needs_user',
      loopState.StepsExecuted,
      loopState.LastModelName,
      `Stopped after repeating ${repeatKey} without visible progress.`,
      loopState.LastActiveWindow,
      loopState.History
    );
  }
  return null;
}

async function runPostRoundSettleAndMissCheck(params: {
  readonly options: RunDesktopControlGoalOptions;
  readonly loopState: GoalLoopState;
  readonly frameProcessor: DesktopGoalFrameProcessor;
  readonly previousBounds: SharedDisplayRect;
  readonly previousFrame: PreparedDesktopFrame;
  readonly executedWait: boolean;
  readonly executedClickCoords: { readonly x: number; readonly y: number } | null;
  readonly executedDragTarget: DragTargetCoords | null;
  readonly executedScrollCoords: { readonly x: number; readonly y: number } | null;
  readonly executedAppLaunchSequence: boolean;
  readonly wasZoomRound: boolean;
}): Promise<DesktopControlGoalResult | null> {
  const {
    options,
    loopState,
    frameProcessor,
    previousBounds,
    previousFrame,
    executedWait,
    executedClickCoords,
    executedDragTarget,
    executedScrollCoords,
    executedAppLaunchSequence,
    wasZoomRound,
  } = params;
  if (executedWait) {
    return null;
  }
  if (!executedClickCoords && !executedDragTarget && !executedScrollCoords && !executedAppLaunchSequence) {
    await delay(INITIAL_CLICK_SETTLE_MS, options.Signal);
    return options.Signal?.aborted ? buildAbortedResult(loopState) : null;
  }

  const settled = await WaitForPostClickSettle({
    CaptureObservation: async () => {
      const [snap, activeWinRes] = await Promise.all([
        options.Bridge.ExecuteAction({ Kind: 'snapshot' }),
        options.Bridge.ExecuteAction({ Kind: 'getActiveWindowInfo' }),
      ]);
      return { Snapshot: snap, ActiveWindowRes: activeWinRes };
    },
    PrepareFrame: (raw) => frameProcessor.PrepareFrame(raw),
    PreviousBounds: previousBounds,
    PreviousActiveWindow: loopState.LastActiveWindow,
    PreviousFrame: previousFrame,
    Delay: delay,
    Signal: options.Signal,
  });
  if (settled.Aborted || options.Signal?.aborted) {
    return buildAbortedResult(loopState);
  }

  let nextObs: CapturedRoundObservation = {
    Snapshot: settled.Snapshot,
    ActiveWindowRes: settled.ActiveWindowRes,
    AccessibilityTreeRes: null,
    PreparedFrame: settled.PreparedFrame,
  };
  if (executedAppLaunchSequence) {
    const relocated = await maybeRelocateActiveWindowToSharedDisplay(options, loopState, previousBounds, nextObs);
    if (options.Signal?.aborted) {
      return buildAbortedResult(loopState);
    }
    if (relocated) {
      nextObs = relocated;
      if (relocated.ActiveWindowRes['ActiveWindow'] && typeof relocated.ActiveWindowRes['ActiveWindow'] === 'object') {
        loopState.LastActiveWindow = relocated.ActiveWindowRes['ActiveWindow'] as Record<string, unknown>;
      }
    }
  }
  loopState.CarriedObservation = nextObs;

  if (!wasZoomRound && settled.PreparedFrame && executedClickCoords) {
    const diff = ComputeLumaDiff(previousFrame.LumaSample, settled.PreparedFrame.LumaSample, {
      X: executedClickCoords.x,
      Y: executedClickCoords.y,
    });
    if (diff && !diff.HasVisualChange && consumeEscalationBudget(loopState, executedClickCoords.x, executedClickCoords.y)) {
      if (!options.PreferredModels?.length && resolveOverrideModelId([ESCALATION_MODEL_NAME])) {
        loopState.EscalateNextRound = true;
      }
      loopState.PendingZoom = {
        CenterX: executedClickCoords.x,
        CenterY: executedClickCoords.y,
        MissedClick: true,
      };
      loopState.History.push(
        `Hint: Previous click at (${Math.round(executedClickCoords.x)},${Math.round(executedClickCoords.y)}) produced near-zero visual change — inspect the zoomed 1:1 crop carefully to hit the exact target.`
      );
    }
  } else if (!wasZoomRound && settled.PreparedFrame && executedDragTarget) {
    const startDiff = ComputeLumaDiff(previousFrame.LumaSample, settled.PreparedFrame.LumaSample, {
      X: executedDragTarget.fromX,
      Y: executedDragTarget.fromY,
    });
    const endDiff = ComputeLumaDiff(previousFrame.LumaSample, settled.PreparedFrame.LumaSample, {
      X: executedDragTarget.toX,
      Y: executedDragTarget.toY,
    });
    const noDragEffect =
      (startDiff !== null || endDiff !== null) &&
      startDiff?.HasVisualChange !== true &&
      endDiff?.HasVisualChange !== true;
    const zoomCenter = chooseDragZoomCenter(executedDragTarget);
    if (noDragEffect && consumeEscalationBudget(loopState, zoomCenter.X, zoomCenter.Y)) {
      if (!options.PreferredModels?.length && resolveOverrideModelId([ESCALATION_MODEL_NAME])) {
        loopState.EscalateNextRound = true;
      }
      loopState.PendingZoom = {
        CenterX: zoomCenter.X,
        CenterY: zoomCenter.Y,
        MissedClick: true,
      };
      loopState.History.push(
        `Hint: Previous drag (${Math.round(executedDragTarget.fromX)},${Math.round(executedDragTarget.fromY)})->(${Math.round(executedDragTarget.toX)},${Math.round(executedDragTarget.toY)}) produced near-zero visual change — inspect the zoomed 1:1 crop carefully to fix horizontal/vertical alignment on the handle/track (for AXSlider controls, prefer set_element_value or clicking directly along the track centerline).`
      );
    }
  } else if (settled.PreparedFrame && executedScrollCoords) {
    const scrollDiff = ComputeLumaDiff(previousFrame.LumaSample, settled.PreparedFrame.LumaSample, {
      X: executedScrollCoords.x,
      Y: executedScrollCoords.y,
    });
    if (scrollDiff && !scrollDiff.HasVisualChange) {
      const hint = `Hint: Scroll at (${Math.round(executedScrollCoords.x)},${Math.round(executedScrollCoords.y)}) produced zero visual change — verify cursor (x,y) is centered inside the target scrollable pane (not sidebar/margin), check direction, or confirm if already at top/bottom.`;
      loopState.PendingScrollVerificationHint = hint;
      loopState.History.push(hint);
    } else if (scrollDiff?.HasVisualChange) {
      loopState.PendingScrollVerificationHint = null;
    }
  }
  return null;
}

function isExecutableMutatingKind(kind: DesktopPlannerAction['action']): boolean {
  return kind !== 'wait' && kind !== 'done' && kind !== 'needs_user' && kind !== 'zoom_click' && kind !== 'zoom';
}

function buildAbortedResult(loopState: GoalLoopState): DesktopControlGoalResult {
  return buildGoalResult(
    false,
    'stopped',
    loopState.StepsExecuted,
    loopState.LastModelName,
    'Desktop control goal cancelled.',
    loopState.LastActiveWindow,
    loopState.History
  );
}

function buildGoalResult(
  success: boolean,
  status: DesktopControlGoalResult['Status'],
  stepsExecuted: number,
  modelName: string | null,
  summary: string,
  lastActiveWindow: Record<string, unknown> | undefined,
  steps: readonly string[]
): DesktopControlGoalResult {
  return {
    Success: success,
    Status: status,
    StepsExecuted: stepsExecuted,
    ModelName: modelName,
    Summary: summary,
    ...(lastActiveWindow ? { LastActiveWindow: lastActiveWindow } : {}),
    Steps: steps,
  };
}

async function checkLeaseAndAbort(
  options: RunDesktopControlGoalOptions,
  loopState: GoalLoopState
): Promise<DesktopControlGoalResult | null> {
  if (options.Signal?.aborted) {
    return buildAbortedResult(loopState);
  }
  const state = await options.Bridge.GetState();
  if (options.Signal?.aborted) {
    return buildAbortedResult(loopState);
  }
  const activeLease = state['ActiveLease'] as Record<string, unknown> | null | undefined;
  const leaseStatus = typeof activeLease?.['Status'] === 'string' ? activeLease['Status'] : null;
  if (leaseStatus !== 'active') {
    const reason =
      leaseStatus === 'paused'
        ? 'Desktop control was paused (for example, by mouse movement). Ask the user to resume before continuing.'
        : 'Desktop control lease is no longer active. Request consent before continuing.';
    return buildGoalResult(false, 'stopped', loopState.StepsExecuted, loopState.LastModelName, reason, loopState.LastActiveWindow, loopState.History);
  }
  return null;
}

function clampWaitDurationMs(rawMs: number | undefined): number {
  if (typeof rawMs !== 'number' || !Number.isFinite(rawMs)) {
    return INITIAL_CLICK_SETTLE_MS;
  }
  return Math.max(0, Math.min(MAX_WAIT_ACTION_MS, Math.round(rawMs)));
}

function getBlockedWindowHideShortcutReason(action: DesktopPlannerAction): string | null {
  if (action.action !== 'key_press' || typeof action.key !== 'string') {
    return null;
  }
  const key = action.key.trim().toLowerCase();
  const mods = new Set((action.modifiers ?? []).map((m) => m.trim().toLowerCase()));
  const hasCmd = mods.has('command') || mods.has('cmd') || mods.has('meta') || mods.has('controlormeta');
  if (key === 'f11') {
    return 'Blocked F11 (Show Desktop hides all windows).';
  }
  if (hasCmd && (key === 'h' || key === 'm' || key === 'w')) {
    return `Blocked command+${key} (hides, minimizes, or closes windows).`;
  }
  return null;
}

function formatActionSpec(action: DesktopPlannerAction, payload: Record<string, unknown> | null): string {
  switch (action.action) {
    case 'click':
    case 'double_click':
    case 'move_mouse': {
      const norm = `(${Math.round(action.x ?? 0)},${Math.round(action.y ?? 0)})`;
      const px =
        payload && typeof payload['X'] === 'number' && typeof payload['Y'] === 'number'
          ? `->(${payload['X']},${payload['Y']})`
          : '';
      return `${action.action}${norm}${px}`;
    }
    case 'drag': {
      const from = `(${Math.round(action.x ?? 0)},${Math.round(action.y ?? 0)})->(${Math.round(action.endX ?? 0)},${Math.round(action.endY ?? 0)})`;
      const px =
        payload &&
        typeof payload['FromX'] === 'number' &&
        typeof payload['FromY'] === 'number' &&
        typeof payload['ToX'] === 'number' &&
        typeof payload['ToY'] === 'number'
          ? ` [${payload['FromX']},${payload['FromY']}->${payload['ToX']},${payload['ToY']}]`
          : '';
      return `drag${from}${px}`;
    }
    case 'key_press': {
      const prefix = action.modifiers && action.modifiers.length > 0 ? `${action.modifiers.join('+')}+` : '';
      return `key_press(${prefix}${action.key ?? ''})`;
    }
    case 'type_text':
      return `type_text([REDACTED, ${(action.text ?? '').length} chars])`;
    case 'scroll': {
      const coord =
        payload && typeof payload['X'] === 'number' && typeof payload['Y'] === 'number'
          ? `, at=(${payload['X']},${payload['Y']})`
          : '';
      return `scroll(deltaY=${action.deltaY ?? 0}${coord})`;
    }
    case 'set_element_value': {
      const label = action.name ? ` "${action.name}"` : '';
      return `set_element_value(${action.role ?? ''}${label}=${action.value ?? ''}${action.normalized ? ' norm' : ''})`;
    }
    default:
      return action.action;
  }
}

function resolveScrollFallbackLogicalPoint(
  displayRect: SharedDisplayRect,
  activeWindow?: Record<string, unknown>
): { readonly X: number; readonly Y: number } {
  const rawBounds = activeWindow?.['Bounds'];
  const rec = rawBounds && typeof rawBounds === 'object' ? (rawBounds as Record<string, unknown>) : null;
  const bx = rec?.['X'];
  const by = rec?.['Y'];
  const bw = rec?.['Width'];
  const bh = rec?.['Height'];
  if (
    typeof bx === 'number' &&
    Number.isFinite(bx) &&
    typeof by === 'number' &&
    Number.isFinite(by) &&
    typeof bw === 'number' &&
    Number.isFinite(bw) &&
    bw > 0 &&
    typeof bh === 'number' &&
    Number.isFinite(bh) &&
    bh > 0
  ) {
    const left = Math.max(displayRect.X, bx);
    const top = Math.max(displayRect.Y, by);
    const right = Math.min(displayRect.X + displayRect.Width, bx + bw);
    const bottom = Math.min(displayRect.Y + displayRect.Height, by + bh);
    if (right > left && bottom > top) {
      return {
        X: Math.round((left + right) / 2 - displayRect.X),
        Y: Math.round((top + bottom) / 2 - displayRect.Y),
      };
    }
  }
  return MapNormalizedToLogical(500, 500, displayRect.Width, displayRect.Height);
}

function extractNormalizedScrollPoint(
  action: DesktopPlannerAction,
  payload: Record<string, unknown>,
  displayRect: SharedDisplayRect
): { readonly x: number; readonly y: number } {
  if (typeof action.x === 'number' && typeof action.y === 'number') {
    return { x: action.x, y: action.y };
  }
  const px = typeof payload['X'] === 'number' ? payload['X'] : displayRect.Width / 2;
  const py = typeof payload['Y'] === 'number' ? payload['Y'] : displayRect.Height / 2;
  return {
    x: displayRect.Width > 0 ? Math.max(0, Math.min(1000, Math.round((px / displayRect.Width) * 1000))) : 500,
    y: displayRect.Height > 0 ? Math.max(0, Math.min(1000, Math.round((py / displayRect.Height) * 1000))) : 500,
  };
}

function buildBridgePayload(
  action: DesktopPlannerAction,
  displayRect: SharedDisplayRect,
  activeWindow?: Record<string, unknown>
): Record<string, unknown> | null {
  const logicalWidth = displayRect.Width;
  const logicalHeight = displayRect.Height;
  switch (action.action) {
    case 'move_mouse':
      if (typeof action.x !== 'number' || typeof action.y !== 'number') {
        return null;
      }
      return { Kind: 'moveMouse', ...MapNormalizedToLogical(action.x, action.y, logicalWidth, logicalHeight), CoordinateSpace: 'shared-display' };
    case 'click':
    case 'double_click':
      if (typeof action.x !== 'number' || typeof action.y !== 'number') {
        return null;
      }
      return {
        Kind: action.action === 'click' ? 'click' : 'doubleClick',
        ...MapNormalizedToLogical(action.x, action.y, logicalWidth, logicalHeight),
        CoordinateSpace: 'shared-display',
        ...(action.button ? { Button: action.button } : {}),
      };
    case 'drag': {
      if (
        typeof action.x !== 'number' ||
        typeof action.y !== 'number' ||
        typeof action.endX !== 'number' ||
        typeof action.endY !== 'number'
      ) {
        return null;
      }
      const from = MapNormalizedToLogical(action.x, action.y, logicalWidth, logicalHeight);
      const to = MapNormalizedToLogical(action.endX, action.endY, logicalWidth, logicalHeight);
      return { Kind: 'drag', FromX: from.X, FromY: from.Y, ToX: to.X, ToY: to.Y, CoordinateSpace: 'shared-display' };
    }
    case 'scroll': {
      if (typeof action.deltaY !== 'number') {
        return null;
      }
      const pt =
        typeof action.x === 'number' && typeof action.y === 'number'
          ? MapNormalizedToLogical(action.x, action.y, logicalWidth, logicalHeight)
          : resolveScrollFallbackLogicalPoint(displayRect, activeWindow);
      return {
        Kind: 'scroll',
        DeltaX: 0,
        DeltaY: action.deltaY,
        CoordinateSpace: 'shared-display',
        X: pt.X,
        Y: pt.Y,
      };
    }
    case 'type_text':
      return typeof action.text === 'string' && action.text.length > 0 ? { Kind: 'typeText', Text: action.text } : null;
    case 'key_press':
      return typeof action.key === 'string' && action.key.trim().length > 0
        ? {
            Kind: 'keyPress',
            Key: action.key.trim(),
            ...(Array.isArray(action.modifiers) && action.modifiers.length > 0 ? { Modifiers: action.modifiers } : {}),
          }
        : null;
    case 'set_element_value': {
      if (typeof action.role !== 'string' || !action.role.trim() || typeof action.value !== 'number' || !Number.isFinite(action.value)) {
        return null;
      }
      let bounds: { X: number; Y: number; Width: number; Height: number } | undefined;
      if (typeof action.x === 'number' && typeof action.y === 'number') {
        const pt = MapNormalizedToLogical(action.x, action.y, logicalWidth, logicalHeight);
        bounds = { X: pt.X, Y: pt.Y, Width: NORMALIZED_POINT_HINT_SIZE_PX, Height: NORMALIZED_POINT_HINT_SIZE_PX };
      }
      return {
        Kind: 'setElementValue',
        Role: action.role.trim(),
        Value: action.value,
        ...(typeof action.name === 'string' && action.name.trim() ? { Name: action.name.trim() } : {}),
        ...(bounds ? { Bounds: bounds, CoordinateSpace: 'shared-display' } : {}),
        ...(action.normalized === true ? { Normalized: true } : {}),
      };
    }
    default:
      return null;
  }
}

/**
 * Resolves the `MJ: AI Prompts.ID` for `Desktop Control - Vision Planner` from {@link AIEngineBase},
 * preferring an explicit override, then matching an active metadata prompt by name, and falling back
 * to the deterministic seeded UUID when metadata cache is not loaded (e.g. DB-less unit tests).
 */
export async function ResolveDesktopVisionPlannerPromptId(explicitPromptId?: string): Promise<string> {
  if (explicitPromptId?.trim()) {
    return explicitPromptId.trim();
  }
  try {
    const engine = AIEngineBase.Instance;
    if (!engine.Prompts || engine.Prompts.length === 0) {
      await engine.Config(false);
    }
    const wanted = DESKTOP_CONTROL_VISION_PLANNER_PROMPT_NAME.toLowerCase();
    const match = (engine.Prompts ?? []).find(
      (p) => p.Name?.trim().toLowerCase() === wanted && p.Status === 'Active'
    );
    if (match?.ID) {
      return match.ID;
    }
  } catch {
    // Unconfigured metadata provider (e.g. unit test harness) — fall back to deterministic seeded ID.
  }
  return DESKTOP_CONTROL_VISION_PLANNER_PROMPT_ID;
}

/**
 * Returns the model override to send for a round. When the current user may not choose the model,
 * the override is omitted so the call runs on the prompt's configured model, and a single console
 * warning per goal records that the requested model was not used.
 */
function applyModelOverridePermission(
  requestedModelId: string | undefined,
  canOverrideModel: boolean,
  loopState: GoalLoopState
): string | undefined {
  if (!requestedModelId || canOverrideModel) {
    return requestedModelId;
  }
  if (!loopState.ModelOverrideOmittedWarned) {
    loopState.ModelOverrideOmittedWarned = true;
    console.warn(
      '[DesktopControl] The requested planner model was not used: choosing a model per call requires Update permission on MJ: AI Prompts. ' +
        "Running with the prompt's configured model instead."
    );
  }
  return undefined;
}

function resolveOverrideModelId(preferredModels?: readonly string[]): string | undefined {
  if (!preferredModels || preferredModels.length === 0) {
    return undefined;
  }
  try {
    const models = AIEngineBase.Instance.Models ?? [];
    for (const preferred of preferredModels) {
      const wanted = preferred.trim().toLowerCase();
      if (!wanted) {
        continue;
      }
      const match = models.find(
        (m) =>
          m.IsActive &&
          (m.Name?.trim().toLowerCase() === wanted || m.APIName?.trim().toLowerCase() === wanted)
      );
      if (match?.ID) {
        return match.ID;
      }
    }
  } catch {
    // Ignore when AI metadata cache is unavailable.
  }
  return undefined;
}

function isUnsupportedPromptSchemaExtension(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return (
    (message.includes('Unknown argument') && message.includes('"effortLevel"')) ||
    (message.includes('Cannot query field') && message.includes('"modelName"'))
  );
}

function extractModelNameFromPayload(payload: RunAIPromptGqlPayload | null | undefined): string | null {
  if (typeof payload?.modelName === 'string' && payload.modelName.trim().length > 0) {
    return payload.modelName.trim();
  }
  if (typeof payload?.chatResult === 'string' && payload.chatResult.trim().length > 0) {
    try {
      const parsed = JSON.parse(payload.chatResult) as { modelName?: unknown; model?: unknown; data?: { model?: unknown } };
      const candidate = parsed.modelName ?? parsed.model ?? parsed.data?.model;
      if (typeof candidate === 'string' && candidate.trim().length > 0) {
        return candidate.trim();
      }
    } catch {
      // Ignore unparseable chatResult metadata.
    }
  }
  return null;
}

async function executeVisionPlannerPrompt(
  provider: DesktopGoalPromptProvider,
  variables: {
    promptId: string;
    messages: string;
    overrideModelId?: string;
    effortLevel: string;
  }
): Promise<RunAIPromptGqlResponse> {
  try {
    return await provider.ExecuteGQL<RunAIPromptGqlResponse>(RUN_AI_PROMPT_MUTATION, variables);
  } catch (error) {
    if (!isUnsupportedPromptSchemaExtension(error)) {
      throw error;
    }
    const { effortLevel: _omitted, ...legacyVariables } = variables;
    return provider.ExecuteGQL<RunAIPromptGqlResponse>(RUN_AI_PROMPT_LEGACY_MUTATION, legacyVariables);
  }
}

async function requestNextActions(params: {
  provider: DesktopGoalPromptProvider;
  promptId: string;
  overrideModelId?: string;
  effortLevel: string;
  goal: string;
  visualGuidance?: string;
  round: number;
  stepsExecuted: number;
  maxSteps: number | null;
  logicalWidth: number;
  logicalHeight: number;
  activeWindow?: Record<string, unknown>;
  accessibilityCatalog?: string;
  history: string[];
  imageBase64: string;
  mimeType: string;
  zoomContext?: { readonly MissedClick: boolean; readonly Crop: { readonly LogicalWidth: number; readonly LogicalHeight: number } };
}): Promise<{ Actions: DesktopPlannerAction[] | null; ModelName: string | null; Error?: string }> {
  const stepLine =
    params.maxSteps !== null
      ? `Turn: ${params.round} (steps executed: ${params.stepsExecuted} of ${params.maxSteps})`
      : `Turn: ${params.round} (steps executed: ${params.stepsExecuted})`;
  const coordLine = params.zoomContext
    ? `ZOOMED 1:1 DETAIL VIEW (${params.zoomContext.Crop.LogicalWidth}x${params.zoomContext.Crop.LogicalHeight} logical px crop${params.zoomContext.MissedClick ? '; red X marks your previous missed click' : ''}): return NORMALIZED 0..1000 x/y coordinates matching the printed cyan 200/400/600/800 grid on THIS zoomed image. Return {"action":"wait","ms":0} if the target is outside this crop.`
    : 'Coordinate space: return NORMALIZED 0..1000 x/y coordinates for the attached screenshot (0,0 top-left, 500,500 center, 1000,1000 bottom-right). Do NOT return raw monitor pixels.';
  const promptText = [
    `Goal: ${params.goal}`,
    ...(params.visualGuidance ? [`Visual guidance from live observer (high priority): ${params.visualGuidance}`] : []),
    stepLine,
    coordLine,
    `Active window: ${params.activeWindow ? JSON.stringify(params.activeWindow) : 'unknown'}`,
    ...(params.accessibilityCatalog
      ? [`Interactive UI elements (exact OS accessibility coordinates, normalized 0..1000 — prefer exact center=(x,y) when a target matches):\n${params.accessibilityCatalog}`]
      : []),
    params.history.length > 0 ? `Recent steps:\n${params.history.join('\n')}` : 'Recent steps: none yet',
    'Inspect the attached screenshot and return either a single JSON action or a short deterministic "actions" micro-batch.',
  ].join('\n\n');

  const messages = [
    {
      role: 'user',
      content: [
        { type: 'text', content: promptText },
        { type: 'image_url', content: `data:${params.mimeType};base64,${params.imageBase64}`, mimeType: params.mimeType },
      ],
    },
  ];

  // The prompt's own metadata sets a JSON response format, and the server keeps this prompt's
  // messages and result out of the run log, so neither is sent as a per-call override.
  const response = await executeVisionPlannerPrompt(params.provider, {
    promptId: params.promptId,
    messages: JSON.stringify(messages),
    ...(params.overrideModelId ? { overrideModelId: params.overrideModelId } : {}),
    effortLevel: params.effortLevel,
  });
  const payload = response?.RunAIPrompt;
  const modelName = extractModelNameFromPayload(payload);
  if (!payload?.success) {
    return { Actions: null, ModelName: modelName, Error: payload?.error ?? 'RunAIPrompt failed.' };
  }
  const raw = payload.parsedResult ?? payload.output ?? payload.rawResult ?? '';
  const parsed = parsePlannerActions(raw);
  if (!parsed) {
    return { Actions: null, ModelName: modelName, Error: 'Unparseable planner output.' };
  }
  return { Actions: parsed, ModelName: modelName };
}

function parsePlannerActions(raw: string): DesktopPlannerAction[] | null {
  try {
    const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
    const obj = JSON.parse(cleaned) as Record<string, unknown>;
    const outerSummary = typeof obj['summary'] === 'string' && obj['summary'].trim() ? obj['summary'].trim() : 'Action selected.';
    if (Array.isArray(obj['actions'])) {
      if (obj['actions'].length === 0) {
        return null;
      }
      const actions: DesktopPlannerAction[] = [];
      for (const entry of obj['actions']) {
        if (!entry || typeof entry !== 'object') {
          return null;
        }
        const parsed = parseSinglePlannerAction(entry as Record<string, unknown>, outerSummary);
        if (!parsed) {
          return null;
        }
        actions.push(parsed);
      }
      return actions;
    }
    const single = parseSinglePlannerAction(obj, outerSummary);
    return single ? [single] : null;
  } catch {
    return null;
  }
}

function parseSinglePlannerAction(obj: Record<string, unknown>, fallbackSummary: string): DesktopPlannerAction | null {
  const action = obj['action'];
  const summary = typeof obj['summary'] === 'string' && obj['summary'].trim() ? obj['summary'].trim() : fallbackSummary;
  if (
    action !== 'click' &&
    action !== 'double_click' &&
    action !== 'zoom_click' &&
    action !== 'zoom' &&
    action !== 'move_mouse' &&
    action !== 'drag' &&
    action !== 'set_element_value' &&
    action !== 'type_text' &&
    action !== 'key_press' &&
    action !== 'scroll' &&
    action !== 'wait' &&
    action !== 'done' &&
    action !== 'needs_user'
  ) {
    return null;
  }
  return {
    action,
    ...(typeof obj['x'] === 'number' && Number.isFinite(obj['x']) ? { x: obj['x'] } : {}),
    ...(typeof obj['y'] === 'number' && Number.isFinite(obj['y']) ? { y: obj['y'] } : {}),
    ...(typeof obj['endX'] === 'number' && Number.isFinite(obj['endX']) ? { endX: obj['endX'] } : {}),
    ...(typeof obj['endY'] === 'number' && Number.isFinite(obj['endY']) ? { endY: obj['endY'] } : {}),
    ...(obj['button'] === 'left' || obj['button'] === 'right' || obj['button'] === 'middle' ? { button: obj['button'] } : {}),
    ...(typeof obj['text'] === 'string' ? { text: obj['text'] } : {}),
    ...(typeof obj['key'] === 'string' ? { key: obj['key'] } : {}),
    ...(Array.isArray(obj['modifiers'])
      ? { modifiers: obj['modifiers'].filter((m): m is string => typeof m === 'string' && m.trim().length > 0) }
      : {}),
    ...(typeof obj['deltaY'] === 'number' && Number.isFinite(obj['deltaY']) ? { deltaY: obj['deltaY'] } : {}),
    ...(typeof obj['role'] === 'string' ? { role: obj['role'] } : {}),
    ...(typeof obj['name'] === 'string' ? { name: obj['name'] } : {}),
    ...(typeof obj['value'] === 'number' && Number.isFinite(obj['value']) ? { value: obj['value'] } : {}),
    ...(typeof obj['normalized'] === 'boolean' ? { normalized: obj['normalized'] } : {}),
    ...(typeof obj['ms'] === 'number' && Number.isFinite(obj['ms']) ? { ms: obj['ms'] } : {}),
    summary,
  };
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted || ms <= 0) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

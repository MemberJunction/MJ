/**
 * @fileoverview Model-agnostic single-screenshot desktop-control planner loop.
 *
 * Keeps the single-realtime-model architecture intact: any realtime agent can call
 * `ControlDesktop { operation: "run_goal", goal: "..." }` alongside its normal tools.
 * On each step this runner captures ONE fresh screenshot of the shared monitor (never
 * forwarded over WebRTC), runs the metadata-driven `Desktop Control - Vision Planner`
 * `MJ: AI Prompts` record via MJAPI's `RunAIPrompt` (bound in metadata to `Gemini Helium` →
 * `Gemini 3.5 Flash-Lite` → `Gemini 4 Hydrogen` at low effort) for ONE structured JSON action,
 * executes it through the ADR-6-guarded Electron bridge, and repeats until done,
 * needs_user, stopped/paused, or step cap — returning one truthful outcome to narrate.
 */

import { AIEngineBase } from '@memberjunction/ai-engine-base';

/** Seeded `MJ: AI Prompts.Name` for the vision-based desktop computer-use planner. */
export const DESKTOP_CONTROL_VISION_PLANNER_PROMPT_NAME = 'Desktop Control - Vision Planner';

/** Deterministic primary key of `Desktop Control - Vision Planner` in `metadata/prompts/.realtime-prompts.json`. */
export const DESKTOP_CONTROL_VISION_PLANNER_PROMPT_ID = '0979949B-3043-4E77-B918-61F5586E4588';

const DEFAULT_EFFORT_LEVEL = 'minimal'; // Minimal thinking for ~1s responsive step-by-step computer use
const ESCALATION_MODEL_NAME = 'Gemini Helium'; // Higher spatial precision fallback when Flash-Lite clicks miss a target
const ESCALATION_EFFORT_LEVEL = 'minimal'; // Minimal thinking keeps Gemini Helium escalation responsive (~3.3s vs ~27s at low)
const NEAR_CLICK_DISTANCE_UNITS = 25; // Treat repeat clicks within ~25 normalized units (0..1000) as targeting the same control
const MAX_HISTORY_ITEMS = 12; // Keep prompt compact while preserving recent multi-pane navigation context
const MAX_CONSECUTIVE_IDENTICAL_ACTIONS = 2; // Stop looping if the planner repeats the exact same target consecutively
const MAX_TOTAL_IDENTICAL_ACTIONS = 3; // Stop looping if the planner repeats the exact same target across a goal
const MAX_SCREENSHOT_DIMENSION = 1280; // Logical width/height cap for fast, cheap vision inference
const DEFAULT_FALLBACK_HEIGHT = 720; // Fallback logical height when Image dimensions cannot be decoded
const JPEG_QUALITY = 0.72; // Balanced compression for crisp UI text in planner screenshots
const STEP_SETTLE_DELAY_MS = 200; // Brief settle wait after UI action before re-capturing screen
const MICRO_BATCH_STEP_DELAY_MS = 150; // Brief inter-action delay within deterministic micro-batches
const MAX_WAIT_ACTION_MS = 2000; // Upper bound on a single explicit planner wait action
const IMAGE_DECODE_TIMEOUT_MS = 1500; // Prevent stalling if a host image decoder never fires onload/onerror

const RUN_AI_PROMPT_MUTATION = `
  mutation RunDesktopControlVisionPlanner(
    $promptId: String!,
    $messages: String,
    $overrideModelId: String,
    $responseFormat: String,
    $effortLevel: String,
    $omitResultAndMessagesInRunLog: Boolean
  ) {
    RunAIPrompt(
      promptId: $promptId,
      messages: $messages,
      overrideModelId: $overrideModelId,
      responseFormat: $responseFormat,
      effortLevel: $effortLevel,
      omitResultAndMessagesInRunLog: $omitResultAndMessagesInRunLog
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
    $overrideModelId: String,
    $responseFormat: String
  ) {
    RunAIPrompt(
      promptId: $promptId,
      messages: $messages,
      overrideModelId: $overrideModelId,
      responseFormat: $responseFormat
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
  action: 'click' | 'double_click' | 'move_mouse' | 'drag' | 'type_text' | 'key_press' | 'scroll' | 'wait' | 'done' | 'needs_user';
  x?: number;
  y?: number;
  endX?: number;
  endY?: number;
  button?: 'left' | 'right' | 'middle';
  text?: string;
  key?: string;
  modifiers?: string[];
  deltaY?: number;
  ms?: number;
  summary: string;
}

/** Narrow GraphQL execution contract satisfied structurally by `GraphQLDataProvider`. */
export interface DesktopGoalPromptProvider {
  ExecuteGQL<T>(query: string, variables?: Record<string, unknown>): Promise<T>;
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

/** Executes the observe -> plan -> act -> verify loop (unbounded by default; guarded by lease TTL, mouse takeover, AbortSignal, and repeat detection). */
export async function RunDesktopControlGoal(
  options: RunDesktopControlGoalOptions
): Promise<DesktopControlGoalResult> {
  if (options.EgressPolicy && !options.EgressPolicy.AllowVisualEgress) {
    return {
      Success: false,
      Status: 'stopped',
      StepsExecuted: 0,
      ModelName: null,
      Summary: 'Visual desktop planning is disabled by egress policy.',
      Steps: [],
    };
  }
  const goal = options.Goal.trim();
  if (!goal) {
    return { Success: false, Status: 'error', StepsExecuted: 0, ModelName: null, Summary: 'goal is required.', Steps: [] };
  }
  const maxSteps =
    typeof options.MaxSteps === 'number' && Number.isFinite(options.MaxSteps) && Math.floor(options.MaxSteps) > 0
      ? Math.floor(options.MaxSteps)
      : null;
  const effortLevel = options.EffortLevel?.trim() || DEFAULT_EFFORT_LEVEL;
  const visualGuidance = options.VisualGuidance?.trim() || undefined;
  const promptId = await ResolveDesktopVisionPlannerPromptId(options.PromptId);
  const overrideModelId = resolveOverrideModelId(options.PreferredModels);

  const history: string[] = [];
  const actionCounts = new Map<string, number>();
  let lastActionKey: string | null = null;
  let lastClickCoords: { x: number; y: number } | null = null;
  let escalateNextRound = false;
  let escalationUsed = false;
  let consecutiveSameAction = 0;
  let lastModelName: string | null = null;
  let lastActiveWindow: Record<string, unknown> | undefined;
  let stepsExecuted = 0;

  for (let round = 1; maxSteps === null || stepsExecuted < maxSteps; round += 1) {
    const preCheckStop = await checkLeaseAndAbort(options, stepsExecuted, lastModelName, lastActiveWindow, history);
    if (preCheckStop) {
      return preCheckStop;
    }

    const [snap, activeWinRes] = await Promise.all([
      options.Bridge.ExecuteAction({ Kind: 'snapshot' }),
      options.Bridge.ExecuteAction({ Kind: 'getActiveWindowInfo' }),
    ]);
    if (options.Signal?.aborted) {
      return buildGoalResult(false, 'stopped', stepsExecuted, lastModelName, 'Desktop control goal cancelled.', lastActiveWindow, history);
    }
    if (activeWinRes['ActiveWindow'] && typeof activeWinRes['ActiveWindow'] === 'object') {
      lastActiveWindow = activeWinRes['ActiveWindow'] as Record<string, unknown>;
    }
    if (snap['Allowed'] !== true || snap['Executed'] !== true || typeof snap['ScreenshotBase64'] !== 'string') {
      return {
        Success: false,
        Status: 'stopped',
        StepsExecuted: stepsExecuted,
        ModelName: lastModelName,
        Summary: typeof snap['Reason'] === 'string' ? snap['Reason'] : 'Failed to capture screen snapshot.',
        ...(lastActiveWindow ? { LastActiveWindow: lastActiveWindow } : {}),
        Steps: history,
      };
    }

    const state = await options.Bridge.GetState();
    if (options.Signal?.aborted) {
      return buildGoalResult(false, 'stopped', stepsExecuted, lastModelName, 'Desktop control goal cancelled.', lastActiveWindow, history);
    }
    const bounds = (snap['SharedDisplayBounds'] ?? state['SharedDisplayBounds']) as
      | { Width?: number; Height?: number }
      | null
      | undefined;
    const resized = await preparePlannerScreenshot(snap['ScreenshotBase64']);
    if (options.Signal?.aborted) {
      return buildGoalResult(false, 'stopped', stepsExecuted, lastModelName, 'Desktop control goal cancelled.', lastActiveWindow, history);
    }
    const logicalWidth = typeof bounds?.Width === 'number' && bounds.Width > 0 ? bounds.Width : resized.Width;
    const logicalHeight = typeof bounds?.Height === 'number' && bounds.Height > 0 ? bounds.Height : resized.Height;

    const roundOverrideModelId = escalateNextRound ? resolveOverrideModelId([ESCALATION_MODEL_NAME]) : overrideModelId;
    const roundEffortLevel = escalateNextRound ? ESCALATION_EFFORT_LEVEL : effortLevel;
    escalateNextRound = false;

    const planned = await requestNextActions({
      provider: options.Provider,
      promptId,
      overrideModelId: roundOverrideModelId,
      effortLevel: roundEffortLevel,
      goal,
      visualGuidance,
      round,
      stepsExecuted,
      maxSteps,
      logicalWidth,
      logicalHeight,
      activeWindow: lastActiveWindow,
      history: history.slice(-MAX_HISTORY_ITEMS),
      imageBase64: resized.Base64,
      mimeType: resized.MimeType,
    });
    if (options.Signal?.aborted) {
      return buildGoalResult(false, 'stopped', stepsExecuted, lastModelName, 'Desktop control goal cancelled.', lastActiveWindow, history);
    }
    if (planned.ModelName) {
      lastModelName = planned.ModelName;
    }
    if (!planned.Actions || planned.Actions.length === 0) {
      return buildGoalResult(
        false,
        'error',
        stepsExecuted,
        lastModelName,
        planned.Error ?? 'Planner did not return a valid action.',
        lastActiveWindow,
        history
      );
    }

    let executedWait = false;
    for (let i = 0; i < planned.Actions.length; i += 1) {
      if (options.Signal?.aborted) {
        return buildGoalResult(false, 'stopped', stepsExecuted, lastModelName, 'Desktop control goal cancelled.', lastActiveWindow, history);
      }
      if (maxSteps !== null && stepsExecuted >= maxSteps) {
        break;
      }
      if (i > 0) {
        const midBatchStop = await checkLeaseAndAbort(options, stepsExecuted, lastModelName, lastActiveWindow, history);
        if (midBatchStop) {
          return midBatchStop;
        }
      }

      const action = planned.Actions[i];
      if (action.action === 'done') {
        history.push(`Step ${stepsExecuted + 1}: done`);
        return buildGoalResult(true, 'done', stepsExecuted, lastModelName, 'Desktop control goal completed.', lastActiveWindow, history);
      }
      if (action.action === 'needs_user') {
        history.push(`Step ${stepsExecuted + 1}: needs_user`);
        return buildGoalResult(
          false,
          'needs_user',
          stepsExecuted,
          lastModelName,
          'User confirmation or manual intervention is required to continue.',
          lastActiveWindow,
          history
        );
      }
      if (action.action === 'wait') {
        const waitMs = clampWaitDurationMs(action.ms);
        history.push(`Step ${stepsExecuted + 1}: wait(${waitMs}ms)`);
        executedWait = true;
        await delay(waitMs, options.Signal);
        if (options.Signal?.aborted) {
          return buildGoalResult(false, 'stopped', stepsExecuted, lastModelName, 'Desktop control goal cancelled.', lastActiveWindow, history);
        }
        continue;
      }

      const blockedReason = getBlockedWindowHideShortcutReason(action);
      if (blockedReason) {
        console.warn(`[ControlDesktop:run_goal] round ${round} blocked: ${blockedReason}`);
        history.push(`Step ${stepsExecuted + 1}: blocked (${formatActionSpec(action, null)}) — ${blockedReason}`);
        break;
      }

      const payload = buildBridgePayload(action, logicalWidth, logicalHeight);
      if (!payload) {
        history.push(`Step ${stepsExecuted + 1}: skipped invalid ${action.action}`);
        break;
      }

      const isClickAction = action.action === 'click' || action.action === 'double_click';
      const clickCoords =
        isClickAction && typeof action.x === 'number' && typeof action.y === 'number'
          ? { x: action.x, y: action.y }
          : null;
      const isNearRepeatClick =
        clickCoords !== null &&
        lastClickCoords !== null &&
        Math.hypot(clickCoords.x - lastClickCoords.x, clickCoords.y - lastClickCoords.y) <= NEAR_CLICK_DISTANCE_UNITS;

      if (isNearRepeatClick && lastClickCoords !== null && clickCoords !== null && !escalationUsed && !options.PreferredModels?.length) {
        const escalationModelId = resolveOverrideModelId([ESCALATION_MODEL_NAME]);
        if (escalationModelId) {
          escalationUsed = true;
          escalateNextRound = true;
          history.push(
            `Hint: Previous click at (${Math.round(lastClickCoords.x)},${Math.round(lastClickCoords.y)}) had no visible effect — inspect the exact clickable element bounds carefully or try an alternative interaction like keyboard navigation / different coordinates.`
          );
          console.warn(
            `[ControlDesktop:run_goal] round ${round} escalating near-duplicate click (${Math.round(clickCoords.x)},${Math.round(clickCoords.y)}) to ${ESCALATION_MODEL_NAME} (${ESCALATION_EFFORT_LEVEL})`
          );
          break;
        }
      }

      const spec = formatActionSpec(action, payload);
      const repeatKey = formatActionSpec(action, null);
      consecutiveSameAction = repeatKey === lastActionKey ? consecutiveSameAction + 1 : 1;
      lastActionKey = repeatKey;
      lastClickCoords = clickCoords;
      const totalRepeats = (actionCounts.get(repeatKey) ?? 0) + 1;
      actionCounts.set(repeatKey, totalRepeats);

      // G3: summary-based early completion removed; actions must execute and be verified.
      if (consecutiveSameAction > MAX_CONSECUTIVE_IDENTICAL_ACTIONS || totalRepeats > MAX_TOTAL_IDENTICAL_ACTIONS) {
        history.push(`Step ${stepsExecuted + 1}: stopped repeating ${spec}`);
        return buildGoalResult(
          false,
          'needs_user',
          stepsExecuted,
          lastModelName,
          `Stopped after repeating ${repeatKey} without visible progress.`,
          lastActiveWindow,
          history
        );
      }

      if (options.Signal?.aborted) {
        return buildGoalResult(false, 'stopped', stepsExecuted, lastModelName, 'Desktop control goal cancelled.', lastActiveWindow, history);
      }
      const outcome = await options.Bridge.ExecuteAction(payload);
      stepsExecuted += 1;
      const ok = outcome['Allowed'] === true && outcome['Executed'] === true;
      const detail = ok ? 'ok' : String(outcome['Reason'] ?? outcome['ErrorCode'] ?? 'blocked');
      console.warn(`[ControlDesktop:run_goal] round ${round} step ${stepsExecuted}${maxSteps !== null ? `/${maxSteps}` : ''} ${spec} (${detail})`);
      history.push(`Step ${stepsExecuted}: ${spec} (${detail})`);
      if (options.Signal?.aborted) {
        return buildGoalResult(false, 'stopped', stepsExecuted, lastModelName, 'Desktop control goal cancelled.', lastActiveWindow, history);
      }
      if (!ok) {
        if (
          outcome['Allowed'] === false ||
          outcome['ErrorCode'] === 'lease_paused' ||
          outcome['ErrorCode'] === 'mouse_takeover_paused'
        ) {
          return buildGoalResult(
            false,
            'stopped',
            stepsExecuted,
            lastModelName,
            String(outcome['Reason'] ?? 'Desktop control paused.'),
            lastActiveWindow,
            history
          );
        }
        break;
      }

      executedWait = false;
      const nextAction = planned.Actions[i + 1];
      if (nextAction && nextAction.action !== 'wait' && nextAction.action !== 'done' && nextAction.action !== 'needs_user') {
        await delay(MICRO_BATCH_STEP_DELAY_MS, options.Signal);
        if (options.Signal?.aborted) {
          return buildGoalResult(false, 'stopped', stepsExecuted, lastModelName, 'Desktop control goal cancelled.', lastActiveWindow, history);
        }
      }
    }

    if (maxSteps === null || stepsExecuted < maxSteps) {
      if (!executedWait) {
        await delay(STEP_SETTLE_DELAY_MS, options.Signal);
        if (options.Signal?.aborted) {
          return buildGoalResult(false, 'stopped', stepsExecuted, lastModelName, 'Desktop control goal cancelled.', lastActiveWindow, history);
        }
      }
    }
  }

  return buildGoalResult(
    false,
    'max_steps',
    maxSteps ?? stepsExecuted,
    lastModelName,
    `Reached step limit (${maxSteps ?? stepsExecuted}) before confirming completion. You can invoke run_goal again to continue from the current screen.`,
    lastActiveWindow,
    history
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
  stepsExecuted: number,
  lastModelName: string | null,
  lastActiveWindow: Record<string, unknown> | undefined,
  history: readonly string[]
): Promise<DesktopControlGoalResult | null> {
  if (options.Signal?.aborted) {
    return buildGoalResult(false, 'stopped', stepsExecuted, lastModelName, 'Desktop control goal cancelled.', lastActiveWindow, history);
  }
  const state = await options.Bridge.GetState();
  if (options.Signal?.aborted) {
    return buildGoalResult(false, 'stopped', stepsExecuted, lastModelName, 'Desktop control goal cancelled.', lastActiveWindow, history);
  }
  const activeLease = state['ActiveLease'] as Record<string, unknown> | null | undefined;
  const leaseStatus = typeof activeLease?.['Status'] === 'string' ? activeLease['Status'] : null;
  if (leaseStatus !== 'active') {
    const reason =
      leaseStatus === 'paused'
        ? 'Desktop control was paused (for example, by mouse movement). Ask the user to resume before continuing.'
        : 'Desktop control lease is no longer active. Request consent before continuing.';
    return buildGoalResult(false, 'stopped', stepsExecuted, lastModelName, reason, lastActiveWindow, history);
  }
  return null;
}

function clampWaitDurationMs(rawMs: number | undefined): number {
  if (typeof rawMs !== 'number' || !Number.isFinite(rawMs)) {
    return STEP_SETTLE_DELAY_MS;
  }
  return Math.max(0, Math.min(MAX_WAIT_ACTION_MS, Math.round(rawMs)));
}



const NORMALIZED_COORD_SCALE = 1000; // Vision planner coordinate space (0..1000 independent of screenshot resize or monitor DPI)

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
    case 'scroll':
      return `scroll(deltaY=${action.deltaY ?? 0})`;
    default:
      return action.action;
  }
}

function buildBridgePayload(
  action: DesktopPlannerAction,
  logicalWidth: number,
  logicalHeight: number
): Record<string, unknown> | null {
  // Scale planner's normalized 0..1000 coordinates deterministically into the shared monitor's logical pixel space.
  const mapX = (raw: number): number =>
    Math.max(0, Math.min(Math.max(0, logicalWidth - 1), Math.round((raw / NORMALIZED_COORD_SCALE) * logicalWidth)));
  const mapY = (raw: number): number =>
    Math.max(0, Math.min(Math.max(0, logicalHeight - 1), Math.round((raw / NORMALIZED_COORD_SCALE) * logicalHeight)));

  switch (action.action) {
    case 'move_mouse':
      return typeof action.x === 'number' && typeof action.y === 'number'
        ? { Kind: 'moveMouse', X: mapX(action.x), Y: mapY(action.y), CoordinateSpace: 'shared-display' }
        : null;
    case 'click':
    case 'double_click':
      return typeof action.x === 'number' && typeof action.y === 'number'
        ? {
            Kind: action.action === 'click' ? 'click' : 'doubleClick',
            X: mapX(action.x),
            Y: mapY(action.y),
            CoordinateSpace: 'shared-display',
            ...(action.button ? { Button: action.button } : {}),
          }
        : null;
    case 'drag':
      return typeof action.x === 'number' &&
        typeof action.y === 'number' &&
        typeof action.endX === 'number' &&
        typeof action.endY === 'number'
        ? {
            Kind: 'drag',
            FromX: mapX(action.x),
            FromY: mapY(action.y),
            ToX: mapX(action.endX),
            ToY: mapY(action.endY),
            CoordinateSpace: 'shared-display',
          }
        : null;
    case 'scroll':
      return typeof action.deltaY === 'number'
        ? {
            Kind: 'scroll',
            DeltaX: 0,
            DeltaY: action.deltaY,
            CoordinateSpace: 'shared-display',
            ...(typeof action.x === 'number' && typeof action.y === 'number' ? { X: mapX(action.x), Y: mapY(action.y) } : {}),
          }
        : null;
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
    (message.includes('Unknown argument') && (message.includes('"effortLevel"') || message.includes('"omitResultAndMessagesInRunLog"'))) ||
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
    responseFormat: string;
    effortLevel: string;
    omitResultAndMessagesInRunLog?: boolean;
  }
): Promise<RunAIPromptGqlResponse> {
  try {
    return await provider.ExecuteGQL<RunAIPromptGqlResponse>(RUN_AI_PROMPT_MUTATION, variables);
  } catch (error) {
    if (!isUnsupportedPromptSchemaExtension(error)) {
      throw error;
    }
    const { effortLevel: _omitted, omitResultAndMessagesInRunLog: _omittedLog, ...legacyVariables } = variables;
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
  history: string[];
  imageBase64: string;
  mimeType: string;
}): Promise<{ Actions: DesktopPlannerAction[] | null; ModelName: string | null; Error?: string }> {
  const stepLine =
    params.maxSteps !== null
      ? `Turn: ${params.round} (steps executed: ${params.stepsExecuted} of ${params.maxSteps})`
      : `Turn: ${params.round} (steps executed: ${params.stepsExecuted})`;
  const promptText = [
    `Goal: ${params.goal}`,
    ...(params.visualGuidance ? [`Visual guidance from live observer (high priority): ${params.visualGuidance}`] : []),
    stepLine,
    'Coordinate space: return NORMALIZED 0..1000 x/y coordinates for the attached screenshot (0,0 top-left, 500,500 center, 1000,1000 bottom-right). Do NOT return raw monitor pixels.',
    `Active window: ${params.activeWindow ? JSON.stringify(params.activeWindow) : 'unknown'}`,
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

  const response = await executeVisionPlannerPrompt(params.provider, {
    promptId: params.promptId,
    messages: JSON.stringify(messages),
    ...(params.overrideModelId ? { overrideModelId: params.overrideModelId } : {}),
    responseFormat: 'JSON',
    effortLevel: params.effortLevel,
    omitResultAndMessagesInRunLog: true,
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
    action !== 'move_mouse' &&
    action !== 'drag' &&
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
    ...(typeof obj['ms'] === 'number' && Number.isFinite(obj['ms']) ? { ms: obj['ms'] } : {}),
    summary,
  };
}

async function preparePlannerScreenshot(pngOrJpegBase64: string): Promise<{ Base64: string; MimeType: string; Width: number; Height: number }> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return { Base64: pngOrJpegBase64, MimeType: 'image/png', Width: MAX_SCREENSHOT_DIMENSION, Height: DEFAULT_FALLBACK_HEIGHT };
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: { Base64: string; MimeType: string; Width: number; Height: number }): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const fallback = (): void => {
      finish({ Base64: pngOrJpegBase64, MimeType: 'image/png', Width: MAX_SCREENSHOT_DIMENSION, Height: DEFAULT_FALLBACK_HEIGHT });
    };
    const timer = setTimeout(fallback, IMAGE_DECODE_TIMEOUT_MS);
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, MAX_SCREENSHOT_DIMENSION / Math.max(img.width, img.height, 1));
      const width = Math.max(1, Math.round(img.width * scale));
      const height = Math.max(1, Math.round(img.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        finish({ Base64: pngOrJpegBase64, MimeType: 'image/png', Width: img.width, Height: img.height });
        return;
      }
      ctx.drawImage(img, 0, 0, width, height);
      const dataUrl = canvas.toDataURL('image/jpeg', JPEG_QUALITY);
      const base64 = dataUrl.split(',')[1] ?? pngOrJpegBase64;
      finish({ Base64: base64, MimeType: 'image/jpeg', Width: width, Height: height });
    };
    img.onerror = fallback;
    img.src = `data:image/png;base64,${pngOrJpegBase64}`;
  });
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

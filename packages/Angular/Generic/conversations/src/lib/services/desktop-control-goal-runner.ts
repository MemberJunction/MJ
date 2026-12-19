/**
 * @fileoverview Model-agnostic single-screenshot desktop-control planner loop.
 *
 * Keeps the single-realtime-model architecture intact: any realtime agent can call
 * `ControlDesktop { operation: "run_goal", goal: "..." }` alongside its normal tools.
 * On each step this runner captures ONE fresh screenshot of the shared monitor (never
 * forwarded over WebRTC), asks a configurable vision LLM via MJAPI's `ExecuteSimplePrompt`
 * (defaulting to `Gemini 4 Hydrogen` at `medium` effort) for ONE structured action,
 * executes it through the ADR-6-guarded Electron bridge, and repeats until done,
 * needs_user, stopped/paused, or step cap — returning one truthful outcome to narrate.
 */

const DEFAULT_PLANNER_MODELS: readonly string[] = ['Gemini Helium', 'Gemini 3.5 Flash-Lite', 'Gemini 4 Hydrogen'];
const DEFAULT_EFFORT_LEVEL = 'low'; // Fast thinking level for responsive step-by-step computer use
const DEFAULT_MAX_STEPS = 8; // Bounded autonomous step budget per voice-delegated goal for responsive voice turn-around
const HARD_MAX_STEPS = 25; // Upper safety cap on steps per single run_goal call
const MAX_HISTORY_ITEMS = 8; // Keep prompt compact with most recent executed steps
const MAX_CONSECUTIVE_IDENTICAL_ACTIONS = 2; // Stop looping if the planner repeats the exact same target consecutively
const MAX_TOTAL_IDENTICAL_ACTIONS = 3; // Stop looping if the planner repeats the exact same target across a goal
const MAX_SCREENSHOT_DIMENSION = 1280; // Logical width/height cap for fast, cheap vision inference
const DEFAULT_FALLBACK_HEIGHT = 720; // Fallback logical height when Image dimensions cannot be decoded
const JPEG_QUALITY = 0.72; // Balanced compression for crisp UI text in planner screenshots
const STEP_SETTLE_DELAY_MS = 450; // Brief settle wait after UI action before re-capturing screen
const IMAGE_DECODE_TIMEOUT_MS = 1500; // Prevent stalling if a host image decoder never fires onload/onerror

const PLANNER_SYSTEM_PROMPT = `You are a precise desktop computer-use planner controlling one shared OS monitor.
You receive:
- The user's goal
- A single screenshot of the shared monitor (use normalized 0..1000 coordinates)
- The currently active window metadata
- Recent action history (including exact normalized coordinates and mapped logical pixels)

Return STRICT JSON only (no markdown fences) matching this schema:
{
  "action": "click" | "double_click" | "move_mouse" | "drag" | "type_text" | "key_press" | "scroll" | "wait" | "done" | "needs_user",
  "x": number (optional, NORMALIZED 0..1000 horizontal coordinate where 0 = left edge, 500 = center, 1000 = right edge),
  "y": number (optional, NORMALIZED 0..1000 vertical coordinate where 0 = top edge, 500 = center, 1000 = bottom edge),
  "endX": number (optional, normalized 0..1000 destination X for drag),
  "endY": number (optional, normalized 0..1000 destination Y for drag),
  "button": "left" | "right" | "middle" (optional),
  "text": string (optional, for type_text),
  "key": string (optional, for key_press e.g. "space", "Return", "Tab", "Escape"),
  "modifiers": string[] (optional, e.g. ["command"], ["shift"]),
  "deltaY": number (optional, negative scrolls down),
  "summary": string (short factual description of what you see and why you chose this step)
}

Rules:
- COORDINATES: ALWAYS return x, y (and endX, endY for drag) in NORMALIZED 0..1000 coordinates relative to the attached screenshot (0..1000, NOT raw pixels like 1280, 1440, or 2560).
- Use "drag" to move a window (drag from its titlebar) or resize it (drag from an edge/corner).
- On macOS Finder, after selecting a file or folder, press command+o to open it reliably.
- NEVER click empty desktop wallpaper — on macOS, clicking bare wallpaper hides all windows ("Show Desktop").
- If active window shows Finder / desktop and windows are hidden, press Escape or command+space (Spotlight) instead of clicking empty space.
- NEVER press command+h, command+option+h, command+m, command+w, or f11 (they hide, minimize, or close windows).
- NEVER claim "done" until the screenshot visually confirms the goal is actually complete.
- If the screenshot ALREADY shows the requested option selected or the goal already achieved, return "action": "done" immediately (do NOT return "click" just to verify or re-select it).
- Prefer keyboard shortcuts (e.g. command+space for Spotlight, type_text, Return, Tab) when faster and safer than guessing small targets.
- Return "needs_user" if a password, OS auth dialog, permission prompt, ambiguity, or sensitive confirmation appears.
- Do not repeat the exact same failing action more than twice; adapt or return "needs_user".`;

const EXECUTE_SIMPLE_PROMPT_MUTATION = `
  mutation ExecuteDesktopControlStep(
    $systemPrompt: String!,
    $messages: String,
    $preferredModels: [String!],
    $modelPower: String,
    $responseFormat: String,
    $effortLevel: String
  ) {
    ExecuteSimplePrompt(
      systemPrompt: $systemPrompt,
      messages: $messages,
      preferredModels: $preferredModels,
      modelPower: $modelPower,
      responseFormat: $responseFormat,
      effortLevel: $effortLevel
    ) {
      success
      result
      resultObject
      modelName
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
  readonly Bridge: DesktopGoalBridge;
  readonly Provider: DesktopGoalPromptProvider;
  readonly PreferredModels?: readonly string[];
  readonly EffortLevel?: string;
  readonly MaxSteps?: number;
  readonly Signal?: AbortSignal;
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

interface ExecuteSimplePromptGqlResponse {
  ExecuteSimplePrompt?: {
    success?: boolean;
    result?: string | null;
    resultObject?: string | null;
    modelName?: string | null;
    error?: string | null;
  } | null;
}

/** Executes the bounded single-screenshot observe -> plan -> act -> verify loop. */
export async function RunDesktopControlGoal(
  options: RunDesktopControlGoalOptions
): Promise<DesktopControlGoalResult> {
  const goal = options.Goal.trim();
  if (!goal) {
    return { Success: false, Status: 'error', StepsExecuted: 0, ModelName: null, Summary: 'goal is required.', Steps: [] };
  }
  const requestedSteps =
    typeof options.MaxSteps === 'number' && Number.isFinite(options.MaxSteps) ? Math.floor(options.MaxSteps) : DEFAULT_MAX_STEPS;
  const maxSteps = Math.max(1, Math.min(HARD_MAX_STEPS, requestedSteps));
  const preferredModels =
    options.PreferredModels && options.PreferredModels.length > 0 ? [...options.PreferredModels] : [...DEFAULT_PLANNER_MODELS];
  const effortLevel = options.EffortLevel?.trim() || DEFAULT_EFFORT_LEVEL;

  const history: string[] = [];
  const actionCounts = new Map<string, number>();
  let lastActionKey: string | null = null;
  let consecutiveSameAction = 0;
  let lastModelName: string | null = null;
  let lastActiveWindow: Record<string, unknown> | undefined;

  for (let step = 1; step <= maxSteps; step += 1) {
    if (options.Signal?.aborted) {
      return {
        Success: false,
        Status: 'stopped',
        StepsExecuted: step - 1,
        ModelName: lastModelName,
        Summary: 'Desktop control goal cancelled.',
        ...(lastActiveWindow ? { LastActiveWindow: lastActiveWindow } : {}),
        Steps: history,
      };
    }
    const state = await options.Bridge.GetState();
    const activeLease = state['ActiveLease'] as Record<string, unknown> | null | undefined;
    const leaseStatus = typeof activeLease?.['Status'] === 'string' ? activeLease['Status'] : null;
    if (leaseStatus !== 'active') {
      const reason =
        leaseStatus === 'paused'
          ? 'Desktop control was paused (for example, by mouse movement). Ask the user to resume before continuing.'
          : 'Desktop control lease is no longer active. Request consent before continuing.';
      return {
        Success: false,
        Status: 'stopped',
        StepsExecuted: step - 1,
        ModelName: lastModelName,
        Summary: reason,
        ...(lastActiveWindow ? { LastActiveWindow: lastActiveWindow } : {}),
        Steps: history,
      };
    }

    const snap = await options.Bridge.ExecuteAction({ Kind: 'snapshot' });
    if (snap['Allowed'] !== true || snap['Executed'] !== true || typeof snap['ScreenshotBase64'] !== 'string') {
      return {
        Success: false,
        Status: 'stopped',
        StepsExecuted: step - 1,
        ModelName: lastModelName,
        Summary: typeof snap['Reason'] === 'string' ? snap['Reason'] : 'Failed to capture screen snapshot.',
        ...(lastActiveWindow ? { LastActiveWindow: lastActiveWindow } : {}),
        Steps: history,
      };
    }

    const activeWinRes = await options.Bridge.ExecuteAction({ Kind: 'getActiveWindowInfo' });
    if (activeWinRes['ActiveWindow'] && typeof activeWinRes['ActiveWindow'] === 'object') {
      lastActiveWindow = activeWinRes['ActiveWindow'] as Record<string, unknown>;
    }

    const bounds = (snap['SharedDisplayBounds'] ?? state['SharedDisplayBounds']) as
      | { Width?: number; Height?: number }
      | null
      | undefined;
    const resized = await preparePlannerScreenshot(snap['ScreenshotBase64']);
    const logicalWidth = typeof bounds?.Width === 'number' && bounds.Width > 0 ? bounds.Width : resized.Width;
    const logicalHeight = typeof bounds?.Height === 'number' && bounds.Height > 0 ? bounds.Height : resized.Height;

    const planned = await requestNextAction({
      provider: options.Provider,
      preferredModels,
      effortLevel,
      goal,
      step,
      maxSteps,
      logicalWidth,
      logicalHeight,
      activeWindow: lastActiveWindow,
      history: history.slice(-MAX_HISTORY_ITEMS),
      imageBase64: resized.Base64,
      mimeType: resized.MimeType,
    });
    if (options.Signal?.aborted) {
      return {
        Success: false,
        Status: 'stopped',
        StepsExecuted: step - 1,
        ModelName: planned.ModelName ?? lastModelName,
        Summary: 'Desktop control goal cancelled.',
        ...(lastActiveWindow ? { LastActiveWindow: lastActiveWindow } : {}),
        Steps: history,
      };
    }
    if (planned.ModelName) {
      lastModelName = planned.ModelName;
    }
    if (!planned.Action) {
      return {
        Success: false,
        Status: 'error',
        StepsExecuted: step - 1,
        ModelName: lastModelName,
        Summary: planned.Error ?? 'Planner did not return a valid action.',
        ...(lastActiveWindow ? { LastActiveWindow: lastActiveWindow } : {}),
        Steps: history,
      };
    }

    const action = planned.Action;
    if (action.action === 'done') {
      history.push(`Step ${step}: DONE — ${action.summary}`);
      return {
        Success: true,
        Status: 'done',
        StepsExecuted: step - 1,
        ModelName: lastModelName,
        Summary: action.summary,
        ...(lastActiveWindow ? { LastActiveWindow: lastActiveWindow } : {}),
        Steps: history,
      };
    }
    if (action.action === 'needs_user') {
      history.push(`Step ${step}: NEEDS_USER — ${action.summary}`);
      return {
        Success: false,
        Status: 'needs_user',
        StepsExecuted: step - 1,
        ModelName: lastModelName,
        Summary: action.summary,
        ...(lastActiveWindow ? { LastActiveWindow: lastActiveWindow } : {}),
        Steps: history,
      };
    }

    if (action.action === 'wait') {
      history.push(`Step ${step}: wait — ${action.summary}`);
      await delay(STEP_SETTLE_DELAY_MS);
      continue;
    }

    const blockedReason = getBlockedWindowHideShortcutReason(action);
    if (blockedReason) {
      console.warn(`[ControlDesktop:run_goal] step ${step}/${maxSteps} blocked: ${blockedReason}`);
      history.push(`Step ${step}: blocked (${formatActionSpec(action, null)}) — ${blockedReason}`);
      continue;
    }

    const payload = buildBridgePayload(action, logicalWidth, logicalHeight);
    if (!payload) {
      history.push(`Step ${step}: skipped invalid ${action.action} — ${action.summary}`);
      continue;
    }
    const spec = formatActionSpec(action, payload);
    const repeatKey = formatActionSpec(action, null);
    consecutiveSameAction = repeatKey === lastActionKey ? consecutiveSameAction + 1 : 1;
    lastActionKey = repeatKey;
    const totalRepeats = (actionCounts.get(repeatKey) ?? 0) + 1;
    actionCounts.set(repeatKey, totalRepeats);

    if (summaryIndicatesCompletion(action.summary)) {
      history.push(`Step ${step}: DONE (inferred from summary) — ${action.summary}`);
      return {
        Success: true,
        Status: 'done',
        StepsExecuted: step - 1,
        ModelName: lastModelName,
        Summary: action.summary,
        ...(lastActiveWindow ? { LastActiveWindow: lastActiveWindow } : {}),
        Steps: history,
      };
    }
    if (consecutiveSameAction > MAX_CONSECUTIVE_IDENTICAL_ACTIONS || totalRepeats > MAX_TOTAL_IDENTICAL_ACTIONS) {
      history.push(`Step ${step}: stopped repeating ${spec} — ${action.summary}`);
      return {
        Success: false,
        Status: 'needs_user',
        StepsExecuted: step - 1,
        ModelName: lastModelName,
        Summary: `Stopped after repeating ${repeatKey} without visible progress: ${action.summary}`,
        ...(lastActiveWindow ? { LastActiveWindow: lastActiveWindow } : {}),
        Steps: history,
      };
    }

    const outcome = await options.Bridge.ExecuteAction(payload);
    const ok = outcome['Allowed'] === true && outcome['Executed'] === true;
    const detail = ok ? 'ok' : String(outcome['Reason'] ?? outcome['ErrorCode'] ?? 'blocked');
    console.warn(`[ControlDesktop:run_goal] step ${step}/${maxSteps} ${spec} (${detail}): ${action.summary}`);
    history.push(`Step ${step}: ${spec} (${detail}) — ${action.summary}`);
    if (!ok && (outcome['ErrorCode'] === 'lease_paused' || outcome['ErrorCode'] === 'mouse_takeover_paused')) {
      return {
        Success: false,
        Status: 'stopped',
        StepsExecuted: step,
        ModelName: lastModelName,
        Summary: String(outcome['Reason'] ?? 'Desktop control paused.'),
        ...(lastActiveWindow ? { LastActiveWindow: lastActiveWindow } : {}),
        Steps: history,
      };
    }
    await delay(STEP_SETTLE_DELAY_MS);
  }

  return {
    Success: false,
    Status: 'max_steps',
    StepsExecuted: maxSteps,
    ModelName: lastModelName,
    Summary: `Reached step limit (${maxSteps}) before confirming completion.`,
    ...(lastActiveWindow ? { LastActiveWindow: lastActiveWindow } : {}),
    Steps: history,
  };
}

const COMPLETION_SUMMARY_PATTERN = /\b(task is complete|goal is (?:complete|achieved)|nothing left to do)\b/i;

function summaryIndicatesCompletion(summary: string): boolean {
  return COMPLETION_SUMMARY_PATTERN.test(summary);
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
      return `type_text(${JSON.stringify((action.text ?? '').slice(0, 40))})`;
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

async function requestNextAction(params: {
  provider: DesktopGoalPromptProvider;
  preferredModels: string[];
  effortLevel: string;
  goal: string;
  step: number;
  maxSteps: number;
  logicalWidth: number;
  logicalHeight: number;
  activeWindow?: Record<string, unknown>;
  history: string[];
  imageBase64: string;
  mimeType: string;
}): Promise<{ Action: DesktopPlannerAction | null; ModelName: string | null; Error?: string }> {
  const promptText = [
    `Goal: ${params.goal}`,
    `Step: ${params.step} of ${params.maxSteps}`,
    'Coordinate space: return NORMALIZED 0..1000 x/y coordinates for the attached screenshot (0,0 top-left, 500,500 center, 1000,1000 bottom-right). Do NOT return raw monitor pixels.',
    `Active window: ${params.activeWindow ? JSON.stringify(params.activeWindow) : 'unknown'}`,
    params.history.length > 0 ? `Recent steps:\n${params.history.join('\n')}` : 'Recent steps: none yet',
    'Inspect the attached screenshot and return the single next JSON action.',
  ].join('\n\n');

  const messages = [
    {
      role: 'user',
      message: [
        { type: 'text', content: promptText },
        { type: 'image_url', content: `data:${params.mimeType};base64,${params.imageBase64}`, mimeType: params.mimeType },
      ],
    },
  ];

  const response = await params.provider.ExecuteGQL<ExecuteSimplePromptGqlResponse>(EXECUTE_SIMPLE_PROMPT_MUTATION, {
    systemPrompt: PLANNER_SYSTEM_PROMPT,
    messages: JSON.stringify(messages),
    preferredModels: params.preferredModels,
    modelPower: 'medium',
    responseFormat: 'JSON',
    effortLevel: params.effortLevel,
  });
  const payload = response?.ExecuteSimplePrompt;
  const modelName = payload?.modelName ?? null;
  if (!payload?.success) {
    return { Action: null, ModelName: modelName, Error: payload?.error ?? 'ExecuteSimplePrompt failed.' };
  }
  const raw = payload.resultObject ?? payload.result ?? '';
  const parsed = parsePlannerAction(raw);
  if (!parsed) {
    return { Action: null, ModelName: modelName, Error: `Unparseable planner output: ${raw.slice(0, 180)}` };
  }
  return { Action: parsed, ModelName: modelName };
}

function parsePlannerAction(raw: string): DesktopPlannerAction | null {
  try {
    const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
    const obj = JSON.parse(cleaned) as Record<string, unknown>;
    const action = obj['action'];
    const summary = typeof obj['summary'] === 'string' && obj['summary'].trim() ? obj['summary'].trim() : 'Action selected.';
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
      summary,
    };
  } catch {
    return null;
  }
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

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

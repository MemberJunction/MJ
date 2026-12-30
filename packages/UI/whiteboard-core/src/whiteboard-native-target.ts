/**
 * Pure L0 native widget target adapter & trusted-leaf registry contract for
 * `@memberjunction/whiteboard-core` (§5.7).
 *
 * Bridges native embedded Diagram and Workflow components onto {@link WhiteboardWidgetBroker}
 * via the {@link WhiteboardWidgetTarget} interface without ever entering the sandboxed HTML
 * iframe bridge (`whiteboard-widget-bridge.ts`). Enforces target identity, document tokens,
 * 4,000-char local viewport/page state limits, 8,000-char reply limits, 5-step operate limits,
 * and the closed allowlist of authorized structural actions.
 */

import type { WhiteboardArtifactItem, WhiteboardArtifactType } from './whiteboard-artifact.js';
import type { WhiteboardToolJSONValue } from './whiteboard-tools.js';
import {
  IsWhiteboardNativeWidgetAction,
  SanitizeWhiteboardNativeWidgetState,
  SerializeWhiteboardNativeWidgetState,
  WHITEBOARD_WIDGET_COMMAND_MARKER,
  WHITEBOARD_WIDGET_MAX_STEPS,
  WHITEBOARD_WIDGET_OUTLINE_MAX_CHARS,
  WHITEBOARD_WIDGET_REPLY_MAX_CHARS,
  WHITEBOARD_WIDGET_STATE_MAX_CHARS,
  type WhiteboardNativeWidgetActionName,
  type WhiteboardNativeWidgetState,
  type WhiteboardWidgetActionInfo,
  type WhiteboardWidgetCommandMessage,
  type WhiteboardWidgetErrorCode,
  type WhiteboardWidgetReply,
  type WhiteboardWidgetStep,
  type WhiteboardWidgetTarget,
} from './whiteboard-widget-protocol.js';

/** Default action metadata advertised by native Diagram and Workflow widgets. */
export const WHITEBOARD_NATIVE_ACTION_DESCRIPTIONS: Readonly<Record<WhiteboardNativeWidgetActionName, string>> = {
  fit: 'Fit the embedded canvas to its visible content.',
  focusElement: 'Focus a specific structural element by ID.',
  goToPage: 'Switch the embedded widget to a specific diagram page.',
  open: 'Ask the host to open the linked artifact in its full studio.',
  refresh: 'Request an authorized refresh of the embedded projection.',
  requestFreeze: 'Ask the host to freeze the embedded artifact into a signed structural snapshot.',
  requestEdit: 'Ask the host to open an authorized edit workflow for the artifact.',
};

/** Context passed to a registered native widget factory when mounting a card. */
export interface WhiteboardNativeWidgetMountContext {
  Item: WhiteboardArtifactItem;
  DocumentToken: string;
  ReadOnly: boolean;
}

/** Structural inspect payload returned by a native widget handler (no live KPI values). */
export interface WhiteboardNativeInspectSnapshot {
  Outline: string;
  Actions?: readonly WhiteboardNativeWidgetActionName[];
  State?: WhiteboardNativeWidgetState | null;
}

/** One bounded operate step outcome returned by a native widget handler. */
export interface WhiteboardNativeOperateStepOutcome {
  Ok: boolean;
  Code?: WhiteboardWidgetErrorCode;
  Error?: string;
}

/** Bounded operate response returned by a native widget handler. */
export interface WhiteboardNativeOperateResult {
  Steps: readonly WhiteboardNativeOperateStepOutcome[];
  Outline: string;
}

/** Live broker callbacks attached to a mounted {@link WhiteboardNativeWidgetHandler}. */
export interface WhiteboardNativeWidgetBrokerCallbacks {
  /** Notify the broker that the widget's currently authorized actions changed (e.g. load or revoke). */
  EmitActionsChanged(): void;
  /** Persist sanitized local viewport/page state to the broker (<= 4,000 chars, viewport/page only). */
  EmitState(state: WhiteboardNativeWidgetState): boolean;
  /** Signal a document/artifact reload under a fresh document token. */
  BeginReload(nextDocumentToken: string): void;
}

/**
 * Handler implemented by a mounted native Diagram or Workflow widget component/controller.
 * Exposes strictly bounded structural operations and viewport/page state.
 */
export interface WhiteboardNativeWidgetHandler {
  readonly LeafType: WhiteboardArtifactType;
  readonly ItemID: string;
  readonly DocumentToken: string;
  /** Actions currently authorized for this mounted widget (subset of the closed allowlist). */
  GetAllowedActions(): readonly WhiteboardNativeWidgetActionName[];
  /** Returns structural inspect outline & local state (never raw KPI values or Workflow secrets). */
  Inspect(): Promise<WhiteboardNativeInspectSnapshot> | WhiteboardNativeInspectSnapshot;
  /** Executes an allowlisted action (host intents return structured acknowledgments). */
  InvokeAction(
    action: WhiteboardNativeWidgetActionName,
    payload: WhiteboardToolJSONValue,
  ): Promise<WhiteboardToolJSONValue> | WhiteboardToolJSONValue;
  /** Optional bounded operate handler (at most 5 steps, structural navigation/focus only). */
  Operate?(
    steps: readonly WhiteboardWidgetStep[],
  ): Promise<WhiteboardNativeOperateResult> | WhiteboardNativeOperateResult;
  /** Restores sanitized local viewport/page state only. */
  RestoreState?(state: WhiteboardNativeWidgetState): void;
  /** Optional hook invoked when mounted onto a {@link WhiteboardNativeWidgetTarget} so the handler can push live action/state updates. */
  AttachBrokerCallbacks?(callbacks: WhiteboardNativeWidgetBrokerCallbacks | null): void;
  /** Optional cleanup invoked when the native target detaches. */
  Dispose?(): void;
}

/** Factory registered on {@link WhiteboardWidgetBroker} keyed by trusted leaf (`'Diagram' | 'Workflow'`). */
export type WhiteboardNativeWidgetFactory = (
  context: WhiteboardNativeWidgetMountContext,
) => WhiteboardNativeWidgetHandler;

/** Broker callback surface driven by {@link WhiteboardNativeWidgetTarget}. */
export interface WhiteboardNativeTargetBrokerSink {
  OnReady(
    itemId: string,
    target: WhiteboardWidgetTarget,
    documentToken: string,
    actions: WhiteboardWidgetActionInfo[],
    hasState: boolean,
  ): void;
  OnActions(itemId: string, target: WhiteboardWidgetTarget, actions: WhiteboardWidgetActionInfo[]): void;
  OnState(itemId: string, target: WhiteboardWidgetTarget, stateJson: string, documentToken?: string): boolean;
  OnReply(itemId: string, target: WhiteboardWidgetTarget, reply: WhiteboardWidgetReply): boolean;
  OnContentReloading(itemId: string): void;
}

const VALID_STEP_OPS: ReadonlySet<string> = new Set(['click', 'set', 'select', 'check', 'uncheck', 'focus']);
const TRUNCATED_SUFFIX = '… (truncated)';

function clipOutline(text: string): string {
  const safe = typeof text === 'string' ? text : '';
  if (safe.length <= WHITEBOARD_WIDGET_OUTLINE_MAX_CHARS) {
    return safe;
  }
  return safe.slice(0, WHITEBOARD_WIDGET_OUTLINE_MAX_CHARS - TRUNCATED_SUFFIX.length) + TRUNCATED_SUFFIX;
}

function fitsReplyCap(value: WhiteboardToolJSONValue): boolean {
  try {
    const serialized = JSON.stringify(value);
    return serialized !== undefined && serialized.length <= WHITEBOARD_WIDGET_REPLY_MAX_CHARS;
  }
  catch {
    return false;
  }
}

function toWireActions(names: readonly WhiteboardNativeWidgetActionName[]): WhiteboardWidgetActionInfo[] {
  const out: WhiteboardWidgetActionInfo[] = [];
  const seen = new Set<string>();
  for (const name of names) {
    if (!IsWhiteboardNativeWidgetAction(name) || seen.has(name)) {
      continue;
    }
    seen.add(name);
    out.push({ Name: name, Description: WHITEBOARD_NATIVE_ACTION_DESCRIPTIONS[name] });
  }
  return out;
}

function toWireActionJson(actions: readonly WhiteboardWidgetActionInfo[]): WhiteboardToolJSONValue[] {
  return actions.map((a): WhiteboardToolJSONValue =>
    a.Description ? { name: a.Name, description: a.Description } : { name: a.Name },
  );
}

function parseOperateSteps(args: WhiteboardToolJSONValue): WhiteboardWidgetStep[] | null {
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    return null;
  }
  const rawSteps = (args as Record<string, WhiteboardToolJSONValue>)['steps'];
  if (!Array.isArray(rawSteps) || rawSteps.length === 0 || rawSteps.length > WHITEBOARD_WIDGET_MAX_STEPS) {
    return null;
  }
  const parsed: WhiteboardWidgetStep[] = [];
  for (const entry of rawSteps) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return null;
    }
    const rec = entry as Record<string, WhiteboardToolJSONValue>;
    const target = typeof rec['target'] === 'string' ? rec['target'].trim() : '';
    const op = typeof rec['op'] === 'string' ? rec['op'] : '';
    if (!target || !VALID_STEP_OPS.has(op)) {
      return null;
    }
    const step: WhiteboardWidgetStep = { Target: target, Op: op as WhiteboardWidgetStep['Op'] };
    if (typeof rec['value'] === 'string') {
      step.Value = rec['value'];
    }
    parsed.push(step);
  }
  return parsed;
}

/**
 * {@link WhiteboardWidgetTarget} adapter wrapping a native Diagram or Workflow widget handler.
 * Routes `hello`, `inspect`, `operate`, `call`, and `restoreState` through bounded typed
 * messages back to {@link WhiteboardWidgetBroker} with strict token, size, and detach guards.
 */
export class WhiteboardNativeWidgetTarget implements WhiteboardWidgetTarget {
  private detached = false;
  private documentToken: string;

  constructor(
    private readonly handler: WhiteboardNativeWidgetHandler,
    private readonly sink: WhiteboardNativeTargetBrokerSink,
  ) {
    this.documentToken = handler.DocumentToken;
    this.handler.AttachBrokerCallbacks?.({
      EmitActionsChanged: () => this.EmitActionsChanged(),
      EmitState: (state) => this.EmitState(state),
      BeginReload: (nextToken) => this.BeginReload(nextToken),
    });
  }

  /** Trusted leaf type owned by this target (`'Diagram' | 'Workflow'`). */
  public get LeafType(): WhiteboardArtifactType {
    return this.handler.LeafType;
  }

  /** Board item ID bound to this native target. */
  public get ItemID(): string {
    return this.handler.ItemID;
  }

  /** Current document token validated on every ready/state/reload transition. */
  public get DocumentToken(): string {
    return this.documentToken;
  }

  /** True once {@link Detach} has been called; late replies and commands are dropped. */
  public get IsDetached(): boolean {
    return this.detached;
  }

  /** Advertise readiness to the broker with the handler's currently authorized allowlisted actions. */
  public SignalReady(hasState = true): void {
    if (this.detached) {
      return;
    }
    const actions = toWireActions(this.handler.GetAllowedActions());
    this.sink.OnReady(this.handler.ItemID, this, this.documentToken, actions, hasState);
  }

  /** Notify the broker that the widget's authorized allowlisted actions changed. */
  public EmitActionsChanged(): void {
    if (this.detached) {
      return;
    }
    const actions = toWireActions(this.handler.GetAllowedActions());
    this.sink.OnActions(this.handler.ItemID, this, actions);
  }

  /**
   * Persist sanitized local viewport/page state to the broker.
   * Refuses oversize (> 4,000 chars) or non-viewport payloads. Returns true if accepted.
   */
  public EmitState(state: WhiteboardNativeWidgetState): boolean {
    if (this.detached) {
      return false;
    }
    const json = SerializeWhiteboardNativeWidgetState(state);
    if (!json) {
      return false;
    }
    return this.sink.OnState(this.handler.ItemID, this, json, this.documentToken);
  }

  /** Signal that the native widget is reloading (e.g. version or artifact swap) with a fresh token. */
  public BeginReload(nextDocumentToken: string): void {
    if (this.detached || !nextDocumentToken || nextDocumentToken.length > 64) {
      return;
    }
    this.sink.OnContentReloading(this.handler.ItemID);
    this.documentToken = nextDocumentToken;
  }

  /** Detach this target permanently, dropping all subsequent commands and in-flight replies. */
  public Detach(): void {
    if (this.detached) {
      return;
    }
    this.detached = true;
    this.handler.AttachBrokerCallbacks?.(null);
    this.handler.Dispose?.();
  }

  /**
   * Receives host → widget commands from {@link WhiteboardWidgetBroker}.
   * Never touches `window.postMessage` or the sandboxed HTML iframe bridge.
   */
  public postMessage(message: WhiteboardWidgetCommandMessage, _targetOrigin: string): void {
    if (this.detached || !message || message[WHITEBOARD_WIDGET_COMMAND_MARKER] !== true) {
      return;
    }
    const tokenAtDispatch = this.documentToken;
    switch (message.op) {
      case 'hello':
        this.SignalReady(true);
        return;
      case 'restoreState':
        this.handleRestoreState(message.args);
        return;
      case 'inspect':
        void this.handleInspect(message.id, tokenAtDispatch);
        return;
      case 'operate':
        void this.handleOperate(message.id, message.args, tokenAtDispatch);
        return;
      case 'call':
        void this.handleCall(message.id, message.args, tokenAtDispatch);
        return;
    }
  }

  private handleRestoreState(args: WhiteboardToolJSONValue): void {
    if (!args || typeof args !== 'object' || Array.isArray(args)) {
      return;
    }
    const rawState = (args as Record<string, WhiteboardToolJSONValue>)['state'];
    if (typeof rawState !== 'string' || rawState.length === 0 || rawState.length > WHITEBOARD_WIDGET_STATE_MAX_CHARS) {
      return;
    }
    try {
      const parsed: unknown = JSON.parse(rawState);
      const sanitized = SanitizeWhiteboardNativeWidgetState(parsed);
      if (sanitized) {
        this.handler.RestoreState?.(sanitized);
      }
    }
    catch {
      // Malformed restore payloads are ignored safely.
    }
  }

  private async handleInspect(commandId: string, tokenAtDispatch: string): Promise<void> {
    try {
      const snapshot = await this.handler.Inspect();
      if (this.isStale(tokenAtDispatch)) {
        return;
      }
      const allowedNames = snapshot.Actions ?? this.handler.GetAllowedActions();
      const wireActions = toWireActions(allowedNames);
      const resultObj: { [key: string]: WhiteboardToolJSONValue } = {
        outline: clipOutline(snapshot.Outline),
        actions: toWireActionJson(wireActions),
      };
      if (snapshot.State) {
        const stateJson = SerializeWhiteboardNativeWidgetState(snapshot.State);
        if (stateJson) {
          resultObj['state'] = stateJson;
        }
      }
      this.deliverBoundedReply(commandId, tokenAtDispatch, resultObj);
    }
    catch (err) {
      this.deliverError(commandId, tokenAtDispatch, 'action_failed', errorMessage(err));
    }
  }

  private async handleOperate(commandId: string, args: WhiteboardToolJSONValue, tokenAtDispatch: string): Promise<void> {
    const steps = parseOperateSteps(args);
    if (!steps) {
      this.deliverError(
        commandId,
        tokenAtDispatch,
        'invalid_args',
        `Operate requires 1–${WHITEBOARD_WIDGET_MAX_STEPS} valid structural steps.`,
      );
      return;
    }
    if (!this.handler.Operate) {
      this.deliverError(commandId, tokenAtDispatch, 'not_operable', 'This native artifact widget does not support direct step operation.');
      return;
    }
    try {
      const res = await this.handler.Operate(steps);
      if (this.isStale(tokenAtDispatch)) {
        return;
      }
      const wireSteps: WhiteboardToolJSONValue[] = res.Steps.slice(0, WHITEBOARD_WIDGET_MAX_STEPS).map((step) => {
        const out: { [key: string]: WhiteboardToolJSONValue } = { ok: step.Ok };
        if (step.Code) {
          out['code'] = step.Code;
        }
        if (step.Error) {
          out['error'] = step.Error.slice(0, 500);
        }
        return out;
      });
      this.deliverBoundedReply(commandId, tokenAtDispatch, {
        steps: wireSteps,
        outline: clipOutline(res.Outline),
      });
    }
    catch (err) {
      this.deliverError(commandId, tokenAtDispatch, 'action_failed', errorMessage(err));
    }
  }

  private async handleCall(commandId: string, args: WhiteboardToolJSONValue, tokenAtDispatch: string): Promise<void> {
    if (!args || typeof args !== 'object' || Array.isArray(args)) {
      this.deliverError(commandId, tokenAtDispatch, 'invalid_args', 'Call requires an action name.');
      return;
    }
    const rec = args as Record<string, WhiteboardToolJSONValue>;
    const action = typeof rec['action'] === 'string' ? rec['action'].trim() : '';
    const payload = rec['payload'] ?? null;
    if (!action || !IsWhiteboardNativeWidgetAction(action)) {
      const allowed = this.handler.GetAllowedActions().filter(IsWhiteboardNativeWidgetAction);
      this.deliverError(
        commandId,
        tokenAtDispatch,
        'unknown_action',
        `Action "${action}" is not permitted on native widgets. Allowed: ${allowed.join(', ') || '(none)'}.`,
      );
      return;
    }
    const authorized = this.handler.GetAllowedActions();
    if (!authorized.includes(action)) {
      this.deliverError(
        commandId,
        tokenAtDispatch,
        'access_denied',
        `Action "${action}" is not currently authorized on this ${this.handler.LeafType} card.`,
      );
      return;
    }
    try {
      const result = await this.handler.InvokeAction(action, payload);
      if (this.isStale(tokenAtDispatch)) {
        return;
      }
      this.deliverBoundedReply(commandId, tokenAtDispatch, { result: result ?? null });
    }
    catch (err) {
      this.deliverError(commandId, tokenAtDispatch, 'action_failed', errorMessage(err));
    }
  }

  private isStale(tokenAtDispatch: string): boolean {
    return this.detached || this.documentToken !== tokenAtDispatch;
  }

  private deliverBoundedReply(commandId: string, tokenAtDispatch: string, result: WhiteboardToolJSONValue): void {
    if (this.isStale(tokenAtDispatch)) {
      return;
    }
    if (!fitsReplyCap(result)) {
      this.deliverError(
        commandId,
        tokenAtDispatch,
        'action_failed',
        `Native widget reply exceeded the ${WHITEBOARD_WIDGET_REPLY_MAX_CHARS}-character cap.`,
      );
      return;
    }
    this.sink.OnReply(this.handler.ItemID, this, { ID: commandId, Ok: true, Result: result });
  }

  private deliverError(
    commandId: string,
    tokenAtDispatch: string,
    code: WhiteboardWidgetErrorCode,
    error: string,
  ): void {
    if (this.isStale(tokenAtDispatch)) {
      return;
    }
    this.sink.OnReply(this.handler.ItemID, this, {
      ID: commandId,
      Ok: false,
      Code: code,
      Error: error.slice(0, 500),
    });
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error && err.message ? err.message : 'Native widget command failed.';
}

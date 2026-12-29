/**
 * @fileoverview Strongly-typed, versioned host <-> frame RPC protocol and pluggable
 * transport adapters for opaque-origin sandboxed interactive components.
 * @module @memberjunction/ng-react/sandbox
 */

import {
  IsJsonObject,
  IsJsonValue,
  IsNonEmptyString,
  IsPlainObject,
  JsonArray,
  JsonObject,
  JsonValue,
  RuntimeValue,
} from '@memberjunction/interactive-component-types';

/**
 * Protocol identifier stamped onto every sandbox bridge message envelope.
 */
export const SANDBOX_PROTOCOL_NAME = 'mj-component-sandbox' as const;

/**
 * Current wire protocol version for the host <-> frame RPC bridge.
 */
export const SANDBOX_PROTOCOL_VERSION = 1 as const; // Protocol v1 for opaque-origin host <-> frame RPC messages

/**
 * Type alias for the supported sandbox protocol version.
 */
export type SandboxProtocolVersion = typeof SANDBOX_PROTOCOL_VERSION;

/**
 * Canonical message types exchanged across the sandbox bridge.
 */
export const SANDBOX_MESSAGE_TYPES = ['init', 'ready', 'rpc-request', 'rpc-response', 'event', 'height', 'error', 'destroy'] as const;

/**
 * Discriminated union of all sandbox protocol message types.
 */
export type SandboxMessageType = (typeof SANDBOX_MESSAGE_TYPES)[number];

/**
 * Canonical RPC method names dispatched from the sandboxed frame to the host.
 */
export const SANDBOX_RPC_METHODS = [
  'RunView',
  'RunViews',
  'RunQuery',
  'GetEntityObject',
  'SaveEntity',
  'DeleteEntity',
  'GetEntityMetadata',
  'ExecuteOperation',
  'SaveUserSettings',
  'OpenEntityRecord',
  'CreateSimpleNotification',
  'InvokeAction',
  'GetView',
  'ListViewsForEntity',
  'SearchViews',
  'ExecuteView',
  'OpenUserView',
  'GetQuery',
  'ListQueries',
  'SearchQueries',
  'ExecuteQuery',
] as const;

/**
 * Supported host RPC method identifiers.
 */
export type SandboxRpcMethod = (typeof SANDBOX_RPC_METHODS)[number];

/**
 * Initialization payload sent from host to frame upon transport connection.
 */
export interface SandboxInitPayload {
  ComponentName: string;
  ComponentNamespace?: string;
  ComponentVersion?: string;
  Code: string;
  Language: 'jsx' | 'tsx' | 'ts';
  ComponentProps?: JsonObject;
  SavedUserSettings?: JsonObject;
  Styles?: JsonObject;
  EntityMetadata?: JsonArray;
  AllowedOperations?: readonly string[];
  InjectedPrimitives?: readonly string[];
  InjectedDisplays?: readonly string[];
  HostOrigin?: string;
}

/**
 * Readiness payload sent from frame to host once bootstrap completes.
 */
export interface SandboxReadyPayload {
  ProtocolVersion: SandboxProtocolVersion;
  ComponentName?: string;
  InitialHeightPx?: number;
}

/**
 * RPC request payload sent from frame to host.
 */
export interface SandboxRpcRequestPayload {
  RequestId: string;
  Method: SandboxRpcMethod;
  Params: JsonObject;
}

/**
 * Structured RPC failure descriptor returned in {@link SandboxRpcResponsePayload}.
 */
export interface SandboxRpcError {
  Code: string;
  Message: string;
  Details?: JsonValue;
}

/**
 * RPC response payload sent from host to frame.
 */
export interface SandboxRpcResponsePayload {
  RequestId: string;
  Success: boolean;
  Result?: JsonValue;
  Error?: SandboxRpcError;
}

/**
 * Upward component event payload emitted from frame to host.
 */
export interface SandboxEventPayload {
  EventName: string;
  Args?: JsonValue;
}

/**
 * Frame layout measurement payload emitted for responsive auto-sizing.
 */
export interface SandboxHeightPayload {
  HeightPx: number;
  WidthPx?: number;
}

/**
 * Error source classifications for protocol error notifications.
 */
export type SandboxErrorSource = 'host' | 'frame' | 'runtime' | 'policy';

/**
 * Structured error notification payload.
 */
export interface SandboxErrorPayload {
  Code: string;
  Message: string;
  Source: SandboxErrorSource;
  Recoverable?: boolean;
}

/**
 * Teardown payload sent from host to frame prior to disposal.
 */
export interface SandboxDestroyPayload {
  Reason?: string;
}

/**
 * Base envelope shared by every sandbox protocol message.
 */
export interface SandboxMessageEnvelope<TType extends SandboxMessageType, TPayload> {
  Protocol: typeof SANDBOX_PROTOCOL_NAME;
  Version: SandboxProtocolVersion;
  ChannelId: string;
  Type: TType;
  Payload: TPayload;
  TimestampMs?: number;
}

export type SandboxInitMessage = SandboxMessageEnvelope<'init', SandboxInitPayload>;
export type SandboxReadyMessage = SandboxMessageEnvelope<'ready', SandboxReadyPayload>;
export type SandboxRpcRequestMessage = SandboxMessageEnvelope<'rpc-request', SandboxRpcRequestPayload>;
export type SandboxRpcResponseMessage = SandboxMessageEnvelope<'rpc-response', SandboxRpcResponsePayload>;
export type SandboxEventMessage = SandboxMessageEnvelope<'event', SandboxEventPayload>;
export type SandboxHeightMessage = SandboxMessageEnvelope<'height', SandboxHeightPayload>;
export type SandboxErrorMessage = SandboxMessageEnvelope<'error', SandboxErrorPayload>;
export type SandboxDestroyMessage = SandboxMessageEnvelope<'destroy', SandboxDestroyPayload>;

/**
 * Discriminated union of all valid sandbox protocol messages.
 */
export type SandboxMessage =
  | SandboxInitMessage
  | SandboxReadyMessage
  | SandboxRpcRequestMessage
  | SandboxRpcResponseMessage
  | SandboxEventMessage
  | SandboxHeightMessage
  | SandboxErrorMessage
  | SandboxDestroyMessage;

/**
 * Result returned by {@link ValidateSandboxMessage}.
 */
export interface SandboxMessageValidationResult {
  Valid: boolean;
  Error?: string;
  Message?: SandboxMessage;
}

const VALID_MESSAGE_TYPE_SET: ReadonlySet<string> = new Set(SANDBOX_MESSAGE_TYPES);
const VALID_RPC_METHOD_SET: ReadonlySet<string> = new Set(SANDBOX_RPC_METHODS);
const VALID_ERROR_SOURCE_SET: ReadonlySet<string> = new Set(['host', 'frame', 'runtime', 'policy']);

/**
 * Runtime type guard for {@link SandboxProtocolVersion}.
 */
export function IsSandboxProtocolVersion(value: RuntimeValue): value is SandboxProtocolVersion {
  return value === SANDBOX_PROTOCOL_VERSION;
}

/**
 * Runtime type guard for {@link SandboxMessageType}.
 */
export function IsSandboxMessageType(value: RuntimeValue): value is SandboxMessageType {
  return typeof value === 'string' && VALID_MESSAGE_TYPE_SET.has(value);
}

/**
 * Runtime type guard for {@link SandboxRpcMethod}.
 */
export function IsSandboxRpcMethod(value: RuntimeValue): value is SandboxRpcMethod {
  return typeof value === 'string' && VALID_RPC_METHOD_SET.has(value);
}

/**
 * Constructs a versioned sandbox protocol envelope for a given message type and payload.
 */
export function BuildSandboxMessage<TType extends SandboxMessageType, TPayload>(
  channelId: string,
  type: TType,
  payload: TPayload,
  timestampMs: number = Date.now(),
): SandboxMessageEnvelope<TType, TPayload> {
  if (!IsNonEmptyString(channelId)) {
    throw new Error('Sandbox protocol requires a non-empty ChannelId.');
  }
  return {
    Protocol: SANDBOX_PROTOCOL_NAME,
    Version: SANDBOX_PROTOCOL_VERSION,
    ChannelId: channelId.trim(),
    Type: type,
    Payload: payload,
    TimestampMs: timestampMs,
  };
}

/** Creates an `'init'` message sent from host to frame. */
export function CreateInitMessage(channelId: string, payload: SandboxInitPayload): SandboxInitMessage {
  return BuildSandboxMessage(channelId, 'init', payload);
}

/** Creates a `'ready'` message sent from frame to host. */
export function CreateReadyMessage(channelId: string, payload: SandboxReadyPayload): SandboxReadyMessage {
  return BuildSandboxMessage(channelId, 'ready', payload);
}

/** Creates an `'rpc-request'` message sent from frame to host. */
export function CreateRpcRequestMessage(channelId: string, payload: SandboxRpcRequestPayload): SandboxRpcRequestMessage {
  return BuildSandboxMessage(channelId, 'rpc-request', payload);
}

/** Creates an `'rpc-response'` message sent from host to frame. */
export function CreateRpcResponseMessage(channelId: string, payload: SandboxRpcResponsePayload): SandboxRpcResponseMessage {
  return BuildSandboxMessage(channelId, 'rpc-response', payload);
}

/** Creates an `'event'` message sent from frame to host. */
export function CreateEventMessage(channelId: string, payload: SandboxEventPayload): SandboxEventMessage {
  return BuildSandboxMessage(channelId, 'event', payload);
}

/** Creates a `'height'` message sent from frame to host. */
export function CreateHeightMessage(channelId: string, payload: SandboxHeightPayload): SandboxHeightMessage {
  return BuildSandboxMessage(channelId, 'height', payload);
}

/** Creates an `'error'` message. */
export function CreateErrorMessage(channelId: string, payload: SandboxErrorPayload): SandboxErrorMessage {
  return BuildSandboxMessage(channelId, 'error', payload);
}

/** Creates a `'destroy'` message sent from host to frame. */
export function CreateDestroyMessage(channelId: string, payload: SandboxDestroyPayload = {}): SandboxDestroyMessage {
  return BuildSandboxMessage(channelId, 'destroy', payload);
}

function isOptionalJsonObject(value: RuntimeValue): boolean {
  return value === undefined || IsJsonObject(value);
}

function isOptionalString(value: RuntimeValue): boolean {
  return value === undefined || typeof value === 'string';
}

function isOptionalFiniteNumber(value: RuntimeValue): boolean {
  return value === undefined || (typeof value === 'number' && Number.isFinite(value));
}

function validateInitPayload(payload: object): string | null {
  if (!IsNonEmptyString(Reflect.get(payload, 'ComponentName'))) {
    return 'init payload requires a non-empty ComponentName.';
  }
  if (typeof Reflect.get(payload, 'Code') !== 'string') {
    return 'init payload requires a string Code field.';
  }
  const language = Reflect.get(payload, 'Language');
  if (language !== 'jsx' && language !== 'tsx' && language !== 'ts') {
    return 'init payload Language must be "jsx", "tsx", or "ts".';
  }
  if (
    !isOptionalJsonObject(Reflect.get(payload, 'ComponentProps')) ||
    !isOptionalJsonObject(Reflect.get(payload, 'SavedUserSettings')) ||
    !isOptionalJsonObject(Reflect.get(payload, 'Styles'))
  ) {
    return 'init payload optional object maps must be JSON-serializable.';
  }
  const entityMeta = Reflect.get(payload, 'EntityMetadata');
  if (entityMeta !== undefined && (!Array.isArray(entityMeta) || !IsJsonValue(entityMeta))) {
    return 'init payload EntityMetadata must be a JSON array when provided.';
  }
  const allowedOps = Reflect.get(payload, 'AllowedOperations');
  if (allowedOps !== undefined && (!Array.isArray(allowedOps) || !allowedOps.every((entry) => typeof entry === 'string'))) {
    return 'init payload AllowedOperations must be a string array when provided.';
  }
  const injectedPrimitives = Reflect.get(payload, 'InjectedPrimitives');
  if (injectedPrimitives !== undefined && (!Array.isArray(injectedPrimitives) || !injectedPrimitives.every((entry) => typeof entry === 'string'))) {
    return 'init payload InjectedPrimitives must be a string array when provided.';
  }
  const injectedDisplays = Reflect.get(payload, 'InjectedDisplays');
  if (injectedDisplays !== undefined && (!Array.isArray(injectedDisplays) || !injectedDisplays.every((entry) => typeof entry === 'string'))) {
    return 'init payload InjectedDisplays must be a string array when provided.';
  }
  return null;
}

function validateReadyPayload(payload: object): string | null {
  if (!IsSandboxProtocolVersion(Reflect.get(payload, 'ProtocolVersion'))) {
    return 'ready payload ProtocolVersion must match SANDBOX_PROTOCOL_VERSION.';
  }
  if (!isOptionalString(Reflect.get(payload, 'ComponentName'))) {
    return 'ready payload ComponentName must be a string when provided.';
  }
  const initialHeight = Reflect.get(payload, 'InitialHeightPx');
  if (initialHeight !== undefined && (typeof initialHeight !== 'number' || !Number.isFinite(initialHeight) || initialHeight < 0)) {
    return 'ready payload InitialHeightPx must be a non-negative finite number.';
  }
  return null;
}

function validateRpcRequestPayload(payload: object): string | null {
  if (!IsNonEmptyString(Reflect.get(payload, 'RequestId'))) {
    return 'rpc-request payload requires a non-empty RequestId.';
  }
  if (!IsSandboxRpcMethod(Reflect.get(payload, 'Method'))) {
    return 'rpc-request payload Method is not a recognized SandboxRpcMethod.';
  }
  if (!IsJsonObject(Reflect.get(payload, 'Params'))) {
    return 'rpc-request payload Params must be a JSON object.';
  }
  return null;
}

function validateRpcResponsePayload(payload: object): string | null {
  if (!IsNonEmptyString(Reflect.get(payload, 'RequestId'))) {
    return 'rpc-response payload requires a non-empty RequestId.';
  }
  const success = Reflect.get(payload, 'Success');
  if (typeof success !== 'boolean') {
    return 'rpc-response payload Success must be a boolean.';
  }
  const resultVal = Reflect.get(payload, 'Result');
  if (resultVal !== undefined && !IsJsonValue(resultVal)) {
    return 'rpc-response payload Result must be JSON-serializable when provided.';
  }
  const errVal = Reflect.get(payload, 'Error');
  if (errVal !== undefined) {
    if (!IsPlainObject(errVal)) {
      return 'rpc-response payload Error must be an object.';
    }
    if (!IsNonEmptyString(Reflect.get(errVal, 'Code')) || typeof Reflect.get(errVal, 'Message') !== 'string') {
      return 'rpc-response payload Error requires Code and Message.';
    }
    const details = Reflect.get(errVal, 'Details');
    if (details !== undefined && !IsJsonValue(details)) {
      return 'rpc-response payload Error.Details must be JSON-serializable.';
    }
  }
  return null;
}

function validateEventPayload(payload: object): string | null {
  if (!IsNonEmptyString(Reflect.get(payload, 'EventName'))) {
    return 'event payload requires a non-empty EventName.';
  }
  const args = Reflect.get(payload, 'Args');
  if (args !== undefined && !IsJsonValue(args)) {
    return 'event payload Args must be JSON-serializable when provided.';
  }
  return null;
}

function validateHeightPayload(payload: object): string | null {
  const height = Reflect.get(payload, 'HeightPx');
  if (typeof height !== 'number' || !Number.isFinite(height) || height < 0) {
    return 'height payload HeightPx must be a non-negative finite number.';
  }
  const width = Reflect.get(payload, 'WidthPx');
  if (width !== undefined && (typeof width !== 'number' || !Number.isFinite(width) || width < 0)) {
    return 'height payload WidthPx must be a non-negative finite number when provided.';
  }
  return null;
}

function validateErrorPayload(payload: object): string | null {
  if (!IsNonEmptyString(Reflect.get(payload, 'Code'))) {
    return 'error payload requires a non-empty Code.';
  }
  if (typeof Reflect.get(payload, 'Message') !== 'string') {
    return 'error payload requires a string Message.';
  }
  const source = Reflect.get(payload, 'Source');
  if (typeof source !== 'string' || !VALID_ERROR_SOURCE_SET.has(source)) {
    return 'error payload Source must be host | frame | runtime | policy.';
  }
  const recoverable = Reflect.get(payload, 'Recoverable');
  if (recoverable !== undefined && typeof recoverable !== 'boolean') {
    return 'error payload Recoverable must be a boolean when provided.';
  }
  return null;
}

function validateDestroyPayload(payload: object): string | null {
  if (!isOptionalString(Reflect.get(payload, 'Reason'))) {
    return 'destroy payload Reason must be a string when provided.';
  }
  return null;
}

function validatePayloadForType(type: SandboxMessageType, payload: object): string | null {
  switch (type) {
    case 'init':
      return validateInitPayload(payload);
    case 'ready':
      return validateReadyPayload(payload);
    case 'rpc-request':
      return validateRpcRequestPayload(payload);
    case 'rpc-response':
      return validateRpcResponsePayload(payload);
    case 'event':
      return validateEventPayload(payload);
    case 'height':
      return validateHeightPayload(payload);
    case 'error':
      return validateErrorPayload(payload);
    case 'destroy':
      return validateDestroyPayload(payload);
  }
}

/**
 * Validates an arbitrary runtime value against the versioned {@link SandboxMessage} contract.
 */
export function ValidateSandboxMessage(value: RuntimeValue): SandboxMessageValidationResult {
  if (!IsPlainObject(value)) {
    return { Valid: false, Error: 'Sandbox message must be a plain object.' };
  }
  if (Reflect.get(value, 'Protocol') !== SANDBOX_PROTOCOL_NAME) {
    return { Valid: false, Error: `Unexpected sandbox Protocol; expected "${SANDBOX_PROTOCOL_NAME}".` };
  }
  if (!IsSandboxProtocolVersion(Reflect.get(value, 'Version'))) {
    return { Valid: false, Error: `Unsupported sandbox protocol Version; expected ${SANDBOX_PROTOCOL_VERSION}.` };
  }
  if (!IsNonEmptyString(Reflect.get(value, 'ChannelId'))) {
    return { Valid: false, Error: 'Sandbox message requires a non-empty ChannelId.' };
  }
  const msgType = Reflect.get(value, 'Type');
  if (!IsSandboxMessageType(msgType)) {
    return { Valid: false, Error: 'Sandbox message Type is invalid.' };
  }
  if (!isOptionalFiniteNumber(Reflect.get(value, 'TimestampMs'))) {
    return { Valid: false, Error: 'Sandbox message TimestampMs must be a finite number when provided.' };
  }
  const payload = Reflect.get(value, 'Payload');
  if (!IsPlainObject(payload)) {
    return { Valid: false, Error: 'Sandbox message Payload must be a plain object.' };
  }
  const payloadError = validatePayloadForType(msgType, payload);
  if (payloadError) {
    return { Valid: false, Error: payloadError };
  }
  return { Valid: true, Message: value as SandboxMessage };
}

/**
 * Runtime type guard for {@link SandboxMessage}.
 */
export function IsSandboxMessage(value: RuntimeValue): value is SandboxMessage {
  return ValidateSandboxMessage(value).Valid;
}

/** Discriminated guard for `'init'` messages. */
export function IsSandboxInitMessage(value: RuntimeValue): value is SandboxInitMessage {
  return IsSandboxMessage(value) && value.Type === 'init';
}

/** Discriminated guard for `'ready'` messages. */
export function IsSandboxReadyMessage(value: RuntimeValue): value is SandboxReadyMessage {
  return IsSandboxMessage(value) && value.Type === 'ready';
}

/** Discriminated guard for `'rpc-request'` messages. */
export function IsSandboxRpcRequestMessage(value: RuntimeValue): value is SandboxRpcRequestMessage {
  return IsSandboxMessage(value) && value.Type === 'rpc-request';
}

/** Discriminated guard for `'rpc-response'` messages. */
export function IsSandboxRpcResponseMessage(value: RuntimeValue): value is SandboxRpcResponseMessage {
  return IsSandboxMessage(value) && value.Type === 'rpc-response';
}

/** Discriminated guard for `'event'` messages. */
export function IsSandboxEventMessage(value: RuntimeValue): value is SandboxEventMessage {
  return IsSandboxMessage(value) && value.Type === 'event';
}

/** Discriminated guard for `'height'` messages. */
export function IsSandboxHeightMessage(value: RuntimeValue): value is SandboxHeightMessage {
  return IsSandboxMessage(value) && value.Type === 'height';
}

/** Discriminated guard for `'error'` messages. */
export function IsSandboxErrorMessage(value: RuntimeValue): value is SandboxErrorMessage {
  return IsSandboxMessage(value) && value.Type === 'error';
}

/** Discriminated guard for `'destroy'` messages. */
export function IsSandboxDestroyMessage(value: RuntimeValue): value is SandboxDestroyMessage {
  return IsSandboxMessage(value) && value.Type === 'destroy';
}

/**
 * Callback invoked when a validated sandbox protocol message arrives.
 */
export type SandboxMessageHandler = (message: SandboxMessage) => void;

/**
 * Cleanup function returned by {@link SandboxTransportAdapter.Subscribe}.
 */
export type SandboxTransportUnsubscribe = () => void;

/**
 * Supported transport adapter backend categories.
 */
export type SandboxTransportKind = 'message-port' | 'webview' | 'custom';

/**
 * Pluggable transport abstraction decoupling {@link BridgeDataProvider} and
 * {@link ComponentFrameHost} from Web `MessagePort` vs Mobile WebView bridges.
 */
export interface SandboxTransportAdapter {
  readonly TransportKind: SandboxTransportKind;
  readonly ChannelId: string;
  readonly IsClosed: boolean;
  Send(message: SandboxMessage): void;
  Subscribe(handler: SandboxMessageHandler): SandboxTransportUnsubscribe;
  Close(): void;
}

/**
 * Minimal structural contract satisfied by browser `MessagePort`, Node `worker_threads.MessagePort`,
 * and test doubles.
 */
export interface MessagePortLike {
  postMessage(message: JsonValue | SandboxMessage): void;
  addEventListener?(type: 'message', listener: (event: { data: RuntimeValue }) => void): void;
  removeEventListener?(type: 'message', listener: (event: { data: RuntimeValue }) => void): void;
  on?(event: 'message', listener: (data: RuntimeValue) => void): void;
  off?(event: 'message', listener: (data: RuntimeValue) => void): void;
  start?(): void;
  close?(): void;
}

/**
 * Optional diagnostic callback for rejected incoming messages on a transport.
 */
export type SandboxInvalidMessageCallback = (reason: string, raw: RuntimeValue) => void;

/**
 * Options configuring {@link MessagePortSandboxTransport}.
 */
export interface MessagePortTransportOptions {
  OnInvalidMessage?: SandboxInvalidMessageCallback;
}

/**
 * `SandboxTransportAdapter` backed by a dedicated `MessagePort` (Web and Electron Desktop).
 * Drops any message whose `ChannelId` or envelope fails validation so foreign traffic
 * cannot enter the host <-> frame RPC stream.
 */
export class MessagePortSandboxTransport implements SandboxTransportAdapter {
  public readonly TransportKind: SandboxTransportKind = 'message-port';
  public readonly ChannelId: string;

  private readonly port: MessagePortLike;
  private readonly handlers = new Set<SandboxMessageHandler>();
  private readonly onInvalidMessage?: SandboxInvalidMessageCallback;
  private closed = false;
  private domListener: ((event: { data: RuntimeValue }) => void) | null = null;
  private nodeListener: ((data: RuntimeValue) => void) | null = null;

  constructor(port: MessagePortLike, channelId: string, options?: MessagePortTransportOptions) {
    if (!port) {
      throw new Error('MessagePortSandboxTransport requires a MessagePort instance.');
    }
    if (!IsNonEmptyString(channelId)) {
      throw new Error('MessagePortSandboxTransport requires a non-empty ChannelId.');
    }
    this.port = port;
    this.ChannelId = channelId.trim();
    this.onInvalidMessage = options?.OnInvalidMessage;
    this.attachPortListeners();
  }

  public get IsClosed(): boolean {
    return this.closed;
  }

  public Send(message: SandboxMessage): void {
    if (this.closed) {
      throw new Error(`Cannot send on closed MessagePortSandboxTransport (channel=${this.ChannelId}).`);
    }
    if (message.ChannelId !== this.ChannelId) {
      throw new Error(`Channel mismatch on send: expected "${this.ChannelId}", received "${message.ChannelId}".`);
    }
    const validation = ValidateSandboxMessage(message);
    if (!validation.Valid) {
      throw new Error(`Refusing to send invalid SandboxMessage: ${validation.Error}`);
    }
    this.port.postMessage(message);
  }

  public Subscribe(handler: SandboxMessageHandler): SandboxTransportUnsubscribe {
    if (this.closed) {
      return () => undefined;
    }
    this.handlers.add(handler);
    return () => {
      this.handlers.delete(handler);
    };
  }

  public Close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.handlers.clear();
    if (this.domListener && typeof this.port.removeEventListener === 'function') {
      this.port.removeEventListener('message', this.domListener);
    }
    if (this.nodeListener && typeof this.port.off === 'function') {
      this.port.off('message', this.nodeListener);
    }
    this.domListener = null;
    this.nodeListener = null;
    if (typeof this.port.close === 'function') {
      this.port.close();
    }
  }

  private attachPortListeners(): void {
    if (typeof this.port.addEventListener === 'function') {
      this.domListener = (event: { data: RuntimeValue }) => {
        this.handleIncomingRaw(event?.data);
      };
      this.port.addEventListener('message', this.domListener);
      if (typeof this.port.start === 'function') {
        this.port.start();
      }
      return;
    }

    if (typeof this.port.on === 'function') {
      this.nodeListener = (data: RuntimeValue) => {
        this.handleIncomingRaw(data);
      };
      this.port.on('message', this.nodeListener);
      return;
    }

    throw new Error('MessagePortSandboxTransport requires addEventListener or EventEmitter .on support.');
  }

  private handleIncomingRaw(raw: RuntimeValue): void {
    if (this.closed) {
      return;
    }
    const validation = ValidateSandboxMessage(raw);
    if (!validation.Valid || !validation.Message) {
      this.onInvalidMessage?.(validation.Error ?? 'Invalid sandbox message', raw);
      return;
    }
    if (validation.Message.ChannelId !== this.ChannelId) {
      this.onInvalidMessage?.(`ChannelId mismatch: ${validation.Message.ChannelId}`, raw);
      return;
    }
    for (const handler of Array.from(this.handlers)) {
      handler(validation.Message);
    }
  }
}

/**
 * Host or frame WebView bridge interface (e.g., React Native WebView `postMessage` / WKWebView).
 */
export interface WebViewBridgeEndpoint {
  PostMessage(serializedJson: string): void;
  Subscribe(listener: (rawPayload: string | JsonObject) => void): SandboxTransportUnsubscribe;
  Close?(): void;
}

/**
 * Options configuring {@link WebViewSandboxTransport}.
 */
export interface WebViewTransportOptions {
  OnInvalidMessage?: SandboxInvalidMessageCallback;
}

/**
 * `SandboxTransportAdapter` backed by a JSON-string Mobile WebView bridge.
 * Serializes every outbound message via `JSON.stringify` and validates inbound
 * JSON strings/objects against {@link ValidateSandboxMessage} and `ChannelId`.
 */
export class WebViewSandboxTransport implements SandboxTransportAdapter {
  public readonly TransportKind: SandboxTransportKind = 'webview';
  public readonly ChannelId: string;

  private readonly endpoint: WebViewBridgeEndpoint;
  private readonly handlers = new Set<SandboxMessageHandler>();
  private readonly onInvalidMessage?: SandboxInvalidMessageCallback;
  private readonly unsubscribeEndpoint: SandboxTransportUnsubscribe;
  private closed = false;

  constructor(endpoint: WebViewBridgeEndpoint, channelId: string, options?: WebViewTransportOptions) {
    if (!endpoint) {
      throw new Error('WebViewSandboxTransport requires a WebViewBridgeEndpoint.');
    }
    if (!IsNonEmptyString(channelId)) {
      throw new Error('WebViewSandboxTransport requires a non-empty ChannelId.');
    }
    this.endpoint = endpoint;
    this.ChannelId = channelId.trim();
    this.onInvalidMessage = options?.OnInvalidMessage;
    this.unsubscribeEndpoint = this.endpoint.Subscribe((rawPayload) => {
      this.handleIncomingPayload(rawPayload);
    });
  }

  public get IsClosed(): boolean {
    return this.closed;
  }

  public Send(message: SandboxMessage): void {
    if (this.closed) {
      throw new Error(`Cannot send on closed WebViewSandboxTransport (channel=${this.ChannelId}).`);
    }
    if (message.ChannelId !== this.ChannelId) {
      throw new Error(`Channel mismatch on send: expected "${this.ChannelId}", received "${message.ChannelId}".`);
    }
    const validation = ValidateSandboxMessage(message);
    if (!validation.Valid) {
      throw new Error(`Refusing to send invalid SandboxMessage: ${validation.Error}`);
    }
    this.endpoint.PostMessage(JSON.stringify(message));
  }

  public Subscribe(handler: SandboxMessageHandler): SandboxTransportUnsubscribe {
    if (this.closed) {
      return () => undefined;
    }
    this.handlers.add(handler);
    return () => {
      this.handlers.delete(handler);
    };
  }

  public Close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.handlers.clear();
    this.unsubscribeEndpoint();
    this.endpoint.Close?.();
  }

  private handleIncomingPayload(rawPayload: string | JsonObject): void {
    if (this.closed) {
      return;
    }
    const parsed = this.parseRawPayload(rawPayload);
    if (!parsed.ParsedOk) {
      this.onInvalidMessage?.(parsed.Error ?? 'Malformed JSON payload', rawPayload);
      return;
    }
    const validation = ValidateSandboxMessage(parsed.Value);
    if (!validation.Valid || !validation.Message) {
      this.onInvalidMessage?.(validation.Error ?? 'Invalid sandbox message', parsed.Value);
      return;
    }
    if (validation.Message.ChannelId !== this.ChannelId) {
      this.onInvalidMessage?.(`ChannelId mismatch: ${validation.Message.ChannelId}`, parsed.Value);
      return;
    }
    for (const handler of Array.from(this.handlers)) {
      handler(validation.Message);
    }
  }

  private parseRawPayload(rawPayload: string | JsonObject): { ParsedOk: boolean; Value?: RuntimeValue; Error?: string } {
    if (typeof rawPayload === 'string') {
      try {
        const value: RuntimeValue = JSON.parse(rawPayload) as RuntimeValue;
        return { ParsedOk: true, Value: value };
      } catch (err) {
        return {
          ParsedOk: false,
          Error: err instanceof Error ? err.message : 'Failed to parse JSON WebView payload',
        };
      }
    }
    return { ParsedOk: true, Value: rawPayload };
  }
}

/**
 * @fileoverview Canonical wire protocol and state reducer for live normalized `0..1` screen-share
 * vector annotations synchronized over LiveKit `mj.annotate`.
 *
 * @module @memberjunction/livekit-room-core
 */

import { UUIDsEqual } from '@memberjunction/global';

/** Minimum normalized annotation coordinate (top/left edge of the shared surface). */
export const NORMALIZED_ANNOTATION_MIN = 0; // Normalized 0..1 lower bound per protocol spec
/** Maximum normalized annotation coordinate (bottom/right edge of the shared surface). */
export const NORMALIZED_ANNOTATION_MAX = 1; // Normalized 0..1 upper bound per protocol spec
/** Default auto-fade duration (ms) for ephemeral laser-pointer strokes. */
export const DEFAULT_ANNOTATION_LASER_FADE_MS = 1500; // Default 1.5s fade window for ephemeral laser pointer strokes

/** Supported vector annotation drawing tools. */
export type LiveKitAnnotationTool = 'pen' | 'highlighter' | 'arrow' | 'box' | 'laser';

/** A normalized `0..1` coordinate relative to the rendered shared video rectangle. */
export interface LiveKitAnnotationPoint {
  /** Normalized horizontal position in `[0, 1]`. */
  X: number;
  /** Normalized vertical position in `[0, 1]`. */
  Y: number;
}

/** A single committed or ephemeral vector annotation stroke. */
export interface LiveKitAnnotationStroke {
  /** Unique stroke identifier (used for targeted undo/deduplication). */
  ID: string;
  /** Participant identity of the stroke author. */
  AuthorIdentity: string;
  /** Optional display name of the stroke author. */
  AuthorDisplayName?: string;
  /** Drawing tool used to create this stroke. */
  Tool: LiveKitAnnotationTool;
  /** CSS stroke color token or color value. */
  Color: string;
  /** Normalized stroke width in SVG viewBox units (1000x1000 space). */
  Width: number;
  /** Ordered normalized `0..1` points defining the stroke geometry. */
  Points: readonly LiveKitAnnotationPoint[];
  /** Epoch-ms timestamp when the stroke was created. */
  CreatedAt: number;
}

/** Wire action carried by an `mj.annotate` packet. */
export type LiveKitAnnotateAction = 'stroke' | 'laser' | 'undo' | 'clear-mine' | 'clear-all' | 'lock';

/** Canonical `mj.annotate` wire message synchronized over LiveKit reliable data packets. */
export interface LiveKitAnnotateMessage {
  /** Protocol version (1). */
  Version: 1;
  /** Annotation command action. */
  Action: LiveKitAnnotateAction;
  /** Sender participant identity. */
  SenderIdentity?: string;
  /** Stroke payload for `'stroke'` and `'laser'` actions. */
  Stroke?: LiveKitAnnotationStroke;
  /** Optional stroke ID targeted by `'undo'`. */
  StrokeID?: string;
  /** Host lock state carried by `'lock'` (`true` allows participant drawing, `false` locks to host only). */
  AllowAnnotations?: boolean;
  /** Epoch-ms timestamp when the message was emitted. */
  UpdatedAt: number;
}

/** Accumulated annotation state for a room or overlay instance. */
export interface LiveKitAnnotationRoomState {
  /** Whether non-host participants are allowed to draw annotations. */
  AllowAnnotations: boolean;
  /** Persistent strokes rendered on the shared surface. */
  Strokes: readonly LiveKitAnnotationStroke[];
  /** Ephemeral laser-pointer trails rendered until {@link PruneExpiredLasers} removes them. */
  Lasers: readonly LiveKitAnnotationStroke[];
}

const VALID_TOOLS: ReadonlySet<string> = new Set<LiveKitAnnotationTool>(['pen', 'highlighter', 'arrow', 'box', 'laser']);
const VALID_ACTIONS: ReadonlySet<string> = new Set<LiveKitAnnotateAction>([
  'stroke',
  'laser',
  'undo',
  'clear-mine',
  'clear-all',
  'lock',
]);

/** Clamps a numeric coordinate into the canonical `[0, 1]` range. */
export function ClampNormalizedCoord(value: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return NORMALIZED_ANNOTATION_MIN;
  }
  return Math.min(NORMALIZED_ANNOTATION_MAX, Math.max(NORMALIZED_ANNOTATION_MIN, value));
}

/** Normalizes and clamps every point in a stroke into `[0, 1]`. */
export function NormalizeAnnotationPoints(points: readonly LiveKitAnnotationPoint[]): LiveKitAnnotationPoint[] {
  return points.map((pt) => ({
    X: ClampNormalizedCoord(pt.X),
    Y: ClampNormalizedCoord(pt.Y),
  }));
}

/** Serializes a {@link LiveKitAnnotateMessage} for reliable publish on `mj.annotate`. */
export function SerializeAnnotateMessage(message: LiveKitAnnotateMessage): string {
  const stroke = message.Stroke
    ? {
        ...message.Stroke,
        Points: NormalizeAnnotationPoints(message.Stroke.Points),
      }
    : undefined;
  return JSON.stringify({
    Version: 1,
    Action: message.Action,
    ...(message.SenderIdentity ? { SenderIdentity: message.SenderIdentity } : {}),
    ...(stroke ? { Stroke: stroke } : {}),
    ...(message.StrokeID ? { StrokeID: message.StrokeID } : {}),
    ...(message.AllowAnnotations !== undefined ? { AllowAnnotations: message.AllowAnnotations } : {}),
    UpdatedAt: message.UpdatedAt,
  });
}

type JsonPrimitive = string | number | boolean | null | undefined;

interface RawPoint {
  X?: JsonPrimitive;
  x?: JsonPrimitive;
  Y?: JsonPrimitive;
  y?: JsonPrimitive;
}

interface RawStroke {
  ID?: JsonPrimitive;
  id?: JsonPrimitive;
  AuthorIdentity?: JsonPrimitive;
  authorIdentity?: JsonPrimitive;
  AuthorDisplayName?: JsonPrimitive;
  authorDisplayName?: JsonPrimitive;
  Tool?: JsonPrimitive;
  tool?: JsonPrimitive;
  Color?: JsonPrimitive;
  color?: JsonPrimitive;
  Width?: JsonPrimitive;
  width?: JsonPrimitive;
  Points?: RawPoint[];
  points?: RawPoint[];
  CreatedAt?: JsonPrimitive;
  createdAt?: JsonPrimitive;
}

interface RawAnnotatePayload {
  Version?: JsonPrimitive;
  Action?: JsonPrimitive;
  action?: JsonPrimitive;
  SenderIdentity?: JsonPrimitive;
  senderIdentity?: JsonPrimitive;
  Stroke?: RawStroke;
  stroke?: RawStroke;
  StrokeID?: JsonPrimitive;
  strokeId?: JsonPrimitive;
  AllowAnnotations?: JsonPrimitive;
  allowAnnotations?: JsonPrimitive;
  UpdatedAt?: JsonPrimitive;
  updatedAt?: JsonPrimitive;
}

function parseRawStroke(raw: RawStroke | undefined): LiveKitAnnotationStroke | undefined {
  if (!raw || typeof raw !== 'object') {
    return undefined;
  }
  const id = raw.ID ?? raw.id;
  const author = raw.AuthorIdentity ?? raw.authorIdentity;
  const tool = raw.Tool ?? raw.tool;
  const color = raw.Color ?? raw.color;
  const width = raw.Width ?? raw.width;
  const rawPoints = raw.Points ?? raw.points;
  if (
    typeof id !== 'string' ||
    id.trim().length === 0 ||
    typeof author !== 'string' ||
    author.trim().length === 0 ||
    typeof tool !== 'string' ||
    !VALID_TOOLS.has(tool) ||
    !Array.isArray(rawPoints) ||
    rawPoints.length === 0
  ) {
    return undefined;
  }
  const points: LiveKitAnnotationPoint[] = [];
  for (const pt of rawPoints) {
    if (!pt || typeof pt !== 'object') {
      return undefined;
    }
    const px = pt.X ?? pt.x;
    const py = pt.Y ?? pt.y;
    if (typeof px !== 'number' || typeof py !== 'number' || !Number.isFinite(px) || !Number.isFinite(py)) {
      return undefined;
    }
    points.push({ X: ClampNormalizedCoord(px), Y: ClampNormalizedCoord(py) });
  }
  const displayName = raw.AuthorDisplayName ?? raw.authorDisplayName;
  const createdAt = raw.CreatedAt ?? raw.createdAt;
  return {
    ID: id.trim(),
    AuthorIdentity: author.trim(),
    ...(typeof displayName === 'string' && displayName.trim().length > 0 ? { AuthorDisplayName: displayName.trim() } : {}),
    Tool: tool as LiveKitAnnotationTool,
    Color: typeof color === 'string' && color.trim().length > 0 ? color.trim() : 'var(--mj-status-error)',
    Width: typeof width === 'number' && Number.isFinite(width) && width > 0 ? width : 4,
    Points: points,
    CreatedAt: typeof createdAt === 'number' && Number.isFinite(createdAt) ? createdAt : Date.now(),
  };
}

/**
 * Parses an inbound `mj.annotate` payload tolerantly.
 * Returns `null` when malformed or missing required fields for the declared action.
 */
export function ParseAnnotateMessage(raw: string): LiveKitAnnotateMessage | null {
  if (!raw || typeof raw !== 'string') {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as RawAnnotatePayload | JsonPrimitive | JsonPrimitive[];
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return null;
    }
    const action = parsed.Action ?? parsed.action;
    if (typeof action !== 'string' || !VALID_ACTIONS.has(action)) {
      return null;
    }
    const stroke = parseRawStroke(parsed.Stroke ?? parsed.stroke);
    if ((action === 'stroke' || action === 'laser') && !stroke) {
      return null;
    }
    const rawAllow = parsed.AllowAnnotations !== undefined ? parsed.AllowAnnotations : parsed.allowAnnotations;
    const allowAnnotations = typeof rawAllow === 'boolean' ? rawAllow : undefined;
    if (action === 'lock' && allowAnnotations === undefined) {
      return null;
    }
    const sender = parsed.SenderIdentity ?? parsed.senderIdentity;
    const strokeId = parsed.StrokeID ?? parsed.strokeId;
    const updatedAt = parsed.UpdatedAt ?? parsed.updatedAt;
    return {
      Version: 1,
      Action: action as LiveKitAnnotateAction,
      ...(typeof sender === 'string' && sender.trim().length > 0 ? { SenderIdentity: sender.trim() } : {}),
      ...(stroke ? { Stroke: stroke } : {}),
      ...(typeof strokeId === 'string' && strokeId.trim().length > 0 ? { StrokeID: strokeId.trim() } : {}),
      ...(allowAnnotations !== undefined ? { AllowAnnotations: allowAnnotations } : {}),
      UpdatedAt: typeof updatedAt === 'number' && Number.isFinite(updatedAt) ? updatedAt : Date.now(),
    };
  } catch {
    return null;
  }
}

/** Applies a parsed {@link LiveKitAnnotateMessage} to annotation state while enforcing `AllowAnnotations` lock. */
export function ApplyAnnotateMessage(
  state: LiveKitAnnotationRoomState,
  message: LiveKitAnnotateMessage,
  options: { IsHostSender?: boolean } = {}
): LiveKitAnnotationRoomState {
  const isHostSender = options.IsHostSender ?? false;
  if (message.Action === 'lock') {
    if (!isHostSender || message.AllowAnnotations === undefined) {
      return state;
    }
    return { ...state, AllowAnnotations: message.AllowAnnotations };
  }
  if (!state.AllowAnnotations && !isHostSender) {
    return state;
  }
  const sender = (message.SenderIdentity ?? message.Stroke?.AuthorIdentity ?? '').trim();
  switch (message.Action) {
    case 'stroke':
      return appendUniqueStroke(state, message.Stroke);
    case 'laser':
      return appendLaserStroke(state, message.Stroke);
    case 'undo':
      return undoAuthorStroke(state, sender, message.StrokeID);
    case 'clear-mine':
      return sender
        ? { ...state, Strokes: state.Strokes.filter((s) => s.AuthorIdentity !== sender) }
        : state;
    case 'clear-all':
      return isHostSender ? { ...state, Strokes: [], Lasers: [] } : state;
    default:
      return state;
  }
}

function appendUniqueStroke(
  state: LiveKitAnnotationRoomState,
  stroke: LiveKitAnnotationStroke | undefined
): LiveKitAnnotationRoomState {
  if (!stroke) {
    return state;
  }
  if (state.Strokes.some((existing) => UUIDsEqual(existing.ID, stroke.ID))) {
    return state;
  }
  return { ...state, Strokes: [...state.Strokes, stroke] };
}

function appendLaserStroke(
  state: LiveKitAnnotationRoomState,
  stroke: LiveKitAnnotationStroke | undefined
): LiveKitAnnotationRoomState {
  if (!stroke) {
    return state;
  }
  const filtered = state.Lasers.filter((existing) => !UUIDsEqual(existing.ID, stroke.ID));
  return { ...state, Lasers: [...filtered, stroke] };
}

function undoAuthorStroke(
  state: LiveKitAnnotationRoomState,
  sender: string,
  strokeId?: string
): LiveKitAnnotationRoomState {
  if (strokeId) {
    const idx = state.Strokes.findIndex(
      (s) => UUIDsEqual(s.ID, strokeId) && (!sender || s.AuthorIdentity === sender)
    );
    if (idx < 0) {
      return state;
    }
    return {
      ...state,
      Strokes: [...state.Strokes.slice(0, idx), ...state.Strokes.slice(idx + 1)],
    };
  }
  if (!sender) {
    return state;
  }
  for (let i = state.Strokes.length - 1; i >= 0; i--) {
    if (state.Strokes[i].AuthorIdentity === sender) {
      return {
        ...state,
        Strokes: [...state.Strokes.slice(0, i), ...state.Strokes.slice(i + 1)],
      };
    }
  }
  return state;
}

/** Removes ephemeral laser-pointer strokes whose age exceeds `fadeMs`. */
export function PruneExpiredLasers(
  lasers: readonly LiveKitAnnotationStroke[],
  now = Date.now(),
  fadeMs = DEFAULT_ANNOTATION_LASER_FADE_MS
): LiveKitAnnotationStroke[] {
  return lasers.filter((laser) => now - laser.CreatedAt < fadeMs);
}

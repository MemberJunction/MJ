/**
 * Pure L0 Yjs/CRDT codec, awareness presence extraction, slide-deck & spreadsheet
 * structured CRDT synchronization, binary wire-frame encoding/decoding, room-reset
 * hydration, and merge-conflict parsing.
 *
 * Uses only framework-free, MJ-free CRDT primitives (`yjs`, `y-protocols`, `lib0`).
 * Zero Angular, zero RxJS, zero DOM, and zero MemberJunction runtime dependencies.
 */

import * as Y from 'yjs';
import {
  HasStructuredDiagram,
  ReconstructDiagramJsonFromCrdt as ReconstructErdLiveDiagramJsonFromCrdt,
} from '../diagram/diagram-crdt-codec.js';
import { SlideIdentityErrors } from '../slides/slide-json-input.js';
import { NormalizeUuid } from '../common/uuid.js';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import {
  GetDefaultSpreadsheetEngine,
  StripViewerExecutionStateFromLiveTable,
  type SpreadsheetCellSpec,
  type SpreadsheetEngine,
  type SpreadsheetNamedRangeSpec,
  type WorkbookSpec,
  type WorksheetSpec,
} from '../sheets/spreadsheet-engine.js';
import {
  GetDefaultSlideDeckEngine,
  type SlideDeckSpec,
  type SlideSpec,
} from '../slides/slide-deck-engine.js';
import { SanitizeAwarenessColor } from './collab-helpers.js';
import {
  HasDiagramCrdtContent,
  IsDiagramJsonPayload,
  PopulateDiagramCrdt,
  ReconstructDiagramJsonFromCrdt,
} from './diagram-crdt-codec.js';
import {
  HasStructuredMediaProject,
  SerializeMediaProjectFromYDoc,
  WriteMediaProjectToYDoc,
} from './media-yjs-codec.js';
import type {
  CollaborationMergeConflictEvent,
  CollaborationRoomKind,
  CollaboratorAgentLocation,
  CollaboratorDiagramPreview,
  CollaboratorPresence,
} from './collab-types.js';

export * from './media-yjs-codec.js';

/** Yjs binary sync protocol frame discriminator (`y-protocols/sync`). */
export const COLLAB_MSG_SYNC = 0; // Wire protocol message tag for Yjs sync frames
/** Yjs binary awareness protocol frame discriminator (`y-protocols/awareness`). */
export const COLLAB_MSG_AWARENESS = 1; // Wire protocol message tag for Yjs awareness frames
/** JSON control frame discriminator (`room-reset`, `save-version`, `version-saved`, `merge-conflict`). */
export const COLLAB_MSG_CONTROL = 2; // Wire protocol message tag for MJ collaboration control frames
/** JSON permission-status frame discriminator (`readonly-rejected`, `permission-revoked`, `canEdit`). */
export const COLLAB_MSG_PERMISSION_STATE = 3; // Wire protocol message tag for permission state frames

/** Parsed JSON payload carried inside `COLLAB_MSG_CONTROL` or `COLLAB_MSG_PERMISSION_STATE` frames. */
export interface CollaborationControlFramePayload {
  type?: string;
  action?: string;
  payload?: string;
  artifactId?: string;
  versionId?: string;
  versionNumber?: number;
  canEdit?: boolean;
  canRead?: boolean;
  rejectedHunksCount?: number;
  rejectedHunkCount?: number;
  source?: string;
  roomEpoch?: string;
  timestamp?: string;
  actorUserId?: string;
}

/** Result of decoding and applying a single incoming binary collaboration frame. */
export type DecodedCollaborationFrameResult =
  | {
      Kind: 'sync';
      SyncMessageType: number;
      ReplyFrame: Uint8Array | null;
      DocHasContent: boolean;
    }
  | { Kind: 'awareness' }
  | { Kind: 'control'; Payload: CollaborationControlFramePayload }
  | { Kind: 'ignored' };

function safeJsonParse<T>(raw: string): T | null {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

/**
 * Decodes a standard or URL-safe Base64 string into raw bytes (works in browser and Node).
 * Returns `null` when `input` is not valid base64.
 */
export function DecodeBase64ToUint8Array(input: string): Uint8Array | null {
  try {
    const trimmed = input.trim();
    if (!trimmed || !/^[A-Za-z0-9+/=_-]+$/.test(trimmed)) {
      return null;
    }
    const normalized = trimmed.replace(/-/g, '+').replace(/_/g, '/');
    if (typeof atob === 'function') {
      const bin = atob(normalized);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) {
        out[i] = bin.charCodeAt(i);
      }
      return out;
    }
    return new Uint8Array(Buffer.from(normalized, 'base64'));
  } catch {
    return null;
  }
}

/** Encodes a `y-protocols/sync` SyncStep1 handshake frame for `doc`. */
export function EncodeYjsSyncStep1Frame(doc: Y.Doc): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, COLLAB_MSG_SYNC);
  syncProtocol.writeSyncStep1(encoder, doc);
  return encoding.toUint8Array(encoder);
}

/** Encodes a `y-protocols/sync` incremental document update frame. */
export function EncodeYjsUpdateFrame(update: Uint8Array): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, COLLAB_MSG_SYNC);
  syncProtocol.writeUpdate(encoder, update);
  return encoding.toUint8Array(encoder);
}

/** Encodes a `y-protocols/awareness` update frame for the given `clientIds`. */
export function EncodeAwarenessUpdateFrame(
  awareness: awarenessProtocol.Awareness,
  clientIds: number[],
): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, COLLAB_MSG_AWARENESS);
  encoding.writeVarUint8Array(
    encoder,
    awarenessProtocol.encodeAwarenessUpdate(awareness, clientIds),
  );
  return encoding.toUint8Array(encoder);
}

/** Encodes a `save-version` control frame (`COLLAB_MSG_CONTROL`). */
export function EncodeControlSaveVersionFrame(thumbnailDataUrl?: string | null): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, COLLAB_MSG_CONTROL);
  const framePayload: { action: 'save-version'; thumbnailDataUrl?: string } = {
    action: 'save-version',
  };
  if (thumbnailDataUrl && thumbnailDataUrl.startsWith('data:image/')) {
    framePayload.thumbnailDataUrl = thumbnailDataUrl;
  }
  encoding.writeVarString(encoder, JSON.stringify(framePayload));
  return encoding.toUint8Array(encoder);
}

/** Returns `true` when `doc` carries text, workflow, diagram, media, slide-deck, or spreadsheet CRDT content. */
export function HasYDocStructuredContent(doc: Y.Doc): boolean {
  return (
    HasDiagramCrdtContent(doc) ||
    doc.getText('content').length > 0 ||
    doc.getMap('workflowDraft').size > 0 ||
    HasStructuredDiagram(doc) ||
    HasStructuredMediaProject(doc) ||
    HasStructuredSlideDeck(doc) ||
    doc.getArray<string>('slideOrder').length > 0 ||
    doc.getMap<string>('worksheetsById').size > 0
  );
}

/**
 * Decodes an incoming collaboration binary frame (`sync`, `awareness`, `control`, or
 * `permission-status`) and applies `sync` / `awareness` mutations directly onto `doc` / `awareness`.
 */
export function DecodeCollaborationBinaryFrame(
  frame: Uint8Array,
  doc: Y.Doc,
  awareness: awarenessProtocol.Awareness,
): DecodedCollaborationFrameResult {
  const decoder = decoding.createDecoder(frame);
  const msgType = decoding.readVarUint(decoder);

  if (msgType === COLLAB_MSG_SYNC) {
    const subDecoder = decoding.clone(decoder);
    const syncMessageType = decoding.readVarUint(subDecoder);
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, COLLAB_MSG_SYNC);
    syncProtocol.readSyncMessage(decoder, encoder, doc, 'remote');
    const replyFrame = encoding.length(encoder) > 1 ? encoding.toUint8Array(encoder) : null;
    return {
      Kind: 'sync',
      SyncMessageType: syncMessageType,
      ReplyFrame: replyFrame,
      DocHasContent: HasYDocStructuredContent(doc),
    };
  }

  if (msgType === COLLAB_MSG_AWARENESS) {
    const update = decoding.readVarUint8Array(decoder);
    awarenessProtocol.applyAwarenessUpdate(awareness, update, 'remote');
    return { Kind: 'awareness' };
  }

  if (msgType === COLLAB_MSG_CONTROL || msgType === COLLAB_MSG_PERMISSION_STATE) {
    const jsonStr = decoding.readVarString(decoder);
    const parsed = safeJsonParse<CollaborationControlFramePayload>(jsonStr);
    if (!parsed) {
      return { Kind: 'ignored' };
    }
    return { Kind: 'control', Payload: parsed };
  }

  return { Kind: 'ignored' };
}

/** Normalizes a control frame's `merge-conflict` payload into a strongly-typed event. */
export function ParseMergeConflictEvent(
  parsed: CollaborationControlFramePayload,
  fallbackArtifactId: string,
  localUserId?: string,
): CollaborationMergeConflictEvent {
  const rejectedCount =
    typeof parsed.rejectedHunksCount === 'number'
      ? parsed.rejectedHunksCount
      : typeof parsed.rejectedHunkCount === 'number'
        ? parsed.rejectedHunkCount
        : 0;
  return {
    ArtifactID:
      typeof parsed.artifactId === 'string' && parsed.artifactId.trim().length > 0
        ? parsed.artifactId
        : fallbackArtifactId,
    VersionID: typeof parsed.versionId === 'string' ? parsed.versionId : undefined,
    VersionNumber: typeof parsed.versionNumber === 'number' ? parsed.versionNumber : undefined,
    RejectedHunksCount: rejectedCount,
    Source: typeof parsed.source === 'string' ? parsed.source : undefined,
    RoomEpoch: typeof parsed.roomEpoch === 'string' ? parsed.roomEpoch : undefined,
    Timestamp:
      typeof parsed.timestamp === 'string' && parsed.timestamp.trim().length > 0
        ? parsed.timestamp
        : new Date().toISOString(),
    ActorUserID:
      typeof parsed.actorUserId === 'string' && parsed.actorUserId.trim().length > 0
        ? parsed.actorUserId.trim()
        : undefined,
    LocalUserID: localUserId,
  };
}

/** Derives a human-readable active block/range label from a structured agent location. */
export function DeriveActiveBlockIdFromAgentLocation(
  loc: CollaboratorAgentLocation | undefined,
): string | undefined {
  if (!loc) {
    return undefined;
  }
  if (loc.Domain === 'spreadsheet') {
    const sheet = loc.SheetID || loc.SheetName;
    if (sheet && loc.Range) {
      return `${sheet}:${loc.Range}`;
    }
    return loc.Range || sheet || undefined;
  }
  if (loc.Domain === 'slides') {
    if (loc.SlideID) {
      return loc.SlideID;
    }
    if (typeof loc.SlideNumber === 'number') {
      return `Slide ${loc.SlideNumber}`;
    }
  }
  if (loc.Domain === 'diagram') {
    if (loc.PageID && loc.ElementID) {
      return `${loc.PageID}:${loc.ElementID}`;
    }
    return loc.ElementID || loc.PageID || undefined;
  }
  if (loc.Domain === 'document') {
    return loc.BlockID || loc.SectionHeading || undefined;
  }
  if (loc.Domain === 'media') {
    return loc.VariantID || loc.IterationID || loc.LineID || loc.BeatID || undefined;
  }
  return loc.ElementID || loc.BlockID || undefined;
}

interface RawDiagramPreviewState {
  PageID?: unknown;
  SelectedIDs?: unknown;
  Cursor?: { X?: unknown; Y?: unknown };
  DragPreview?: unknown;
  ActiveTool?: unknown;
  TimestampMs?: unknown;
}

function sanitizeDiagramPreview(raw: unknown): CollaboratorDiagramPreview | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return undefined;
  }
  const rec = raw as RawDiagramPreviewState;
  const pageId = typeof rec.PageID === 'string' && rec.PageID.trim().length > 0 ? rec.PageID.trim() : undefined;
  const selectedIds = Array.isArray(rec.SelectedIDs)
    ? rec.SelectedIDs.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
    : undefined;
  const cursor =
    rec.Cursor &&
    typeof rec.Cursor === 'object' &&
    typeof rec.Cursor.X === 'number' &&
    Number.isFinite(rec.Cursor.X) &&
    typeof rec.Cursor.Y === 'number' &&
    Number.isFinite(rec.Cursor.Y)
      ? { X: rec.Cursor.X, Y: rec.Cursor.Y }
      : undefined;
  const dragPreview = Array.isArray(rec.DragPreview)
    ? rec.DragPreview.flatMap((entry) => {
        if (!entry || typeof entry !== 'object') return [];
        const item = entry as { ID?: unknown; Position?: { X?: unknown; Y?: unknown } };
        if (
          typeof item.ID === 'string' &&
          item.ID.trim().length > 0 &&
          item.Position &&
          typeof item.Position === 'object' &&
          typeof item.Position.X === 'number' &&
          Number.isFinite(item.Position.X) &&
          typeof item.Position.Y === 'number' &&
          Number.isFinite(item.Position.Y)
        ) {
          return [{ ID: item.ID, Position: { X: item.Position.X, Y: item.Position.Y } }];
        }
        return [];
      })
    : undefined;
  const activeTool = typeof rec.ActiveTool === 'string' && rec.ActiveTool.trim().length > 0 ? rec.ActiveTool.trim() : undefined;
  const timestampMs = typeof rec.TimestampMs === 'number' && Number.isFinite(rec.TimestampMs) ? rec.TimestampMs : undefined;
  const sanitized: CollaboratorDiagramPreview = {
    ...(pageId ? { PageID: pageId } : {}),
    ...(selectedIds && selectedIds.length > 0 ? { SelectedIDs: selectedIds } : {}),
    ...(cursor ? { Cursor: cursor } : {}),
    ...(dragPreview && dragPreview.length > 0 ? { DragPreview: dragPreview } : {}),
    ...(activeTool ? { ActiveTool: activeTool } : {}),
    ...(timestampMs !== undefined ? { TimestampMs: timestampMs } : {}),
  };
  return Object.keys(sanitized).length > 0 ? sanitized : undefined;
}

interface RawAwarenessState {
  agentPhase?: CollaboratorPresence['AgentPhase'];
  agentLocation?: CollaboratorAgentLocation;
  diagramPreview?: RawDiagramPreviewState | null;
  user?: {
    userId?: string | number;
    name?: string;
    email?: string;
    color?: string;
    activeBlockId?: string;
    canEdit?: boolean;
    isAgent?: boolean;
    role?: string;
    agentPresenceKey?: string;
    agentRunId?: string;
    agentName?: string;
    actingForUserId?: string;
    actingForUserName?: string;
    actingForUserEmail?: string;
    agentPhase?: CollaboratorPresence['AgentPhase'];
    toolName?: string;
    actionSummary?: string;
    agentLocation?: CollaboratorAgentLocation;
    timestampMs?: number;
  };
}

/** Extracts sanitized, strongly-typed {@link CollaboratorPresence} records from a Yjs Awareness map. */
export function ExtractCollaboratorsFromAwareness(
  awareness: awarenessProtocol.Awareness,
): CollaboratorPresence[] {
  const result: CollaboratorPresence[] = [];
  awareness.getStates().forEach((rawState, clientId) => {
    const state = rawState as RawAwarenessState;
    const u = state.user;
    if (u && typeof u.name === 'string') {
      const isAgent = u.isAgent === true;
      const agentLocation = state.agentLocation ?? u.agentLocation;
      const diagramPreview = sanitizeDiagramPreview(state.diagramPreview);
      const activeBlockId =
        typeof u.activeBlockId === 'string'
          ? u.activeBlockId
          : DeriveActiveBlockIdFromAgentLocation(agentLocation) ??
            diagramPreview?.SelectedIDs?.[0] ??
            diagramPreview?.PageID;
      result.push({
        ClientID: clientId,
        UserID: String(u.userId ?? clientId),
        Name: u.name,
        Email: typeof u.email === 'string' ? u.email : undefined,
        Color: SanitizeAwarenessColor(typeof u.color === 'string' ? u.color : undefined),
        ActiveBlockID: activeBlockId,
        CanEdit: u.canEdit !== false,
        IsAgent: isAgent,
        AgentPresenceKey:
          isAgent && typeof u.agentPresenceKey === 'string' ? u.agentPresenceKey : undefined,
        AgentRunID: isAgent && typeof u.agentRunId === 'string' ? u.agentRunId : undefined,
        AgentName: isAgent && typeof u.agentName === 'string' ? u.agentName : undefined,
        ActingForUserID:
          isAgent && typeof u.actingForUserId === 'string' ? u.actingForUserId : undefined,
        ActingForUserName:
          isAgent && typeof u.actingForUserName === 'string' ? u.actingForUserName : undefined,
        ActingForUserEmail:
          isAgent && typeof u.actingForUserEmail === 'string' ? u.actingForUserEmail : undefined,
        AgentPhase: isAgent ? (state.agentPhase ?? u.agentPhase) : undefined,
        ToolName: isAgent && typeof u.toolName === 'string' ? u.toolName : undefined,
        ActionSummary:
          isAgent && typeof u.actionSummary === 'string' ? u.actionSummary : undefined,
        AgentLocation: isAgent ? agentLocation : undefined,
        ...(diagramPreview ? { DiagramPreview: diagramPreview } : {}),
        TimestampMs: isAgent && typeof u.timestampMs === 'number' ? u.timestampMs : undefined,
      });
    }
  });
  return result;
}

/**
 * Applies the minimal common-prefix/common-suffix diff from `yText`'s current content to
 * `nextContent`. Returns `true` when `yText` was modified.
 */
export function ApplyMinimalTextDiffToYText(yText: Y.Text, nextContent: string): boolean {
  const current = yText.toString();
  if (current === nextContent) {
    return false;
  }

  let prefixLen = 0;
  const minLen = Math.min(current.length, nextContent.length);
  while (prefixLen < minLen && current[prefixLen] === nextContent[prefixLen]) {
    prefixLen++;
  }

  let oldSuffix = current.length;
  let newSuffix = nextContent.length;
  while (
    oldSuffix > prefixLen &&
    newSuffix > prefixLen &&
    current[oldSuffix - 1] === nextContent[newSuffix - 1]
  ) {
    oldSuffix--;
    newSuffix--;
  }

  const deleteLen = oldSuffix - prefixLen;
  const insertText = nextContent.slice(prefixLen, newSuffix);
  if (deleteLen > 0) {
    yText.delete(prefixLen, deleteLen);
  }
  if (insertText.length > 0) {
    yText.insert(prefixLen, insertText);
  }
  return true;
}

/** The marker survives concurrent deletes. DeckID identifies rooms seeded before the marker existed. */
export function HasStructuredSlideDeck(doc: Y.Doc): boolean {
  const meta = doc.getMap<string>('deckMeta');
  return meta.get('StructuredInitialized') === 'true' || meta.has('DeckID') || doc.getMap('slidesById').size > 0;
}

function validDeckTimestamp(value?: string): string | undefined {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value)
    && Number.isFinite(Date.parse(value)) ? value : undefined;
}

// An undated deck must have a stable compaction hash even when its legacy mirror is malformed.
const UNDATED_DECK_TIMESTAMP = '1970-01-01T00:00:00.000Z';

function readDeckTimestamp(doc: Y.Doc): string {
  const current = validDeckTimestamp(doc.getMap<string>('deckMeta').get('UpdatedAt'));
  if (current) return current;
  const legacy = safeJsonParse<Partial<SlideDeckSpec>>(doc.getText('content').toString());
  return validDeckTimestamp(legacy?.UpdatedAt) ?? UNDATED_DECK_TIMESTAMP;
}

/** Seed or migrate room metadata once, inside the caller's initialization transaction. */
export function InitializeSlideDeckMetadata(doc: Y.Doc, source?: Partial<SlideDeckSpec>): boolean {
  if (!source && !HasStructuredSlideDeck(doc)) return false;
  const meta = doc.getMap<string>('deckMeta');
  const timestamp = source ? validDeckTimestamp(source.UpdatedAt) ?? UNDATED_DECK_TIMESTAMP : readDeckTimestamp(doc);
  const setMarker = meta.get('StructuredInitialized') !== 'true';
  const setTime = meta.get('UpdatedAt') !== timestamp;
  if (setMarker) meta.set('StructuredInitialized', 'true');
  if (setTime) meta.set('UpdatedAt', timestamp);
  return setMarker || setTime;
}

/**
 * Populates `deckMeta`, `slidesById`, and `slideOrder` CRDT structures inside `doc` when
 * `rawContent` is a valid serialized `SlideDeckSpec` JSON document.
 */
export function PopulateSlideDeckCrdt(doc: Y.Doc, rawContent: string): void {
  const trimmed = (rawContent ?? '').trim();
  if (!trimmed.startsWith('{') || !trimmed.includes('"Slides"')) {
    return;
  }
  const parsed = safeJsonParse<Partial<SlideDeckSpec>>(trimmed);
  if (!parsed || !Array.isArray(parsed.Slides) || parsed.Slides.length === 0) {
    return;
  }
  const errors = SlideIdentityErrors(parsed.Slides);
  if (errors.length) throw new Error(errors.join('. '));
  const slides = parsed.Slides.map((slide, index) => ({
    ...slide, SlideID: slide.SlideID?.trim() || `slide-${index + 1}`,
    Regions: slide.Regions?.map((region, i) => ({
      ...region, RegionID: region.RegionID?.trim() || `region-${i + 1}`
    }))
  }));
  const deckMeta = doc.getMap<string>('deckMeta');
  const slidesById = doc.getMap<string>('slidesById');
  const slideOrder = doc.getArray<string>('slideOrder');

  InitializeSlideDeckMetadata(doc, parsed);
  deckMeta.set('DeckID', parsed.DeckID || 'deck-1');
  deckMeta.set('Title', parsed.Title || 'Presentation');
  deckMeta.set('Subtitle', parsed.Subtitle || '');
  deckMeta.set('AspectRatio', parsed.AspectRatio === '4:3' ? '4:3' : '16:9');
  if (parsed.Theme) {
    deckMeta.set('Theme', JSON.stringify(parsed.Theme));
  }
  if (parsed.Master) {
    deckMeta.set('Master', JSON.stringify(parsed.Master));
  }

  const nextIds: string[] = [];
  const nextIdSet = new Set<string>();
  for (const slide of slides) {
    if (slide && typeof slide.SlideID === 'string' && slide.SlideID.trim()) {
      const serialized = JSON.stringify(slide);
      if (slidesById.get(slide.SlideID) !== serialized) slidesById.set(slide.SlideID, serialized);
      nextIds.push(slide.SlideID);
      nextIdSet.add(slide.SlideID);
    }
  }
  const staleSlideIds: string[] = [];
  slidesById.forEach((_raw, slideId) => {
    if (!nextIdSet.has(slideId)) {
      staleSlideIds.push(slideId);
    }
  });
  for (const staleId of staleSlideIds) {
    slidesById.delete(staleId);
  }
  const currentOrder = slideOrder.toArray();
  const sameOrder =
    currentOrder.length === nextIds.length &&
    currentOrder.every((id, idx) => id === nextIds[idx]);
  if (!sameOrder) {
    slideOrder.delete(0, slideOrder.length);
    slideOrder.insert(0, nextIds);
  }
}

const EMPTY_DECK_SLIDE_ID = 'blank-after-delete';

function emptyDeckSlide(): SlideSpec {
  return {
    SlideID: EMPTY_DECK_SLIDE_ID, SlideNumber: 1, Layout: 'Blank', Title: '', SpeakerNotes: '',
    Regions: GetDefaultSlideDeckEngine().BuildRegionsForLayout('Blank'),
  };
}

/** Reconstructs canonical `SlideDeckSpec` JSON from `doc`'s `slideOrder`/`slidesById`/`deckMeta` CRDTs. */
export function ReconstructSlideDeckJsonFromCrdt(doc: Y.Doc): string | null {
  const slideOrder = doc.getArray<string>('slideOrder');
  const slidesById = doc.getMap<string>('slidesById');
  const deckMeta = doc.getMap<string>('deckMeta');
  if (!HasStructuredSlideDeck(doc)) return null;

  const orderedIds = slideOrder.toArray();
  const placedIds = new Set<string>();
  const slides: SlideSpec[] = [];

  for (const id of orderedIds) {
    const rawSlide = slidesById.get(id);
    if (rawSlide && !placedIds.has(id)) {
      const parsedSlide = safeJsonParse<SlideSpec>(rawSlide);
      if (parsedSlide) {
        slides.push({
          ...parsedSlide,
          SlideNumber: slides.length + 1,
        });
        placedIds.add(id);
      }
    }
  }

  slidesById.forEach((rawSlide, id) => {
    if (!placedIds.has(id)) {
      const parsedSlide = safeJsonParse<SlideSpec>(rawSlide);
      if (parsedSlide) {
        slides.push({
          ...parsedSlide,
          SlideNumber: slides.length + 1,
        });
        placedIds.add(id);
      }
    }
  });

  const errors = SlideIdentityErrors(slides);
  if (errors.length || slides.length !== slidesById.size) throw new Error(errors[0] ?? 'Invalid collaborative slide');
  // Project an empty room without writing during a read. All peers edit the same stable blank ID.
  if (!slides.length) slides.push(emptyDeckSlide());
  // Only a validated timestamp may come from a legacy mirror. Its slides and title can be stale.
  const theme = deckMeta.get('Theme');
  const master = deckMeta.get('Master');
  const merged: Partial<SlideDeckSpec> = {
    SchemaVersion: '1.0',
    DeckID: deckMeta.get('DeckID') || 'deck-1',
    Title: deckMeta.get('Title') || 'Presentation',
    Subtitle: deckMeta.get('Subtitle') || undefined,
    AspectRatio: deckMeta.get('AspectRatio') === '4:3' ? '4:3' : '16:9',
    Theme: theme ? JSON.parse(theme) as SlideDeckSpec['Theme'] : undefined,
    Master: master ? JSON.parse(master) as SlideDeckSpec['Master'] : undefined,
    Slides: slides,
    UpdatedAt: readDeckTimestamp(doc),
  };

  const json = JSON.stringify(merged, null, 2);
  if (slidesById.size) return json;
  // Sparse legacy metadata needs the same theme and master defaults as server compaction.
  return JSON.stringify(GetDefaultSlideDeckEngine().ParseDeckSpec(json), null, 2);
}

// The mirror is a projection, outside both the shared update stream and local undo history.
// A shared Y.Text replacement is not atomic across peers, even within a Yjs transaction.
const slideMirrors = new WeakMap<Y.Doc, Y.Text>();

/** Return a stable local text projection for consumers that still observe a Y.Text. */
export function SyncContentTextFromSlideCrdt(doc: Y.Doc): Y.Text {
  const reconstructed = ReconstructSlideDeckJsonFromCrdt(doc);
  if (!reconstructed) return doc.getText('content');
  let mirror = slideMirrors.get(doc);
  if (!mirror) {
    const local = new Y.Doc();
    mirror = local.getText('content');
    slideMirrors.set(doc, mirror);
    doc.once('destroy', () => local.destroy());
  }
  ApplyMinimalTextDiffToYText(mirror, reconstructed);
  return mirror;
}

function retainsProjectedBlank(doc: Y.Doc, proposal?: SlideDeckSpec): boolean {
  return !doc.getMap('slidesById').size && HasStructuredSlideDeck(doc) &&
    !!proposal?.Slides.some(s => s.SlideID === EMPTY_DECK_SLIDE_ID);
}

function prepareDeckForScopedWrite(doc: Y.Doc, fallback?: SlideDeckSpec, retainBlank = false): void {
  if (!HasStructuredSlideDeck(doc)) {
    if (fallback) PopulateSlideDeckCrdt(doc, GetDefaultSlideDeckEngine().SerializeDeckSpec(fallback));
    return;
  }
  InitializeSlideDeckMetadata(doc);
  // Only materialize the projected blank. Other slides in a stale fallback may have been deleted.
  if (retainBlank) {
    doc.getMap<string>('slidesById').set(EMPTY_DECK_SLIDE_ID, JSON.stringify(emptyDeckSlide()));
    const order = doc.getArray<string>('slideOrder');
    if (!order.toArray().includes(EMPTY_DECK_SLIDE_ID)) order.push([EMPTY_DECK_SLIDE_ID]);
  }
}

/** Surgically updates a single slide in `slidesById` and `slideOrder` inside a `'local'` Yjs transaction. */
export function UpdateSlideInYDoc(
  doc: Y.Doc,
  slide: SlideSpec,
  fullDeckFallback?: SlideDeckSpec,
  syncContentText = false,
): void {
  const existing = doc.getMap<string>('slidesById');
  const ids = HasStructuredSlideDeck(doc) ? [...existing.keys()] : fullDeckFallback?.Slides.map(item => item.SlideID) ?? [];
  const retainBlank = slide.SlideID !== EMPTY_DECK_SLIDE_ID && retainsProjectedBlank(doc, fullDeckFallback);
  if (retainBlank) ids.push(EMPTY_DECK_SLIDE_ID);
  const errors = SlideIdentityErrors([slide]);
  if (errors.length || !slide.SlideID?.trim() || ids.some(id => id !== slide.SlideID && NormalizeUuid(id) === NormalizeUuid(slide.SlideID))) {
    throw new Error(errors[0] ?? 'Invalid or duplicate SlideID');
  }
  doc.transact(() => {
    prepareDeckForScopedWrite(doc, fullDeckFallback, retainBlank);
    const slidesById = doc.getMap<string>('slidesById');
    const slideOrder = doc.getArray<string>('slideOrder');
    slidesById.set(slide.SlideID, JSON.stringify(slide));
    const existingOrder = slideOrder.toArray();
    if (!existingOrder.includes(slide.SlideID)) {
      slideOrder.push([slide.SlideID]);
    }
    if (syncContentText) {
      SyncContentTextFromSlideCrdt(doc);
    }
  }, 'local');
}

/** Reorders `slideOrder` in `doc` without overwriting individual slide entries in `slidesById`. */
export function ReorderSlidesInYDoc(
  doc: Y.Doc,
  orderedSlideIds: string[],
  fullDeckFallback?: SlideDeckSpec,
  syncContentText = false,
): void {
  const slideOrder = doc.getArray<string>('slideOrder');
  const existing = HasStructuredSlideDeck(doc) ? slideOrder.toArray() : fullDeckFallback?.Slides.map(s => s.SlideID) ?? [];
  const requested = new Set(orderedSlideIds);
  const nextOrder = [...orderedSlideIds, ...new Set(existing.filter(id => !requested.has(id)))];
  const errors = SlideIdentityErrors(nextOrder.map(SlideID => ({ SlideID })));
  if (errors.length || nextOrder.some(id => !NormalizeUuid(id))) {
    throw new Error(errors[0] ?? 'Invalid SlideID');
  }
  doc.transact(() => {
    prepareDeckForScopedWrite(doc, fullDeckFallback, requested.has(EMPTY_DECK_SLIDE_ID) && retainsProjectedBlank(doc, fullDeckFallback));
    slideOrder.delete(0, slideOrder.length);
    slideOrder.insert(0, nextOrder);
    if (syncContentText) {
      SyncContentTextFromSlideCrdt(doc);
    }
  }, 'local');
}

/** Deletes a slide by ID from `slidesById` and `slideOrder` inside `doc`. */
export function DeleteSlideFromYDoc(
  doc: Y.Doc,
  slideId: string,
  fullDeckFallback?: SlideDeckSpec,
  syncContentText = false,
): void {
  doc.transact(() => {
    prepareDeckForScopedWrite(doc, fullDeckFallback);
    const slidesById = doc.getMap<string>('slidesById');
    const slideOrder = doc.getArray<string>('slideOrder');
    slidesById.delete(slideId);
    // Tombstone only this ID so concurrent deletes cannot reinsert one another's order entries.
    const order = slideOrder.toArray();
    for (let i = order.length - 1; i >= 0; i--) {
      if (order[i] === slideId) slideOrder.delete(i, 1);
    }
    if (syncContentText) {
      SyncContentTextFromSlideCrdt(doc);
    }
  }, 'local');
}

/** Updates deck-level metadata in `deckMeta` without touching individual slides. */
export function UpdateDeckMetaInYDoc(
  doc: Y.Doc,
  deck: SlideDeckSpec,
  syncContentText = false,
): void {
  doc.transact(() => {
    prepareDeckForScopedWrite(doc, deck);
    const deckMeta = doc.getMap<string>('deckMeta');
    deckMeta.set('DeckID', deck.DeckID);
    deckMeta.set('Title', deck.Title);
    deckMeta.set('Subtitle', deck.Subtitle ?? '');
    deckMeta.set('AspectRatio', deck.AspectRatio);
    deckMeta.set('Theme', JSON.stringify(deck.Theme));
    deckMeta.set('Master', JSON.stringify(deck.Master));
    if (syncContentText) {
      SyncContentTextFromSlideCrdt(doc);
    }
  }, 'local');
}

/** Strip viewer results before inserting a workbook seed into Y.Text or a shared map. */
export function SanitizeSpreadsheetContent(rawContent: string): string {
  const book = readSharedWorkbook(rawContent);
  return book ? JSON.stringify(book, null, 2) : rawContent;
}

function readSharedWorkbook(raw: string): WorkbookSpec | null {
  if (!raw?.trimStart().startsWith('{') || !raw.includes('"Worksheets"')) return null;
  const parsed = safeJsonParse<Partial<WorkbookSpec>>(raw);
  if (!Array.isArray(parsed?.Worksheets) || !parsed.Worksheets.length) return null;
  const engine = GetDefaultSpreadsheetEngine();
  return engine.CloneWorkbookWithoutViewerScopedData(engine.NormalizeWorkbook(parsed));
}

/**
 * Populates `workbookMeta`, `sheetOrder`, `worksheetsById`, and `sheetCellsByCoord` CRDT
 * structures inside `doc` when `rawContent` is a valid serialized `WorkbookSpec` JSON document.
 */
export function PopulateSpreadsheetCrdt(doc: Y.Doc, rawContent: string): void {
  const parsed = readSharedWorkbook(rawContent);
  if (!parsed) return;
  populateWorkbookMaps(doc, parsed);
}

function populateWorkbookMaps(doc: Y.Doc, parsed: WorkbookSpec): void {
  const workbookMeta = doc.getMap<string>('workbookMeta');
  const sheetOrder = doc.getArray<string>('sheetOrder');
  const worksheetsById = doc.getMap<string>('worksheetsById');
  const sheetCellsByCoord = doc.getMap<string>('sheetCellsByCoord');

  workbookMeta.set('WorkbookID', parsed.WorkbookID || 'wb-1');
  workbookMeta.set('Title', parsed.Title || 'Workbook');
  workbookMeta.set('ActiveSheetID', parsed.ActiveSheetID || parsed.Worksheets[0].SheetID);
  workbookMeta.set('NamedRanges', JSON.stringify(parsed.NamedRanges ?? []));
  if (typeof parsed.CreatedAt === 'string' && parsed.CreatedAt.length > 0) {
    workbookMeta.set('CreatedAt', parsed.CreatedAt);
  }
  if (
    typeof parsed.PreferredObjectsPaneHeightPx === 'number' &&
    Number.isFinite(parsed.PreferredObjectsPaneHeightPx) &&
    parsed.PreferredObjectsPaneHeightPx > 0
  ) {
    workbookMeta.set('PreferredObjectsPaneHeightPx', String(Math.round(parsed.PreferredObjectsPaneHeightPx)));
  } else {
    workbookMeta.delete('PreferredObjectsPaneHeightPx');
  }

  const nextSheetIds: string[] = [];
  const activeCellKeys = new Set<string>();

  for (const ws of parsed.Worksheets) {
    if (!ws || typeof ws.SheetID !== 'string' || !ws.SheetID.trim()) {
      continue;
    }
    nextSheetIds.push(ws.SheetID);
    const wsWithoutCells: WorksheetSpec = {
      ...ws,
      LiveTables: ws.LiveTables.map(StripViewerExecutionStateFromLiveTable),
      Cells: {},
    };
    worksheetsById.set(ws.SheetID, JSON.stringify(wsWithoutCells));

    for (const cell of Object.values(ws.Cells ?? {})) {
      if (cell && cell.RowID && cell.ColumnID) {
        const coordKey = `${ws.SheetID}::${cell.RowID}::${cell.ColumnID}`;
        activeCellKeys.add(coordKey);
        sheetCellsByCoord.set(coordKey, JSON.stringify(cell));
      }
    }
  }

  const staleCellKeys: string[] = [];
  sheetCellsByCoord.forEach((_val, key) => {
    if (!activeCellKeys.has(key)) {
      staleCellKeys.push(key);
    }
  });
  for (const k of staleCellKeys) {
    sheetCellsByCoord.delete(k);
  }

  const staleSheetIds: string[] = [];
  worksheetsById.forEach((_val, id) => {
    if (!nextSheetIds.includes(id)) {
      staleSheetIds.push(id);
    }
  });
  for (const id of staleSheetIds) {
    worksheetsById.delete(id);
  }

  const currentOrder = sheetOrder.toArray();
  const sameOrder =
    currentOrder.length === nextSheetIds.length &&
    currentOrder.every((id, idx) => id === nextSheetIds[idx]);
  if (!sameOrder) {
    sheetOrder.delete(0, sheetOrder.length);
    sheetOrder.insert(0, nextSheetIds);
  }
}

/** Reconstructs canonical evaluated `WorkbookSpec` JSON from `doc`'s spreadsheet CRDT maps. */
export function ReconstructWorkbookJsonFromCrdt(
  doc: Y.Doc,
  spreadsheetEngine: SpreadsheetEngine = GetDefaultSpreadsheetEngine(),
): string | null {
  const wb = readWorkbookMaps(doc);
  if (!wb) return null;
  spreadsheetEngine.EvaluateWorkbook(wb);
  for (const ws of wb.Worksheets) {
    spreadsheetEngine.ReindexWorksheetAndResolveFormulas(ws);
  }
  spreadsheetEngine.EvaluateWorkbook(wb);
  return spreadsheetEngine.SerializeWorkbook(wb, { preserveTimestamps: true });
}

function readWorkbookMaps(doc: Y.Doc): WorkbookSpec | null {
  const workbookMeta = doc.getMap<string>('workbookMeta');
  const sheetOrder = doc.getArray<string>('sheetOrder');
  const worksheetsById = doc.getMap<string>('worksheetsById');
  const sheetCellsByCoord = doc.getMap<string>('sheetCellsByCoord');
  if (worksheetsById.size === 0) {
    return null;
  }

  const orderedIds = sheetOrder.toArray();
  const placedIds = new Set<string>();
  const worksheets: WorksheetSpec[] = [];

  const hydrateSheet = (rawSheet: string): WorksheetSpec | null => {
    const ws = safeJsonParse<WorksheetSpec>(rawSheet);
    if (!ws) {
      return null;
    }
    ws.Cells = ws.Cells ?? {};
    return ws;
  };

  for (const id of orderedIds) {
    const raw = worksheetsById.get(id);
    if (raw && !placedIds.has(id)) {
      const ws = hydrateSheet(raw);
      if (ws) {
        worksheets.push(ws);
        placedIds.add(id);
      }
    }
  }
  worksheetsById.forEach((raw, id) => {
    if (!placedIds.has(id)) {
      const ws = hydrateSheet(raw);
      if (ws) {
        worksheets.push(ws);
        placedIds.add(id);
      }
    }
  });

  if (worksheets.length === 0) {
    return null;
  }

  const sheetMap = new Map<string, WorksheetSpec>();
  const rowMapBySheet = new Map<string, Map<string, WorksheetSpec['Rows'][number]>>();
  const colMapBySheet = new Map<string, Map<string, WorksheetSpec['Columns'][number]>>();
  for (const ws of worksheets) {
    sheetMap.set(ws.SheetID, ws);
    const rMap = new Map<string, WorksheetSpec['Rows'][number]>();
    for (const r of ws.Rows) {
      rMap.set(r.RowID, r);
    }
    rowMapBySheet.set(ws.SheetID, rMap);
    const cMap = new Map<string, WorksheetSpec['Columns'][number]>();
    for (const c of ws.Columns) {
      cMap.set(c.ColumnID, c);
    }
    colMapBySheet.set(ws.SheetID, cMap);
  }

  sheetCellsByCoord.forEach((rawCell, coordKey) => {
    const sep1 = coordKey.indexOf('::');
    if (sep1 < 0) return;
    const sheetId = coordKey.slice(0, sep1);
    const ws = sheetMap.get(sheetId);
    if (!ws) return;
    const cell = safeJsonParse<SpreadsheetCellSpec>(rawCell);
    if (!cell) {
      return;
    }
    const row = rowMapBySheet.get(sheetId)?.get(cell.RowID);
    const col = colMapBySheet.get(sheetId)?.get(cell.ColumnID);
    if (!row || !col) {
      return;
    }
    const addr = `${col.Letter}${row.Index}`;
    cell.Address = addr;
    ws.Cells[addr] = cell;
  });

  let namedRanges: SpreadsheetNamedRangeSpec[] = [];
  const rawNamedRanges = workbookMeta.get('NamedRanges');
  if (rawNamedRanges) {
    namedRanges = safeJsonParse<SpreadsheetNamedRangeSpec[]>(rawNamedRanges) ?? [];
  }

  const rawPrefPaneHeight = workbookMeta.get('PreferredObjectsPaneHeightPx');
  const parsedPrefPaneHeight = rawPrefPaneHeight ? Number(rawPrefPaneHeight) : NaN;

  const nowIso = new Date().toISOString();
  const preservedCreatedAt = workbookMeta.get('CreatedAt') || nowIso;
  const wb: WorkbookSpec = {
    WorkbookID: workbookMeta.get('WorkbookID') || 'wb-1',
    Title: workbookMeta.get('Title') || 'Workbook',
    ActiveSheetID: workbookMeta.get('ActiveSheetID') || worksheets[0].SheetID,
    Worksheets: worksheets,
    NamedRanges: namedRanges,
    ...(Number.isFinite(parsedPrefPaneHeight) && parsedPrefPaneHeight > 0
      ? { PreferredObjectsPaneHeightPx: Math.round(parsedPrefPaneHeight) }
      : {}),
    CreatedAt: preservedCreatedAt,
    UpdatedAt: nowIso,
  };

  return wb;
}

/** Synchronizes `Y.Text('content')` from the reconstructed spreadsheet CRDT JSON. */
export function SyncContentTextFromSpreadsheetCrdt(
  doc: Y.Doc,
  spreadsheetEngine: SpreadsheetEngine = GetDefaultSpreadsheetEngine(),
): void {
  const reconstructed = ReconstructWorkbookJsonFromCrdt(doc, spreadsheetEngine);
  if (!reconstructed) {
    return;
  }
  const contentText = doc.getText('content');
  const current = contentText.toString();
  if (current !== reconstructed) {
    if (current.length > 0) {
      contentText.delete(0, current.length);
    }
    contentText.insert(0, reconstructed);
  }
}

/** Surgically updates a single cell in `sheetCellsByCoord` inside a `'local'` Yjs transaction. */
export function UpdateSpreadsheetCellInYDoc(
  doc: Y.Doc,
  sheetId: string,
  cell: SpreadsheetCellSpec,
  fullWorkbookFallback?: WorkbookSpec,
  syncContentText = false,
): void {
  BatchUpdateSpreadsheetCellsInYDoc(doc, sheetId, [cell], [], fullWorkbookFallback, syncContentText);
}

/** Deletes a single cell from `sheetCellsByCoord` inside a `'local'` Yjs transaction. */
export function DeleteSpreadsheetCellInYDoc(
  doc: Y.Doc,
  sheetId: string,
  rowId: string,
  colId: string,
  fullWorkbookFallback?: WorkbookSpec,
  syncContentText = false,
): void {
  doc.transact(() => {
    if (doc.getMap<string>('worksheetsById').size === 0 && fullWorkbookFallback) {
      populateWorkbookMaps(doc, GetDefaultSpreadsheetEngine().CloneWorkbookWithoutViewerScopedData(fullWorkbookFallback));
    }
    const sheetCellsByCoord = doc.getMap<string>('sheetCellsByCoord');
    sheetCellsByCoord.delete(`${sheetId}::${rowId}::${colId}`);
    if (syncContentText) {
      SyncContentTextFromSpreadsheetCrdt(doc);
    }
  }, 'local');
}

/** Applies a batch of cell updates and deletions inside one atomic `'local'` Yjs transaction. */
export function BatchUpdateSpreadsheetCellsInYDoc(
  doc: Y.Doc,
  sheetId: string,
  updates: ReadonlyArray<SpreadsheetCellSpec>,
  deletes: ReadonlyArray<{ rowId: string; colId: string }> = [],
  fullWorkbookFallback?: WorkbookSpec,
  syncContentText = false,
): void {
  if (updates.length === 0 && deletes.length === 0) {
    return;
  }
  doc.transact(() => {
    if (doc.getMap<string>('worksheetsById').size === 0 && fullWorkbookFallback) {
      populateWorkbookMaps(doc, GetDefaultSpreadsheetEngine().CloneWorkbookWithoutViewerScopedData(fullWorkbookFallback));
    }
    const sheetCellsByCoord = doc.getMap<string>('sheetCellsByCoord');
    const source = fullWorkbookFallback ?? readWorkbookMaps(doc);
    if (source && updates.length) {
      const projected = GetDefaultSpreadsheetEngine().SanitizeCellsForCollaborativeSync(
        source, sheetId, updates, Boolean(fullWorkbookFallback),
      );
      for (const cell of updates) {
        const key = `${sheetId}::${cell.RowID}::${cell.ColumnID}`;
        const safe = projected[cell.Address];
        if (!safe) {
          sheetCellsByCoord.delete(key);
          continue;
        }
        const json = JSON.stringify(safe);
        if (sheetCellsByCoord.get(key) !== json) sheetCellsByCoord.set(key, json);
      }
    }
    for (const del of deletes) {
      sheetCellsByCoord.delete(`${sheetId}::${del.rowId}::${del.colId}`);
    }
    if (syncContentText) {
      SyncContentTextFromSpreadsheetCrdt(doc);
    }
  }, 'local');
}

/** Updates worksheet structural metadata in `worksheetsById` without touching cell entries. */
export function UpdateWorksheetStructureInYDoc(
  doc: Y.Doc,
  sheet: WorksheetSpec,
  fullWorkbookFallback?: WorkbookSpec,
  syncContentText = false,
): void {
  doc.transact(() => {
    if (doc.getMap<string>('worksheetsById').size === 0 && fullWorkbookFallback) {
      populateWorkbookMaps(doc, GetDefaultSpreadsheetEngine().CloneWorkbookWithoutViewerScopedData(fullWorkbookFallback));
    }
    const worksheetsById = doc.getMap<string>('worksheetsById');
    const sheetOrder = doc.getArray<string>('sheetOrder');
    const wsWithoutCells: WorksheetSpec = {
      ...sheet,
      LiveTables: sheet.LiveTables.map(StripViewerExecutionStateFromLiveTable),
      Cells: {},
    };
    worksheetsById.set(sheet.SheetID, JSON.stringify(wsWithoutCells));
    const existingOrder = sheetOrder.toArray();
    if (!existingOrder.includes(sheet.SheetID)) {
      sheetOrder.push([sheet.SheetID]);
    }
    if (syncContentText) {
      SyncContentTextFromSpreadsheetCrdt(doc);
    }
  }, 'local');
}

/** Updates workbook-level metadata in `workbookMeta` and `sheetOrder`. */
export function UpdateWorkbookMetadataInYDoc(
  doc: Y.Doc,
  workbook: WorkbookSpec,
  syncContentText = false,
): void {
  doc.transact(() => {
    populateWorkbookMaps(doc, GetDefaultSpreadsheetEngine().CloneWorkbookWithoutViewerScopedData(workbook));
    if (syncContentText) {
      SyncContentTextFromSpreadsheetCrdt(doc);
    }
  }, 'local');
}

/** Reads the current effective document string from `doc` (reconstructing Diagram/Media/Slides/Sheets CRDTs when present). */
export function ReadEffectiveContentFromYDoc(
  doc: Y.Doc,
  seededInDoc: boolean,
  seedFallback = '',
  spreadsheetEngine: SpreadsheetEngine = GetDefaultSpreadsheetEngine(),
): string {
  if (HasDiagramCrdtContent(doc)) {
    const reconstructedDiagram = ReconstructDiagramJsonFromCrdt(doc);
    if (reconstructedDiagram) {
      return reconstructedDiagram;
    }
  }
  if (HasStructuredDiagram(doc)) {
    const reconstructedErdLiveDiagram = ReconstructErdLiveDiagramJsonFromCrdt(doc);
    if (reconstructedErdLiveDiagram) {
      return reconstructedErdLiveDiagram;
    }
  }
  const media = SerializeMediaProjectFromYDoc(doc);
  if (media) return media;
  const deck = ReconstructSlideDeckJsonFromCrdt(doc);
  if (deck) return deck;
  const worksheetsById = doc.getMap<string>('worksheetsById');
  if (worksheetsById.size > 0) {
    const reconstructed = ReconstructWorkbookJsonFromCrdt(doc, spreadsheetEngine);
    if (reconstructed) {
      return reconstructed;
    }
  }
  const yText = doc.getText('content').toString();
  if (yText.length === 0 && !seededInDoc && seedFallback.length > 0) {
    return seedFallback;
  }
  return yText;
}

/** Hydrates a fresh `Y.Doc` from a `'room-reset'` binary base64 Yjs update or serialized payload. */
export function HydrateYDocFromRoomResetPayload(
  doc: Y.Doc,
  payload: string,
  roomKind?: CollaborationRoomKind,
): boolean {
  const binaryBytes = DecodeBase64ToUint8Array(payload);
  let appliedBinary = false;
  if (binaryBytes && binaryBytes.byteLength > 0) {
    try {
      Y.applyUpdate(doc, binaryBytes, 'remote');
      appliedBinary =
        roomKind === 'diagram'
          ? HasDiagramCrdtContent(doc) && doc.getText('content').length === 0
          : HasYDocStructuredContent(doc);
    } catch {
      appliedBinary = false;
    }
  }
  if (!appliedBinary && payload.length > 0) {
    if (roomKind === 'diagram') {
      PopulateDiagramCrdt(doc, payload, { Origin: 'remote' });
    } else if (roomKind === 'text') {
      doc.transact(() => {
        doc.getText('content').insert(0, payload);
      }, 'remote');
    } else if (roomKind === 'deck') {
      doc.transact(() => {
        PopulateSlideDeckCrdt(doc, payload);
        doc.getText('content').insert(0, payload);
      }, 'remote');
    } else if (roomKind === 'workbook') {
      doc.transact(() => {
        doc.getText('content').insert(0, payload);
        PopulateSpreadsheetCrdt(doc, payload);
      }, 'remote');
    } else if (IsDiagramJsonPayload(payload)) {
      PopulateDiagramCrdt(doc, payload, { Origin: 'remote' });
    } else {
      doc.transact(() => {
        if (WriteMediaProjectToYDoc(doc, payload, { Transact: false })) {
          return;
        }
        PopulateSlideDeckCrdt(doc, payload);
        doc.getText('content').insert(0, payload);
        PopulateSpreadsheetCrdt(doc, payload);
      }, 'remote');
    }
  }
  return roomKind === 'diagram' ? HasDiagramCrdtContent(doc) : HasYDocStructuredContent(doc);
}

/** Reads all raw serialized suggestion entries from `Y.Map('suggestions')`. */
export function ReadSharedSuggestionsFromYDoc(doc: Y.Doc): Map<string, string> {
  const map = new Map<string, string>();
  const shared = doc.getMap<string>('suggestions');
  shared.forEach((value, key) => {
    if (typeof value === 'string') {
      map.set(key, value);
    }
  });
  return map;
}

/** Writes one raw serialized suggestion entry into `Y.Map('suggestions')`. */
export function WriteSharedSuggestionToYDoc(doc: Y.Doc, id: string, serializedJson: string): void {
  doc.transact(() => {
    doc.getMap<string>('suggestions').set(id, serializedJson);
  }, 'local');
}

/** Deletes one suggestion entry from `Y.Map('suggestions')`. */
export function DeleteSharedSuggestionFromYDoc(doc: Y.Doc, id: string): void {
  doc.transact(() => {
    doc.getMap<string>('suggestions').delete(id);
  }, 'local');
}

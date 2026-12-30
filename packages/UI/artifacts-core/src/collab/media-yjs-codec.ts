/**
 * Pure L0 Yjs CRDT codec for unified `MediaProjectSpec` documents (`image | video | audio`).
 *
 * Uses keyed `Y.Map`s with stable IDs and per-line `Y.Text` inside `narrationLinesById`:
 * - `mediaMeta` (`Y.Map<string>`)
 * - `beatsById` (`Y.Map<string>`)
 * - `narrationLinesById` (`Y.Map<Y.Text>`)
 * - `lineMetaById` (`Y.Map<string>`)
 * - `speakersById` (`Y.Map<string>`)
 * - `audioTracksById` (`Y.Map<string>`)
 * - `iterationsById` (`Y.Map<string>`)
 * - `variantsById` (`Y.Map<string>`)
 * - `sourcesById` (`Y.Map<string>`)
 * - `dataBindingsById` (`Y.Map<string>`)
 * - `suggestions` (`Y.Map<string>`)
 *
 * Strictly enforces the 512 KiB state ceiling (`MEDIA_YJS_MAX_BYTES = 524288`) and zero
 * binary/base64/HTML/word-timing payloads.
 */

import * as Y from 'yjs';
import {
  MEDIA_DEFAULT_AUDIO_MAX_DURATION_SECONDS,
  MEDIA_DEFAULT_TARGET_LOUDNESS_LUFS,
  MEDIA_PROJECT_MAX_SERIALIZED_BYTES,
  MEDIA_PROJECT_SPEC_VERSION,
  MEDIA_TICKS_PER_SECOND,
  type AudioProductionBrief,
  type AudioProductionSpec,
  type ImageCreativeBrief,
  type ImageIterationSpec,
  type ImageProductionSpec,
  type ImageRegionAnnotation,
  type ImageVariantSpec,
  type MediaAudioTrackSpec,
  type MediaBeatSpec,
  type MediaDataBindingRef,
  type MediaDataSnapshotRef,
  type MediaKind,
  type MediaNarrationLineMeta,
  type MediaProjectSpec,
  type MediaRenditionRef,
  type MediaSlottedBeatModuleSpec,
  type MediaSourceRef,
  type MediaSpeakerSpec,
  type MediaTTSSettings,
  type VideoImportedTimingSnapshot,
  type VideoProductionBrief,
  type VideoProductionSpec,
} from '../media/media-project-spec.js';
import { ComputeAudioEffectiveDurationTicks, ComputeMediaMasterTimeline } from '../media/media-timeline.js';
import {
  ContainsProhibitedMediaDataUri,
  ContainsProhibitedRawBase64Blob,
  ContainsProhibitedRawHtmlBlob,
  MeasureUtf8ByteLength,
  ScanValueForProhibitedMediaContent,
  ValidateMediaProjectSpec,
} from '../media/media-validator.js';

/** Maximum allowed Yjs encoded state byte length for a Media collaboration room (512 KiB). */
export const MEDIA_YJS_MAX_BYTES = 524_288; // 512 KiB hard ceiling enforcing binary-free Media CRDT state (D6)

/** Maximum allowed character length for a `Y.Map('suggestions')` key and its matching `SuggestionID`. */
export const MAX_MEDIA_SUGGESTION_ID_LENGTH = 128; // Bounded SuggestionID ceiling (UUID is 36 chars; prevents map-key budget exhaustion)

const MAX_ERROR_KEY_PREVIEW_CHARS = 80; // Truncates oversized map keys in validation errors so rejected blobs never echo into logs or WS frames
const ERROR_KEY_PREFIX_CHARS = 64; // Prefix length retained before length/hash fingerprint when truncating oversized keys

/** Canonical root `Y.Map` names owned by the Media CRDT codec. */
export const MEDIA_YJS_MAP_NAMES = {
  MediaMeta: 'mediaMeta',
  BeatsById: 'beatsById',
  NarrationLinesById: 'narrationLinesById',
  LineMetaById: 'lineMetaById',
  SpeakersById: 'speakersById',
  AudioTracksById: 'audioTracksById',
  IterationsById: 'iterationsById',
  VariantsById: 'variantsById',
  SourcesById: 'sourcesById',
  DataBindingsById: 'dataBindingsById',
  Suggestions: 'suggestions',
} as const;

const MEDIA_STRING_MAP_NAMES: ReadonlyArray<string> = [
  MEDIA_YJS_MAP_NAMES.MediaMeta,
  MEDIA_YJS_MAP_NAMES.BeatsById,
  MEDIA_YJS_MAP_NAMES.LineMetaById,
  MEDIA_YJS_MAP_NAMES.SpeakersById,
  MEDIA_YJS_MAP_NAMES.AudioTracksById,
  MEDIA_YJS_MAP_NAMES.IterationsById,
  MEDIA_YJS_MAP_NAMES.VariantsById,
  MEDIA_YJS_MAP_NAMES.SourcesById,
  MEDIA_YJS_MAP_NAMES.DataBindingsById,
];

const REGION_ANNOTATION_PREFIX = 'regionAnnotation::';
const RENDITION_PREFIX = 'rendition::';
const SLOTTED_MODULE_PREFIX = 'slottedModule::';

/** Options controlling {@link ValidateMediaYDocState}. */
export interface ValidateMediaYDocOptions {
  /**
   * When `true`, allows a `Y.Doc` that has no `MediaProjectSpec` maps yet (e.g. a newly opened
   * empty-Content Media room) while still enforcing the 512 KiB Yjs state cap, root-type allowlist,
   * and zero binary/base64/HTML/word-timing invariants across `meta` and `suggestions`.
   */
  AllowEmptySpec?: boolean;
}

/** Normalized suggestion candidate supplied to {@link FilterMediaSuggestionsForYDoc}. */
export interface MediaSuggestionEntry {
  SuggestionID: string;
  SerializedJson: string;
}

/** Single suggestion rejected during Media probe validation. */
export interface RejectedMediaSuggestion {
  SuggestionID: string;
  Reason: string;
}

/** Options controlling {@link FilterMediaSuggestionsForYDoc}. */
export interface FilterMediaSuggestionsOptions {
  /** When `true`, existing suggestion keys omitted from `entries` are deleted on the probe before validating. */
  Replace?: boolean;
  /** Optional byte headroom reserved below `MEDIA_YJS_MAX_BYTES` (e.g. for subsequent server `meta` writes). */
  ReservedHeadroomBytes?: number;
}

/** Outcome returned by {@link FilterMediaSuggestionsForYDoc}. */
export interface FilterMediaSuggestionsResult {
  AcceptedEntries: MediaSuggestionEntry[];
  DeleteKeys: string[];
  RejectedSuggestions: RejectedMediaSuggestion[];
  Validation: MediaYDocValidationResult;
}

/** Validation report returned by {@link ValidateMediaYDocState}. */
export interface MediaYDocValidationResult {
  Valid: boolean;
  Errors: string[];
  StateByteLength: number;
  SpecByteLength: number;
}

/** Detailed outcome returned by {@link WriteMediaProjectToYDocDetailed}. */
export interface MediaYDocWriteResult {
  Written: boolean;
  Errors: string[];
  StateByteLength: number;
  SpecByteLength: number;
  /** Reconstructed `MediaProjectSpec` read back after writing when produced by {@link ValidateMediaProjectYjsRoundTrip}. */
  RoundTrippedSpec?: MediaProjectSpec | null;
}

/** Options controlling how {@link WriteMediaProjectToYDoc} mutates a `Y.Doc`. */
export interface WriteMediaYDocOptions {
  /** Yjs transaction origin label (defaults to `'local'`). */
  Origin?: string;
  /** Whether to wrap mutations in `doc.transact(...)` (set `false` when already inside a transaction). */
  Transact?: boolean;
  /**
   * When `true` (used by authoritative restores), replaces every `narrationLinesById` entry with
   * a fresh `Y.Text` instance rather than diffing into the existing `Y.Text`. Because `Y.Map`
   * resolves concurrent key replacements by LWW rather than concatenating character inserts,
   * partitioned nodes restoring the same version converge cleanly with zero text duplication
   * for both identical and diverged prior states across repeated restores.
   */
  ReplaceNarrationTextObjects?: boolean;
}

function safeParseJson<T>(raw: string | undefined): T | null {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return null;
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function sortJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortJsonValue);
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const sorted: Record<string, unknown> = {};
    for (const [k, v] of entries) {
      sorted[k] = sortJsonValue(v);
    }
    return sorted;
  }
  return value;
}

/** Returns deterministic canonical JSON (sorted object keys, undefined fields omitted) for a Media spec. */
export function CanonicalMediaProjectJson(spec: MediaProjectSpec): string {
  return JSON.stringify(sortJsonValue(spec));
}

/** Parses and validates raw JSON content as a {@link MediaProjectSpec}, returning `null` if invalid. */
export function ParseMediaProjectContent(content: string | null | undefined): MediaProjectSpec | null {
  if (typeof content !== 'string' || !content.trimStart().startsWith('{')) {
    return null;
  }
  const parsed = safeParseJson<unknown>(content);
  if (!parsed) {
    return null;
  }
  const validation = ValidateMediaProjectSpec(parsed);
  return validation.Valid ? (parsed as MediaProjectSpec) : null;
}

/** Returns `true` when both strings parse to structurally identical valid `MediaProjectSpec` documents. */
export function AreMediaProjectContentsEqual(left: string, right: string): boolean {
  const first = ParseMediaProjectContent(left);
  const second = ParseMediaProjectContent(right);
  return first !== null && second !== null && CanonicalMediaProjectJson(first) === CanonicalMediaProjectJson(second);
}

/** Returns `true` when `doc` carries any structured Media CRDT root map content. */
export function HasStructuredMediaProject(doc: Y.Doc): boolean {
  for (const name of MEDIA_STRING_MAP_NAMES) {
    if (doc.getMap(name).size > 0) {
      return true;
    }
  }
  return doc.getMap(MEDIA_YJS_MAP_NAMES.NarrationLinesById).size > 0;
}

function applyTextDiff(yText: Y.Text, nextContent: string): void {
  const current = yText.toString();
  if (current === nextContent) {
    return;
  }
  const isHighSurrogate = (code: number): boolean => code >= 0xd800 && code <= 0xdbff;
  const isLowSurrogate = (code: number): boolean => code >= 0xdc00 && code <= 0xdfff;

  let prefixLen = 0;
  const minLen = Math.min(current.length, nextContent.length);
  while (prefixLen < minLen && current.charCodeAt(prefixLen) === nextContent.charCodeAt(prefixLen)) {
    prefixLen++;
  }
  // Never split a UTF-16 surrogate pair (e.g., emoji) at the prefix boundary.
  if (prefixLen > 0 && isHighSurrogate(current.charCodeAt(prefixLen - 1))) {
    prefixLen--;
  }

  let oldSuffix = current.length;
  let newSuffix = nextContent.length;
  while (
    oldSuffix > prefixLen &&
    newSuffix > prefixLen &&
    current.charCodeAt(oldSuffix - 1) === nextContent.charCodeAt(newSuffix - 1)
  ) {
    oldSuffix--;
    newSuffix--;
  }
  // Never split a UTF-16 surrogate pair at the suffix boundary.
  while (
    oldSuffix < current.length &&
    newSuffix < nextContent.length &&
    isLowSurrogate(current.charCodeAt(oldSuffix))
  ) {
    oldSuffix++;
    newSuffix++;
  }
  const deleteLen = oldSuffix - prefixLen;
  const insertText = nextContent.slice(prefixLen, newSuffix);
  if (deleteLen > 0) {
    yText.delete(prefixLen, deleteLen);
  }
  if (insertText.length > 0) {
    yText.insert(prefixLen, insertText);
  }
}

function syncStringJsonMap<T>(yMap: Y.Map<string>, entries: Record<string, T>): void {
  const nextKeys = new Set<string>(Object.keys(entries));
  for (const existingKey of Array.from(yMap.keys())) {
    if (!nextKeys.has(existingKey)) {
      yMap.delete(existingKey);
    }
  }
  const sortedKeys = Object.keys(entries).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  for (const key of sortedKeys) {
    const serialized = JSON.stringify(sortJsonValue(entries[key]));
    if (yMap.get(key) !== serialized) {
      yMap.set(key, serialized);
    }
  }
}

function syncPrefixedMetaRecords<T>(
  meta: Y.Map<string>,
  prefix: string,
  records: Record<string, T> | undefined,
): void {
  const nextKeys = new Set<string>(
    records ? Object.keys(records).map((id) => `${prefix}${id}`) : [],
  );
  for (const existingKey of Array.from(meta.keys())) {
    if (existingKey.startsWith(prefix) && !nextKeys.has(existingKey)) {
      meta.delete(existingKey);
    }
  }
  if (!records) {
    return;
  }
  const sortedIds = Object.keys(records).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  for (const id of sortedIds) {
    const metaKey = `${prefix}${id}`;
    const serialized = JSON.stringify(sortJsonValue(records[id]));
    if (meta.get(metaKey) !== serialized) {
      meta.set(metaKey, serialized);
    }
  }
}

function hasNonStringLiveYTextItems(yText: Y.Text): boolean {
  for (let item = yText._start; item !== null; item = item.right) {
    if (!item.deleted && !(item.content instanceof Y.ContentString)) {
      return true;
    }
  }
  return false;
}

function syncNarrationLinesMap(
  yLines: Y.Map<Y.Text>,
  linesById: Record<string, string>,
  replaceTextObjects: boolean = false,
): void {
  const nextKeys = new Set<string>(Object.keys(linesById));
  for (const existingKey of Array.from(yLines.keys())) {
    if (!nextKeys.has(existingKey)) {
      yLines.delete(existingKey);
    }
  }
  const sortedLineIds = Object.keys(linesById).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  for (const lineId of sortedLineIds) {
    const text = linesById[lineId];
    const existing = yLines.get(lineId);
    if (
      !replaceTextObjects &&
      existing instanceof Y.Text &&
      !(existing instanceof Y.XmlText) &&
      !hasNonStringLiveYTextItems(existing)
    ) {
      for (const attrKey of Object.keys(existing.getAttributes())) {
        existing.removeAttribute(attrKey);
      }
      applyTextDiff(existing, text);
    } else {
      const yText = new Y.Text();
      if (text.length > 0) {
        yText.insert(0, text);
      }
      yLines.set(lineId, yText);
    }
  }
}

function setOrDeleteMeta(meta: Y.Map<string>, key: string, value: string | undefined): void {
  if (value === undefined) {
    if (meta.has(key)) {
      meta.delete(key);
    }
    return;
  }
  if (meta.get(key) !== value) {
    meta.set(key, value);
  }
}

function setOrDeleteMetaJson(meta: Y.Map<string>, key: string, value: unknown): void {
  if (value === undefined) {
    setOrDeleteMeta(meta, key, undefined);
    return;
  }
  setOrDeleteMeta(meta, key, JSON.stringify(sortJsonValue(value)));
}

function writeKindSpecificPayload(
  doc: Y.Doc,
  meta: Y.Map<string>,
  spec: MediaProjectSpec,
  replaceNarrationTextObjects: boolean,
): void {
  const beatsMap = doc.getMap<string>(MEDIA_YJS_MAP_NAMES.BeatsById);
  const linesMap = doc.getMap<Y.Text>(MEDIA_YJS_MAP_NAMES.NarrationLinesById);
  const lineMetaMap = doc.getMap<string>(MEDIA_YJS_MAP_NAMES.LineMetaById);
  const speakersMap = doc.getMap<string>(MEDIA_YJS_MAP_NAMES.SpeakersById);
  const tracksMap = doc.getMap<string>(MEDIA_YJS_MAP_NAMES.AudioTracksById);
  const iterationsMap = doc.getMap<string>(MEDIA_YJS_MAP_NAMES.IterationsById);
  const variantsMap = doc.getMap<string>(MEDIA_YJS_MAP_NAMES.VariantsById);

  if (spec.MediaKind === 'image') {
    setOrDeleteMetaJson(meta, 'ImageBrief', spec.Image.CreativeBrief);
    syncPrefixedMetaRecords(meta, REGION_ANNOTATION_PREFIX, spec.Image.RegionAnnotations);
    syncStringJsonMap(iterationsMap, spec.Image.IterationsById);
    syncStringJsonMap(variantsMap, spec.Image.VariantsById);
    syncStringJsonMap(beatsMap, {});
    syncNarrationLinesMap(linesMap, {}, replaceNarrationTextObjects);
    syncStringJsonMap(lineMetaMap, {});
    syncStringJsonMap(speakersMap, {});
    syncStringJsonMap(tracksMap, {});
    clearAudioAndVideoMetaKeys(meta);
    return;
  }

  setOrDeleteMeta(meta, 'ImageBrief', undefined);
  syncPrefixedMetaRecords(meta, REGION_ANNOTATION_PREFIX, undefined);
  syncStringJsonMap(iterationsMap, {});
  syncStringJsonMap(variantsMap, {});

  if (spec.MediaKind === 'audio') {
    setOrDeleteMetaJson(meta, 'AudioBrief', spec.Audio.Brief);
    setOrDeleteMetaJson(meta, 'AudioNarrationSettings', spec.Audio.NarrationSettings);
    setOrDeleteMeta(meta, 'AudioTargetLoudnessLufs', String(spec.Audio.TargetLoudnessLufs));
    setOrDeleteMeta(meta, 'AudioMaxDurationSeconds', String(spec.Audio.MaxDurationSeconds));
    setOrDeleteMeta(meta, 'AudioOutputFormat', spec.Audio.OutputFormat);
    setOrDeleteMeta(
      meta,
      'AudioIncludeCaptions',
      spec.Audio.IncludeCaptions === undefined ? undefined : String(spec.Audio.IncludeCaptions),
    );
    setOrDeleteMeta(
      meta,
      'AudioIncludeWaveformPeaks',
      spec.Audio.IncludeWaveformPeaks === undefined ? undefined : String(spec.Audio.IncludeWaveformPeaks),
    );
    clearVideoMetaKeys(meta);
    syncStringJsonMap(beatsMap, spec.Audio.BeatsById);
    syncNarrationLinesMap(linesMap, spec.Audio.NarrationLinesById, replaceNarrationTextObjects);
    syncStringJsonMap(lineMetaMap, spec.Audio.LineMetaById);
    syncStringJsonMap(speakersMap, spec.Audio.SpeakersById);
    syncStringJsonMap(tracksMap, spec.Audio.AudioTracksById);
    return;
  }

  clearAudioMetaKeys(meta);
  setOrDeleteMeta(meta, 'VideoStatus', spec.Video.Status);
  setOrDeleteMetaJson(meta, 'VideoArchetype', spec.Video.Archetype);
  setOrDeleteMeta(meta, 'VideoCompanyID', spec.Video.CompanyID);
  setOrDeleteMetaJson(meta, 'VideoBrief', spec.Video.Brief);
  setOrDeleteMeta(meta, 'VideoCaptionsMode', spec.Video.CaptionsMode);
  setOrDeleteMeta(
    meta,
    'VideoNarrationEnabled',
    spec.Video.NarrationEnabled === undefined ? undefined : String(spec.Video.NarrationEnabled),
  );
  setOrDeleteMetaJson(meta, 'VideoNarrationSettings', spec.Video.NarrationSettings);
  setOrDeleteMetaJson(meta, 'VideoStateList', spec.Video.StateList);
  setOrDeleteMetaJson(meta, 'VideoStyle', spec.Video.Style);
  setOrDeleteMetaJson(meta, 'VideoAssetsMeta', spec.Video.AssetsMeta);
  setOrDeleteMetaJson(meta, 'VideoDataSnapshot', spec.Video.DataSnapshot);
  setOrDeleteMetaJson(meta, 'VideoRender', spec.Video.Render);
  setOrDeleteMetaJson(meta, 'VideoInteraction', spec.Video.Interaction);
  setOrDeleteMetaJson(meta, 'VideoDeliverables', spec.Video.Deliverables);
  setOrDeleteMetaJson(meta, 'VideoReview', spec.Video.Review);
  setOrDeleteMetaJson(meta, 'VideoOutputManifest', spec.Video.OutputManifest);
  setOrDeleteMetaJson(meta, 'VideoImportedTiming', spec.Video.ImportedTiming);
  syncPrefixedMetaRecords(meta, SLOTTED_MODULE_PREFIX, spec.Video.SlottedModulesById);
  syncStringJsonMap(beatsMap, spec.Video.BeatsById);
  syncNarrationLinesMap(linesMap, spec.Video.NarrationLinesById, replaceNarrationTextObjects);
  syncStringJsonMap(lineMetaMap, spec.Video.LineMetaById);
  syncStringJsonMap(speakersMap, spec.Video.SpeakersById);
  syncStringJsonMap(tracksMap, spec.Video.AudioTracksById);
}

function clearAudioMetaKeys(meta: Y.Map<string>): void {
  for (const key of [
    'AudioBrief',
    'AudioNarrationSettings',
    'AudioTargetLoudnessLufs',
    'AudioMaxDurationSeconds',
    'AudioOutputFormat',
    'AudioIncludeCaptions',
    'AudioIncludeWaveformPeaks',
  ]) {
    if (meta.has(key)) {
      meta.delete(key);
    }
  }
}

function clearVideoMetaKeys(meta: Y.Map<string>): void {
  for (const key of [
    'VideoStatus',
    'VideoArchetype',
    'VideoCompanyID',
    'VideoBrief',
    'VideoCaptionsMode',
    'VideoNarrationEnabled',
    'VideoNarrationSettings',
    'VideoStateList',
    'VideoStyle',
    'VideoAssetsMeta',
    'VideoDataSnapshot',
    'VideoRender',
    'VideoInteraction',
    'VideoDeliverables',
    'VideoReview',
    'VideoOutputManifest',
    'VideoImportedTiming',
  ]) {
    if (meta.has(key)) {
      meta.delete(key);
    }
  }
  syncPrefixedMetaRecords(meta, SLOTTED_MODULE_PREFIX, undefined);
}

function clearAudioAndVideoMetaKeys(meta: Y.Map<string>): void {
  clearAudioMetaKeys(meta);
  clearVideoMetaKeys(meta);
}

function clearLegacyContentRoot(doc: Y.Doc): void {
  const contentShared = doc.share.get('content');
  if (!contentShared || contentShared instanceof Y.Map || contentShared instanceof Y.Array) {
    return;
  }
  const legacyText = doc.getText('content');
  if (legacyText.length > 0) {
    legacyText.delete(0, legacyText.length);
  }
  for (const attrKey of Object.keys(legacyText.getAttributes())) {
    legacyText.removeAttribute(attrKey);
  }
  if (hasLiveSequenceItems(legacyText)) {
    doc.transact((tr) => {
      for (let item = legacyText._start; item !== null; item = item.right) {
        if (!item.deleted) {
          item.delete(tr);
        }
      }
    });
  }
}

function pruneUnknownMediaMetaKeys(meta: Y.Map<string>, mediaKind: MediaKind): void {
  for (const existingKey of Array.from(meta.keys())) {
    if (!isAllowedMediaMetaKey(existingKey, mediaKind)) {
      meta.delete(existingKey);
    }
  }
}

function pruneInvalidSuggestions(doc: Y.Doc): void {
  const suggestionsMap = doc.getMap<unknown>(MEDIA_YJS_MAP_NAMES.Suggestions);
  for (const key of Array.from(suggestionsMap.keys())) {
    const value = suggestionsMap.get(key);
    if (typeof value !== 'string' || ValidateMediaSuggestionEntry(key, value).length > 0) {
      suggestionsMap.delete(key);
    }
  }
}

function applyMediaSpecToYDoc(
  doc: Y.Doc,
  spec: MediaProjectSpec,
  replaceNarrationTextObjects: boolean = false,
): void {
  clearLegacyContentRoot(doc);

  const meta = doc.getMap<string>(MEDIA_YJS_MAP_NAMES.MediaMeta);
  setOrDeleteMeta(meta, 'StructuredInitialized', 'true');
  setOrDeleteMeta(meta, 'SpecVersion', spec.SpecVersion);
  setOrDeleteMeta(meta, 'ProjectID', spec.ProjectID);
  setOrDeleteMeta(meta, 'Title', spec.Title);
  setOrDeleteMeta(meta, 'MediaKind', spec.MediaKind);
  setOrDeleteMeta(meta, 'TimebaseTicksPerSecond', String(spec.TimebaseTicksPerSecond));
  setOrDeleteMeta(meta, 'BrandKitID', spec.BrandKitID);
  setOrDeleteMeta(meta, 'BrandKitVersionID', spec.BrandKitVersionID);
  setOrDeleteMeta(meta, 'CreatedAt', spec.CreatedAt);
  setOrDeleteMeta(meta, 'UpdatedAt', spec.UpdatedAt);

  syncStringJsonMap(doc.getMap<string>(MEDIA_YJS_MAP_NAMES.SourcesById), spec.SourcesById);
  syncStringJsonMap(doc.getMap<string>(MEDIA_YJS_MAP_NAMES.DataBindingsById), spec.DataBindingsById);
  syncPrefixedMetaRecords(meta, RENDITION_PREFIX, spec.RenditionsById);
  writeKindSpecificPayload(doc, meta, spec, replaceNarrationTextObjects);
  pruneUnknownMediaMetaKeys(meta, spec.MediaKind);
  pruneInvalidSuggestions(doc);
}

/**
 * Clears all Media CRDT content maps (`mediaMeta`, `beatsById`, `narrationLinesById`,
 * `lineMetaById`, `speakersById`, `audioTracksById`, `iterationsById`, `variantsById`,
 * `sourcesById`, `dataBindingsById`) so `HasStructuredMediaProject(doc)` becomes `false`.
 * Preserves server `meta` and `suggestions`.
 */
export function ClearMediaProjectFromYDoc(doc: Y.Doc, options?: WriteMediaYDocOptions): void {
  const clear = (): void => {
    for (const mapName of MEDIA_STRING_MAP_NAMES) {
      const yMap = doc.getMap<unknown>(mapName);
      for (const key of Array.from(yMap.keys())) {
        yMap.delete(key);
      }
    }
    const linesMap = doc.getMap<unknown>(MEDIA_YJS_MAP_NAMES.NarrationLinesById);
    for (const key of Array.from(linesMap.keys())) {
      linesMap.delete(key);
    }
  };
  if (options?.Transact === false) {
    clear();
  } else {
    doc.transact(clear, options?.Origin ?? 'local');
  }
}

/**
 * Validates and writes a `MediaProjectSpec` (or serialized JSON string) into `doc`'s keyed Media
 * `Y.Map`s using surgical key-level diffs and per-line `Y.Text` minimal diffs.
 *
 * Pre-validates the full mutation against a scratch clone of `doc` via {@link ValidateMediaYDocState}
 * before committing so payloads that pass JSON validation but push the encoded Yjs state over
 * `MEDIA_YJS_MAX_BYTES` (512 KiB) fail cleanly without mutating `doc`.
 */
export function WriteMediaProjectToYDocDetailed(
  doc: Y.Doc,
  specOrJson: MediaProjectSpec | string,
  options?: WriteMediaYDocOptions,
): MediaYDocWriteResult {
  let candidate: unknown = specOrJson;
  if (typeof specOrJson === 'string') {
    if (!specOrJson.trimStart().startsWith('{')) {
      return {
        Written: false,
        Errors: ['MediaProjectSpec JSON must be an object.'],
        StateByteLength: 0,
        SpecByteLength: 0,
      };
    }
    const parsed = safeParseJson<unknown>(specOrJson);
    if (!parsed) {
      return {
        Written: false,
        Errors: ['MediaProjectSpec JSON is malformed.'],
        StateByteLength: 0,
        SpecByteLength: 0,
      };
    }
    candidate = parsed;
  }

  const specValidation = ValidateMediaProjectSpec(candidate);
  if (!specValidation.Valid) {
    return {
      Written: false,
      Errors: specValidation.Errors.map((issue) => `${issue.Path || 'root'}: ${issue.Message}`),
      StateByteLength: 0,
      SpecByteLength: specValidation.SerializedByteLength,
    };
  }

  const spec = candidate as MediaProjectSpec;
  const replaceNarrationTextObjects = options?.ReplaceNarrationTextObjects === true;
  const scratch = new Y.Doc();
  let stateCheck: MediaYDocValidationResult;
  try {
    const existingBytes = Y.encodeStateAsUpdate(doc);
    if (existingBytes.byteLength > 0) {
      Y.applyUpdate(scratch, existingBytes, 'scratch-clone');
    }
    scratch.clientID = doc.clientID;
    scratch.transact(() => applyMediaSpecToYDoc(scratch, spec, replaceNarrationTextObjects), 'scratch-validate');
    stateCheck = ValidateMediaYDocState(scratch);
  } finally {
    scratch.destroy();
  }

  if (!stateCheck.Valid) {
    return {
      Written: false,
      Errors: stateCheck.Errors,
      StateByteLength: stateCheck.StateByteLength,
      SpecByteLength: stateCheck.SpecByteLength,
    };
  }

  if (options?.Transact === false) {
    applyMediaSpecToYDoc(doc, spec, replaceNarrationTextObjects);
  } else {
    doc.transact(() => applyMediaSpecToYDoc(doc, spec, replaceNarrationTextObjects), options?.Origin ?? 'local');
  }
  return {
    Written: true,
    Errors: [],
    StateByteLength: stateCheck.StateByteLength,
    SpecByteLength: stateCheck.SpecByteLength,
  };
}

/**
 * Writes a validated `MediaProjectSpec` (or serialized JSON string) into `doc`'s keyed Media
 * `Y.Map`s using surgical key-level diffs and per-line `Y.Text` minimal diffs.
 *
 * Returns `false` without mutating `doc` if the input fails `ValidateMediaProjectSpec` or
 * would cause the encoded Yjs state to fail `ValidateMediaYDocState` (e.g., >512 KiB).
 */
export function WriteMediaProjectToYDoc(
  doc: Y.Doc,
  specOrJson: MediaProjectSpec | string,
  options?: WriteMediaYDocOptions,
): boolean {
  return WriteMediaProjectToYDocDetailed(doc, specOrJson, options).Written;
}

/**
 * Verifies that `specOrJson` can be written to a fresh `Y.Doc` and passes full
 * {@link ValidateMediaYDocState} validation (including the 512 KiB Yjs state cap and
 * zero-binary/HTML invariants) without requiring callers to instantiate `Y.Doc` directly.
 */
export function ValidateMediaProjectYjsRoundTrip(
  specOrJson: MediaProjectSpec | string,
): MediaYDocWriteResult {
  const probe = new Y.Doc();
  try {
    const result = WriteMediaProjectToYDocDetailed(probe, specOrJson);
    return result.Written ? { ...result, RoundTrippedSpec: ReadMediaProjectFromYDoc(probe) } : result;
  } finally {
    probe.destroy();
  }
}

function readJsonRecordMap<T>(yMap: Y.Map<unknown>): { Records: Record<string, T>; Invalid: boolean } {
  const records: Record<string, T> = {};
  let invalid = false;
  yMap.forEach((raw, key) => {
    if (typeof raw !== 'string') {
      invalid = true;
      return;
    }
    const parsed = safeParseJson<T>(raw);
    if (parsed === null) {
      invalid = true;
      return;
    }
    records[key] = parsed;
  });
  return { Records: records, Invalid: invalid };
}

function readPrefixedMetaRecords<T>(meta: Y.Map<unknown>, prefix: string): { Records: Record<string, T>; Invalid: boolean } {
  const records: Record<string, T> = {};
  let invalid = false;
  meta.forEach((raw, key) => {
    if (!key.startsWith(prefix)) {
      return;
    }
    if (typeof raw !== 'string') {
      invalid = true;
      return;
    }
    const parsed = safeParseJson<T>(raw);
    if (parsed === null) {
      invalid = true;
      return;
    }
    records[key.slice(prefix.length)] = parsed;
  });
  return { Records: records, Invalid: invalid };
}

function readNarrationLinesMap(yLines: Y.Map<unknown>): { Lines: Record<string, string>; Invalid: boolean } {
  const lines: Record<string, string> = {};
  let invalid = false;
  yLines.forEach((raw, key) => {
    if (raw instanceof Y.Text) {
      lines[key] = raw.toString();
    } else {
      invalid = true;
    }
  });
  return { Lines: lines, Invalid: invalid };
}

function readMetaString(meta: Y.Map<unknown>, key: string): string | undefined {
  const val = meta.get(key);
  return typeof val === 'string' ? val : undefined;
}

function parseOptionalBool(raw: string | undefined): boolean | undefined {
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  return undefined;
}

function parseNumberOrDefault(raw: string | undefined, fallback: number): number {
  if (raw === undefined) {
    return fallback;
  }
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * Reconstructs a `MediaProjectSpec` from `doc`'s keyed Media `Y.Map`s, or returns `null` when
 * `doc` does not contain a valid structured Media project.
 */
export function ReadMediaProjectFromYDoc(doc: Y.Doc): MediaProjectSpec | null {
  if (!HasStructuredMediaProject(doc)) {
    return null;
  }
  const meta = doc.getMap<unknown>(MEDIA_YJS_MAP_NAMES.MediaMeta);
  const mediaKind = readMetaString(meta, 'MediaKind') as MediaKind | undefined;
  const projectId = readMetaString(meta, 'ProjectID');
  const title = readMetaString(meta, 'Title');
  const specVersion = readMetaString(meta, 'SpecVersion');

  if (
    specVersion !== MEDIA_PROJECT_SPEC_VERSION ||
    !projectId ||
    title === undefined ||
    (mediaKind !== 'image' && mediaKind !== 'audio' && mediaKind !== 'video')
  ) {
    return null;
  }

  const timebase = parseNumberOrDefault(readMetaString(meta, 'TimebaseTicksPerSecond'), MEDIA_TICKS_PER_SECOND);
  const sources = readJsonRecordMap<MediaSourceRef>(doc.getMap<unknown>(MEDIA_YJS_MAP_NAMES.SourcesById));
  const bindings = readJsonRecordMap<MediaDataBindingRef>(doc.getMap<unknown>(MEDIA_YJS_MAP_NAMES.DataBindingsById));
  const renditions = readPrefixedMetaRecords<MediaRenditionRef>(meta, RENDITION_PREFIX);
  if (sources.Invalid || bindings.Invalid || renditions.Invalid) {
    return null;
  }

  const base = {
    SpecVersion: MEDIA_PROJECT_SPEC_VERSION,
    ProjectID: projectId,
    Title: title,
    TimebaseTicksPerSecond: timebase,
    ...(readMetaString(meta, 'BrandKitID') ? { BrandKitID: readMetaString(meta, 'BrandKitID') } : {}),
    ...(readMetaString(meta, 'BrandKitVersionID') ? { BrandKitVersionID: readMetaString(meta, 'BrandKitVersionID') } : {}),
    ...(readMetaString(meta, 'CreatedAt') ? { CreatedAt: readMetaString(meta, 'CreatedAt') } : {}),
    ...(readMetaString(meta, 'UpdatedAt') ? { UpdatedAt: readMetaString(meta, 'UpdatedAt') } : {}),
    SourcesById: sources.Records,
    DataBindingsById: bindings.Records,
    ...(Object.keys(renditions.Records).length > 0 ? { RenditionsById: renditions.Records } : {}),
  };

  if (mediaKind === 'image') {
    return readImageVariantFromDoc(doc, meta, base);
  }
  if (mediaKind === 'audio') {
    return readAudioVariantFromDoc(doc, meta, base);
  }
  return readVideoVariantFromDoc(doc, meta, base);
}

function readImageVariantFromDoc(
  doc: Y.Doc,
  meta: Y.Map<unknown>,
  base: Omit<MediaProjectSpec, 'MediaKind' | 'Image' | 'Audio' | 'Video'>,
): MediaProjectSpec | null {
  const brief = safeParseJson<ImageCreativeBrief>(readMetaString(meta, 'ImageBrief'));
  const iterations = readJsonRecordMap<ImageIterationSpec>(doc.getMap<unknown>(MEDIA_YJS_MAP_NAMES.IterationsById));
  const variants = readJsonRecordMap<ImageVariantSpec>(doc.getMap<unknown>(MEDIA_YJS_MAP_NAMES.VariantsById));
  const annotations = readPrefixedMetaRecords<ImageRegionAnnotation>(meta, REGION_ANNOTATION_PREFIX);
  if (!brief || iterations.Invalid || variants.Invalid || annotations.Invalid) {
    return null;
  }
  const image: ImageProductionSpec = {
    CreativeBrief: brief,
    IterationsById: iterations.Records,
    VariantsById: variants.Records,
    RegionAnnotations: annotations.Records,
  };
  return { ...base, MediaKind: 'image', Image: image };
}

function readTimelineMapsFromDoc(doc: Y.Doc): {
  BeatsById: Record<string, MediaBeatSpec>;
  NarrationLinesById: Record<string, string>;
  LineMetaById: Record<string, MediaNarrationLineMeta>;
  SpeakersById: Record<string, MediaSpeakerSpec>;
  AudioTracksById: Record<string, MediaAudioTrackSpec>;
} | null {
  const beats = readJsonRecordMap<MediaBeatSpec>(doc.getMap<unknown>(MEDIA_YJS_MAP_NAMES.BeatsById));
  const lines = readNarrationLinesMap(doc.getMap<unknown>(MEDIA_YJS_MAP_NAMES.NarrationLinesById));
  const lineMeta = readJsonRecordMap<MediaNarrationLineMeta>(doc.getMap<unknown>(MEDIA_YJS_MAP_NAMES.LineMetaById));
  const speakers = readJsonRecordMap<MediaSpeakerSpec>(doc.getMap<unknown>(MEDIA_YJS_MAP_NAMES.SpeakersById));
  const tracks = readJsonRecordMap<MediaAudioTrackSpec>(doc.getMap<unknown>(MEDIA_YJS_MAP_NAMES.AudioTracksById));
  if (beats.Invalid || lines.Invalid || lineMeta.Invalid || speakers.Invalid || tracks.Invalid) {
    return null;
  }
  return {
    BeatsById: beats.Records,
    NarrationLinesById: lines.Lines,
    LineMetaById: lineMeta.Records,
    SpeakersById: speakers.Records,
    AudioTracksById: tracks.Records,
  };
}

function readAudioVariantFromDoc(
  doc: Y.Doc,
  meta: Y.Map<unknown>,
  base: Omit<MediaProjectSpec, 'MediaKind' | 'Image' | 'Audio' | 'Video'>,
): MediaProjectSpec | null {
  const brief = safeParseJson<AudioProductionBrief>(readMetaString(meta, 'AudioBrief'));
  const narrationSettings = safeParseJson<MediaTTSSettings>(readMetaString(meta, 'AudioNarrationSettings')) ?? undefined;
  const timeline = readTimelineMapsFromDoc(doc);
  if (!brief || !timeline) {
    return null;
  }
  const outputFormat = readMetaString(meta, 'AudioOutputFormat');
  const includeCaptions = parseOptionalBool(readMetaString(meta, 'AudioIncludeCaptions'));
  const includePeaks = parseOptionalBool(readMetaString(meta, 'AudioIncludeWaveformPeaks'));
  const audio: AudioProductionSpec = {
    Brief: brief,
    ...(narrationSettings ? { NarrationSettings: narrationSettings } : {}),
    ...timeline,
    TargetLoudnessLufs: parseNumberOrDefault(
      readMetaString(meta, 'AudioTargetLoudnessLufs'),
      MEDIA_DEFAULT_TARGET_LOUDNESS_LUFS,
    ),
    MaxDurationSeconds: parseNumberOrDefault(
      readMetaString(meta, 'AudioMaxDurationSeconds'),
      MEDIA_DEFAULT_AUDIO_MAX_DURATION_SECONDS,
    ),
    ...(outputFormat === 'mp3' || outputFormat === 'wav' ? { OutputFormat: outputFormat } : {}),
    ...(includeCaptions !== undefined ? { IncludeCaptions: includeCaptions } : {}),
    ...(includePeaks !== undefined ? { IncludeWaveformPeaks: includePeaks } : {}),
  };
  return { ...base, MediaKind: 'audio', Audio: audio };
}

function readVideoVariantFromDoc(
  doc: Y.Doc,
  meta: Y.Map<unknown>,
  base: Omit<MediaProjectSpec, 'MediaKind' | 'Image' | 'Audio' | 'Video'>,
): MediaProjectSpec | null {
  const brief = safeParseJson<VideoProductionBrief>(readMetaString(meta, 'VideoBrief'));
  const timeline = readTimelineMapsFromDoc(doc);
  const slottedModules = readPrefixedMetaRecords<MediaSlottedBeatModuleSpec>(meta, SLOTTED_MODULE_PREFIX);
  if (!brief || !timeline || slottedModules.Invalid) {
    return null;
  }

  const captionsRaw = readMetaString(meta, 'VideoCaptionsMode');
  const captionsMode: VideoProductionSpec['CaptionsMode'] =
    captionsRaw === 'None' || captionsRaw === 'Burned' || captionsRaw === 'Sidecar'
      ? captionsRaw
      : 'Sidecar';
  const narrationEnabled = parseOptionalBool(readMetaString(meta, 'VideoNarrationEnabled'));
  const narrationSettings = safeParseJson<MediaTTSSettings>(readMetaString(meta, 'VideoNarrationSettings')) ?? undefined;
  const archetype = safeParseJson<VideoProductionSpec['Archetype']>(readMetaString(meta, 'VideoArchetype')) ?? undefined;
  const stateList = safeParseJson<string[]>(readMetaString(meta, 'VideoStateList')) ?? undefined;
  const style = safeParseJson<Record<string, unknown>>(readMetaString(meta, 'VideoStyle')) ?? undefined;
  const assetsMeta = safeParseJson<VideoProductionSpec['AssetsMeta']>(readMetaString(meta, 'VideoAssetsMeta')) ?? undefined;
  const dataSnapshot = safeParseJson<MediaDataSnapshotRef>(readMetaString(meta, 'VideoDataSnapshot')) ?? undefined;
  const render = safeParseJson<VideoProductionSpec['Render']>(readMetaString(meta, 'VideoRender')) ?? undefined;
  const interaction = safeParseJson<VideoProductionSpec['Interaction']>(readMetaString(meta, 'VideoInteraction')) ?? undefined;
  const deliverables = safeParseJson<VideoProductionSpec['Deliverables']>(readMetaString(meta, 'VideoDeliverables')) ?? undefined;
  const review = safeParseJson<Record<string, unknown>>(readMetaString(meta, 'VideoReview')) ?? undefined;
  const outputManifest = safeParseJson<Record<string, unknown>>(readMetaString(meta, 'VideoOutputManifest')) ?? undefined;
  const importedTiming = safeParseJson<VideoImportedTimingSnapshot>(readMetaString(meta, 'VideoImportedTiming')) ?? undefined;
  const companyId = readMetaString(meta, 'VideoCompanyID');

  const video: VideoProductionSpec = {
    Status: readMetaString(meta, 'VideoStatus') ?? 'Briefing',
    ...(archetype ? { Archetype: archetype } : {}),
    ...(companyId ? { CompanyID: companyId } : {}),
    Brief: brief,
    ...timeline,
    ...(Object.keys(slottedModules.Records).length > 0 ? { SlottedModulesById: slottedModules.Records } : {}),
    ...(importedTiming ? { ImportedTiming: importedTiming } : {}),
    CaptionsMode: captionsMode,
    ...(narrationEnabled !== undefined ? { NarrationEnabled: narrationEnabled } : {}),
    ...(narrationSettings ? { NarrationSettings: narrationSettings } : {}),
    ...(stateList ? { StateList: stateList } : {}),
    ...(style ? { Style: style } : {}),
    ...(assetsMeta ? { AssetsMeta: assetsMeta } : {}),
    ...(dataSnapshot ? { DataSnapshot: dataSnapshot } : {}),
    ...(render ? { Render: render } : {}),
    ...(interaction ? { Interaction: interaction } : {}),
    ...(deliverables ? { Deliverables: deliverables } : {}),
    ...(review ? { Review: review } : {}),
    ...(outputManifest ? { OutputManifest: outputManifest } : {}),
  };
  return { ...base, MediaKind: 'video', Video: video };
}

/** Reconstructs canonical JSON for `doc` when it holds a structured Media CRDT project. */
export function SerializeMediaProjectFromYDoc(doc: Y.Doc): string | null {
  const spec = ReadMediaProjectFromYDoc(doc);
  return spec ? CanonicalMediaProjectJson(spec) : null;
}

const ALLOWED_MEDIA_ROOT_SHARED_TYPES: ReadonlySet<string> = new Set<string>([
  ...Object.values(MEDIA_YJS_MAP_NAMES),
  'meta',
]);

type YDocSharedType = Y.Doc['share'] extends Map<string, infer T> ? T : never;
type YSharedInternalShape = Pick<YDocSharedType, '_map' | '_start'>;

function computeShortFnv1aHex(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function formatKeyForError(key: string): string {
  if (key.length <= MAX_ERROR_KEY_PREVIEW_CHARS) {
    return key;
  }
  const preview = key.slice(0, ERROR_KEY_PREFIX_CHARS).replace(/[\r\n]+/g, ' ');
  return `${preview}...[len=${key.length},h=${computeShortFnv1aHex(key)}]`;
}

function hasLiveMapEntries(shared: YSharedInternalShape): boolean {
  for (const item of shared._map.values()) {
    if (!item.deleted) {
      return true;
    }
  }
  return false;
}

function getLiveMapKeys(shared: YSharedInternalShape): string[] {
  const keys: string[] = [];
  for (const [key, item] of shared._map.entries()) {
    if (!item.deleted) {
      keys.push(key);
    }
  }
  return keys.sort();
}

function hasLiveSequenceItems(shared: YSharedInternalShape): boolean {
  for (let item = shared._start; item !== null; item = item.right) {
    if (!item.deleted) {
      return true;
    }
  }
  return false;
}

function hasLiveContentInSharedType(shared: YDocSharedType): boolean {
  if (shared instanceof Y.Map) {
    return shared.size > 0 || hasLiveSequenceItems(shared);
  }
  if (shared instanceof Y.Array || shared instanceof Y.Text) {
    return shared.length > 0 || hasLiveMapEntries(shared) || hasLiveSequenceItems(shared);
  }
  // Untyped Y.AbstractType (or Y.Xml*) created by applying a remote update for a root key this Y.Doc never opened
  return hasLiveMapEntries(shared) || hasLiveSequenceItems(shared);
}

function hasLiveContentAtRoot(doc: Y.Doc, rootName: string): boolean {
  const shared = doc.share.get(rootName);
  return shared !== undefined && hasLiveContentInSharedType(shared);
}

/** Returns `true` when legacy root `'content'` carries any live text, sequence items, or attributes. */
export function HasLiveLegacyMediaContent(doc: Y.Doc): boolean {
  return hasLiveContentAtRoot(doc, 'content');
}

const MEDIA_META_COMMON_SCALAR_KEYS: ReadonlySet<string> = new Set([
  'StructuredInitialized',
  'SpecVersion',
  'ProjectID',
  'Title',
  'MediaKind',
  'TimebaseTicksPerSecond',
  'BrandKitID',
  'BrandKitVersionID',
  'CreatedAt',
  'UpdatedAt',
]);

const MEDIA_META_AUDIO_SCALAR_KEYS: ReadonlySet<string> = new Set([
  'AudioTargetLoudnessLufs',
  'AudioMaxDurationSeconds',
  'AudioOutputFormat',
  'AudioIncludeCaptions',
  'AudioIncludeWaveformPeaks',
]);

const MEDIA_META_VIDEO_SCALAR_KEYS: ReadonlySet<string> = new Set([
  'VideoStatus',
  'VideoCompanyID',
  'VideoCaptionsMode',
  'VideoNarrationEnabled',
]);

const MEDIA_META_SCALAR_KEYS: ReadonlySet<string> = new Set([
  ...MEDIA_META_COMMON_SCALAR_KEYS,
  ...MEDIA_META_AUDIO_SCALAR_KEYS,
  ...MEDIA_META_VIDEO_SCALAR_KEYS,
]);

const MEDIA_META_IMAGE_JSON_KEYS: ReadonlySet<string> = new Set(['ImageBrief']);
const MEDIA_META_AUDIO_JSON_KEYS: ReadonlySet<string> = new Set(['AudioBrief', 'AudioNarrationSettings']);
const MEDIA_META_VIDEO_JSON_KEYS: ReadonlySet<string> = new Set([
  'VideoArchetype',
  'VideoBrief',
  'VideoNarrationSettings',
  'VideoStateList',
  'VideoStyle',
  'VideoAssetsMeta',
  'VideoDataSnapshot',
  'VideoRender',
  'VideoInteraction',
  'VideoDeliverables',
  'VideoReview',
  'VideoOutputManifest',
  'VideoImportedTiming',
]);

const MEDIA_META_ALL_KNOWN_KEYS: ReadonlySet<string> = new Set([
  ...MEDIA_META_SCALAR_KEYS,
  ...MEDIA_META_IMAGE_JSON_KEYS,
  ...MEDIA_META_AUDIO_JSON_KEYS,
  ...MEDIA_META_VIDEO_JSON_KEYS,
]);

const IMAGE_ONLY_ROOT_MAPS: ReadonlySet<string> = new Set([
  MEDIA_YJS_MAP_NAMES.IterationsById,
  MEDIA_YJS_MAP_NAMES.VariantsById,
]);

const TIMELINE_ONLY_ROOT_MAPS: ReadonlySet<string> = new Set([
  MEDIA_YJS_MAP_NAMES.BeatsById,
  MEDIA_YJS_MAP_NAMES.LineMetaById,
  MEDIA_YJS_MAP_NAMES.SpeakersById,
  MEDIA_YJS_MAP_NAMES.AudioTracksById,
]);

function hasValidPrefixedKey(key: string, prefix: string): boolean {
  if (!key.startsWith(prefix)) {
    return false;
  }
  const suffix = key.slice(prefix.length);
  return suffix.length > 0 && suffix.trim() === suffix;
}

function isAllowedMediaMetaKey(key: string, mediaKind: MediaKind | undefined): boolean {
  if (MEDIA_META_COMMON_SCALAR_KEYS.has(key) || hasValidPrefixedKey(key, RENDITION_PREFIX)) {
    return true;
  }
  if (mediaKind === 'image') {
    return MEDIA_META_IMAGE_JSON_KEYS.has(key) || hasValidPrefixedKey(key, REGION_ANNOTATION_PREFIX);
  }
  if (mediaKind === 'audio') {
    return MEDIA_META_AUDIO_SCALAR_KEYS.has(key) || MEDIA_META_AUDIO_JSON_KEYS.has(key);
  }
  if (mediaKind === 'video') {
    return (
      MEDIA_META_VIDEO_SCALAR_KEYS.has(key) ||
      MEDIA_META_VIDEO_JSON_KEYS.has(key) ||
      hasValidPrefixedKey(key, SLOTTED_MODULE_PREFIX)
    );
  }
  return (
    MEDIA_META_ALL_KNOWN_KEYS.has(key) ||
    hasValidPrefixedKey(key, REGION_ANNOTATION_PREFIX) ||
    hasValidPrefixedKey(key, SLOTTED_MODULE_PREFIX)
  );
}

function isMapAllowedForMediaKind(mapName: string, mediaKind: MediaKind | undefined): boolean {
  if (mediaKind === 'image') {
    return !TIMELINE_ONLY_ROOT_MAPS.has(mapName);
  }
  if (mediaKind === 'audio' || mediaKind === 'video') {
    return !IMAGE_ONLY_ROOT_MAPS.has(mapName);
  }
  return true;
}

function readDocMediaKind(doc: Y.Doc): MediaKind | undefined {
  const raw = readMetaString(doc.getMap<unknown>(MEDIA_YJS_MAP_NAMES.MediaMeta), 'MediaKind');
  return raw === 'image' || raw === 'audio' || raw === 'video' ? raw : undefined;
}

function isPlainJsonRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function scanRawStringProhibitedContent(
  rawText: string,
  entryLabel: string,
  errors: string[],
  skipRawBase64RunCheck: boolean = false,
): void {
  if (ContainsProhibitedMediaDataUri(rawText)) {
    errors.push(`${entryLabel} contains a prohibited inline base64 media data URI.`);
  } else if (!skipRawBase64RunCheck && ContainsProhibitedRawBase64Blob(rawText)) {
    errors.push(`${entryLabel} contains a prohibited raw base64 binary payload.`);
  }
  if (ContainsProhibitedRawHtmlBlob(rawText)) {
    errors.push(`${entryLabel} contains a prohibited raw HTML/SVG source blob.`);
  }
}

function scanYMapStringEntry(
  rawValue: string,
  entryLabel: string,
  pathPrefix: string,
  options: {
    RequireValidJson: boolean;
    ForcePlainString?: boolean;
    SkipRawBase64RunCheck?: boolean;
  },
  errors: string[],
): void {
  const skipRawBase64 = options.SkipRawBase64RunCheck === true;
  if (options.ForcePlainString) {
    scanRawStringProhibitedContent(rawValue, entryLabel, errors, skipRawBase64);
    return;
  }

  const trimmed = rawValue.trim();
  const looksStructured = trimmed.startsWith('{') || trimmed.startsWith('[') || trimmed.startsWith('"');
  if (looksStructured || options.RequireValidJson) {
    try {
      const parsed: unknown = JSON.parse(rawValue);
      const issues = ScanValueForProhibitedMediaContent(parsed, pathPrefix, {
        SkipRawBase64RunCheck: skipRawBase64,
      });
      for (const issue of issues) {
        errors.push(`${issue.Path || pathPrefix}: ${issue.Message}`);
      }
      return;
    } catch {
      if (options.RequireValidJson) {
        errors.push(`${pathPrefix} must be valid UTF-8 JSON.`);
      }
    }
  }

  scanRawStringProhibitedContent(rawValue, entryLabel, errors, skipRawBase64);
}

function scanServerMetaRoot(doc: Y.Doc, errors: string[]): void {
  if (!doc.share.has('meta')) {
    return;
  }
  const metaMap = doc.getMap<unknown>('meta');
  metaMap.forEach((value, key) => {
    const safeKey = formatKeyForError(key);
    scanRawStringProhibitedContent(key, `Y.Map('meta') key "${safeKey}"`, errors);
    const isAllowedPrimitive =
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean' ||
      value === null;
    if (!isAllowedPrimitive) {
      errors.push(
        `Y.Map('meta') entry "${safeKey}" must be a primitive scalar (binary or nested values are forbidden).`,
      );
      return;
    }
    if (typeof value === 'string') {
      const isServerVersionVectorEntry = key.startsWith('art:');
      scanYMapStringEntry(
        value,
        `Y.Map('meta') entry "${safeKey}"`,
        `meta.${safeKey}`,
        {
          RequireValidJson: false,
          ForcePlainString: isServerVersionVectorEntry,
          SkipRawBase64RunCheck: isServerVersionVectorEntry,
        },
        errors,
      );
    }
  });
}

function scanNarrationYTextEntry(key: string, value: Y.Text, errors: string[]): void {
  const safeKey = formatKeyForError(key);
  const attrNames = Object.keys(value.getAttributes()).sort();
  for (const attrName of attrNames) {
    errors.push(
      `Narration line "${safeKey}" must not contain Y.Text attribute "${formatKeyForError(attrName)}".`,
    );
  }
  let hasEmbed = false;
  let hasFormatting = false;
  let hasOtherNonString = false;
  for (let item = value._start; item !== null; item = item.right) {
    if (item.deleted || item.content instanceof Y.ContentString) {
      continue;
    }
    if (item.content instanceof Y.ContentFormat) {
      hasFormatting = true;
    } else if (item.content instanceof Y.ContentEmbed) {
      hasEmbed = true;
    } else {
      hasOtherNonString = true;
    }
  }
  if (hasEmbed) {
    errors.push(
      `Narration line "${safeKey}" must contain plain UTF-8 text only; Y.Text embeds are forbidden.`,
    );
  }
  if (hasFormatting) {
    errors.push(`Narration line "${safeKey}" must not contain Y.Text formatting attributes.`);
  }
  if (hasOtherNonString) {
    errors.push(
      `Narration line "${safeKey}" must contain plain UTF-8 text only; non-string Y.Text items (nested types, binary, or object embeds) are forbidden.`,
    );
  }
  scanRawStringProhibitedContent(value.toString(), `Narration line "${safeKey}"`, errors);
}

/**
 * Validates a single serialized `Y.Map('suggestions')` entry against all Media prohibited-content
 * rules (bounded key matching the JSON `SuggestionID`, valid UTF-8 JSON object, zero inline base64
 * data URIs, zero raw base64 binary blobs, zero raw HTML/SVG source blobs, and zero `WordTimings`
 * arrays or prohibited binary keys).
 */
export function ValidateMediaSuggestionEntry(suggestionId: string, rawJson: string): string[] {
  const errors: string[] = [];
  const safeId = formatKeyForError(suggestionId);
  scanRawStringProhibitedContent(suggestionId, `Y.Map('suggestions') key "${safeId}"`, errors);

  if (suggestionId.length === 0 || suggestionId.trim() !== suggestionId) {
    errors.push(`Y.Map('suggestions') key "${safeId}" must be a non-empty trimmed SuggestionID.`);
  } else if (suggestionId.length > MAX_MEDIA_SUGGESTION_ID_LENGTH) {
    errors.push(
      `Y.Map('suggestions') key "${safeId}" exceeds the ${MAX_MEDIA_SUGGESTION_ID_LENGTH}-character SuggestionID length limit.`,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    errors.push(`suggestions.${safeId} must be valid UTF-8 JSON.`);
    scanRawStringProhibitedContent(rawJson, `Y.Map('suggestions') entry "${safeId}"`, errors);
    return errors;
  }

  if (!isPlainJsonRecord(parsed)) {
    errors.push(`suggestions.${safeId} must be a JSON object.`);
  } else {
    const embeddedId = parsed['SuggestionID'];
    if (typeof embeddedId !== 'string' || embeddedId.trim().length === 0) {
      errors.push(`suggestions.${safeId} must include a non-empty string SuggestionID matching its map key.`);
    } else if (embeddedId !== suggestionId) {
      errors.push(
        `suggestions.${safeId} SuggestionID ("${formatKeyForError(embeddedId)}") must match its map key ("${safeId}").`,
      );
    }
  }

  const issues = ScanValueForProhibitedMediaContent(parsed, `suggestions.${safeId}`);
  for (const issue of issues) {
    errors.push(`${issue.Path || `suggestions.${safeId}`}: ${issue.Message}`);
  }
  return errors;
}

function scanSuggestionsYMapEntries(doc: Y.Doc, errors: string[]): void {
  const suggestionsMap = doc.getMap<unknown>(MEDIA_YJS_MAP_NAMES.Suggestions);
  suggestionsMap.forEach((value, key) => {
    const safeKey = formatKeyForError(key);
    if (typeof value !== 'string') {
      scanRawStringProhibitedContent(key, `Y.Map('suggestions') key "${safeKey}"`, errors);
      errors.push(
        `Y.Map('suggestions') entry "${safeKey}" must be a UTF-8 string (binary or non-string values are forbidden).`,
      );
      return;
    }
    const entryErrors = ValidateMediaSuggestionEntry(key, value);
    for (const err of entryErrors) {
      errors.push(err);
    }
  });
}

function scanUnexpectedRootSharedTypes(doc: Y.Doc, errors: string[]): void {
  for (const [rootName, shared] of doc.share.entries()) {
    const safeRootName = formatKeyForError(rootName);
    if (!ALLOWED_MEDIA_ROOT_SHARED_TYPES.has(rootName)) {
      const hasSeq = hasLiveSequenceItems(shared);
      const mapKeys = getLiveMapKeys(shared);
      if (hasSeq || (mapKeys.length === 0 && hasLiveContentInSharedType(shared))) {
        errors.push(
          `Unexpected root shared type "${safeRootName}" is not permitted in Media collaboration rooms.`,
        );
      }
      for (const attrKey of mapKeys) {
        errors.push(
          `Unexpected root shared type "${safeRootName}" must not contain attribute/entry "${formatKeyForError(attrKey)}".`,
        );
      }
      continue;
    }
    if (hasLiveSequenceItems(shared)) {
      errors.push(
        `Root shared type "${safeRootName}" must be a keyed Y.Map without sequence items.`,
      );
    }
  }
}

function scanMediaStringMap(
  doc: Y.Doc,
  mapName: string,
  mediaKind: MediaKind | undefined,
  errors: string[],
): void {
  const yMap = doc.getMap<unknown>(mapName);
  const isMediaMetaMap = mapName === MEDIA_YJS_MAP_NAMES.MediaMeta;
  const mapAllowedForKind = isMapAllowedForMediaKind(mapName, mediaKind);
  yMap.forEach((value, key) => {
    const safeKey = formatKeyForError(key);
    scanRawStringProhibitedContent(key, `Y.Map('${mapName}') key "${safeKey}"`, errors);
    if (isMediaMetaMap && !isAllowedMediaMetaKey(key, mediaKind)) {
      errors.push(`Y.Map('mediaMeta') contains disallowed key "${safeKey}".`);
    } else if (!mapAllowedForKind && mediaKind) {
      errors.push(`Y.Map('${mapName}') entry "${safeKey}" is not permitted for MediaKind "${mediaKind}".`);
    }
    if (typeof value !== 'string') {
      errors.push(
        `Y.Map('${mapName}') entry "${safeKey}" must be a UTF-8 string (binary or non-string values are forbidden).`,
      );
      return;
    }
    scanYMapStringEntry(
      value,
      `Y.Map('${mapName}') entry "${safeKey}"`,
      `${mapName}.${safeKey}`,
      {
        RequireValidJson: false,
        ForcePlainString: isMediaMetaMap && MEDIA_META_SCALAR_KEYS.has(key),
      },
      errors,
    );
  });
}

function scanRawYMapEntries(doc: Y.Doc, errors: string[]): void {
  scanUnexpectedRootSharedTypes(doc, errors);

  scanServerMetaRoot(doc, errors);

  const mediaKind = readDocMediaKind(doc);
  for (const mapName of MEDIA_STRING_MAP_NAMES) {
    scanMediaStringMap(doc, mapName, mediaKind, errors);
  }

  scanSuggestionsYMapEntries(doc, errors);

  const linesMap = doc.getMap<unknown>(MEDIA_YJS_MAP_NAMES.NarrationLinesById);
  linesMap.forEach((value, key) => {
    const safeKey = formatKeyForError(key);
    scanRawStringProhibitedContent(key, `Y.Map('narrationLinesById') key "${safeKey}"`, errors);
    if (mediaKind === 'image') {
      errors.push(`Y.Map('narrationLinesById') entry "${safeKey}" is not permitted for MediaKind "image".`);
    }
    if (!(value instanceof Y.Text) || value instanceof Y.XmlText) {
      errors.push(`Y.Map('narrationLinesById') entry "${safeKey}" must be a Y.Text instance.`);
      return;
    }
    scanNarrationYTextEntry(key, value, errors);
  });
}

/**
 * Validates a Media collaboration `Y.Doc` fail-closed:
 * - Encoded Yjs state bytes must not exceed `MEDIA_YJS_MAX_BYTES` (512 KiB) — returned early before any content scan
 * - Legacy `Y.Text('content')` (text and attributes) and non-Media maps (`workflowDraft`, `slidesById`, `worksheetsById`) must be empty
 * - All map values must be strictly typed (strings / plain attribute-free `Y.Text`), with zero binary or base64 payloads
 * - Reconstructed `MediaProjectSpec` must pass `ValidateMediaProjectSpec`
 */
export function ValidateMediaYDocState(
  doc: Y.Doc,
  options?: ValidateMediaYDocOptions,
): MediaYDocValidationResult {
  const stateBytes = Y.encodeStateAsUpdate(doc);
  const stateByteLength = stateBytes.byteLength;

  if (stateByteLength > MEDIA_YJS_MAX_BYTES) {
    return {
      Valid: false,
      Errors: [
        `Yjs Media state (${stateByteLength} bytes) exceeds the ${MEDIA_YJS_MAX_BYTES}-byte (512 KiB) cap.`,
      ],
      StateByteLength: stateByteLength,
      SpecByteLength: 0,
    };
  }

  const errors: string[] = [];

  if (hasLiveContentAtRoot(doc, 'content')) {
    errors.push("Media rooms must use keyed Y.Maps exclusively; legacy Y.Text('content') must remain empty.");
  }

  if (
    hasLiveContentAtRoot(doc, 'workflowDraft') ||
    hasLiveContentAtRoot(doc, 'slidesById') ||
    hasLiveContentAtRoot(doc, 'worksheetsById')
  ) {
    errors.push('Media rooms must not contain unrelated Workflow, Slide, or Spreadsheet CRDT maps.');
  }

  scanRawYMapEntries(doc, errors);

  if (options?.AllowEmptySpec === true && !HasStructuredMediaProject(doc)) {
    return {
      Valid: errors.length === 0,
      Errors: errors,
      StateByteLength: stateByteLength,
      SpecByteLength: 0,
    };
  }

  const spec = ReadMediaProjectFromYDoc(doc);
  if (!spec) {
    errors.push('Y.Doc does not reconstruct into a valid MediaProjectSpec.');
    return {
      Valid: false,
      Errors: errors,
      StateByteLength: stateByteLength,
      SpecByteLength: 0,
    };
  }

  const specResult = ValidateMediaProjectSpec(spec);
  for (const issue of specResult.Errors) {
    errors.push(`${issue.Path || 'root'}: ${issue.Message}`);
  }

  return {
    Valid: errors.length === 0,
    Errors: errors,
    StateByteLength: stateByteLength,
    SpecByteLength: specResult.SerializedByteLength,
  };
}

function cloneMediaYDocForProbe(sourceDoc: Y.Doc): Y.Doc {
  const probe = new Y.Doc();
  const state = Y.encodeStateAsUpdate(sourceDoc);
  if (state.byteLength > 0) {
    Y.applyUpdate(probe, state, 'media-suggestion-probe');
  }
  return probe;
}

function validateProbeDocWithBudget(
  probe: Y.Doc,
  allowEmptySpec: boolean,
  maxAllowedBytes: number,
): MediaYDocValidationResult {
  const check = ValidateMediaYDocState(probe, allowEmptySpec ? { AllowEmptySpec: true } : undefined);
  if (!check.Valid) {
    return check;
  }
  if (check.StateByteLength > maxAllowedBytes) {
    return {
      Valid: false,
      Errors: [
        `Yjs Media state (${check.StateByteLength} bytes) exceeds the ${maxAllowedBytes}-byte Media suggestion budget (${MEDIA_YJS_MAX_BYTES}-byte 512 KiB cap).`,
      ],
      StateByteLength: check.StateByteLength,
      SpecByteLength: check.SpecByteLength,
    };
  }
  return check;
}

function probeSuggestionBatch(
  sourceDoc: Y.Doc,
  entries: ReadonlyArray<MediaSuggestionEntry>,
  deleteKeys: ReadonlyArray<string>,
  allowEmptySpec: boolean,
  maxAllowedBytes: number,
): { Validation: MediaYDocValidationResult; IsRecovery: boolean } {
  const probe = cloneMediaYDocForProbe(sourceDoc);
  try {
    const map = probe.getMap<string>(MEDIA_YJS_MAP_NAMES.Suggestions);
    for (const key of deleteKeys) {
      map.delete(key);
    }
    for (const entry of entries) {
      if (map.get(entry.SuggestionID) !== entry.SerializedJson) {
        map.set(entry.SuggestionID, entry.SerializedJson);
      }
    }
    const validation = validateProbeDocWithBudget(probe, allowEmptySpec, maxAllowedBytes);
    const isRecovery = !validation.Valid && EvaluateMediaYDocRecovery(sourceDoc, probe).IsRecovery;
    return { Validation: validation, IsRecovery: isRecovery };
  } finally {
    probe.destroy();
  }
}

function normalizeMediaSuggestionEntries(
  entries: ReadonlyArray<MediaSuggestionEntry>,
): MediaSuggestionEntry[] {
  const deduped = new Map<string, string>();
  for (const entry of entries) {
    const id = entry.SuggestionID.trim();
    if (id.length > 0) {
      deduped.set(id, entry.SerializedJson);
    }
  }
  return Array.from(deduped.entries()).map(([SuggestionID, SerializedJson]) => ({
    SuggestionID,
    SerializedJson,
  }));
}

function buildOrderedRejections(
  orderedEntries: ReadonlyArray<MediaSuggestionEntry>,
  rejectedById: ReadonlyMap<string, string>,
): RejectedMediaSuggestion[] {
  const out: RejectedMediaSuggestion[] = [];
  for (const entry of orderedEntries) {
    const reason = rejectedById.get(entry.SuggestionID);
    if (reason !== undefined) {
      out.push({ SuggestionID: entry.SuggestionID, Reason: reason });
    }
  }
  return out;
}

function findLargestValidSuggestionPrefix(
  baseProbe: Y.Doc,
  additions: ReadonlyArray<MediaSuggestionEntry>,
  allowEmptySpec: boolean,
  maxAllowedBytes: number,
): number {
  let lo = 0;
  let hi = additions.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const res = probeSuggestionBatch(
      baseProbe,
      additions.slice(0, mid),
      [],
      allowEmptySpec,
      maxAllowedBytes,
    );
    if (res.Validation.Valid) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return lo;
}

function testSingleSuggestionOnProbe(
  workingProbe: Y.Doc,
  entry: MediaSuggestionEntry,
  allowEmptySpec: boolean,
  maxAllowedBytes: number,
  allowRecoveryOnly: boolean,
): { Accepted: boolean; Validation: MediaYDocValidationResult } {
  const candidate = cloneMediaYDocForProbe(workingProbe);
  try {
    candidate.getMap<string>(MEDIA_YJS_MAP_NAMES.Suggestions).set(entry.SuggestionID, entry.SerializedJson);
    const check = validateProbeDocWithBudget(candidate, allowEmptySpec, maxAllowedBytes);
    const accepted = check.Valid || (allowRecoveryOnly && EvaluateMediaYDocRecovery(workingProbe, candidate).IsRecovery);
    return { Accepted: accepted, Validation: check };
  } finally {
    candidate.destroy();
  }
}

function filterSuggestionsOnInvalidBase(
  workingProbe: Y.Doc,
  contentClean: ReadonlyArray<MediaSuggestionEntry>,
  acceptedIds: Set<string>,
  rejectedById: Map<string, string>,
  allowEmptySpec: boolean,
  maxAllowedBytes: number,
  initialValidation: MediaYDocValidationResult,
): MediaYDocValidationResult {
  const workingMap = workingProbe.getMap<string>(MEDIA_YJS_MAP_NAMES.Suggestions);
  let lastValidation = initialValidation;
  for (const entry of contentClean) {
    const res = testSingleSuggestionOnProbe(workingProbe, entry, allowEmptySpec, maxAllowedBytes, true);
    if (res.Accepted) {
      workingMap.set(entry.SuggestionID, entry.SerializedJson);
      acceptedIds.add(entry.SuggestionID);
      lastValidation = res.Validation;
    } else {
      rejectedById.set(entry.SuggestionID, res.Validation.Errors[0] ?? 'Media suggestion validation failed.');
    }
  }
  return lastValidation;
}

function filterExistingSuggestionUpdates(
  workingProbe: Y.Doc,
  existingUpdates: ReadonlyArray<MediaSuggestionEntry>,
  acceptedIds: Set<string>,
  rejectedById: Map<string, string>,
  allowEmptySpec: boolean,
  maxAllowedBytes: number,
  initialValidation: MediaYDocValidationResult,
): MediaYDocValidationResult {
  const workingMap = workingProbe.getMap<string>(MEDIA_YJS_MAP_NAMES.Suggestions);
  let lastValidation = initialValidation;
  for (const entry of existingUpdates) {
    if (workingMap.get(entry.SuggestionID) === entry.SerializedJson) {
      acceptedIds.add(entry.SuggestionID);
      continue;
    }
    const res = testSingleSuggestionOnProbe(workingProbe, entry, allowEmptySpec, maxAllowedBytes, false);
    if (res.Accepted) {
      workingMap.set(entry.SuggestionID, entry.SerializedJson);
      acceptedIds.add(entry.SuggestionID);
      lastValidation = res.Validation;
    } else {
      rejectedById.set(entry.SuggestionID, res.Validation.Errors[0] ?? 'Media suggestion validation failed.');
    }
  }
  return lastValidation;
}

function filterNewSuggestionAdditions(
  workingProbe: Y.Doc,
  newAdditions: ReadonlyArray<MediaSuggestionEntry>,
  acceptedIds: Set<string>,
  rejectedById: Map<string, string>,
  allowEmptySpec: boolean,
  maxAllowedBytes: number,
  initialValidation: MediaYDocValidationResult,
): MediaYDocValidationResult {
  const workingMap = workingProbe.getMap<string>(MEDIA_YJS_MAP_NAMES.Suggestions);
  let lastValidation = initialValidation;
  const prefixLen = findLargestValidSuggestionPrefix(workingProbe, newAdditions, allowEmptySpec, maxAllowedBytes);
  for (let i = 0; i < prefixLen; i++) {
    const entry = newAdditions[i];
    workingMap.set(entry.SuggestionID, entry.SerializedJson);
    acceptedIds.add(entry.SuggestionID);
  }
  if (prefixLen > 0) {
    lastValidation = validateProbeDocWithBudget(workingProbe, allowEmptySpec, maxAllowedBytes);
  }
  for (let i = prefixLen; i < newAdditions.length; i++) {
    const entry = newAdditions[i];
    const estimatedBytes = lastValidation.StateByteLength + MeasureUtf8ByteLength(entry.SerializedJson);
    if (i > prefixLen && estimatedBytes > maxAllowedBytes) {
      rejectedById.set(
        entry.SuggestionID,
        `Yjs Media state (${estimatedBytes}+ bytes) would exceed the ${maxAllowedBytes}-byte (${MEDIA_YJS_MAX_BYTES}-byte / 512 KiB) cap.`,
      );
      continue;
    }
    const res = testSingleSuggestionOnProbe(workingProbe, entry, allowEmptySpec, maxAllowedBytes, false);
    if (res.Accepted) {
      workingMap.set(entry.SuggestionID, entry.SerializedJson);
      acceptedIds.add(entry.SuggestionID);
      lastValidation = res.Validation;
    } else {
      rejectedById.set(entry.SuggestionID, res.Validation.Errors[0] ?? 'Media suggestion validation failed.');
    }
  }
  return lastValidation;
}

function filterSuggestionsIncrementally(
  sourceDoc: Y.Doc,
  orderedEntries: ReadonlyArray<MediaSuggestionEntry>,
  contentClean: ReadonlyArray<MediaSuggestionEntry>,
  deleteKeys: ReadonlyArray<string>,
  rejectedById: Map<string, string>,
  allowEmptySpec: boolean,
  maxAllowedBytes: number,
): FilterMediaSuggestionsResult {
  const workingProbe = cloneMediaYDocForProbe(sourceDoc);
  const acceptedIds = new Set<string>();
  try {
    const workingMap = workingProbe.getMap<string>(MEDIA_YJS_MAP_NAMES.Suggestions);
    for (const key of deleteKeys) {
      workingMap.delete(key);
    }
    let lastValidation = validateProbeDocWithBudget(workingProbe, allowEmptySpec, maxAllowedBytes);
    const baseValid = lastValidation.Valid;
    const effectiveDeleteKeys =
      baseValid || (deleteKeys.length > 0 && EvaluateMediaYDocRecovery(sourceDoc, workingProbe).IsRecovery)
        ? [...deleteKeys]
        : [];

    if (!baseValid) {
      lastValidation = filterSuggestionsOnInvalidBase(
        workingProbe,
        contentClean,
        acceptedIds,
        rejectedById,
        allowEmptySpec,
        maxAllowedBytes,
        lastValidation,
      );
    } else {
      const existingUpdates = contentClean.filter((entry) => workingMap.has(entry.SuggestionID));
      const newAdditions = contentClean.filter((entry) => !workingMap.has(entry.SuggestionID));
      lastValidation = filterExistingSuggestionUpdates(
        workingProbe,
        existingUpdates,
        acceptedIds,
        rejectedById,
        allowEmptySpec,
        maxAllowedBytes,
        lastValidation,
      );
      if (newAdditions.length > 0) {
        lastValidation = filterNewSuggestionAdditions(
          workingProbe,
          newAdditions,
          acceptedIds,
          rejectedById,
          allowEmptySpec,
          maxAllowedBytes,
          lastValidation,
        );
      }
    }

    return {
      AcceptedEntries: orderedEntries.filter((entry) => acceptedIds.has(entry.SuggestionID)),
      DeleteKeys: effectiveDeleteKeys,
      RejectedSuggestions: buildOrderedRejections(orderedEntries, rejectedById),
      Validation: lastValidation,
    };
  } finally {
    workingProbe.destroy();
  }
}

/**
 * Probes incoming suggestions against a cloned copy of `doc` using {@link ValidateMediaYDocState}
 * without mutating `doc`. Returns only the suggestions that keep the Media Y.Doc valid and within
 * the 512 KiB `MEDIA_YJS_MAX_BYTES` ceiling, along with per-suggestion rejection reasons for every
 * offending entry (HTML/SVG, `WordTimings`, base64/binary, malformed JSON, or cap overflow).
 */
export function FilterMediaSuggestionsForYDoc(
  doc: Y.Doc,
  entries: ReadonlyArray<MediaSuggestionEntry>,
  options?: FilterMediaSuggestionsOptions,
): FilterMediaSuggestionsResult {
  const orderedEntries = normalizeMediaSuggestionEntries(entries);
  const existingMap = doc.getMap<string>(MEDIA_YJS_MAP_NAMES.Suggestions);
  const incomingIds = new Set(orderedEntries.map((entry) => entry.SuggestionID));
  const deleteKeys =
    options?.Replace === true ? Array.from(existingMap.keys()).filter((key) => !incomingIds.has(key)) : [];
  const allowEmptySpec = !HasStructuredMediaProject(doc) && !hasLiveContentAtRoot(doc, 'content');
  const maxAllowedBytes = Math.max(0, MEDIA_YJS_MAX_BYTES - Math.max(0, options?.ReservedHeadroomBytes ?? 0));

  const fastProbe = probeSuggestionBatch(doc, orderedEntries, deleteKeys, allowEmptySpec, maxAllowedBytes);
  if (fastProbe.Validation.Valid) {
    return {
      AcceptedEntries: orderedEntries,
      DeleteKeys: deleteKeys,
      RejectedSuggestions: [],
      Validation: fastProbe.Validation,
    };
  }

  if (orderedEntries.length === 0) {
    return {
      AcceptedEntries: [],
      DeleteKeys: fastProbe.IsRecovery ? deleteKeys : [],
      RejectedSuggestions: [],
      Validation: fastProbe.Validation,
    };
  }

  const contentClean: MediaSuggestionEntry[] = [];
  const rejectedById = new Map<string, string>();
  for (const entry of orderedEntries) {
    const entryErrors = ValidateMediaSuggestionEntry(entry.SuggestionID, entry.SerializedJson);
    if (entryErrors.length > 0) {
      rejectedById.set(entry.SuggestionID, entryErrors[0]);
    } else {
      contentClean.push(entry);
    }
  }

  if (rejectedById.size > 0) {
    const cleanProbe = probeSuggestionBatch(doc, contentClean, deleteKeys, allowEmptySpec, maxAllowedBytes);
    if (cleanProbe.Validation.Valid) {
      return {
        AcceptedEntries: contentClean,
        DeleteKeys: deleteKeys,
        RejectedSuggestions: buildOrderedRejections(orderedEntries, rejectedById),
        Validation: cleanProbe.Validation,
      };
    }
    if (contentClean.length === 0) {
      return {
        AcceptedEntries: [],
        DeleteKeys: cleanProbe.IsRecovery ? deleteKeys : [],
        RejectedSuggestions: buildOrderedRejections(orderedEntries, rejectedById),
        Validation: cleanProbe.Validation,
      };
    }
  }

  return filterSuggestionsIncrementally(
    doc,
    orderedEntries,
    contentClean,
    deleteKeys,
    rejectedById,
    allowEmptySpec,
    maxAllowedBytes,
  );
}

/** Diagnostic snapshot used to determine whether a client edit reduces an existing post-merge Media violation. */
interface MediaYDocViolationMetrics {
  StateExcessBytes: number;
  SpecExcessBytes: number;
  AudioDurationExcessTicks: number;
  RawErrors: Set<string>;
  OtherSpecErrors: Set<string>;
  HasDisallowedRootMaps: boolean;
  HasReconstructedSpec: boolean;
}

/** Outcome of {@link EvaluateMediaYDocRecovery}. */
export interface MediaYDocRecoveryEvaluation {
  IsRecovery: boolean;
  Reason?: string;
}

function computeAudioDurationExcessTicks(spec: MediaProjectSpec | null): number {
  if (!spec || spec.MediaKind !== 'audio') {
    return 0;
  }
  const maxSec = spec.Audio.MaxDurationSeconds;
  if (typeof maxSec !== 'number' || !Number.isFinite(maxSec) || maxSec <= 0) {
    return 0;
  }
  const ticksPerSec =
    Number.isInteger(spec.TimebaseTicksPerSecond) && spec.TimebaseTicksPerSecond > 0
      ? spec.TimebaseTicksPerSecond
      : MEDIA_TICKS_PER_SECOND;
  const capTicks = Math.floor(maxSec * ticksPerSec);
  const timeline = ComputeMediaMasterTimeline(spec);
  return Math.max(0, ComputeAudioEffectiveDurationTicks(timeline) - capTicks);
}

function measureMediaYDocViolations(doc: Y.Doc): MediaYDocViolationMetrics {
  const stateBytes = Y.encodeStateAsUpdate(doc).byteLength;
  const hasDisallowedRootMaps =
    hasLiveContentAtRoot(doc, 'content') ||
    hasLiveContentAtRoot(doc, 'workflowDraft') ||
    hasLiveContentAtRoot(doc, 'slidesById') ||
    hasLiveContentAtRoot(doc, 'worksheetsById');

  const rawErrorList: string[] = [];
  scanRawYMapEntries(doc, rawErrorList);
  const rawErrors = new Set<string>(rawErrorList);

  const spec = ReadMediaProjectFromYDoc(doc);
  let specExcessBytes = 0;
  const otherSpecErrors = new Set<string>();
  if (spec) {
    const specResult = ValidateMediaProjectSpec(spec, { SkipSizeCapCheck: true });
    specExcessBytes = Math.max(0, specResult.SerializedByteLength - MEDIA_PROJECT_MAX_SERIALIZED_BYTES);
    for (const issue of specResult.Errors) {
      if (issue.Code !== 'PAYLOAD_TOO_LARGE' && issue.Code !== 'DURATION_EXCEEDS_CAP') {
        otherSpecErrors.add(`${issue.Code}:${issue.Path}:${issue.Message}`);
      }
    }
  }

  return {
    StateExcessBytes: Math.max(0, stateBytes - MEDIA_YJS_MAX_BYTES),
    SpecExcessBytes: specExcessBytes,
    AudioDurationExcessTicks: computeAudioDurationExcessTicks(spec),
    RawErrors: rawErrors,
    OtherSpecErrors: otherSpecErrors,
    HasDisallowedRootMaps: hasDisallowedRootMaps,
    HasReconstructedSpec: spec !== null,
  };
}

function isSubsetOf(candidate: ReadonlySet<string>, baseline: ReadonlySet<string>): boolean {
  for (const item of candidate) {
    if (!baseline.has(item)) {
      return false;
    }
  }
  return true;
}

/**
 * Evaluates whether transitioning a Media collaboration room from an already-invalid `beforeDoc`
 * (e.g. after a concurrent multi-instance relay merge exceeded `MaxDurationSeconds` or `512 KiB`)
 * to `afterDoc` strictly reduces at least one active violation without introducing any new
 * structural, cap, or prohibited-content errors.
 */
export function EvaluateMediaYDocRecovery(beforeDoc: Y.Doc, afterDoc: Y.Doc): MediaYDocRecoveryEvaluation {
  const before = measureMediaYDocViolations(beforeDoc);
  const after = measureMediaYDocViolations(afterDoc);

  if (!before.HasDisallowedRootMaps && after.HasDisallowedRootMaps) {
    return { IsRecovery: false, Reason: 'Recovery edit cannot introduce legacy text or non-Media maps.' };
  }
  if (before.HasReconstructedSpec && !after.HasReconstructedSpec) {
    return { IsRecovery: false, Reason: 'Recovery edit cannot corrupt MediaProjectSpec structure.' };
  }
  if (!isSubsetOf(after.RawErrors, before.RawErrors) || !isSubsetOf(after.OtherSpecErrors, before.OtherSpecErrors)) {
    return { IsRecovery: false, Reason: 'Recovery edit cannot introduce new validation or prohibited-content errors.' };
  }
  if (
    after.StateExcessBytes > before.StateExcessBytes ||
    after.SpecExcessBytes > before.SpecExcessBytes ||
    after.AudioDurationExcessTicks > before.AudioDurationExcessTicks
  ) {
    return { IsRecovery: false, Reason: 'Recovery edit must not worsen size or duration violations.' };
  }

  const reducedViolation =
    after.StateExcessBytes < before.StateExcessBytes ||
    after.SpecExcessBytes < before.SpecExcessBytes ||
    after.AudioDurationExcessTicks < before.AudioDurationExcessTicks ||
    after.RawErrors.size < before.RawErrors.size ||
    after.OtherSpecErrors.size < before.OtherSpecErrors.size;

  return reducedViolation
    ? { IsRecovery: true }
    : { IsRecovery: false, Reason: 'Edit does not reduce the active Media validation violation.' };
}

/** Surgically upserts one beat into `beatsById` without touching sibling beats. */
export function UpsertMediaBeatInYDoc(doc: Y.Doc, beat: MediaBeatSpec, origin = 'local'): void {
  doc.transact(() => {
    doc.getMap<string>(MEDIA_YJS_MAP_NAMES.BeatsById).set(beat.BeatID, JSON.stringify(sortJsonValue(beat)));
  }, origin);
}

/** Surgically updates one narration line's `Y.Text` using minimal prefix/suffix diffing. */
export function UpdateMediaNarrationLineTextInYDoc(
  doc: Y.Doc,
  lineId: string,
  nextText: string,
  origin = 'local',
): void {
  doc.transact(() => {
    const linesMap = doc.getMap<Y.Text>(MEDIA_YJS_MAP_NAMES.NarrationLinesById);
    const existing = linesMap.get(lineId);
    if (
      existing instanceof Y.Text &&
      !(existing instanceof Y.XmlText) &&
      !hasNonStringLiveYTextItems(existing)
    ) {
      applyTextDiff(existing, nextText);
    } else {
      const created = new Y.Text();
      if (nextText.length > 0) {
        created.insert(0, nextText);
      }
      linesMap.set(lineId, created);
    }
  }, origin);
}

/** Surgically upserts one narration line metadata record (e.g., BeatID/OrderKey reassignment). */
export function UpsertMediaNarrationLineMetaInYDoc(
  doc: Y.Doc,
  meta: MediaNarrationLineMeta,
  origin = 'local',
): void {
  doc.transact(() => {
    doc.getMap<string>(MEDIA_YJS_MAP_NAMES.LineMetaById).set(meta.LineID, JSON.stringify(sortJsonValue(meta)));
  }, origin);
}

/** Surgically upserts one speaker entry in `speakersById`. */
export function UpsertMediaSpeakerInYDoc(doc: Y.Doc, speaker: MediaSpeakerSpec, origin = 'local'): void {
  doc.transact(() => {
    doc.getMap<string>(MEDIA_YJS_MAP_NAMES.SpeakersById).set(speaker.SpeakerID, JSON.stringify(sortJsonValue(speaker)));
  }, origin);
}

/** Surgically upserts one audio track or cue entry in `audioTracksById`. */
export function UpsertMediaAudioTrackInYDoc(doc: Y.Doc, track: MediaAudioTrackSpec, origin = 'local'): void {
  doc.transact(() => {
    doc.getMap<string>(MEDIA_YJS_MAP_NAMES.AudioTracksById).set(track.TrackID, JSON.stringify(sortJsonValue(track)));
  }, origin);
}

/** Surgically upserts one image iteration entry in `iterationsById`. */
export function UpsertImageIterationInYDoc(doc: Y.Doc, iteration: ImageIterationSpec, origin = 'local'): void {
  doc.transact(() => {
    doc
      .getMap<string>(MEDIA_YJS_MAP_NAMES.IterationsById)
      .set(iteration.IterationID, JSON.stringify(sortJsonValue(iteration)));
  }, origin);
}

/** Surgically upserts one image variant entry in `variantsById`. */
export function UpsertImageVariantInYDoc(doc: Y.Doc, variant: ImageVariantSpec, origin = 'local'): void {
  doc.transact(() => {
    doc
      .getMap<string>(MEDIA_YJS_MAP_NAMES.VariantsById)
      .set(variant.VariantID, JSON.stringify(sortJsonValue(variant)));
  }, origin);
}

/** Surgically upserts one image region annotation inside `mediaMeta`. */
export function UpsertImageRegionAnnotationInYDoc(
  doc: Y.Doc,
  annotation: ImageRegionAnnotation,
  origin = 'local',
): void {
  doc.transact(() => {
    doc
      .getMap<string>(MEDIA_YJS_MAP_NAMES.MediaMeta)
      .set(`${REGION_ANNOTATION_PREFIX}${annotation.AnnotationID}`, JSON.stringify(sortJsonValue(annotation)));
  }, origin);
}

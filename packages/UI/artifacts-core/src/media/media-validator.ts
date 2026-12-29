/**
 * Strict payload validator for `MediaProjectSpec`.
 *
 * Enforces:
 * - Schema version (`'1.0'`), `MediaKind` discriminator, and integer tick timebase (`1000`)
 * - Serialized UTF-8 byte ceiling (`MEDIA_PROJECT_MAX_SERIALIZED_BYTES = 524_288`)
 * - Zero inline base64 media data URIs (`data:image/`, `data:video/`, `data:audio/`)
 * - Zero raw HTML source document blobs (`<!doctype html>`, `<html>`, `<script>`, etc.)
 * - Zero word-timing arrays (`WordTimings`) inside collaborative specs
 * - Valid fractional `OrderKey`s, non-negative integer ticks, and `[0..1]` image region bounds
 */

import { IsValidOrderKey } from './media-order-key.js';
import {
  MEDIA_PROJECT_MAX_SERIALIZED_BYTES,
  MEDIA_PROJECT_SPEC_VERSION,
  MEDIA_TICKS_PER_SECOND,
  type AudioProductionSpec,
  type ImageOutputFormat,
  type ImageProductionSpec,
  type MediaBeatSpec,
  type MediaKind,
  type MediaNarrationLineMeta,
  type MediaProjectSpec,
  type VideoProductionSpec,
} from './media-project-spec.js';
import { ComputeMediaMasterTimeline } from './media-timeline.js';

/** Machine-readable validation error code emitted by {@link ValidateMediaProjectSpec}. */
export type MediaValidationCode =
  | 'INVALID_ROOT'
  | 'INVALID_VERSION'
  | 'INVALID_MEDIA_KIND'
  | 'INVALID_TIMEBASE'
  | 'PAYLOAD_TOO_LARGE'
  | 'PROHIBITED_BASE64_MEDIA'
  | 'PROHIBITED_RAW_HTML'
  | 'PROHIBITED_WORD_TIMINGS'
  | 'INVALID_ORDER_KEY'
  | 'INVALID_TICKS'
  | 'INVALID_REGION_BOUNDS'
  | 'DURATION_EXCEEDS_CAP'
  | 'INVALID_FIELD';

/** Single validation finding reported by {@link ValidateMediaProjectSpec}. */
export interface MediaValidationIssue {
  Code: MediaValidationCode;
  Path: string;
  Message: string;
}

/** Structured result returned by {@link ValidateMediaProjectSpec}. */
export interface MediaValidationResult {
  Valid: boolean;
  Errors: MediaValidationIssue[];
  SerializedByteLength: number;
}

const VALID_MEDIA_KINDS: ReadonlySet<string> = new Set<MediaKind>(['image', 'video', 'audio']);
const VALID_IMAGE_FORMATS: ReadonlySet<string> = new Set<ImageOutputFormat>(['png', 'webp', 'svg']);
const VALID_IMAGE_EDIT_MODES: ReadonlySet<string> = new Set([
  'generate',
  'variation',
  'inpaint',
  'restyle',
]);
const VALID_IMAGE_STYLE_PRESETS: ReadonlySet<string> = new Set([
  'photorealistic',
  'editorial',
  'illustration',
  'isometric',
  'product-hero',
  'diagram-visual',
  'custom',
]);
const VALID_IMAGE_ASPECT_RATIOS: ReadonlySet<string> = new Set([
  '16:9',
  '1:1',
  '4:5',
  '9:16',
  '3:2',
  '21:9',
]);

const BASE64_MEDIA_URI_PATTERN = /data:(?:image|video|audio)\//i;
const RAW_HTML_DOCUMENT_PATTERN = /<!doctype\s+html\b|<\/?(?:html|head|body|script|style|iframe|svg)\b/i;
const PROHIBITED_BASE64_KEYS: ReadonlySet<string> = new Set([
  'inlinebase64',
  'database64',
  'imagebase64',
  'audiobase64',
  'videobase64',
  'binarybase64',
]);
const PROHIBITED_WORD_TIMING_KEYS: ReadonlySet<string> = new Set([
  'wordtimings',
  'word_timings',
]);

const MAX_SCAN_DEPTH = 32; // Recursion ceiling guarding against deeply nested adversarial JSON payloads

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Computes exact UTF-8 byte length of a string in both browser and Node environments. */
export function MeasureUtf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

/**
 * Returns `true` when `text` contains an inline base64 media data URI (`data:image/`,
 * `data:video/`, or `data:audio/`).
 */
export function ContainsProhibitedMediaDataUri(text: string): boolean {
  return BASE64_MEDIA_URI_PATTERN.test(text);
}

/**
 * Returns `true` when `text` contains raw HTML/SVG document source markup prohibited inside
 * collaborative `MediaProjectSpec` payloads.
 */
export function ContainsProhibitedRawHtmlBlob(text: string): boolean {
  return RAW_HTML_DOCUMENT_PATTERN.test(text);
}

function scanValueForProhibitedContent(
  value: unknown,
  path: string,
  errors: MediaValidationIssue[],
  depth: number,
): void {
  if (depth > MAX_SCAN_DEPTH) {
    errors.push({
      Code: 'INVALID_FIELD',
      Path: path,
      Message: `Nesting depth exceeds maximum allowed depth (${MAX_SCAN_DEPTH}).`,
    });
    return;
  }

  if (typeof value === 'string') {
    if (ContainsProhibitedMediaDataUri(value)) {
      errors.push({
        Code: 'PROHIBITED_BASE64_MEDIA',
        Path: path,
        Message: 'Inline base64 media data URIs (data:image/, data:video/, data:audio/) are forbidden; store binaries in MJ: Files and reference by FileID.',
      });
    }
    if (ContainsProhibitedRawHtmlBlob(value)) {
      errors.push({
        Code: 'PROHIBITED_RAW_HTML',
        Path: path,
        Message: 'Raw HTML/SVG source blobs are forbidden inside MediaProjectSpec.',
      });
    }
    return;
  }

  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      scanValueForProhibitedContent(value[i], `${path}[${i}]`, errors, depth + 1);
    }
    return;
  }

  if (!isPlainObject(value)) {
    return;
  }

  for (const [key, child] of Object.entries(value)) {
    const childPath = path ? `${path}.${key}` : key;
    const lowered = key.toLowerCase();

    if (PROHIBITED_WORD_TIMING_KEYS.has(lowered) && child !== undefined) {
      errors.push({
        Code: 'PROHIBITED_WORD_TIMINGS',
        Path: childPath,
        Message: 'Word-timing arrays are forbidden inside collaborative MediaProjectSpec; store timings in sidecar files.',
      });
      continue;
    }

    if (PROHIBITED_BASE64_KEYS.has(lowered) && typeof child === 'string' && child.trim().length > 0) {
      errors.push({
        Code: 'PROHIBITED_BASE64_MEDIA',
        Path: childPath,
        Message: `Inline base64 field "${key}" is forbidden; store binaries in MJ: Files and reference by FileID.`,
      });
      continue;
    }

    scanValueForProhibitedContent(child, childPath, errors, depth + 1);
  }
}

function validateNormalizedUnitCoord(
  value: unknown,
  path: string,
  errors: MediaValidationIssue[],
): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    errors.push({
      Code: 'INVALID_REGION_BOUNDS',
      Path: path,
      Message: 'Normalized image coordinate must be a finite number in [0, 1].',
    });
    return null;
  }
  return value;
}

function validateImageSpec(image: unknown, errors: MediaValidationIssue[]): void {
  if (!isPlainObject(image)) {
    errors.push({ Code: 'INVALID_FIELD', Path: 'Image', Message: 'Image production payload must be an object.' });
    return;
  }
  const typed = image as Partial<ImageProductionSpec>;
  validateImageBrief(typed.CreativeBrief, errors);
  validateImageIterations(typed.IterationsById, errors);
  validateImageVariants(typed.VariantsById, errors);
  validateImageAnnotations(typed.RegionAnnotations, errors);
}

function validateImageBrief(brief: unknown, errors: MediaValidationIssue[]): void {
  if (!isPlainObject(brief)) {
    errors.push({ Code: 'INVALID_FIELD', Path: 'Image.CreativeBrief', Message: 'CreativeBrief must be an object.' });
    return;
  }
  for (const field of ['Objective', 'Audience', 'Subject'] as const) {
    if (typeof brief[field] !== 'string') {
      errors.push({
        Code: 'INVALID_FIELD',
        Path: `Image.CreativeBrief.${field}`,
        Message: `${field} must be a string.`,
      });
    }
  }
  if (typeof brief.StylePreset !== 'string' || !VALID_IMAGE_STYLE_PRESETS.has(brief.StylePreset)) {
    errors.push({
      Code: 'INVALID_FIELD',
      Path: 'Image.CreativeBrief.StylePreset',
      Message: 'StylePreset must be a recognized image style preset.',
    });
  }
  if (typeof brief.AspectRatio !== 'string' || !VALID_IMAGE_ASPECT_RATIOS.has(brief.AspectRatio)) {
    errors.push({
      Code: 'INVALID_FIELD',
      Path: 'Image.CreativeBrief.AspectRatio',
      Message: 'AspectRatio must be a recognized aspect ratio.',
    });
  }
  if (typeof brief.OutputFormat !== 'string' || !VALID_IMAGE_FORMATS.has(brief.OutputFormat)) {
    errors.push({
      Code: 'INVALID_FIELD',
      Path: 'Image.CreativeBrief.OutputFormat',
      Message: 'OutputFormat must be one of png, webp, or svg.',
    });
  }
}

function validateImageIterations(iterations: unknown, errors: MediaValidationIssue[]): void {
  if (!isPlainObject(iterations)) {
    errors.push({ Code: 'INVALID_FIELD', Path: 'Image.IterationsById', Message: 'IterationsById must be an object map.' });
    return;
  }
  for (const [key, item] of Object.entries(iterations)) {
    const base = `Image.IterationsById.${key}`;
    if (!isPlainObject(item)) {
      errors.push({ Code: 'INVALID_FIELD', Path: base, Message: 'Iteration entry must be an object.' });
      continue;
    }
    if (typeof item.IterationID !== 'string' || item.IterationID.trim().length === 0) {
      errors.push({ Code: 'INVALID_FIELD', Path: `${base}.IterationID`, Message: 'IterationID must be a non-empty string.' });
    }
    if (!IsValidOrderKey(item.OrderKey as string)) {
      errors.push({ Code: 'INVALID_ORDER_KEY', Path: `${base}.OrderKey`, Message: 'Iteration OrderKey is invalid.' });
    }
    if (typeof item.Prompt !== 'string') {
      errors.push({ Code: 'INVALID_FIELD', Path: `${base}.Prompt`, Message: 'Iteration Prompt must be a string.' });
    }
    if (typeof item.EditMode !== 'string' || !VALID_IMAGE_EDIT_MODES.has(item.EditMode)) {
      errors.push({ Code: 'INVALID_FIELD', Path: `${base}.EditMode`, Message: 'Iteration EditMode is invalid.' });
    }
  }
}

function validateImageVariants(variants: unknown, errors: MediaValidationIssue[]): void {
  if (!isPlainObject(variants)) {
    errors.push({ Code: 'INVALID_FIELD', Path: 'Image.VariantsById', Message: 'VariantsById must be an object map.' });
    return;
  }
  for (const [key, item] of Object.entries(variants)) {
    const base = `Image.VariantsById.${key}`;
    if (!isPlainObject(item)) {
      errors.push({ Code: 'INVALID_FIELD', Path: base, Message: 'Variant entry must be an object.' });
      continue;
    }
    if (typeof item.VariantID !== 'string' || item.VariantID.trim().length === 0) {
      errors.push({ Code: 'INVALID_FIELD', Path: `${base}.VariantID`, Message: 'VariantID must be a non-empty string.' });
    }
    if (typeof item.IterationID !== 'string' || item.IterationID.trim().length === 0) {
      errors.push({ Code: 'INVALID_FIELD', Path: `${base}.IterationID`, Message: 'IterationID must be a non-empty string.' });
    }
    if (typeof item.Format !== 'string' || !VALID_IMAGE_FORMATS.has(item.Format)) {
      errors.push({ Code: 'INVALID_FIELD', Path: `${base}.Format`, Message: 'Variant Format must be png, webp, or svg.' });
    }
    if (typeof item.Width !== 'number' || !Number.isInteger(item.Width) || item.Width < 0) {
      errors.push({ Code: 'INVALID_FIELD', Path: `${base}.Width`, Message: 'Variant Width must be a non-negative integer.' });
    }
    if (typeof item.Height !== 'number' || !Number.isInteger(item.Height) || item.Height < 0) {
      errors.push({ Code: 'INVALID_FIELD', Path: `${base}.Height`, Message: 'Variant Height must be a non-negative integer.' });
    }
    if (typeof item.IsSelected !== 'boolean' || typeof item.IsPublished !== 'boolean') {
      errors.push({ Code: 'INVALID_FIELD', Path: base, Message: 'Variant IsSelected and IsPublished must be booleans.' });
    }
  }
}

function validateImageAnnotations(annotations: unknown, errors: MediaValidationIssue[]): void {
  if (!isPlainObject(annotations)) {
    errors.push({ Code: 'INVALID_FIELD', Path: 'Image.RegionAnnotations', Message: 'RegionAnnotations must be an object map.' });
    return;
  }
  for (const [key, item] of Object.entries(annotations)) {
    const base = `Image.RegionAnnotations.${key}`;
    if (!isPlainObject(item)) {
      errors.push({ Code: 'INVALID_FIELD', Path: base, Message: 'RegionAnnotation must be an object.' });
      continue;
    }
    if (typeof item.AnnotationID !== 'string' || item.AnnotationID.trim().length === 0) {
      errors.push({ Code: 'INVALID_FIELD', Path: `${base}.AnnotationID`, Message: 'AnnotationID must be a non-empty string.' });
    }
    if (typeof item.VariantID !== 'string' || item.VariantID.trim().length === 0) {
      errors.push({ Code: 'INVALID_FIELD', Path: `${base}.VariantID`, Message: 'VariantID must be a non-empty string.' });
    }
    const x = validateNormalizedUnitCoord(item.X, `${base}.X`, errors);
    const y = validateNormalizedUnitCoord(item.Y, `${base}.Y`, errors);
    if (item.Width !== undefined) {
      const w = validateNormalizedUnitCoord(item.Width, `${base}.Width`, errors);
      if (x !== null && w !== null && x + w > 1) {
        errors.push({ Code: 'INVALID_REGION_BOUNDS', Path: `${base}.Width`, Message: 'Region X + Width must not exceed 1.' });
      }
    }
    if (item.Height !== undefined) {
      const h = validateNormalizedUnitCoord(item.Height, `${base}.Height`, errors);
      if (y !== null && h !== null && y + h > 1) {
        errors.push({ Code: 'INVALID_REGION_BOUNDS', Path: `${base}.Height`, Message: 'Region Y + Height must not exceed 1.' });
      }
    }
  }
}

function validateTimelineCollections(
  prefix: 'Audio' | 'Video',
  beatsById: unknown,
  narrationLinesById: unknown,
  lineMetaById: unknown,
  speakersById: unknown,
  audioTracksById: unknown,
  errors: MediaValidationIssue[],
): void {
  if (!isPlainObject(beatsById)) {
    errors.push({ Code: 'INVALID_FIELD', Path: `${prefix}.BeatsById`, Message: 'BeatsById must be an object map.' });
  } else {
    for (const [key, raw] of Object.entries(beatsById)) {
      validateBeatEntry(`${prefix}.BeatsById.${key}`, raw, errors);
    }
  }

  if (!isPlainObject(narrationLinesById)) {
    errors.push({ Code: 'INVALID_FIELD', Path: `${prefix}.NarrationLinesById`, Message: 'NarrationLinesById must be an object map.' });
  } else {
    for (const [key, text] of Object.entries(narrationLinesById)) {
      if (typeof text !== 'string') {
        errors.push({ Code: 'INVALID_FIELD', Path: `${prefix}.NarrationLinesById.${key}`, Message: 'Narration line text must be a string.' });
      }
    }
  }

  if (!isPlainObject(lineMetaById)) {
    errors.push({ Code: 'INVALID_FIELD', Path: `${prefix}.LineMetaById`, Message: 'LineMetaById must be an object map.' });
  } else {
    for (const [key, raw] of Object.entries(lineMetaById)) {
      validateLineMetaEntry(`${prefix}.LineMetaById.${key}`, raw, errors);
    }
  }

  if (!isPlainObject(speakersById)) {
    errors.push({ Code: 'INVALID_FIELD', Path: `${prefix}.SpeakersById`, Message: 'SpeakersById must be an object map.' });
  }
  if (!isPlainObject(audioTracksById)) {
    errors.push({ Code: 'INVALID_FIELD', Path: `${prefix}.AudioTracksById`, Message: 'AudioTracksById must be an object map.' });
  } else {
    for (const [key, raw] of Object.entries(audioTracksById)) {
      if (!isPlainObject(raw)) {
        errors.push({ Code: 'INVALID_FIELD', Path: `${prefix}.AudioTracksById.${key}`, Message: 'AudioTrack entry must be an object.' });
        continue;
      }
      if (!IsValidOrderKey(raw.OrderKey as string)) {
        errors.push({ Code: 'INVALID_ORDER_KEY', Path: `${prefix}.AudioTracksById.${key}.OrderKey`, Message: 'AudioTrack OrderKey is invalid.' });
      }
      if (typeof raw.StartTicks !== 'number' || !Number.isInteger(raw.StartTicks) || raw.StartTicks < 0) {
        errors.push({ Code: 'INVALID_TICKS', Path: `${prefix}.AudioTracksById.${key}.StartTicks`, Message: 'StartTicks must be a non-negative integer.' });
      }
      if (
        raw.DurationTicks !== undefined &&
        (typeof raw.DurationTicks !== 'number' || !Number.isInteger(raw.DurationTicks) || raw.DurationTicks < 0)
      ) {
        errors.push({ Code: 'INVALID_TICKS', Path: `${prefix}.AudioTracksById.${key}.DurationTicks`, Message: 'DurationTicks must be a non-negative integer when provided.' });
      }
      if (raw.BeatGridTicks !== undefined) {
        if (
          !Array.isArray(raw.BeatGridTicks) ||
          !raw.BeatGridTicks.every((t) => typeof t === 'number' && Number.isInteger(t) && t >= 0)
        ) {
          errors.push({ Code: 'INVALID_TICKS', Path: `${prefix}.AudioTracksById.${key}.BeatGridTicks`, Message: 'BeatGridTicks must be an array of non-negative integers.' });
        }
      }
    }
  }
}

function validateBeatEntry(path: string, raw: unknown, errors: MediaValidationIssue[]): void {
  if (!isPlainObject(raw)) {
    errors.push({ Code: 'INVALID_FIELD', Path: path, Message: 'Beat entry must be an object.' });
    return;
  }
  const beat = raw as Partial<MediaBeatSpec>;
  if (typeof beat.BeatID !== 'string' || beat.BeatID.trim().length === 0) {
    errors.push({ Code: 'INVALID_FIELD', Path: `${path}.BeatID`, Message: 'BeatID must be a non-empty string.' });
  }
  if (!IsValidOrderKey(beat.OrderKey)) {
    errors.push({ Code: 'INVALID_ORDER_KEY', Path: `${path}.OrderKey`, Message: 'Beat OrderKey is invalid.' });
  }
  if (typeof beat.DurationTicks !== 'number' || !Number.isInteger(beat.DurationTicks) || beat.DurationTicks < 0) {
    errors.push({ Code: 'INVALID_TICKS', Path: `${path}.DurationTicks`, Message: 'Beat DurationTicks must be a non-negative integer.' });
  }
  if (
    beat.StartTicksOverride !== undefined &&
    (typeof beat.StartTicksOverride !== 'number' || !Number.isInteger(beat.StartTicksOverride) || beat.StartTicksOverride < 0)
  ) {
    errors.push({ Code: 'INVALID_TICKS', Path: `${path}.StartTicksOverride`, Message: 'Beat StartTicksOverride must be a non-negative integer when provided.' });
  }
}

function validateLineMetaEntry(path: string, raw: unknown, errors: MediaValidationIssue[]): void {
  if (!isPlainObject(raw)) {
    errors.push({ Code: 'INVALID_FIELD', Path: path, Message: 'LineMeta entry must be an object.' });
    return;
  }
  const meta = raw as Partial<MediaNarrationLineMeta>;
  if (typeof meta.LineID !== 'string' || meta.LineID.trim().length === 0) {
    errors.push({ Code: 'INVALID_FIELD', Path: `${path}.LineID`, Message: 'LineID must be a non-empty string.' });
  }
  if (typeof meta.BeatID !== 'string' || meta.BeatID.trim().length === 0) {
    errors.push({ Code: 'INVALID_FIELD', Path: `${path}.BeatID`, Message: 'BeatID must be a non-empty string.' });
  }
  if (!IsValidOrderKey(meta.OrderKey)) {
    errors.push({ Code: 'INVALID_ORDER_KEY', Path: `${path}.OrderKey`, Message: 'LineMeta OrderKey is invalid.' });
  }
  for (const tickField of ['StartTicks', 'DurationTicks', 'PauseBeforeTicks', 'PauseAfterTicks'] as const) {
    const v = meta[tickField];
    if (v !== undefined && (typeof v !== 'number' || !Number.isInteger(v) || v < 0)) {
      errors.push({
        Code: 'INVALID_TICKS',
        Path: `${path}.${tickField}`,
        Message: `${tickField} must be a non-negative integer when provided.`,
      });
    }
  }
}

function validateAudioSpec(spec: MediaProjectSpec, errors: MediaValidationIssue[]): void {
  if (spec.MediaKind !== 'audio') {
    return;
  }
  const audio = spec.Audio as unknown;
  if (!isPlainObject(audio)) {
    errors.push({ Code: 'INVALID_FIELD', Path: 'Audio', Message: 'Audio production payload must be an object.' });
    return;
  }
  const typed = audio as Partial<AudioProductionSpec>;
  if (!isPlainObject(typed.Brief)) {
    errors.push({ Code: 'INVALID_FIELD', Path: 'Audio.Brief', Message: 'Audio.Brief must be an object.' });
  }
  if (typeof typed.TargetLoudnessLufs !== 'number' || !Number.isFinite(typed.TargetLoudnessLufs)) {
    errors.push({ Code: 'INVALID_FIELD', Path: 'Audio.TargetLoudnessLufs', Message: 'TargetLoudnessLufs must be a finite number.' });
  }
  if (typeof typed.MaxDurationSeconds !== 'number' || !Number.isFinite(typed.MaxDurationSeconds) || typed.MaxDurationSeconds <= 0) {
    errors.push({ Code: 'INVALID_FIELD', Path: 'Audio.MaxDurationSeconds', Message: 'MaxDurationSeconds must be a positive number.' });
  }
  validateTimelineCollections(
    'Audio',
    typed.BeatsById,
    typed.NarrationLinesById,
    typed.LineMetaById,
    typed.SpeakersById,
    typed.AudioTracksById,
    errors,
  );
  if (
    errors.length === 0 &&
    typeof typed.MaxDurationSeconds === 'number' &&
    typed.MaxDurationSeconds > 0
  ) {
    const timeline = ComputeMediaMasterTimeline(spec);
    if (timeline.TotalDurationSeconds > typed.MaxDurationSeconds) {
      errors.push({
        Code: 'DURATION_EXCEEDS_CAP',
        Path: 'Audio.BeatsById',
        Message: `Derived audio duration (${timeline.TotalDurationSeconds.toFixed(2)}s) exceeds MaxDurationSeconds (${typed.MaxDurationSeconds}s).`,
      });
    }
  }
}

function validateVideoSpec(video: unknown, errors: MediaValidationIssue[]): void {
  if (!isPlainObject(video)) {
    errors.push({ Code: 'INVALID_FIELD', Path: 'Video', Message: 'Video production payload must be an object.' });
    return;
  }
  const typed = video as Partial<VideoProductionSpec>;
  if (!isPlainObject(typed.Brief)) {
    errors.push({ Code: 'INVALID_FIELD', Path: 'Video.Brief', Message: 'Video.Brief must be an object.' });
  } else if (
    typeof typed.Brief.TargetDurationTicks !== 'number' ||
    !Number.isInteger(typed.Brief.TargetDurationTicks) ||
    typed.Brief.TargetDurationTicks < 0
  ) {
    errors.push({
      Code: 'INVALID_TICKS',
      Path: 'Video.Brief.TargetDurationTicks',
      Message: 'TargetDurationTicks must be a non-negative integer.',
    });
  }
  validateTimelineCollections(
    'Video',
    typed.BeatsById,
    typed.NarrationLinesById,
    typed.LineMetaById,
    typed.SpeakersById,
    typed.AudioTracksById,
    errors,
  );
}

/**
 * Validates any candidate `MediaProjectSpec` payload, rejecting inline base64 data URIs,
 * raw HTML source blobs, word-timing arrays, payloads exceeding 512 KiB, and structural errors.
 */
export function ValidateMediaProjectSpec(input: unknown): MediaValidationResult {
  const errors: MediaValidationIssue[] = [];
  if (!isPlainObject(input)) {
    return {
      Valid: false,
      Errors: [{ Code: 'INVALID_ROOT', Path: '', Message: 'MediaProjectSpec must be a plain JSON object.' }],
      SerializedByteLength: 0,
    };
  }

  let serialized = '';
  try {
    serialized = JSON.stringify(input);
  } catch {
    return {
      Valid: false,
      Errors: [{ Code: 'INVALID_ROOT', Path: '', Message: 'MediaProjectSpec is not JSON-serializable.' }],
      SerializedByteLength: 0,
    };
  }

  const byteLength = MeasureUtf8ByteLength(serialized);
  if (byteLength > MEDIA_PROJECT_MAX_SERIALIZED_BYTES) {
    errors.push({
      Code: 'PAYLOAD_TOO_LARGE',
      Path: '',
      Message: `Serialized MediaProjectSpec (${byteLength} bytes) exceeds the ${MEDIA_PROJECT_MAX_SERIALIZED_BYTES}-byte (512 KiB) cap.`,
    });
  }

  if (input.SpecVersion !== MEDIA_PROJECT_SPEC_VERSION) {
    errors.push({
      Code: 'INVALID_VERSION',
      Path: 'SpecVersion',
      Message: `SpecVersion must be "${MEDIA_PROJECT_SPEC_VERSION}".`,
    });
  }

  if (typeof input.ProjectID !== 'string' || input.ProjectID.trim().length === 0) {
    errors.push({ Code: 'INVALID_FIELD', Path: 'ProjectID', Message: 'ProjectID must be a non-empty string.' });
  }
  if (typeof input.Title !== 'string') {
    errors.push({ Code: 'INVALID_FIELD', Path: 'Title', Message: 'Title must be a string.' });
  }
  if (input.TimebaseTicksPerSecond !== MEDIA_TICKS_PER_SECOND) {
    errors.push({
      Code: 'INVALID_TIMEBASE',
      Path: 'TimebaseTicksPerSecond',
      Message: `TimebaseTicksPerSecond must equal ${MEDIA_TICKS_PER_SECOND}.`,
    });
  }
  if (!isPlainObject(input.SourcesById)) {
    errors.push({ Code: 'INVALID_FIELD', Path: 'SourcesById', Message: 'SourcesById must be an object map.' });
  }
  if (!isPlainObject(input.DataBindingsById)) {
    errors.push({ Code: 'INVALID_FIELD', Path: 'DataBindingsById', Message: 'DataBindingsById must be an object map.' });
  }

  const kind = input.MediaKind;
  if (typeof kind !== 'string' || !VALID_MEDIA_KINDS.has(kind)) {
    errors.push({
      Code: 'INVALID_MEDIA_KIND',
      Path: 'MediaKind',
      Message: 'MediaKind must be one of "image", "video", or "audio".',
    });
  } else {
    scanValueForProhibitedContent(input, '', errors, 0);
    if (kind === 'image') {
      validateImageSpec(input.Image, errors);
    } else if (kind === 'audio') {
      validateAudioSpec(input as unknown as MediaProjectSpec, errors);
    } else if (kind === 'video') {
      validateVideoSpec(input.Video, errors);
    }
  }

  return {
    Valid: errors.length === 0,
    Errors: errors,
    SerializedByteLength: byteLength,
  };
}

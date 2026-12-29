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

const VALID_SOURCE_KINDS: ReadonlySet<string> = new Set([
  'artifact',
  'file',
  'url',
  'brand-asset',
  'query',
  'view',
  'other',
]);
const VALID_DATA_SOURCE_KINDS: ReadonlySet<string> = new Set([
  'Query',
  'View',
  'Artifact',
  'Inline',
]);
const VALID_AUDIO_TRACK_KINDS: ReadonlySet<string> = new Set([
  'music',
  'sfx',
  'ambience',
  'voice-bed',
]);

const BASE64_MEDIA_URI_PATTERN = /data:(?:image|video|audio)\//i;
const GENERIC_BASE64_DATA_URI_PATTERN = /data:[^,\s]{0,128};base64,/i;
const MIN_RAW_BASE64_STANDALONE_LENGTH = 256; // 256+ unbroken base64 chars (~192+ binary bytes) catches raw binary blobs while ignoring hashes/UUIDs
const STANDALONE_BASE64_PATTERN = /^[A-Za-z0-9+/_-]+={0,2}$/;
const EMBEDDED_BASE64_PATTERN = /(?:^|[\s,:;'"({[])([A-Za-z0-9+/_-]{512,}={0,2})(?:$|[\s,;'"})\]]|$)/;
const RAW_HTML_DOCTYPE_PATTERN = /<!doctype\s+html\b/i;
const RAW_HTML_PAIRED_TAG_PATTERN =
  /<(html|head|body|script|style|iframe|svg)\b[^>]*>[\s\S]*?<\/\1\s*>/i;
const RAW_HTML_ATTRIBUTED_TAG_PATTERN =
  /<(?:html|head|body|script|style|iframe|svg)\s+[a-z][a-z0-9:-]*\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)[^>]*>/i;
const RAW_HTML_NESTED_ROOT_PATTERN =
  /<(?:html|head|body)\b[^>]*>\s*<(?:head|body|meta|title|link|style|script|div|section|main|svg)\b/i;
const RAW_HTML_SELF_CLOSING_EXEC_PATTERN = /<(?:script|iframe)\b[^>]*\/\s*>/i;
const PROHIBITED_BASE64_KEYS: ReadonlySet<string> = new Set([
  'inlinebase64',
  'database64',
  'imagebase64',
  'audiobase64',
  'videobase64',
  'binarybase64',
  'base64',
  'base64data',
  'base64content',
  'b64',
  'b64_json',
  'b64json',
  'imagebytes',
  'audiobytes',
  'videobytes',
  'binarybytes',
  'rawbytes',
  'imagedata',
]);
const PROHIBITED_WORD_TIMING_KEYS: ReadonlySet<string> = new Set([
  'wordtimings',
  'word_timings',
]);

const ALLOWED_IMAGE_ITERATION_FIELDS: ReadonlySet<string> = new Set([
  'IterationID',
  'OrderKey',
  'ParentIterationID',
  'Prompt',
  'RevisedPrompt',
  'EditMode',
  'SourceVariantID',
  'MaskFileID',
  'ModelName',
  'Parameters',
  'CreatedAt',
  'DeletedAt',
]);
const ALLOWED_IMAGE_VARIANT_FIELDS: ReadonlySet<string> = new Set([
  'VariantID',
  'IterationID',
  'RenditionID',
  'FileID',
  'Width',
  'Height',
  'Format',
  'IsSelected',
  'IsPublished',
  'Label',
  'ReviewNotes',
  'Provenance',
  'CreatedAt',
  'DeletedAt',
]);
const ALLOWED_IMAGE_PROVENANCE_FIELDS: ReadonlySet<string> = new Set([
  'PromptRunID',
  'ModelID',
  'ModelName',
  'Seed',
  'Revision',
  'Cost',
  'C2PA',
]);
const ALLOWED_IMAGE_ANNOTATION_FIELDS: ReadonlySet<string> = new Set([
  'AnnotationID',
  'VariantID',
  'RenditionID',
  'X',
  'Y',
  'Width',
  'Height',
  'Label',
  'Note',
  'ConversationID',
  'CreatedAt',
  'DeletedAt',
]);
const ALLOWED_RENDITION_FIELDS: ReadonlySet<string> = new Set([
  'RenditionID',
  'FileID',
  'OutputArtifactVersionID',
  'RecipeKey',
  'Format',
  'Width',
  'Height',
  'DurationTicks',
  'SizeBytes',
  'Status',
  'CreatedAt',
  'DeletedAt',
]);

const MAX_SCAN_DEPTH = 32; // Recursion ceiling guarding against deeply nested adversarial JSON payloads

/** Options controlling how {@link ScanValueForProhibitedMediaContent} scans decoded JSON values. */
export interface ProhibitedContentScanOptions {
  /** Skip unbroken raw-base64 string checks (reserved for server-owned Yjs version-vector metadata). */
  SkipRawBase64RunCheck?: boolean;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Computes exact UTF-8 byte length of a string in both browser and Node environments. */
export function MeasureUtf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

/**
 * Returns `true` when `text` contains an inline media data URI (`data:image/`, `data:video/`,
 * `data:audio/`) or any base64-encoded data URI (`data:*;base64,`).
 */
export function ContainsProhibitedMediaDataUri(text: string): boolean {
  return BASE64_MEDIA_URI_PATTERN.test(text) || GENERIC_BASE64_DATA_URI_PATTERN.test(text);
}

/**
 * Returns `true` when `text` contains a long unbroken base64-alphabet payload (standalone
 * `>= 256` chars after stripping line breaks, or embedded `>= 512` chars) indicative of raw
 * binary bytes smuggled into a collaborative Media JSON field.
 */
export function ContainsProhibitedRawBase64Blob(text: string): boolean {
  if (text.length < MIN_RAW_BASE64_STANDALONE_LENGTH) {
    return false;
  }
  const compact = text.trim().replace(/[\r\n]+/g, '');
  if (compact.length >= MIN_RAW_BASE64_STANDALONE_LENGTH && STANDALONE_BASE64_PATTERN.test(compact)) {
    return true;
  }
  return EMBEDDED_BASE64_PATTERN.test(text);
}

/**
 * Returns `true` when `text` contains raw HTML/SVG document source markup (e.g., `<!doctype html>`,
 * a paired `<script>...</script>` / `<svg>...</svg>` / `<style>...</style>` / `<html>...</html>`
 * element, an attributed document/embed tag, or nested structural document tags), while permitting
 * ordinary prose mentioning a bare tag token like `"The <svg> chart overflows"`.
 */
export function ContainsProhibitedRawHtmlBlob(text: string): boolean {
  return (
    RAW_HTML_DOCTYPE_PATTERN.test(text) ||
    RAW_HTML_PAIRED_TAG_PATTERN.test(text) ||
    RAW_HTML_ATTRIBUTED_TAG_PATTERN.test(text) ||
    RAW_HTML_NESTED_ROOT_PATTERN.test(text) ||
    RAW_HTML_SELF_CLOSING_EXEC_PATTERN.test(text)
  );
}

/**
 * Recursively scans a decoded JSON value for prohibited inline base64 data URIs, raw base64
 * binary blobs, raw HTML/SVG markup documents, and word-timing keys.
 */
export function ScanValueForProhibitedMediaContent(
  value: unknown,
  path: string,
  options?: ProhibitedContentScanOptions,
): MediaValidationIssue[] {
  const issues: MediaValidationIssue[] = [];
  scanValueForProhibitedContent(value, path, issues, 0, options?.SkipRawBase64RunCheck === true);
  return issues;
}

function scanValueForProhibitedContent(
  value: unknown,
  path: string,
  errors: MediaValidationIssue[],
  depth: number,
  skipRawBase64RunCheck: boolean,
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
        Message: 'Inline base64/media data URIs (data:*;base64, data:image/, data:video/, data:audio/) are forbidden; store binaries in MJ: Files and reference by FileID.',
      });
    } else if (!skipRawBase64RunCheck && ContainsProhibitedRawBase64Blob(value)) {
      errors.push({
        Code: 'PROHIBITED_BASE64_MEDIA',
        Path: path,
        Message: 'Raw base64 binary payloads are forbidden inside MediaProjectSpec; store binaries in MJ: Files and reference by FileID.',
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
      scanValueForProhibitedContent(value[i], `${path}[${i}]`, errors, depth + 1, skipRawBase64RunCheck);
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

    const hasBase64Value =
      typeof child === 'string' ? child.trim().length > 0 : child !== undefined && child !== null;
    if (PROHIBITED_BASE64_KEYS.has(lowered) && hasBase64Value) {
      errors.push({
        Code: 'PROHIBITED_BASE64_MEDIA',
        Path: childPath,
        Message: `Inline base64/binary field "${key}" is forbidden; store binaries in MJ: Files and reference by FileID.`,
      });
      continue;
    }

    scanValueForProhibitedContent(child, childPath, errors, depth + 1, skipRawBase64RunCheck);
  }
}

function validateAllowedObjectKeys(
  record: Record<string, unknown>,
  allowedKeys: ReadonlySet<string>,
  basePath: string,
  recordLabel: string,
  errors: MediaValidationIssue[],
): void {
  for (const key of Object.keys(record)) {
    if (!allowedKeys.has(key)) {
      errors.push({
        Code: 'INVALID_FIELD',
        Path: `${basePath}.${key}`,
        Message: `Unexpected field "${key}" is not allowed on ${recordLabel}.`,
      });
    }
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

function validateDeletedAtField(
  value: unknown,
  basePath: string,
  errors: MediaValidationIssue[],
): void {
  if (value !== undefined && value !== null && typeof value !== 'string') {
    errors.push({
      Code: 'INVALID_FIELD',
      Path: `${basePath}.DeletedAt`,
      Message: 'DeletedAt must be a string, null, or undefined.',
    });
  }
}

function validateRecordIdMatchesKey(
  id: unknown,
  idField: string,
  mapKey: string,
  basePath: string,
  errors: MediaValidationIssue[],
): void {
  if (typeof id !== 'string' || id.trim().length === 0) {
    errors.push({
      Code: 'INVALID_FIELD',
      Path: `${basePath}.${idField}`,
      Message: `${idField} must be a non-empty string.`,
    });
    return;
  }
  if (id !== mapKey) {
    errors.push({
      Code: 'INVALID_FIELD',
      Path: `${basePath}.${idField}`,
      Message: `${idField} ("${id}") must match its map key ("${mapKey}").`,
    });
  }
}

function validateOptionalNonNegativeInt(
  value: unknown,
  path: string,
  fieldLabel: string,
  code: MediaValidationCode,
  errors: MediaValidationIssue[],
): void {
  if (value !== undefined && (typeof value !== 'number' || !Number.isInteger(value) || value < 0)) {
    errors.push({
      Code: code,
      Path: path,
      Message: `${fieldLabel} must be a non-negative integer when provided.`,
    });
  }
}

function validateSourcesMap(sourcesById: unknown, errors: MediaValidationIssue[]): void {
  if (!isPlainObject(sourcesById)) {
    errors.push({ Code: 'INVALID_FIELD', Path: 'SourcesById', Message: 'SourcesById must be an object map.' });
    return;
  }
  for (const [key, item] of Object.entries(sourcesById)) {
    const base = `SourcesById.${key}`;
    if (!isPlainObject(item)) {
      errors.push({ Code: 'INVALID_FIELD', Path: base, Message: 'Source entry must be an object.' });
      continue;
    }
    validateRecordIdMatchesKey(item.SourceID, 'SourceID', key, base, errors);
    validateDeletedAtField(item.DeletedAt, base, errors);
    if (item.OrderKey !== undefined && !IsValidOrderKey(item.OrderKey as string)) {
      errors.push({ Code: 'INVALID_ORDER_KEY', Path: `${base}.OrderKey`, Message: 'Source OrderKey is invalid.' });
    }
    if (typeof item.Kind !== 'string' || !VALID_SOURCE_KINDS.has(item.Kind)) {
      errors.push({ Code: 'INVALID_FIELD', Path: `${base}.Kind`, Message: 'Source Kind is invalid.' });
    }
    if (typeof item.Label !== 'string') {
      errors.push({ Code: 'INVALID_FIELD', Path: `${base}.Label`, Message: 'Source Label must be a string.' });
    }
  }
}

function validateDataBindingsMap(bindingsById: unknown, errors: MediaValidationIssue[]): void {
  if (!isPlainObject(bindingsById)) {
    errors.push({ Code: 'INVALID_FIELD', Path: 'DataBindingsById', Message: 'DataBindingsById must be an object map.' });
    return;
  }
  for (const [key, item] of Object.entries(bindingsById)) {
    const base = `DataBindingsById.${key}`;
    if (!isPlainObject(item)) {
      errors.push({ Code: 'INVALID_FIELD', Path: base, Message: 'DataBinding entry must be an object.' });
      continue;
    }
    validateRecordIdMatchesKey(item.BindingID, 'BindingID', key, base, errors);
    validateDeletedAtField(item.DeletedAt, base, errors);
    if (item.OrderKey !== undefined && !IsValidOrderKey(item.OrderKey as string)) {
      errors.push({ Code: 'INVALID_ORDER_KEY', Path: `${base}.OrderKey`, Message: 'DataBinding OrderKey is invalid.' });
    }
    if (typeof item.Key !== 'string' || item.Key.trim().length === 0) {
      errors.push({ Code: 'INVALID_FIELD', Path: `${base}.Key`, Message: 'DataBinding Key must be a non-empty string.' });
    }
    if (typeof item.SourceKind !== 'string' || !VALID_DATA_SOURCE_KINDS.has(item.SourceKind)) {
      errors.push({ Code: 'INVALID_FIELD', Path: `${base}.SourceKind`, Message: 'DataBinding SourceKind is invalid.' });
    }
  }
}

function validateRenditionsMap(renditionsById: unknown, errors: MediaValidationIssue[]): void {
  if (renditionsById === undefined) {
    return;
  }
  if (!isPlainObject(renditionsById)) {
    errors.push({ Code: 'INVALID_FIELD', Path: 'RenditionsById', Message: 'RenditionsById must be an object map when provided.' });
    return;
  }
  for (const [key, item] of Object.entries(renditionsById)) {
    const base = `RenditionsById.${key}`;
    if (!isPlainObject(item)) {
      errors.push({ Code: 'INVALID_FIELD', Path: base, Message: 'Rendition entry must be an object.' });
      continue;
    }
    validateAllowedObjectKeys(item, ALLOWED_RENDITION_FIELDS, base, 'MediaRenditionRef', errors);
    validateRecordIdMatchesKey(item.RenditionID, 'RenditionID', key, base, errors);
    validateDeletedAtField(item.DeletedAt, base, errors);
    validateOptionalNonNegativeInt(item.Width, `${base}.Width`, 'Width', 'INVALID_FIELD', errors);
    validateOptionalNonNegativeInt(item.Height, `${base}.Height`, 'Height', 'INVALID_FIELD', errors);
    validateOptionalNonNegativeInt(item.DurationTicks, `${base}.DurationTicks`, 'DurationTicks', 'INVALID_TICKS', errors);
    validateOptionalNonNegativeInt(item.SizeBytes, `${base}.SizeBytes`, 'SizeBytes', 'INVALID_FIELD', errors);
  }
}

function validateSlottedModulesMap(slottedById: unknown, errors: MediaValidationIssue[]): void {
  if (slottedById === undefined) {
    return;
  }
  if (!isPlainObject(slottedById)) {
    errors.push({ Code: 'INVALID_FIELD', Path: 'Video.SlottedModulesById', Message: 'SlottedModulesById must be an object map when provided.' });
    return;
  }
  for (const [key, item] of Object.entries(slottedById)) {
    const base = `Video.SlottedModulesById.${key}`;
    if (!isPlainObject(item)) {
      errors.push({ Code: 'INVALID_FIELD', Path: base, Message: 'SlottedModule entry must be an object.' });
      continue;
    }
    validateRecordIdMatchesKey(item.ModuleID, 'ModuleID', key, base, errors);
    validateDeletedAtField(item.DeletedAt, base, errors);
    if (typeof item.BeatKey !== 'string' || item.BeatKey.trim().length === 0) {
      errors.push({ Code: 'INVALID_FIELD', Path: `${base}.BeatKey`, Message: 'SlottedModule BeatKey must be a non-empty string.' });
    }
    if (typeof item.Name !== 'string' || item.Name.trim().length === 0) {
      errors.push({ Code: 'INVALID_FIELD', Path: `${base}.Name`, Message: 'SlottedModule Name must be a non-empty string.' });
    }
    if (!Array.isArray(item.SlotSchema)) {
      errors.push({ Code: 'INVALID_FIELD', Path: `${base}.SlotSchema`, Message: 'SlottedModule SlotSchema must be an array.' });
    }
    if (!isPlainObject(item.SlotValues)) {
      errors.push({ Code: 'INVALID_FIELD', Path: `${base}.SlotValues`, Message: 'SlottedModule SlotValues must be an object map.' });
    }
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
    validateAllowedObjectKeys(item, ALLOWED_IMAGE_ITERATION_FIELDS, base, 'ImageIterationSpec', errors);
    validateRecordIdMatchesKey(item.IterationID, 'IterationID', key, base, errors);
    validateDeletedAtField(item.DeletedAt, base, errors);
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
    validateAllowedObjectKeys(item, ALLOWED_IMAGE_VARIANT_FIELDS, base, 'ImageVariantSpec', errors);
    validateRecordIdMatchesKey(item.VariantID, 'VariantID', key, base, errors);
    validateDeletedAtField(item.DeletedAt, base, errors);
    if (item.Provenance !== undefined) {
      if (!isPlainObject(item.Provenance)) {
        errors.push({ Code: 'INVALID_FIELD', Path: `${base}.Provenance`, Message: 'Variant Provenance must be an object when provided.' });
      } else {
        validateAllowedObjectKeys(
          item.Provenance,
          ALLOWED_IMAGE_PROVENANCE_FIELDS,
          `${base}.Provenance`,
          'ImageVariantProvenance',
          errors,
        );
      }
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
    validateAllowedObjectKeys(item, ALLOWED_IMAGE_ANNOTATION_FIELDS, base, 'ImageRegionAnnotation', errors);
    validateRecordIdMatchesKey(item.AnnotationID, 'AnnotationID', key, base, errors);
    validateDeletedAtField(item.DeletedAt, base, errors);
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

function validateSpeakersMap(
  prefix: 'Audio' | 'Video',
  speakersById: unknown,
  errors: MediaValidationIssue[],
): void {
  if (!isPlainObject(speakersById)) {
    errors.push({ Code: 'INVALID_FIELD', Path: `${prefix}.SpeakersById`, Message: 'SpeakersById must be an object map.' });
    return;
  }
  for (const [key, raw] of Object.entries(speakersById)) {
    const base = `${prefix}.SpeakersById.${key}`;
    if (!isPlainObject(raw)) {
      errors.push({ Code: 'INVALID_FIELD', Path: base, Message: 'Speaker entry must be an object.' });
      continue;
    }
    validateRecordIdMatchesKey(raw.SpeakerID, 'SpeakerID', key, base, errors);
    validateDeletedAtField(raw.DeletedAt, base, errors);
    if (typeof raw.Name !== 'string') {
      errors.push({ Code: 'INVALID_FIELD', Path: `${base}.Name`, Message: 'Speaker Name must be a string.' });
    }
    if (typeof raw.Provider !== 'string') {
      errors.push({ Code: 'INVALID_FIELD', Path: `${base}.Provider`, Message: 'Speaker Provider must be a string.' });
    }
    if (typeof raw.VoiceID !== 'string') {
      errors.push({ Code: 'INVALID_FIELD', Path: `${base}.VoiceID`, Message: 'Speaker VoiceID must be a string.' });
    }
    if (
      raw.SpeakingRate !== undefined &&
      (typeof raw.SpeakingRate !== 'number' || !Number.isFinite(raw.SpeakingRate) || raw.SpeakingRate <= 0)
    ) {
      errors.push({
        Code: 'INVALID_FIELD',
        Path: `${base}.SpeakingRate`,
        Message: 'Speaker SpeakingRate must be a finite positive number when provided.',
      });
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
      validateBeatEntry(`${prefix}.BeatsById.${key}`, key, raw, errors);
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
      validateLineMetaEntry(`${prefix}.LineMetaById.${key}`, key, raw, errors);
    }
  }

  validateSpeakersMap(prefix, speakersById, errors);

  if (!isPlainObject(audioTracksById)) {
    errors.push({ Code: 'INVALID_FIELD', Path: `${prefix}.AudioTracksById`, Message: 'AudioTracksById must be an object map.' });
  } else {
    for (const [key, raw] of Object.entries(audioTracksById)) {
      const base = `${prefix}.AudioTracksById.${key}`;
      if (!isPlainObject(raw)) {
        errors.push({ Code: 'INVALID_FIELD', Path: base, Message: 'AudioTrack entry must be an object.' });
        continue;
      }
      validateRecordIdMatchesKey(raw.TrackID, 'TrackID', key, base, errors);
      validateDeletedAtField(raw.DeletedAt, base, errors);
      if (typeof raw.Kind !== 'string' || !VALID_AUDIO_TRACK_KINDS.has(raw.Kind)) {
        errors.push({ Code: 'INVALID_FIELD', Path: `${base}.Kind`, Message: 'AudioTrack Kind is invalid.' });
      }
      if (!IsValidOrderKey(raw.OrderKey as string)) {
        errors.push({ Code: 'INVALID_ORDER_KEY', Path: `${base}.OrderKey`, Message: 'AudioTrack OrderKey is invalid.' });
      }
      validateOptionalNonNegativeInt(raw.StartTicks, `${base}.StartTicks`, 'StartTicks', 'INVALID_TICKS', errors);
      validateOptionalNonNegativeInt(
        raw.OffsetInBeatTicks,
        `${base}.OffsetInBeatTicks`,
        'OffsetInBeatTicks',
        'INVALID_TICKS',
        errors,
      );
      if (raw.StartTicks === undefined && raw.OffsetInBeatTicks === undefined) {
        errors.push({
          Code: 'INVALID_TICKS',
          Path: `${base}.StartTicks`,
          Message: 'AudioTrack must specify StartTicks or beat-relative OffsetInBeatTicks.',
        });
      }
      if (
        raw.OffsetInBeatTicks !== undefined &&
        (typeof raw.BeatID !== 'string' || raw.BeatID.trim().length === 0)
      ) {
        errors.push({
          Code: 'INVALID_FIELD',
          Path: `${base}.BeatID`,
          Message: 'AudioTrack OffsetInBeatTicks requires a non-empty BeatID.',
        });
      }
      validateOptionalNonNegativeInt(raw.DurationTicks, `${base}.DurationTicks`, 'DurationTicks', 'INVALID_TICKS', errors);
      if (raw.BeatGridTicks !== undefined) {
        if (
          !Array.isArray(raw.BeatGridTicks) ||
          !raw.BeatGridTicks.every((t) => typeof t === 'number' && Number.isInteger(t) && t >= 0)
        ) {
          errors.push({ Code: 'INVALID_TICKS', Path: `${base}.BeatGridTicks`, Message: 'BeatGridTicks must be an array of non-negative integers.' });
        }
      }
    }
  }
}

function validateBeatEntry(path: string, mapKey: string, raw: unknown, errors: MediaValidationIssue[]): void {
  if (!isPlainObject(raw)) {
    errors.push({ Code: 'INVALID_FIELD', Path: path, Message: 'Beat entry must be an object.' });
    return;
  }
  const beat = raw as Partial<MediaBeatSpec>;
  validateRecordIdMatchesKey(beat.BeatID, 'BeatID', mapKey, path, errors);
  validateDeletedAtField(beat.DeletedAt, path, errors);
  if (typeof beat.Label !== 'string') {
    errors.push({ Code: 'INVALID_FIELD', Path: `${path}.Label`, Message: 'Beat Label must be a string.' });
  }
  if (!IsValidOrderKey(beat.OrderKey)) {
    errors.push({ Code: 'INVALID_ORDER_KEY', Path: `${path}.OrderKey`, Message: 'Beat OrderKey is invalid.' });
  }
  if (typeof beat.DurationTicks !== 'number' || !Number.isInteger(beat.DurationTicks) || beat.DurationTicks < 0) {
    errors.push({ Code: 'INVALID_TICKS', Path: `${path}.DurationTicks`, Message: 'Beat DurationTicks must be a non-negative integer.' });
  }
  validateOptionalNonNegativeInt(beat.GapBeforeTicks, `${path}.GapBeforeTicks`, 'Beat GapBeforeTicks', 'INVALID_TICKS', errors);
  validateOptionalNonNegativeInt(
    beat.StartTicksOverride,
    `${path}.StartTicksOverride`,
    'Beat StartTicksOverride',
    'INVALID_TICKS',
    errors,
  );
}

function validateLineMetaEntry(path: string, mapKey: string, raw: unknown, errors: MediaValidationIssue[]): void {
  if (!isPlainObject(raw)) {
    errors.push({ Code: 'INVALID_FIELD', Path: path, Message: 'LineMeta entry must be an object.' });
    return;
  }
  const meta = raw as Partial<MediaNarrationLineMeta>;
  validateRecordIdMatchesKey(meta.LineID, 'LineID', mapKey, path, errors);
  validateDeletedAtField(meta.DeletedAt, path, errors);
  if (typeof meta.BeatID !== 'string' || meta.BeatID.trim().length === 0) {
    errors.push({ Code: 'INVALID_FIELD', Path: `${path}.BeatID`, Message: 'BeatID must be a non-empty string.' });
  }
  if (!IsValidOrderKey(meta.OrderKey)) {
    errors.push({ Code: 'INVALID_ORDER_KEY', Path: `${path}.OrderKey`, Message: 'LineMeta OrderKey is invalid.' });
  }
  for (const tickField of [
    'StartTicks',
    'OffsetInBeatTicks',
    'DurationTicks',
    'PauseBeforeTicks',
    'PauseAfterTicks',
  ] as const) {
    validateOptionalNonNegativeInt(meta[tickField], `${path}.${tickField}`, tickField, 'INVALID_TICKS', errors);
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
  validateSlottedModulesMap(typed.SlottedModulesById, errors);
}

/**
 * Validates any candidate `MediaProjectSpec` payload, rejecting inline base64 data URIs,
 * raw HTML source blobs, word-timing arrays, payloads exceeding 512 KiB, and structural errors.
 * Guaranteed never to throw on malformed or adversarial inputs.
 */
export function ValidateMediaProjectSpec(input: unknown): MediaValidationResult {
  try {
    return validateMediaProjectSpecInternal(input);
  } catch (err) {
    return {
      Valid: false,
      Errors: [
        {
          Code: 'INVALID_ROOT',
          Path: '',
          Message: `Unexpected validation failure: ${err instanceof Error ? err.message : String(err)}`,
        },
      ],
      SerializedByteLength: 0,
    };
  }
}

function validateMediaProjectSpecInternal(input: unknown): MediaValidationResult {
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
  validateSourcesMap(input.SourcesById, errors);
  validateDataBindingsMap(input.DataBindingsById, errors);
  validateRenditionsMap(input.RenditionsById, errors);

  const kind = input.MediaKind;
  if (typeof kind !== 'string' || !VALID_MEDIA_KINDS.has(kind)) {
    errors.push({
      Code: 'INVALID_MEDIA_KIND',
      Path: 'MediaKind',
      Message: 'MediaKind must be one of "image", "video", or "audio".',
    });
  } else {
    scanValueForProhibitedContent(input, '', errors, 0, false);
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

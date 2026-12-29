/**
 * Per-beat slotted visual module contracts for Video Studio compositions (`MJVideo.OnFrame(t)`).
 *
 * Allows frontier Loop Agent scenes and deterministic fast-path templates to expose strongly-typed
 * editable slots (`SlotSchema` + `SlotValues`) that update deterministically without re-invoking
 * LLMs on copy/metric/color tweaks.
 */

import {
  ContainsProhibitedMediaDataUri,
  ContainsProhibitedRawHtmlBlob,
} from '@memberjunction/artifacts-core';

/** Supported primitive or array value assigned to a beat module slot. */
export type BeatSlotValue = string | number | boolean | null | Array<string | number>;

/** Declared data type for a single slot in {@link SlottedBeatModuleSpec.SlotSchema}. */
export type BeatSlotType =
  | 'text'
  | 'number'
  | 'color'
  | 'asset'
  | 'data-binding'
  | 'boolean'
  | 'enum';

/** Declarative definition for one editable parameter exposed by a per-beat visual module. */
export interface BeatSlotDefinition {
  /** Stable slot identifier referenced in `SlotValues` and Suggesting View proposals. */
  Key: string;
  /** Human-readable inspector label for this slot. */
  Label: string;
  /** Data type controlling validation and UI editor rendering. */
  Type: BeatSlotType;
  /** Whether a non-null, non-empty value must be supplied before rendering. */
  Required?: boolean;
  /** Optional editorial guidance explaining how this slot affects the beat frame. */
  Description?: string;
  /** Optional fallback value used when `SlotValues[Key]` is omitted. */
  DefaultValue?: BeatSlotValue;
  /** Allowed choices when `Type === 'enum'`. */
  AllowedValues?: Array<string | number>;
  /** Inclusive lower bound when `Type === 'number'`. */
  Min?: number;
  /** Inclusive upper bound when `Type === 'number'`. */
  Max?: number;
  /** Maximum character count when `Type === 'text'`. */
  MaxLength?: number;
}

/** Map from slot `Key` to its bound value for a single beat module instance. */
export type BeatSlotValueMap = Record<string, BeatSlotValue>;

/** Template fast-path category or custom frontier `MJVideo.OnFrame(t)` module identifier. */
export type SlottedBeatTemplateKind = 'custom' | 'title' | 'statement' | 'kpi-chart' | 'slide';

/**
 * Per-beat slotted module specification binding a beat's runtime `MJVideo.OnFrame(t)` scene
 * to a declarative `SlotSchema` and editable `SlotValues` (strictly zero inline HTML/base64).
 */
export interface SlottedBeatModuleSpec {
  /** Stable unique identifier for this module instance. */
  ModuleID: string;
  /** Owning beat identifier (`VideoBeat.Key` / `MediaBeatSpec.BeatID`). */
  BeatKey: string;
  /** Human-readable name shown in the beat inspector. */
  Name: string;
  /** Optional summary of the visual module's layout and animation behavior. */
  Description?: string;
  /** Runtime animation hook contract (defaults to `'MJVideo.OnFrame'`). */
  RuntimeHook?: 'MJVideo.OnFrame';
  /** Distinguishes custom Loop Agent modules from deterministic fast-path templates. */
  TemplateKind?: SlottedBeatTemplateKind;
  /** Declarative list of editable slots exposed by this beat module. */
  SlotSchema: BeatSlotDefinition[];
  /** Current values assigned to the module's slots. */
  SlotValues: BeatSlotValueMap;
  /** Relative composition entry file path (never inline HTML source). */
  EntryFile?: string;
}

const VALID_SLOT_TYPES: ReadonlySet<string> = new Set<BeatSlotType>([
  'text',
  'number',
  'color',
  'asset',
  'data-binding',
  'boolean',
  'enum',
]);

function validateSingleSlotValue(def: BeatSlotDefinition, value: BeatSlotValue | undefined, errors: string[]): void {
  const effective = value === undefined ? def.DefaultValue : value;
  if (effective === undefined || effective === null || (typeof effective === 'string' && effective.trim().length === 0)) {
    if (def.Required) {
      errors.push(`Slot "${def.Key}" is required.`);
    }
    return;
  }

  if (typeof effective === 'string') {
    if (ContainsProhibitedMediaDataUri(effective)) {
      errors.push(`Slot "${def.Key}" cannot contain an inline base64 media data URI.`);
      return;
    }
    if (ContainsProhibitedRawHtmlBlob(effective)) {
      errors.push(`Slot "${def.Key}" cannot contain raw HTML/SVG source markup.`);
      return;
    }
  }

  validateSlotTypeConstraint(def, effective, errors);
}

function validateSlotTypeConstraint(def: BeatSlotDefinition, value: BeatSlotValue, errors: string[]): void {
  if (def.Type === 'text' || def.Type === 'color' || def.Type === 'asset' || def.Type === 'data-binding') {
    if (typeof value !== 'string') {
      errors.push(`Slot "${def.Key}" expects a string (${def.Type}).`);
      return;
    }
    if (def.Type === 'text' && typeof def.MaxLength === 'number' && value.length > def.MaxLength) {
      errors.push(`Slot "${def.Key}" exceeds MaxLength (${def.MaxLength}).`);
    }
    return;
  }

  if (def.Type === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      errors.push(`Slot "${def.Key}" expects a finite number.`);
      return;
    }
    if (typeof def.Min === 'number' && value < def.Min) {
      errors.push(`Slot "${def.Key}" (${value}) is below Min (${def.Min}).`);
    }
    if (typeof def.Max === 'number' && value > def.Max) {
      errors.push(`Slot "${def.Key}" (${value}) exceeds Max (${def.Max}).`);
    }
    return;
  }

  if (def.Type === 'boolean') {
    if (typeof value !== 'boolean') {
      errors.push(`Slot "${def.Key}" expects a boolean.`);
    }
    return;
  }

  if (def.Type === 'enum') {
    const allowed = def.AllowedValues ?? [];
    if (
      (typeof value !== 'string' && typeof value !== 'number') ||
      (allowed.length > 0 && !allowed.includes(value))
    ) {
      errors.push(`Slot "${def.Key}" value "${String(value)}" is not in AllowedValues.`);
    }
  }
}

/**
 * Validates a {@link SlottedBeatModuleSpec}, checking duplicate slot keys, required values,
 * value types/ranges, and rejecting inline base64 or HTML payloads.
 */
export function ValidateSlottedBeatModule(moduleSpec: SlottedBeatModuleSpec): string[] {
  const errors: string[] = [];
  if (!moduleSpec.ModuleID?.trim()) {
    errors.push('ModuleID must be a non-empty string.');
  }
  if (!moduleSpec.BeatKey?.trim()) {
    errors.push('BeatKey must be a non-empty string.');
  }
  if (!moduleSpec.Name?.trim()) {
    errors.push('Name must be a non-empty string.');
  }
  if (moduleSpec.EntryFile && ContainsProhibitedRawHtmlBlob(moduleSpec.EntryFile)) {
    errors.push('EntryFile must be a relative path, not inline HTML.');
  }

  const seenKeys = new Set<string>();
  for (const def of moduleSpec.SlotSchema ?? []) {
    if (!def.Key?.trim()) {
      errors.push('Every BeatSlotDefinition must specify a non-empty Key.');
      continue;
    }
    if (seenKeys.has(def.Key)) {
      errors.push(`Duplicate slot Key "${def.Key}" in module "${moduleSpec.ModuleID}".`);
      continue;
    }
    seenKeys.add(def.Key);
    if (!VALID_SLOT_TYPES.has(def.Type)) {
      errors.push(`Unsupported slot Type "${String(def.Type)}" on slot "${def.Key}".`);
      continue;
    }
    validateSingleSlotValue(def, moduleSpec.SlotValues?.[def.Key], errors);
  }

  return errors;
}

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
import type {
  BeatSlotDefinition,
  BeatSlotType,
  BeatSlotValue,
  BeatSlotValueMap,
  SlottedBeatModuleSpec,
  SlottedBeatTemplateKind,
} from './video-generation-spec.js';

export type {
  BeatSlotDefinition,
  BeatSlotType,
  BeatSlotValue,
  BeatSlotValueMap,
  SlottedBeatModuleSpec,
  SlottedBeatTemplateKind,
};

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

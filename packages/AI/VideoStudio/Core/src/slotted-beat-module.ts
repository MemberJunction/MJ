/**
 * Per-beat slotted visual module contracts and deterministic hydration helpers for Video Studio
 * compositions (`MJVideo.OnFrame(t)`).
 *
 * Allows frontier Loop Agent scenes and deterministic fast-path templates to expose strongly-typed
 * editable slots (`SlotSchema` + `SlotValues`) that hydrate and re-render deterministically without
 * invoking LLMs on copy, KPI, or color edits and without disturbing untouched beat modules.
 */

import {
  ContainsProhibitedMediaDataUri,
  ContainsProhibitedRawHtmlBlob,
} from '@memberjunction/artifacts-core';
import type { RenderCompositionFile, RenderProjectBundle } from './render-contract.js';
import type {
  BeatSlotDefinition,
  BeatSlotType,
  BeatSlotValue,
  BeatSlotValueMap,
  SlottedBeatModuleSpec,
  SlottedBeatTemplateKind,
  VideoGenerationSpec,
} from './video-generation-spec.js';

export type {
  BeatSlotDefinition,
  BeatSlotType,
  BeatSlotValue,
  BeatSlotValueMap,
  SlottedBeatModuleSpec,
  SlottedBeatTemplateKind,
};

/** Bundle-relative path where `WithBeatSlots` stages the frozen `window.MJBeatSlots` runtime script. */
export const MJ_BEAT_SLOTS_SCRIPT_PATH = 'mj/beat-slots.js';

const VALID_SLOT_TYPES: ReadonlySet<string> = new Set<BeatSlotType>([
  'text',
  'number',
  'color',
  'asset',
  'data-binding',
  'boolean',
  'enum',
]);

/** Single targeted slot edit applied deterministically to a beat module without LLM invocation. */
export interface BeatSlotEdit {
  /** Target `SlottedBeatModuleSpec.ModuleID` (optional when `BeatKey` uniquely identifies the module). */
  ModuleID?: string;
  /** Target `VideoBeat.Key` / `SlottedBeatModuleSpec.BeatKey` (optional when `ModuleID` is provided). */
  BeatKey?: string;
  /** Partial map of slot keys to updated values validated against the module's `SlotSchema`. */
  SlotValues: Partial<BeatSlotValueMap>;
}

/** Deterministic hydration outcome returned by {@link HydrateSlottedBeatModule}. */
export interface HydratedSlottedBeatModuleResult {
  Valid: boolean;
  Errors: string[];
  Module: SlottedBeatModuleSpec;
  ResolvedValues: BeatSlotValueMap;
  DefaultsApplied: string[];
  HydratedSource?: string;
  ModuleDigest: string;
}

/** Non-mutating edit result returned by {@link ApplyBeatSlotEdits}. */
export interface ApplyBeatSlotEditsResult {
  Valid: boolean;
  Errors: string[];
  Spec: VideoGenerationSpec;
  UpdatedModuleIDs: string[];
  TouchedBeatKeys: string[];
  PreservedBeatKeys: string[];
  /** Always `false` — deterministic slot hydration never requires LLM recomposition. */
  RequiresLlmRecompose: false;
}

/** Optional deterministic source hydration options for {@link HydrateSlottedBeatModule}. */
export interface HydrateSlottedBeatModuleOptions {
  /** Optional partial slot overrides applied on top of `moduleSpec.SlotValues`. */
  Overrides?: Partial<BeatSlotValueMap>;
  /** Optional beat module HTML/JS source to hydrate in-place (`{{slot:Key}}` and slot JSON markers). */
  TemplateSource?: string;
}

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

function escapeHtmlText(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeInlineJsonScript(value: unknown): string {
  return JSON.stringify(value ?? {})
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function computeCanonicalModuleDigest(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  let h3 = 0x9e3779b9;
  let h4 = 0x85ebca6b;
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (code + i), 0x85ebca6b) >>> 0;
    h3 = Math.imul(h3 ^ (code ^ (i * 31)), 0xc2b2ae35) >>> 0;
    h4 = Math.imul(h4 ^ ((code << 5) ^ i), 0x27d4eb2f) >>> 0;
  }
  return [h1, h2, h3, h4].map((n) => n.toString(16).padStart(8, '0')).join('');
}

function formatSlotValueForHtml(value: BeatSlotValue | undefined): string {
  if (value === undefined || value === null) {
    return '';
  }
  if (Array.isArray(value)) {
    return escapeHtmlText(value.map((item) => String(item)).join(', '));
  }
  return escapeHtmlText(String(value));
}

function hydrateInlineSlotValueBlocks(source: string, resolvedValues: BeatSlotValueMap): string {
  const jsonPayload = escapeInlineJsonScript(resolvedValues);
  const replacement = `/*__MJ_SLOT_VALUES_START__*/${jsonPayload}/*__MJ_SLOT_VALUES_END__*/`;
  return source.replace(
    /\/\*__MJ_SLOT_VALUES_START__\*\/[\s\S]*?\/\*__MJ_SLOT_VALUES_END__\*\//g,
    () => replacement,
  );
}

function hydrateTemplateSourceText(source: string, resolvedValues: BeatSlotValueMap): string {
  const withPlaceholders = source.replace(/\{\{\s*slot:([A-Za-z0-9_.-]+)\s*\}\}/g, (_match, rawKey: string) => {
    if (!Object.prototype.hasOwnProperty.call(resolvedValues, rawKey)) {
      return '';
    }
    return formatSlotValueForHtml(resolvedValues[rawKey]);
  });
  return hydrateInlineSlotValueBlocks(withPlaceholders, resolvedValues);
}

/**
 * Deterministically merges slot defaults, current module `SlotValues`, and optional `Overrides`,
 * validates every slot against `SlotSchema`, and optionally hydrates `TemplateSource` without
 * calling any LLM.
 */
export function HydrateSlottedBeatModule(
  moduleSpec: SlottedBeatModuleSpec,
  options?: HydrateSlottedBeatModuleOptions,
): HydratedSlottedBeatModuleResult {
  const cloned = structuredClone(moduleSpec);
  const overrides = options?.Overrides;
  const schemaByKey = new Map<string, BeatSlotDefinition>();
  for (const def of cloned.SlotSchema ?? []) {
    if (def?.Key) {
      schemaByKey.set(def.Key, def);
    }
  }

  const errors: string[] = [];
  const mergedValues: BeatSlotValueMap = { ...(cloned.SlotValues ?? {}) };
  if (overrides) {
    for (const [key, val] of Object.entries(overrides)) {
      if (schemaByKey.size > 0 && !schemaByKey.has(key)) {
        errors.push(`Unknown slot "${key}" on module "${cloned.ModuleID}".`);
        continue;
      }
      if (val !== undefined) {
        mergedValues[key] = structuredClone(val);
      }
    }
  }

  const defaultsApplied: string[] = [];
  const resolvedValues: BeatSlotValueMap = {};
  for (const def of cloned.SlotSchema ?? []) {
    if (!def?.Key) {
      continue;
    }
    const existing = mergedValues[def.Key];
    if (existing !== undefined) {
      resolvedValues[def.Key] = structuredClone(existing);
    } else if (def.DefaultValue !== undefined) {
      resolvedValues[def.Key] = structuredClone(def.DefaultValue);
      defaultsApplied.push(def.Key);
    }
  }
  for (const [key, val] of Object.entries(mergedValues)) {
    if (!Object.prototype.hasOwnProperty.call(resolvedValues, key) && val !== undefined) {
      resolvedValues[key] = structuredClone(val);
    }
  }

  const hydratedModule: SlottedBeatModuleSpec = {
    ...cloned,
    RuntimeHook: cloned.RuntimeHook ?? 'MJVideo.OnFrame',
    SlotValues: resolvedValues,
  };
  errors.push(...ValidateSlottedBeatModule(hydratedModule));

  const hydratedSource =
    typeof options?.TemplateSource === 'string' && errors.length === 0
      ? hydrateTemplateSourceText(options.TemplateSource, resolvedValues)
      : undefined;

  const sortedEntries = Object.keys(resolvedValues)
    .sort()
    .map((k) => [k, resolvedValues[k]]);
  const digest = computeCanonicalModuleDigest(
    JSON.stringify([hydratedModule.ModuleID, hydratedModule.BeatKey, hydratedModule.TemplateKind ?? 'custom', sortedEntries]),
  );

  return {
    Valid: errors.length === 0,
    Errors: errors,
    Module: hydratedModule,
    ResolvedValues: resolvedValues,
    DefaultsApplied: defaultsApplied,
    ...(hydratedSource !== undefined ? { HydratedSource: hydratedSource } : {}),
    ModuleDigest: digest,
  };
}

function findMatchingSlottedModule(
  modulesById: Record<string, SlottedBeatModuleSpec>,
  edit: BeatSlotEdit,
): { ModuleID: string; Module: SlottedBeatModuleSpec } | null {
  const requestedModuleId = edit.ModuleID?.trim();
  if (requestedModuleId && modulesById[requestedModuleId]) {
    return { ModuleID: requestedModuleId, Module: modulesById[requestedModuleId] };
  }
  const requestedBeatKey = edit.BeatKey?.trim();
  if (requestedBeatKey) {
    for (const [moduleId, mod] of Object.entries(modulesById)) {
      if (mod && mod.BeatKey === requestedBeatKey) {
        return { ModuleID: moduleId, Module: mod };
      }
    }
  }
  return null;
}

/**
 * Generates the self-contained classic browser script (`mj/beat-slots.js`) exposing deeply frozen
 * `window.MJBeatSlots` (indexed by `ModuleID` and `ByBeatKey[BeatKey]`) plus `window.mjSlot(...)`
 * so `MJVideo.OnFrame(t)` beat modules read updated slot edits deterministically without LLMs.
 */
export function BuildBeatSlotsRuntimeScript(
  modulesById: Readonly<Record<string, SlottedBeatModuleSpec>>,
): string {
  const byModuleId: Record<string, BeatSlotValueMap> = {};
  const byBeatKey: Record<string, BeatSlotValueMap> = {};

  for (const [moduleId, mod] of Object.entries(modulesById ?? {})) {
    if (!mod) {
      continue;
    }
    const hydrated = HydrateSlottedBeatModule(mod);
    const values = hydrated.ResolvedValues;
    byModuleId[moduleId] = values;
    if (mod.BeatKey?.trim()) {
      byBeatKey[mod.BeatKey.trim()] = values;
    }
  }

  const payloadJson = escapeInlineJsonScript({
    ByModuleID: byModuleId,
    ByBeatKey: byBeatKey,
  });

  return [
    '(function(w) {',
    '  "use strict";',
    '  function deepFreeze(obj) {',
    '    if (obj === null || typeof obj !== "object" || Object.isFrozen(obj)) return obj;',
    '    Object.freeze(obj);',
    '    var keys = Object.keys(obj);',
    '    for (var i = 0; i < keys.length; i++) {',
    '      deepFreeze(obj[keys[i]]);',
    '    }',
    '    return obj;',
    '  }',
    `  var store = deepFreeze(${payloadJson});`,
    '  function readSlot(moduleOrBeatKey, slotKey, fallback) {',
    '    var bucket = store.ByModuleID[moduleOrBeatKey] || store.ByBeatKey[moduleOrBeatKey];',
    '    if (bucket && Object.prototype.hasOwnProperty.call(bucket, slotKey) && bucket[slotKey] !== undefined) {',
    '      return bucket[slotKey];',
    '    }',
    '    return fallback;',
    '  }',
    '  Object.defineProperty(w, "MJBeatSlots", { value: store, writable: false, configurable: true, enumerable: true });',
    '  w.mjSlot = readSlot;',
    '})(typeof window !== "undefined" ? window : globalThis);',
    '',
  ].join('\n');
}

function injectBeatSlotsScriptTag(html: string): string {
  const escapedScriptPath = MJ_BEAT_SLOTS_SCRIPT_PATH.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const scriptSrcRe = new RegExp(`<script\\b[^>]*\\bsrc\\s*=\\s*["']${escapedScriptPath}["']`, 'i');
  if (scriptSrcRe.test(html)) {
    return html;
  }
  const tag = `<script src="${MJ_BEAT_SLOTS_SCRIPT_PATH}"></script>`;
  const headCloseMatch = /<\/head>/i.exec(html);
  if (headCloseMatch && headCloseMatch.index !== undefined) {
    return `${html.slice(0, headCloseMatch.index)}${tag}\n${html.slice(headCloseMatch.index)}`;
  }
  const bodyOpenMatch = /<body\b[^>]*>/i.exec(html);
  if (bodyOpenMatch && bodyOpenMatch.index !== undefined) {
    const insertAt = bodyOpenMatch.index + bodyOpenMatch[0].length;
    return `${html.slice(0, insertAt)}\n${tag}${html.slice(insertAt)}`;
  }
  return `${tag}\n${html}`;
}

/**
 * Stages `mj/beat-slots.js` into a {@link RenderProjectBundle}, injects `<script src="mj/beat-slots.js">`
 * into the entry HTML, and deterministically hydrates any matching slotted module `EntryFile`s in `bundle.Files`.
 */
export function WithBeatSlots(
  bundle: RenderProjectBundle,
  modulesById: Readonly<Record<string, SlottedBeatModuleSpec>> | undefined,
): RenderProjectBundle {
  if (!modulesById || Object.keys(modulesById).length === 0) {
    return bundle;
  }

  const runtimeScript = BuildBeatSlotsRuntimeScript(modulesById);
  const hydratedByEntryFile = new Map<string, BeatSlotValueMap>();
  for (const mod of Object.values(modulesById)) {
    if (!mod?.EntryFile?.trim()) {
      continue;
    }
    const hydrated = HydrateSlottedBeatModule(mod);
    if (hydrated.Valid) {
      const entryKey = mod.EntryFile.trim();
      const existing = hydratedByEntryFile.get(entryKey);
      hydratedByEntryFile.set(entryKey, existing ? { ...existing, ...hydrated.ResolvedValues } : hydrated.ResolvedValues);
    }
  }

  const nextFiles: RenderCompositionFile[] = bundle.Files
    .filter((f) => f.Path !== MJ_BEAT_SLOTS_SCRIPT_PATH)
    .map((f) => {
      let nextContent = f.Content;
      const matchedValues = hydratedByEntryFile.get(f.Path.trim());
      if (matchedValues) {
        nextContent = hydrateTemplateSourceText(nextContent, matchedValues);
      }
      if (f.Path === bundle.EntryFile) {
        nextContent = injectBeatSlotsScriptTag(nextContent);
      }
      return { Path: f.Path, Content: nextContent };
    });

  nextFiles.push({
    Path: MJ_BEAT_SLOTS_SCRIPT_PATH,
    Content: runtimeScript,
  });

  return {
    ...bundle,
    Files: nextFiles,
  };
}

/**
 * Deterministically applies one or more human/agent slot edits to a `VideoGenerationSpec`,
 * updating `MediaExtensions.SlottedModulesById`, `MediaExtensions.BeatSlotsByKey`, and only the
 * touched beat modules' files + `mj/beat-slots.js` inside `Output.Source`, while preserving every
 * untouched beat module byte-for-byte with zero LLM calls.
 */
export function ApplyBeatSlotEdits(
  spec: VideoGenerationSpec,
  edits: ReadonlyArray<BeatSlotEdit>,
): ApplyBeatSlotEditsResult {
  const specCopy = structuredClone(spec);
  const modulesById = specCopy.MediaExtensions?.SlottedModulesById;

  if (!modulesById || Object.keys(modulesById).length === 0) {
    return {
      Valid: false,
      Errors: ['Spec has no MediaExtensions.SlottedModulesById to edit.'],
      Spec: specCopy,
      UpdatedModuleIDs: [],
      TouchedBeatKeys: [],
      PreservedBeatKeys: (specCopy.Beats ?? []).map((b) => b.Key),
      RequiresLlmRecompose: false,
    };
  }

  if (!Array.isArray(edits) || edits.length === 0) {
    return {
      Valid: true,
      Errors: [],
      Spec: specCopy,
      UpdatedModuleIDs: [],
      TouchedBeatKeys: [],
      PreservedBeatKeys: (specCopy.Beats ?? []).map((b) => b.Key),
      RequiresLlmRecompose: false,
    };
  }

  const errors: string[] = [];
  const updatedModuleIds: string[] = [];
  const touchedBeatKeys = new Set<string>();
  const hydratedByEntryFile = new Map<string, BeatSlotValueMap>();

  for (const edit of edits) {
    const match = findMatchingSlottedModule(modulesById, edit);
    if (!match) {
      errors.push(
        `Slotted beat module not found for ModuleID="${edit.ModuleID ?? ''}" / BeatKey="${edit.BeatKey ?? ''}".`,
      );
      continue;
    }

    const hydrated = HydrateSlottedBeatModule(match.Module, { Overrides: edit.SlotValues });
    if (!hydrated.Valid) {
      errors.push(...hydrated.Errors);
      continue;
    }

    modulesById[match.ModuleID] = hydrated.Module;
    if (!updatedModuleIds.includes(match.ModuleID)) {
      updatedModuleIds.push(match.ModuleID);
    }
    touchedBeatKeys.add(hydrated.Module.BeatKey);

    specCopy.MediaExtensions!.BeatSlotsByKey = specCopy.MediaExtensions!.BeatSlotsByKey ?? {};
    specCopy.MediaExtensions!.BeatSlotsByKey[hydrated.Module.BeatKey] = {
      ...(specCopy.MediaExtensions!.BeatSlotsByKey[hydrated.Module.BeatKey] ?? {}),
      SlotModuleID: match.ModuleID,
      SlotValues: structuredClone(hydrated.ResolvedValues) as Record<string, unknown>,
    };

    if (hydrated.Module.EntryFile?.trim()) {
      const entryKey = hydrated.Module.EntryFile.trim();
      const existingEntryValues = hydratedByEntryFile.get(entryKey);
      hydratedByEntryFile.set(
        entryKey,
        existingEntryValues ? { ...existingEntryValues, ...hydrated.ResolvedValues } : hydrated.ResolvedValues,
      );
    }
  }

  if (errors.length > 0) {
    return {
      Valid: false,
      Errors: errors,
      Spec: structuredClone(spec),
      UpdatedModuleIDs: [],
      TouchedBeatKeys: [],
      PreservedBeatKeys: (spec.Beats ?? []).map((b) => b.Key),
      RequiresLlmRecompose: false,
    };
  }

  // Deterministically refresh mj/beat-slots.js and idempotent inline slot-value blocks inside
  // Output.Source while keeping `{{slot:Key}}` template tokens intact so subsequent edits re-hydrate
  // cleanly at bundle time via `WithBeatSlots`.
  if (specCopy.Output?.Source) {
    const runtimeScript = BuildBeatSlotsRuntimeScript(modulesById);
    for (const source of Object.values(specCopy.Output.Source)) {
      if (!source || !source.Files) {
        continue;
      }
      source.Files[MJ_BEAT_SLOTS_SCRIPT_PATH] = runtimeScript;
      for (const [entryFile, values] of hydratedByEntryFile.entries()) {
        if (typeof source.Files[entryFile] === 'string') {
          source.Files[entryFile] = hydrateInlineSlotValueBlocks(source.Files[entryFile], values);
        }
      }
      const rootEntry = source.EntryFile?.trim() || 'index.html';
      if (typeof source.Files[rootEntry] === 'string') {
        source.Files[rootEntry] = injectBeatSlotsScriptTag(source.Files[rootEntry]);
      }
    }
  }

  const allBeatKeys = new Set<string>([
    ...(specCopy.Beats ?? []).map((b) => b.Key),
    ...Object.values(modulesById).map((m) => m.BeatKey),
  ]);
  const preservedBeatKeys = Array.from(allBeatKeys).filter((key) => !touchedBeatKeys.has(key));

  return {
    Valid: true,
    Errors: [],
    Spec: specCopy,
    UpdatedModuleIDs: updatedModuleIds,
    TouchedBeatKeys: Array.from(touchedBeatKeys),
    PreservedBeatKeys: preservedBeatKeys,
    RequiresLlmRecompose: false,
  };
}

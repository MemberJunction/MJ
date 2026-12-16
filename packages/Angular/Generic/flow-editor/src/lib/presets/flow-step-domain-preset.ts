/**
 * @fileoverview Domain step presets — the extension seam that lets any package (an Open App, a
 * vertical module, a host) add ready-made steps to the Flow editor's palette without the editor
 * knowing that package exists.
 *
 * A preset is NOT a new step type. It is a named, pre-configured instance of one of the runtime's
 * existing step types ("Send Nurture Email" = an `Action` step with its configuration filled in,
 * "Wait For Reply" = an `External` step with its domain set). That is deliberate: the compiler,
 * dispatcher and validator only know the base types, so a preset can never produce a step the
 * runtime cannot run.
 *
 * ## Contributing presets
 *
 * Either register a provider class through MJ's ClassFactory (discovered automatically, the usual
 * pattern for anything an Open App contributes):
 *
 * ```typescript
 * @RegisterClass(FlowStepDomainPresetProvider, 'Marketing')
 * export class MarketingFlowPresets extends FlowStepDomainPresetProvider {
 *   public GetPresets(): FlowStepDomainPreset[] {
 *     return [{ Key: 'marketing.wait-for-reply', Domain: 'Marketing', Label: 'Wait for Reply',
 *               Icon: 'fa-reply', Color: 'var(--mj-brand-primary)', BaseStepType: 'External',
 *               DefaultConfiguration: { domain: 'email-reply' } }];
 *   }
 * }
 * ```
 *
 * or register individual presets imperatively with {@link FlowStepDomainPresetRegistry.Register}.
 *
 * ## Persistence
 *
 * A step created from a preset stores the preset's key under `Configuration.domainPreset`. Every
 * runtime reader of step configuration ignores keys it does not know, and the editor uses the key
 * only to restore the preset's icon, colour and label badge. A preset that is later unregistered
 * simply renders as its base step type — the step keeps working.
 *
 * @module @memberjunction/ng-flow-editor
 */
import type { MJAIAgentStepEntity } from '@memberjunction/core-entities';
import { BaseSingleton, MJGlobal } from '@memberjunction/global';
import type { FlowNodePort, FlowNodeTypeConfig } from '../interfaces/flow-types';

/**
 * The runtime step types a preset may specialize — exactly the types the Flow → task-graph compiler
 * (`CompileFlowToTaskGraph`) can run, minus `Decision`:
 *
 * - `Custom` is excluded because the compiler REJECTS it (`UnsupportedStepType`): a preset of it
 *   would put a step on the canvas that can never run.
 * - `Decision` is excluded because its configuration (keys, questions, state) is validated strictly
 *   and is unique per flow, so a palette template cannot pre-fill it safely.
 *
 * Checked at runtime too ({@link ValidateFlowStepDomainPreset}): a provider written in plain
 * JavaScript, or one built against an older type, cannot smuggle in an arbitrary string.
 */
export const FLOW_STEP_PRESET_BASE_TYPES = [
  'Action',
  'Sub-Agent',
  'Prompt',
  'Human',
  'External',
  'Wait',
  'ForEach',
  'While',
] as const satisfies ReadonlyArray<MJAIAgentStepEntity['StepType']>;

/** A runtime step type a preset may specialize (see {@link FLOW_STEP_PRESET_BASE_TYPES}). */
export type FlowStepDomainPresetBaseType = (typeof FLOW_STEP_PRESET_BASE_TYPES)[number];

/** Whether a value is one of the {@link FLOW_STEP_PRESET_BASE_TYPES}. */
export function IsFlowStepPresetBaseType(value: unknown): value is FlowStepDomainPresetBaseType {
  return FLOW_STEP_PRESET_BASE_TYPES.some(t => t === value);
}

/**
 * A Wait step's moment fields — exactly the names the Flow compiler copies onto the task-graph wait
 * (`until`, `durationSeconds`); any other key is dropped by the compiler. The runtime requires
 * EXACTLY ONE kind: an absolute moment or a duration.
 */
const WAIT_UNTIL_KEYS: ReadonlyArray<string> = ['until'];
const WAIT_DURATION_KEYS: ReadonlyArray<string> = ['durationSeconds'];

/**
 * Wait keys authors reach for that the compiler silently ignores, each mapped to the key to use.
 * A preset carrying one would compile to the base step's inherited duration, not the one written.
 */
const WAIT_UNSUPPORTED_KEYS: ReadonlyMap<string, string> = new Map([['duration', 'durationSeconds']]);

/**
 * `until` may name a value on the payload the step is reached with: `payload.` followed by at least
 * ONE non-empty dot-separated segment. Bare `payload` (the whole payload object — never a moment) and
 * empty segments (`payload.`, `payload..at`, `payload.at.`) are refused.
 */
const WAIT_UNTIL_PAYLOAD_PATH = /^payload(?:\.[^.\s]+)+$/;

/**
 * An ISO-8601 calendar date, optionally with a time and offset (`2027-01-01`, `2027-01-01T09:30:00Z`,
 * `2027-01-01T09:30:00.000+02:00`), with each component captured. `Date.parse` alone is too lenient —
 * it accepts `"1"` or `"March 3"`, and silently ROLLS impossible dates over (`2027-02-30` becomes
 * March 2) — so the shape is matched first and every calendar component is then range-checked.
 */
const ISO_8601_TIMESTAMP = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:Z|[+-](\d{2}):?(\d{2}))?)?$/;

/** Largest hour a clock time may carry — ISO-8601's `24:00` end-of-day form is refused, so 23. */
const MAX_HOUR = 23;
/** Largest minute a clock time may carry (0–59). */
const MAX_MINUTE = 59;
/** Largest second a clock time may carry — leap seconds (`:60`) are refused, so 59. */
const MAX_SECOND = 59;
/** Largest month number (December). */
const MAX_MONTH = 12;

/** Days in `month` (1-based) of `year`, from the proleptic Gregorian calendar (`Date.UTC` day 0 = last day of the previous month). */
function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/**
 * Whether `value` is an ISO-8601 timestamp whose every component names a real calendar moment:
 * month 1–12, a day that exists in that month (leap years included), hour 0–23, minute and second
 * 0–59, and an offset of at most 23:59.
 */
function isValidISOCalendarTimestamp(value: string): boolean {
  const match = ISO_8601_TIMESTAMP.exec(value);
  if (!match) return false;
  const [, yearText, monthText, dayText, hourText, minuteText, secondText, offsetHourText, offsetMinuteText] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  if (month < 1 || month > MAX_MONTH || day < 1 || day > daysInMonth(year, month)) return false;
  const withinMax = (text: string | undefined, max: number) => text === undefined || Number(text) <= max;
  if (!withinMax(hourText, MAX_HOUR) || !withinMax(minuteText, MAX_MINUTE) || !withinMax(secondText, MAX_SECOND)) return false;
  if (!withinMax(offsetHourText, MAX_HOUR) || !withinMax(offsetMinuteText, MAX_MINUTE)) return false;
  return !Number.isNaN(Date.parse(value));
}

/** Whether `value` is a non-blank ISO-8601 timestamp or a `payload.<path>` the runtime resolves to one. */
function isValidWaitUntil(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (WAIT_UNTIL_PAYLOAD_PATH.test(trimmed)) return true;
  return isValidISOCalendarTimestamp(trimmed);
}

/** Whether `value` is a usable wait length: a finite number of seconds greater than zero. */
function isValidWaitDurationSeconds(value: unknown): boolean {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

/** The problems with a Wait preset's timing fields, empty when valid. */
function validateWaitConfiguration(cfg: Record<string, unknown>): string[] {
  const problems: string[] = [];
  for (const [unsupported, supported] of WAIT_UNSUPPORTED_KEYS) {
    if (unsupported in cfg) {
      problems.push(`A Wait preset cannot set "${unsupported}" — the Flow compiler ignores it. Use "${supported}" (a number of seconds) instead.`);
    }
  }
  const setsUntil = WAIT_UNTIL_KEYS.some(k => k in cfg);
  const setsDuration = WAIT_DURATION_KEYS.some(k => k in cfg);
  if (setsUntil && setsDuration) {
    problems.push('A Wait preset must set either "until" or a duration ("durationSeconds"), not both.');
  }
  if (setsUntil && !isValidWaitUntil(cfg['until'])) {
    problems.push(`A Wait preset's "until" must be an ISO-8601 timestamp (e.g. "2027-01-01T00:00:00Z") or "payload.<path>" (got ${JSON.stringify(cfg['until']) ?? 'undefined'}).`);
  }
  if (setsDuration && !isValidWaitDurationSeconds(cfg['durationSeconds'])) {
    problems.push(`A Wait preset's "durationSeconds" must be a finite number of seconds greater than zero (got ${String(cfg['durationSeconds'])}).`);
  }
  return problems;
}

/** A ready-made, pre-configured step contributed to the palette. */
export interface FlowStepDomainPreset {
  /** Globally unique key, namespaced by the contributor (e.g. `marketing.send-nurture-email`). */
  Key: string;
  /** Palette category the preset appears under (e.g. `Marketing`). */
  Domain: string;
  /** Palette label, and the default name of a step created from it. */
  Label: string;
  /** Tooltip / properties-panel description. */
  Description?: string;
  /** Font Awesome icon class (e.g. `fa-envelope-open-text`). */
  Icon: string;
  /** Accent colour — a semantic token such as `var(--mj-brand-primary)` (hex is accepted but discouraged). */
  Color: string;
  /** The runtime step type this preset specializes. */
  BaseStepType: FlowStepDomainPresetBaseType;
  /** Name given to a newly created step; defaults to {@link Label}. */
  DefaultStepName?: string;
  /** Configuration merged into the new step's `Configuration` JSON (over the base type's defaults). */
  DefaultConfiguration?: Record<string, unknown>;
  /** Palette ordering inside its domain (ascending); ties fall back to label order. */
  Sequence?: number;
}

/**
 * Base class for ClassFactory-registered preset providers. Register a subclass with
 * `@RegisterClass(FlowStepDomainPresetProvider, '<unique key>')`.
 */
export abstract class FlowStepDomainPresetProvider {
  /** The presets this provider contributes. Called each time the registry is read. */
  public abstract GetPresets(): FlowStepDomainPreset[];
}

/** Prefix that marks a palette node type as a preset (`preset:<Key>`). */
export const FLOW_STEP_PRESET_TYPE_PREFIX = 'preset:';

/** `Configuration` key under which a preset-created step remembers its preset. */
export const FLOW_STEP_PRESET_CONFIG_KEY = 'domainPreset';

/** Ports every preset node starts with — the same shape every built-in step type uses. */
const PRESET_DEFAULT_PORTS: FlowNodePort[] = [
  { ID: 'input', Direction: 'input', Side: 'top', Multiple: true },
  { ID: 'output', Direction: 'output', Side: 'bottom', Multiple: true },
];

/** The fields of a step a preset decides. */
export interface FlowStepPresetApplication {
  StepType: FlowStepDomainPresetBaseType;
  Name: string;
  /** Pretty-printed JSON for `MJ: AI Agent Steps.Configuration`. */
  Configuration: string;
}

/**
 * Process-wide registry of domain step presets: imperatively registered presets plus every preset
 * returned by ClassFactory-registered {@link FlowStepDomainPresetProvider}s.
 */
export class FlowStepDomainPresetRegistry extends BaseSingleton<FlowStepDomainPresetRegistry> {
  private registered = new Map<string, FlowStepDomainPreset>();

  protected constructor() {
    super();
  }

  /** The singleton registry. */
  public static get Instance(): FlowStepDomainPresetRegistry {
    return super.getInstance<FlowStepDomainPresetRegistry>();
  }

  /** Registers (or replaces, by key) one preset. Returns `false` and registers nothing for an invalid preset. */
  public Register(preset: FlowStepDomainPreset): boolean {
    if (ValidateFlowStepDomainPreset(preset).length > 0) return false;
    this.registered.set(preset.Key, preset);
    return true;
  }

  /** Removes an imperatively registered preset. */
  public Unregister(key: string): boolean {
    return this.registered.delete(key);
  }

  /** Clears imperatively registered presets (test isolation). ClassFactory providers are unaffected. */
  public Clear(): void {
    this.registered.clear();
  }

  /**
   * Every valid preset, ordered by domain, then sequence, then label. Imperative registrations win
   * over a provider preset with the same key (a host can override what an app ships).
   */
  public GetPresets(): FlowStepDomainPreset[] {
    const byKey = new Map<string, FlowStepDomainPreset>();
    for (const preset of this.providerPresets()) {
      if (ValidateFlowStepDomainPreset(preset).length === 0 && !byKey.has(preset.Key)) byKey.set(preset.Key, preset);
    }
    // Re-validated here too: Register checked the preset, but the caller still holds the object and
    // may have mutated it since — an invalid preset must never reach the palette or be applied.
    for (const [key, preset] of this.registered) {
      if (ValidateFlowStepDomainPreset(preset).length === 0) byKey.set(key, preset);
    }
    return Array.from(byKey.values()).sort(comparePresets);
  }

  /** One preset by key, or `null`. */
  public GetPreset(key: string | null | undefined): FlowStepDomainPreset | null {
    if (!key) return null;
    return this.GetPresets().find(p => p.Key === key) ?? null;
  }

  /** The presets as palette node types (`Type = preset:<Key>`, `Category = Domain`). */
  public ToNodeTypeConfigs(): FlowNodeTypeConfig[] {
    return this.GetPresets().map(PresetToNodeTypeConfig);
  }

  private providerPresets(): FlowStepDomainPreset[] {
    const factory = MJGlobal.Instance.ClassFactory;
    const presets: FlowStepDomainPreset[] = [];
    for (const registration of factory.GetAllRegistrations(FlowStepDomainPresetProvider)) {
      const provider = factory.CreateInstance<FlowStepDomainPresetProvider>(FlowStepDomainPresetProvider, registration.Key);
      if (!provider) continue;
      try {
        presets.push(...provider.GetPresets());
      } catch (e) {
        console.warn(`[FlowStepDomainPresetRegistry] Provider '${registration.Key}' threw: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return presets;
  }
}

function comparePresets(a: FlowStepDomainPreset, b: FlowStepDomainPreset): number {
  return a.Domain.localeCompare(b.Domain) || (a.Sequence ?? 0) - (b.Sequence ?? 0) || a.Label.localeCompare(b.Label);
}

/** The problems with a preset, empty when valid. */
export function ValidateFlowStepDomainPreset(preset: FlowStepDomainPreset): string[] {
  const problems: string[] = [];
  if (!preset.Key?.trim()) problems.push('Key is required.');
  if (!preset.Domain?.trim()) problems.push('Domain is required.');
  if (!preset.Label?.trim()) problems.push('Label is required.');
  if (!preset.Icon?.trim()) problems.push('Icon is required.');
  if (!IsFlowStepPresetBaseType(preset.BaseStepType)) {
    problems.push(`BaseStepType must be one of ${FLOW_STEP_PRESET_BASE_TYPES.join(', ')} (got '${String(preset.BaseStepType)}').`);
  }
  if (preset.DefaultConfiguration && (typeof preset.DefaultConfiguration !== 'object' || Array.isArray(preset.DefaultConfiguration))) {
    problems.push('DefaultConfiguration must be a JSON object.');
  } else if (preset.BaseStepType === 'Wait' && preset.DefaultConfiguration) {
    problems.push(...validateWaitConfiguration(preset.DefaultConfiguration));
  }
  return problems;
}

/**
 * Layers a preset's defaults over the base type's starting configuration, keeping a Wait valid: a
 * Wait runs on EXACTLY ONE of `until` / `durationSeconds`, so when the preset supplies one kind, the
 * base's other kind is dropped (a Wait preset with `until` must not inherit the base `durationSeconds`).
 */
function mergePresetConfiguration(
  baseType: FlowStepDomainPresetBaseType,
  base: Record<string, unknown>,
  defaults: Record<string, unknown>,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...base, ...defaults };
  if (baseType !== 'Wait') return merged;
  const presetSetsUntil = WAIT_UNTIL_KEYS.some(k => k in defaults);
  const presetSetsDuration = WAIT_DURATION_KEYS.some(k => k in defaults);
  if (presetSetsUntil) for (const k of WAIT_DURATION_KEYS) delete merged[k];
  if (presetSetsDuration) for (const k of WAIT_UNTIL_KEYS) delete merged[k];
  return merged;
}

/** Converts a preset to a palette node type. */
export function PresetToNodeTypeConfig(preset: FlowStepDomainPreset): FlowNodeTypeConfig {
  return {
    Type: `${FLOW_STEP_PRESET_TYPE_PREFIX}${preset.Key}`,
    Label: preset.Label,
    Icon: preset.Icon,
    Color: preset.Color,
    Category: preset.Domain,
    Description: preset.Description,
    PresetKey: preset.Key,
    DefaultPorts: PRESET_DEFAULT_PORTS.map(p => ({ ...p })),
  };
}

/** The preset key a palette node type stands for, or `null` for a built-in type. */
export function PresetKeyFromNodeType(nodeType: string | null | undefined): string | null {
  return nodeType?.startsWith(FLOW_STEP_PRESET_TYPE_PREFIX) ? nodeType.slice(FLOW_STEP_PRESET_TYPE_PREFIX.length) : null;
}

/** The preset key a step was created from, read from its `Configuration`, or `null`. */
export function ReadStepPresetKey(configuration: string | null | undefined): string | null {
  if (!configuration) return null;
  try {
    const parsed: unknown = JSON.parse(configuration);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const key = (parsed as Record<string, unknown>)[FLOW_STEP_PRESET_CONFIG_KEY];
    return typeof key === 'string' && key.trim() ? key : null;
  } catch {
    return null;
  }
}

/**
 * What a new step created from `preset` looks like. `baseConfiguration` is the base step type's own
 * starting configuration (a Wait's duration, an External's domain), which the preset's defaults
 * override field by field; the preset key is stamped last so nothing can overwrite it.
 */
export function ApplyFlowStepDomainPreset(preset: FlowStepDomainPreset, baseConfiguration: string | null): FlowStepPresetApplication {
  let base: Record<string, unknown> = {};
  if (baseConfiguration) {
    try {
      const parsed: unknown = JSON.parse(baseConfiguration);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) base = parsed as Record<string, unknown>;
    } catch {
      base = {};
    }
  }
  const configuration = {
    ...mergePresetConfiguration(preset.BaseStepType, base, preset.DefaultConfiguration ?? {}),
    [FLOW_STEP_PRESET_CONFIG_KEY]: preset.Key,
  };
  return {
    StepType: preset.BaseStepType,
    Name: preset.DefaultStepName?.trim() || preset.Label,
    Configuration: JSON.stringify(configuration, null, 2),
  };
}

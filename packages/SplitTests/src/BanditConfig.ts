import type { SplitTestJsonObject, SplitTestJsonValue } from '@memberjunction/split-tests-client';

import type {
  BanditAlgorithm,
  SplitTestBanditConfig,
  VariantEliminationInfo,
  VariantEliminationReason,
} from './types';

/** Every supported {@link BanditAlgorithm} value, used for exact-match validation of configuration input. */
export const BANDIT_ALGORITHMS: readonly BanditAlgorithm[] = [
  'Thompson Sampling',
  'Top-Two Thompson Sampling',
  'Upper Confidence Bound',
  'Epsilon-Greedy',
  'Softmax',
];

/**
 * Every key of {@link SplitTestBanditConfig}, in declaration order. Used by input validators to
 * preserve (and validate) these settings when a configuration object is accepted from a caller.
 */
export const SPLIT_TEST_BANDIT_CONFIG_KEYS: readonly (keyof SplitTestBanditConfig)[] = [
  'AutoEliminateThreshold',
  'MinSampleSizeBeforeElimination',
  'ProtectControlFromElimination',
  'MinWeightFloor',
  'ExpectedLossThreshold',
  'RopeHalfWidth',
  'BanditAlgorithm',
  'Epsilon',
  'EpsilonDecay',
  'SoftmaxTemperature',
  'TopTwoBeta',
];

const ELIMINATION_REASONS: readonly VariantEliminationReason[] = ['bayesian_prob_below_threshold', 'manual'];

/** Variant `Configuration` keys owned by the elimination lifecycle (removed on restore). */
const ELIMINATION_KEYS = [
  'Eliminated',
  'EliminatedAt',
  'EliminationReason',
  'EliminationProbBeatBest',
  'PreviousTrafficWeight',
] as const;

type NumberPredicate = (value: number) => boolean;

function isJsonObject(value: SplitTestJsonValue | undefined): value is SplitTestJsonObject {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Parses a JSON configuration column (or accepts an already-parsed object), returning `null`
 * for null/empty/malformed input or any JSON value that is not a plain object.
 */
export function ParseConfigurationObject(
  raw: string | SplitTestJsonObject | null | undefined,
): SplitTestJsonObject | null {
  if (raw == null) {
    return null;
  }
  if (typeof raw !== 'string') {
    return isJsonObject(raw) ? raw : null;
  }
  if (raw.trim().length === 0) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as SplitTestJsonValue;
    return isJsonObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** Reads a key from the top level of a config object, falling back to `Custom[key]` when absent. */
function readConfigValue(config: SplitTestJsonObject, key: string): SplitTestJsonValue | undefined {
  const topLevel = config[key];
  if (topLevel !== undefined) {
    return topLevel;
  }
  const custom = config['Custom'];
  return isJsonObject(custom) ? custom[key] : undefined;
}

function readValidNumber(config: SplitTestJsonObject, key: string, isValid: NumberPredicate): number | undefined {
  const value = readConfigValue(config, key);
  return typeof value === 'number' && Number.isFinite(value) && isValid(value) ? value : undefined;
}

function readBoolean(config: SplitTestJsonObject, key: string): boolean | undefined {
  const value = readConfigValue(config, key);
  return typeof value === 'boolean' ? value : undefined;
}

function readBanditAlgorithm(config: SplitTestJsonObject): BanditAlgorithm | undefined {
  const value = readConfigValue(config, 'BanditAlgorithm');
  return typeof value === 'string' ? BANDIT_ALGORITHMS.find((a) => a === value) : undefined;
}

const isOpenUnitInterval: NumberPredicate = (v) => v > 0 && v < 1;
const isClosedUnitInterval: NumberPredicate = (v) => v >= 0 && v <= 1;
const isNonNegative: NumberPredicate = (v) => v >= 0;
const isNonNegativeInteger: NumberPredicate = (v) => Number.isInteger(v) && v >= 0;
const isPositive: NumberPredicate = (v) => v > 0;

/** Assigns `value` to `target[key]` only when defined, so absent settings stay absent. */
function assignIfDefined<K extends keyof SplitTestBanditConfig>(
  target: SplitTestBanditConfig,
  key: K,
  value: SplitTestBanditConfig[K] | undefined,
): void {
  if (value !== undefined) {
    target[key] = value;
  }
}

/**
 * Parses the typed bandit / elimination / decision settings from `SplitTest.Configuration`.
 *
 * Each key is read from the top level, falling back to `Configuration.Custom[key]`. Values that are
 * missing, the wrong type, non-finite, or out of bounds are omitted (never coerced), and `0` is
 * preserved wherever it is a legal value. `MinWeightFloor` falls back to the legacy
 * `BanditMinWeightFloor` key.
 */
export function ParseSplitTestBanditConfig(
  rawConfiguration: string | SplitTestJsonObject | null | undefined,
): SplitTestBanditConfig {
  const config = ParseConfigurationObject(rawConfiguration);
  if (!config) {
    return {};
  }
  const out: SplitTestBanditConfig = {};
  assignIfDefined(out, 'AutoEliminateThreshold', readValidNumber(config, 'AutoEliminateThreshold', isOpenUnitInterval));
  assignIfDefined(out, 'MinSampleSizeBeforeElimination', readValidNumber(config, 'MinSampleSizeBeforeElimination', isNonNegativeInteger));
  assignIfDefined(out, 'ProtectControlFromElimination', readBoolean(config, 'ProtectControlFromElimination'));
  assignIfDefined(
    out,
    'MinWeightFloor',
    readValidNumber(config, 'MinWeightFloor', isClosedUnitInterval) ??
      readValidNumber(config, 'BanditMinWeightFloor', isClosedUnitInterval),
  );
  assignIfDefined(out, 'ExpectedLossThreshold', readValidNumber(config, 'ExpectedLossThreshold', isNonNegative));
  assignIfDefined(out, 'RopeHalfWidth', readValidNumber(config, 'RopeHalfWidth', isPositive));
  assignIfDefined(out, 'BanditAlgorithm', readBanditAlgorithm(config));
  assignIfDefined(out, 'Epsilon', readValidNumber(config, 'Epsilon', isClosedUnitInterval));
  assignIfDefined(out, 'EpsilonDecay', readValidNumber(config, 'EpsilonDecay', isNonNegative));
  assignIfDefined(out, 'SoftmaxTemperature', readValidNumber(config, 'SoftmaxTemperature', isPositive));
  assignIfDefined(out, 'TopTwoBeta', readValidNumber(config, 'TopTwoBeta', isOpenUnitInterval));
  return out;
}

const NOT_ELIMINATED: VariantEliminationInfo = {
  Eliminated: false,
  EliminatedAt: null,
  EliminationReason: null,
  EliminationProbBeatBest: null,
  PreviousTrafficWeight: null,
};

/**
 * Picks the object holding elimination state: the top level whenever top-level `Eliminated` is a
 * boolean (lifecycle writes always land there), otherwise a legacy `Custom.Eliminated` boolean.
 */
function resolveEliminationSource(config: SplitTestJsonObject): SplitTestJsonObject {
  if (typeof config['Eliminated'] === 'boolean') {
    return config;
  }
  const custom = config['Custom'];
  return isJsonObject(custom) && typeof custom['Eliminated'] === 'boolean' ? custom : config;
}

function finiteOrNull(value: SplitTestJsonValue | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** Reads elimination state from `SplitTestVariant.Configuration` (top-level keys, `Custom` fallback). */
export function ParseVariantEliminationInfo(
  rawConfiguration: string | SplitTestJsonObject | null | undefined,
): VariantEliminationInfo {
  const config = ParseConfigurationObject(rawConfiguration);
  if (!config) {
    return { ...NOT_ELIMINATED };
  }
  const source = resolveEliminationSource(config);
  if (source['Eliminated'] !== true) {
    return { ...NOT_ELIMINATED };
  }
  const reason = source['EliminationReason'];
  const eliminatedAt = source['EliminatedAt'];
  return {
    Eliminated: true,
    EliminatedAt: typeof eliminatedAt === 'string' ? eliminatedAt : null,
    EliminationReason: ELIMINATION_REASONS.find((r) => r === reason) ?? null,
    EliminationProbBeatBest: finiteOrNull(source['EliminationProbBeatBest']),
    PreviousTrafficWeight: finiteOrNull(source['PreviousTrafficWeight']),
  };
}

/** True when the variant's `Configuration` marks it as eliminated. */
export function IsVariantEliminated(rawConfiguration: string | SplitTestJsonObject | null | undefined): boolean {
  return ParseVariantEliminationInfo(rawConfiguration).Eliminated;
}

/** Elimination details written by {@link BuildEliminatedVariantConfiguration}. */
export interface EliminatedVariantConfigurationInput {
  /** ISO-8601 elimination timestamp. */
  EliminatedAt: string;
  /** Why the arm is being eliminated. */
  EliminationReason: VariantEliminationReason;
  /** The arm's `P(best)` at elimination, when known. */
  EliminationProbBeatBest: number | null;
  /** Traffic weight the arm held before elimination. */
  PreviousTrafficWeight: number;
}

/**
 * Parses a variant `Configuration` that is about to be rewritten by a lifecycle operation. Empty
 * input yields `{}`; non-empty input that is not valid JSON, or not a plain JSON object, throws
 * rather than being silently replaced (which would destroy the variant's payload).
 */
function parseConfigurationForWrite(rawConfiguration: string | null | undefined): SplitTestJsonObject {
  if (rawConfiguration == null || rawConfiguration.trim().length === 0) {
    return {};
  }
  let parsed: SplitTestJsonValue;
  try {
    parsed = JSON.parse(rawConfiguration) as SplitTestJsonValue;
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e);
    throw new Error(`Variant Configuration is not valid JSON and cannot be updated safely: ${detail}`);
  }
  if (!isJsonObject(parsed)) {
    throw new Error('Variant Configuration must be a JSON object to be updated safely.');
  }
  return parsed;
}

/** Removes the top-level elimination keys; `Custom` (user-owned) is never touched. */
function stripEliminationKeys(config: SplitTestJsonObject): SplitTestJsonObject {
  const next: SplitTestJsonObject = { ...config };
  for (const key of ELIMINATION_KEYS) {
    delete next[key];
  }
  return next;
}

/**
 * Returns new variant `Configuration` JSON with elimination state written as top-level keys,
 * preserving every other existing key (`Payload`, `TemplateID`, `Custom`, ...) untouched.
 *
 * @throws When `rawConfiguration` is non-empty but not a JSON object.
 */
export function BuildEliminatedVariantConfiguration(
  rawConfiguration: string | null | undefined,
  info: EliminatedVariantConfigurationInput,
): string {
  const base = stripEliminationKeys(parseConfigurationForWrite(rawConfiguration));
  const next: SplitTestJsonObject = {
    ...base,
    Eliminated: true,
    EliminatedAt: info.EliminatedAt,
    EliminationReason: info.EliminationReason,
    EliminationProbBeatBest: info.EliminationProbBeatBest,
    PreviousTrafficWeight: info.PreviousTrafficWeight,
  };
  return JSON.stringify(next);
}

/**
 * Returns variant `Configuration` JSON with the top-level elimination keys removed (every other key,
 * including all of `Custom`, preserved), or `null` when nothing else remains. When a legacy
 * `Custom.Eliminated` flag exists, a top-level `Eliminated: false` is written so the restored arm is
 * not re-read as eliminated — without deleting the user's `Custom` keys.
 *
 * @throws When `rawConfiguration` is non-empty but not a JSON object.
 */
export function BuildRestoredVariantConfiguration(rawConfiguration: string | null | undefined): string | null {
  const next = stripEliminationKeys(parseConfigurationForWrite(rawConfiguration));
  const custom = next['Custom'];
  if (isJsonObject(custom) && custom['Eliminated'] === true) {
    next['Eliminated'] = false;
  }
  return Object.keys(next).length === 0 ? null : JSON.stringify(next);
}

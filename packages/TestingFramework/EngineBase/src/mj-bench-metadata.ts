/**
 * @fileoverview Pure, UI-safe inference and normalization helpers for MJ Bench
 * model/vendor/family metadata and configuration kinds (`single-model`, `model-family`,
 * `blended-config`). Shared by MJBenchEngine, MJServer, CLI, and Angular dashboards.
 * @module @memberjunction/testing-engine-base
 */

import type { BenchmarkConfigKind, LeaderboardEntry } from './mj-bench.types';

/** Inferred vendor and model family from model names or configuration identifiers. */
export interface InferredModelVendorFamily {
  Vendor?: string;
  ModelFamily?: string;
}

interface VendorFamilyRule {
  Pattern: RegExp;
  Vendor: string;
  ModelFamily: string;
}

const MODEL_VENDOR_FAMILY_RULES: readonly VendorFamilyRule[] = [
  { Pattern: /\bgemini\b|google[\s:/_-]/i, Vendor: 'Google', ModelFamily: 'Gemini' },
  { Pattern: /\bclaude\b|anthropic[\s:/_-]/i, Vendor: 'Anthropic', ModelFamily: 'Claude' },
  { Pattern: /\bgpt(?:[-\s]|\b)|\bo[134](?:[-\s]|-mini|-pro|\b)|openai[\s:/_-]/i, Vendor: 'OpenAI', ModelFamily: 'GPT' },
  { Pattern: /\bllama\b/i, Vendor: 'Open-Weight', ModelFamily: 'Llama' },
  { Pattern: /\bqwen\b/i, Vendor: 'Open-Weight', ModelFamily: 'Qwen' },
  { Pattern: /\bdeepseek\b/i, Vendor: 'Open-Weight', ModelFamily: 'DeepSeek' },
  { Pattern: /\bmistral\b|\bmixtral\b/i, Vendor: 'Open-Weight', ModelFamily: 'Mistral' },
  { Pattern: /\bgrok\b/i, Vendor: 'xAI', ModelFamily: 'Grok' },
];

const MODEL_FAMILY_CONFIG_PATTERN = /^(?:family:|mj\s+bench:\s*(?:gemini|claude|openai|google|anthropic|llama|qwen)|family-)/i;
const SINGLE_MODEL_SLUG_PATTERN = /^model-/i;
const BLENDED_CONFIG_NAMES = new Set([
  'fast',
  'standard',
  'high power',
  'high-power',
  'default',
  'balanced',
  'economy',
]);

/**
 * Infers normalized `Vendor` and `ModelFamily` from observed model names and/or
 * configuration display names. When multiple distinct vendors are observed across
 * `modelsUsed`, returns `{ Vendor: 'Multi-Vendor' }`.
 */
export function InferModelVendorAndFamily(
  modelsUsed?: readonly string[],
  configNameOrSlug?: string,
): InferredModelVendorFamily {
  const cleanedModels = (modelsUsed ?? []).map((m) => m.trim()).filter(Boolean);
  const matchedVendors = new Set<string>();
  const matchedFamilies = new Set<string>();

  for (const model of cleanedModels) {
    for (const rule of MODEL_VENDOR_FAMILY_RULES) {
      if (rule.Pattern.test(model)) {
        matchedVendors.add(rule.Vendor);
        matchedFamilies.add(rule.ModelFamily);
        break;
      }
    }
  }

  if (matchedVendors.size > 1) {
    return { Vendor: 'Multi-Vendor' };
  }
  if (matchedVendors.size === 1) {
    const vendor = [...matchedVendors][0];
    const modelFamily = matchedFamilies.size === 1 ? [...matchedFamilies][0] : undefined;
    return {
      Vendor: vendor,
      ...(modelFamily ? { ModelFamily: modelFamily } : {}),
    };
  }

  const normalizedConfig = configNameOrSlug?.trim() ?? '';
  if (normalizedConfig) {
    for (const rule of MODEL_VENDOR_FAMILY_RULES) {
      if (rule.Pattern.test(normalizedConfig)) {
        return { Vendor: rule.Vendor, ModelFamily: rule.ModelFamily };
      }
    }
    if (BLENDED_CONFIG_NAMES.has(normalizedConfig.toLowerCase())) {
      return { Vendor: 'Multi-Vendor' };
    }
  }

  return {};
}

/** Context used by {@link ResolveBenchmarkConfigKind} to classify a benchmark entry. */
export interface ResolveBenchmarkConfigKindContext {
  IsSingleModelOverride?: boolean;
  ConfigName?: string;
  ConfigSlug?: string;
  ModelsUsed?: readonly string[];
  Vendor?: string;
}

/**
 * Resolves `BenchmarkConfigKind` (`single-model`, `model-family`, or `blended-config`)
 * with deterministic priority, defaulting legacy entries cleanly to `'blended-config'`.
 */
export function ResolveBenchmarkConfigKind(
  explicitKind?: BenchmarkConfigKind,
  context?: ResolveBenchmarkConfigKindContext,
): BenchmarkConfigKind {
  if (
    explicitKind === 'single-model' ||
    explicitKind === 'model-family' ||
    explicitKind === 'blended-config'
  ) {
    return explicitKind;
  }
  if (context?.IsSingleModelOverride) {
    return 'single-model';
  }
  const slug = context?.ConfigSlug?.trim() ?? '';
  const name = context?.ConfigName?.trim() ?? '';
  if (SINGLE_MODEL_SLUG_PATTERN.test(slug)) {
    return 'single-model';
  }
  if (MODEL_FAMILY_CONFIG_PATTERN.test(name) || MODEL_FAMILY_CONFIG_PATTERN.test(slug)) {
    return 'model-family';
  }
  return 'blended-config';
}

/**
 * Normalizes a {@link LeaderboardEntry} so legacy entries without `configKind`, `vendor`,
 * `modelFamily`, or `modelsUsed` still carry clean inferred defaults for UI and API consumers.
 */
export function NormalizeLeaderboardEntryMetadata(
  entry: LeaderboardEntry,
  fallbackModelsUsed?: readonly string[],
): LeaderboardEntry {
  const modelsUsed =
    entry.modelsUsed && entry.modelsUsed.length > 0
      ? [...entry.modelsUsed]
      : fallbackModelsUsed && fallbackModelsUsed.length > 0
        ? [...fallbackModelsUsed]
        : undefined;

  const inferred = InferModelVendorAndFamily(
    modelsUsed,
    entry.aiConfigurationName || entry.configSlug,
  );
  const vendor = entry.vendor?.trim() || inferred.Vendor;
  const modelFamily = entry.modelFamily?.trim() || inferred.ModelFamily;
  const configKind = ResolveBenchmarkConfigKind(entry.configKind, {
    ConfigName: entry.aiConfigurationName,
    ConfigSlug: entry.configSlug,
    ModelsUsed: modelsUsed,
    Vendor: vendor,
  });

  return {
    ...entry,
    configKind,
    ...(vendor ? { vendor } : {}),
    ...(modelFamily ? { modelFamily } : {}),
    ...(modelsUsed && modelsUsed.length > 0 ? { modelsUsed } : {}),
  };
}

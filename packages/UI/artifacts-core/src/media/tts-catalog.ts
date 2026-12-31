/**
 * Pure L0 TTS catalog models, provider-capability inference, curated voice metadata,
 * Brand Kit default inheritance, and settings clamping helpers for Media Studio.
 *
 * Strictly zero framework, zero DOM, and zero MemberJunction runtime dependencies so
 * L1 Vanilla DOM controllers, L1R/L2R React wrappers, L3A Angular components, and server
 * execution pipelines share one authoritative TTS catalog contract.
 */

import type { MediaSpeakerSpec, MediaTTSSettings } from './media-project-spec.js';

/** Default speaking speed multiplier when no speed is explicitly set. */
export const DEFAULT_MEDIA_TTS_SPEED = 1.0; // Normal 1.0x speaking rate

/** Minimum allowed speaking speed in Media Studio UI controls. */
export const MIN_MEDIA_TTS_SPEED = 0.5; // Half-speed lower bound matching OpenAI/ElevenLabs/Gemini TTS usability

/** Maximum allowed speaking speed in Media Studio UI controls. */
export const MAX_MEDIA_TTS_SPEED = 2.0; // Double-speed upper bound keeping speech intelligible

/** Default step increment for speaking speed sliders. */
export const MEDIA_TTS_SPEED_STEP = 0.05; // 5% speed increments for crisp executive pacing adjustments

/** Default ElevenLabs-style voice stability value (`0`–`1`). */
export const DEFAULT_MEDIA_TTS_STABILITY = 0.5; // Balanced expressive consistency default

/** Default ElevenLabs-style similarity boost value (`0`–`1`). */
export const DEFAULT_MEDIA_TTS_SIMILARITY = 0.75; // Standard voice fidelity similarity default

/** Default ElevenLabs-style expressiveness / style value (`0`–`1`). */
export const DEFAULT_MEDIA_TTS_STYLE = 0.15; // Subtle editorial style lift without artifacts

/** Maximum length for natural-language TTS tone/style delivery instructions. */
export const MAX_MEDIA_TTS_INSTRUCTIONS_LENGTH = 500; // Concise delivery prompt bound accepted across TTS APIs

/** Quality tier badge classification for catalog TTS models. */
export type MediaTTSQualityTier = 'studio' | 'hd' | 'fast' | 'standard';

/** Latency tier badge classification for catalog TTS models. */
export type MediaTTSLatencyTier = 'low' | 'medium' | 'high';

/** Voice gender tag for filtering and visual clarity. */
export type MediaTTSVoiceGender = 'female' | 'male' | 'neutral';

/**
 * Provider-capability matrix driving which advanced controls appear in the UI and which
 * parameters are forwarded to `AITextToSpeechRunner`. Never hardcoded to a single vendor.
 */
export interface MediaTTSProviderCapabilities {
  SupportsSpeed: boolean;
  SpeedMin: number;
  SpeedMax: number;
  SupportsStability: boolean;
  SupportsSimilarityBoost: boolean;
  SupportsStyle: boolean;
  SupportsSpeakerBoost: boolean;
  SupportsInstructions: boolean;
  SupportsVoicePreview: boolean;
  SupportsMultiSpeaker: boolean;
  SupportsTimestamps: boolean;
}

/** Single selectable voice option belonging to a TTS model / vendor. */
export interface MediaTTSVoiceOption {
  VoiceID: string;
  Name: string;
  Description?: string;
  Gender?: MediaTTSVoiceGender;
  Accent?: string;
  Style?: string;
  Tags?: string[];
  PreviewUrl?: string;
  Category?: string;
}

/** Single inference vendor serving a catalog TTS model (`MJ: AI Model Vendors`). */
export interface MediaTTSVendorOption {
  VendorID: string;
  VendorName: string;
  DriverClass: string;
  APIName?: string;
  Priority: number;
  IsConfigured: boolean;
  QualityTier?: MediaTTSQualityTier;
  LatencyTier?: MediaTTSLatencyTier;
}

/** Active TTS model entry hydrated from `MJ: AI Models` (`AIModelType = 'TTS'`). */
export interface MediaTTSModelOption {
  ModelID: string;
  ModelName: string;
  Description?: string;
  PowerRank: number;
  APIName?: string;
  IsActive: boolean;
  Vendors: MediaTTSVendorOption[];
  Capabilities: MediaTTSProviderCapabilities;
  Voices: MediaTTSVoiceOption[];
  QualityTier: MediaTTSQualityTier;
  LatencyTier: MediaTTSLatencyTier;
}

/** Default TTS settings inherited from the pinned or active Brand Kit. */
export interface MediaBrandKitTTSDefaults {
  BrandKitID?: string;
  BrandKitName?: string;
  Provider?: string;
  TTSModelID?: string;
  TTSModelName?: string;
  TTSVendorID?: string;
  TTSVendorName?: string;
  VoiceID?: string;
  VoiceName?: string;
  Speed?: number;
  Stability?: number;
  SimilarityBoost?: number;
  Style?: number;
  UseSpeakerBoost?: boolean;
  Instructions?: string;
  VoiceTone?: string;
}

/** Quick-fill delivery instruction preset chips for instruction-capable TTS models. */
export interface MediaTTSInstructionPreset {
  Label: string;
  Instructions: string;
}

/** Curated delivery tone presets shown for TTS models supporting style instructions. */
export const MEDIA_TTS_INSTRUCTION_PRESETS: readonly MediaTTSInstructionPreset[] = [
  {
    Label: 'Executive Briefing',
    Instructions: 'Warm, authoritative executive briefing with crisp articulation and measured pacing.',
  },
  {
    Label: 'Warm Conversational',
    Instructions: 'Natural, approachable editorial host speaking clearly with subtle warmth and energy.',
  },
  {
    Label: 'Documentary',
    Instructions: 'Composed documentary narrator with rich cadence, clear pauses, and grounded authority.',
  },
  {
    Label: 'Product Launch',
    Instructions: 'Confident, upbeat keynote delivery highlighting key milestones with crisp enthusiasm.',
  },
];

/** Effective resolved TTS configuration combining Brand Kit defaults, production overrides, and catalog fallbacks. */
export interface ResolvedEffectiveTTSSettings {
  Effective: MediaTTSSettings;
  SelectedModel: MediaTTSModelOption | null;
  SelectedVendor: MediaTTSVendorOption | null;
  SelectedVoice: MediaTTSVoiceOption | null;
  Source: 'brand-kit' | 'production' | 'catalog-default';
  IsInheritingBrandKit: boolean;
}

const OPENAI_CURATED_VOICES: readonly MediaTTSVoiceOption[] = [
  {
    VoiceID: 'coral',
    Name: 'Coral',
    Description: 'Warm, clear editorial voice ideal for executive briefings and explainers',
    Gender: 'female',
    Accent: 'American',
    Style: 'Warm & Editorial',
    Tags: ['Warm', 'Executive', 'Clear'],
  },
  {
    VoiceID: 'sage',
    Name: 'Sage',
    Description: 'Composed, thoughtful voice suited for analytical reports and cooperative updates',
    Gender: 'female',
    Accent: 'American',
    Style: 'Analytical & Calm',
    Tags: ['Calm', 'Analytical', 'Articulate'],
  },
  {
    VoiceID: 'marin',
    Name: 'Marin',
    Description: 'Natural, polished studio narration with crisp broadcast cadence',
    Gender: 'female',
    Accent: 'American',
    Style: 'Broadcast Studio',
    Tags: ['Broadcast', 'Polished', 'Natural'],
  },
  {
    VoiceID: 'cedar',
    Name: 'Cedar',
    Description: 'Grounded, resonant voice for keynote narration and board summaries',
    Gender: 'male',
    Accent: 'American',
    Style: 'Authoritative & Grounded',
    Tags: ['Authoritative', 'Deep', 'Steady'],
  },
  {
    VoiceID: 'ash',
    Name: 'Ash',
    Description: 'Crisp, confident conversational voice for product walkthroughs and news',
    Gender: 'male',
    Accent: 'American',
    Style: 'Confident & Crisp',
    Tags: ['Confident', 'Conversational'],
  },
  {
    VoiceID: 'ballad',
    Name: 'Ballad',
    Description: 'Expressive, story-driven narrator with natural melodic pacing',
    Gender: 'male',
    Accent: 'British',
    Style: 'Expressive Storytelling',
    Tags: ['Expressive', 'Storytelling', 'British'],
  },
  {
    VoiceID: 'nova',
    Name: 'Nova',
    Description: 'Bright, energetic voice well suited for marketing and launch reels',
    Gender: 'female',
    Accent: 'American',
    Style: 'Bright & Upbeat',
    Tags: ['Upbeat', 'Marketing'],
  },
  {
    VoiceID: 'onyx',
    Name: 'Onyx',
    Description: 'Deep, authoritative voice for formal announcements and documentaries',
    Gender: 'male',
    Accent: 'American',
    Style: 'Deep & Formal',
    Tags: ['Deep', 'Formal', 'Documentary'],
  },
  {
    VoiceID: 'alloy',
    Name: 'Alloy',
    Description: 'Balanced, versatile neutral voice across general-purpose narration',
    Gender: 'neutral',
    Accent: 'American',
    Style: 'Balanced & Neutral',
    Tags: ['Balanced', 'Versatile'],
  },
  {
    VoiceID: 'echo',
    Name: 'Echo',
    Description: 'Smooth, measured delivery for technical explainers and tutorials',
    Gender: 'male',
    Accent: 'American',
    Style: 'Smooth & Measured',
    Tags: ['Technical', 'Smooth'],
  },
  {
    VoiceID: 'fable',
    Name: 'Fable',
    Description: 'Warm British-inflected narrator for brand stories and heritage films',
    Gender: 'neutral',
    Accent: 'British',
    Style: 'Heritage Narrative',
    Tags: ['Narrative', 'British'],
  },
  {
    VoiceID: 'shimmer',
    Name: 'Shimmer',
    Description: 'Gentle, refined voice with soft pacing for reflective segments',
    Gender: 'female',
    Accent: 'American',
    Style: 'Soft & Refined',
    Tags: ['Soft', 'Refined'],
  },
  {
    VoiceID: 'verse',
    Name: 'Verse',
    Description: 'Dynamic, articulate speaker for podcasts and multi-speaker dialogues',
    Gender: 'male',
    Accent: 'American',
    Style: 'Dynamic Podcast',
    Tags: ['Podcast', 'Dynamic'],
  },
];

const ELEVENLABS_CURATED_VOICES: readonly MediaTTSVoiceOption[] = [
  {
    VoiceID: '21m00Tcm4TlvDq8ikWAM',
    Name: 'Rachel',
    Description: 'Calm, articulate studio narrator ideal for corporate briefings',
    Gender: 'female',
    Accent: 'American',
    Style: 'Calm Narrative',
    Tags: ['Calm', 'Narrative', 'Studio'],
  },
  {
    VoiceID: 'EXAVITQu4vr4xnSDxMaL',
    Name: 'Bella',
    Description: 'Soft, warm voice with natural editorial presence',
    Gender: 'female',
    Accent: 'American',
    Style: 'Warm Editorial',
    Tags: ['Warm', 'Soft', 'Editorial'],
  },
  {
    VoiceID: 'pNInz6obpgDQGcFmaJgB',
    Name: 'Adam',
    Description: 'Deep, authoritative broadcast narration voice',
    Gender: 'male',
    Accent: 'American',
    Style: 'Deep Broadcast',
    Tags: ['Deep', 'Authoritative', 'Broadcast'],
  },
  {
    VoiceID: 'ErXwobaYiN019PkySvjV',
    Name: 'Antoni',
    Description: 'Well-rounded, crisp speaker for product demos and podcasts',
    Gender: 'male',
    Accent: 'American',
    Style: 'Crisp Conversational',
    Tags: ['Crisp', 'Podcast'],
  },
  {
    VoiceID: 'TxGEqnHWrfWFTfGW9XjX',
    Name: 'Josh',
    Description: 'Deep, resonant modern voice for executive stories',
    Gender: 'male',
    Accent: 'American',
    Style: 'Resonant Modern',
    Tags: ['Deep', 'Executive'],
  },
  {
    VoiceID: 'MF3mGyEYCl7XYWbV9V6O',
    Name: 'Elli',
    Description: 'Expressive, youthful voice for engaging explainers',
    Gender: 'female',
    Accent: 'American',
    Style: 'Expressive',
    Tags: ['Expressive', 'Energetic'],
  },
  {
    VoiceID: 'AZnzlk1XvdvUeBnXmlld',
    Name: 'Domi',
    Description: 'Strong, clear voice for impactful announcements',
    Gender: 'female',
    Accent: 'American',
    Style: 'Strong & Clear',
    Tags: ['Strong', 'Clear'],
  },
  {
    VoiceID: 'VR6AewLTigWG4xSOukaG',
    Name: 'Arnold',
    Description: 'Crisp, assertive tone for high-impact openers',
    Gender: 'male',
    Accent: 'American',
    Style: 'Assertive',
    Tags: ['Crisp', 'Assertive'],
  },
  {
    VoiceID: 'yoZ06aMxZJJ28mfd3POQ',
    Name: 'Sam',
    Description: 'Measured, approachable narrator for tutorials and briefings',
    Gender: 'male',
    Accent: 'American',
    Style: 'Approachable',
    Tags: ['Measured', 'Tutorial'],
  },
];

const GEMINI_CURATED_VOICES: readonly MediaTTSVoiceOption[] = [
  {
    VoiceID: 'Kore',
    Name: 'Kore',
    Description: 'Firm, clear studio voice suited for leadership briefings and reports',
    Gender: 'female',
    Accent: 'Neutral',
    Style: 'Firm & Clear',
    Tags: ['Firm', 'Executive', 'Multilingual'],
  },
  {
    VoiceID: 'Aoede',
    Name: 'Aoede',
    Description: 'Breezy, expressive editorial narrator for stories and podcasts',
    Gender: 'female',
    Accent: 'Neutral',
    Style: 'Breezy & Editorial',
    Tags: ['Expressive', 'Editorial'],
  },
  {
    VoiceID: 'Sulafat',
    Name: 'Sulafat',
    Description: 'Warm, welcoming presenter voice for cooperative updates',
    Gender: 'female',
    Accent: 'Neutral',
    Style: 'Warm Presenter',
    Tags: ['Warm', 'Briefing'],
  },
  {
    VoiceID: 'Charon',
    Name: 'Charon',
    Description: 'Informative, steady voice for analytical data briefings',
    Gender: 'male',
    Accent: 'Neutral',
    Style: 'Informative & Steady',
    Tags: ['Informative', 'Data'],
  },
  {
    VoiceID: 'Puck',
    Name: 'Puck',
    Description: 'Upbeat, lively delivery for launches and highlights',
    Gender: 'male',
    Accent: 'Neutral',
    Style: 'Upbeat & Lively',
    Tags: ['Upbeat', 'Launch'],
  },
  {
    VoiceID: 'Fenrir',
    Name: 'Fenrir',
    Description: 'Excitable, dynamic host voice for engaging dialogue',
    Gender: 'male',
    Accent: 'Neutral',
    Style: 'Dynamic Host',
    Tags: ['Dynamic', 'Podcast'],
  },
  {
    VoiceID: 'Zephyr',
    Name: 'Zephyr',
    Description: 'Bright, articulate voice for explainers and onboarding',
    Gender: 'female',
    Accent: 'Neutral',
    Style: 'Bright & Clear',
    Tags: ['Bright', 'Explainer'],
  },
  {
    VoiceID: 'Orus',
    Name: 'Orus',
    Description: 'Firm, authoritative voice for formal executive announcements',
    Gender: 'male',
    Accent: 'Neutral',
    Style: 'Firm & Formal',
    Tags: ['Authoritative', 'Formal'],
  },
  {
    VoiceID: 'Leda',
    Name: 'Leda',
    Description: 'Youthful, poised voice for modern product narratives',
    Gender: 'female',
    Accent: 'Neutral',
    Style: 'Poised & Modern',
    Tags: ['Poised', 'Modern'],
  },
];

function normalizeKey(value: string | null | undefined): string {
  return (value ?? '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * Infers provider/model capabilities strictly from driver class, model API name, and vendor name.
 * Unknown/custom drivers receive clean generic TTS defaults without locking to any single vendor.
 */
export function InferTTSCapabilities(
  driverClass?: string | null,
  apiName?: string | null,
  vendorName?: string | null,
): MediaTTSProviderCapabilities {
  const driverNorm = normalizeKey(driverClass);
  const apiNorm = (apiName ?? '').trim().toLowerCase();
  const vendorNorm = normalizeKey(vendorName);

  if (driverNorm.includes('elevenlabs') || vendorNorm.includes('elevenlabs')) {
    return {
      SupportsSpeed: true,
      SpeedMin: 0.7,
      SpeedMax: 1.2,
      SupportsStability: true,
      SupportsSimilarityBoost: true,
      SupportsStyle: true,
      SupportsSpeakerBoost: true,
      SupportsInstructions: false,
      SupportsVoicePreview: true,
      SupportsMultiSpeaker: true,
      SupportsTimestamps: true,
    };
  }

  if (driverNorm.includes('openai') || vendorNorm.includes('openai')) {
    const supportsInstructions = !apiNorm || apiNorm.includes('gpt-4o') || apiNorm.includes('mini-tts');
    return {
      SupportsSpeed: true,
      SpeedMin: 0.5,
      SpeedMax: 2.0,
      SupportsStability: false,
      SupportsSimilarityBoost: false,
      SupportsStyle: false,
      SupportsSpeakerBoost: false,
      SupportsInstructions: supportsInstructions,
      SupportsVoicePreview: true,
      SupportsMultiSpeaker: true,
      SupportsTimestamps: false,
    };
  }

  if (
    driverNorm.includes('gemini') ||
    driverNorm.includes('vertex') ||
    vendorNorm.includes('google') ||
    vendorNorm.includes('vertex')
  ) {
    return {
      SupportsSpeed: false,
      SpeedMin: 0.75,
      SpeedMax: 1.5,
      SupportsStability: false,
      SupportsSimilarityBoost: false,
      SupportsStyle: false,
      SupportsSpeakerBoost: false,
      SupportsInstructions: true,
      SupportsVoicePreview: true,
      SupportsMultiSpeaker: true,
      SupportsTimestamps: false,
    };
  }

  // Generic BaseTextToSpeech driver fallback — supports speed & preview cleanly
  return {
    SupportsSpeed: true,
    SpeedMin: MIN_MEDIA_TTS_SPEED,
    SpeedMax: MAX_MEDIA_TTS_SPEED,
    SupportsStability: false,
    SupportsSimilarityBoost: false,
    SupportsStyle: false,
    SupportsSpeakerBoost: false,
    SupportsInstructions: false,
    SupportsVoicePreview: true,
    SupportsMultiSpeaker: true,
    SupportsTimestamps: false,
  };
}

/** Infers quality and latency tier badges from model name / API name / PowerRank. */
export function InferTTSModelTiers(
  modelName?: string | null,
  apiName?: string | null,
  powerRank?: number | null,
): { QualityTier: MediaTTSQualityTier; LatencyTier: MediaTTSLatencyTier } {
  const combined = `${modelName ?? ''} ${apiName ?? ''}`.toLowerCase();
  if (combined.includes('turbo') || combined.includes('flash')) {
    return {
      QualityTier: combined.includes('v4') || combined.includes('3.1') ? 'studio' : 'fast',
      LatencyTier: 'low',
    };
  }
  if (combined.includes('v4') || combined.includes('eleven') || combined.includes('hd')) {
    return { QualityTier: 'studio', LatencyTier: 'medium' };
  }
  if (combined.includes('gpt-4o-mini-tts') || combined.includes('openai')) {
    return { QualityTier: 'hd', LatencyTier: 'low' };
  }
  if ((powerRank ?? 0) >= 10) {
    return { QualityTier: 'studio', LatencyTier: 'medium' };
  }
  return { QualityTier: 'standard', LatencyTier: 'medium' };
}

/**
 * Returns curated voice metadata for a driver/vendor when live `driver.GetVoices()` voices
 * are not yet loaded or lack tags/descriptions. Returned fresh per call.
 */
export function GetDefaultCatalogVoicesForDriver(
  driverClass?: string | null,
  _apiName?: string | null,
  vendorName?: string | null,
): MediaTTSVoiceOption[] {
  const driverNorm = normalizeKey(driverClass);
  const vendorNorm = normalizeKey(vendorName);

  if (driverNorm.includes('openai') || vendorNorm.includes('openai')) {
    return OPENAI_CURATED_VOICES.map((v) => ({ ...v, Tags: v.Tags ? [...v.Tags] : undefined }));
  }
  if (driverNorm.includes('elevenlabs') || vendorNorm.includes('elevenlabs')) {
    return ELEVENLABS_CURATED_VOICES.map((v) => ({ ...v, Tags: v.Tags ? [...v.Tags] : undefined }));
  }
  if (
    driverNorm.includes('gemini') ||
    driverNorm.includes('vertex') ||
    vendorNorm.includes('google') ||
    vendorNorm.includes('vertex')
  ) {
    return GEMINI_CURATED_VOICES.map((v) => ({ ...v, Tags: v.Tags ? [...v.Tags] : undefined }));
  }
  return [];
}

/**
 * Merges live driver-returned voices with curated catalog metadata (deduplicated by case-insensitive VoiceID),
 * preserving preview URLs from live voices while enriching missing gender/accent/style/tags.
 */
export function MergeTTSVoices(
  liveVoices: ReadonlyArray<MediaTTSVoiceOption>,
  curatedVoices: ReadonlyArray<MediaTTSVoiceOption>,
): MediaTTSVoiceOption[] {
  const curatedByKey = new Map<string, MediaTTSVoiceOption>();
  for (const voice of curatedVoices) {
    curatedByKey.set(voice.VoiceID.trim().toLowerCase(), voice);
  }

  const seen = new Set<string>();
  const merged: MediaTTSVoiceOption[] = [];

  for (const live of liveVoices) {
    const id = live.VoiceID?.trim();
    if (!id) continue;
    const key = id.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const curated = curatedByKey.get(key);
    merged.push({
      VoiceID: id,
      Name: live.Name?.trim() || curated?.Name || id,
      Description: live.Description || curated?.Description,
      Gender: live.Gender ?? curated?.Gender,
      Accent: live.Accent || curated?.Accent,
      Style: live.Style || curated?.Style,
      Tags: live.Tags && live.Tags.length > 0 ? [...live.Tags] : curated?.Tags ? [...curated.Tags] : undefined,
      PreviewUrl: live.PreviewUrl || curated?.PreviewUrl,
      Category: live.Category || curated?.Category,
    });
  }

  for (const curated of curatedVoices) {
    const key = curated.VoiceID.trim().toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push({
      ...curated,
      Tags: curated.Tags ? [...curated.Tags] : undefined,
    });
  }

  return merged;
}

/** Clamps numeric TTS settings against the active provider's capability ranges. */
export function ClampTTSSettingsForCapabilities(
  settings: MediaTTSSettings,
  capabilities: MediaTTSProviderCapabilities,
): MediaTTSSettings {
  const next: MediaTTSSettings = { ...settings };
  if (typeof next.Speed === 'number' && Number.isFinite(next.Speed)) {
    const minSpeed = capabilities.SpeedMin || MIN_MEDIA_TTS_SPEED;
    const maxSpeed = capabilities.SpeedMax || MAX_MEDIA_TTS_SPEED;
    next.Speed = Math.round(Math.max(minSpeed, Math.min(maxSpeed, next.Speed)) * 100) / 100;
  }
  for (const unitKey of ['Stability', 'SimilarityBoost', 'Style'] as const) {
    const val = next[unitKey];
    if (typeof val === 'number' && Number.isFinite(val)) {
      next[unitKey] = Math.round(Math.max(0, Math.min(1, val)) * 100) / 100;
    }
  }
  if (typeof next.Instructions === 'string' && next.Instructions.length > MAX_MEDIA_TTS_INSTRUCTIONS_LENGTH) {
    next.Instructions = next.Instructions.slice(0, MAX_MEDIA_TTS_INSTRUCTIONS_LENGTH);
  }
  return next;
}

/** Finds a catalog TTS model by ModelID, ModelName/APIName, or VendorName/Provider fallback. */
export function FindCatalogTTSModel(
  models: ReadonlyArray<MediaTTSModelOption>,
  lookup: {
    TTSModelID?: string;
    TTSModelName?: string;
    TTSVendorID?: string;
    TTSVendorName?: string;
    Provider?: string;
  },
): MediaTTSModelOption | null {
  const activeModels = models.filter((m) => m.IsActive);
  if (activeModels.length === 0) {
    return null;
  }

  if (lookup.TTSModelID?.trim()) {
    const targetId = lookup.TTSModelID.trim().toLowerCase();
    const byId = activeModels.find((m) => m.ModelID.trim().toLowerCase() === targetId);
    if (byId) return byId;
  }

  if (lookup.TTSModelName?.trim()) {
    const targetName = lookup.TTSModelName.trim().toLowerCase();
    const byName = activeModels.find(
      (m) =>
        m.ModelName.trim().toLowerCase() === targetName ||
        (m.APIName ?? '').trim().toLowerCase() === targetName,
    );
    if (byName) return byName;
  }

  const vendorHint = normalizeKey(lookup.TTSVendorName || lookup.Provider);
  if (lookup.TTSVendorID?.trim() || vendorHint) {
    const targetVendorId = (lookup.TTSVendorID ?? '').trim().toLowerCase();
    const matching = activeModels.filter((m) =>
      m.Vendors.some(
        (v) =>
          (targetVendorId && v.VendorID.trim().toLowerCase() === targetVendorId) ||
          (vendorHint &&
            (normalizeKey(v.VendorName) === vendorHint || normalizeKey(v.DriverClass).includes(vendorHint))),
      ),
    );
    if (matching.length > 0) {
      return SortCatalogTTSModels(matching)[0];
    }
  }

  return null;
}

/**
 * Sorts catalog TTS models cleanly: configured-credential models first, then `PowerRank` descending,
 * then `ModelName` ascending.
 */
export function SortCatalogTTSModels(models: ReadonlyArray<MediaTTSModelOption>): MediaTTSModelOption[] {
  return [...models].sort((a, b) => {
    const aConfigured = a.Vendors.some((v) => v.IsConfigured);
    const bConfigured = b.Vendors.some((v) => v.IsConfigured);
    if (aConfigured !== bConfigured) {
      return aConfigured ? -1 : 1;
    }
    if ((b.PowerRank ?? 0) !== (a.PowerRank ?? 0)) {
      return (b.PowerRank ?? 0) - (a.PowerRank ?? 0);
    }
    return a.ModelName.localeCompare(b.ModelName);
  });
}

/** Picks the best vendor for a model (explicit VendorID/VendorName match, else highest-priority configured vendor). */
export function ResolveSelectedTTSVendor(
  model: MediaTTSModelOption | null,
  vendorId?: string,
  vendorName?: string,
): MediaTTSVendorOption | null {
  if (!model || model.Vendors.length === 0) {
    return null;
  }
  if (vendorId?.trim()) {
    const lowerId = vendorId.trim().toLowerCase();
    const byId = model.Vendors.find((v) => v.VendorID.trim().toLowerCase() === lowerId);
    if (byId) return byId;
  }
  if (vendorName?.trim()) {
    const normName = normalizeKey(vendorName);
    const byName = model.Vendors.find((v) => normalizeKey(v.VendorName) === normName);
    if (byName) return byName;
  }
  const sorted = [...model.Vendors].sort((a, b) => {
    if (a.IsConfigured !== b.IsConfigured) return a.IsConfigured ? -1 : 1;
    return (b.Priority ?? 0) - (a.Priority ?? 0);
  });
  return sorted[0] ?? null;
}

/**
 * Resolves effective per-production TTS settings honoring:
 * 1. Brand Kit inheritance when `InheritFromBrandKit` is enabled (or defaulted when production has no explicit model/voice)
 * 2. Production explicit settings (`TTSModelID`, `TTSVendorID`, `VoiceID`, tuning controls)
 * 3. Highest-priority configured active catalog TTS model + its first curated/live voice
 */
export function ResolveEffectiveTTSSettings(
  productionSettings: MediaTTSSettings | undefined,
  brandKitDefaults: MediaBrandKitTTSDefaults | null | undefined,
  catalogModels: ReadonlyArray<MediaTTSModelOption>,
  fallbackSpeaker?: Pick<MediaSpeakerSpec, 'Provider' | 'VoiceID' | 'VoiceName' | 'TTSModelID' | 'TTSModelName' | 'TTSVendorID' | 'TTSVendorName' | 'SpeakingRate' | 'Stability' | 'SimilarityBoost' | 'Style' | 'UseSpeakerBoost' | 'Instructions'> | null,
): ResolvedEffectiveTTSSettings {
  const hasBrandVoice = Boolean(
    brandKitDefaults &&
      (brandKitDefaults.TTSModelID ||
        brandKitDefaults.Provider ||
        brandKitDefaults.VoiceID ||
        brandKitDefaults.VoiceTone),
  );
  const hasExplicitProductionPin = Boolean(
    productionSettings?.TTSModelID?.trim() ||
      productionSettings?.TTSModelName?.trim() ||
      productionSettings?.VoiceID?.trim() ||
      fallbackSpeaker?.TTSModelID?.trim(),
  );
  const isInheriting =
    productionSettings?.InheritFromBrandKit === true ||
    (productionSettings?.InheritFromBrandKit !== false && hasBrandVoice && !hasExplicitProductionPin);

  const mergedBase: MediaTTSSettings = isInheriting && brandKitDefaults
    ? {
        InheritFromBrandKit: true,
        TTSModelID: brandKitDefaults.TTSModelID,
        TTSModelName: brandKitDefaults.TTSModelName,
        TTSVendorID: brandKitDefaults.TTSVendorID,
        TTSVendorName: brandKitDefaults.TTSVendorName || brandKitDefaults.Provider,
        VoiceID: brandKitDefaults.VoiceID,
        VoiceName: brandKitDefaults.VoiceName,
        Speed: brandKitDefaults.Speed ?? DEFAULT_MEDIA_TTS_SPEED,
        Stability: brandKitDefaults.Stability,
        SimilarityBoost: brandKitDefaults.SimilarityBoost,
        Style: brandKitDefaults.Style,
        UseSpeakerBoost: brandKitDefaults.UseSpeakerBoost,
        Instructions: brandKitDefaults.Instructions || brandKitDefaults.VoiceTone,
      }
    : {
        InheritFromBrandKit: false,
        TTSModelID: productionSettings?.TTSModelID ?? fallbackSpeaker?.TTSModelID,
        TTSModelName: productionSettings?.TTSModelName ?? fallbackSpeaker?.TTSModelName,
        TTSVendorID: productionSettings?.TTSVendorID ?? fallbackSpeaker?.TTSVendorID,
        TTSVendorName: productionSettings?.TTSVendorName ?? fallbackSpeaker?.TTSVendorName ?? fallbackSpeaker?.Provider,
        VoiceID: productionSettings?.VoiceID ?? fallbackSpeaker?.VoiceID,
        VoiceName: productionSettings?.VoiceName ?? fallbackSpeaker?.VoiceName,
        Speed: productionSettings?.Speed ?? fallbackSpeaker?.SpeakingRate ?? DEFAULT_MEDIA_TTS_SPEED,
        Stability: productionSettings?.Stability ?? fallbackSpeaker?.Stability,
        SimilarityBoost: productionSettings?.SimilarityBoost ?? fallbackSpeaker?.SimilarityBoost,
        Style: productionSettings?.Style ?? fallbackSpeaker?.Style,
        UseSpeakerBoost: productionSettings?.UseSpeakerBoost ?? fallbackSpeaker?.UseSpeakerBoost,
        Instructions: productionSettings?.Instructions ?? fallbackSpeaker?.Instructions ?? brandKitDefaults?.VoiceTone,
        Language: productionSettings?.Language,
      };

  const matchedModel = FindCatalogTTSModel(catalogModels, {
    TTSModelID: mergedBase.TTSModelID,
    TTSModelName: mergedBase.TTSModelName,
    TTSVendorID: mergedBase.TTSVendorID,
    TTSVendorName: mergedBase.TTSVendorName,
    Provider: mergedBase.TTSVendorName,
  });
  const sortedCatalog = SortCatalogTTSModels(catalogModels.filter((m) => m.IsActive));
  const selectedModel = matchedModel ?? sortedCatalog[0] ?? null;
  const selectedVendor = ResolveSelectedTTSVendor(selectedModel, mergedBase.TTSVendorID, mergedBase.TTSVendorName);

  const voices = selectedModel?.Voices ?? [];
  const requestedVoiceId = mergedBase.VoiceID?.trim();
  const matchedVoice = requestedVoiceId
    ? voices.find(
        (v) =>
          v.VoiceID.trim().toLowerCase() === requestedVoiceId.toLowerCase() ||
          v.Name.trim().toLowerCase() === requestedVoiceId.toLowerCase(),
      ) ?? null
    : null;
  const selectedVoice = matchedVoice ?? voices[0] ?? null;

  const effective: MediaTTSSettings = {
    ...mergedBase,
    TTSModelID: selectedModel?.ModelID ?? mergedBase.TTSModelID,
    TTSModelName: selectedModel?.ModelName ?? mergedBase.TTSModelName,
    TTSVendorID: selectedVendor?.VendorID ?? mergedBase.TTSVendorID,
    TTSVendorName: selectedVendor?.VendorName ?? mergedBase.TTSVendorName,
    VoiceID: requestedVoiceId || selectedVoice?.VoiceID,
    VoiceName: matchedVoice?.Name ?? mergedBase.VoiceName ?? selectedVoice?.Name,
    Speed: mergedBase.Speed ?? DEFAULT_MEDIA_TTS_SPEED,
  };

  const source: ResolvedEffectiveTTSSettings['Source'] = isInheriting
    ? 'brand-kit'
    : matchedModel || hasExplicitProductionPin
      ? 'production'
      : 'catalog-default';

  return {
    Effective: selectedModel ? ClampTTSSettingsForCapabilities(effective, selectedModel.Capabilities) : effective,
    SelectedModel: selectedModel,
    SelectedVendor: selectedVendor,
    SelectedVoice: selectedVoice,
    Source: source,
    IsInheritingBrandKit: isInheriting,
  };
}

/**
 * Validates that a voice preview URL uses a safe browser audio scheme (`https:` or local loopback `http:`),
 * blocking `javascript:`, `data:`, or arbitrary insecure origins before handing to `new Audio(url)`.
 */
export function IsSafeAudioPreviewUrl(url: string | null | undefined): boolean {
  const trimmed = url?.trim();
  if (!trimmed) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:') {
      return true;
    }
    if (
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '::1')
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/** Structural input for a single raw inference vendor record mapped by {@link BuildTTSCatalogModelsFromRawRecords}. */
export interface RawCatalogTTSVendorInput {
  VendorID: string;
  VendorName?: string | null;
  DriverClass?: string | null;
  APIName?: string | null;
  Priority?: number | null;
  IsConfigured?: boolean;
}

/** Structural input for a single raw AI model record mapped by {@link BuildTTSCatalogModelsFromRawRecords}. */
export interface RawCatalogTTSModelInput {
  ID: string;
  Name: string;
  Description?: string | null;
  APIName?: string | null;
  AIModelType?: string | null;
  IsActive: boolean;
  PowerRank?: number | null;
  ActiveInferenceVendors: ReadonlyArray<RawCatalogTTSVendorInput>;
}

/**
 * Pure L0 helper building sorted {@link MediaTTSModelOption} entries from structural catalog records
 * (shared by client-side `AIEngineBase` fallbacks in L2R React and L3A Angular).
 */
export function BuildTTSCatalogModelsFromRawRecords(
  records: ReadonlyArray<RawCatalogTTSModelInput>,
): MediaTTSModelOption[] {
  const options: MediaTTSModelOption[] = [];

  for (const model of records) {
    const modelType = (model.AIModelType ?? '').trim().toLowerCase();
    if (!model.IsActive || (modelType !== 'tts' && modelType !== 'audio generation')) {
      continue;
    }
    const sortedVendors = [...model.ActiveInferenceVendors].sort(
      (a, b) => (b.Priority ?? 0) - (a.Priority ?? 0),
    );
    if (sortedVendors.length === 0) {
      continue;
    }
    const vendors: MediaTTSVendorOption[] = sortedVendors.map((mv) => ({
      VendorID: mv.VendorID,
      VendorName: mv.VendorName?.trim() || mv.DriverClass?.trim() || 'Vendor',
      DriverClass: mv.DriverClass?.trim() || '',
      ...(mv.APIName?.trim() ? { APIName: mv.APIName.trim() } : {}),
      Priority: mv.Priority ?? 0,
      IsConfigured: mv.IsConfigured !== false,
    }));
    const primary = vendors.find((v) => v.IsConfigured) ?? vendors[0];
    const driverClass = primary?.DriverClass ?? '';
    const apiName = primary?.APIName ?? model.APIName?.trim() ?? undefined;
    const tiers = InferTTSModelTiers(model.Name, apiName, model.PowerRank ?? 0);

    options.push({
      ModelID: model.ID,
      ModelName: model.Name,
      ...(model.Description?.trim() ? { Description: model.Description.trim() } : {}),
      ...(apiName ? { APIName: apiName } : {}),
      PowerRank: model.PowerRank ?? 0,
      IsActive: true,
      QualityTier: tiers.QualityTier,
      LatencyTier: tiers.LatencyTier,
      Vendors: vendors,
      Capabilities: InferTTSCapabilities(driverClass, apiName, model.Name),
      Voices: GetDefaultCatalogVoicesForDriver(driverClass, apiName),
    });
  }

  return SortCatalogTTSModels(options);
}

/** Formats a concise badge/chip summary string such as `"OpenAI TTS · Coral · 1.0x"`. */
export function FormatTTSSelectionSummary(
  resolved: ResolvedEffectiveTTSSettings,
): string {
  const parts: string[] = [];
  const modelLabel = resolved.SelectedModel?.ModelName || resolved.Effective.TTSModelName || resolved.Effective.TTSVendorName;
  if (modelLabel) {
    parts.push(modelLabel);
  }
  const voiceLabel = resolved.SelectedVoice?.Name || resolved.Effective.VoiceName || resolved.Effective.VoiceID;
  if (voiceLabel) {
    parts.push(voiceLabel);
  }
  if (typeof resolved.Effective.Speed === 'number' && Math.abs(resolved.Effective.Speed - 1) >= 0.01) {
    parts.push(`${resolved.Effective.Speed.toFixed(2).replace(/0$/, '')}x`);
  }
  return parts.length > 0 ? parts.join(' · ') : 'Configure Voice';
}

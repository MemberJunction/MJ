import {
  CompareOrderKeys,
  ComputeMediaMasterTimeline,
  CreateAudioMediaProjectSpec,
  CreateImageMediaProjectSpec,
  CreateVideoMediaProjectSpec,
  MEDIA_PROJECT_SPEC_VERSION,
  MEDIA_TICKS_PER_SECOND,
  RecomputeTimelineAnchorSeconds,
  SortByOrderKey,
  type AudioMediaProjectSpec,
  type AudioProductionBrief,
  type ImageAspectRatio,
  type ImageEditMode,
  type ImageIterationSpec,
  type ImageMediaProjectSpec,
  type ImageOutputFormat,
  type ImageStylePreset,
  type ImageVariantSpec,
  type MediaBeatSpec,
  type MediaCommentAnchor,
  type MediaImageRegionAnchor,
  type MediaKind,
  type MediaMasterTimeline,
  type MediaProjectSpec,
  type MediaRenditionRef,
  type MediaTimelineRangeAnchor,
  type MediaTTSSettings,
  type MediaVideoFormat,
  type VideoMediaProjectSpec,
} from '@memberjunction/artifacts-core';
import type {
  MJArtifactRenditionEntity,
  RestrictedFieldRequirement,
} from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import type { MediaTranscriptCue } from '@memberjunction/ng-media-player';
import {
  MediaProjectSpecToVideoGenerationSpec,
  VideoGenerationSpecToMediaProjectSpec,
  type VideoGenerationSpec,
  type VideoProductionManifest,
} from '@memberjunction/video-studio-core';

/** Canonical `MJ: Artifact Types` UUIDs for the Media production hierarchy and published child File types. */
export const MEDIA_STUDIO_ARTIFACT_TYPE_IDS = {
  Media: '4B6940BB-2506-4A0D-BEB1-104D5F782C31',
  ImageProduction: '9C9A7647-DD70-401C-B323-A761DCEA99AF',
  VideoProduction: '2E23F219-E790-4A77-9C86-CB19C711B71E',
  AudioProduction: 'F7D4983B-D947-47AE-AB1C-68E8A5D94D47',
  Image: '0C39419D-DE0C-4269-8D68-37FDE9A2075E',
  Video: 'AE8893ED-05F8-4314-8D6F-F4B758F37A78',
  Audio: '84E1EE5D-52EC-4B8C-A7A2-DF57631337E6',
} as const;

/** Target output artifact kind produced by 1-click Publish. */
export type MediaStudioPublishTargetKind = Extract<
  MJArtifactRenditionEntity['MediaKind'],
  'Image' | 'Video' | 'Audio'
>;

/** Parsed result returned by {@link ParseMediaStudioSpec}. */
export interface ParsedMediaStudioDocument {
  Spec: MediaProjectSpec;
  LegacyVideoSpec: VideoGenerationSpec | null;
  IsLegacyVideoFormat: boolean;
}

/** Structured analysis of restricted data sources inside a Media project spec. */
export interface MediaSpecRestrictedDataAnalysis {
  RestrictedFields: RestrictedFieldRequirement[];
  AllRestrictedSourcesMapped: boolean;
  HasUnmappedRestrictedSources: boolean;
  UnmappedRestrictedSources: string[];
}

/** Governed metadata summary displayed in the 1-click Publish modal prior to publishing. */
export interface MediaStudioPublishMetadata {
  TargetKind: MediaStudioPublishTargetKind;
  DefaultTitle: string;
  Audience: string;
  Sources: string[];
  ContainsRestrictedData: boolean;
  RestrictedDataSummary: string;
  AsOfDate: string | null;
  EstimatedCost: number | null;
  RestrictedFields: RestrictedFieldRequirement[];
  HasUnmappedRestrictedSources: boolean;
  SourceFileID: string | null;
  RenditionID: string | null;
  RecipeKey: string;
  Format: string;
  MimeType: string;
  Width: number | null;
  Height: number | null;
  DurationSeconds: number | null;
  SizeBytes: number | null;
  UnavailableReason?: string | null;
}

/** Rendered image pixel box inside an `object-fit: contain` host element. */
export interface RenderedImageContentRect {
  Left: number;
  Top: number;
  Width: number;
  Height: number;
}

/** Result returned after executing 1-click Publish. */
export interface MediaStudioPublishResult {
  Success: boolean;
  ErrorMessage?: string;
  ChildArtifactID?: string;
  ChildArtifactVersionID?: string;
  ChildVersionNumber?: number;
  RenditionID?: string;
  RecordLinkID?: string;
  TargetKind: MediaStudioPublishTargetKind;
  Title: string;
}

/** Host callback payload emitted when the user clicks "Open in Media Studio" or "Render in Media Studio" inside `<mj-media-studio>`. */
export interface MediaStudioOpenInStudioEvent {
  ArtifactID: string;
  ArtifactVersionID?: string;
  MediaKind: MediaKind;
  Title: string;
  /** When true, instructs Media Studio to open its AI copilot slide-in ready to render, produce, or iterate using the brief. */
  OpenCopilot?: boolean;
}

/** Optional creative brief parameters used to seed a newly created Media Production in Library or Studio. */
export interface StarterMediaBriefOptions {
  /** Primary creative prompt / story / objective describing what the user wants produced. */
  Prompt?: string;
  /** Target audience for the production. */
  Audience?: string;
  /** Optional secondary purpose / key message (Video Productions). */
  Purpose?: string;
  /** Optional pinned Brand Kit ID. */
  BrandKitID?: string;
  /** Optional Video Production archetype ID. */
  ArchetypeID?: string;
  /** Optional Video Production archetype display name. */
  ArchetypeName?: string;
  /** Optional default Video Production aspect ratio (`16:9` | `9:16` | `1:1`). */
  VideoFormat?: MediaVideoFormat;
  /** Optional target Video Production duration in seconds. */
  VideoDurationSeconds?: number;
  /** Optional Audio Production format style. */
  AudioFormatStyle?: AudioProductionBrief['FormatStyle'];
  /** Optional Audio Production output format (`mp3` | `wav`). */
  AudioOutputFormat?: 'mp3' | 'wav';
  /** Optional Image Production style preset. */
  ImageStylePreset?: ImageStylePreset;
  /** Optional Image Production aspect ratio. */
  ImageAspectRatio?: ImageAspectRatio;
  /** Optional Image Production output format. */
  ImageOutputFormat?: ImageOutputFormat;
  /** Optional initial TTS model, voice & audio settings for Video or Audio productions. */
  NarrationSettings?: MediaTTSSettings;
}

/** Event emitted when the user triggers Image generation/editing or Video/Audio rendering from `<mj-media-studio>`. */
export interface MediaStudioGenerationRequestEvent {
  ArtifactID: string;
  MediaKind: MediaKind;
  EditMode: ImageEditMode;
  Prompt: string;
  NegativePrompt?: string;
  SourceVariantID?: string;
  BrandKitID?: string;
  IterationID: string;
}

/** Collaborative anchored comment thread displayed on ImageRegion pins or Audio/Video TimelineRange markers. */
export interface MediaStudioCommentThread {
  ThreadID: string;
  ConversationID?: string;
  AuthorName: string;
  Body: string;
  CreatedAt: string;
  Resolved: boolean;
  AgentMentions: string[];
  AgentReply?: string;
  AgentError?: string;
  IsInvokingAgent?: boolean;
  Anchor: MediaCommentAnchor;
}

/** Resolved active image variant view-model for gallery and hero rendering. */
export interface MediaImageVariantCard {
  Variant: ImageVariantSpec;
  Iteration: ImageIterationSpec | null;
  ImageUrl: string | null;
  AnnotationCount: number;
}

const DEFAULT_COST_ESTIMATE_IMAGE_USD = 0.04; // Standard single frontier image rendition cost estimate in USD
const DEFAULT_COST_ESTIMATE_VIDEO_USD = 0.45; // Standard short video render cost estimate in USD
const DEFAULT_COST_ESTIMATE_AUDIO_USD = 0.08; // Standard FFmpeg + TTS audio briefing cost estimate in USD

/** Returns true when a tombstoned record is still active (not soft-deleted). */
export function IsMediaRecordActive(deletedAt: string | null | undefined): boolean {
  return deletedAt === undefined || deletedAt === null || deletedAt.trim().length === 0;
}

/** Formats integer ticks (`1000 ticks = 1 second`) as `M:SS` or `M:SS.d` timecode text. */
export function FormatTicksAsTimecode(
  ticks: number,
  ticksPerSecond = MEDIA_TICKS_PER_SECOND,
  includeTenths = false,
): string {
  const safeTps = ticksPerSecond > 0 ? ticksPerSecond : MEDIA_TICKS_PER_SECOND;
  const totalSeconds = Math.max(0, Number.isFinite(ticks) ? ticks / safeTps : 0);
  const mins = Math.floor(totalSeconds / 60);
  const remSeconds = totalSeconds - mins * 60;
  if (includeTenths) {
    const whole = Math.floor(remSeconds);
    const tenths = Math.floor((remSeconds - whole) * 10);
    return `${mins}:${String(whole).padStart(2, '0')}.${tenths}`;
  }
  const roundedSecs = Math.floor(remSeconds);
  return `${mins}:${String(roundedSecs).padStart(2, '0')}`;
}

/** Infers default `MediaKind` from an artifact type name. */
export function InferMediaKindFromTypeName(typeName: string | null | undefined): MediaKind {
  const lower = (typeName ?? '').trim().toLowerCase();
  if (lower.includes('image')) {
    return 'image';
  }
  if (lower.includes('audio')) {
    return 'audio';
  }
  return 'video';
}

/** Returns human-readable display label for a `MediaKind`. */
export function GetMediaKindLabel(kind: MediaKind): string {
  switch (kind) {
    case 'image':
      return 'Image Production';
    case 'audio':
      return 'Audio Production';
    case 'video':
    default:
      return 'Video Production';
  }
}

/** Returns Font Awesome icon class for a `MediaKind`. */
export function GetMediaKindIcon(kind: MediaKind): string {
  switch (kind) {
    case 'image':
      return 'fa-solid fa-wand-magic-sparkles';
    case 'audio':
      return 'fa-solid fa-microphone-lines';
    case 'video':
    default:
      return 'fa-solid fa-clapperboard';
  }
}

function isMediaProjectSpecCandidate(raw: Record<string, unknown>): boolean {
  const kind = raw['MediaKind'];
  if (kind !== 'image' && kind !== 'video' && kind !== 'audio') {
    return false;
  }
  if (kind === 'image' && raw['Image'] && typeof raw['Image'] === 'object') {
    return true;
  }
  if (kind === 'video' && raw['Video'] && typeof raw['Video'] === 'object') {
    return true;
  }
  if (kind === 'audio' && raw['Audio'] && typeof raw['Audio'] === 'object') {
    return true;
  }
  return false;
}

function isLegacyVideoGenerationSpec(raw: Record<string, unknown>): boolean {
  return (
    typeof raw['Status'] === 'string' &&
    raw['Film'] !== null &&
    typeof raw['Film'] === 'object' &&
    !Array.isArray(raw['Film'])
  );
}

/**
 * Parses either a unified `MediaProjectSpec` (`image` | `video` | `audio`) or a legacy
 * `VideoGenerationSpec` 1.0 JSON payload into a normalized {@link ParsedMediaStudioDocument}.
 */
export function ParseMediaStudioSpec(
  rawContent: string | null | undefined,
  options?: { ArtifactID?: string; Title?: string; ArtifactTypeName?: string },
): ParsedMediaStudioDocument | null {
  if (!rawContent || typeof rawContent !== 'string' || !rawContent.trim()) {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawContent);
  } catch {
    return null;
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null;
  }

  const record = parsed as Record<string, unknown>;
  if (isMediaProjectSpecCandidate(record)) {
    const spec = parsed as MediaProjectSpec;
    const legacyVideo =
      spec.MediaKind === 'video' ? tryConvertToLegacyVideo(spec) : null;
    return {
      Spec: spec,
      LegacyVideoSpec: legacyVideo,
      IsLegacyVideoFormat: false,
    };
  }

  if (isLegacyVideoGenerationSpec(record)) {
    const rawLegacy = parsed as Partial<VideoGenerationSpec> & {
      Status: VideoGenerationSpec['Status'];
      Film: VideoGenerationSpec['Film'];
    };
    const normalizedLegacy: VideoGenerationSpec = {
      ...rawLegacy,
      SpecVersion: rawLegacy.SpecVersion ?? '1.0',
      Status: rawLegacy.Status,
      Film: {
        OneSentence: rawLegacy.Film?.OneSentence ?? '',
        Audience: rawLegacy.Film?.Audience ?? '',
        Purpose: rawLegacy.Film?.Purpose ?? '',
        DurationSeconds: rawLegacy.Film?.DurationSeconds ?? 30,
        Formats: Array.isArray(rawLegacy.Film?.Formats) && rawLegacy.Film.Formats.length > 0
          ? rawLegacy.Film.Formats
          : ['16:9'],
        Language: rawLegacy.Film?.Language ?? 'en-US',
      },
      Assets: rawLegacy.Assets ?? {
        Approved: [],
        Required: [],
        Generate: [],
        NeverInvent: [],
      },
      Style: rawLegacy.Style ?? {
        Palette: [],
        Typography: [],
        Composition: '',
        Pacing: {
          AvgSecondsBetweenChanges: 3,
          HoldRules: '',
          MinBeatDurationSeconds: 2,
          MaxBeatDurationSeconds: 8,
        },
        MotionRules: [],
        Keep: [],
        Avoid: [],
        References: [],
      },
      Beats: Array.isArray(rawLegacy.Beats) ? rawLegacy.Beats : [],
      DataBindings: Array.isArray(rawLegacy.DataBindings) ? rawLegacy.DataBindings : [],
      Audio: rawLegacy.Audio ?? {
        Narration: { Enabled: false, Script: [] },
        Captions: 'Sidecar',
        Cues: [],
      },
      Render: rawLegacy.Render ?? {
        Renderer: 'HyperFrames',
        Fps: 30,
        Quality: 'standard',
      },
      Interaction: rawLegacy.Interaction ?? {
        Mode: 'Autonomous',
        MaxRepairRounds: 2,
      },
      Deliverables: rawLegacy.Deliverables ?? {
        Formats: rawLegacy.Film?.Formats ?? ['16:9'],
        Poster: true,
        ContactSheets: false,
        Source: false,
        Captions: true,
      },
      Review: rawLegacy.Review ?? {
        Gates: [],
        Rounds: [],
      },
    } as VideoGenerationSpec;
    try {
      const converted = VideoGenerationSpecToMediaProjectSpec(normalizedLegacy, {
        ProjectID: options?.ArtifactID || undefined,
        Title: options?.Title || normalizedLegacy.Film?.OneSentence || undefined,
      });
      return {
        Spec: converted,
        LegacyVideoSpec: normalizedLegacy,
        IsLegacyVideoFormat: true,
      };
    } catch {
      return null;
    }
  }

  return null;
}

function tryConvertToLegacyVideo(spec: VideoMediaProjectSpec): VideoGenerationSpec | null {
  try {
    return MediaProjectSpecToVideoGenerationSpec(spec);
  } catch {
    return null;
  }
}

/**
 * Serializes an updated `MediaProjectSpec` back to JSON, preserving legacy `VideoGenerationSpec` 1.0
 * encoding (with `MediaExtensions`) when the source artifact originally stored a legacy spec.
 */
export function SerializeMediaStudioSpec(
  spec: MediaProjectSpec,
  preserveLegacyVideoFormat: boolean,
): string {
  const stamped: MediaProjectSpec = {
    ...spec,
    SpecVersion: MEDIA_PROJECT_SPEC_VERSION,
    UpdatedAt: new Date().toISOString(),
  };
  if (preserveLegacyVideoFormat && stamped.MediaKind === 'video') {
    const legacy = tryConvertToLegacyVideo(stamped);
    if (legacy) {
      return JSON.stringify(legacy, null, 2);
    }
  }
  return JSON.stringify(stamped, null, 2);
}

const DEFAULT_VIDEO_DURATION_SECONDS = 30; // Default target video length (30s) when creating a blank production
const MIN_VIDEO_DURATION_SECONDS = 5; // Minimum allowed target video duration in seconds
const MAX_VIDEO_DURATION_SECONDS = 300; // Maximum allowed target video duration in seconds for starter briefs

/** Creates a starter `MediaProjectSpec` for a given modality, seeded with optional brief parameters. */
export function CreateStarterMediaProjectSpec(
  kind: MediaKind,
  projectId: string,
  title: string,
  brief?: StarterMediaBriefOptions,
): MediaProjectSpec {
  const prompt = brief?.Prompt?.trim() || '';
  const audience = brief?.Audience?.trim() || '';
  const brandKitId = brief?.BrandKitID?.trim() || undefined;

  if (kind === 'image') {
    return CreateImageMediaProjectSpec(
      projectId,
      title,
      {
        Objective: prompt || 'Create a brand-aligned hero visual.',
        Audience: audience || 'Executive & Product Stakeholders',
        Subject: prompt || title,
        StylePreset: brief?.ImageStylePreset ?? 'editorial',
        AspectRatio: brief?.ImageAspectRatio ?? '16:9',
        OutputFormat: brief?.ImageOutputFormat ?? 'png',
        ...(brandKitId ? { BrandKitID: brandKitId } : {}),
      },
      brandKitId ? { BrandKitID: brandKitId } : undefined,
    );
  }
  if (kind === 'audio') {
    const spec = CreateAudioMediaProjectSpec(
      projectId,
      title,
      {
        Title: title,
        Objective: prompt || 'Deliver a clear, concise executive audio briefing.',
        Audience: audience || 'Leadership Team',
        FormatStyle: brief?.AudioFormatStyle ?? 'briefing',
        Language: 'en-US',
        ...(brandKitId ? { BrandKitID: brandKitId } : {}),
      },
      brandKitId ? { BrandKitID: brandKitId } : undefined,
    );
    if (brief?.AudioOutputFormat) {
      spec.Audio.OutputFormat = brief.AudioOutputFormat;
    }
    if (brief?.NarrationSettings) {
      spec.Audio.NarrationSettings = structuredClone(brief.NarrationSettings);
      if (brief.NarrationSettings.VoiceID?.trim()) {
        spec.Audio.SpeakersById['host-primary'] = {
          SpeakerID: 'host-primary',
          Name: brief.NarrationSettings.VoiceName?.trim() || 'Primary Host',
          Role: 'Host',
          Provider: brief.NarrationSettings.TTSVendorName?.trim() || '',
          VoiceID: brief.NarrationSettings.VoiceID.trim(),
          ...(brief.NarrationSettings.VoiceName?.trim() ? { VoiceName: brief.NarrationSettings.VoiceName.trim() } : {}),
          ...(brief.NarrationSettings.TTSModelID?.trim() ? { TTSModelID: brief.NarrationSettings.TTSModelID.trim() } : {}),
          ...(brief.NarrationSettings.TTSModelName?.trim() ? { TTSModelName: brief.NarrationSettings.TTSModelName.trim() } : {}),
          ...(brief.NarrationSettings.TTSVendorID?.trim() ? { TTSVendorID: brief.NarrationSettings.TTSVendorID.trim() } : {}),
          ...(brief.NarrationSettings.TTSVendorName?.trim() ? { TTSVendorName: brief.NarrationSettings.TTSVendorName.trim() } : {}),
          ...(typeof brief.NarrationSettings.Speed === 'number' ? { SpeakingRate: brief.NarrationSettings.Speed } : {}),
          ...(typeof brief.NarrationSettings.Stability === 'number' ? { Stability: brief.NarrationSettings.Stability } : {}),
          ...(typeof brief.NarrationSettings.SimilarityBoost === 'number'
            ? { SimilarityBoost: brief.NarrationSettings.SimilarityBoost }
            : {}),
          ...(typeof brief.NarrationSettings.Style === 'number' ? { Style: brief.NarrationSettings.Style } : {}),
          ...(typeof brief.NarrationSettings.UseSpeakerBoost === 'boolean'
            ? { UseSpeakerBoost: brief.NarrationSettings.UseSpeakerBoost }
            : {}),
          ...(brief.NarrationSettings.Instructions?.trim()
            ? { Instructions: brief.NarrationSettings.Instructions.trim() }
            : {}),
        };
      }
    }
    return spec;
  }

  const rawDuration = brief?.VideoDurationSeconds;
  const durationSeconds =
    typeof rawDuration === 'number' && Number.isFinite(rawDuration)
      ? Math.max(MIN_VIDEO_DURATION_SECONDS, Math.min(MAX_VIDEO_DURATION_SECONDS, Math.round(rawDuration)))
      : DEFAULT_VIDEO_DURATION_SECONDS;
  const videoFormat: MediaVideoFormat = brief?.VideoFormat ?? '16:9';

  const videoSpec = CreateVideoMediaProjectSpec(
    projectId,
    title,
    {
      OneSentence: prompt || title,
      Audience: audience || 'Leadership Team',
      Purpose: brief?.Purpose?.trim() || prompt || 'Structured visual narrative briefing.',
      TargetDurationTicks: durationSeconds * MEDIA_TICKS_PER_SECOND,
      Formats: [videoFormat],
      Language: 'en-US',
    },
    brandKitId ? { BrandKitID: brandKitId } : undefined,
  );
  if (brief?.ArchetypeName?.trim()) {
    videoSpec.Video.Archetype = {
      ...(brief.ArchetypeID?.trim() ? { ArchetypeID: brief.ArchetypeID.trim() } : {}),
      Name: brief.ArchetypeName.trim(),
    };
  }
  if (brief?.NarrationSettings) {
    videoSpec.Video.NarrationSettings = structuredClone(brief.NarrationSettings);
    if (brief.NarrationSettings.VoiceID?.trim()) {
      videoSpec.Video.SpeakersById['narrator-primary'] = {
        SpeakerID: 'narrator-primary',
        Name: brief.NarrationSettings.VoiceName?.trim() || 'Primary Narrator',
        Role: 'Narrator',
        Provider: brief.NarrationSettings.TTSVendorName?.trim() || '',
        VoiceID: brief.NarrationSettings.VoiceID.trim(),
        ...(brief.NarrationSettings.VoiceName?.trim() ? { VoiceName: brief.NarrationSettings.VoiceName.trim() } : {}),
        ...(brief.NarrationSettings.TTSModelID?.trim() ? { TTSModelID: brief.NarrationSettings.TTSModelID.trim() } : {}),
        ...(brief.NarrationSettings.TTSModelName?.trim() ? { TTSModelName: brief.NarrationSettings.TTSModelName.trim() } : {}),
        ...(brief.NarrationSettings.TTSVendorID?.trim() ? { TTSVendorID: brief.NarrationSettings.TTSVendorID.trim() } : {}),
        ...(brief.NarrationSettings.TTSVendorName?.trim() ? { TTSVendorName: brief.NarrationSettings.TTSVendorName.trim() } : {}),
        ...(typeof brief.NarrationSettings.Speed === 'number' ? { SpeakingRate: brief.NarrationSettings.Speed } : {}),
        ...(typeof brief.NarrationSettings.Stability === 'number' ? { Stability: brief.NarrationSettings.Stability } : {}),
        ...(typeof brief.NarrationSettings.SimilarityBoost === 'number'
          ? { SimilarityBoost: brief.NarrationSettings.SimilarityBoost }
          : {}),
        ...(typeof brief.NarrationSettings.Style === 'number' ? { Style: brief.NarrationSettings.Style } : {}),
        ...(typeof brief.NarrationSettings.UseSpeakerBoost === 'boolean'
          ? { UseSpeakerBoost: brief.NarrationSettings.UseSpeakerBoost }
          : {}),
        ...(brief.NarrationSettings.Instructions?.trim()
          ? { Instructions: brief.NarrationSettings.Instructions.trim() }
          : {}),
      };
    }
  }
  return videoSpec;
}

/** Returns active beats sorted by fractional `OrderKey` for Video or Audio specs. */
export function GetActiveOrderedBeats(spec: MediaProjectSpec): MediaBeatSpec[] {
  if (spec.MediaKind === 'image') {
    return [];
  }
  const beatsMap = spec.MediaKind === 'video' ? spec.Video.BeatsById : spec.Audio.BeatsById;
  return SortByOrderKey(
    Object.values(beatsMap).filter((b) => b && IsMediaRecordActive(b.DeletedAt)),
    (a, b) => CompareOrderKeys(a.BeatID, b.BeatID),
  );
}

/** Builds clickable `MediaTranscriptCue[]` from the derived master timeline of an Audio or Video spec. */
export function BuildTranscriptCuesFromMediaSpec(
  spec: MediaProjectSpec,
  timeline?: MediaMasterTimeline,
): MediaTranscriptCue[] {
  if (spec.MediaKind === 'image') {
    return [];
  }
  const computed = timeline ?? ComputeMediaMasterTimeline(spec);
  const speakers = spec.MediaKind === 'video' ? spec.Video.SpeakersById : spec.Audio.SpeakersById;
  const lineMetaMap = spec.MediaKind === 'video' ? spec.Video.LineMetaById : spec.Audio.LineMetaById;
  const cues: MediaTranscriptCue[] = [];

  for (const line of computed.Lines) {
    const trimmedText = line.Text.trim();
    if (!trimmedText) {
      continue;
    }
    const meta = lineMetaMap[line.LineID];
    const speaker = meta?.SpeakerID ? speakers[meta.SpeakerID] : undefined;
    const startMs = Math.round(line.StartSeconds * 1000);
    const endMs = Math.round(line.EndSeconds * 1000);
    cues.push({
      Id: line.LineID,
      StartMs: startMs,
      ...(endMs > startMs ? { EndMs: endMs } : {}),
      ...(speaker?.Name ? { SpeakerLabel: speaker.Name } : {}),
      Text: trimmedText,
    });
  }
  return cues;
}

/** Resolves active image variants ordered by iteration `OrderKey` descending (newest first). */
export function GetActiveImageVariants(spec: ImageMediaProjectSpec): ImageVariantSpec[] {
  const iterations = spec.Image.IterationsById;
  return Object.values(spec.Image.VariantsById)
    .filter((v) => v && IsMediaRecordActive(v.DeletedAt))
    .sort((a, b) => {
      const iterA = iterations[a.IterationID]?.OrderKey ?? '';
      const iterB = iterations[b.IterationID]?.OrderKey ?? '';
      const cmp = CompareOrderKeys(iterB, iterA);
      if (cmp !== 0) {
        return cmp;
      }
      return CompareOrderKeys(a.VariantID, b.VariantID);
    });
}

/** Resolves active image iterations ordered by `OrderKey` ascending. */
export function GetActiveImageIterations(spec: ImageMediaProjectSpec): ImageIterationSpec[] {
  return SortByOrderKey(
    Object.values(spec.Image.IterationsById).filter((it) => it && IsMediaRecordActive(it.DeletedAt)),
    (a, b) => CompareOrderKeys(a.IterationID, b.IterationID),
  );
}

const AUDIO_RENDITION_FORMATS: ReadonlySet<string> = new Set([
  'mp3',
  'wav',
  'ogg',
  'm4a',
  'aac',
  'flac',
  'opus',
]);
const NON_AUDIO_RENDITION_FORMATS: ReadonlySet<string> = new Set([
  'mp4',
  'webm',
  'mov',
  'mkv',
  'png',
  'webp',
  'svg',
  'jpg',
  'jpeg',
]);

function isAudioRenditionRef(rendition: MediaRenditionRef): boolean {
  const fmt = (rendition.Format ?? '').trim().toLowerCase();
  if (AUDIO_RENDITION_FORMATS.has(fmt)) {
    return true;
  }
  if (NON_AUDIO_RENDITION_FORMATS.has(fmt)) {
    return false;
  }
  const recipe = (rendition.RecipeKey ?? '').trim().toLowerCase();
  return recipe.includes('audio');
}

function idsMatchLoose(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) {
    return false;
  }
  return UUIDsEqual(a, b) || a.trim().toLowerCase() === b.trim().toLowerCase();
}

function recipeMatchesVideoFormat(recipeKey: string | null | undefined, format: MediaVideoFormat): boolean {
  if (!recipeKey) {
    return false;
  }
  const slug = format.replace(':', 'x').toLowerCase();
  const pattern = new RegExp(`(^|[^0-9])${slug}([^0-9]|$)`, 'i');
  return pattern.test(recipeKey);
}

/** Extracts primary audio rendition reference for an Audio Production (or Video Production audio cut). Returns `null` when no audio rendition exists. */
export function FindPrimaryAudioRendition(spec: MediaProjectSpec): MediaRenditionRef | null {
  const renditions = Object.values(spec.RenditionsById ?? {}).filter(
    (r) => r && IsMediaRecordActive(r.DeletedAt),
  );
  return renditions.find((r) => isAudioRenditionRef(r)) ?? null;
}

/**
 * Matches a rendered video `MediaRenditionRef` strictly for the requested aspect ratio format
 * (by exact `FileID` or format-specific `RecipeKey`), with zero cross-format fallbacks.
 */
export function FindVideoRenditionForFormat(
  spec: VideoMediaProjectSpec,
  format: MediaVideoFormat,
  expectedFileId?: string | null,
): MediaRenditionRef | null {
  const renditions = Object.values(spec.RenditionsById ?? {}).filter(
    (r) => r && IsMediaRecordActive(r.DeletedAt) && !isAudioRenditionRef(r),
  );
  if (expectedFileId) {
    const byFileId = renditions.find((r) => idsMatchLoose(r.FileID, expectedFileId));
    if (byFileId) {
      return byFileId;
    }
  }
  return renditions.find((r) => recipeMatchesVideoFormat(r.RecipeKey, format)) ?? null;
}

function extractViewBindingIdFromUsage(usage: string | null | undefined): string | null {
  if (!usage) {
    return null;
  }
  const match = /^view binding \(([^)]+)\)$/i.exec(usage.trim());
  return match?.[1]?.trim().toLowerCase() || null;
}

/**
 * Analyzes all restricted data sources in a Media spec (`DataBindingsById`, `SourcesById`, and
 * `Video.DataSnapshot.Sources`), extracting normalized {@link RestrictedFieldRequirement} entries
 * and reporting whether every restricted source could be exhaustively mapped to entity/field rules.
 *
 * Saved queries (`SourceKind: 'Query'`), linked artifacts (`SourceKind: 'Artifact'`), bindings
 * without an `EntityName`, unlinked query/view/artifact `SourcesById` entries, and free-text
 * snapshot sources cannot be exhaustively mapped client-side and set
 * `HasUnmappedRestrictedSources = true` so published renditions fail closed with a principal
 * constraint alongside any mapped `RestrictedFields`.
 */
export function AnalyzeMediaSpecRestrictedData(
  spec: MediaProjectSpec,
): MediaSpecRestrictedDataAnalysis {
  const activeBindings = Object.values(spec.DataBindingsById ?? {}).filter(
    (b) => b && IsMediaRecordActive(b.DeletedAt),
  );
  const byEntityKey = new Map<
    string,
    { EntityName: string; WholeEntity: boolean; Fields: Map<string, string> }
  >();
  const unmappedSources: string[] = [];
  const mappedViewIds = new Set<string>();
  const mappedViewLabels = new Set<string>();

  for (const binding of activeBindings) {
    const entityName = (binding.EntityName ?? '').trim();
    if (entityName) {
      const entityKey = entityName.toLowerCase();
      let entry = byEntityKey.get(entityKey);
      if (!entry) {
        entry = { EntityName: entityName, WholeEntity: false, Fields: new Map<string, string>() };
        byEntityKey.set(entityKey, entry);
      }

      const validFields = Array.isArray(binding.Fields)
        ? binding.Fields.map((f) => (typeof f === 'string' ? f.trim() : '')).filter(Boolean)
        : [];
      if (validFields.length === 0) {
        entry.WholeEntity = true;
        entry.Fields.clear();
      } else if (!entry.WholeEntity) {
        for (const field of validFields) {
          const fKey = field.toLowerCase();
          if (!entry.Fields.has(fKey)) {
            entry.Fields.set(fKey, field);
          }
        }
      }
    }

    const bindingLabel = binding.Label || binding.QueryID || binding.Key || binding.BindingID;
    const hasBindingSnapshotSources =
      Array.isArray(binding.SnapshotSources) &&
      binding.SnapshotSources.some((s) => typeof s === 'string' && s.trim().length > 0);

    if (binding.SourceKind === 'Query') {
      // Saved queries can read underlying restricted entities/columns beyond any single EntityName hint.
      unmappedSources.push(`Query binding: ${bindingLabel}`);
    } else if (binding.SourceKind === 'Artifact') {
      unmappedSources.push(`Artifact binding: ${bindingLabel}`);
    } else if (!entityName) {
      unmappedSources.push(`${binding.SourceKind} binding: ${bindingLabel}`);
    } else if (binding.SourceKind === 'View') {
      const viewIdParam = binding.Parameters?.['ViewID'];
      if (typeof viewIdParam === 'string' && viewIdParam.trim()) {
        mappedViewIds.add(viewIdParam.trim().toLowerCase());
      }
      if (binding.Label?.trim()) {
        mappedViewLabels.add(binding.Label.trim().toLowerCase());
      }
    }

    if (hasBindingSnapshotSources) {
      for (const snapSource of binding.SnapshotSources ?? []) {
        const trimmed = typeof snapSource === 'string' ? snapSource.trim() : '';
        if (trimmed) {
          unmappedSources.push(`Binding snapshot source: ${trimmed}`);
        }
      }
    }
  }

  const activeSourceRefs = Object.values(spec.SourcesById ?? {}).filter(
    (s) => s && IsMediaRecordActive(s.DeletedAt),
  );
  for (const src of activeSourceRefs) {
    if (src.Kind === 'query' || src.Kind === 'artifact') {
      unmappedSources.push(`${src.Kind} source: ${src.Label || src.SourceID}`);
    } else if (src.Kind === 'view') {
      const usageViewId = extractViewBindingIdFromUsage(src.Usage);
      const labelLower = (src.Label ?? '').trim().toLowerCase();
      const matchedMappedView =
        (usageViewId !== null && mappedViewIds.has(usageViewId)) ||
        (usageViewId === null && labelLower.length > 0 && mappedViewLabels.has(labelLower));
      if (!matchedMappedView) {
        unmappedSources.push(`view source: ${src.Label || src.SourceID}`);
      }
    }
  }

  if (spec.MediaKind === 'video' && Array.isArray(spec.Video.DataSnapshot?.Sources)) {
    for (const snapSource of spec.Video.DataSnapshot.Sources) {
      const trimmed = typeof snapSource === 'string' ? snapSource.trim() : '';
      if (trimmed) {
        unmappedSources.push(`Video snapshot source: ${trimmed}`);
      }
    }
  }

  const restrictedFields = Array.from(byEntityKey.values())
    .sort((a, b) => a.EntityName.localeCompare(b.EntityName))
    .map((entry) => ({
      EntityName: entry.EntityName,
      ...(!entry.WholeEntity && entry.Fields.size > 0
        ? { Fields: Array.from(entry.Fields.values()) }
        : {}),
    }));

  const uniqueUnmapped = Array.from(new Set(unmappedSources));
  return {
    RestrictedFields: restrictedFields,
    AllRestrictedSourcesMapped: uniqueUnmapped.length === 0,
    HasUnmappedRestrictedSources: uniqueUnmapped.length > 0,
    UnmappedRestrictedSources: uniqueUnmapped,
  };
}

/**
 * Extracts normalized {@link RestrictedFieldRequirement} entries from a Media spec's active
 * `DataBindingsById` records so published renditions emit valid `RenditionDataPolicy` JSON.
 */
export function BuildRestrictedFieldsFromMediaSpec(
  spec: MediaProjectSpec,
): RestrictedFieldRequirement[] {
  return AnalyzeMediaSpecRestrictedData(spec).RestrictedFields;
}

/**
 * Computes the actual rendered image rectangle inside an `object-fit: contain` host box
 * using the image's natural pixel dimensions so region pins and clicks map strictly to image pixels.
 */
export function ComputeContainedImageRect(
  containerRect: { left: number; top: number; width: number; height: number },
  naturalWidth: number,
  naturalHeight: number,
): RenderedImageContentRect {
  if (containerRect.width <= 0 || containerRect.height <= 0) {
    return { Left: containerRect.left, Top: containerRect.top, Width: 0, Height: 0 };
  }
  if (
    !Number.isFinite(naturalWidth) ||
    !Number.isFinite(naturalHeight) ||
    naturalWidth <= 0 ||
    naturalHeight <= 0
  ) {
    return {
      Left: containerRect.left,
      Top: containerRect.top,
      Width: containerRect.width,
      Height: containerRect.height,
    };
  }
  const containerAspect = containerRect.width / containerRect.height;
  const imageAspect = naturalWidth / naturalHeight;
  if (imageAspect > containerAspect) {
    const renderedWidth = containerRect.width;
    const renderedHeight = containerRect.width / imageAspect;
    return {
      Left: containerRect.left,
      Top: containerRect.top + (containerRect.height - renderedHeight) / 2,
      Width: renderedWidth,
      Height: renderedHeight,
    };
  }
  const renderedHeight = containerRect.height;
  const renderedWidth = containerRect.height * imageAspect;
  return {
    Left: containerRect.left + (containerRect.width - renderedWidth) / 2,
    Top: containerRect.top,
    Width: renderedWidth,
    Height: renderedHeight,
  };
}

/**
 * Resolves the beat on `timeline` containing `playheadTicks` (never relying on an unrelated
 * `SelectedBeatID`), computes the offset within that beat, and clamps `[StartOffsetTicks, EndOffsetTicks]`
 * strictly to `[0, beat.DurationTicks]`.
 */
export function ResolveTimelineCommentAnchorAtPlayhead(
  timeline: MediaMasterTimeline | null | undefined,
  playheadTicks: number,
  rangeTicks: number,
  fallbackBeatId?: string | null,
): { BeatID: string; StartOffsetTicks: number; EndOffsetTicks: number } | null {
  if (!timeline || timeline.Beats.length === 0) {
    return null;
  }
  const clampedPlayhead = Math.max(
    0,
    Math.round(Number.isFinite(playheadTicks) ? playheadTicks : 0),
  );
  let targetBeat =
    timeline.Beats.find((b) => clampedPlayhead >= b.StartTicks && clampedPlayhead < b.EndTicks) ??
    null;

  if (!targetBeat) {
    const lastBeat = timeline.Beats[timeline.Beats.length - 1];
    if (clampedPlayhead >= lastBeat.EndTicks) {
      targetBeat = lastBeat;
    } else {
      // Playhead falls inside a silence gap between beats: anchor to the nearest preceding beat (or first beat).
      for (let i = timeline.Beats.length - 1; i >= 0; i--) {
        if (timeline.Beats[i].StartTicks <= clampedPlayhead) {
          targetBeat = timeline.Beats[i];
          break;
        }
      }
      targetBeat =
        targetBeat ??
        (fallbackBeatId ? timeline.BeatsById[fallbackBeatId] ?? null : null) ??
        timeline.Beats[0];
    }
  }

  const beatDuration = Math.max(0, targetBeat.DurationTicks);
  const startOffsetTicks = Math.max(
    0,
    Math.min(beatDuration, clampedPlayhead - targetBeat.StartTicks),
  );
  const safeRange = Math.max(0, Math.round(Number.isFinite(rangeTicks) ? rangeTicks : 0));
  const endOffsetTicks = Math.max(
    startOffsetTicks,
    Math.min(beatDuration, startOffsetTicks + safeRange),
  );

  return {
    BeatID: targetBeat.BeatID,
    StartOffsetTicks: startOffsetTicks,
    EndOffsetTicks: endOffsetTicks,
  };
}

/** Extracts sidecar file IDs (`captions.vtt`, `peaks.json`, `poster`) from a Media spec's sources or output manifest. */
export function ExtractMediaSidecarFileIds(spec: MediaProjectSpec): {
  PosterFileID: string | null;
  CaptionsFileID: string | null;
  PeaksFileID: string | null;
} {
  let posterFileId: string | null = null;
  let captionsFileId: string | null = null;
  let peaksFileId: string | null = null;

  if (spec.MediaKind === 'video' && spec.Video.OutputManifest) {
    const manifest = spec.Video.OutputManifest as Partial<VideoProductionManifest> & {
      PeaksFileID?: string;
    };
    if (typeof manifest.PosterFileID === 'string' && !manifest.PosterFileID.startsWith('inline:')) {
      posterFileId = manifest.PosterFileID;
    }
    if (typeof manifest.CaptionsFileID === 'string' && !manifest.CaptionsFileID.startsWith('inline:')) {
      captionsFileId = manifest.CaptionsFileID;
    }
    if (typeof manifest.PeaksFileID === 'string' && !manifest.PeaksFileID.startsWith('inline:')) {
      peaksFileId = manifest.PeaksFileID;
    }
  }

  for (const src of Object.values(spec.SourcesById ?? {})) {
    if (!src || !IsMediaRecordActive(src.DeletedAt) || !src.FileID) {
      continue;
    }
    const labelLower = `${src.Label ?? ''} ${src.Usage ?? ''} ${src.SourceID}`.toLowerCase();
    if (!captionsFileId && (labelLower.includes('captions') || labelLower.includes('.vtt'))) {
      captionsFileId = src.FileID;
    }
    if (!peaksFileId && (labelLower.includes('peaks') || labelLower.includes('waveform'))) {
      peaksFileId = src.FileID;
    }
    if (!posterFileId && labelLower.includes('poster')) {
      posterFileId = src.FileID;
    }
  }

  return {
    PosterFileID: posterFileId,
    CaptionsFileID: captionsFileId,
    PeaksFileID: peaksFileId,
  };
}

/**
 * Computes governed Publish modal metadata (audience, sources, restricted-data disclosure,
 * as-of date, estimated cost, and file/rendition bindings) for Image, Video, or Audio Cut publish.
 */
export function BuildMediaPublishMetadata(
  spec: MediaProjectSpec,
  options: {
    SelectedVariantID?: string | null;
    SelectedVideoFormat?: MediaVideoFormat;
    TargetKind?: MediaStudioPublishTargetKind;
    PersistedContainsRestrictedData?: boolean;
  } = {},
): MediaStudioPublishMetadata {
  const activeSourceRefs = Object.values(spec.SourcesById ?? {}).filter(
    (s) => s && IsMediaRecordActive(s.DeletedAt),
  );
  const activeSources = activeSourceRefs.map((s) => s.Label || s.SourceID);
  const activeDataBindings = Object.values(spec.DataBindingsById ?? {}).filter(
    (b) => b && IsMediaRecordActive(b.DeletedAt),
  );
  const dataBindingLabels = activeDataBindings.map(
    (b) => b.Label || b.EntityName || b.QueryID || b.Key,
  );
  const snapshotSources =
    spec.MediaKind === 'video' ? (spec.Video.DataSnapshot?.Sources ?? []) : [];
  const allSources = Array.from(new Set([...activeSources, ...dataBindingLabels, ...snapshotSources]));

  const hasPotentiallyRestrictedSources = activeSourceRefs.some(
    (s) => s.Kind === 'query' || s.Kind === 'view' || s.Kind === 'artifact',
  );
  const restrictedAnalysis = AnalyzeMediaSpecRestrictedData(spec);
  const restrictedFields = restrictedAnalysis.RestrictedFields;
  const hasRestrictedData =
    activeDataBindings.length > 0 ||
    snapshotSources.length > 0 ||
    hasPotentiallyRestrictedSources ||
    restrictedAnalysis.HasUnmappedRestrictedSources ||
    Boolean(options.PersistedContainsRestrictedData);
  const asOfDate =
    (spec.MediaKind === 'video' ? spec.Video.DataSnapshot?.AsOf : null) ??
    activeDataBindings.find((b) => Boolean(b.SnapshotAsOf))?.SnapshotAsOf ??
    null;

  if (spec.MediaKind === 'image') {
    const imgSpec = spec as ImageMediaProjectSpec;
    const variants = GetActiveImageVariants(imgSpec);
    const chosen =
      (options.SelectedVariantID ? imgSpec.Image.VariantsById[options.SelectedVariantID] : undefined) ??
      variants.find((v) => v.IsSelected) ??
      variants[0] ??
      null;
    const fmt = chosen?.Format ?? imgSpec.Image.CreativeBrief.OutputFormat ?? 'png';
    const mime =
      fmt === 'svg' ? 'image/svg+xml' : fmt === 'webp' ? 'image/webp' : 'image/png';
    const sourceFileId = chosen?.FileID ?? null;
    return {
      TargetKind: 'Image',
      DefaultTitle: chosen?.Label || spec.Title || 'Published Image',
      Audience: imgSpec.Image.CreativeBrief.Audience || 'Internal Stakeholders',
      Sources: allSources,
      ContainsRestrictedData: hasRestrictedData,
      RestrictedDataSummary: hasRestrictedData
        ? 'This visual references governed MJ data or linked artifacts. Audience sharing on the published Image requires restricted-data entitlement verification.'
        : 'No restricted FLS/RLS data bindings detected in this production.',
      AsOfDate: asOfDate,
      EstimatedCost: chosen?.Provenance?.Cost ?? DEFAULT_COST_ESTIMATE_IMAGE_USD,
      RestrictedFields: restrictedFields,
      HasUnmappedRestrictedSources: restrictedAnalysis.HasUnmappedRestrictedSources,
      SourceFileID: sourceFileId,
      RenditionID: chosen?.RenditionID ?? null,
      RecipeKey: `image-${imgSpec.Image.CreativeBrief.AspectRatio.replace(':', 'x')}-${fmt}`,
      Format: fmt,
      MimeType: mime,
      Width: chosen?.Width ?? null,
      Height: chosen?.Height ?? null,
      DurationSeconds: null,
      SizeBytes: null,
      UnavailableReason: sourceFileId
        ? null
        : 'No rendered image file is attached to this variant yet. Select a storage-backed variant before publishing.',
    };
  }

  const timeline = ComputeMediaMasterTimeline(spec);
  if (spec.MediaKind === 'audio' || options.TargetKind === 'Audio') {
    const audioRendition = FindPrimaryAudioRendition(spec);
    const audioBriefAudience =
      spec.MediaKind === 'audio'
        ? (spec as AudioMediaProjectSpec).Audio.Brief.Audience
        : spec.Video.Brief.Audience;
    const fmt =
      audioRendition?.Format ??
      (spec.MediaKind === 'audio' ? (spec as AudioMediaProjectSpec).Audio.OutputFormat ?? 'mp3' : 'mp3');
    const mime = fmt === 'wav' ? 'audio/wav' : 'audio/mpeg';
    const sourceFileId = audioRendition?.FileID ?? null;
    return {
      TargetKind: 'Audio',
      DefaultTitle: `${spec.Title || 'Audio Production'} (Audio Cut)`,
      Audience: audioBriefAudience || 'Internal Stakeholders',
      Sources: allSources,
      ContainsRestrictedData: hasRestrictedData,
      RestrictedDataSummary: hasRestrictedData
        ? 'This audio cut incorporates governed MJ data or linked artifacts. Widening audience sharing requires entitlement to the underlying restricted data.'
        : 'No restricted FLS/RLS data bindings detected in this audio cut.',
      AsOfDate: asOfDate,
      EstimatedCost: DEFAULT_COST_ESTIMATE_AUDIO_USD,
      RestrictedFields: restrictedFields,
      HasUnmappedRestrictedSources: restrictedAnalysis.HasUnmappedRestrictedSources,
      SourceFileID: sourceFileId,
      RenditionID: audioRendition?.RenditionID ?? null,
      RecipeKey: audioRendition?.RecipeKey || `audio-${fmt}-briefing`,
      Format: fmt,
      MimeType: mime,
      Width: null,
      Height: null,
      DurationSeconds:
        audioRendition?.DurationTicks != null
          ? audioRendition.DurationTicks / spec.TimebaseTicksPerSecond
          : timeline.TotalDurationSeconds || null,
      SizeBytes: audioRendition?.SizeBytes ?? null,
      UnavailableReason: sourceFileId
        ? null
        : 'No audio rendition is available for this production yet. Render an audio cut before publishing.',
    };
  }

  const fmt = options.SelectedVideoFormat ?? spec.Video.Brief.Formats[0] ?? '16:9';
  const manifest = spec.Video.OutputManifest as Partial<VideoProductionManifest> | undefined;
  const renderedVideo = manifest?.Videos?.[fmt] ?? null;
  const matchingRendition = FindVideoRenditionForFormat(spec, fmt, renderedVideo?.FileID ?? null);
  const sourceFileId = renderedVideo?.FileID ?? matchingRendition?.FileID ?? null;

  return {
    TargetKind: 'Video',
    DefaultTitle: `${spec.Title || 'Video Production'} (${fmt})`,
    Audience: spec.Video.Brief.Audience || 'Internal Stakeholders',
    Sources: allSources,
    ContainsRestrictedData: hasRestrictedData,
    RestrictedDataSummary: hasRestrictedData
      ? 'This video cut bakes in governed MJ data or linked artifacts. Widening audience sharing on the published Video requires entitlement to the underlying restricted data.'
      : 'No restricted FLS/RLS data bindings detected in this video cut.',
    AsOfDate: asOfDate,
    EstimatedCost: DEFAULT_COST_ESTIMATE_VIDEO_USD,
    RestrictedFields: restrictedFields,
    HasUnmappedRestrictedSources: restrictedAnalysis.HasUnmappedRestrictedSources,
    SourceFileID: sourceFileId,
    RenditionID: matchingRendition?.RenditionID ?? null,
    RecipeKey: matchingRendition?.RecipeKey || `video-${fmt.replace(':', 'x')}-final`,
    Format: renderedVideo?.MimeType?.includes('webm')
      ? 'webm'
      : matchingRendition?.Format || 'mp4',
    MimeType:
      renderedVideo?.MimeType ??
      (matchingRendition?.Format === 'webm' ? 'video/webm' : 'video/mp4'),
    Width: renderedVideo?.Width ?? matchingRendition?.Width ?? null,
    Height: renderedVideo?.Height ?? matchingRendition?.Height ?? null,
    DurationSeconds:
      renderedVideo?.DurationSeconds ??
      (matchingRendition?.DurationTicks != null
        ? matchingRendition.DurationTicks / spec.TimebaseTicksPerSecond
        : timeline.TotalDurationSeconds > 0
          ? timeline.TotalDurationSeconds
          : null),
    SizeBytes: renderedVideo?.FileSizeBytes ?? matchingRendition?.SizeBytes ?? null,
    UnavailableReason: sourceFileId
      ? null
      : `Format ${fmt} has not been rendered yet. Render the ${fmt} cut before publishing.`,
  };
}

/** Formats a `MediaTimelineRangeAnchor` with recomputed seconds against `spec`. */
export function FormatTimelineAnchorLabel(
  spec: MediaProjectSpec,
  anchor: MediaTimelineRangeAnchor,
): string {
  const recomputed = RecomputeTimelineAnchorSeconds(spec, anchor);
  if (typeof recomputed.ComputedStartSec === 'number') {
    const startText = FormatTicksAsTimecode(
      Math.round(recomputed.ComputedStartSec * MEDIA_TICKS_PER_SECOND),
    );
    if (
      typeof recomputed.ComputedEndSec === 'number' &&
      recomputed.ComputedEndSec > recomputed.ComputedStartSec
    ) {
      const endText = FormatTicksAsTimecode(
        Math.round(recomputed.ComputedEndSec * MEDIA_TICKS_PER_SECOND),
      );
      return `${startText}–${endText}`;
    }
    return startText;
  }
  return `${anchor.BeatID} +${FormatTicksAsTimecode(anchor.StartOffsetTicks)}`;
}

/** Formats a `MediaImageRegionAnchor` as percentage coordinates. */
export function FormatImageRegionAnchorLabel(anchor: MediaImageRegionAnchor): string {
  const xPct = Math.round(anchor.X * 100);
  const yPct = Math.round(anchor.Y * 100);
  if (anchor.Label?.trim()) {
    return `${anchor.Label.trim()} (${xPct}%, ${yPct}%)`;
  }
  return `Pin (${xPct}%, ${yPct}%)`;
}

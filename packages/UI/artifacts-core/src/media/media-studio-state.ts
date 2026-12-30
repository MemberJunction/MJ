/**
 * Pure L0 Media Studio domain models, view-model builders, status resolution,
 * creative brief factories, and anchor/geometry utilities shared identically
 * across Vanilla DOM (`@memberjunction/artifacts-core/dom`), React 19
 * (`@memberjunction/artifacts-react`), and Angular (`@memberjunction/ng-artifacts`).
 *
 * Strictly zero DOM, Angular, React, or MemberJunction runtime dependencies.
 */

import { CompareOrderKeys, SortByOrderKey } from './media-order-key.js';
import {
  CreateAudioMediaProjectSpec,
  CreateImageMediaProjectSpec,
  CreateVideoMediaProjectSpec,
  MEDIA_TICKS_PER_SECOND,
  type AudioMediaProjectSpec,
  type AudioProductionBrief,
  type ImageAspectRatio,
  type ImageEditMode,
  type ImageIterationSpec,
  type ImageMediaProjectSpec,
  type ImageOutputFormat,
  type ImageStylePreset,
  type ImageVariantSpec,
  type MediaBeatSlotDefinition,
  type MediaBeatSpec,
  type MediaKind,
  type MediaProjectSpec,
  type MediaRenditionRef,
  type MediaSlottedBeatModuleSpec,
  type MediaSpeakerSpec,
  type MediaTTSSettings,
  type MediaVideoFormat,
  type VideoMediaProjectSpec,
} from './media-project-spec.js';
import {
  ComputeMediaMasterTimeline,
  type MediaMasterTimeline,
} from './media-timeline.js';
import {
  RecomputeTimelineAnchorSeconds,
  type MediaCommentAnchor,
  type MediaImageRegionAnchor,
  type MediaTimelineRangeAnchor,
} from './media-anchors.js';
import type { MediaTranscriptCue } from './media-player-types.js';

/** Rendered image pixel box inside an `object-fit: contain` stage element. */
export interface RenderedImageContentRect {
  Left: number;
  Top: number;
  Width: number;
  Height: number;
}

/** Optional creative brief parameters used to seed a newly created Media Production. */
export interface StarterMediaBriefOptions {
  Prompt?: string;
  Audience?: string;
  Purpose?: string;
  BrandKitID?: string;
  ArchetypeID?: string;
  ArchetypeName?: string;
  VideoFormat?: MediaVideoFormat;
  VideoDurationSeconds?: number;
  AudioFormatStyle?: AudioProductionBrief['FormatStyle'];
  AudioOutputFormat?: 'mp3' | 'wav';
  ImageStylePreset?: ImageStylePreset;
  ImageAspectRatio?: ImageAspectRatio;
  ImageOutputFormat?: ImageOutputFormat;
  NarrationSettings?: MediaTTSSettings;
}

/** Collaborative anchored comment thread shown on ImageRegion pins or Audio/Video TimelineRange markers. */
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

/** Resolved active image variant card for hero and variant gallery display. */
export interface MediaImageVariantCard {
  Variant: ImageVariantSpec;
  Iteration: ImageIterationSpec | null;
  ImageUrl: string | null;
  AnnotationCount: number;
}

/** Normalized suggestion proposal displayed in the Media Studio Suggesting diff banner. */
export interface MediaStudioSuggestionItem {
  SuggestionID: string;
  TargetKind: 'prompt' | 'beat-slot' | 'narration' | 'brief';
  TargetID?: string;
  SlotKey?: string;
  AuthorName: string;
  Rationale?: string;
  OriginalValue: string;
  ProposedValue: string;
  Status: 'pending' | 'accepted' | 'rejected';
}

/** Beat summary item displayed in the interactive Beat Timeline Strip. */
export interface MediaBeatStripItem {
  BeatID: string;
  Index: number;
  Label: string;
  DurationTicks: number;
  DurationSeconds: number;
  StartTicks: number;
  EndTicks: number;
  Timecode: string;
  HasSlots: boolean;
  SlotModuleName?: string;
  LineCount: number;
}

/** Media Studio high-level status badge state. */
export type MediaStudioStatusVariant = 'draft' | 'rendering' | 'rendered' | 'failed' | 'blocked' | 'published';

export interface MediaStudioStatusInfo {
  Variant: MediaStudioStatusVariant;
  Label: string;
}

/** Primary render action button descriptor (primary leftmost CTA when unrendered). */
export interface MediaStudioRenderActionInfo {
  Label: string;
  Icon: string;
}

/** Editable typed beat slot field view-model passed into the slot inspector. */
export interface MediaStudioBeatSlotField {
  Definition: MediaBeatSlotDefinition;
  Value: string | number | boolean | null | Array<string | number>;
}

/** Emitted when the user requests image generation or video/audio rendering from Media Studio. */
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

/** Emitted when the user clicks Open in Media Studio / Render in Media Studio. */
export interface MediaStudioOpenInStudioEvent {
  ArtifactID: string;
  ArtifactVersionID?: string;
  MediaKind: MediaKind;
  Title: string;
  OpenCopilot?: boolean;
}

const DEFAULT_VIDEO_DURATION_SECONDS = 30; // Default starter video duration when user omits a target duration
const DEFAULT_AUDIO_BEAT_TICKS = 15_000; // 15s initial beat duration for newly scaffolded audio productions
const DEFAULT_VIDEO_BEAT_TICKS = 6_000; // 6s initial beat duration for newly scaffolded video productions
const MIN_VIDEO_DURATION_SECONDS = 5; // Minimum allowed video brief target duration in seconds
const MAX_VIDEO_DURATION_SECONDS = 600; // Maximum allowed video brief target duration (10 minutes)

/** Returns true when a tombstoned media record has not been soft-deleted. */
export function IsMediaRecordActive(deletedAt: string | null | undefined): boolean {
  return !deletedAt || deletedAt.trim().length === 0;
}

/** Formats integer millisecond ticks as `MM:SS` or `MM:SS.d`. */
export function FormatTicksAsTimecode(
  ticks: number,
  ticksPerSecond: number = MEDIA_TICKS_PER_SECOND,
  includeTenths = false,
): string {
  const safeTps = ticksPerSecond > 0 ? ticksPerSecond : MEDIA_TICKS_PER_SECOND;
  const clamped = Math.max(0, Number.isFinite(ticks) ? ticks : 0);
  const totalSeconds = clamped / safeTps;
  const mins = Math.floor(totalSeconds / 60);
  const secs = Math.floor(totalSeconds % 60);
  const tenths = Math.floor((totalSeconds - Math.floor(totalSeconds)) * 10);
  const base = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  return includeTenths ? `${base}.${tenths}` : base;
}

/** Infers {@link MediaKind} from an MJ Artifact Type name. */
export function InferMediaKindFromTypeName(typeName: string | null | undefined): MediaKind {
  const normalized = (typeName ?? '').trim().toLowerCase();
  if (normalized.includes('image')) return 'image';
  if (normalized.includes('audio')) return 'audio';
  return 'video';
}

/** Human-readable display label for a {@link MediaKind}. */
export function GetMediaKindLabel(kind: MediaKind): string {
  switch (kind) {
    case 'image':
      return 'Image Production';
    case 'audio':
      return 'Audio Production';
    default:
      return 'Video Production';
  }
}

/** Font Awesome icon class for a {@link MediaKind}. */
export function GetMediaKindIcon(kind: MediaKind): string {
  switch (kind) {
    case 'image':
      return 'fa-solid fa-image';
    case 'audio':
      return 'fa-solid fa-microphone-lines';
    default:
      return 'fa-solid fa-film';
  }
}

/** Resolves the primary render action label and icon for a {@link MediaKind}. */
export function ResolveMediaStudioRenderAction(
  kind: MediaKind,
  hasPlayableMedia: boolean,
): MediaStudioRenderActionInfo {
  if (kind === 'image') {
    return {
      Label: hasPlayableMedia ? 'Generate Variant' : 'Generate Image',
      Icon: 'fa-solid fa-wand-magic-sparkles',
    };
  }
  if (kind === 'audio') {
    return {
      Label: hasPlayableMedia ? 'Re-render Audio' : 'Render Audio',
      Icon: 'fa-solid fa-waveform-lines',
    };
  }
  return {
    Label: hasPlayableMedia ? 'Re-render Video' : 'Render Video',
    Icon: 'fa-solid fa-play',
  };
}

/**
 * Resolves the authoritative status badge for a Media Studio spec.
 * Never reports `Rendered` unless actual playable media exists.
 */
export function ResolveMediaStudioStatus(
  spec: MediaProjectSpec | null,
  hasPlayableMedia: boolean,
  isRendering = false,
  statusTextOverride?: string | null,
): MediaStudioStatusInfo {
  const override = (statusTextOverride ?? '').trim();
  if (override) {
    const lower = override.toLowerCase();
    if (lower.includes('fail') || lower.includes('error')) {
      return { Variant: 'failed', Label: override };
    }
    if (lower.includes('block') || lower.includes('denied') || lower.includes('cancel')) {
      return { Variant: 'blocked', Label: override };
    }
    if (lower.includes('publish') || lower.includes('deliver')) {
      return { Variant: 'published', Label: override };
    }
    if (lower.includes('render') && !lower.includes('rendered')) {
      return { Variant: 'rendering', Label: override };
    }
    if (lower.includes('rendered') || lower.includes('complete') || lower.includes('ready')) {
      return { Variant: 'rendered', Label: override };
    }
    return { Variant: 'draft', Label: override };
  }
  if (isRendering) {
    return { Variant: 'rendering', Label: 'Rendering' };
  }
  if (!spec) {
    return { Variant: 'draft', Label: 'Draft' };
  }
  if (hasPlayableMedia) {
    return { Variant: 'rendered', Label: 'Rendered' };
  }
  return { Variant: 'draft', Label: 'Draft' };
}

/** Finds the slotted module associated with `beatId` on a Video project spec. */
export function FindSlottedModuleForBeat(
  spec: VideoMediaProjectSpec,
  beatId: string,
): MediaSlottedBeatModuleSpec | null {
  const modules = spec.Video.SlottedModulesById;
  if (!modules) return null;
  const beat = spec.Video.BeatsById[beatId];
  if (beat?.SlotModuleID && modules[beat.SlotModuleID]) {
    return modules[beat.SlotModuleID];
  }
  if (modules[beatId]) return modules[beatId];
  return (
    Object.values(modules).find(
      (mod) =>
        mod.BeatKey === beatId ||
        mod.ModuleID === beatId ||
        (Boolean(beat?.BeatKey) && mod.BeatKey === beat!.BeatKey),
    ) ?? null
  );
}

/** Returns all active (non-tombstoned) beats in canonical fractional-OrderKey order. */
export function GetActiveOrderedBeats(spec: MediaProjectSpec): MediaBeatSpec[] {
  const beats: MediaBeatSpec[] =
    spec.MediaKind === 'video'
      ? Object.values(spec.Video.BeatsById)
      : spec.MediaKind === 'audio'
        ? Object.values(spec.Audio.BeatsById)
        : [];
  return SortByOrderKey(beats.filter((b) => IsMediaRecordActive(b.DeletedAt)));
}

/** Builds interactive beat timeline strip items from a spec and its master timeline. */
export function BuildMediaBeatStripItems(
  spec: MediaProjectSpec,
  timeline?: MediaMasterTimeline | null,
): MediaBeatStripItem[] {
  const beats = GetActiveOrderedBeats(spec);
  if (beats.length === 0) return [];
  const effectiveTimeline = timeline ?? ComputeMediaMasterTimeline(spec);
  const tps = effectiveTimeline?.TicksPerSecond ?? MEDIA_TICKS_PER_SECOND;
  const spansByBeatId = effectiveTimeline?.BeatsById ?? {};

  const lineMetaValues =
    spec.MediaKind === 'video'
      ? Object.values(spec.Video.LineMetaById)
      : spec.MediaKind === 'audio'
        ? Object.values(spec.Audio.LineMetaById)
        : [];
  const lineCounts = new Map<string, number>();
  for (const meta of lineMetaValues) {
    if (!IsMediaRecordActive(meta.DeletedAt)) continue;
    lineCounts.set(meta.BeatID, (lineCounts.get(meta.BeatID) ?? 0) + 1);
  }

  let runningTicks = 0;
  return beats.map((beat, index) => {
    const span = spansByBeatId[beat.BeatID];
    const startTicks = span ? span.StartTicks : runningTicks;
    const durationTicks = span ? span.DurationTicks : beat.DurationTicks;
    const endTicks = span ? span.EndTicks : startTicks + durationTicks;
    runningTicks = endTicks;
    const slotMod =
      spec.MediaKind === 'video' ? FindSlottedModuleForBeat(spec, beat.BeatID) : null;
    return {
      BeatID: beat.BeatID,
      Index: index,
      Label: beat.Label,
      DurationTicks: durationTicks,
      DurationSeconds: Math.round((durationTicks / tps) * 10) / 10,
      StartTicks: startTicks,
      EndTicks: endTicks,
      Timecode: FormatTicksAsTimecode(startTicks, tps),
      HasSlots: Boolean(slotMod && slotMod.SlotSchema.length > 0),
      SlotModuleName: slotMod?.Name,
      LineCount: lineCounts.get(beat.BeatID) ?? 0,
    };
  });
}

/** Builds synchronized {@link MediaTranscriptCue} entries from a Video or Audio project spec. */
export function BuildTranscriptCuesFromMediaSpec(spec: MediaProjectSpec): MediaTranscriptCue[] {
  if (spec.MediaKind === 'image') return [];
  const timeline = ComputeMediaMasterTimeline(spec);
  if (!timeline) return [];

  const speakerMap = new Map<string, MediaSpeakerSpec>();
  const speakersById =
    spec.MediaKind === 'audio' ? spec.Audio.SpeakersById : spec.Video.SpeakersById;
  for (const spk of Object.values(speakersById)) {
    if (IsMediaRecordActive(spk.DeletedAt)) {
      speakerMap.set(spk.SpeakerID, spk);
    }
  }

  const lineMetaById =
    spec.MediaKind === 'video' ? spec.Video.LineMetaById : spec.Audio.LineMetaById;

  return timeline.Lines.map((entry) => {
    const meta = lineMetaById[entry.LineID];
    const speaker = meta?.SpeakerID ? speakerMap.get(meta.SpeakerID)?.Name : undefined;
    return {
      Id: entry.LineID,
      StartMs: Math.round((entry.StartTicks / timeline.TicksPerSecond) * 1000),
      EndMs: Math.round((entry.EndTicks / timeline.TicksPerSecond) * 1000),
      ...(speaker ? { SpeakerLabel: speaker } : {}),
      Text: entry.Text,
    };
  }).filter((cue) => cue.Text.trim().length > 0);
}

/** Returns active (non-tombstoned) image variants sorted selected-first, then newest-first. */
export function GetActiveImageVariants(spec: ImageMediaProjectSpec): ImageVariantSpec[] {
  const variants = Object.values(spec.Image.VariantsById).filter((v) =>
    IsMediaRecordActive(v.DeletedAt),
  );
  return variants.sort((a, b) => {
    if (a.IsSelected && !b.IsSelected) return -1;
    if (b.IsSelected && !a.IsSelected) return 1;
    return (b.CreatedAt ?? '').localeCompare(a.CreatedAt ?? '');
  });
}

/** Returns active (non-tombstoned) image iterations in canonical OrderKey order. */
export function GetActiveImageIterations(spec: ImageMediaProjectSpec): ImageIterationSpec[] {
  return SortByOrderKey(
    Object.values(spec.Image.IterationsById).filter((iter) =>
      IsMediaRecordActive(iter.DeletedAt),
    ),
  );
}

/** Finds the primary active audio rendition on a Video or Audio project spec. */
export function FindPrimaryAudioRendition(spec: MediaProjectSpec): MediaRenditionRef | null {
  const renditions = Object.values(spec.RenditionsById ?? {}).filter((r) =>
    IsMediaRecordActive(r.DeletedAt),
  );
  return (
    renditions.find((r) => {
      const fmt = (r.Format ?? '').toLowerCase();
      const key = (r.RecipeKey ?? '').toLowerCase();
      return fmt === 'mp3' || fmt === 'wav' || fmt === 'm4a' || key.includes('audio');
    }) ?? null
  );
}

/** Finds the active video rendition matching `format`, falling back to any video rendition when `allowFallback` is true. */
export function FindVideoRenditionForFormat(
  spec: MediaProjectSpec,
  format: MediaVideoFormat,
  allowFallback = false,
): MediaRenditionRef | null {
  const renditions = Object.values(spec.RenditionsById ?? {}).filter((r) =>
    IsMediaRecordActive(r.DeletedAt),
  );
  const isVideo = (r: MediaRenditionRef): boolean => {
    const fmt = (r.Format ?? '').toLowerCase();
    return fmt === 'mp4' || fmt === 'webm' || fmt === 'mov';
  };
  const exact = renditions.find((r) => isVideo(r) && (r.RecipeKey ?? '').includes(format));
  if (exact) return exact;
  if (!allowFallback) return null;
  return renditions.find(isVideo) ?? null;
}

/** Extracts optional sidecar file IDs (poster, captions.vtt, peaks.json) from a MediaProjectSpec. */
export function ExtractMediaSidecarFileIds(spec: MediaProjectSpec): {
  PosterFileID: string | null;
  CaptionsFileID: string | null;
  PeaksFileID: string | null;
} {
  const renditions = Object.values(spec.RenditionsById ?? {}).filter((r) =>
    IsMediaRecordActive(r.DeletedAt),
  );
  const poster = renditions.find((r) => {
    const key = (r.RecipeKey ?? '').toLowerCase();
    return key.includes('poster') || key.includes('thumbnail');
  });
  const captions = renditions.find((r) => {
    const fmt = (r.Format ?? '').toLowerCase();
    const key = (r.RecipeKey ?? '').toLowerCase();
    return fmt === 'vtt' || key.includes('caption');
  });
  const peaks = renditions.find((r) => {
    const fmt = (r.Format ?? '').toLowerCase();
    const key = (r.RecipeKey ?? '').toLowerCase();
    return key.includes('peaks') || (fmt === 'json' && key.includes('wave'));
  });
  return {
    PosterFileID: poster?.FileID ?? null,
    CaptionsFileID: captions?.FileID ?? null,
    PeaksFileID: peaks?.FileID ?? null,
  };
}

/**
 * Computes the rendered image box inside an `object-fit: contain` stage element so
 * normalized `[0..1]` region pins align strictly with the visible image pixels.
 */
export function ComputeContainedImageRect(
  containerWidth: number,
  containerHeight: number,
  naturalWidth: number,
  naturalHeight: number,
): RenderedImageContentRect | null {
  if (containerWidth <= 0 || containerHeight <= 0 || naturalWidth <= 0 || naturalHeight <= 0) {
    return null;
  }
  const containerAspect = containerWidth / containerHeight;
  const imageAspect = naturalWidth / naturalHeight;
  if (imageAspect > containerAspect) {
    const width = containerWidth;
    const height = containerWidth / imageAspect;
    return { Left: 0, Top: (containerHeight - height) / 2, Width: width, Height: height };
  }
  const height = containerHeight;
  const width = containerHeight * imageAspect;
  return { Left: (containerWidth - width) / 2, Top: 0, Width: width, Height: height };
}

/** Resolves a timeline range comment anchor at the current playhead millisecond position. */
export function ResolveTimelineCommentAnchorAtPlayhead(
  spec: MediaProjectSpec,
  playheadMs: number,
  quotedText?: string,
): MediaTimelineRangeAnchor | null {
  if (spec.MediaKind === 'image') return null;
  const timeline = ComputeMediaMasterTimeline(spec);
  if (!timeline || timeline.Beats.length === 0) return null;

  const clampedMs = Math.max(0, Number.isFinite(playheadMs) ? playheadMs : 0);
  const playheadTicks = Math.round((clampedMs / 1000) * timeline.TicksPerSecond);
  let targetSpan = timeline.Beats[0];
  for (const span of timeline.Beats) {
    if (playheadTicks >= span.StartTicks && playheadTicks <= span.EndTicks) {
      targetSpan = span;
      break;
    }
    if (playheadTicks > span.EndTicks) {
      targetSpan = span;
    }
  }

  const offsetTicks = Math.max(
    0,
    Math.min(targetSpan.DurationTicks, playheadTicks - targetSpan.StartTicks),
  );
  const baseAnchor: MediaTimelineRangeAnchor = {
    AnchorType: 'TimelineRange',
    BeatID: targetSpan.BeatID,
    StartOffsetTicks: offsetTicks,
    EndOffsetTicks: Math.min(targetSpan.DurationTicks, offsetTicks + timeline.TicksPerSecond),
    ...(quotedText?.trim() ? { QuotedText: quotedText.trim() } : {}),
  };
  return RecomputeTimelineAnchorSeconds(spec, baseAnchor);
}

/** Formats a timeline anchor as a concise badge label (e.g. `00:12 – 00:15`). */
export function FormatTimelineAnchorLabel(anchor: MediaTimelineRangeAnchor): string {
  const startSec = anchor.ComputedStartSec ?? 0;
  const endSec = anchor.ComputedEndSec ?? startSec;
  const start = FormatTicksAsTimecode(startSec * MEDIA_TICKS_PER_SECOND);
  const end = FormatTicksAsTimecode(endSec * MEDIA_TICKS_PER_SECOND);
  return endSec > startSec ? `${start} – ${end}` : start;
}

/** Formats an image region anchor as percentage coordinates (e.g. `42%, 68%`). */
export function FormatImageRegionAnchorLabel(anchor: MediaImageRegionAnchor): string {
  const x = Math.round(anchor.X * 100);
  const y = Math.round(anchor.Y * 100);
  return anchor.Label ? `${anchor.Label} (${x}%, ${y}%)` : `Pin (${x}%, ${y}%)`;
}

/** Creates a valid starter {@link MediaProjectSpec} for Image, Video, or Audio productions. */
export function CreateStarterMediaProjectSpec(
  kind: MediaKind,
  title: string,
  brief?: StarterMediaBriefOptions,
  projectId = 'proj-starter',
): MediaProjectSpec {
  const safeTitle = title.trim() || `Untitled ${GetMediaKindLabel(kind)}`;
  if (kind === 'image') {
    return CreateImageMediaProjectSpec(
      projectId,
      safeTitle,
      {
        Objective: brief?.Prompt ?? '',
        Audience: brief?.Audience ?? 'Executive stakeholders',
        Subject: safeTitle,
        StylePreset: brief?.ImageStylePreset ?? 'editorial',
        AspectRatio: brief?.ImageAspectRatio ?? '16:9',
        OutputFormat: brief?.ImageOutputFormat ?? 'png',
        ...(brief?.BrandKitID ? { BrandKitID: brief.BrandKitID } : {}),
      },
      { BrandKitID: brief?.BrandKitID },
    );
  }

  if (kind === 'audio') {
    const spec = CreateAudioMediaProjectSpec(
      projectId,
      safeTitle,
      {
        Title: safeTitle,
        Objective: brief?.Prompt ?? '',
        Audience: brief?.Audience ?? 'Executive stakeholders',
        FormatStyle: brief?.AudioFormatStyle ?? 'briefing',
        ...(brief?.BrandKitID ? { BrandKitID: brief.BrandKitID } : {}),
      },
      { BrandKitID: brief?.BrandKitID },
    );
    if (brief?.AudioOutputFormat) spec.Audio.OutputFormat = brief.AudioOutputFormat;
    if (brief?.NarrationSettings) spec.Audio.NarrationSettings = { ...brief.NarrationSettings };
    spec.Audio.BeatsById['beat-intro'] = {
      BeatID: 'beat-intro',
      OrderKey: 'a0',
      Label: 'Opening',
      DurationTicks: DEFAULT_AUDIO_BEAT_TICKS,
    };
    return spec;
  }

  const targetSec =
    typeof brief?.VideoDurationSeconds === 'number' && Number.isFinite(brief.VideoDurationSeconds)
      ? Math.max(
          MIN_VIDEO_DURATION_SECONDS,
          Math.min(MAX_VIDEO_DURATION_SECONDS, Math.round(brief.VideoDurationSeconds)),
        )
      : DEFAULT_VIDEO_DURATION_SECONDS;
  const spec = CreateVideoMediaProjectSpec(
    projectId,
    safeTitle,
    {
      OneSentence: brief?.Prompt ?? '',
      Audience: brief?.Audience ?? 'Executive stakeholders',
      Purpose: brief?.Purpose ?? 'Inform and engage audience',
      TargetDurationTicks: targetSec * MEDIA_TICKS_PER_SECOND,
      Formats: [brief?.VideoFormat ?? '16:9'],
    },
    { BrandKitID: brief?.BrandKitID },
  );
  if (brief?.ArchetypeID || brief?.ArchetypeName) {
    spec.Video.Archetype = {
      ...(brief.ArchetypeID ? { ArchetypeID: brief.ArchetypeID } : {}),
      Name: brief.ArchetypeName ?? 'Production',
    };
  }
  if (brief?.NarrationSettings) {
    spec.Video.NarrationSettings = { ...brief.NarrationSettings };
  }
  spec.Video.BeatsById['beat-opening'] = {
    BeatID: 'beat-opening',
    OrderKey: 'a0',
    Label: 'Opening Hook',
    DurationTicks: DEFAULT_VIDEO_BEAT_TICKS,
    OnScreenText: [safeTitle],
  };
  return spec;
}

/** Sorts two records with fractional OrderKeys using canonical lexicographic order. */
export function CompareMediaOrderKeys(a: string, b: string): number {
  return CompareOrderKeys(a, b);
}

/** Type guard narrowing a {@link MediaProjectSpec} to {@link ImageMediaProjectSpec}. */
export function IsImageMediaSpec(spec: MediaProjectSpec | null): spec is ImageMediaProjectSpec {
  return spec !== null && spec.MediaKind === 'image';
}

/** Type guard narrowing a {@link MediaProjectSpec} to {@link VideoMediaProjectSpec}. */
export function IsVideoMediaSpec(spec: MediaProjectSpec | null): spec is VideoMediaProjectSpec {
  return spec !== null && spec.MediaKind === 'video';
}

/** Type guard narrowing a {@link MediaProjectSpec} to {@link AudioMediaProjectSpec}. */
export function IsAudioMediaSpec(spec: MediaProjectSpec | null): spec is AudioMediaProjectSpec {
  return spec !== null && spec.MediaKind === 'audio';
}

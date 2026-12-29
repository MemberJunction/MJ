/**
 * Lossless bidirectional adapters between legacy `VideoGenerationSpec` 1.0 and unified
 * `MediaProjectSpec` (`MediaKind: 'video'`), plus Video Studio Brand Kit policy delegation.
 */

import {
  CompareOrderKeys,
  ComputeMediaMasterTimeline,
  GenerateOrderKeySequence,
  MEDIA_PROJECT_SPEC_VERSION,
  MEDIA_TICKS_PER_SECOND,
  NEUTRAL_EDITORIAL_BRAND_THEME,
  ResolveMediaBrandKitPolicy,
  SortByOrderKey,
  type BrandKitThemeBindingOptions,
  type MediaAudioTrackSpec,
  type MediaBeatSpec,
  type MediaBrandKitCandidate,
  type MediaBrandKitPolicyResult,
  type MediaDataBindingRef,
  type MediaDataSnapshotRef,
  type MediaMasterTimeline,
  type MediaNarrationLineMeta,
  type MediaRenditionRef,
  type MediaSlottedBeatModuleSpec,
  type MediaSourceRef,
  type MediaSpeakerSpec,
  type VideoMediaProjectSpec,
  type VideoProductionSpec,
} from '@memberjunction/artifacts-core';
import type {
  AudioCue,
  AudioSynthKind,
  NarrationLine,
  SlottedBeatModuleSpec,
  SynthesizedMusicMood,
  VideoAsset,
  VideoAssetGenerationMetadata,
  VideoAssetGenerationRequest,
  VideoAssetKind,
  VideoAssetRequirement,
  VideoAudioSpec,
  VideoBeat,
  VideoDataBinding,
  VideoDataSnapshot,
  VideoFormat,
  VideoGenerationSpec,
  VideoMediaBeatSlotBinding,
  VideoMediaExtensions,
  VideoMediaRenditionExtension,
  VideoMusicSpec,
  VideoNarrationSpec,
  VideoProductionManifest,
  VideoProductionStatus,
  VideoRenderedFormatOutput,
  VideoReviewRecord,
  VideoStyleGuide,
} from './video-generation-spec.js';
import { VIDEO_STUDIO_SPEC_VERSION } from './video-generation-spec.js';

const PRIMARY_NARRATOR_SPEAKER_ID = 'narrator-primary';
const MUSIC_BED_TRACK_ID = 'music-bed';
const CUE_TRACK_PREFIX = 'cue:';
const DEFAULT_VIDEO_PROJECT_ID = 'video-production';

/** Options controlling conversion from `VideoGenerationSpec` 1.0 into `VideoMediaProjectSpec`. */
export interface VideoToMediaCompatOptions {
  /** Stable project identifier (defaults to a deterministic slug from `Archetype.Name`). */
  ProjectID?: string;
  /** Optional display title override (defaults to `spec.Film.OneSentence`). */
  Title?: string;
  /** Optional ISO-8601 timestamp for `CreatedAt` / `UpdatedAt`. */
  Timestamp?: string;
  /** Optional callback notified whenever prohibited legacy blobs (WordTimings, InlineBase64, raw HTML) are stripped. */
  OnStrippedProhibitedField?: (path: string, reason: string) => void;
}

/** Options controlling export from `VideoMediaProjectSpec` into `VideoGenerationSpec` 1.0. */
export interface MediaToVideoCompatOptions {
  /** Optional callback notified when CRDT-only tombstones or unrepresentable secondary speakers are omitted. */
  OnDroppedField?: (path: string, reason: string) => void;
}

interface ConvertedBeatSpan {
  StartTicks: number;
  EndTicks: number;
}

function secondsToTicks(seconds: number): number {
  return Math.round(seconds * MEDIA_TICKS_PER_SECOND);
}

function ticksToSeconds(ticks: number, ticksPerSecond: number): number {
  return ticks / ticksPerSecond;
}

function isActiveRecord(deletedAt: unknown): boolean {
  if (deletedAt === undefined || deletedAt === null) {
    return true;
  }
  if (typeof deletedAt !== 'string') {
    return false;
  }
  return deletedAt.trim().length === 0;
}

function mapAssetKindToSourceKind(kind: VideoAssetKind): MediaSourceRef['Kind'] {
  if (kind === 'Logo' || kind === 'LogoMark' || kind === 'Font') {
    return 'brand-asset';
  }
  return 'file';
}

function sanitizeOutputManifest(
  output: VideoProductionManifest | undefined,
  onStripped?: (path: string, reason: string) => void,
): Record<string, unknown> | undefined {
  if (!output) {
    return undefined;
  }

  const cleanVideos: Partial<Record<VideoFormat, VideoRenderedFormatOutput>> = {};
  for (const [formatKey, rendered] of Object.entries(output.Videos ?? {})) {
    if (!rendered) {
      continue;
    }
    const { InlineBase64, ...rest } = rendered;
    if (typeof InlineBase64 === 'string' && InlineBase64.length > 0) {
      onStripped?.(`Output.Videos.${formatKey}.InlineBase64`, 'Stripped inline base64 media payload.');
    }
    cleanVideos[formatKey as VideoFormat] = { ...rest };
  }

  if (output.Source && Object.keys(output.Source).length > 0) {
    onStripped?.('Output.Source', 'Stripped archived composition HTML/JS source files from collaborative spec.');
  }

  const manifest: VideoProductionManifest = {
    Videos: cleanVideos,
    ...(output.PosterFileID !== undefined ? { PosterFileID: output.PosterFileID } : {}),
    ...(output.ContactSheetFileIDs !== undefined ? { ContactSheetFileIDs: structuredClone(output.ContactSheetFileIDs) } : {}),
    ...(output.CaptionsFileID !== undefined ? { CaptionsFileID: output.CaptionsFileID } : {}),
    RenderMetadata: structuredClone(output.RenderMetadata),
    ...(output.GenerationProvenance !== undefined ? { GenerationProvenance: structuredClone(output.GenerationProvenance) } : {}),
    ...(output.CriticRounds !== undefined ? { CriticRounds: output.CriticRounds } : {}),
  };

  return manifest as unknown as Record<string, unknown>;
}

function convertAssetsToSources(
  assets: VideoGenerationSpec['Assets'],
): {
  SourcesById: Record<string, MediaSourceRef>;
  ApprovedGenerationByKey: Record<string, Record<string, unknown>>;
} {
  const sourcesById: Record<string, MediaSourceRef> = {};
  const approvedGenByKey: Record<string, Record<string, unknown>> = {};
  const orderKeys = GenerateOrderKeySequence(assets.Approved.length);

  for (let i = 0; i < assets.Approved.length; i++) {
    const asset = assets.Approved[i];
    sourcesById[asset.Key] = {
      SourceID: asset.Key,
      OrderKey: orderKeys[i],
      Kind: mapAssetKindToSourceKind(asset.Kind),
      Label: asset.Source,
      ...(asset.FileID !== undefined ? { FileID: asset.FileID } : {}),
      ...(asset.ArtifactVersionID !== undefined ? { ArtifactVersionID: asset.ArtifactVersionID } : {}),
      AssetKind: asset.Kind,
      Provenance: asset.Provenance,
      Usage: asset.Usage,
      MustUse: asset.MustUse,
      ...(asset.StagedPath !== undefined ? { StagedPath: asset.StagedPath } : {}),
    };
    if (asset.Generation) {
      approvedGenByKey[asset.Key] = structuredClone(asset.Generation) as unknown as Record<string, unknown>;
    }
  }

  return { SourcesById: sourcesById, ApprovedGenerationByKey: approvedGenByKey };
}

function convertDataBindings(bindings: ReadonlyArray<VideoDataBinding>): Record<string, MediaDataBindingRef> {
  const result: Record<string, MediaDataBindingRef> = {};
  const orderKeys = GenerateOrderKeySequence(bindings.length);

  for (let i = 0; i < bindings.length; i++) {
    const binding = bindings[i];
    result[binding.Key] = {
      BindingID: binding.Key,
      OrderKey: orderKeys[i],
      Key: binding.Key,
      SourceKind: binding.Source.Kind,
      ...(binding.Source.QueryID !== undefined ? { QueryID: binding.Source.QueryID } : {}),
      ...(binding.Source.Parameters !== undefined ? { Parameters: structuredClone(binding.Source.Parameters) } : {}),
      ...(binding.Source.EntityName !== undefined ? { EntityName: binding.Source.EntityName } : {}),
      ...(binding.Source.ExtraFilter !== undefined ? { ExtraFilter: binding.Source.ExtraFilter } : {}),
      ...(binding.Source.Fields !== undefined ? { Fields: [...binding.Source.Fields] } : {}),
      ...(binding.Source.ArtifactVersionID !== undefined ? { ArtifactVersionID: binding.Source.ArtifactVersionID } : {}),
      Shape: binding.Shape,
      ...(binding.Format !== undefined ? { Format: structuredClone(binding.Format) } : {}),
      ...(binding.Columns !== undefined ? { Columns: structuredClone(binding.Columns) } : {}),
      ...(binding.Label !== undefined ? { Label: binding.Label } : {}),
    };
  }

  return result;
}

function convertVideoBeats(
  beats: ReadonlyArray<VideoBeat>,
  beatSlotsByKey?: Record<string, VideoMediaBeatSlotBinding>,
): {
  BeatsById: Record<string, MediaBeatSpec>;
  BeatSpansById: Map<string, ConvertedBeatSpan>;
} {
  const beatsById: Record<string, MediaBeatSpec> = {};
  const beatSpansById = new Map<string, ConvertedBeatSpan>();
  const orderKeys = GenerateOrderKeySequence(beats.length);
  let cursorTicks = 0;

  for (let i = 0; i < beats.length; i++) {
    const beat = beats[i];
    const startTicks = secondsToTicks(beat.StartSeconds);
    const endTicks = secondsToTicks(beat.EndSeconds);
    const durationTicks = Math.max(0, endTicks - startTicks);
    const gapBeforeTicks = i > 0 && startTicks > cursorTicks ? startTicks - cursorTicks : 0;
    const slotBinding = beatSlotsByKey?.[beat.Key];

    beatSpansById.set(beat.Key, { StartTicks: startTicks, EndTicks: endTicks });
    beatsById[beat.Key] = {
      BeatID: beat.Key,
      OrderKey: orderKeys[i],
      Label: beat.Label,
      DurationTicks: durationTicks,
      ...(gapBeforeTicks > 0 ? { GapBeforeTicks: gapBeforeTicks } : {}),
      EntryState: beat.EntryState,
      ExitState: beat.ExitState,
      Purpose: beat.Purpose,
      OnScreenText: [...beat.OnScreenText],
      DataRefs: [...beat.DataRefs],
      AssetRefs: [...beat.AssetRefs],
      ...(beat.NarrationKey !== undefined ? { NarrationKey: beat.NarrationKey } : {}),
      LayoutNotes: { ...beat.LayoutNotes } as Record<string, string>,
      ...(slotBinding?.SlotModuleID !== undefined ? { SlotModuleID: slotBinding.SlotModuleID } : {}),
      ...(slotBinding?.SlotValues !== undefined ? { SlotValues: structuredClone(slotBinding.SlotValues) } : {}),
      ...(slotBinding?.Notes !== undefined ? { Notes: slotBinding.Notes } : {}),
    };

    cursorTicks = Math.max(cursorTicks, startTicks) + durationTicks;
  }

  return { BeatsById: beatsById, BeatSpansById: beatSpansById };
}

function convertVideoAudio(
  audio: VideoAudioSpec,
  beatSpansById: ReadonlyMap<string, ConvertedBeatSpan>,
  onStripped?: (path: string, reason: string) => void,
): {
  SpeakersById: Record<string, MediaSpeakerSpec>;
  NarrationLinesById: Record<string, string>;
  LineMetaById: Record<string, MediaNarrationLineMeta>;
  AudioTracksById: Record<string, MediaAudioTrackSpec>;
  NarrationEnabled?: boolean;
} {
  const speakersById: Record<string, MediaSpeakerSpec> = {};
  const narrationLinesById: Record<string, string> = {};
  const lineMetaById: Record<string, MediaNarrationLineMeta> = {};
  const audioTracksById: Record<string, MediaAudioTrackSpec> = {};

  if (audio.Narration) {
    speakersById[PRIMARY_NARRATOR_SPEAKER_ID] = {
      SpeakerID: PRIMARY_NARRATOR_SPEAKER_ID,
      Name: 'Primary Narrator',
      Role: 'Narrator',
      Provider: audio.Narration.Provider,
      VoiceID: audio.Narration.VoiceID,
    };

    const lineKeys = GenerateOrderKeySequence(audio.Narration.Script.length);
    for (let i = 0; i < audio.Narration.Script.length; i++) {
      const line = audio.Narration.Script[i];
      if (line.WordTimings !== undefined) {
        onStripped?.(`Audio.Narration.Script[${i}].WordTimings`, 'Stripped word timings from collaborative spec.');
      }
      const timingFields = computeConvertedLineTimingFields(line, beatSpansById);
      narrationLinesById[line.Key] = line.Text;
      lineMetaById[line.Key] = {
        LineID: line.Key,
        BeatID: line.BeatKey,
        OrderKey: lineKeys[i],
        SpeakerID: PRIMARY_NARRATOR_SPEAKER_ID,
        ...(line.AudioFileID !== undefined ? { AudioFileID: line.AudioFileID } : {}),
        ...(line.StagedPath !== undefined ? { StagedPath: line.StagedPath } : {}),
        ...(line.SpokenText !== undefined ? { SpokenText: line.SpokenText } : {}),
        ...timingFields,
        ...(line.DurationSeconds !== undefined ? { DurationTicks: secondsToTicks(line.DurationSeconds) } : {}),
        ...(line.PauseBeforeSeconds !== undefined ? { PauseBeforeTicks: secondsToTicks(line.PauseBeforeSeconds) } : {}),
        ...(line.PauseAfterSeconds !== undefined ? { PauseAfterTicks: secondsToTicks(line.PauseAfterSeconds) } : {}),
      };
    }
  }

  const totalTracks = (audio.Music ? 1 : 0) + audio.Cues.length;
  const trackOrderKeys = GenerateOrderKeySequence(totalTracks);
  let trackIdx = 0;

  if (audio.Music) {
    audioTracksById[MUSIC_BED_TRACK_ID] = {
      TrackID: MUSIC_BED_TRACK_ID,
      OrderKey: trackOrderKeys[trackIdx++],
      Kind: 'music',
      ...(audio.Music.AssetKey !== undefined ? { AssetKey: audio.Music.AssetKey } : {}),
      ...(audio.Music.Synthesized !== undefined ? { SynthesizedMusic: structuredClone(audio.Music.Synthesized) } : {}),
      ...(audio.Music.BeatGrid !== undefined ? { BeatGridTicks: audio.Music.BeatGrid.map(secondsToTicks) } : {}),
      ...(audio.Music.GainDb !== undefined ? { GainDb: audio.Music.GainDb } : {}),
      StartTicks: 0,
    };
  }

  for (const cue of audio.Cues) {
    const trackId = `${CUE_TRACK_PREFIX}${cue.Key}`;
    const cueTimingFields = computeConvertedCueTimingFields(cue, beatSpansById);
    audioTracksById[trackId] = {
      TrackID: trackId,
      OrderKey: trackOrderKeys[trackIdx++],
      Kind: cue.Kind === 'Sfx' ? 'sfx' : 'music',
      Label: cue.Key,
      CueKind: cue.Kind,
      ...cueTimingFields,
      ...(cue.AssetKey !== undefined ? { AssetKey: cue.AssetKey } : {}),
      ...(cue.Synth !== undefined ? { SynthKind: cue.Synth } : {}),
      ...(cue.DurationSeconds !== undefined ? { DurationTicks: secondsToTicks(cue.DurationSeconds) } : {}),
      ...(cue.GainDb !== undefined ? { GainDb: cue.GainDb } : {}),
      ...(cue.BeatKey !== undefined ? { BeatID: cue.BeatKey } : {}),
      ...(cue.Notes !== undefined ? { Notes: cue.Notes } : {}),
    };
  }

  return {
    SpeakersById: speakersById,
    NarrationLinesById: narrationLinesById,
    LineMetaById: lineMetaById,
    AudioTracksById: audioTracksById,
    ...(audio.Narration?.Enabled !== undefined ? { NarrationEnabled: audio.Narration.Enabled } : {}),
  };
}

function computeConvertedLineTimingFields(
  line: NarrationLine,
  beatSpansById: ReadonlyMap<string, ConvertedBeatSpan>,
): { OffsetInBeatTicks?: number; StartTicks?: number } {
  if (line.StartSeconds === undefined) {
    return {};
  }
  const lineStartTicks = secondsToTicks(line.StartSeconds);
  const beatSpan = beatSpansById.get(line.BeatKey);
  if (beatSpan !== undefined && lineStartTicks >= beatSpan.StartTicks) {
    return { OffsetInBeatTicks: lineStartTicks - beatSpan.StartTicks };
  }
  return { StartTicks: lineStartTicks };
}

function computeConvertedCueTimingFields(
  cue: AudioCue,
  beatSpansById: ReadonlyMap<string, ConvertedBeatSpan>,
): { OffsetInBeatTicks?: number; StartTicks?: number } {
  const cueStartTicks = secondsToTicks(cue.TimestampSeconds);
  if (cue.BeatKey !== undefined) {
    const beatSpan = beatSpansById.get(cue.BeatKey);
    if (beatSpan !== undefined && cueStartTicks >= beatSpan.StartTicks && cueStartTicks <= beatSpan.EndTicks) {
      return { OffsetInBeatTicks: cueStartTicks - beatSpan.StartTicks };
    }
  }
  return { StartTicks: cueStartTicks };
}

/**
 * Losslessly converts a `VideoGenerationSpec` 1.0 document into a unified `MediaProjectSpec`
 * (`MediaKind: 'video'`), preserving every editorial, styling, beat, narration, audio cue,
 * data-binding, render, interaction, review, Media extension (slotted modules, beat slot values,
 * brand kit version), and storage-backed output field while stripping collaborative-prohibited
 * binary/HTML/word-timing payloads.
 */
export function VideoGenerationSpecToMediaProjectSpec(
  spec: VideoGenerationSpec,
  options?: VideoToMediaCompatOptions,
): VideoMediaProjectSpec {
  const extensions = spec.MediaExtensions;
  const { SourcesById, ApprovedGenerationByKey } = convertAssetsToSources(spec.Assets);
  const dataBindingsById = convertDataBindings(spec.DataBindings);
  const { BeatsById: beatsById, BeatSpansById } = convertVideoBeats(spec.Beats, extensions?.BeatSlotsByKey);
  const audioConverted = convertVideoAudio(spec.Audio, BeatSpansById, options?.OnStrippedProhibitedField);
  const sanitizedOutput = sanitizeOutputManifest(spec.Output, options?.OnStrippedProhibitedField);

  const projectId =
    options?.ProjectID?.trim() ||
    (spec.Archetype?.ArchetypeID?.trim() ? `video-${spec.Archetype.ArchetypeID.trim()}` : DEFAULT_VIDEO_PROJECT_ID);

  const videoPayload: VideoProductionSpec = {
    Status: spec.Status,
    Archetype: structuredClone(spec.Archetype),
    ...(spec.CompanyID !== undefined ? { CompanyID: spec.CompanyID } : {}),
    Brief: {
      OneSentence: spec.Film.OneSentence,
      Audience: spec.Film.Audience,
      Purpose: spec.Film.Purpose,
      TargetDurationTicks: secondsToTicks(spec.Film.DurationSeconds),
      Formats: [...spec.Film.Formats],
      ...(spec.Film.Language !== undefined ? { Language: spec.Film.Language } : {}),
      ...(extensions?.BrandConstraints !== undefined
        ? { BrandConstraints: structuredClone(extensions.BrandConstraints) }
        : {}),
    },
    SpeakersById: audioConverted.SpeakersById,
    BeatsById: beatsById,
    NarrationLinesById: audioConverted.NarrationLinesById,
    LineMetaById: audioConverted.LineMetaById,
    AudioTracksById: audioConverted.AudioTracksById,
    ...(extensions?.SlottedModulesById && Object.keys(extensions.SlottedModulesById).length > 0
      ? {
          SlottedModulesById: structuredClone(extensions.SlottedModulesById) as Record<
            string,
            MediaSlottedBeatModuleSpec
          >,
        }
      : {}),
    CaptionsMode: spec.Audio.Captions,
    ...(audioConverted.NarrationEnabled !== undefined ? { NarrationEnabled: audioConverted.NarrationEnabled } : {}),
    ...(spec.StateList !== undefined ? { StateList: [...spec.StateList] } : {}),
    Style: structuredClone(spec.Style) as unknown as Record<string, unknown>,
    AssetsMeta: {
      Required: structuredClone(spec.Assets.Required),
      ...(spec.Assets.Generate !== undefined ? { Generate: structuredClone(spec.Assets.Generate) } : {}),
      NeverInvent: [...spec.Assets.NeverInvent],
      ...(Object.keys(ApprovedGenerationByKey).length > 0 ? { ApprovedGenerationByKey } : {}),
    },
    ...(spec.DataSnapshot !== undefined
      ? { DataSnapshot: structuredClone(spec.DataSnapshot) as MediaDataSnapshotRef }
      : {}),
    Render: structuredClone(spec.Render),
    Interaction: structuredClone(spec.Interaction),
    Deliverables: structuredClone(spec.Deliverables),
    Review: structuredClone(spec.Review) as unknown as Record<string, unknown>,
    ...(sanitizedOutput !== undefined ? { OutputManifest: sanitizedOutput } : {}),
  };

  return {
    SpecVersion: MEDIA_PROJECT_SPEC_VERSION,
    ProjectID: projectId,
    Title: options?.Title ?? spec.Film.OneSentence,
    MediaKind: 'video',
    TimebaseTicksPerSecond: MEDIA_TICKS_PER_SECOND,
    ...(spec.BrandKitID !== undefined ? { BrandKitID: spec.BrandKitID } : {}),
    ...(extensions?.BrandKitVersionID !== undefined ? { BrandKitVersionID: extensions.BrandKitVersionID } : {}),
    ...(options?.Timestamp ? { CreatedAt: options.Timestamp, UpdatedAt: options.Timestamp } : {}),
    SourcesById,
    DataBindingsById: dataBindingsById,
    ...(extensions?.RenditionsById && Object.keys(extensions.RenditionsById).length > 0
      ? {
          RenditionsById: structuredClone(extensions.RenditionsById) as Record<string, MediaRenditionRef>,
        }
      : {}),
    Video: videoPayload,
  };
}

function sortByOptionalOrderKey<T extends { OrderKey?: string }>(
  items: ReadonlyArray<T>,
  idSelector: (item: T) => string,
): T[] {
  return [...items].sort((a, b) => {
    if (a.OrderKey && b.OrderKey) {
      const cmp = CompareOrderKeys(a.OrderKey, b.OrderKey);
      if (cmp !== 0) {
        return cmp;
      }
    }
    return CompareOrderKeys(idSelector(a), idSelector(b));
  });
}

function reconstructVideoAssets(mediaSpec: VideoMediaProjectSpec): VideoGenerationSpec['Assets'] {
  const activeSources = sortByOptionalOrderKey(
    Object.values(mediaSpec.SourcesById).filter((s) => s && isActiveRecord(s.DeletedAt)),
    (s) => s.SourceID,
  );
  const genMap = mediaSpec.Video.AssetsMeta?.ApprovedGenerationByKey ?? {};
  const approved: VideoAsset[] = activeSources.map((src) => {
    const rawGen = genMap[src.SourceID];
    return {
      Key: src.SourceID,
      Kind: (src.AssetKind as VideoAssetKind | undefined) ?? 'Other',
      ...(src.FileID !== undefined ? { FileID: src.FileID } : {}),
      ...(src.ArtifactVersionID !== undefined ? { ArtifactVersionID: src.ArtifactVersionID } : {}),
      Source: src.Label,
      Provenance: src.Provenance ?? 'Supplied',
      Usage: src.Usage ?? '',
      MustUse: src.MustUse ?? false,
      ...(rawGen !== undefined ? { Generation: structuredClone(rawGen) as unknown as VideoAssetGenerationMetadata } : {}),
      ...(src.StagedPath !== undefined ? { StagedPath: src.StagedPath } : {}),
    };
  });

  const required = (mediaSpec.Video.AssetsMeta?.Required ?? []) as VideoAssetRequirement[];
  const generate = mediaSpec.Video.AssetsMeta?.Generate as VideoAssetGenerationRequest[] | undefined;
  const neverInvent = mediaSpec.Video.AssetsMeta?.NeverInvent ?? [];

  return {
    Approved: approved,
    Required: structuredClone(required),
    ...(generate !== undefined ? { Generate: structuredClone(generate) } : {}),
    NeverInvent: [...neverInvent],
  };
}

function reconstructDataBindings(mediaSpec: VideoMediaProjectSpec): VideoDataBinding[] {
  const active = sortByOptionalOrderKey(
    Object.values(mediaSpec.DataBindingsById).filter((b) => b && isActiveRecord(b.DeletedAt)),
    (b) => b.BindingID,
  );
  return active.map((b) => ({
    Key: b.Key,
    Source: {
      Kind: b.SourceKind,
      ...(b.QueryID !== undefined ? { QueryID: b.QueryID } : {}),
      ...(b.Parameters !== undefined ? { Parameters: structuredClone(b.Parameters) } : {}),
      ...(b.EntityName !== undefined ? { EntityName: b.EntityName } : {}),
      ...(b.ExtraFilter !== undefined ? { ExtraFilter: b.ExtraFilter } : {}),
      ...(b.Fields !== undefined ? { Fields: [...b.Fields] } : {}),
      ...(b.ArtifactVersionID !== undefined ? { ArtifactVersionID: b.ArtifactVersionID } : {}),
    },
    Shape: b.Shape ?? 'Scalar',
    ...(b.Format !== undefined ? { Format: structuredClone(b.Format) } : {}),
    ...(b.Columns !== undefined ? { Columns: structuredClone(b.Columns) } : {}),
    ...(b.Label !== undefined ? { Label: b.Label } : {}),
  }));
}

function reconstructVideoBeats(
  mediaSpec: VideoMediaProjectSpec,
  timeline: MediaMasterTimeline,
  includedLineIds: ReadonlySet<string>,
  onDroppedField?: (path: string, reason: string) => void,
): VideoBeat[] {
  return timeline.Beats.map((entry) => {
    const beat = mediaSpec.Video.BeatsById[entry.BeatID];
    let narrationKey = beat?.NarrationKey;
    if (
      narrationKey !== undefined &&
      mediaSpec.Video.LineMetaById[narrationKey] !== undefined &&
      !includedLineIds.has(narrationKey)
    ) {
      onDroppedField?.(
        `Video.BeatsById.${entry.BeatID}.NarrationKey`,
        `Omitted NarrationKey "${narrationKey}" because the referenced narration line was omitted or soft-deleted.`,
      );
      narrationKey = undefined;
    }
    return {
      Key: entry.BeatID,
      Label: entry.Label,
      StartSeconds: entry.StartSeconds,
      EndSeconds: entry.EndSeconds,
      EntryState: beat?.EntryState ?? '',
      ExitState: beat?.ExitState ?? '',
      Purpose: beat?.Purpose ?? '',
      OnScreenText: [...(beat?.OnScreenText ?? [])],
      DataRefs: [...(beat?.DataRefs ?? [])],
      AssetRefs: [...(beat?.AssetRefs ?? [])],
      ...(narrationKey !== undefined ? { NarrationKey: narrationKey } : {}),
      LayoutNotes: { ...(beat?.LayoutNotes ?? {}) } as Partial<Record<VideoFormat, string>>,
    };
  });
}

function collectActiveNarrationLines(
  mediaSpec: VideoMediaProjectSpec,
  timeline: MediaMasterTimeline,
  onDroppedField?: (path: string, reason: string) => void,
): MediaNarrationLineMeta[] {
  const timelineOrder = new Map<string, number>();
  for (let i = 0; i < timeline.Lines.length; i++) {
    timelineOrder.set(timeline.Lines[i].LineID, i);
  }
  const sortedActiveMetas = SortByOrderKey(
    Object.values(mediaSpec.Video.LineMetaById).filter((m) => m && isActiveRecord(m.DeletedAt)),
    (a, b) => CompareOrderKeys(a.LineID, b.LineID),
  );
  const validMetas: MediaNarrationLineMeta[] = [];
  for (const meta of sortedActiveMetas) {
    if (!timeline.BeatsById[meta.BeatID]) {
      const rawBeat = mediaSpec.Video.BeatsById[meta.BeatID];
      const reason =
        rawBeat && !isActiveRecord(rawBeat.DeletedAt)
          ? `Omitted narration line because owning beat "${meta.BeatID}" is soft-deleted.`
          : `Omitted narration line because owning beat "${meta.BeatID}" is missing.`;
      onDroppedField?.(`Video.LineMetaById.${meta.LineID}`, reason);
      continue;
    }
    validMetas.push(meta);
  }
  return validMetas.sort((a, b) => {
    const idxA = timelineOrder.get(a.LineID);
    const idxB = timelineOrder.get(b.LineID);
    if (idxA !== undefined && idxB !== undefined) {
      return idxA - idxB;
    }
    if (idxA !== undefined) return -1;
    if (idxB !== undefined) return 1;
    return 0;
  });
}

function pickReferencedActiveSpeaker(
  activeLineMetas: ReadonlyArray<MediaNarrationLineMeta>,
  activeSpeakersById: ReadonlyMap<string, MediaSpeakerSpec>,
): MediaSpeakerSpec | undefined {
  const counts = new Map<string, { Count: number; FirstIndex: number }>();
  for (let i = 0; i < activeLineMetas.length; i++) {
    const speakerId = activeLineMetas[i].SpeakerID;
    if (!speakerId || !activeSpeakersById.has(speakerId)) {
      continue;
    }
    const existing = counts.get(speakerId);
    if (existing) {
      existing.Count += 1;
    } else {
      counts.set(speakerId, { Count: 1, FirstIndex: i });
    }
  }

  let bestId: string | undefined;
  let bestCount = 0;
  let bestFirstIndex = Number.POSITIVE_INFINITY;
  for (const [speakerId, stats] of counts.entries()) {
    const hasHigherCount = stats.Count > bestCount;
    const prefersPrimaryOnTie =
      stats.Count === bestCount &&
      speakerId === PRIMARY_NARRATOR_SPEAKER_ID &&
      bestId !== PRIMARY_NARRATOR_SPEAKER_ID;
    const prefersEarlierOnTie =
      stats.Count === bestCount &&
      bestId !== PRIMARY_NARRATOR_SPEAKER_ID &&
      stats.FirstIndex < bestFirstIndex;
    if (hasHigherCount || prefersPrimaryOnTie || prefersEarlierOnTie) {
      bestId = speakerId;
      bestCount = stats.Count;
      bestFirstIndex = stats.FirstIndex;
    }
  }
  return bestId ? activeSpeakersById.get(bestId) : undefined;
}

function selectPrimaryNarratorSpeaker(
  mediaSpec: VideoMediaProjectSpec,
  activeLineMetas: ReadonlyArray<MediaNarrationLineMeta>,
  onDroppedField?: (path: string, reason: string) => void,
): MediaSpeakerSpec | undefined {
  const activeSpeakers = Object.values(mediaSpec.Video.SpeakersById)
    .filter((s): s is MediaSpeakerSpec => Boolean(s) && isActiveRecord(s.DeletedAt))
    .sort((a, b) => CompareOrderKeys(a.SpeakerID, b.SpeakerID));
  const activeSpeakersById = new Map<string, MediaSpeakerSpec>();
  for (const speaker of activeSpeakers) {
    activeSpeakersById.set(speaker.SpeakerID, speaker);
  }

  const selected =
    pickReferencedActiveSpeaker(activeLineMetas, activeSpeakersById) ??
    activeSpeakersById.get(PRIMARY_NARRATOR_SPEAKER_ID) ??
    activeSpeakers[0];

  if (activeSpeakers.length > 1) {
    for (const extraSpeaker of activeSpeakers) {
      if (extraSpeaker !== selected) {
        onDroppedField?.(
          `Video.SpeakersById.${extraSpeaker.SpeakerID}`,
          'VideoGenerationSpec 1.0 supports a single primary narrator voice.',
        );
      }
    }
  }
  return selected;
}

function buildVideoMusicSpec(track: MediaAudioTrackSpec, ticksPerSecond: number): VideoMusicSpec {
  return {
    ...(track.AssetKey !== undefined ? { AssetKey: track.AssetKey } : {}),
    ...(track.SynthesizedMusic !== undefined
      ? {
          Synthesized: {
            Mood: track.SynthesizedMusic.Mood as SynthesizedMusicMood,
            Bpm: track.SynthesizedMusic.Bpm,
            ...(track.SynthesizedMusic.Key !== undefined ? { Key: track.SynthesizedMusic.Key } : {}),
          },
        }
      : {}),
    ...(track.BeatGridTicks !== undefined
      ? { BeatGrid: track.BeatGridTicks.map((t) => ticksToSeconds(t, ticksPerSecond)) }
      : {}),
    ...(track.GainDb !== undefined ? { GainDb: track.GainDb } : {}),
  };
}

function mapTrackToAudioCue(
  track: MediaAudioTrackSpec,
  startSeconds: number,
  ticksPerSecond: number,
): AudioCue {
  const cueKey =
    track.Label ??
    (track.TrackID.startsWith(CUE_TRACK_PREFIX) ? track.TrackID.slice(CUE_TRACK_PREFIX.length) : track.TrackID);
  return {
    Key: cueKey,
    TimestampSeconds: startSeconds,
    Kind: track.CueKind ?? 'Sfx',
    ...(track.AssetKey !== undefined ? { AssetKey: track.AssetKey } : {}),
    ...(track.SynthKind !== undefined ? { Synth: track.SynthKind as AudioSynthKind } : {}),
    ...(track.DurationTicks !== undefined ? { DurationSeconds: ticksToSeconds(track.DurationTicks, ticksPerSecond) } : {}),
    ...(track.GainDb !== undefined ? { GainDb: track.GainDb } : {}),
    ...(track.BeatID !== undefined ? { BeatKey: track.BeatID } : {}),
    ...(track.Notes !== undefined ? { Notes: track.Notes } : {}),
  };
}

function reconstructMusicAndCues(
  mediaSpec: VideoMediaProjectSpec,
  timeline: MediaMasterTimeline,
  ticksPerSecond: number,
  onDroppedField?: (path: string, reason: string) => void,
): { Music?: VideoMusicSpec; Cues: AudioCue[] } {
  const activeTracks = SortByOrderKey(
    Object.values(mediaSpec.Video.AudioTracksById).filter((t) => t && isActiveRecord(t.DeletedAt)),
    (a, b) => CompareOrderKeys(a.TrackID, b.TrackID),
  );

  let music: VideoMusicSpec | undefined;
  const cues: AudioCue[] = [];

  for (const track of activeTracks) {
    if (track.BeatID !== undefined && !timeline.BeatsById[track.BeatID]) {
      const rawBeat = mediaSpec.Video.BeatsById[track.BeatID];
      const reason =
        rawBeat && !isActiveRecord(rawBeat.DeletedAt)
          ? `Omitted beat-bound cue because owning beat "${track.BeatID}" is soft-deleted.`
          : `Omitted beat-bound cue because owning beat "${track.BeatID}" is missing.`;
      onDroppedField?.(`Video.AudioTracksById.${track.TrackID}`, reason);
      continue;
    }

    if (!track.CueKind) {
      if (track.Kind === 'music') {
        const hasMusicSource =
          (typeof track.AssetKey === 'string' && track.AssetKey.trim().length > 0) ||
          track.SynthesizedMusic !== undefined;
        if (!hasMusicSource) {
          onDroppedField?.(
            `Video.AudioTracksById.${track.TrackID}`,
            'VideoGenerationSpec 1.0 Audio.Music requires AssetKey or SynthesizedMusic; unrepresentable music track omitted.',
          );
          continue;
        }
        if (music) {
          onDroppedField?.(
            `Video.AudioTracksById.${track.TrackID}`,
            'VideoGenerationSpec 1.0 supports a single Audio.Music bed; additional music track omitted.',
          );
          continue;
        }
        music = buildVideoMusicSpec(track, ticksPerSecond);
        continue;
      }

      if (track.Kind !== 'sfx') {
        onDroppedField?.(
          `Video.AudioTracksById.${track.TrackID}`,
          `VideoGenerationSpec 1.0 does not support "${track.Kind}" audio tracks; track omitted.`,
        );
        continue;
      }
    }

    const derivedTrack = timeline.TracksById[track.TrackID];
    if (!derivedTrack) {
      onDroppedField?.(
        `Video.AudioTracksById.${track.TrackID}`,
        `Omitted beat-bound cue because owning beat "${track.BeatID ?? ''}" is soft-deleted.`,
      );
      continue;
    }

    cues.push(mapTrackToAudioCue(track, derivedTrack.StartSeconds, ticksPerSecond));
  }

  return {
    ...(music !== undefined ? { Music: music } : {}),
    Cues: cues,
  };
}

function reconstructVideoAudio(
  mediaSpec: VideoMediaProjectSpec,
  timeline: MediaMasterTimeline,
  ticksPerSecond: number,
  onDroppedField?: (path: string, reason: string) => void,
): VideoAudioSpec {
  const activeLineMetas = collectActiveNarrationLines(mediaSpec, timeline, onDroppedField);
  const speaker = selectPrimaryNarratorSpeaker(mediaSpec, activeLineMetas, onDroppedField);

  let narration: VideoNarrationSpec | undefined;
  if (speaker || activeLineMetas.length > 0) {
    const script: NarrationLine[] = activeLineMetas.map((meta) => {
      const hasExplicitStart = meta.OffsetInBeatTicks !== undefined || meta.StartTicks !== undefined;
      const derivedLine = timeline.LinesById[meta.LineID];
      const startSeconds = hasExplicitStart
        ? derivedLine
          ? derivedLine.StartSeconds
          : meta.StartTicks !== undefined
            ? ticksToSeconds(meta.StartTicks, ticksPerSecond)
            : undefined
        : undefined;
      return {
        Key: meta.LineID,
        BeatKey: meta.BeatID,
        Text: mediaSpec.Video.NarrationLinesById[meta.LineID] ?? '',
        ...(meta.AudioFileID !== undefined ? { AudioFileID: meta.AudioFileID } : {}),
        ...(meta.StagedPath !== undefined ? { StagedPath: meta.StagedPath } : {}),
        ...(startSeconds !== undefined ? { StartSeconds: startSeconds } : {}),
        ...(meta.DurationTicks !== undefined ? { DurationSeconds: ticksToSeconds(meta.DurationTicks, ticksPerSecond) } : {}),
        ...(meta.SpokenText !== undefined ? { SpokenText: meta.SpokenText } : {}),
        ...(meta.PauseBeforeTicks !== undefined ? { PauseBeforeSeconds: ticksToSeconds(meta.PauseBeforeTicks, ticksPerSecond) } : {}),
        ...(meta.PauseAfterTicks !== undefined ? { PauseAfterSeconds: ticksToSeconds(meta.PauseAfterTicks, ticksPerSecond) } : {}),
      };
    });

    narration = {
      ...(mediaSpec.Video.NarrationEnabled !== undefined ? { Enabled: mediaSpec.Video.NarrationEnabled } : {}),
      VoiceID: speaker?.VoiceID ?? '',
      Provider: speaker?.Provider ?? '',
      Script: script,
    };
  }

  const { Music: music, Cues: cues } = reconstructMusicAndCues(
    mediaSpec,
    timeline,
    ticksPerSecond,
    onDroppedField,
  );

  return {
    ...(narration !== undefined ? { Narration: narration } : {}),
    ...(music !== undefined ? { Music: music } : {}),
    Cues: cues,
    Captions: mediaSpec.Video.CaptionsMode,
  };
}

function buildVideoMediaExtensions(
  mediaSpec: VideoMediaProjectSpec,
  timeline: MediaMasterTimeline,
): VideoMediaExtensions | undefined {
  const extensions: VideoMediaExtensions = {};
  let hasAny = false;

  if (mediaSpec.BrandKitVersionID !== undefined) {
    extensions.BrandKitVersionID = mediaSpec.BrandKitVersionID;
    hasAny = true;
  }

  const slottedEntries = Object.entries(mediaSpec.Video.SlottedModulesById ?? {});
  if (slottedEntries.length > 0) {
    const slottedById: Record<string, SlottedBeatModuleSpec> = {};
    for (const [moduleId, mod] of slottedEntries) {
      if (mod) {
        slottedById[moduleId] = structuredClone(mod) as unknown as SlottedBeatModuleSpec;
      }
    }
    if (Object.keys(slottedById).length > 0) {
      extensions.SlottedModulesById = slottedById;
      hasAny = true;
    }
  }

  const beatSlotsByKey: Record<string, VideoMediaBeatSlotBinding> = {};
  for (const entry of timeline.Beats) {
    const beat = mediaSpec.Video.BeatsById[entry.BeatID];
    if (!beat) {
      continue;
    }
    if (beat.SlotModuleID !== undefined || beat.SlotValues !== undefined || beat.Notes !== undefined) {
      beatSlotsByKey[entry.BeatID] = {
        ...(beat.SlotModuleID !== undefined ? { SlotModuleID: beat.SlotModuleID } : {}),
        ...(beat.SlotValues !== undefined ? { SlotValues: structuredClone(beat.SlotValues) } : {}),
        ...(beat.Notes !== undefined ? { Notes: beat.Notes } : {}),
      };
    }
  }
  if (Object.keys(beatSlotsByKey).length > 0) {
    extensions.BeatSlotsByKey = beatSlotsByKey;
    hasAny = true;
  }

  if (mediaSpec.Video.Brief.BrandConstraints !== undefined) {
    extensions.BrandConstraints = structuredClone(mediaSpec.Video.Brief.BrandConstraints);
    hasAny = true;
  }

  const activeRenditions = Object.entries(mediaSpec.RenditionsById ?? {}).filter(
    ([, ref]) => ref && isActiveRecord(ref.DeletedAt),
  );
  if (activeRenditions.length > 0) {
    const renditionsById: Record<string, VideoMediaRenditionExtension> = {};
    for (const [id, ref] of activeRenditions) {
      const { DeletedAt: _deletedAt, ...cleanRef } = ref;
      renditionsById[id] = structuredClone(cleanRef);
    }
    extensions.RenditionsById = renditionsById;
    hasAny = true;
  }

  return hasAny ? extensions : undefined;
}

function reportDroppedTombstones(
  mediaSpec: VideoMediaProjectSpec,
  onDroppedField?: (path: string, reason: string) => void,
): void {
  if (!onDroppedField) {
    return;
  }
  for (const [id, beat] of Object.entries(mediaSpec.Video.BeatsById)) {
    if (beat && !isActiveRecord(beat.DeletedAt)) {
      onDroppedField(`Video.BeatsById.${id}`, 'Soft-deleted beat tombstones are omitted from VideoGenerationSpec 1.0.');
    }
  }
  for (const [id, meta] of Object.entries(mediaSpec.Video.LineMetaById)) {
    if (meta && !isActiveRecord(meta.DeletedAt)) {
      onDroppedField(`Video.LineMetaById.${id}`, 'Soft-deleted narration line tombstones are omitted from VideoGenerationSpec 1.0.');
    }
  }
  for (const [id, speaker] of Object.entries(mediaSpec.Video.SpeakersById)) {
    if (speaker && !isActiveRecord(speaker.DeletedAt)) {
      onDroppedField(`Video.SpeakersById.${id}`, 'Soft-deleted speaker tombstones are omitted from VideoGenerationSpec 1.0.');
    }
  }
  for (const [id, track] of Object.entries(mediaSpec.Video.AudioTracksById)) {
    if (track && !isActiveRecord(track.DeletedAt)) {
      onDroppedField(`Video.AudioTracksById.${id}`, 'Soft-deleted audio track tombstones are omitted from VideoGenerationSpec 1.0.');
    }
  }
}

/**
 * Reconstructs a `VideoGenerationSpec` 1.0 document from a `VideoMediaProjectSpec`, resolving
 * beat, narration, and beat-bound audio cue timestamps from the shared {@link ComputeMediaMasterTimeline}
 * and preserving Media-only fields (`BrandKitVersionID`, `SlottedModulesById`, per-beat `SlotModuleID`/
 * `SlotValues`/`Notes`, `BrandConstraints`, and `RenditionsById`) inside `MediaExtensions`.
 * Soft-deleted tombstones and secondary speakers are omitted and optionally reported via
 * `options.OnDroppedField`.
 */
export function MediaProjectSpecToVideoGenerationSpec(
  mediaSpec: VideoMediaProjectSpec,
  options?: MediaToVideoCompatOptions,
): VideoGenerationSpec {
  const ticksPerSecond =
    Number.isInteger(mediaSpec.TimebaseTicksPerSecond) && mediaSpec.TimebaseTicksPerSecond > 0
      ? mediaSpec.TimebaseTicksPerSecond
      : MEDIA_TICKS_PER_SECOND;
  const timeline = ComputeMediaMasterTimeline(mediaSpec);
  reportDroppedTombstones(mediaSpec, options?.OnDroppedField);

  const video = mediaSpec.Video;
  const style: VideoStyleGuide = video.Style
    ? (structuredClone(video.Style) as unknown as VideoStyleGuide)
    : BuildNeutralVideoStyleGuide();
  const review: VideoReviewRecord = video.Review
    ? (structuredClone(video.Review) as unknown as VideoReviewRecord)
    : { Gates: [], Rounds: [] };
  const targetDurationSeconds = ticksToSeconds(video.Brief.TargetDurationTicks, ticksPerSecond);
  const effectiveDurationSeconds =
    timeline.Beats.length > 0 ? timeline.TotalDurationSeconds : targetDurationSeconds;
  const mediaExtensions = buildVideoMediaExtensions(mediaSpec, timeline);
  const audio = reconstructVideoAudio(mediaSpec, timeline, ticksPerSecond, options?.OnDroppedField);
  const includedLineIds = new Set((audio.Narration?.Script ?? []).map((line) => line.Key));

  return {
    SpecVersion: VIDEO_STUDIO_SPEC_VERSION,
    Status: (video.Status as VideoProductionStatus) ?? 'Briefing',
    Archetype: video.Archetype ? structuredClone(video.Archetype) : { Name: 'Custom' },
    ...(mediaSpec.BrandKitID !== undefined ? { BrandKitID: mediaSpec.BrandKitID } : {}),
    ...(video.CompanyID !== undefined ? { CompanyID: video.CompanyID } : {}),
    Film: {
      OneSentence: video.Brief.OneSentence,
      Audience: video.Brief.Audience,
      Purpose: video.Brief.Purpose,
      DurationSeconds: effectiveDurationSeconds,
      Formats: [...video.Brief.Formats],
      ...(video.Brief.Language !== undefined ? { Language: video.Brief.Language } : {}),
    },
    Assets: reconstructVideoAssets(mediaSpec),
    Style: style,
    Beats: reconstructVideoBeats(mediaSpec, timeline, includedLineIds, options?.OnDroppedField),
    ...(video.StateList !== undefined ? { StateList: [...video.StateList] } : {}),
    DataBindings: reconstructDataBindings(mediaSpec),
    ...(video.DataSnapshot !== undefined
      ? { DataSnapshot: structuredClone(video.DataSnapshot) as VideoDataSnapshot }
      : {}),
    Audio: audio,
    Render: video.Render
      ? structuredClone(video.Render)
      : {
          Renderer: 'HyperFrames',
          RendererVersion: '0.0.0',
          Fps: 30,
          Seed: 1,
          Quality: 'standard',
        },
    Interaction: video.Interaction
      ? structuredClone(video.Interaction)
      : {
          Mode: 'Autonomous',
          MaxRepairRounds: 2,
        },
    Deliverables: video.Deliverables
      ? structuredClone(video.Deliverables)
      : {
          Formats: [...video.Brief.Formats],
          Poster: true,
          ContactSheets: true,
          Source: false,
          Captions: video.CaptionsMode !== 'None',
        },
    Review: review,
    ...(video.OutputManifest !== undefined
      ? { Output: structuredClone(video.OutputManifest) as unknown as VideoProductionManifest }
      : {}),
    ...(mediaExtensions !== undefined ? { MediaExtensions: mediaExtensions } : {}),
  };
}

/**
 * Resolves the Brand Kit application policy for a Video Studio production by delegating directly
 * to `@memberjunction/artifacts-core`'s {@link ResolveMediaBrandKitPolicy}.
 */
export function ResolveVideoStudioBrandKitPolicy<T extends MediaBrandKitCandidate = MediaBrandKitCandidate>(
  activeBrandKits: ReadonlyArray<T>,
  pinnedBrandKitId?: string | null,
  themeOptions?: BrandKitThemeBindingOptions,
): MediaBrandKitPolicyResult<T> {
  return ResolveMediaBrandKitPolicy(activeBrandKits, pinnedBrandKitId, themeOptions);
}

/**
 * Builds a WCAG AA neutral editorial `VideoStyleGuide` from {@link NEUTRAL_EDITORIAL_BRAND_THEME}
 * for Video Studio productions running under the 0-Brand-Kit neutral fallback policy.
 */
export function BuildNeutralVideoStyleGuide(): VideoStyleGuide {
  const theme = NEUTRAL_EDITORIAL_BRAND_THEME;
  return {
    Palette: [
      { Name: 'background.primary', Value: theme.BackgroundColor, Usage: 'Primary canvas background' },
      { Name: 'surface.card', Value: theme.SurfaceColor, Usage: 'Elevated card and panel fill' },
      { Name: 'text.primary', Value: theme.TextColor, Usage: 'Primary headline and body copy' },
      { Name: 'text.muted', Value: theme.MutedTextColor, Usage: 'Secondary labels and provenance notes' },
      { Name: 'brand.primary', Value: theme.PrimaryColor, Usage: 'Primary brand emphasis and key metrics' },
      { Name: 'brand.accent', Value: theme.AccentColor, Usage: 'Accent highlights and positive deltas' },
    ],
    Typography: [
      {
        Role: 'Headline',
        FontFamily: theme.HeadingFont,
        Weight: 700,
        SizeByFormat: { '16:9': '64px', '9:16': '52px', '1:1': '56px' },
        LineHeight: '1.12',
      },
      {
        Role: 'Body',
        FontFamily: theme.BodyFont,
        Weight: 400,
        SizeByFormat: { '16:9': '28px', '9:16': '26px', '1:1': '26px' },
        LineHeight: '1.4',
      },
    ],
    Composition: 'Editorial asymmetric layout with high-contrast hierarchy and generous negative space.',
    Pacing: {
      AvgSecondsBetweenChanges: 4,
      HoldRules: 'Hold key figures and headlines for at least 2.5 seconds.',
    },
    MotionRules: [
      {
        ObjectClass: 'Headline',
        Easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
        DurationMs: 420,
        Notes: 'Subtle upward reveal with opacity settle.',
      },
      {
        ObjectClass: 'Panel',
        Easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
        DurationMs: 480,
        Notes: 'Clean entrance without bounce.',
      },
    ],
    Keep: ['Maintain WCAG AA >= 4.5:1 text contrast on all surfaces'],
    Avoid: ['Unreadable light text on white backgrounds'],
    References: [],
  };
}

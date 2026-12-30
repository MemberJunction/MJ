/**
 * Lossless bidirectional adapters between legacy `VideoGenerationSpec` 1.0 and unified
 * `MediaProjectSpec` (`MediaKind: 'video'`), plus Video Studio Brand Kit policy delegation.
 */

import {
  CompareOrderKeys,
  ComputeBeatGridFingerprint,
  ComputeCueTimingFingerprint,
  ComputeMediaMasterTimeline,
  ComputeVideoTimelineFingerprint,
  ResolveActiveImportedTiming,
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
  type MediaTTSSettings,
  type VideoImportedBeatGrid,
  type VideoImportedBeatSpan,
  type VideoImportedCueTimestamp,
  type VideoImportedLineTiming,
  type VideoImportedTimingSnapshot,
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

/** Callback invoked when duplicate keys collide while importing a `VideoGenerationSpec` 1.0 document. */
export type VideoImportKeyCollisionHandler = (
  path: string,
  key: string,
  assignedId: string,
  reason: string,
) => void;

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
  /** Optional callback notified whenever duplicate keys collide and receive deterministic disambiguated IDs. */
  OnKeyCollision?: VideoImportKeyCollisionHandler;
}

/** Options controlling export from `VideoMediaProjectSpec` into `VideoGenerationSpec` 1.0. */
export interface MediaToVideoCompatOptions {
  /** Optional callback notified when CRDT-only tombstones, dangling references, or unrepresentable records are omitted. */
  OnDroppedField?: (path: string, reason: string) => void;
}

interface ConvertedBeatSpan {
  BeatID: string;
  StartTicks: number;
  EndTicks: number;
}

interface OmittedExportKeySets {
  IncludedAssetKeys: ReadonlySet<string>;
  OmittedSourceKeys: ReadonlySet<string>;
  IncludedDataBindingKeys: ReadonlySet<string>;
  OmittedDataBindingKeys: ReadonlySet<string>;
}

function secondsToTicks(seconds: number): number {
  return Math.round(seconds * MEDIA_TICKS_PER_SECOND);
}

function ticksToSeconds(ticks: number, ticksPerSecond: number): number {
  return ticks / ticksPerSecond;
}

function needsExactSecondsPreservation(seconds: number, ticks: number): boolean {
  return Number.isFinite(seconds) && ticksToSeconds(ticks, MEDIA_TICKS_PER_SECOND) !== seconds;
}

function allocateUniqueRecordId(
  rawBaseId: string,
  usedIds: Set<string>,
  fallbackBase: string,
): { Id: string; Collided: boolean } {
  const baseId = rawBaseId.trim().length > 0 ? rawBaseId : fallbackBase;
  if (!usedIds.has(baseId)) {
    usedIds.add(baseId);
    return { Id: baseId, Collided: false };
  }
  let suffix = 2;
  while (usedIds.has(`${baseId}#${suffix}`)) {
    suffix++;
  }
  const uniqueId = `${baseId}#${suffix}`;
  usedIds.add(uniqueId);
  return { Id: uniqueId, Collided: true };
}

/** Browser- and Node-safe deterministic 128-bit hex digest for timeline input fingerprinting. */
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
  onKeyCollision?: VideoImportKeyCollisionHandler,
): {
  SourcesById: Record<string, MediaSourceRef>;
  ApprovedGenerationByKey: Record<string, Record<string, unknown>>;
} {
  const sourcesById: Record<string, MediaSourceRef> = {};
  const approvedGenByKey: Record<string, Record<string, unknown>> = {};
  const usedIds = new Set<string>();
  const orderKeys = GenerateOrderKeySequence(assets.Approved.length);

  for (let i = 0; i < assets.Approved.length; i++) {
    const asset = assets.Approved[i];
    const { Id: sourceId, Collided } = allocateUniqueRecordId(asset.Key, usedIds, 'asset');
    if (Collided) {
      onKeyCollision?.(
        `Assets.Approved[${i}].Key`,
        asset.Key,
        sourceId,
        `Duplicate asset key "${asset.Key}" assigned unique SourceID "${sourceId}"; references using "${asset.Key}" may be ambiguous.`,
      );
    }
    sourcesById[sourceId] = {
      SourceID: sourceId,
      ...(sourceId !== asset.Key ? { AssetKey: asset.Key } : {}),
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
      approvedGenByKey[sourceId] = structuredClone(asset.Generation) as unknown as Record<string, unknown>;
    }
  }

  return { SourcesById: sourcesById, ApprovedGenerationByKey: approvedGenByKey };
}

function convertDataBindings(
  bindings: ReadonlyArray<VideoDataBinding>,
  onKeyCollision?: VideoImportKeyCollisionHandler,
): Record<string, MediaDataBindingRef> {
  const result: Record<string, MediaDataBindingRef> = {};
  const usedIds = new Set<string>();
  const orderKeys = GenerateOrderKeySequence(bindings.length);

  for (let i = 0; i < bindings.length; i++) {
    const binding = bindings[i];
    const { Id: bindingId, Collided } = allocateUniqueRecordId(binding.Key, usedIds, 'binding');
    if (Collided) {
      onKeyCollision?.(
        `DataBindings[${i}].Key`,
        binding.Key,
        bindingId,
        `Duplicate data binding key "${binding.Key}" assigned unique BindingID "${bindingId}"; references using "${binding.Key}" may be ambiguous.`,
      );
    }
    result[bindingId] = {
      BindingID: bindingId,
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
  onKeyCollision?: VideoImportKeyCollisionHandler,
): {
  BeatsById: Record<string, MediaBeatSpec>;
  BeatSpansById: Record<string, VideoImportedBeatSpan>;
  FirstBeatSpanByKey: Map<string, ConvertedBeatSpan>;
} {
  const beatsById: Record<string, MediaBeatSpec> = {};
  const beatSpansById: Record<string, VideoImportedBeatSpan> = {};
  const firstBeatSpanByKey = new Map<string, ConvertedBeatSpan>();
  const usedIds = new Set<string>();
  const orderKeys = GenerateOrderKeySequence(beats.length);
  let cursorTicks = 0;

  for (let i = 0; i < beats.length; i++) {
    const beat = beats[i];
    const { Id: beatId, Collided } = allocateUniqueRecordId(beat.Key, usedIds, 'beat');
    if (Collided) {
      onKeyCollision?.(
        `Beats[${i}].Key`,
        beat.Key,
        beatId,
        `Duplicate beat key "${beat.Key}" assigned unique BeatID "${beatId}"; narration and cue BeatKey references to "${beat.Key}" may be ambiguous.`,
      );
    }
    const startTicks = secondsToTicks(beat.StartSeconds);
    const endTicks = secondsToTicks(beat.EndSeconds);
    const durationTicks = Math.max(0, endTicks - startTicks);
    const gapBeforeTicks = i > 0 && startTicks > cursorTicks ? startTicks - cursorTicks : 0;
    const slotBinding = beatSlotsByKey?.[beatId] ?? (!Collided ? beatSlotsByKey?.[beat.Key] : undefined);

    beatSpansById[beatId] = {
      StartTicks: startTicks,
      EndTicks: endTicks,
      ...(needsExactSecondsPreservation(beat.StartSeconds, startTicks) ? { StartSeconds: beat.StartSeconds } : {}),
      ...(needsExactSecondsPreservation(beat.EndSeconds, endTicks) ? { EndSeconds: beat.EndSeconds } : {}),
    };
    if (!firstBeatSpanByKey.has(beat.Key)) {
      firstBeatSpanByKey.set(beat.Key, { BeatID: beatId, StartTicks: startTicks, EndTicks: endTicks });
    }
    beatsById[beatId] = {
      BeatID: beatId,
      ...(beatId !== beat.Key ? { BeatKey: beat.Key } : {}),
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

  return { BeatsById: beatsById, BeatSpansById: beatSpansById, FirstBeatSpanByKey: firstBeatSpanByKey };
}

function buildExactImportedLineTiming(
  line: NarrationLine,
  startTicks: number | undefined,
  durationTicks: number | undefined,
  pauseBeforeTicks: number | undefined,
  pauseAfterTicks: number | undefined,
): VideoImportedLineTiming | undefined {
  const exact: VideoImportedLineTiming = {};
  let hasAny = false;
  if (line.StartSeconds !== undefined && startTicks !== undefined && needsExactSecondsPreservation(line.StartSeconds, startTicks)) {
    exact.StartSeconds = line.StartSeconds;
    hasAny = true;
  }
  if (
    line.DurationSeconds !== undefined &&
    durationTicks !== undefined &&
    needsExactSecondsPreservation(line.DurationSeconds, durationTicks)
  ) {
    exact.DurationSeconds = line.DurationSeconds;
    hasAny = true;
  }
  if (
    line.PauseBeforeSeconds !== undefined &&
    pauseBeforeTicks !== undefined &&
    needsExactSecondsPreservation(line.PauseBeforeSeconds, pauseBeforeTicks)
  ) {
    exact.PauseBeforeSeconds = line.PauseBeforeSeconds;
    hasAny = true;
  }
  if (
    line.PauseAfterSeconds !== undefined &&
    pauseAfterTicks !== undefined &&
    needsExactSecondsPreservation(line.PauseAfterSeconds, pauseAfterTicks)
  ) {
    exact.PauseAfterSeconds = line.PauseAfterSeconds;
    hasAny = true;
  }
  return hasAny ? exact : undefined;
}

function extractNarrationSettingsFromVideoSpec(
  narration: VideoNarrationSpec | undefined,
): MediaTTSSettings | undefined {
  if (!narration) {
    return undefined;
  }
  const hasExtended =
    narration.InheritFromBrandKit !== undefined ||
    narration.ModelID !== undefined ||
    narration.ModelName !== undefined ||
    narration.VendorID !== undefined ||
    narration.VendorName !== undefined ||
    narration.VoiceName !== undefined ||
    narration.Speed !== undefined ||
    narration.Stability !== undefined ||
    narration.SimilarityBoost !== undefined ||
    narration.Style !== undefined ||
    narration.UseSpeakerBoost !== undefined ||
    narration.Instructions !== undefined;
  if (!hasExtended) {
    return undefined;
  }
  return {
    ...(narration.InheritFromBrandKit !== undefined ? { InheritFromBrandKit: narration.InheritFromBrandKit } : {}),
    ...(narration.ModelID !== undefined ? { TTSModelID: narration.ModelID } : {}),
    ...(narration.ModelName !== undefined ? { TTSModelName: narration.ModelName } : {}),
    ...(narration.VendorID !== undefined ? { TTSVendorID: narration.VendorID } : {}),
    ...(narration.VendorName !== undefined
      ? { TTSVendorName: narration.VendorName }
      : narration.Provider
        ? { TTSVendorName: narration.Provider }
        : {}),
    ...(narration.VoiceID ? { VoiceID: narration.VoiceID } : {}),
    ...(narration.VoiceName !== undefined ? { VoiceName: narration.VoiceName } : {}),
    ...(narration.Speed !== undefined ? { Speed: narration.Speed } : {}),
    ...(narration.Stability !== undefined ? { Stability: narration.Stability } : {}),
    ...(narration.SimilarityBoost !== undefined ? { SimilarityBoost: narration.SimilarityBoost } : {}),
    ...(narration.Style !== undefined ? { Style: narration.Style } : {}),
    ...(narration.UseSpeakerBoost !== undefined ? { UseSpeakerBoost: narration.UseSpeakerBoost } : {}),
    ...(narration.Instructions !== undefined ? { Instructions: narration.Instructions } : {}),
  };
}

function convertVideoAudio(
  audio: VideoAudioSpec,
  firstBeatSpanByKey: ReadonlyMap<string, ConvertedBeatSpan>,
  onStripped?: (path: string, reason: string) => void,
  onKeyCollision?: VideoImportKeyCollisionHandler,
): {
  SpeakersById: Record<string, MediaSpeakerSpec>;
  NarrationLinesById: Record<string, string>;
  LineMetaById: Record<string, MediaNarrationLineMeta>;
  AudioTracksById: Record<string, MediaAudioTrackSpec>;
  LineStartTicksById: Record<string, number>;
  LineTimingById: Record<string, VideoImportedLineTiming>;
  CueTimestampsByTrackId: Record<string, VideoImportedCueTimestamp>;
  MusicBeatGridByTrackId: Record<string, VideoImportedBeatGrid>;
  NarrationEnabled?: boolean;
  NarrationSettings?: MediaTTSSettings;
} {
  const speakersById: Record<string, MediaSpeakerSpec> = {};
  const narrationLinesById: Record<string, string> = {};
  const lineMetaById: Record<string, MediaNarrationLineMeta> = {};
  const audioTracksById: Record<string, MediaAudioTrackSpec> = {};
  const lineStartTicksById: Record<string, number> = {};
  const lineTimingById: Record<string, VideoImportedLineTiming> = {};
  const cueTimestampsByTrackId: Record<string, VideoImportedCueTimestamp> = {};
  const musicBeatGridByTrackId: Record<string, VideoImportedBeatGrid> = {};
  const narrationSettings = extractNarrationSettingsFromVideoSpec(audio.Narration);

  if (audio.Narration) {
    speakersById[PRIMARY_NARRATOR_SPEAKER_ID] = {
      SpeakerID: PRIMARY_NARRATOR_SPEAKER_ID,
      Name: 'Primary Narrator',
      Role: 'Narrator',
      Provider: audio.Narration.Provider,
      VoiceID: audio.Narration.VoiceID,
      ...(audio.Narration.VoiceName !== undefined ? { VoiceName: audio.Narration.VoiceName } : {}),
      ...(audio.Narration.ModelID !== undefined ? { TTSModelID: audio.Narration.ModelID } : {}),
      ...(audio.Narration.ModelName !== undefined ? { TTSModelName: audio.Narration.ModelName } : {}),
      ...(audio.Narration.VendorID !== undefined ? { TTSVendorID: audio.Narration.VendorID } : {}),
      ...(audio.Narration.VendorName !== undefined ? { TTSVendorName: audio.Narration.VendorName } : {}),
      ...(audio.Narration.Speed !== undefined ? { SpeakingRate: audio.Narration.Speed } : {}),
      ...(audio.Narration.Stability !== undefined ? { Stability: audio.Narration.Stability } : {}),
      ...(audio.Narration.SimilarityBoost !== undefined ? { SimilarityBoost: audio.Narration.SimilarityBoost } : {}),
      ...(audio.Narration.Style !== undefined ? { Style: audio.Narration.Style } : {}),
      ...(audio.Narration.UseSpeakerBoost !== undefined ? { UseSpeakerBoost: audio.Narration.UseSpeakerBoost } : {}),
      ...(audio.Narration.Instructions !== undefined ? { Instructions: audio.Narration.Instructions } : {}),
    };

    const usedLineIds = new Set<string>();
    const lineKeys = GenerateOrderKeySequence(audio.Narration.Script.length);
    for (let i = 0; i < audio.Narration.Script.length; i++) {
      const line = audio.Narration.Script[i];
      if (line.WordTimings !== undefined) {
        onStripped?.(`Audio.Narration.Script[${i}].WordTimings`, 'Stripped word timings from collaborative spec.');
      }
      const { Id: lineId, Collided } = allocateUniqueRecordId(line.Key, usedLineIds, 'line');
      if (Collided) {
        onKeyCollision?.(
          `Audio.Narration.Script[${i}].Key`,
          line.Key,
          lineId,
          `Duplicate narration line key "${line.Key}" assigned unique LineID "${lineId}"; beat NarrationKey references to "${line.Key}" may be ambiguous.`,
        );
      }
      const targetBeatSpan = firstBeatSpanByKey.get(line.BeatKey);
      const timingFields = computeConvertedLineTimingFields(line, firstBeatSpanByKey);
      const startTicks = line.StartSeconds !== undefined ? secondsToTicks(line.StartSeconds) : undefined;
      const durationTicks = line.DurationSeconds !== undefined ? secondsToTicks(line.DurationSeconds) : undefined;
      const pauseBeforeTicks = line.PauseBeforeSeconds !== undefined ? secondsToTicks(line.PauseBeforeSeconds) : undefined;
      const pauseAfterTicks = line.PauseAfterSeconds !== undefined ? secondsToTicks(line.PauseAfterSeconds) : undefined;
      if (startTicks !== undefined) {
        lineStartTicksById[lineId] = startTicks;
      }
      const exactLineTiming = buildExactImportedLineTiming(line, startTicks, durationTicks, pauseBeforeTicks, pauseAfterTicks);
      if (exactLineTiming) {
        lineTimingById[lineId] = exactLineTiming;
      }
      narrationLinesById[lineId] = line.Text;
      lineMetaById[lineId] = {
        LineID: lineId,
        ...(lineId !== line.Key ? { LineKey: line.Key } : {}),
        BeatID: targetBeatSpan?.BeatID ?? line.BeatKey,
        OrderKey: lineKeys[i],
        SpeakerID: PRIMARY_NARRATOR_SPEAKER_ID,
        ...(line.AudioFileID !== undefined ? { AudioFileID: line.AudioFileID } : {}),
        ...(line.StagedPath !== undefined ? { StagedPath: line.StagedPath } : {}),
        ...(line.SpokenText !== undefined ? { SpokenText: line.SpokenText } : {}),
        ...timingFields,
        ...(durationTicks !== undefined ? { DurationTicks: durationTicks } : {}),
        ...(pauseBeforeTicks !== undefined ? { PauseBeforeTicks: pauseBeforeTicks } : {}),
        ...(pauseAfterTicks !== undefined ? { PauseAfterTicks: pauseAfterTicks } : {}),
      };
    }
  }

  const usedTrackIds = new Set<string>();
  const totalTracks = (audio.Music ? 1 : 0) + audio.Cues.length;
  const trackOrderKeys = GenerateOrderKeySequence(totalTracks);
  let trackIdx = 0;

  if (audio.Music) {
    usedTrackIds.add(MUSIC_BED_TRACK_ID);
    const beatGridTicks = audio.Music.BeatGrid !== undefined ? audio.Music.BeatGrid.map(secondsToTicks) : undefined;
    if (
      audio.Music.BeatGrid !== undefined &&
      beatGridTicks !== undefined &&
      audio.Music.BeatGrid.some((sec, idx) => needsExactSecondsPreservation(sec, beatGridTicks[idx]))
    ) {
      musicBeatGridByTrackId[MUSIC_BED_TRACK_ID] = {
        BeatGridSeconds: [...audio.Music.BeatGrid],
        InputFingerprint: ComputeBeatGridFingerprint(beatGridTicks),
      };
    }
    audioTracksById[MUSIC_BED_TRACK_ID] = {
      TrackID: MUSIC_BED_TRACK_ID,
      OrderKey: trackOrderKeys[trackIdx++],
      Kind: 'music',
      ...(audio.Music.AssetKey !== undefined ? { AssetKey: audio.Music.AssetKey } : {}),
      ...(audio.Music.Synthesized !== undefined ? { SynthesizedMusic: structuredClone(audio.Music.Synthesized) } : {}),
      ...(beatGridTicks !== undefined ? { BeatGridTicks: beatGridTicks } : {}),
      ...(audio.Music.GainDb !== undefined ? { GainDb: audio.Music.GainDb } : {}),
      StartTicks: 0,
    };
  }

  for (let i = 0; i < audio.Cues.length; i++) {
    const cue = audio.Cues[i];
    const baseTrackId = `${CUE_TRACK_PREFIX}${cue.Key}`;
    const { Id: trackId, Collided } = allocateUniqueRecordId(baseTrackId, usedTrackIds, `${CUE_TRACK_PREFIX}cue`);
    if (Collided) {
      onKeyCollision?.(
        `Audio.Cues[${i}].Key`,
        cue.Key,
        trackId,
        `Duplicate audio cue key "${cue.Key}" assigned unique TrackID "${trackId}"; original Key is preserved in Label.`,
      );
    }
    const targetBeatSpan = cue.BeatKey !== undefined ? firstBeatSpanByKey.get(cue.BeatKey) : undefined;
    const cueTimingFields = computeConvertedCueTimingFields(cue, firstBeatSpanByKey);
    const cueTimestampTicks = secondsToTicks(cue.TimestampSeconds);
    const cueDurationTicks = cue.DurationSeconds !== undefined ? secondsToTicks(cue.DurationSeconds) : undefined;
    const trackRecord: MediaAudioTrackSpec = {
      TrackID: trackId,
      OrderKey: trackOrderKeys[trackIdx++],
      Kind: cue.Kind === 'Sfx' ? 'sfx' : 'music',
      Label: cue.Key,
      CueKind: cue.Kind,
      ...cueTimingFields,
      ...(cue.AssetKey !== undefined ? { AssetKey: cue.AssetKey } : {}),
      ...(cue.Synth !== undefined ? { SynthKind: cue.Synth } : {}),
      ...(cueDurationTicks !== undefined ? { DurationTicks: cueDurationTicks } : {}),
      ...(cue.GainDb !== undefined ? { GainDb: cue.GainDb } : {}),
      ...(cue.BeatKey !== undefined ? { BeatID: targetBeatSpan?.BeatID ?? cue.BeatKey } : {}),
      ...(cue.Notes !== undefined ? { Notes: cue.Notes } : {}),
    };
    audioTracksById[trackId] = trackRecord;
    cueTimestampsByTrackId[trackId] = {
      TimestampTicks: cueTimestampTicks,
      ...(needsExactSecondsPreservation(cue.TimestampSeconds, cueTimestampTicks)
        ? { TimestampSeconds: cue.TimestampSeconds }
        : {}),
      ...(cue.DurationSeconds !== undefined &&
      cueDurationTicks !== undefined &&
      needsExactSecondsPreservation(cue.DurationSeconds, cueDurationTicks)
        ? { DurationSeconds: cue.DurationSeconds, DurationTicks: cueDurationTicks }
        : {}),
      InputFingerprint: ComputeCueTimingFingerprint(trackRecord),
    };
  }

  return {
    SpeakersById: speakersById,
    NarrationLinesById: narrationLinesById,
    LineMetaById: lineMetaById,
    AudioTracksById: audioTracksById,
    LineStartTicksById: lineStartTicksById,
    LineTimingById: lineTimingById,
    CueTimestampsByTrackId: cueTimestampsByTrackId,
    MusicBeatGridByTrackId: musicBeatGridByTrackId,
    ...(audio.Narration?.Enabled !== undefined ? { NarrationEnabled: audio.Narration.Enabled } : {}),
    ...(narrationSettings !== undefined ? { NarrationSettings: narrationSettings } : {}),
  };
}

function computeConvertedLineTimingFields(
  line: NarrationLine,
  firstBeatSpanByKey: ReadonlyMap<string, ConvertedBeatSpan>,
): { OffsetInBeatTicks?: number; StartTicks?: number } {
  if (line.StartSeconds === undefined) {
    return {};
  }
  const lineStartTicks = secondsToTicks(line.StartSeconds);
  const beatSpan = firstBeatSpanByKey.get(line.BeatKey);
  if (beatSpan !== undefined && lineStartTicks >= beatSpan.StartTicks) {
    return { OffsetInBeatTicks: lineStartTicks - beatSpan.StartTicks };
  }
  return { StartTicks: lineStartTicks };
}

function computeConvertedCueTimingFields(
  cue: AudioCue,
  firstBeatSpanByKey: ReadonlyMap<string, ConvertedBeatSpan>,
): { OffsetInBeatTicks?: number; StartTicks?: number } {
  const cueStartTicks = secondsToTicks(cue.TimestampSeconds);
  if (cue.BeatKey !== undefined) {
    const beatSpan = firstBeatSpanByKey.get(cue.BeatKey);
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
 * brand kit version), imported timing snapshot, and storage-backed output field while stripping
 * collaborative-prohibited binary/HTML/word-timing payloads.
 */
export function VideoGenerationSpecToMediaProjectSpec(
  spec: VideoGenerationSpec,
  options?: VideoToMediaCompatOptions,
): VideoMediaProjectSpec {
  const extensions = spec.MediaExtensions;
  const { SourcesById, ApprovedGenerationByKey } = convertAssetsToSources(spec.Assets, options?.OnKeyCollision);
  const dataBindingsById = convertDataBindings(spec.DataBindings, options?.OnKeyCollision);
  const {
    BeatsById: beatsById,
    BeatSpansById: beatSpansById,
    FirstBeatSpanByKey: firstBeatSpanByKey,
  } = convertVideoBeats(spec.Beats, extensions?.BeatSlotsByKey, options?.OnKeyCollision);
  const audioConverted = convertVideoAudio(
    spec.Audio,
    firstBeatSpanByKey,
    options?.OnStrippedProhibitedField,
    options?.OnKeyCollision,
  );
  const sanitizedOutput = sanitizeOutputManifest(spec.Output, options?.OnStrippedProhibitedField);

  const projectId =
    options?.ProjectID?.trim() ||
    (spec.Archetype?.ArchetypeID?.trim() ? `video-${spec.Archetype.ArchetypeID.trim()}` : DEFAULT_VIDEO_PROJECT_ID);

  const targetDurationTicks = secondsToTicks(spec.Film.DurationSeconds);
  const timelineFingerprint = ComputeVideoTimelineFingerprint(
    MEDIA_TICKS_PER_SECOND,
    targetDurationTicks,
    beatsById,
    audioConverted.LineMetaById,
  );
  const importedTiming: VideoImportedTimingSnapshot = {
    TimelineFingerprint: timelineFingerprint,
    FilmDurationTicks: targetDurationTicks,
    ...(needsExactSecondsPreservation(spec.Film.DurationSeconds, targetDurationTicks)
      ? { FilmDurationSeconds: spec.Film.DurationSeconds }
      : {}),
    BeatSpansById: beatSpansById,
    LineStartTicksById: audioConverted.LineStartTicksById,
    ...(Object.keys(audioConverted.LineTimingById).length > 0
      ? { LineTimingById: audioConverted.LineTimingById }
      : {}),
    ...(Object.keys(audioConverted.CueTimestampsByTrackId).length > 0
      ? { CueTimestampsByTrackId: audioConverted.CueTimestampsByTrackId }
      : {}),
    ...(Object.keys(audioConverted.MusicBeatGridByTrackId).length > 0
      ? { MusicBeatGridByTrackId: audioConverted.MusicBeatGridByTrackId }
      : {}),
  };

  const videoPayload: VideoProductionSpec = {
    Status: spec.Status,
    Archetype: structuredClone(spec.Archetype),
    ...(spec.CompanyID !== undefined ? { CompanyID: spec.CompanyID } : {}),
    Brief: {
      OneSentence: spec.Film.OneSentence,
      Audience: spec.Film.Audience,
      Purpose: spec.Film.Purpose,
      TargetDurationTicks: targetDurationTicks,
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
    ImportedTiming: importedTiming,
    CaptionsMode: spec.Audio.Captions,
    ...(audioConverted.NarrationEnabled !== undefined ? { NarrationEnabled: audioConverted.NarrationEnabled } : {}),
    ...(audioConverted.NarrationSettings !== undefined
      ? { NarrationSettings: structuredClone(audioConverted.NarrationSettings) }
      : {}),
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

function collectOmittedExportKeySets(
  mediaSpec: VideoMediaProjectSpec,
  approvedAssets: ReadonlyArray<VideoAsset>,
  dataBindings: ReadonlyArray<VideoDataBinding>,
): OmittedExportKeySets {
  const includedAssetKeys = new Set(approvedAssets.map((a) => a.Key));
  const omittedSourceKeys = new Set<string>();
  for (const src of Object.values(mediaSpec.SourcesById)) {
    if (src && !isActiveRecord(src.DeletedAt)) {
      const logicalKey = src.AssetKey ?? src.SourceID;
      if (!includedAssetKeys.has(logicalKey)) {
        omittedSourceKeys.add(logicalKey);
      }
      if (!includedAssetKeys.has(src.SourceID)) {
        omittedSourceKeys.add(src.SourceID);
      }
    }
  }

  const includedDataBindingKeys = new Set(dataBindings.map((b) => b.Key));
  const omittedDataBindingKeys = new Set<string>();
  for (const binding of Object.values(mediaSpec.DataBindingsById)) {
    if (binding && !isActiveRecord(binding.DeletedAt)) {
      if (!includedDataBindingKeys.has(binding.Key)) {
        omittedDataBindingKeys.add(binding.Key);
      }
      if (!includedDataBindingKeys.has(binding.BindingID)) {
        omittedDataBindingKeys.add(binding.BindingID);
      }
    }
  }

  return {
    IncludedAssetKeys: includedAssetKeys,
    OmittedSourceKeys: omittedSourceKeys,
    IncludedDataBindingKeys: includedDataBindingKeys,
    OmittedDataBindingKeys: omittedDataBindingKeys,
  };
}

function reconstructVideoAssets(
  mediaSpec: VideoMediaProjectSpec,
  onDroppedField?: (path: string, reason: string) => void,
): { Assets: VideoGenerationSpec['Assets']; OmittedSourceKeys: Set<string>; IncludedAssetKeys: Set<string> } {
  const activeSources = sortByOptionalOrderKey(
    Object.values(mediaSpec.SourcesById).filter((s) => s && isActiveRecord(s.DeletedAt)),
    (s) => s.SourceID,
  );
  const genMap = mediaSpec.Video.AssetsMeta?.ApprovedGenerationByKey ?? {};
  const approved: VideoAsset[] = activeSources.map((src) => {
    const rawGen = genMap[src.SourceID] ?? (src.AssetKey ? genMap[src.AssetKey] : undefined);
    return {
      Key: src.AssetKey ?? src.SourceID,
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

  const includedAssetKeys = new Set(approved.map((a) => a.Key));
  const omittedSourceKeys = new Set<string>();
  for (const src of Object.values(mediaSpec.SourcesById)) {
    if (src && !isActiveRecord(src.DeletedAt)) {
      const logicalKey = src.AssetKey ?? src.SourceID;
      if (!includedAssetKeys.has(logicalKey)) omittedSourceKeys.add(logicalKey);
      if (!includedAssetKeys.has(src.SourceID)) omittedSourceKeys.add(src.SourceID);
    }
  }

  const rawRequired = (mediaSpec.Video.AssetsMeta?.Required ?? []) as VideoAssetRequirement[];
  const required = rawRequired.map((req, idx) => {
    const cloned = structuredClone(req);
    if (cloned.SatisfiedByAssetKey !== undefined && omittedSourceKeys.has(cloned.SatisfiedByAssetKey)) {
      onDroppedField?.(
        `Video.AssetsMeta.Required[${idx}].SatisfiedByAssetKey`,
        `Cleared SatisfiedByAssetKey "${cloned.SatisfiedByAssetKey}" because the referenced source was soft-deleted.`,
      );
      delete cloned.SatisfiedByAssetKey;
    }
    return cloned;
  });

  const rawGenerate = mediaSpec.Video.AssetsMeta?.Generate as VideoAssetGenerationRequest[] | undefined;
  const generate = rawGenerate?.map((genReq, idx) => {
    const cloned = structuredClone(genReq);
    if (Array.isArray(cloned.ReferenceKeys)) {
      cloned.ReferenceKeys = cloned.ReferenceKeys.filter((refKey, refIdx) => {
        if (omittedSourceKeys.has(refKey)) {
          onDroppedField?.(
            `Video.AssetsMeta.Generate[${idx}].ReferenceKeys[${refIdx}]`,
            `Omitted ReferenceKey "${refKey}" because the referenced source was soft-deleted.`,
          );
          return false;
        }
        return true;
      });
    }
    if (Array.isArray(cloned.Keyframes)) {
      cloned.Keyframes = cloned.Keyframes.filter((kf, kfIdx) => {
        if (kf && omittedSourceKeys.has(kf.AssetKey)) {
          onDroppedField?.(
            `Video.AssetsMeta.Generate[${idx}].Keyframes[${kfIdx}].AssetKey`,
            `Omitted Keyframe AssetKey "${kf.AssetKey}" because the referenced source was soft-deleted.`,
          );
          return false;
        }
        return true;
      });
    }
    return cloned;
  });

  const neverInvent = mediaSpec.Video.AssetsMeta?.NeverInvent ?? [];

  return {
    Assets: {
      Approved: approved,
      Required: required,
      ...(generate !== undefined ? { Generate: generate } : {}),
      NeverInvent: [...neverInvent],
    },
    OmittedSourceKeys: omittedSourceKeys,
    IncludedAssetKeys: includedAssetKeys,
  };
}

function reconstructVideoStyle(
  mediaSpec: VideoMediaProjectSpec,
  omittedSourceKeys: ReadonlySet<string>,
  onDroppedField?: (path: string, reason: string) => void,
): VideoStyleGuide {
  const style: VideoStyleGuide = mediaSpec.Video.Style
    ? (structuredClone(mediaSpec.Video.Style) as unknown as VideoStyleGuide)
    : BuildNeutralVideoStyleGuide();
  if (Array.isArray(style.Typography)) {
    style.Typography.forEach((typeSpec, idx) => {
      if (typeSpec?.FontAssetKey !== undefined && omittedSourceKeys.has(typeSpec.FontAssetKey)) {
        onDroppedField?.(
          `Video.Style.Typography[${idx}].FontAssetKey`,
          `Cleared FontAssetKey "${typeSpec.FontAssetKey}" because the referenced source was soft-deleted.`,
        );
        delete typeSpec.FontAssetKey;
      }
    });
  }
  return style;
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
  ticksPerSecond: number,
  includedLineKeys: ReadonlySet<string>,
  omittedKeys: OmittedExportKeySets,
  preservedTiming: VideoImportedTimingSnapshot | undefined,
  onDroppedField?: (path: string, reason: string) => void,
): VideoBeat[] {
  const knownLineKeys = new Set<string>();
  for (const meta of Object.values(mediaSpec.Video.LineMetaById)) {
    if (meta) {
      knownLineKeys.add(meta.LineID);
      if (meta.LineKey !== undefined) {
        knownLineKeys.add(meta.LineKey);
      }
    }
  }

  return timeline.Beats.map((entry) => {
    const beat = mediaSpec.Video.BeatsById[entry.BeatID];
    const preservedSpan = preservedTiming?.BeatSpansById[entry.BeatID];
    const startSeconds = preservedSpan
      ? (preservedSpan.StartSeconds ?? ticksToSeconds(preservedSpan.StartTicks, ticksPerSecond))
      : entry.StartSeconds;
    const endSeconds = preservedSpan
      ? (preservedSpan.EndSeconds ?? ticksToSeconds(preservedSpan.EndTicks, ticksPerSecond))
      : entry.EndSeconds;

    let narrationKey = beat?.NarrationKey;
    if (narrationKey !== undefined && knownLineKeys.has(narrationKey) && !includedLineKeys.has(narrationKey)) {
      onDroppedField?.(
        `Video.BeatsById.${entry.BeatID}.NarrationKey`,
        `Omitted NarrationKey "${narrationKey}" because the referenced narration line was omitted or soft-deleted.`,
      );
      narrationKey = undefined;
    }

    const dataRefs = (beat?.DataRefs ?? []).filter((dataKey, refIdx) => {
      if (omittedKeys.OmittedDataBindingKeys.has(dataKey)) {
        onDroppedField?.(
          `Video.BeatsById.${entry.BeatID}.DataRefs[${refIdx}]`,
          `Omitted DataRef "${dataKey}" because the referenced data binding was soft-deleted.`,
        );
        return false;
      }
      return true;
    });

    const assetRefs = (beat?.AssetRefs ?? []).filter((assetKey, refIdx) => {
      if (omittedKeys.OmittedSourceKeys.has(assetKey)) {
        onDroppedField?.(
          `Video.BeatsById.${entry.BeatID}.AssetRefs[${refIdx}]`,
          `Omitted AssetRef "${assetKey}" because the referenced source was soft-deleted.`,
        );
        return false;
      }
      return true;
    });

    return {
      Key: beat?.BeatKey ?? entry.BeatID,
      Label: entry.Label,
      StartSeconds: startSeconds,
      EndSeconds: endSeconds,
      EntryState: beat?.EntryState ?? '',
      ExitState: beat?.ExitState ?? '',
      Purpose: beat?.Purpose ?? '',
      OnScreenText: [...(beat?.OnScreenText ?? [])],
      DataRefs: dataRefs,
      AssetRefs: assetRefs,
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

function buildVideoMusicSpec(
  track: MediaAudioTrackSpec,
  ticksPerSecond: number,
  stripAssetKey: boolean = false,
  savedBeatGrid?: VideoImportedBeatGrid,
): VideoMusicSpec {
  const beatGrid =
    track.BeatGridTicks !== undefined
      ? savedBeatGrid && savedBeatGrid.InputFingerprint === ComputeBeatGridFingerprint(track.BeatGridTicks)
        ? [...savedBeatGrid.BeatGridSeconds]
        : track.BeatGridTicks.map((t) => ticksToSeconds(t, ticksPerSecond))
      : undefined;
  return {
    ...(!stripAssetKey && track.AssetKey !== undefined ? { AssetKey: track.AssetKey } : {}),
    ...(track.SynthesizedMusic !== undefined
      ? {
          Synthesized: {
            Mood: track.SynthesizedMusic.Mood as SynthesizedMusicMood,
            Bpm: track.SynthesizedMusic.Bpm,
            ...(track.SynthesizedMusic.Key !== undefined ? { Key: track.SynthesizedMusic.Key } : {}),
          },
        }
      : {}),
    ...(beatGrid !== undefined ? { BeatGrid: beatGrid } : {}),
    ...(track.GainDb !== undefined ? { GainDb: track.GainDb } : {}),
  };
}

function mapTrackToAudioCue(
  mediaSpec: VideoMediaProjectSpec,
  track: MediaAudioTrackSpec,
  startSeconds: number,
  ticksPerSecond: number,
  stripAssetKey: boolean = false,
  savedCue?: VideoImportedCueTimestamp,
): AudioCue {
  const cueKey =
    track.Label ??
    (track.TrackID.startsWith(CUE_TRACK_PREFIX) ? track.TrackID.slice(CUE_TRACK_PREFIX.length) : track.TrackID);
  const resolvedBeatKey =
    track.BeatID !== undefined
      ? (mediaSpec.Video.BeatsById[track.BeatID]?.BeatKey ?? track.BeatID)
      : undefined;
  const durationSeconds =
    track.DurationTicks !== undefined
      ? savedCue?.DurationSeconds !== undefined && savedCue.DurationTicks === track.DurationTicks
        ? savedCue.DurationSeconds
        : ticksToSeconds(track.DurationTicks, ticksPerSecond)
      : undefined;
  return {
    Key: cueKey,
    TimestampSeconds: startSeconds,
    Kind: track.CueKind ?? 'Sfx',
    ...(!stripAssetKey && track.AssetKey !== undefined ? { AssetKey: track.AssetKey } : {}),
    ...(track.SynthKind !== undefined ? { Synth: track.SynthKind as AudioSynthKind } : {}),
    ...(durationSeconds !== undefined ? { DurationSeconds: durationSeconds } : {}),
    ...(track.GainDb !== undefined ? { GainDb: track.GainDb } : {}),
    ...(resolvedBeatKey !== undefined ? { BeatKey: resolvedBeatKey } : {}),
    ...(track.Notes !== undefined ? { Notes: track.Notes } : {}),
  };
}

function reconstructMusicAndCues(
  mediaSpec: VideoMediaProjectSpec,
  timeline: MediaMasterTimeline,
  ticksPerSecond: number,
  omittedSourceKeys: ReadonlySet<string>,
  preservedTiming: VideoImportedTimingSnapshot | undefined,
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

    const hasDeletedAssetKey = track.AssetKey !== undefined && omittedSourceKeys.has(track.AssetKey);

    if (!track.CueKind) {
      if (track.Kind === 'music') {
        const effectiveAssetKey = hasDeletedAssetKey ? undefined : track.AssetKey;
        const hasMusicSource =
          (typeof effectiveAssetKey === 'string' && effectiveAssetKey.trim().length > 0) ||
          track.SynthesizedMusic !== undefined;
        if (!hasMusicSource) {
          onDroppedField?.(
            `Video.AudioTracksById.${track.TrackID}`,
            hasDeletedAssetKey
              ? `Omitted music track because referenced AssetKey "${track.AssetKey}" was soft-deleted and no SynthesizedMusic fallback exists.`
              : 'VideoGenerationSpec 1.0 Audio.Music requires AssetKey or SynthesizedMusic; unrepresentable music track omitted.',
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
        if (hasDeletedAssetKey) {
          onDroppedField?.(
            `Video.AudioTracksById.${track.TrackID}.AssetKey`,
            `Cleared music AssetKey "${track.AssetKey}" because the referenced source was soft-deleted; falling back to SynthesizedMusic.`,
          );
        }
        const savedBeatGrid = mediaSpec.Video.ImportedTiming?.MusicBeatGridByTrackId?.[track.TrackID];
        music = buildVideoMusicSpec(track, ticksPerSecond, hasDeletedAssetKey, savedBeatGrid);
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

    const effectiveCueKind = track.CueKind ?? 'Sfx';
    if (hasDeletedAssetKey) {
      if (effectiveCueKind === 'Sfx' && track.SynthKind === undefined) {
        onDroppedField?.(
          `Video.AudioTracksById.${track.TrackID}`,
          `Omitted Sfx cue because referenced AssetKey "${track.AssetKey}" was soft-deleted and no Synth fallback exists.`,
        );
        continue;
      }
      onDroppedField?.(
        `Video.AudioTracksById.${track.TrackID}.AssetKey`,
        `Cleared cue AssetKey "${track.AssetKey}" because the referenced source was soft-deleted.`,
      );
    }

    const savedCue = preservedTiming?.CueTimestampsByTrackId?.[track.TrackID];
    const savedCueDuration = mediaSpec.Video.ImportedTiming?.CueTimestampsByTrackId?.[track.TrackID];
    const cueStartSeconds =
      savedCue &&
      savedCue.TimestampSeconds !== undefined &&
      savedCue.InputFingerprint === ComputeCueTimingFingerprint(track)
        ? savedCue.TimestampSeconds
        : derivedTrack.StartSeconds;

    cues.push(
      mapTrackToAudioCue(mediaSpec, track, cueStartSeconds, ticksPerSecond, hasDeletedAssetKey, savedCueDuration),
    );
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
  omittedSourceKeys: ReadonlySet<string>,
  preservedTiming: VideoImportedTimingSnapshot | undefined,
  onDroppedField?: (path: string, reason: string) => void,
): VideoAudioSpec {
  const activeLineMetas = collectActiveNarrationLines(mediaSpec, timeline, onDroppedField);
  const speaker = selectPrimaryNarratorSpeaker(mediaSpec, activeLineMetas, onDroppedField);

  const ns = mediaSpec.Video.NarrationSettings;
  let narration: VideoNarrationSpec | undefined;
  if (speaker || activeLineMetas.length > 0 || ns !== undefined) {
    const script: NarrationLine[] = activeLineMetas.map((meta) => {
      const preservedStartTicks = preservedTiming?.LineStartTicksById[meta.LineID];
      const preservedLineTiming = preservedTiming?.LineTimingById?.[meta.LineID];
      let startSeconds: number | undefined;
      if (preservedTiming !== undefined) {
        startSeconds =
          preservedStartTicks !== undefined
            ? (preservedLineTiming?.StartSeconds ?? ticksToSeconds(preservedStartTicks, ticksPerSecond))
            : undefined;
      } else {
        const hasExplicitStart = meta.OffsetInBeatTicks !== undefined || meta.StartTicks !== undefined;
        const derivedLine = timeline.LinesById[meta.LineID];
        startSeconds = hasExplicitStart
          ? derivedLine
            ? derivedLine.StartSeconds
            : meta.StartTicks !== undefined
              ? ticksToSeconds(meta.StartTicks, ticksPerSecond)
              : undefined
          : undefined;
      }
      const durationSeconds =
        meta.DurationTicks !== undefined
          ? (preservedLineTiming?.DurationSeconds ?? ticksToSeconds(meta.DurationTicks, ticksPerSecond))
          : undefined;
      const pauseBeforeSeconds =
        meta.PauseBeforeTicks !== undefined
          ? (preservedLineTiming?.PauseBeforeSeconds ?? ticksToSeconds(meta.PauseBeforeTicks, ticksPerSecond))
          : undefined;
      const pauseAfterSeconds =
        meta.PauseAfterTicks !== undefined
          ? (preservedLineTiming?.PauseAfterSeconds ?? ticksToSeconds(meta.PauseAfterTicks, ticksPerSecond))
          : undefined;
      const resolvedBeatKey = mediaSpec.Video.BeatsById[meta.BeatID]?.BeatKey ?? meta.BeatID;
      return {
        Key: meta.LineKey ?? meta.LineID,
        BeatKey: resolvedBeatKey,
        Text: mediaSpec.Video.NarrationLinesById[meta.LineID] ?? '',
        ...(meta.AudioFileID !== undefined ? { AudioFileID: meta.AudioFileID } : {}),
        ...(meta.StagedPath !== undefined ? { StagedPath: meta.StagedPath } : {}),
        ...(startSeconds !== undefined ? { StartSeconds: startSeconds } : {}),
        ...(durationSeconds !== undefined ? { DurationSeconds: durationSeconds } : {}),
        ...(meta.SpokenText !== undefined ? { SpokenText: meta.SpokenText } : {}),
        ...(pauseBeforeSeconds !== undefined ? { PauseBeforeSeconds: pauseBeforeSeconds } : {}),
        ...(pauseAfterSeconds !== undefined ? { PauseAfterSeconds: pauseAfterSeconds } : {}),
      };
    });

    const modelId = ns?.TTSModelID ?? speaker?.TTSModelID;
    const modelName = ns?.TTSModelName ?? speaker?.TTSModelName;
    const vendorId = ns?.TTSVendorID ?? speaker?.TTSVendorID;
    const vendorName = ns?.TTSVendorName ?? speaker?.TTSVendorName;
    const voiceId = ns?.VoiceID ?? speaker?.VoiceID ?? '';
    const voiceName = ns?.VoiceName ?? speaker?.VoiceName;
    const provider = ns?.TTSVendorName ?? speaker?.Provider ?? '';
    const speed = ns?.Speed ?? speaker?.SpeakingRate;
    const stability = ns?.Stability ?? speaker?.Stability;
    const similarityBoost = ns?.SimilarityBoost ?? speaker?.SimilarityBoost;
    const style = ns?.Style ?? speaker?.Style;
    const useSpeakerBoost = ns?.UseSpeakerBoost ?? speaker?.UseSpeakerBoost;
    const instructions = ns?.Instructions ?? speaker?.Instructions;

    narration = {
      ...(mediaSpec.Video.NarrationEnabled !== undefined ? { Enabled: mediaSpec.Video.NarrationEnabled } : {}),
      ...(ns?.InheritFromBrandKit !== undefined ? { InheritFromBrandKit: ns.InheritFromBrandKit } : {}),
      ...(modelId !== undefined ? { ModelID: modelId } : {}),
      ...(modelName !== undefined ? { ModelName: modelName } : {}),
      ...(vendorId !== undefined ? { VendorID: vendorId } : {}),
      ...(vendorName !== undefined ? { VendorName: vendorName } : {}),
      VoiceID: voiceId,
      ...(voiceName !== undefined ? { VoiceName: voiceName } : {}),
      Provider: provider,
      ...(speed !== undefined ? { Speed: speed } : {}),
      ...(stability !== undefined ? { Stability: stability } : {}),
      ...(similarityBoost !== undefined ? { SimilarityBoost: similarityBoost } : {}),
      ...(style !== undefined ? { Style: style } : {}),
      ...(useSpeakerBoost !== undefined ? { UseSpeakerBoost: useSpeakerBoost } : {}),
      ...(instructions !== undefined ? { Instructions: instructions } : {}),
      Script: script,
    };
  }

  const { Music: music, Cues: cues } = reconstructMusicAndCues(
    mediaSpec,
    timeline,
    ticksPerSecond,
    omittedSourceKeys,
    preservedTiming,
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
  const exportedBeatIds = new Set<string>();
  for (const entry of timeline.Beats) {
    const beat = mediaSpec.Video.BeatsById[entry.BeatID];
    if (!beat) {
      continue;
    }
    const exportedKey = beat.BeatKey ?? beat.BeatID;
    const { Id: reimportBeatId } = allocateUniqueRecordId(exportedKey, exportedBeatIds, 'beat');
    if (beat.SlotModuleID !== undefined || beat.SlotValues !== undefined || beat.Notes !== undefined) {
      beatSlotsByKey[reimportBeatId] = {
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
  for (const [id, src] of Object.entries(mediaSpec.SourcesById)) {
    if (src && !isActiveRecord(src.DeletedAt)) {
      onDroppedField(`SourcesById.${id}`, 'Soft-deleted source tombstones are omitted from VideoGenerationSpec 1.0.');
    }
  }
  for (const [id, binding] of Object.entries(mediaSpec.DataBindingsById)) {
    if (binding && !isActiveRecord(binding.DeletedAt)) {
      onDroppedField(
        `DataBindingsById.${id}`,
        'Soft-deleted data-binding tombstones are omitted from VideoGenerationSpec 1.0.',
      );
    }
  }
  for (const [id, rendition] of Object.entries(mediaSpec.RenditionsById ?? {})) {
    if (rendition && !isActiveRecord(rendition.DeletedAt)) {
      onDroppedField(
        `RenditionsById.${id}`,
        'Soft-deleted rendition tombstones are omitted from VideoGenerationSpec 1.0.',
      );
    }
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
 * Reconstructs a `VideoGenerationSpec` 1.0 document from a `VideoMediaProjectSpec`, preserving
 * exact imported timing while timeline inputs remain unchanged and recomputing beat, narration,
 * and beat-bound audio cue timestamps from {@link ComputeMediaMasterTimeline} after any real
 * timeline edit. Preserves Media-only fields (`BrandKitVersionID`, `SlottedModulesById`,
 * per-beat `SlotModuleID`/`SlotValues`/`Notes`, `BrandConstraints`, and `RenditionsById`) inside
 * `MediaExtensions`. Soft-deleted tombstones, dangling references to omitted records, and
 * unrepresentable secondary speakers/tracks are omitted and optionally reported via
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
  const preservedTiming = ResolveActiveImportedTiming(mediaSpec, ticksPerSecond);
  reportDroppedTombstones(mediaSpec, options?.OnDroppedField);

  const video = mediaSpec.Video;
  const { Assets: assets } = reconstructVideoAssets(mediaSpec, options?.OnDroppedField);
  const dataBindings = reconstructDataBindings(mediaSpec);
  const omittedKeys = collectOmittedExportKeySets(mediaSpec, assets.Approved, dataBindings);
  const style = reconstructVideoStyle(mediaSpec, omittedKeys.OmittedSourceKeys, options?.OnDroppedField);
  const review: VideoReviewRecord = video.Review
    ? (structuredClone(video.Review) as unknown as VideoReviewRecord)
    : { Gates: [], Rounds: [] };
  const targetDurationSeconds = ticksToSeconds(video.Brief.TargetDurationTicks, ticksPerSecond);
  const effectiveDurationSeconds =
    preservedTiming !== undefined
      ? (preservedTiming.FilmDurationSeconds ?? ticksToSeconds(preservedTiming.FilmDurationTicks, ticksPerSecond))
      : timeline.Beats.length > 0
        ? timeline.TotalDurationSeconds
        : targetDurationSeconds;
  const mediaExtensions = buildVideoMediaExtensions(mediaSpec, timeline);
  const audio = reconstructVideoAudio(
    mediaSpec,
    timeline,
    ticksPerSecond,
    omittedKeys.OmittedSourceKeys,
    preservedTiming,
    options?.OnDroppedField,
  );
  const includedLineKeys = new Set((audio.Narration?.Script ?? []).map((line) => line.Key));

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
    Assets: assets,
    Style: style,
    Beats: reconstructVideoBeats(
      mediaSpec,
      timeline,
      ticksPerSecond,
      includedLineKeys,
      omittedKeys,
      preservedTiming,
      options?.OnDroppedField,
    ),
    ...(video.StateList !== undefined ? { StateList: [...video.StateList] } : {}),
    DataBindings: dataBindings,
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

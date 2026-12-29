import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  EventEmitter,
  Input,
  OnDestroy,
  OnInit,
  Output,
  ViewChild,
  inject,
} from '@angular/core';
import { CompositeKey, LogError, RunView } from '@memberjunction/core';
import {
  BrandKitEngine,
  MJArtifactVersionEntity,
  MJBrandKitEntity,
  MJConversationEntity,
} from '@memberjunction/core-entities';
import {
  BuildCanonicalMediaSuggestionRecord,
  CompareOrderKeys,
  ComputeMediaMasterTimeline,
  ExtractAnchoredCommentMentions,
  GenerateOrderKeyBetween,
  MEDIA_TICKS_PER_SECOND,
  NormalizeMediaSuggestion,
  ParseSuggestionsFromConfiguration,
  RecomputeTimelineAnchorSeconds,
  ResolveMediaBrandKitPolicy,
  SortByOrderKey,
  ValidateMediaImageRegionAnchor,
  ValidateMediaTimelineRangeAnchor,
  type AudioMediaProjectSpec,
  type ImageAspectRatio,
  type ImageEditMode,
  type ImageIterationSpec,
  type ImageMediaProjectSpec,
  type ImageOutputFormat,
  type ImageRegionAnnotation,
  type ImageStylePreset,
  type ImageVariantSpec,
  type MediaBeatSlotDefinition,
  type MediaBeatSlotValue,
  type MediaBeatSpec,
  type MediaBrandKitCandidate,
  type MediaBrandKitPolicyResult,
  type MediaImageRegionAnchor,
  type MediaMasterTimeline,
  type MediaNarrationLineMeta,
  type MediaProjectSpec,
  type MediaSlottedBeatModuleSpec,
  type MediaSourceRef,
  type MediaSpeakerSpec,
  type MediaTimelineRangeAnchor,
  type MediaVideoFormat,
  type NormalizedMediaSuggestion,
  type VideoMediaProjectSpec,
} from '@memberjunction/artifacts-core';
import { EscapeSQLString, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import {
  MJStorageMediaPlayerComponent,
  MintMediaAccessUrl,
  type MediaTrack,
  type MediaTranscriptCue,
} from '@memberjunction/ng-media-player';
import {
  ValidateSlottedBeatModule,
  type VideoGenerationSpec,
  type VideoProductionManifest,
} from '@memberjunction/video-studio-core';
import {
  type ArtifactNavigationAnchor,
  type ArtifactSelectionAnchor,
  type ArtifactViewerViewMode,
} from '../../base-artifact-viewer.component';
import { type UniversalEmbedSelectionEvent } from '../../universal-embed-picker/universal-embed-picker.component';
import { DocumentCollaborationService } from '../../../services/document-collaboration.service';
import {
  ReadArtifactVersionConfigurationSafe,
  UpsertArtifactSuggestionInVersionConfiguration,
} from '../../../utils/artifact-suggestion-normalizer.util';
import { type VideoBeatStripItem } from '../video-production/video-beat-strip.component';
import {
  GetVideoStatusBadgeVariant,
  type VideoBadgeVariant,
} from '../video-production/video-status-badge';
import { type MediaPublishConfirmEvent } from './media-publish-modal.component';
import { MediaStudioPublishService } from './media-studio-publish.service';
import {
  BuildMediaPublishMetadata,
  BuildTranscriptCuesFromMediaSpec,
  ExtractMediaSidecarFileIds,
  FindPrimaryAudioRendition,
  FormatImageRegionAnchorLabel,
  FormatTicksAsTimecode,
  FormatTimelineAnchorLabel,
  GetActiveImageIterations,
  GetActiveImageVariants,
  GetActiveOrderedBeats,
  GetMediaKindIcon,
  GetMediaKindLabel,
  IsMediaRecordActive,
  ParseMediaStudioSpec,
  SerializeMediaStudioSpec,
  type MediaImageVariantCard,
  type MediaStudioCommentThread,
  type MediaStudioGenerationRequestEvent,
  type MediaStudioOpenInStudioEvent,
  type MediaStudioPublishMetadata,
  type MediaStudioPublishResult,
  type MediaStudioPublishTargetKind,
} from './media-studio.types';

const DEFAULT_COMMENT_RANGE_TICKS = 3_000; // Default 3-second highlight span for newly anchored TimelineRange comments
const MAX_COMMENT_THREADS_FETCH = 100; // Upper bound on anchored comment conversations loaded for one artifact

/**
 * Unified reusable L2 `<mj-media-studio>` workspace supporting all three Media artifact modalities:
 * - **Image Production**: multi-variant gallery, hero preview, side-by-side compare, Creative Brief &
 *   Prompt/Edit composer (Generate/Variation/Inpaint/Restyle + lineage history), normalized `[0..1]`
 *   region-pinned `@Agent` comments (`ImageRegion`), Suggesting View prompt diff banner, Brand Kit picker,
 *   and 1-click Publish Image modal.
 * - **Video Production**: integrated `<mj-storage-media-player>` with WebVTT captions & transcript,
 *   format switcher, beat strip + typed zero-LLM slot inspector (`SlotSchema`/`SlotValues`),
 *   timecode-anchored `@Agent` comments (`TimelineRange`), Brand Kit badge/picker, source picker,
 *   1-click Publish Video / Audio Cut modal, and `'Open in Video Studio'` host callback.
 * - **Audio Production**: waveform `<mj-storage-media-player>` (`peaks.json` + chapters + synced WebVTT
 *   transcript), narration script & speaker editor, timecode-anchored `@Agent` comments (`TimelineRange`),
 *   Brand Kit style/voice badge, and 1-click Publish Audio Cut modal.
 *
 * Strictly Router-free and Explorer-free (L2/L3 generic boundary); host surfaces listen to outputs.
 */
@Component({
  standalone: false,
  selector: 'mj-media-studio',
  templateUrl: './media-studio.component.html',
  styleUrls: ['./media-studio.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MediaStudioComponent extends BaseAngularComponent implements OnInit, OnDestroy {
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly publishService = inject(MediaStudioPublishService);
  private readonly collabService = inject(DocumentCollaborationService, { optional: true });

  private initialized = false;
  private destroyed = false;
  private assetMintSeq = 0;

  private _artifactVersion: MJArtifactVersionEntity | null = null;
  private _artifactTypeName: string | null = null;
  private _readonly = false;
  private _brandKitName: string | null = null;
  private _navigationAnchor: ArtifactNavigationAnchor | null = null;
  private _viewMode: ArtifactViewerViewMode = 'edit';
  private _activeBrandKitsOverride: MediaBrandKitCandidate[] | null = null;

  @ViewChild('storagePlayer') public StoragePlayer?: MJStorageMediaPlayerComponent;

  @Input() ShowOpenInStudioButton = true;
  @Input() EnvironmentID = '';

  @Input()
  public get ArtifactVersion(): MJArtifactVersionEntity | null {
    return this._artifactVersion;
  }
  public set ArtifactVersion(value: MJArtifactVersionEntity | null) {
    if (value !== this._artifactVersion) {
      this._artifactVersion = value;
      if (this.initialized) {
        this.loadFromArtifactVersion();
      }
    }
  }

  @Input()
  public get ArtifactTypeName(): string | null {
    return this._artifactTypeName;
  }
  public set ArtifactTypeName(value: string | null) {
    this._artifactTypeName = value;
    this.cdr.markForCheck();
  }

  @Input()
  public get Readonly(): boolean {
    return this._readonly;
  }
  public set Readonly(value: boolean) {
    this._readonly = Boolean(value);
    this.cdr.markForCheck();
  }

  @Input()
  public get BrandKitName(): string | null {
    return this._brandKitName;
  }
  public set BrandKitName(value: string | null) {
    this._brandKitName = value;
    this.cdr.markForCheck();
  }

  @Input()
  public get NavigationAnchor(): ArtifactNavigationAnchor | null {
    return this._navigationAnchor;
  }
  public set NavigationAnchor(value: ArtifactNavigationAnchor | null) {
    this._navigationAnchor = value;
    if (this.initialized && value) {
      this.applyNavigationAnchor(value);
    }
  }

  @Input()
  public get ViewMode(): ArtifactViewerViewMode {
    return this._viewMode;
  }
  public set ViewMode(value: ArtifactViewerViewMode) {
    this._viewMode = value;
    this.IsSuggestingMode = value === 'suggest';
    this.cdr.markForCheck();
  }

  /** Optional host/test Brand Kit candidates overriding `BrandKitEngine` lookup. */
  @Input()
  public get ActiveBrandKitsOverride(): MediaBrandKitCandidate[] | null {
    return this._activeBrandKitsOverride;
  }
  public set ActiveBrandKitsOverride(value: MediaBrandKitCandidate[] | null) {
    this._activeBrandKitsOverride = value;
    if (this.initialized) {
      this.evaluateBrandKitPolicy();
      this.cdr.markForCheck();
    }
  }

  @Output() ContentCommitted = new EventEmitter<string>();
  @Output() OpenInVideoStudio = new EventEmitter<MediaStudioOpenInStudioEvent>();
  @Output() Published = new EventEmitter<MediaStudioPublishResult>();
  @Output() SelectionChanged = new EventEmitter<ArtifactSelectionAnchor>();
  @Output() GenerationRequested = new EventEmitter<MediaStudioGenerationRequestEvent>();
  @Output() OpenEntityRecord = new EventEmitter<{ entityName: string; compositeKey: CompositeKey }>();

  // Core parsed state
  public Spec: MediaProjectSpec | null = null;
  public LegacyVideoSpec: VideoGenerationSpec | null = null;
  public IsLegacyVideoFormat = false;
  public MasterTimeline: MediaMasterTimeline | null = null;
  public TimelineTranscriptCues: MediaTranscriptCue[] = [];
  public SidecarFileIds: { PosterFileID: string | null; CaptionsFileID: string | null; PeaksFileID: string | null } = {
    PosterFileID: null,
    CaptionsFileID: null,
    PeaksFileID: null,
  };

  // Shared Studio Chrome state
  public IsSuggestingMode = false;
  public Suggestions: NormalizedMediaSuggestion[] = [];
  public ActiveBrandKits: MediaBrandKitCandidate[] = [];
  public BrandKitPolicy: MediaBrandKitPolicyResult | null = null;
  public ShowBrandKitPickerModal = false;
  public BrandKitPickerReason: string | null = null;
  public ShowPublishModal = false;
  public PublishMetadata: MediaStudioPublishMetadata | null = null;
  public IsPublishing = false;
  public PublishError: string | null = null;
  public LastPublishBanner: string | null = null;
  public ShowSourcePicker = false;
  public StatusNotice: string | null = null;
  public CurrentPlayheadMs = 0;

  // Image Production state
  public ImageVariantCards: MediaImageVariantCard[] = [];
  public ImageIterations: ImageIterationSpec[] = [];
  public SelectedVariantID: string | null = null;
  public CompareVariantID: string | null = null;
  public IsCompareMode = false;
  public IsPinCommentMode = false;
  public SelectedAnnotationID: string | null = null;
  public PendingRegionPin: { X: number; Y: number } | null = null;
  public PromptEditMode: ImageEditMode = 'generate';
  public DraftPrompt = '';
  public DraftNegativePrompt = '';
  private pendingGenerationAfterBrandKitPick = false;

  public readonly ImageStylePresets: readonly ImageStylePreset[] = [
    'photorealistic',
    'editorial',
    'illustration',
    'isometric',
    'product-hero',
    'diagram-visual',
    'custom',
  ];
  public readonly ImageAspectRatios: readonly ImageAspectRatio[] = [
    '16:9',
    '1:1',
    '4:5',
    '9:16',
    '3:2',
    '21:9',
  ];
  public readonly ImageOutputFormats: readonly ImageOutputFormat[] = ['png', 'webp', 'svg'];
  public readonly ImageEditModes: readonly { Id: ImageEditMode; Label: string; Icon: string }[] = [
    { Id: 'generate', Label: 'Generate', Icon: 'fa-solid fa-wand-magic-sparkles' },
    { Id: 'variation', Label: 'Variation', Icon: 'fa-solid fa-clone' },
    { Id: 'inpaint', Label: 'Inpaint', Icon: 'fa-solid fa-paintbrush' },
    { Id: 'restyle', Label: 'Restyle', Icon: 'fa-solid fa-palette' },
  ];

  // Video Production state
  public AvailableVideoFormats: MediaVideoFormat[] = [];
  public SelectedVideoFormat: MediaVideoFormat = '16:9';
  public BeatStripItems: VideoBeatStripItem[] = [];
  public SelectedBeatID: string | null = null;
  public SlotValidationErrors: string[] = [];
  public InlineVideoTracks: MediaTrack[] = [];

  // Audio Production state
  public AudioFileID: string | null = null;
  public NewSpeakerName = '';
  public NewSpeakerVoiceID = '';
  public NewLineText = '';
  public NewLineSpeakerID = '';

  // Collaborative comments state (ImageRegion & TimelineRange)
  public CommentThreads: MediaStudioCommentThread[] = [];
  public DraftCommentBody = '';
  public DraftCommentLabel = '';
  public CommentError: string | null = null;
  public HighlightedThreadID: string | null = null;

  private mintedUrlsByFileId = new UUIDMap<string>();
  private pendingHighlightConversationId: string | null = null;

  ngOnInit(): void {
    this.initialized = true;
    this.IsSuggestingMode = this._viewMode === 'suggest';
    if (this._activeBrandKitsOverride) {
      this.ActiveBrandKits = [...this._activeBrandKitsOverride];
    }
    this.loadFromArtifactVersion();
    if (this._navigationAnchor) {
      this.applyNavigationAnchor(this._navigationAnchor);
    }
    this.cdr.markForCheck();
    if (!this._activeBrandKitsOverride) {
      void this.loadActiveBrandKits();
    }
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.assetMintSeq++;
  }

  // ---------------------------------------------------------------------------
  // Derived getters for template bindings
  // ---------------------------------------------------------------------------

  public get MediaKind(): MediaProjectSpec['MediaKind'] | null {
    return this.Spec?.MediaKind ?? null;
  }

  public get ImageSpec(): ImageMediaProjectSpec | null {
    return this.Spec?.MediaKind === 'image' ? this.Spec : null;
  }

  public get VideoSpec(): VideoMediaProjectSpec | null {
    return this.Spec?.MediaKind === 'video' ? this.Spec : null;
  }

  public get AudioSpec(): AudioMediaProjectSpec | null {
    return this.Spec?.MediaKind === 'audio' ? this.Spec : null;
  }

  public get KindLabel(): string {
    return this.Spec ? GetMediaKindLabel(this.Spec.MediaKind) : 'Media Studio';
  }

  public get KindIcon(): string {
    return this.Spec ? GetMediaKindIcon(this.Spec.MediaKind) : 'fa-solid fa-photo-film';
  }

  public get PromptEditModeLabel(): string {
    return (
      this.ImageEditModes.find((m) => m.Id === this.PromptEditMode)?.Label ?? 'Generate'
    );
  }

  public get StatusText(): string {
    if (!this.Spec) {
      return '';
    }
    if (this.Spec.MediaKind === 'video') {
      return this.Spec.Video.Status || 'Draft';
    }
    if (this.Spec.MediaKind === 'image') {
      const variants = GetActiveImageVariants(this.Spec);
      if (variants.some((v) => v.IsPublished)) {
        return 'Published';
      }
      return variants.length > 0 ? 'Ready' : 'Briefing';
    }
    return this.AudioFileID ? 'Ready' : 'Draft';
  }

  public get StatusVariant(): VideoBadgeVariant {
    return GetVideoStatusBadgeVariant(this.StatusText);
  }

  public get PendingSuggestions(): NormalizedMediaSuggestion[] {
    return this.Suggestions.filter((s) => s.Status === 'Pending');
  }

  public get ActiveSources(): MediaSourceRef[] {
    if (!this.Spec) {
      return [];
    }
    return Object.values(this.Spec.SourcesById ?? {}).filter(
      (s) => s && IsMediaRecordActive(s.DeletedAt),
    );
  }

  public get BrandKitBadgeLabel(): string {
    if (this._brandKitName?.trim()) {
      return this._brandKitName.trim();
    }
    const policy = this.BrandKitPolicy;
    if (!policy) {
      return 'Brand Kit';
    }
    if (policy.Mode === 'pinned' || policy.Mode === 'auto-applied') {
      return policy.BrandKit.BrandKit.Name || 'Brand Kit';
    }
    if (policy.Mode === 'selection-required') {
      return `Choose Brand Kit (${policy.Candidates.length})`;
    }
    return 'Neutral Editorial (WCAG AA)';
  }

  public get BrandKitSelectionNotice(): string | null {
    return this.BrandKitPolicy?.Mode === 'selection-required' ? this.BrandKitPolicy.Notice : null;
  }

  public get BrandKitFallbackNotice(): string | null {
    return this.BrandKitPolicy?.Mode === 'neutral-fallback' ? this.BrandKitPolicy.Notice : null;
  }

  public get BrandKitVoiceTone(): string | null {
    if (this.AudioSpec?.Audio.Brief.BrandConstraints?.VoiceTone) {
      return this.AudioSpec.Audio.Brief.BrandConstraints.VoiceTone;
    }
    if (this.VideoSpec?.Video.Brief.BrandConstraints?.VoiceTone) {
      return this.VideoSpec.Video.Brief.BrandConstraints.VoiceTone;
    }
    return null;
  }

  public get SelectedVariantCard(): MediaImageVariantCard | null {
    if (!this.SelectedVariantID) {
      return this.ImageVariantCards[0] ?? null;
    }
    return (
      this.ImageVariantCards.find((c) => c.Variant.VariantID === this.SelectedVariantID) ??
      this.ImageVariantCards[0] ??
      null
    );
  }

  public get CompareVariantCard(): MediaImageVariantCard | null {
    if (!this.CompareVariantID) {
      return this.ImageVariantCards.find((c) => c.Variant.VariantID !== this.SelectedVariantID) ?? null;
    }
    return (
      this.ImageVariantCards.find((c) => c.Variant.VariantID === this.CompareVariantID) ?? null
    );
  }

  public get ActiveVariantAnnotations(): ImageRegionAnnotation[] {
    const imgSpec = this.ImageSpec;
    const activeId = this.SelectedVariantCard?.Variant.VariantID;
    if (!imgSpec || !activeId) {
      return [];
    }
    return Object.values(imgSpec.Image.RegionAnnotations ?? {}).filter(
      (a) => a && IsMediaRecordActive(a.DeletedAt) && a.VariantID === activeId,
    );
  }

  public get SelectedVideoFileID(): string | null {
    const manifest = this.VideoSpec?.Video.OutputManifest as Partial<VideoProductionManifest> | undefined;
    const rendered = manifest?.Videos?.[this.SelectedVideoFormat];
    if (rendered?.FileID && !rendered.FileID.startsWith('inline:')) {
      return rendered.FileID;
    }
    return null;
  }

  public get SelectedBeat(): MediaBeatSpec | null {
    if (!this.Spec || this.Spec.MediaKind === 'image') {
      return null;
    }
    const beatsMap = this.Spec.MediaKind === 'video' ? this.Spec.Video.BeatsById : this.Spec.Audio.BeatsById;
    if (this.SelectedBeatID && beatsMap[this.SelectedBeatID] && IsMediaRecordActive(beatsMap[this.SelectedBeatID].DeletedAt)) {
      return beatsMap[this.SelectedBeatID];
    }
    const ordered = GetActiveOrderedBeats(this.Spec);
    return ordered[0] ?? null;
  }

  public get SelectedBeatSlotModule(): MediaSlottedBeatModuleSpec | null {
    const vSpec = this.VideoSpec;
    const beat = this.SelectedBeat;
    if (!vSpec || !beat || !vSpec.Video.SlottedModulesById) {
      return null;
    }
    if (beat.SlotModuleID && vSpec.Video.SlottedModulesById[beat.SlotModuleID]) {
      return vSpec.Video.SlottedModulesById[beat.SlotModuleID];
    }
    return (
      Object.values(vSpec.Video.SlottedModulesById).find(
        (m) => m.BeatKey === beat.BeatID || (beat.BeatKey && m.BeatKey === beat.BeatKey),
      ) ?? null
    );
  }

  public get AudioSpeakers(): MediaSpeakerSpec[] {
    if (!this.AudioSpec) {
      return [];
    }
    return Object.values(this.AudioSpec.Audio.SpeakersById ?? {}).filter(
      (s) => s && IsMediaRecordActive(s.DeletedAt),
    );
  }

  public get AudioOrderedBeats(): MediaBeatSpec[] {
    return this.AudioSpec ? GetActiveOrderedBeats(this.AudioSpec) : [];
  }

  public get ExcludeEmbedArtifactIds(): ReadonlySet<string> {
    const set = new Set<string>();
    const id = this._artifactVersion?.ArtifactID?.trim().toLowerCase();
    if (id) {
      set.add(id);
    }
    return set;
  }

  public GetAudioLinesForBeat(beatId: string): Array<{ Meta: MediaNarrationLineMeta; Text: string; Timecode: string }> {
    const aSpec = this.AudioSpec;
    if (!aSpec) {
      return [];
    }
    const lines = SortByOrderKey(
      Object.values(aSpec.Audio.LineMetaById ?? {}).filter(
        (m) => m && IsMediaRecordActive(m.DeletedAt) && m.BeatID === beatId,
      ),
      (a, b) => CompareOrderKeys(a.LineID, b.LineID),
    );
    return lines.map((meta) => {
      const entry = this.MasterTimeline?.LinesById[meta.LineID];
      const tc = entry
        ? FormatTicksAsTimecode(entry.StartTicks, this.MasterTimeline?.TicksPerSecond)
        : '0:00';
      return {
        Meta: meta,
        Text: aSpec.Audio.NarrationLinesById[meta.LineID] ?? '',
        Timecode: tc,
      };
    });
  }

  public GetSpeakerName(speakerId: string | undefined): string {
    if (!speakerId || !this.AudioSpec) {
      return 'Narrator';
    }
    return this.AudioSpec.Audio.SpeakersById[speakerId]?.Name || speakerId;
  }

  public FormatCommentAnchorBadge(thread: MediaStudioCommentThread): string {
    if (!this.Spec) {
      return '';
    }
    if (thread.Anchor.AnchorType === 'TimelineRange') {
      return FormatTimelineAnchorLabel(this.Spec, thread.Anchor);
    }
    return FormatImageRegionAnchorLabel(thread.Anchor);
  }

  public FormatBeatTimecode(beatId: string): string {
    const entry = this.MasterTimeline?.BeatsById[beatId];
    if (!entry) {
      return '0:00';
    }
    return `${FormatTicksAsTimecode(entry.StartTicks)}–${FormatTicksAsTimecode(entry.EndTicks)}`;
  }

  // ---------------------------------------------------------------------------
  // Shared Studio Chrome Actions
  // ---------------------------------------------------------------------------

  public ToggleSuggestingMode(): void {
    this.IsSuggestingMode = !this.IsSuggestingMode;
    this.cdr.markForCheck();
  }

  public OpenBrandKitPicker(reason?: string): void {
    this.BrandKitPickerReason =
      reason ??
      (this.BrandKitPolicy?.Mode === 'selection-required' ? this.BrandKitPolicy.Notice : null);
    this.ShowBrandKitPickerModal = true;
    this.cdr.markForCheck();
  }

  public OnBrandKitSelected(candidate: MediaBrandKitCandidate): void {
    this.ShowBrandKitPickerModal = false;
    this.BrandKitPickerReason = null;
    if (!this.Spec) {
      return;
    }

    const brandKitId = candidate.BrandKit.ID;
    this.Spec = {
      ...this.Spec,
      BrandKitID: brandKitId,
    };
    if (this.Spec.MediaKind === 'image') {
      this.Spec.Image.CreativeBrief.BrandKitID = brandKitId;
    } else if (this.Spec.MediaKind === 'audio') {
      this.Spec.Audio.Brief.BrandKitID = brandKitId;
    }
    this._brandKitName = candidate.BrandKit.Name ?? null;
    this.evaluateBrandKitPolicy();
    this.commitCurrentSpec();

    if (this.pendingGenerationAfterBrandKitPick) {
      this.pendingGenerationAfterBrandKitPick = false;
      this.submitImageIterationInternal();
    }
    this.cdr.markForCheck();
  }

  public OnBrandKitPickerCancelled(): void {
    this.ShowBrandKitPickerModal = false;
    this.pendingGenerationAfterBrandKitPick = false;
    this.cdr.markForCheck();
  }

  public OpenPublishModal(targetKind?: MediaStudioPublishTargetKind): void {
    if (!this.Spec) {
      return;
    }
    this.PublishError = null;
    this.PublishMetadata = BuildMediaPublishMetadata(this.Spec, {
      SelectedVariantID: this.SelectedVariantID,
      SelectedVideoFormat: this.SelectedVideoFormat,
      TargetKind: targetKind,
    });
    this.ShowPublishModal = true;
    this.cdr.markForCheck();
  }

  public OnPublishTargetKindChanged(kind: MediaStudioPublishTargetKind): void {
    if (!this.Spec) {
      return;
    }
    this.PublishMetadata = BuildMediaPublishMetadata(this.Spec, {
      SelectedVariantID: this.SelectedVariantID,
      SelectedVideoFormat: this.SelectedVideoFormat,
      TargetKind: kind,
    });
    this.cdr.markForCheck();
  }

  public async OnPublishConfirmed(event: MediaPublishConfirmEvent): Promise<void> {
    if (!this.Spec || !this.PublishMetadata) {
      return;
    }
    const provider = this.ProviderToUse;
    const currentUser = provider?.CurrentUser;
    if (!provider || !currentUser) {
      this.PublishError = 'Unable to publish: no active user session.';
      this.cdr.markForCheck();
      return;
    }

    this.IsPublishing = true;
    this.PublishError = null;
    this.cdr.markForCheck();

    const result = await this.publishService.PublishMediaCut({
      Provider: provider,
      CurrentUser: currentUser,
      SourceArtifactID: this._artifactVersion?.ArtifactID || this.Spec.ProjectID,
      SourceArtifactVersionID: this._artifactVersion?.ID || '',
      EnvironmentID: this.EnvironmentID || undefined,
      Title: event.Title,
      Description: event.Description,
      Metadata: this.PublishMetadata,
    });

    if (this.destroyed) {
      return;
    }
    this.IsPublishing = false;

    if (!result.Success) {
      this.PublishError = result.ErrorMessage || 'Publish failed.';
      this.cdr.markForCheck();
      return;
    }

    if (this.Spec.MediaKind === 'image' && this.SelectedVariantID) {
      const variant = this.Spec.Image.VariantsById[this.SelectedVariantID];
      if (variant) {
        variant.IsPublished = true;
        this.rebuildImageViewModels();
        this.commitCurrentSpec();
      }
    }

    this.ShowPublishModal = false;
    this.LastPublishBanner = `Published "${result.Title}" as a linked ${result.TargetKind} artifact (v${result.ChildVersionNumber ?? 1}).`;
    this.Published.emit(result);
    this.cdr.markForCheck();
  }

  public OnPublishCancelled(): void {
    this.ShowPublishModal = false;
    this.PublishError = null;
    this.cdr.markForCheck();
  }

  public RequestOpenInVideoStudio(): void {
    if (!this.Spec) {
      return;
    }
    this.OpenInVideoStudio.emit({
      ArtifactID: this._artifactVersion?.ArtifactID || this.Spec.ProjectID,
      ArtifactVersionID: this._artifactVersion?.ID || undefined,
      MediaKind: this.Spec.MediaKind,
      Title: this.Spec.Title || this._artifactVersion?.Name || this.KindLabel,
    });
  }

  public OpenSourcePicker(): void {
    this.ShowSourcePicker = true;
    this.cdr.markForCheck();
  }

  public OnSourceSelected(event: UniversalEmbedSelectionEvent): void {
    this.ShowSourcePicker = false;
    if (!this.Spec || this._readonly) {
      return;
    }
    const sourceId = `src-${Date.now().toString(36)}`;
    const kind: MediaSourceRef['Kind'] =
      event.Spec.SourceKind === 'saved_query'
        ? 'query'
        : event.Spec.SourceKind === 'user_view' || event.Spec.SourceKind === 'entity_records'
          ? 'view'
          : 'artifact';
    const existingKeys = Object.values(this.Spec.SourcesById ?? {})
      .map((s) => s.OrderKey)
      .filter((k): k is string => Boolean(k))
      .sort(CompareOrderKeys);
    const nextOrderKey = this.safeGenerateOrderKeyAfter(existingKeys[existingKeys.length - 1] ?? null);

    this.Spec.SourcesById[sourceId] = {
      SourceID: sourceId,
      OrderKey: nextOrderKey,
      Kind: kind,
      Label: event.Label,
      ArtifactVersionID: event.Spec.VersionId ?? event.Spec.TargetId,
      AssetKind: event.ArtifactTypeName || event.ViewTypeName || kind,
      Provenance: 'Supplied',
      Usage: `Referenced from ${event.Subtitle || event.Spec.SourceKind}`,
    };

    const activeBeat = this.SelectedBeat;
    if (activeBeat) {
      const refs = Array.isArray(activeBeat.AssetRefs) ? activeBeat.AssetRefs : [];
      if (!refs.includes(sourceId)) {
        activeBeat.AssetRefs = [...refs, sourceId];
      }
    }

    this.StatusNotice = `Added "${event.Label}" to Media production sources.`;
    this.commitCurrentSpec();
    this.cdr.markForCheck();
  }

  public RemoveSource(sourceId: string): void {
    if (!this.Spec || this._readonly) {
      return;
    }
    const src = this.Spec.SourcesById[sourceId];
    if (!src) {
      return;
    }
    src.DeletedAt = new Date().toISOString();
    this.commitCurrentSpec();
    this.cdr.markForCheck();
  }

  // ---------------------------------------------------------------------------
  // Suggesting View Diff Actions (prompt, beat-slot, narration-line)
  // ---------------------------------------------------------------------------

  public AcceptSuggestion(suggestion: NormalizedMediaSuggestion): void {
    if (!this.Spec || this._readonly) {
      return;
    }
    this.applySuggestionToSpec(suggestion);
    this.updateSuggestionStatus(suggestion, 'Accepted');
    this.rebuildTimelineAndDerivedViews();
    this.commitCurrentSpec();
    this.StatusNotice = `Accepted suggestion from ${suggestion.AuthorName}.`;
    this.cdr.markForCheck();
  }

  public RejectSuggestion(suggestion: NormalizedMediaSuggestion): void {
    if (this._readonly) {
      return;
    }
    this.updateSuggestionStatus(suggestion, 'Rejected');
    this.StatusNotice = `Dismissed suggestion from ${suggestion.AuthorName}.`;
    this.cdr.markForCheck();
  }

  private applySuggestionToSpec(suggestion: NormalizedMediaSuggestion): void {
    if (!this.Spec) {
      return;
    }
    if (suggestion.TargetKind === 'image-prompt' && this.Spec.MediaKind === 'image') {
      const iter = suggestion.IterationID
        ? this.Spec.Image.IterationsById[suggestion.IterationID]
        : this.ImageIterations[this.ImageIterations.length - 1];
      if (iter) {
        iter.RevisedPrompt = suggestion.ProposedValue;
      }
      this.DraftPrompt = suggestion.ProposedValue;
      return;
    }
    if (
      suggestion.TargetKind === 'beat-slot' &&
      this.Spec.MediaKind === 'video' &&
      suggestion.BeatID &&
      suggestion.SlotKey
    ) {
      const beat = this.Spec.Video.BeatsById[suggestion.BeatID];
      if (beat) {
        beat.SlotValues = {
          ...(beat.SlotValues ?? {}),
          [suggestion.SlotKey]: suggestion.ProposedValue,
        };
      }
      const mod = this.findSlottedModuleForBeat(suggestion.BeatID);
      if (mod) {
        mod.SlotValues = {
          ...mod.SlotValues,
          [suggestion.SlotKey]: suggestion.ProposedValue,
        };
      }
      return;
    }
    if (
      suggestion.TargetKind === 'narration-line' &&
      suggestion.LineID &&
      this.Spec.MediaKind !== 'image'
    ) {
      const lines =
        this.Spec.MediaKind === 'video'
          ? this.Spec.Video.NarrationLinesById
          : this.Spec.Audio.NarrationLinesById;
      lines[suggestion.LineID] = suggestion.ProposedValue;
    }
  }

  private updateSuggestionStatus(
    suggestion: NormalizedMediaSuggestion,
    status: 'Accepted' | 'Rejected',
  ): void {
    const updated: NormalizedMediaSuggestion = { ...suggestion, Status: status };
    this.Suggestions = this.Suggestions.map((s) =>
      s.SuggestionID === suggestion.SuggestionID ? updated : s,
    );
    if (this._artifactVersion) {
      const canonical = BuildCanonicalMediaSuggestionRecord(
        updated,
        this._artifactVersion.ArtifactID ?? undefined,
        {
          ReviewedByUserID: this.ProviderToUse?.CurrentUser?.ID,
          ReviewedAt: new Date().toISOString(),
        },
      );
      UpsertArtifactSuggestionInVersionConfiguration(this._artifactVersion, canonical);
    }
  }

  // ---------------------------------------------------------------------------
  // Image Production Interactions
  // ---------------------------------------------------------------------------

  public SelectImageVariant(variantId: string): void {
    this.SelectedVariantID = variantId;
    const imgSpec = this.ImageSpec;
    if (imgSpec && !this._readonly) {
      for (const v of Object.values(imgSpec.Image.VariantsById)) {
        if (v) {
          v.IsSelected = v.VariantID === variantId;
        }
      }
    }
    this.SelectionChanged.emit({
      domain: 'media',
      mediaKind: 'image',
      variantId: variantId,
    });
    this.cdr.markForCheck();
  }

  public ToggleCompareMode(): void {
    this.IsCompareMode = !this.IsCompareMode;
    if (this.IsCompareMode && !this.CompareVariantID) {
      const alt = this.ImageVariantCards.find((c) => c.Variant.VariantID !== this.SelectedVariantID);
      this.CompareVariantID = alt?.Variant.VariantID ?? null;
    }
    this.cdr.markForCheck();
  }

  public SetCompareVariant(variantId: string): void {
    this.CompareVariantID = variantId;
    this.IsCompareMode = true;
    this.cdr.markForCheck();
  }

  public TogglePinCommentMode(): void {
    this.IsPinCommentMode = !this.IsPinCommentMode;
    if (!this.IsPinCommentMode) {
      this.PendingRegionPin = null;
    }
    this.cdr.markForCheck();
  }

  public OnHeroCanvasClick(event: MouseEvent): void {
    if (!this.IsPinCommentMode && !event.shiftKey) {
      return;
    }
    const target = event.currentTarget as HTMLElement | null;
    if (!target) {
      return;
    }
    const rect = target.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return;
    }
    const x = Math.max(0, Math.min(1, Number(((event.clientX - rect.left) / rect.width).toFixed(4))));
    const y = Math.max(0, Math.min(1, Number(((event.clientY - rect.top) / rect.height).toFixed(4))));
    this.PendingRegionPin = { X: x, Y: y };
    this.CommentError = null;
    this.cdr.markForCheck();
  }

  public SelectRegionAnnotation(annotation: ImageRegionAnnotation): void {
    this.SelectedAnnotationID = annotation.AnnotationID;
    const matchingThread = this.CommentThreads.find(
      (t) =>
        t.Anchor.AnchorType === 'ImageRegion' &&
        t.Anchor.VariantID === annotation.VariantID &&
        Math.abs(t.Anchor.X - annotation.X) < 0.005 &&
        Math.abs(t.Anchor.Y - annotation.Y) < 0.005,
    );
    this.HighlightedThreadID = matchingThread?.ThreadID ?? null;
    this.SelectionChanged.emit({
      domain: 'media',
      mediaKind: 'image',
      variantId: annotation.VariantID,
      regionX: annotation.X,
      regionY: annotation.Y,
      regionWidth: annotation.Width,
      regionHeight: annotation.Height,
    });
    this.cdr.markForCheck();
  }

  public SubmitImagePrompt(): void {
    if (!this.ImageSpec || this._readonly) {
      return;
    }
    if (!this.DraftPrompt.trim()) {
      this.StatusNotice = 'Enter a creative prompt before generating.';
      this.cdr.markForCheck();
      return;
    }

    // Decision D4: >1 active Brand Kits and none pinned → prompt user first, never guess silently!
    if (this.BrandKitPolicy?.Mode === 'selection-required') {
      this.pendingGenerationAfterBrandKitPick = true;
      this.OpenBrandKitPicker(this.BrandKitPolicy.Notice);
      return;
    }

    this.submitImageIterationInternal();
  }

  public CommitCreativeBriefChange(): void {
    if (!this.ImageSpec || this._readonly) {
      return;
    }
    this.commitCurrentSpec();
  }

  private submitImageIterationInternal(): void {
    const imgSpec = this.ImageSpec;
    if (!imgSpec) {
      return;
    }
    const prompt = this.DraftPrompt.trim();
    if (!prompt) {
      return;
    }

    const ordered = GetActiveImageIterations(imgSpec);
    const last = ordered[ordered.length - 1] ?? null;
    const iterationId = `iter-${Date.now().toString(36)}`;
    const nextOrderKey = this.safeGenerateOrderKeyAfter(last?.OrderKey ?? null);
    const newIteration: ImageIterationSpec = {
      IterationID: iterationId,
      OrderKey: nextOrderKey,
      ParentIterationID: last?.IterationID ?? null,
      Prompt: prompt,
      EditMode: this.PromptEditMode,
      ...(this.PromptEditMode !== 'generate' && this.SelectedVariantID
        ? { SourceVariantID: this.SelectedVariantID }
        : {}),
      CreatedAt: new Date().toISOString(),
    };

    imgSpec.Image.IterationsById[iterationId] = newIteration;
    if (this.DraftNegativePrompt.trim()) {
      imgSpec.Image.CreativeBrief.NegativePrompt = this.DraftNegativePrompt.trim();
    }

    this.rebuildImageViewModels();
    this.commitCurrentSpec();

    this.GenerationRequested.emit({
      ArtifactID: this._artifactVersion?.ArtifactID || imgSpec.ProjectID,
      MediaKind: 'image',
      EditMode: this.PromptEditMode,
      Prompt: prompt,
      NegativePrompt: imgSpec.Image.CreativeBrief.NegativePrompt,
      SourceVariantID: newIteration.SourceVariantID,
      BrandKitID: imgSpec.BrandKitID,
      IterationID: iterationId,
    });

    this.StatusNotice = `Queued ${this.PromptEditMode} iteration (${iterationId}).`;
    this.DraftPrompt = '';
    this.cdr.markForCheck();
  }

  // ---------------------------------------------------------------------------
  // Video Production Interactions (Beat Strip + Zero-LLM Slot Inspector)
  // ---------------------------------------------------------------------------

  public SelectVideoFormat(format: MediaVideoFormat): void {
    if (this.SelectedVideoFormat === format) {
      return;
    }
    this.SelectedVideoFormat = format;
    this.rebuildInlineVideoTracks();
    this.cdr.markForCheck();
  }

  public OnBeatSelected(beatId: string): void {
    this.SelectedBeatID = beatId;
    this.SlotValidationErrors = [];
    const entry = this.MasterTimeline?.BeatsById[beatId];
    if (entry) {
      const targetMs = Math.round(entry.StartSeconds * 1000);
      this.CurrentPlayheadMs = targetMs;
      this.StoragePlayer?.SeekToMs(targetMs);
    }
    this.SelectionChanged.emit({
      domain: 'media',
      mediaKind: this.Spec?.MediaKind ?? 'video',
      beatId: beatId,
      startOffsetTicks: 0,
    });
    this.cdr.markForCheck();
  }

  public OnPlayerTimeUpdate(ms: number): void {
    this.CurrentPlayheadMs = ms;
  }

  public GetSlotInputValue(slot: MediaBeatSlotDefinition): MediaBeatSlotValue {
    const mod = this.SelectedBeatSlotModule;
    const beat = this.SelectedBeat;
    const fromBeat = beat?.SlotValues?.[slot.Key] as MediaBeatSlotValue | undefined;
    if (fromBeat !== undefined) {
      return fromBeat;
    }
    if (mod && mod.SlotValues[slot.Key] !== undefined) {
      return mod.SlotValues[slot.Key];
    }
    return slot.DefaultValue ?? (slot.Type === 'boolean' ? false : slot.Type === 'number' ? 0 : '');
  }

  public OnSlotCheckboxChange(slot: MediaBeatSlotDefinition, event: Event): void {
    const input = event.target as HTMLInputElement | null;
    this.UpdateBeatSlotValue(slot, Boolean(input?.checked));
  }

  public UpdateBeatSlotValue(slot: MediaBeatSlotDefinition, rawValue: unknown): void {
    if (!this.VideoSpec || this._readonly) {
      return;
    }
    const beat = this.SelectedBeat;
    const mod = this.SelectedBeatSlotModule;
    if (!beat || !mod) {
      return;
    }

    let typedValue: MediaBeatSlotValue;
    if (slot.Type === 'number') {
      const num = typeof rawValue === 'number' ? rawValue : Number(rawValue);
      typedValue = Number.isFinite(num) ? num : 0;
    } else if (slot.Type === 'boolean') {
      typedValue = Boolean(rawValue);
    } else {
      typedValue = String(rawValue ?? '');
    }

    const candidateModule: MediaSlottedBeatModuleSpec = {
      ...mod,
      SlotValues: {
        ...mod.SlotValues,
        [slot.Key]: typedValue,
      },
    };
    const errors = ValidateSlottedBeatModule(candidateModule);
    this.SlotValidationErrors = errors;
    if (errors.length > 0) {
      this.cdr.markForCheck();
      return;
    }

    mod.SlotValues = candidateModule.SlotValues;
    beat.SlotValues = { ...(beat.SlotValues ?? {}), [slot.Key]: typedValue };
    this.StatusNotice = `Updated slot "${slot.Label}" deterministically (0 LLM calls).`;
    this.commitCurrentSpec();
    this.cdr.markForCheck();
  }

  public UpdateBeatOnScreenText(index: number, nextValue: string): void {
    const beat = this.SelectedBeat;
    if (!beat || this._readonly) {
      return;
    }
    const next = [...(beat.OnScreenText ?? [])];
    next[index] = nextValue;
    beat.OnScreenText = next;
    this.commitCurrentSpec();
    this.cdr.markForCheck();
  }

  public AddBeatOnScreenLine(): void {
    const beat = this.SelectedBeat;
    if (!beat || this._readonly) {
      return;
    }
    beat.OnScreenText = [...(beat.OnScreenText ?? []), 'New headline or KPI'];
    this.commitCurrentSpec();
    this.cdr.markForCheck();
  }

  // ---------------------------------------------------------------------------
  // Audio Production Interactions (Chapters, Speakers & Narration Script)
  // ---------------------------------------------------------------------------

  public UpdateAudioLineText(lineId: string, nextText: string): void {
    if (!this.AudioSpec || this._readonly) {
      return;
    }
    this.AudioSpec.Audio.NarrationLinesById[lineId] = nextText;
    this.rebuildTimelineAndDerivedViews();
    this.commitCurrentSpec();
    this.cdr.markForCheck();
  }

  public UpdateAudioLineSpeaker(lineId: string, speakerId: string): void {
    if (!this.AudioSpec || this._readonly) {
      return;
    }
    const meta = this.AudioSpec.Audio.LineMetaById[lineId];
    if (!meta) {
      return;
    }
    meta.SpeakerID = speakerId || undefined;
    this.rebuildTimelineAndDerivedViews();
    this.commitCurrentSpec();
    this.cdr.markForCheck();
  }

  public AddAudioNarrationLine(beatId: string): void {
    const aSpec = this.AudioSpec;
    if (!aSpec || this._readonly || !this.NewLineText.trim()) {
      return;
    }
    const existing = this.GetAudioLinesForBeat(beatId);
    const lastKey = existing[existing.length - 1]?.Meta.OrderKey ?? null;
    const lineId = `line-${Date.now().toString(36)}`;
    aSpec.Audio.NarrationLinesById[lineId] = this.NewLineText.trim();
    aSpec.Audio.LineMetaById[lineId] = {
      LineID: lineId,
      BeatID: beatId,
      OrderKey: this.safeGenerateOrderKeyAfter(lastKey),
      SpeakerID: this.NewLineSpeakerID || this.AudioSpeakers[0]?.SpeakerID,
      DurationTicks: 4 * MEDIA_TICKS_PER_SECOND,
    };
    this.NewLineText = '';
    this.rebuildTimelineAndDerivedViews();
    this.commitCurrentSpec();
    this.cdr.markForCheck();
  }

  public AddAudioSpeaker(): void {
    const aSpec = this.AudioSpec;
    if (!aSpec || this._readonly || !this.NewSpeakerName.trim()) {
      return;
    }
    const speakerId = `spk-${Date.now().toString(36)}`;
    aSpec.Audio.SpeakersById[speakerId] = {
      SpeakerID: speakerId,
      Name: this.NewSpeakerName.trim(),
      Role: 'Host',
      Provider: 'ElevenLabs',
      VoiceID: this.NewSpeakerVoiceID.trim() || 'default-voice',
    };
    this.NewSpeakerName = '';
    this.NewSpeakerVoiceID = '';
    this.commitCurrentSpec();
    this.cdr.markForCheck();
  }

  // ---------------------------------------------------------------------------
  // Anchored @Agent Comments (ImageRegion & TimelineRange)
  // ---------------------------------------------------------------------------

  public async SubmitAnchoredComment(): Promise<void> {
    if (!this.Spec) {
      return;
    }
    const body = this.DraftCommentBody.trim();
    if (!body) {
      this.CommentError = 'Enter a comment or @Agent mention.';
      this.cdr.markForCheck();
      return;
    }

    const anchor = this.buildDraftCommentAnchor();
    if (!anchor) {
      this.cdr.markForCheck();
      return;
    }

    const mentions = ExtractAnchoredCommentMentions(body);
    const authorName = this.ProviderToUse?.CurrentUser?.Name || 'Reviewer';
    const threadId = `cmt-${Date.now().toString(36)}`;
    const thread: MediaStudioCommentThread = {
      ThreadID: threadId,
      AuthorName: authorName,
      Body: body,
      CreatedAt: new Date().toISOString(),
      Resolved: false,
      AgentMentions: mentions,
      Anchor: anchor,
    };

    if (anchor.AnchorType === 'ImageRegion' && this.ImageSpec) {
      const annotationId = `ann-${Date.now().toString(36)}`;
      this.ImageSpec.Image.RegionAnnotations[annotationId] = {
        AnnotationID: annotationId,
        VariantID: anchor.VariantID,
        RenditionID: anchor.RenditionID,
        X: anchor.X,
        Y: anchor.Y,
        Width: anchor.Width,
        Height: anchor.Height,
        Label: anchor.Label || body.slice(0, 40),
        Note: body,
        CreatedAt: thread.CreatedAt,
      };
      this.PendingRegionPin = null;
      this.IsPinCommentMode = false;
      this.SelectedAnnotationID = annotationId;
      this.rebuildImageViewModels();
      this.commitCurrentSpec();
    }

    this.CommentThreads = [thread, ...this.CommentThreads];
    this.HighlightedThreadID = threadId;
    this.DraftCommentBody = '';
    this.DraftCommentLabel = '';
    this.CommentError = null;
    this.cdr.markForCheck();

    if (mentions.length > 0 && this.collabService && this._artifactVersion?.ArtifactID) {
      await this.dispatchAgentCommentMention(
        thread,
        mentions[0],
        this.IsSuggestingMode ? 'suggest' : 'comment',
      );
    }
  }

  public FocusCommentThread(thread: MediaStudioCommentThread): void {
    this.HighlightedThreadID = thread.ThreadID;
    if (thread.Anchor.AnchorType === 'TimelineRange' && this.Spec) {
      const recomputed = RecomputeTimelineAnchorSeconds(this.Spec, thread.Anchor);
      this.SelectedBeatID = recomputed.BeatID;
      if (typeof recomputed.ComputedStartSec === 'number') {
        const ms = Math.round(recomputed.ComputedStartSec * 1000);
        this.CurrentPlayheadMs = ms;
        this.StoragePlayer?.SeekToMs(ms);
      }
    } else if (thread.Anchor.AnchorType === 'ImageRegion') {
      this.SelectedVariantID = thread.Anchor.VariantID;
    }
    this.cdr.markForCheck();
  }

  public ToggleResolveComment(thread: MediaStudioCommentThread): void {
    this.CommentThreads = this.CommentThreads.map((t) =>
      t.ThreadID === thread.ThreadID ? { ...t, Resolved: !t.Resolved } : t,
    );
    this.cdr.markForCheck();
  }

  private buildDraftCommentAnchor(): MediaTimelineRangeAnchor | MediaImageRegionAnchor | null {
    if (!this.Spec) {
      return null;
    }
    if (this.Spec.MediaKind === 'image') {
      const variantId = this.SelectedVariantCard?.Variant.VariantID;
      if (!variantId) {
        this.CommentError = 'Select an image variant before pinning a region comment.';
        return null;
      }
      const pin = this.PendingRegionPin ?? { X: 0.5, Y: 0.5 };
      const anchor: MediaImageRegionAnchor = {
        AnchorType: 'ImageRegion',
        VariantID: variantId,
        ...(this.SelectedVariantCard?.Variant.RenditionID
          ? { RenditionID: this.SelectedVariantCard.Variant.RenditionID }
          : {}),
        X: pin.X,
        Y: pin.Y,
        ...(this.DraftCommentLabel.trim() ? { Label: this.DraftCommentLabel.trim() } : {}),
      };
      const check = ValidateMediaImageRegionAnchor(anchor, this.Spec);
      if (!check.Valid) {
        this.CommentError = check.Errors.join(' ');
        return null;
      }
      return anchor;
    }

    const beat = this.SelectedBeat;
    if (!beat) {
      this.CommentError = 'Add or select a beat/chapter before adding a timeline comment.';
      return null;
    }
    const beatEntry = this.MasterTimeline?.BeatsById[beat.BeatID];
    const startOffsetTicks = beatEntry
      ? Math.max(0, Math.round(this.CurrentPlayheadMs) - beatEntry.StartTicks)
      : 0;
    const endOffsetTicks = startOffsetTicks + DEFAULT_COMMENT_RANGE_TICKS;
    const anchor: MediaTimelineRangeAnchor = {
      AnchorType: 'TimelineRange',
      BeatID: beat.BeatID,
      StartOffsetTicks: startOffsetTicks,
      EndOffsetTicks: endOffsetTicks,
      ...(this.DraftCommentLabel.trim() ? { QuotedText: this.DraftCommentLabel.trim() } : {}),
    };
    const check = ValidateMediaTimelineRangeAnchor(anchor, this.Spec);
    if (!check.Valid) {
      this.CommentError = check.Errors.join(' ');
      return null;
    }
    return RecomputeTimelineAnchorSeconds(this.Spec, anchor);
  }

  private async dispatchAgentCommentMention(
    thread: MediaStudioCommentThread,
    agentHandle: string,
    agentMode: 'comment' | 'suggest' | 'edit',
  ): Promise<void> {
    if (!this.collabService || !this._artifactVersion?.ArtifactID) {
      return;
    }
    thread.IsInvokingAgent = true;
    this.cdr.markForCheck();
    try {
      const anchorKey =
        thread.Anchor.AnchorType === 'TimelineRange'
          ? `${thread.Anchor.BeatID}:${thread.Anchor.StartOffsetTicks}-${thread.Anchor.EndOffsetTicks}`
          : `${thread.Anchor.VariantID}:${thread.Anchor.X},${thread.Anchor.Y}`;
      const res = await this.collabService.InvokeAgentInCommentThread(
        {
          ConversationID: thread.ConversationID || this._artifactVersion.ArtifactID,
          CommentBody: thread.Body,
          AgentHandle: agentHandle,
          AgentMode: agentMode,
          LinkedEntityName: 'MJ: Artifacts',
          LinkedRecordID: this._artifactVersion.ArtifactID,
          AnchorType: thread.Anchor.AnchorType,
          AnchorKey: anchorKey,
          QuotedText:
            thread.Anchor.AnchorType === 'TimelineRange'
              ? thread.Anchor.QuotedText
              : thread.Anchor.Label,
        },
        this.ProviderToUse,
      );
      if (!this.destroyed && res.Success) {
        thread.AgentReply = `Dispatched @${res.AgentName || agentHandle} (${agentMode}).`;
      }
    } catch (err) {
      LogError(err);
    } finally {
      if (!this.destroyed) {
        thread.IsInvokingAgent = false;
        this.cdr.markForCheck();
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Hydration & Spec Parsing
  // ---------------------------------------------------------------------------

  private loadFromArtifactVersion(): void {
    this.SlotValidationErrors = [];
    this.LastPublishBanner = null;
    this.StatusNotice = null;
    this.CommentError = null;
    this.PendingRegionPin = null;

    const parsed = ParseMediaStudioSpec(this._artifactVersion?.Content, {
      ArtifactID: this._artifactVersion?.ArtifactID ?? undefined,
      Title: this._artifactVersion?.Name ?? undefined,
      ArtifactTypeName: this._artifactTypeName ?? undefined,
    });

    if (!parsed) {
      this.Spec = null;
      this.LegacyVideoSpec = null;
      this.IsLegacyVideoFormat = false;
      this.MasterTimeline = null;
      this.cdr.markForCheck();
      return;
    }

    this.Spec = parsed.Spec;
    this.LegacyVideoSpec = parsed.LegacyVideoSpec;
    this.IsLegacyVideoFormat = parsed.IsLegacyVideoFormat;

    this.loadSuggestionsFromVersion();
    this.evaluateBrandKitPolicy();
    this.rebuildTimelineAndDerivedViews();
    this.rebuildImageViewModels();
    this.hydrateVideoAndAudioOutputs();
    this.hydrateInitialCommentsFromSpec();
    void this.loadPersistedAnchoredComments();
    void this.mintImageVariantUrls();
    this.cdr.markForCheck();
  }

  private loadSuggestionsFromVersion(): void {
    const rawConfig = ReadArtifactVersionConfigurationSafe(this._artifactVersion);
    const records = ParseSuggestionsFromConfiguration(rawConfig, 'media');
    this.Suggestions = records
      .map((rec) => NormalizeMediaSuggestion(rec))
      .filter((s): s is NormalizedMediaSuggestion => s !== null);
  }

  private rebuildTimelineAndDerivedViews(): void {
    if (!this.Spec || this.Spec.MediaKind === 'image') {
      this.MasterTimeline = null;
      this.BeatStripItems = [];
      this.TimelineTranscriptCues = [];
      return;
    }

    const timeline = ComputeMediaMasterTimeline(this.Spec);
    this.MasterTimeline = timeline;
    this.TimelineTranscriptCues = BuildTranscriptCuesFromMediaSpec(this.Spec, timeline);
    this.SidecarFileIds = ExtractMediaSidecarFileIds(this.Spec);

    this.BeatStripItems = timeline.Beats.map((entry) => {
      const rawBeat =
        this.Spec?.MediaKind === 'video'
          ? this.Spec.Video.BeatsById[entry.BeatID]
          : this.Spec?.MediaKind === 'audio'
            ? this.Spec.Audio.BeatsById[entry.BeatID]
            : undefined;
      return {
        Key: entry.BeatID,
        Label: entry.Label,
        Seconds: Math.max(1, entry.DurationSeconds),
        Detail: rawBeat?.Purpose || rawBeat?.Notes,
      };
    });

    if (!this.SelectedBeatID || !timeline.BeatsById[this.SelectedBeatID]) {
      this.SelectedBeatID = timeline.Beats[0]?.BeatID ?? null;
    }
  }

  private rebuildImageViewModels(): void {
    const imgSpec = this.ImageSpec;
    if (!imgSpec) {
      this.ImageVariantCards = [];
      this.ImageIterations = [];
      this.SelectedVariantID = null;
      return;
    }

    this.ImageIterations = GetActiveImageIterations(imgSpec);
    const variants = GetActiveImageVariants(imgSpec);
    const annotations = Object.values(imgSpec.Image.RegionAnnotations ?? {}).filter(
      (a) => a && IsMediaRecordActive(a.DeletedAt),
    );

    this.ImageVariantCards = variants.map((variant) => ({
      Variant: variant,
      Iteration: imgSpec.Image.IterationsById[variant.IterationID] ?? null,
      ImageUrl: variant.FileID ? (this.mintedUrlsByFileId.Get(variant.FileID) ?? null) : null,
      AnnotationCount: annotations.filter((a) => a.VariantID === variant.VariantID).length,
    }));

    if (!this.SelectedVariantID || !variants.some((v) => v.VariantID === this.SelectedVariantID)) {
      const preferred = variants.find((v) => v.IsSelected) ?? variants[0] ?? null;
      this.SelectedVariantID = preferred?.VariantID ?? null;
    }
    if (!this.DraftNegativePrompt && imgSpec.Image.CreativeBrief.NegativePrompt) {
      this.DraftNegativePrompt = imgSpec.Image.CreativeBrief.NegativePrompt;
    }
  }

  private hydrateVideoAndAudioOutputs(): void {
    this.AvailableVideoFormats = [];
    this.InlineVideoTracks = [];
    this.AudioFileID = null;

    if (!this.Spec) {
      return;
    }

    if (this.Spec.MediaKind === 'video') {
      const manifest = this.Spec.Video.OutputManifest as Partial<VideoProductionManifest> | undefined;
      const videos = manifest?.Videos;
      if (videos && typeof videos === 'object') {
        this.AvailableVideoFormats = Object.keys(videos).filter((k) =>
          Boolean(videos[k as MediaVideoFormat]),
        ) as MediaVideoFormat[];
      }
      if (this.AvailableVideoFormats.length > 0) {
        if (!this.AvailableVideoFormats.includes(this.SelectedVideoFormat)) {
          this.SelectedVideoFormat = this.AvailableVideoFormats[0];
        }
      } else if (this.Spec.Video.Brief.Formats.length > 0) {
        this.SelectedVideoFormat = this.Spec.Video.Brief.Formats[0];
      }
      this.rebuildInlineVideoTracks();
      return;
    }

    if (this.Spec.MediaKind === 'audio') {
      const rendition = FindPrimaryAudioRendition(this.Spec);
      this.AudioFileID = rendition?.FileID ?? null;
      this.NewLineSpeakerID = this.AudioSpeakers[0]?.SpeakerID ?? '';
    }
  }

  private rebuildInlineVideoTracks(): void {
    const legacyRendered = this.LegacyVideoSpec?.Output?.Videos?.[this.SelectedVideoFormat];
    if (legacyRendered && !legacyRendered.FileID && legacyRendered.InlineBase64) {
      const mime = legacyRendered.MimeType || 'video/mp4';
      this.InlineVideoTracks = [
        {
          Id: `inline-video-${this.SelectedVideoFormat}`,
          Kind: 'video',
          Url: `data:${mime};base64,${legacyRendered.InlineBase64}`,
          MimeType: mime,
        },
      ];
    } else {
      this.InlineVideoTracks = [];
    }
  }

  private hydrateInitialCommentsFromSpec(): void {
    if (!this.Spec || this.Spec.MediaKind !== 'image') {
      this.CommentThreads = [];
      return;
    }
    const annotations = Object.values(this.Spec.Image.RegionAnnotations ?? {}).filter(
      (a) => a && IsMediaRecordActive(a.DeletedAt),
    );
    this.CommentThreads = annotations.map((ann) => ({
      ThreadID: `ann-thread-${ann.AnnotationID}`,
      ConversationID: ann.ConversationID,
      AuthorName: 'Reviewer',
      Body: ann.Note || ann.Label || 'Pinned region feedback',
      CreatedAt: ann.CreatedAt || new Date().toISOString(),
      Resolved: false,
      AgentMentions: ExtractAnchoredCommentMentions(ann.Note || ''),
      Anchor: {
        AnchorType: 'ImageRegion',
        VariantID: ann.VariantID,
        RenditionID: ann.RenditionID,
        X: ann.X,
        Y: ann.Y,
        Width: ann.Width,
        Height: ann.Height,
        Label: ann.Label,
      },
    }));
  }

  private async loadPersistedAnchoredComments(): Promise<void> {
    const artifactId = this._artifactVersion?.ArtifactID?.trim();
    const provider = this.ProviderToUse;
    if (!artifactId || !provider?.CurrentUser) {
      return;
    }
    try {
      const rv = RunView.FromMetadataProvider(provider);
      const res = await rv.RunView<MJConversationEntity>(
        {
          EntityName: 'MJ: Conversations',
          ExtraFilter: `LinkedRecordID='${EscapeSQLString(artifactId)}' AND AnchorType IN ('TimelineRange','ImageRegion')`,
          OrderBy: '__mj_CreatedAt DESC',
          MaxRows: MAX_COMMENT_THREADS_FETCH,
          ResultType: 'entity_object',
        },
        provider.CurrentUser,
      );
      if (this.destroyed || !res.Success || !Array.isArray(res.Results) || res.Results.length === 0) {
        return;
      }
      const loaded: MediaStudioCommentThread[] = [];
      for (const conv of res.Results) {
        const anchor = this.parseConversationAnchor(conv);
        if (!anchor) {
          continue;
        }
        loaded.push({
          ThreadID: conv.ID,
          ConversationID: conv.ID,
          AuthorName: conv.User || 'Collaborator',
          Body: conv.Description || conv.Name || 'Anchored comment',
          CreatedAt:
            conv.__mj_CreatedAt instanceof Date
              ? conv.__mj_CreatedAt.toISOString()
              : new Date().toISOString(),
          Resolved: Boolean(conv.IsResolved || conv.IsArchived),
          AgentMentions: ExtractAnchoredCommentMentions(conv.Description || ''),
          Anchor: anchor,
        });
      }
      if (loaded.length > 0) {
        const existingConversationIds = new UUIDSet(
          this.CommentThreads.map((t) => t.ConversationID).filter((id): id is string => Boolean(id)),
        );
        const merged = [
          ...loaded.filter((t) => !existingConversationIds.Has(t.ThreadID)),
          ...this.CommentThreads,
        ];
        this.CommentThreads = merged;
        if (this.pendingHighlightConversationId) {
          const matched = merged.find((t) =>
            t.ConversationID ? UUIDsEqual(t.ConversationID, this.pendingHighlightConversationId) : false,
          );
          if (matched) {
            this.HighlightedThreadID = matched.ThreadID;
            this.pendingHighlightConversationId = null;
          }
        }
        this.cdr.markForCheck();
      }
    } catch {
      // Non-fatal in standalone test doubles without MJ: Conversations
    }
  }

  private parseConversationAnchor(conv: MJConversationEntity): MediaTimelineRangeAnchor | MediaImageRegionAnchor | null {
    const rawKey = (conv.AnchorKey ?? '').trim();
    if (!rawKey) {
      return null;
    }
    if (conv.AnchorType === 'TimelineRange') {
      const colonIdx = rawKey.indexOf(':');
      const beatId = colonIdx > 0 ? rawKey.slice(0, colonIdx) : rawKey;
      const span = colonIdx > 0 ? rawKey.slice(colonIdx + 1) : '0-0';
      const [sRaw, eRaw] = span.split('-');
      const startTicks = Number.parseInt(sRaw ?? '0', 10);
      const endTicks = Number.parseInt(eRaw ?? String(startTicks), 10);
      return {
        AnchorType: 'TimelineRange',
        BeatID: beatId,
        StartOffsetTicks: Number.isFinite(startTicks) && startTicks >= 0 ? startTicks : 0,
        EndOffsetTicks: Number.isFinite(endTicks) && endTicks >= startTicks ? endTicks : Math.max(0, startTicks),
      };
    }
    if (conv.AnchorType === 'ImageRegion') {
      const colonIdx = rawKey.indexOf(':');
      const variantId = colonIdx > 0 ? rawKey.slice(0, colonIdx) : rawKey;
      const coords = colonIdx > 0 ? rawKey.slice(colonIdx + 1).split(',').map(Number) : [0.5, 0.5];
      const x = Number.isFinite(coords[0]) ? Math.max(0, Math.min(1, coords[0])) : 0.5;
      const y = Number.isFinite(coords[1]) ? Math.max(0, Math.min(1, coords[1])) : 0.5;
      return {
        AnchorType: 'ImageRegion',
        VariantID: variantId,
        X: x,
        Y: y,
      };
    }
    return null;
  }

  private async loadActiveBrandKits(): Promise<void> {
    if (this._activeBrandKitsOverride) {
      this.ActiveBrandKits = [...this._activeBrandKitsOverride];
      this.evaluateBrandKitPolicy();
      return;
    }
    try {
      const engine = BrandKitEngine.GetProviderInstance<BrandKitEngine>(
        this.ProviderToUse,
        BrandKitEngine,
      ) as BrandKitEngine;
      await engine.Config(false, undefined, this.ProviderToUse);
      this.ActiveBrandKits = (engine.BrandKits ?? []).map((kit) => this.mapEntityToBrandKitCandidate(kit));
    } catch {
      this.ActiveBrandKits = [];
    }
    if (this.destroyed) {
      return;
    }
    this.evaluateBrandKitPolicy();
    this.cdr.markForCheck();
  }

  private mapEntityToBrandKitCandidate(kit: MJBrandKitEntity): MediaBrandKitCandidate {
    const rawStyle = kit.StyleObject as {
      Palette?: Array<{ Name?: string; Value?: string }>;
      Typography?: Array<{ Role?: string; FontFamily?: string }>;
    } | null;
    const palette = Array.isArray(rawStyle?.Palette)
      ? rawStyle.Palette.filter((p) => p?.Value).map((p) => ({
          Name: p.Name || 'Color',
          Value: p.Value!,
        }))
      : [];
    const typography = Array.isArray(rawStyle?.Typography)
      ? rawStyle.Typography.filter((t) => t?.FontFamily).map((t) => ({
          Role: t.Role || 'Body',
          FontFamily: t.FontFamily!,
        }))
      : [];

    return {
      BrandKit: {
        ID: kit.ID,
        Name: kit.Name,
      },
      Status: kit.Status ?? 'Active',
      Style: {
        Palette: palette,
        Typography: typography,
      },
    };
  }

  private evaluateBrandKitPolicy(): void {
    const kits = this._activeBrandKitsOverride ?? this.ActiveBrandKits;
    const pinnedId = this.Spec?.BrandKitID ?? null;
    this.BrandKitPolicy = ResolveMediaBrandKitPolicy(kits, pinnedId);
  }

  private async mintImageVariantUrls(): Promise<void> {
    const imgSpec = this.ImageSpec;
    if (!imgSpec || !this.ProviderToUse) {
      return;
    }
    const seq = ++this.assetMintSeq;
    const variants = GetActiveImageVariants(imgSpec).filter(
      (v) => v.FileID && !v.FileID.startsWith('inline:') && !this.mintedUrlsByFileId.Has(v.FileID),
    );
    if (variants.length === 0) {
      return;
    }

    await Promise.all(
      variants.map(async (variant) => {
        if (!variant.FileID) {
          return;
        }
        const res = await MintMediaAccessUrl(this.ProviderToUse, variant.FileID);
        if (seq !== this.assetMintSeq || this.destroyed) {
          return;
        }
        if (res?.Success && res.Url) {
          this.mintedUrlsByFileId.Set(variant.FileID, res.Url);
        }
      }),
    );

    if (seq === this.assetMintSeq && !this.destroyed) {
      this.rebuildImageViewModels();
      this.cdr.markForCheck();
    }
  }

  private applyNavigationAnchor(anchor: ArtifactNavigationAnchor): void {
    if (!this.Spec) {
      return;
    }
    if (anchor.AnchorType === 'TimelineRange' || anchor.BeatID) {
      if (anchor.BeatID) {
        this.SelectedBeatID = anchor.BeatID;
      }
      if (this.Spec.MediaKind !== 'image' && anchor.BeatID) {
        const recomputed = RecomputeTimelineAnchorSeconds(this.Spec, {
          AnchorType: 'TimelineRange',
          BeatID: anchor.BeatID,
          LineID: anchor.LineID,
          StartOffsetTicks: anchor.StartOffsetTicks ?? 0,
          EndOffsetTicks: anchor.EndOffsetTicks ?? anchor.StartOffsetTicks ?? 0,
        });
        if (typeof recomputed.ComputedStartSec === 'number') {
          const ms = Math.round(recomputed.ComputedStartSec * 1000);
          this.CurrentPlayheadMs = ms;
          this.StoragePlayer?.SeekToMs(ms);
        }
      }
    } else if (anchor.AnchorType === 'ImageRegion' || anchor.VariantID) {
      if (anchor.VariantID) {
        this.SelectedVariantID = anchor.VariantID;
      }
      if (typeof anchor.RegionX === 'number' && typeof anchor.RegionY === 'number') {
        this.PendingRegionPin = { X: anchor.RegionX, Y: anchor.RegionY };
      }
    }
    if (anchor.ConversationID) {
      const found = this.CommentThreads.find((t) =>
        t.ConversationID ? UUIDsEqual(t.ConversationID, anchor.ConversationID) : false,
      );
      if (found) {
        this.HighlightedThreadID = found.ThreadID;
        this.pendingHighlightConversationId = null;
      } else {
        this.pendingHighlightConversationId = anchor.ConversationID;
      }
    }
    if (anchor.SuggestionID) {
      this.IsSuggestingMode = true;
    }
    this.cdr.markForCheck();
  }

  private findSlottedModuleForBeat(beatId: string): MediaSlottedBeatModuleSpec | null {
    const vSpec = this.VideoSpec;
    if (!vSpec?.Video.SlottedModulesById) {
      return null;
    }
    const beat = vSpec.Video.BeatsById[beatId];
    if (beat?.SlotModuleID && vSpec.Video.SlottedModulesById[beat.SlotModuleID]) {
      return vSpec.Video.SlottedModulesById[beat.SlotModuleID];
    }
    return (
      Object.values(vSpec.Video.SlottedModulesById).find(
        (m) => m.BeatKey === beatId || (beat?.BeatKey && m.BeatKey === beat.BeatKey),
      ) ?? null
    );
  }

  private safeGenerateOrderKeyAfter(previousKey: string | null): string {
    try {
      return GenerateOrderKeyBetween(previousKey, null);
    } catch {
      return GenerateOrderKeyBetween(null, null);
    }
  }

  private commitCurrentSpec(): void {
    if (!this.Spec) {
      return;
    }
    const serialized = SerializeMediaStudioSpec(this.Spec, this.IsLegacyVideoFormat);
    this.ContentCommitted.emit(serialized);
  }
}

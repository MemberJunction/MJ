import {
  AfterViewInit,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  DoCheck,
  Component,
  ElementRef,
  EventEmitter,
  HostListener,
  Input,
  OnDestroy,
  OnInit,
  Output,
  ViewChild,
  inject,
} from '@angular/core';
import { ArtifactPagePublishService, type PagePublishOptions } from '../../../services/artifact-page-publish.service';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { CompositeKey, LogError, RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import {
  type PublishArtifactToPageOutput,
  BrandKitEngine,
  MJArtifactVersionEntity,
  MJBrandKitEntity,
  MJConversationDetailEntity,
  MJConversationEntity,
  MediaStudioGetTTSCatalogOperation,
  MediaStudioPreviewTTSVoiceOperation,
  type ResolvedBrandKit,
} from '@memberjunction/core-entities';
import {
  BuildTTSCatalogModelsFromRawRecords,
  IsSafeAudioPreviewUrl,
  ParseWaveformPeaksJson,
  ParseWebVtt,
  BuildCanonicalMediaSuggestionRecord,
  CompareOrderKeys,
  ComputeMediaMasterTimeline,
  ExtractAnchoredCommentMentions,
  FormatTTSSelectionSummary,
  GenerateOrderKeyBetween,
  MEDIA_TICKS_PER_SECOND,
  NormalizeMediaSuggestion,
  ParseSuggestionsFromConfiguration,
  RecomputeTimelineAnchorSeconds,
  ResolveEffectiveTTSSettings,
  ResolveMediaBrandKitPolicy,
  SortByOrderKey,
  ValidateMediaImageRegionAnchor,
  ValidateMediaTimelineRangeAnchor,
  type AudioMediaProjectSpec,
  type AudioProductionBrief,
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
  type MediaBrandKitTTSDefaults,
  type MediaImageRegionAnchor,
  type MediaMasterTimeline,
  type MediaNarrationLineMeta,
  type MediaProjectSpec,
  type MediaSlottedBeatModuleSpec,
  type MediaSourceRef,
  type MediaSpeakerSpec,
  type MediaTimelineRangeAnchor,
  type MediaStudioSuggestionItem,
  type MediaTTSModelOption,
  type MediaTTSSettings,
  type MediaVideoFormat,
  type NormalizedMediaSuggestion,
  type VideoMediaProjectSpec,
} from '@memberjunction/artifacts-core';
import {
  MJMediaStudioController,
  type MediaStudioControllerOptions,
  type MediaTTSVoicePreviewRequest,
} from '@memberjunction/artifacts-core/dom';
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
  ApplyThreadResolvedState,
  ParseAnchorMetadataRecord,
  ReadThreadResolvedState,
} from '../../../utils/artifact-comment-sync.util';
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
  ComputeContainedImageRect,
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
  ResolveTimelineCommentAnchorAtPlayhead,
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
const DRAFT_COMMIT_DEBOUNCE_MS = 450; // 450ms debounce before committing free-text/number draft edits to the host
const UNRENDERED_PASSTHROUGH_STATUSES: ReadonlySet<string> = new Set([
  'rendering',
  'blocked',
  'failed',
]);

/**
 * Unified reusable L2 `<mj-media-studio>` workspace supporting all three Media artifact modalities:
 * - **Image Production**: multi-variant gallery, hero preview, side-by-side compare, Creative Brief &
 *   Prompt/Edit composer (Generate/Variation/Inpaint/Restyle + lineage history), normalized `[0..1]`
 *   region-pinned `@Agent` comments (`ImageRegion`), Suggesting View prompt diff banner, Brand Kit picker,
 *   and 1-click Publish Image modal.
 * - **Video Production**: integrated `<mj-storage-media-player>` with WebVTT captions & transcript,
 *   format switcher, beat strip + typed zero-LLM slot inspector (`SlotSchema`/`SlotValues`),
 *   timecode-anchored `@Agent` comments (`TimelineRange`), Brand Kit badge/picker, source picker,
 *   1-click Publish Video / Audio Cut modal, and `'Open in Media Studio'` host callback.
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
export class MediaStudioComponent extends BaseAngularComponent implements OnInit, AfterViewInit, DoCheck, OnDestroy {
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly pageService = inject(ArtifactPagePublishService);
  private readonly publishService = inject(MediaStudioPublishService);
  private readonly collabService = inject(DocumentCollaborationService, { optional: true });

  private static nextProviderScopeId = 1;
  private static readonly providerScopeIds = new WeakMap<object, number>();
  private initialized = false;
  private destroyed = false;
  private assetMintSeq = 0;
  private trackHydrateSeq = 0;
  private signedMediaError: string | null = null;
  private signedMediaErrorRetryCount = 0;
  private commentLoadSeq = 0;
  private publishGovernanceSeq = 0;
  private draftCommitTimer: ReturnType<typeof setTimeout> | null = null;
  private hasPendingDraftCommit = false;
  private selfCommittedContents = new Set<string>();
  private lastLoadedArtifactId: string | null = null;

  private _artifactVersion: MJArtifactVersionEntity | null = null;
  private _artifactTypeName: string | null = null;
  private _readonly = false;
  private _brandKitName: string | null = null;
  private _navigationAnchor: ArtifactNavigationAnchor | null = null;
  private _viewMode: ArtifactViewerViewMode = 'edit';
  private _activeBrandKitsOverride: MediaBrandKitCandidate[] | null = null;

  @ViewChild('studioHost', { static: true }) private studioHostRef?: ElementRef<HTMLDivElement>;
  @ViewChild('storagePlayer') public StoragePlayer?: MJStorageMediaPlayerComponent;
  private studioController: MJMediaStudioController | null = null;
  private studioMounted = false;
  private ttsCatalogModels: MediaTTSModelOption[] = [];
  private ttsLoading = false;
  private ttsPreviewingKey: string | null = null;
  private ttsStatusMessage: string | null = null;
  private ttsStatusIsError = false;
  private ttsPreviewAudio: HTMLAudioElement | null = null;
  private ttsPreviewUrl: string | null = null;
  private ttsPreviewSeq = 0;
  private resolvedPlayerTracks: MediaTrack[] = [];
  private lastTrackFileKey = '';
  @ViewChild('heroImage') public HeroImageRef?: ElementRef<HTMLImageElement>;
  @ViewChild('heroStage') public HeroStageRef?: ElementRef<HTMLElement>;

  @Input() ShowOpenInStudioButton = true;
  @Input() EnvironmentID = '';
  /**
   * Explicitly advertises whether the enclosing host handles image generation requests
   * (`GenerationRequested`). When `null` (default), auto-detects `GenerationRequested.observed`.
   */
  @Input() CanRunGeneration: boolean | null = null;

  @Input()
  public get ArtifactVersion(): MJArtifactVersionEntity | null {
    return this._artifactVersion;
  }
  public set ArtifactVersion(value: MJArtifactVersionEntity | null) {
    if (value !== this._artifactVersion) {
      if (this.isSelfOriginatedVersionUpdate(value)) {
        if (typeof value?.Content === 'string') {
          this.selfCommittedContents.delete(value.Content);
        }
        this._artifactVersion = value;
        this.cdr.markForCheck();
        return;
      }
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
  public CompletedCut: MediaStudioPublishResult | null = null;
  public PageResult: PublishArtifactToPageOutput | null = null;
  public PublishMetadata: MediaStudioPublishMetadata | null = null;
  public IsLoadingPublishGovernance = false;
  public IsPublishGovernanceVerified = false;
  public IsPublishing = false;
  public PublishError: string | null = null;
  public LastPublishBanner: string | null = null;
  public ShowSourcePicker = false;
  public StatusNotice: string | null = null;
  public CurrentPlayheadMs = 0;
  public HeroOverlayBounds: {
    OffsetLeft: number;
    OffsetTop: number;
    Width: number;
    Height: number;
  } | null = null;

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
  private pendingRenderAfterBrandKitPick = false;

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
  public readonly VideoBriefFormats: readonly MediaVideoFormat[] = ['16:9', '9:16', '1:1'];
  public readonly VideoCaptionModes: ReadonlyArray<VideoMediaProjectSpec['Video']['CaptionsMode']> = ['Burned', 'Sidecar', 'None'];
  public AvailableVideoFormats: MediaVideoFormat[] = [];
  public SelectedVideoFormat: MediaVideoFormat = '16:9';
  public BeatStripItems: VideoBeatStripItem[] = [];
  public SelectedBeatID: string | null = null;
  public SlotValidationErrors: string[] = [];
  public InlineVideoTracks: MediaTrack[] = [];

  // Audio Production state
  public readonly AudioFormatStyles: ReadonlyArray<{
    Value: NonNullable<AudioProductionBrief['FormatStyle']>;
    Label: string;
  }> = [
    { Value: 'briefing', Label: 'Executive Briefing' },
    { Value: 'executive-summary', Label: 'Executive Summary' },
    { Value: 'podcast', Label: 'Podcast' },
    { Value: 'narration', Label: 'Narration' },
    { Value: 'custom', Label: 'Custom' },
  ];
  public readonly AudioOutputFormats: readonly ('mp3' | 'wav')[] = ['mp3', 'wav'];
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

  ngAfterViewInit(): void {
    this.mountStudioController();
    void this.hydrateTTSCatalog();
    void this.hydrateSignedPlayerTracks();
  }

  ngDoCheck(): void {
    this.syncStudioController();
    void this.hydrateSignedPlayerTracks();
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.assetMintSeq++;
    this.trackHydrateSeq++;
    this.publishGovernanceSeq++;
    this.clearPendingDraftCommitTimer();
    this.stopTTSPreviewAudio();
    this.studioController?.Destroy();
    this.studioController = null;
    this.studioMounted = false;
  }

  @HostListener('window:resize')
  public OnWindowResize(): void {
    this.recomputeHeroOverlayBounds();
  }

  public get IsGenerationAvailable(): boolean {
    if (this._readonly) {
      return false;
    }
    if (this.CanRunGeneration !== null) {
      return this.CanRunGeneration;
    }
    return this.GenerationRequested.observed;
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

  public get HasPlayableImage(): boolean {
    if (!this.ImageSpec) {
      return false;
    }
    return GetActiveImageVariants(this.ImageSpec).some((v) =>
      Boolean(v.FileID && !v.FileID.startsWith('inline:')),
    );
  }

  public get HasPlayableVideo(): boolean {
    return Boolean(this.SelectedVideoFileID || this.InlineVideoTracks.length > 0);
  }

  public get HasPlayableAudio(): boolean {
    return Boolean(this.AudioFileID);
  }

  public get HasPlayableMedia(): boolean {
    if (!this.Spec) {
      return false;
    }
    if (this.Spec.MediaKind === 'image') {
      return this.HasPlayableImage;
    }
    if (this.Spec.MediaKind === 'audio') {
      return this.HasPlayableAudio;
    }
    return this.HasPlayableVideo;
  }

  public get CanRequestDirectRender(): boolean {
    return this.IsGenerationAvailable;
  }

  public get CanJumpToRenderInStudio(): boolean {
    return !this._readonly && !this.IsGenerationAvailable && this.ShowOpenInStudioButton;
  }

  public get RenderActionLabel(): string {
    if (this.MediaKind === 'image') {
      return this.HasPlayableImage ? 'Regenerate Image' : 'Generate Image';
    }
    if (this.MediaKind === 'audio') {
      return this.HasPlayableAudio ? 'Re-render Audio' : 'Render Audio';
    }
    return this.HasPlayableVideo ? 'Re-render Video' : 'Render Video';
  }

  public get RenderActionIcon(): string {
    return this.MediaKind === 'image' ? 'fa-solid fa-wand-magic-sparkles' : 'fa-solid fa-play';
  }

  public get StatusText(): string {
    if (!this.Spec) {
      return '';
    }
    if (this.Spec.MediaKind === 'video') {
      const rawStatus = (this.Spec.Video.Status ?? '').trim();
      if (!this.HasPlayableVideo) {
        return rawStatus && UNRENDERED_PASSTHROUGH_STATUSES.has(rawStatus.toLowerCase())
          ? rawStatus
          : 'Draft';
      }
      return rawStatus.toLowerCase() === 'delivered' ? rawStatus : 'Rendered';
    }
    if (this.Spec.MediaKind === 'image') {
      if (!this.HasPlayableImage) {
        return 'Draft';
      }
      const variants = GetActiveImageVariants(this.Spec);
      if (variants.some((v) => v.IsPublished && Boolean(v.FileID && !v.FileID.startsWith('inline:')))) {
        return 'Published';
      }
      return 'Rendered';
    }
    return this.HasPlayableAudio ? 'Rendered' : 'Draft';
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

  public get BrandKitTTSDefaults(): MediaBrandKitTTSDefaults | null {
    const policy = this.BrandKitPolicy;
    if (!policy || (policy.Mode !== 'pinned' && policy.Mode !== 'auto-applied')) {
      return this.BrandKitVoiceTone ? { VoiceTone: this.BrandKitVoiceTone } : null;
    }
    const resolvedKit = policy.BrandKit as Partial<ResolvedBrandKit>;
    const voice = resolvedKit.Voice;
    const settings = voice?.Settings;
    const readNum = (key: string): number | undefined => {
      const val = settings?.[key];
      return typeof val === 'number' && Number.isFinite(val) ? val : undefined;
    };
    const readBool = (key: string): boolean | undefined => {
      const val = settings?.[key];
      return typeof val === 'boolean' ? val : undefined;
    };
    const rawInstructions = settings?.['instructions'];
    const similarityBoost = readNum('similarity_boost') ?? readNum('similarityBoost');
    const useSpeakerBoost = readBool('use_speaker_boost') ?? readBool('useSpeakerBoost');
    return {
      BrandKitID: policy.BrandKit.BrandKit.ID,
      BrandKitName: policy.BrandKit.BrandKit.Name || undefined,
      ...(voice?.Provider ? { Provider: voice.Provider, TTSVendorName: voice.Provider } : {}),
      ...(voice?.VoiceID ? { VoiceID: voice.VoiceID } : {}),
      ...(readNum('speed') !== undefined ? { Speed: readNum('speed') } : {}),
      ...(readNum('stability') !== undefined ? { Stability: readNum('stability') } : {}),
      ...(similarityBoost !== undefined ? { SimilarityBoost: similarityBoost } : {}),
      ...(readNum('style') !== undefined ? { Style: readNum('style') } : {}),
      ...(useSpeakerBoost !== undefined ? { UseSpeakerBoost: useSpeakerBoost } : {}),
      ...(typeof rawInstructions === 'string' && rawInstructions.trim()
        ? { Instructions: rawInstructions.trim() }
        : {}),
      ...(this.BrandKitVoiceTone ? { VoiceTone: this.BrandKitVoiceTone } : {}),
    };
  }

  public get ActiveTTSSettings(): MediaTTSSettings | null {
    if (this.AudioSpec) {
      return this.AudioSpec.Audio.NarrationSettings ?? null;
    }
    if (this.VideoSpec) {
      return this.VideoSpec.Video.NarrationSettings ?? null;
    }
    return null;
  }

  public get HeaderVoiceSummary(): string | null {
    if (this.MediaKind === 'image') {
      return null;
    }
    const settings = this.ActiveTTSSettings;
    if (settings && (settings.TTSModelName || settings.VoiceName || settings.VoiceID)) {
      return FormatTTSSelectionSummary(
        ResolveEffectiveTTSSettings(settings, this.BrandKitTTSDefaults, []),
      );
    }
    if (this.AudioSpec && this.AudioSpeakers.length > 0) {
      const primary = this.AudioSpeakers[0];
      return `${primary.TTSModelName || primary.Provider || 'TTS'} · ${primary.VoiceName || primary.VoiceID}`;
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
    const specAnnotations = Object.values(imgSpec.Image.RegionAnnotations ?? {}).filter(
      (a) => a && IsMediaRecordActive(a.DeletedAt) && a.VariantID === activeId,
    );
    const merged: ImageRegionAnnotation[] = [...specAnnotations];
    const seenConversationIds = new UUIDSet(
      merged.map((ann) => ann.ConversationID).filter((id): id is string => Boolean(id)),
    );
    for (const thread of this.CommentThreads) {
      if (thread.Anchor.AnchorType !== 'ImageRegion' || thread.Anchor.VariantID !== activeId) {
        continue;
      }
      const anchor = thread.Anchor;
      const alreadyPresent =
        (thread.ConversationID ? seenConversationIds.Has(thread.ConversationID) : false) ||
        merged.some(
          (ann) => Math.abs(ann.X - anchor.X) < 0.002 && Math.abs(ann.Y - anchor.Y) < 0.002,
        );
      if (!alreadyPresent) {
        if (thread.ConversationID) {
          seenConversationIds.Add(thread.ConversationID);
        }
        merged.push({
          AnnotationID: `thread-pin-${thread.ThreadID}`,
          VariantID: anchor.VariantID,
          RenditionID: anchor.RenditionID,
          X: anchor.X,
          Y: anchor.Y,
          Width: anchor.Width,
          Height: anchor.Height,
          Label: anchor.Label,
          Note: thread.Body,
          ConversationID: thread.ConversationID,
          CreatedAt: thread.CreatedAt,
        });
      }
    }
    return merged;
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
    if (this._readonly) {
      return;
    }
    this.BrandKitPickerReason =
      reason ??
      (this.BrandKitPolicy?.Mode === 'selection-required' ? this.BrandKitPolicy.Notice : null);
    this.ShowBrandKitPickerModal = true;
    this.cdr.markForCheck();
  }

  public OnBrandKitSelected(candidate: MediaBrandKitCandidate): void {
    this.ShowBrandKitPickerModal = false;
    this.BrandKitPickerReason = null;
    if (!this.Spec || this._readonly) {
      this.pendingGenerationAfterBrandKitPick = false;
      this.cdr.markForCheck();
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
    } else if (this.pendingRenderAfterBrandKitPick) {
      this.pendingRenderAfterBrandKitPick = false;
      this.executeRenderRequestInternal();
    }
    this.cdr.markForCheck();
  }

  public OnBrandKitPickerCancelled(): void {
    this.ShowBrandKitPickerModal = false;
    this.pendingGenerationAfterBrandKitPick = false;
    this.pendingRenderAfterBrandKitPick = false;
    this.cdr.markForCheck();
  }

  public OpenPublishModal(targetKind?: MediaStudioPublishTargetKind): void {
    if (!this.Spec || this._readonly || this.IsPublishing || this.CompletedCut) {
      return;
    }
    this.PublishError = null;
    this.IsPublishGovernanceVerified = false;
    this.PublishMetadata = BuildMediaPublishMetadata(this.Spec, {
      SelectedVariantID: this.SelectedVariantID,
      SelectedVideoFormat: this.SelectedVideoFormat,
      TargetKind: targetKind,
    });
    this.ShowPublishModal = true;
    this.cdr.markForCheck();
    void this.hydratePublishGovernance(targetKind);
  }

  public OnPublishTargetKindChanged(kind: MediaStudioPublishTargetKind): void {
    if (!this.Spec || this._readonly || this.IsPublishing || this.CompletedCut) {
      return;
    }
    this.PublishError = null;
    this.IsPublishGovernanceVerified = false;
    this.PublishMetadata = BuildMediaPublishMetadata(this.Spec, {
      SelectedVariantID: this.SelectedVariantID,
      SelectedVideoFormat: this.SelectedVideoFormat,
      TargetKind: kind,
    });
    this.cdr.markForCheck();
    void this.hydratePublishGovernance(kind);
  }

  public OnRetryPublishGovernance(): void {
    if (!this.Spec || !this.PublishMetadata || this._readonly || this.IsLoadingPublishGovernance || this.IsPublishing || this.PageResult) {
      return;
    }
    this.PublishError = null;
    this.IsPublishGovernanceVerified = false;
    this.cdr.markForCheck();
    void this.hydratePublishGovernance(this.PublishMetadata.TargetKind);
  }

  private async hydratePublishGovernance(
    targetKind?: MediaStudioPublishTargetKind,
  ): Promise<void> {
    if (!this.Spec || !this.PublishMetadata) {
      return;
    }
    const provider = this.ProviderToUse;
    const currentUser = provider?.CurrentUser;
    const versionId = this._artifactVersion?.ID?.trim();
    if (!provider || !currentUser || !versionId) {
      this.IsLoadingPublishGovernance = false;
      this.IsPublishGovernanceVerified = false;
      this.PublishError =
        'Unable to verify rendition restricted-data governance without a saved version and active user session.';
      this.cdr.markForCheck();
      return;
    }

    const seq = ++this.publishGovernanceSeq;
    const activeTargetKind = targetKind ?? this.PublishMetadata.TargetKind;
    this.IsLoadingPublishGovernance = true;
    this.IsPublishGovernanceVerified = false;
    this.cdr.markForCheck();

    const gov = await this.publishService.LoadPersistedRenditionGovernance({
      Provider: provider,
      CurrentUser: currentUser,
      SourceArtifactVersionID: versionId,
      RenditionID: this.PublishMetadata.RenditionID,
      RecipeKey: this.PublishMetadata.RecipeKey,
      SourceFileID: this.PublishMetadata.SourceFileID,
    });

    if (this.destroyed || seq !== this.publishGovernanceSeq || !this.Spec || !this.ShowPublishModal) {
      return;
    }
    this.IsLoadingPublishGovernance = false;

    if (!gov.Success) {
      this.IsPublishGovernanceVerified = false;
      this.PublishError =
        gov.ErrorMessage || 'Could not verify persisted rendition restricted-data governance.';
      this.cdr.markForCheck();
      return;
    }

    const refreshed = BuildMediaPublishMetadata(this.Spec, {
      SelectedVariantID: this.SelectedVariantID,
      SelectedVideoFormat: this.SelectedVideoFormat,
      TargetKind: activeTargetKind,
      PersistedContainsRestrictedData: gov.ContainsRestrictedData,
    });
    if (gov.RenditionID && !refreshed.RenditionID) {
      refreshed.RenditionID = gov.RenditionID;
    }
    this.IsPublishGovernanceVerified = true;
    this.PublishError = null;
    this.PublishMetadata = refreshed;
    this.cdr.markForCheck();
  }

  public async OnPublishConfirmed(event: MediaPublishConfirmEvent): Promise<void> {
    if (!this.Spec || !this.PublishMetadata || this._readonly || this.IsLoadingPublishGovernance || this.IsPublishing || this.PageResult) {
      return;
    }
    if (!this.IsPublishGovernanceVerified) {
      this.PublishError =
        this.PublishError ||
        'Restricted-data governance verification is required before publishing. Retry governance check first.';
      this.cdr.markForCheck();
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

    const seq = this.publishGovernanceSeq;
    try {
      const result = this.CompletedCut ?? await this.publishService.PublishMediaCut({
        Provider: provider, CurrentUser: currentUser,
        SourceArtifactID: this._artifactVersion?.ArtifactID || this.Spec.ProjectID,
        SourceArtifactVersionID: this._artifactVersion?.ID || '',
        EnvironmentID: this.EnvironmentID || undefined,
        Title: event.Title, Description: event.Description, Metadata: this.PublishMetadata,
      });
      if (this.destroyed || seq !== this.publishGovernanceSeq || this._readonly) return;
      if (!result.Success) throw new Error(result.ErrorMessage || 'Publish failed.');
      if (!this.CompletedCut) this.recordCut(result);
      if (event.Page) await this.publishCutToPage(provider, currentUser, result, event.Page, seq);
      else this.OnPublishCancelled();
    } catch (error) {
      if (!this.destroyed && seq === this.publishGovernanceSeq) {
        const message = error instanceof Error ? error.message : 'Publish failed.';
        this.PublishError = this.CompletedCut ? 'Media published. Retry only the Page step. ' + message : message;
      }
    } finally {
      if (!this.destroyed && seq === this.publishGovernanceSeq) {
        this.IsPublishing = false;
        this.cdr.markForCheck();
      }
    }
  }

  private recordCut(result: MediaStudioPublishResult): void {
    this.CompletedCut = result;
    if (this.Spec?.MediaKind === 'image' && this.SelectedVariantID) {
      const variant = this.Spec.Image.VariantsById[this.SelectedVariantID];
      if (variant) {
        variant.IsPublished = true;
        this.rebuildImageViewModels();
        this.commitCurrentSpec();
      }
    }
    this.LastPublishBanner = `Published "${result.Title}" as a linked ${result.TargetKind} artifact (v${result.ChildVersionNumber ?? 1}).`;
    this.Published.emit(result);
  }

  private async publishCutToPage(provider: IMetadataProvider, user: UserInfo, result: MediaStudioPublishResult,
    options: PagePublishOptions, seq: number): Promise<void> {
    const { ChildArtifactID, ChildArtifactVersionID, RenditionID } = result;
    if (!ChildArtifactID || !ChildArtifactVersionID || !RenditionID) throw new Error('The published media identifiers are incomplete.');
    if (this.destroyed || this._readonly || seq !== this.publishGovernanceSeq || provider !== this.ProviderToUse) return;
    const page = await this.pageService.PublishArtifactToPage(provider, user, {
      ...options, ArtifactID: ChildArtifactID, VersionID: ChildArtifactVersionID, RenditionID,
    });
    if (!this.destroyed && seq === this.publishGovernanceSeq) this.PageResult = page;
  }

  public OnPublishCancelled(): void {
    this.ShowPublishModal = false;
    this.CompletedCut = null;
    this.PageResult = null;
    this.IsPublishGovernanceVerified = false;
    this.PublishError = null;
    this.cdr.markForCheck();
  }

  public RequestOpenInVideoStudio(openCopilot = false): void {
    if (!this.Spec) {
      return;
    }
    this.FlushPendingSpecCommit();
    this.OpenInVideoStudio.emit({
      ArtifactID: this._artifactVersion?.ArtifactID || this.Spec.ProjectID,
      ArtifactVersionID: this._artifactVersion?.ID || undefined,
      MediaKind: this.Spec.MediaKind,
      Title: this.Spec.Title || this._artifactVersion?.Name || this.KindLabel,
      ...(openCopilot ? { OpenCopilot: true } : {}),
    });
  }

  public OpenSourcePicker(): void {
    this.ShowSourcePicker = true;
    this.cdr.markForCheck();
  }

  public async OnSourceSelected(event: UniversalEmbedSelectionEvent): Promise<void> {
    this.ShowSourcePicker = false;
    if (!this.Spec || this._readonly) {
      return;
    }
    const nowTag = Date.now().toString(36);
    const existingSourceKeys = Object.values(this.Spec.SourcesById ?? {})
      .map((s) => s.OrderKey)
      .filter((k): k is string => Boolean(k))
      .sort(CompareOrderKeys);
    const nextSourceOrderKey = this.safeGenerateOrderKeyAfter(
      existingSourceKeys[existingSourceKeys.length - 1] ?? null,
    );

    const existingBindingKeys = Object.values(this.Spec.DataBindingsById ?? {})
      .map((b) => b.OrderKey)
      .filter((k): k is string => Boolean(k))
      .sort(CompareOrderKeys);
    const nextBindingOrderKey = this.safeGenerateOrderKeyAfter(
      existingBindingKeys[existingBindingKeys.length - 1] ?? null,
    );

    const activeBeat = this.SelectedBeat;

    if (event.Spec.SourceKind === 'saved_query') {
      const bindingId = `bind-qry-${nowTag}`;
      const sourceId = `src-qry-${nowTag}`;
      this.Spec.DataBindingsById[bindingId] = {
        BindingID: bindingId,
        OrderKey: nextBindingOrderKey,
        Key: bindingId,
        SourceKind: 'Query',
        QueryID: event.Spec.TargetId,
        Label: event.Label,
      };
      this.Spec.SourcesById[sourceId] = {
        SourceID: sourceId,
        OrderKey: nextSourceOrderKey,
        Kind: 'query',
        Label: event.Label,
        AssetKind: event.QueryName || 'Query',
        Provenance: 'Supplied',
        Usage: `Query binding (${event.Spec.TargetId})`,
      };
      if (activeBeat) {
        const dataRefs = Array.isArray(activeBeat.DataRefs) ? activeBeat.DataRefs : [];
        if (!dataRefs.includes(bindingId)) {
          activeBeat.DataRefs = [...dataRefs, bindingId];
        }
      }
      this.StatusNotice = `Added query "${event.Label}" to Media production data bindings.`;
      this.commitCurrentSpec();
      this.cdr.markForCheck();
      return;
    }

    if (event.Spec.SourceKind === 'user_view' || event.Spec.SourceKind === 'entity_records') {
      const bindingId = `bind-view-${nowTag}`;
      const sourceId = `src-view-${nowTag}`;
      const entityName = (event.EntityName ?? '').trim() || undefined;
      this.Spec.DataBindingsById[bindingId] = {
        BindingID: bindingId,
        OrderKey: nextBindingOrderKey,
        Key: bindingId,
        SourceKind: 'View',
        ...(entityName ? { EntityName: entityName } : {}),
        Parameters: {
          ViewID: event.Spec.TargetId,
          ...(event.ViewName ? { ViewName: event.ViewName } : {}),
          ...(event.ViewTypeID ? { ViewTypeID: event.ViewTypeID } : {}),
        },
        Label: event.Label,
      };
      this.Spec.SourcesById[sourceId] = {
        SourceID: sourceId,
        OrderKey: nextSourceOrderKey,
        Kind: 'view',
        Label: event.Label,
        AssetKind: event.ViewTypeName || 'View',
        Provenance: 'Supplied',
        Usage: `View binding (${event.Spec.TargetId})`,
      };
      if (activeBeat) {
        const dataRefs = Array.isArray(activeBeat.DataRefs) ? activeBeat.DataRefs : [];
        if (!dataRefs.includes(bindingId)) {
          activeBeat.DataRefs = [...dataRefs, bindingId];
        }
      }
      this.StatusNotice = `Added view "${event.Label}" to Media production data bindings.`;
      this.commitCurrentSpec();
      this.cdr.markForCheck();
      return;
    }

    if (event.Spec.SourceKind === 'artifact') {
      const resolvedVersionId = await this.resolveArtifactVersionIdForPull(
        event.Spec.TargetId,
        event.Spec.VersionId,
      );
      if (this.destroyed || !this.Spec) {
        return;
      }
      if (!resolvedVersionId) {
        this.StatusNotice = `Could not pull "${event.Label}": no saved Artifact Version was found.`;
        this.cdr.markForCheck();
        return;
      }
      const sourceId = `src-art-${nowTag}`;
      this.Spec.SourcesById[sourceId] = {
        SourceID: sourceId,
        OrderKey: nextSourceOrderKey,
        Kind: 'artifact',
        Label: event.Label,
        ArtifactVersionID: resolvedVersionId,
        AssetKind: event.ArtifactTypeName || 'artifact',
        Provenance: 'Supplied',
        Usage: `Referenced from ${event.Subtitle || event.Spec.SourceKind}`,
      };
      if (activeBeat) {
        const refs = Array.isArray(activeBeat.AssetRefs) ? activeBeat.AssetRefs : [];
        if (!refs.includes(sourceId)) {
          activeBeat.AssetRefs = [...refs, sourceId];
        }
      }
      this.StatusNotice = `Added "${event.Label}" to Media production sources.`;
      this.commitCurrentSpec();
      this.cdr.markForCheck();
      return;
    }

    const sourceId = `src-${nowTag}`;
    this.Spec.SourcesById[sourceId] = {
      SourceID: sourceId,
      OrderKey: nextSourceOrderKey,
      Kind: 'other',
      Label: event.Label,
      AssetKind: event.ComponentName || event.Spec.SourceKind,
      Provenance: 'Supplied',
      Usage: `Referenced from ${event.Subtitle || event.Spec.SourceKind} (${event.Spec.TargetId})`,
    };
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

  private async resolveArtifactVersionIdForPull(
    artifactId: string,
    explicitVersionId: string | null | undefined,
  ): Promise<string | null> {
    if (explicitVersionId?.trim()) {
      return explicitVersionId.trim();
    }
    const cleanArtifactId = (artifactId ?? '').trim();
    const provider = this.ProviderToUse;
    if (!cleanArtifactId || !provider) {
      return null;
    }
    try {
      const rv = RunView.FromMetadataProvider(provider);
      const res = await rv.RunView<{ ID: string }>(
        {
          EntityName: 'MJ: Artifact Versions',
          ExtraFilter: `ArtifactID='${EscapeSQLString(cleanArtifactId)}'`,
          OrderBy: 'VersionNumber DESC',
          Fields: ['ID'],
          MaxRows: 1,
          ResultType: 'simple',
        },
        provider.CurrentUser,
      );
      if (!res.Success || !Array.isArray(res.Results) || res.Results.length === 0) {
        return null;
      }
      const id = res.Results[0]?.ID?.trim();
      return id || null;
    } catch (err) {
      LogError(err);
      return null;
    }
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
    if (!this.Spec || this._readonly) {
      return;
    }
    this.updateSuggestionStatus(suggestion, 'Rejected');
    this.commitCurrentSpec();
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
    this.HeroOverlayBounds = null;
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

  public OnHeroImageLoaded(): void {
    this.recomputeHeroOverlayBounds();
  }

  public OnHeroCanvasClick(event: MouseEvent): void {
    if (!this.IsPinCommentMode && !event.shiftKey) {
      return;
    }
    const target = event.currentTarget as HTMLElement | null;
    if (!target) {
      return;
    }

    const imgEl =
      this.HeroImageRef?.nativeElement ??
      (target.querySelector('img.ms-hero-img') as HTMLImageElement | null);
    let bounds: { Left: number; Top: number; Width: number; Height: number };

    if (imgEl) {
      const imgRect = imgEl.getBoundingClientRect();
      if (imgRect.width <= 0 || imgRect.height <= 0) {
        return;
      }
      const natW = imgEl.naturalWidth || this.SelectedVariantCard?.Variant.Width || 0;
      const natH = imgEl.naturalHeight || this.SelectedVariantCard?.Variant.Height || 0;
      bounds = ComputeContainedImageRect(imgRect, natW, natH);
      this.recomputeHeroOverlayBounds();
    } else {
      const rect = target.getBoundingClientRect();
      bounds = { Left: rect.left, Top: rect.top, Width: rect.width, Height: rect.height };
    }

    if (bounds.Width <= 0 || bounds.Height <= 0) {
      return;
    }
    if (
      event.clientX < bounds.Left ||
      event.clientX > bounds.Left + bounds.Width ||
      event.clientY < bounds.Top ||
      event.clientY > bounds.Top + bounds.Height
    ) {
      return;
    }

    const x = Math.max(
      0,
      Math.min(1, Number(((event.clientX - bounds.Left) / bounds.Width).toFixed(4))),
    );
    const y = Math.max(
      0,
      Math.min(1, Number(((event.clientY - bounds.Top) / bounds.Height).toFixed(4))),
    );
    this.PendingRegionPin = { X: x, Y: y };
    this.CommentError = null;
    this.cdr.markForCheck();
  }

  private recomputeHeroOverlayBounds(): void {
    const imgEl = this.HeroImageRef?.nativeElement;
    const stageEl = this.HeroStageRef?.nativeElement;
    if (!imgEl || !stageEl) {
      if (this.HeroOverlayBounds !== null) {
        this.HeroOverlayBounds = null;
        this.cdr.markForCheck();
      }
      return;
    }
    const imgRect = imgEl.getBoundingClientRect();
    const stageRect = stageEl.getBoundingClientRect();
    if (imgRect.width <= 0 || imgRect.height <= 0) {
      return;
    }
    const natW = imgEl.naturalWidth || this.SelectedVariantCard?.Variant.Width || 0;
    const natH = imgEl.naturalHeight || this.SelectedVariantCard?.Variant.Height || 0;
    const contained = ComputeContainedImageRect(imgRect, natW, natH);
    if (contained.Width <= 0 || contained.Height <= 0) {
      return;
    }
    this.HeroOverlayBounds = {
      OffsetLeft: Number((contained.Left - stageRect.left).toFixed(2)),
      OffsetTop: Number((contained.Top - stageRect.top).toFixed(2)),
      Width: Number(contained.Width.toFixed(2)),
      Height: Number(contained.Height.toFixed(2)),
    };
    this.cdr.markForCheck();
  }

  public SelectRegionAnnotation(annotation: ImageRegionAnnotation): void {
    this.SelectedAnnotationID = annotation.AnnotationID;
    const matchingThread = this.CommentThreads.find(
      (t) =>
        (annotation.ConversationID && t.ConversationID
          ? UUIDsEqual(annotation.ConversationID, t.ConversationID)
          : false) ||
        (t.Anchor.AnchorType === 'ImageRegion' &&
          t.Anchor.VariantID === annotation.VariantID &&
          Math.abs(t.Anchor.X - annotation.X) < 0.005 &&
          Math.abs(t.Anchor.Y - annotation.Y) < 0.005),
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

  public RequestRender(): void {
    if (!this.Spec || this._readonly) {
      return;
    }
    this.FlushPendingSpecCommit();
    if (!this.IsGenerationAvailable) {
      if (this.ShowOpenInStudioButton) {
        this.RequestOpenInVideoStudio(true);
      } else {
        this.StatusNotice =
          'Rendering requires an active Media Studio agent host. Open in Media Studio to render this production.';
        this.cdr.markForCheck();
      }
      return;
    }
    if (this.BrandKitPolicy?.Mode === 'selection-required') {
      this.pendingRenderAfterBrandKitPick = true;
      this.OpenBrandKitPicker(this.BrandKitPolicy.Notice);
      return;
    }
    this.executeRenderRequestInternal();
  }

  private executeRenderRequestInternal(): void {
    if (!this.Spec || this._readonly || !this.IsGenerationAvailable) {
      return;
    }
    if (this.Spec.MediaKind === 'image') {
      if (!this.DraftPrompt.trim()) {
        const brief = this.Spec.Image.CreativeBrief;
        this.DraftPrompt =
          brief.Objective?.trim() || brief.Subject?.trim() || this.Spec.Title || 'Generate image variant';
      }
      this.submitImageIterationInternal();
      return;
    }

    const requestId = `render-${Date.now().toString(36)}`;
    const prompt = this.buildTimelineRenderPrompt(this.Spec);
    this.GenerationRequested.emit({
      ArtifactID: this._artifactVersion?.ArtifactID || this.Spec.ProjectID,
      MediaKind: this.Spec.MediaKind,
      EditMode: 'generate',
      Prompt: prompt,
      BrandKitID: this.Spec.BrandKitID,
      IterationID: requestId,
    });
    const mediaWord = this.Spec.MediaKind === 'audio' ? 'audio' : 'video';
    this.StatusNotice = `Queued ${mediaWord} render request (${requestId}) for Media Studio agent.`;
    this.cdr.markForCheck();
  }

  private buildTimelineRenderPrompt(spec: VideoMediaProjectSpec | AudioMediaProjectSpec): string {
    if (spec.MediaKind === 'video') {
      const brief = spec.Video.Brief;
      return (
        brief.OneSentence?.trim() ||
        brief.Purpose?.trim() ||
        spec.Title ||
        'Render video production'
      );
    }
    return spec.Audio.Brief.Objective?.trim() || spec.Title || 'Render audio briefing';
  }

  public SubmitImagePrompt(): void {
    if (!this.ImageSpec || this._readonly) {
      return;
    }
    if (!this.IsGenerationAvailable) {
      this.StatusNotice =
        'Image generation is unavailable in this host. Open in Media Studio or mention @Agent in a comment.';
      this.cdr.markForCheck();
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

  public OnImageBriefFieldDraftChange(): void {
    if (!this.ImageSpec || this._readonly) {
      return;
    }
    this.scheduleDebouncedSpecCommit();
    this.cdr.markForCheck();
  }

  public get VideoBriefDurationSeconds(): number {
    const ticks = this.VideoSpec?.Video.Brief.TargetDurationTicks ?? 30 * MEDIA_TICKS_PER_SECOND;
    const tps = this.VideoSpec?.TimebaseTicksPerSecond || MEDIA_TICKS_PER_SECOND;
    return Math.max(5, Math.round(ticks / tps));
  }

  public IsVideoBriefFormatSelected(format: MediaVideoFormat): boolean {
    return Boolean(this.VideoSpec?.Video.Brief.Formats?.includes(format));
  }

  public ToggleVideoBriefFormat(format: MediaVideoFormat): void {
    const vidSpec = this.VideoSpec;
    if (!vidSpec || this._readonly) {
      return;
    }
    const current = Array.isArray(vidSpec.Video.Brief.Formats) ? [...vidSpec.Video.Brief.Formats] : [];
    if (current.includes(format)) {
      if (current.length <= 1) {
        return;
      }
      vidSpec.Video.Brief.Formats = current.filter((f) => f !== format);
    } else {
      vidSpec.Video.Brief.Formats = [...current, format];
    }
    if (vidSpec.Video.Deliverables) {
      vidSpec.Video.Deliverables.Formats = [...vidSpec.Video.Brief.Formats];
    }
    this.StatusNotice = `Updated target formats (${vidSpec.Video.Brief.Formats.join(', ')}).`;
    this.commitCurrentSpec();
    this.cdr.markForCheck();
  }

  public OnVideoBriefDurationChange(rawValue: string | number | null): void {
    const vidSpec = this.VideoSpec;
    if (!vidSpec || this._readonly) {
      return;
    }
    const numeric = typeof rawValue === 'number' ? rawValue : Number(rawValue);
    if (!Number.isFinite(numeric)) {
      return;
    }
    const clampedSeconds = Math.max(5, Math.min(300, Math.round(numeric)));
    const tps = vidSpec.TimebaseTicksPerSecond || MEDIA_TICKS_PER_SECOND;
    vidSpec.Video.Brief.TargetDurationTicks = clampedSeconds * tps;
    this.scheduleDebouncedSpecCommit();
    this.cdr.markForCheck();
  }

  public OnVideoBriefFieldDraftChange(): void {
    if (!this.VideoSpec || this._readonly) {
      return;
    }
    this.scheduleDebouncedSpecCommit();
    this.cdr.markForCheck();
  }

  public OnAudioBriefFieldDraftChange(): void {
    if (!this.AudioSpec || this._readonly) {
      return;
    }
    this.scheduleDebouncedSpecCommit();
    this.cdr.markForCheck();
  }

  public CommitAudioBriefChange(): void {
    if (!this.AudioSpec || this._readonly) {
      return;
    }
    this.commitCurrentSpec();
    this.cdr.markForCheck();
  }

  private submitImageIterationInternal(): void {
    const imgSpec = this.ImageSpec;
    if (!imgSpec || this._readonly || !this.IsGenerationAvailable) {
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

    this.StatusNotice = `Queued ${this.PromptEditMode} request (${iterationId}) for studio agent.`;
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
      (this.StoragePlayer ?? this.studioController)?.SeekToMs(targetMs);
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

  public OnSlotDraftChange(slot: MediaBeatSlotDefinition, rawValue: unknown): void {
    this.applyBeatSlotValue(slot, rawValue, false);
  }

  public UpdateBeatSlotValue(slot: MediaBeatSlotDefinition, rawValue: unknown): void {
    this.applyBeatSlotValue(slot, rawValue, true);
  }

  private applyBeatSlotValue(
    slot: MediaBeatSlotDefinition,
    rawValue: unknown,
    commitImmediately: boolean,
  ): void {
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
    if (commitImmediately) {
      this.commitCurrentSpec();
    } else {
      this.scheduleDebouncedSpecCommit();
    }
    this.cdr.markForCheck();
  }

  public OnBeatOnScreenTextDraftChange(index: number, nextValue: string): void {
    this.applyBeatOnScreenText(index, nextValue, false);
  }

  public UpdateBeatOnScreenText(index: number, nextValue: string): void {
    this.applyBeatOnScreenText(index, nextValue, true);
  }

  private applyBeatOnScreenText(
    index: number,
    nextValue: string,
    commitImmediately: boolean,
  ): void {
    const beat = this.SelectedBeat;
    if (!beat || this._readonly) {
      return;
    }
    const next = [...(beat.OnScreenText ?? [])];
    next[index] = nextValue;
    beat.OnScreenText = next;
    if (commitImmediately) {
      this.commitCurrentSpec();
    } else {
      this.scheduleDebouncedSpecCommit();
    }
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

  public OnAudioLineTextDraftChange(lineId: string, nextText: string): void {
    this.applyAudioLineText(lineId, nextText, false);
  }

  public UpdateAudioLineText(lineId: string, nextText: string): void {
    this.applyAudioLineText(lineId, nextText, true);
  }

  private applyAudioLineText(
    lineId: string,
    nextText: string,
    commitImmediately: boolean,
  ): void {
    if (!this.AudioSpec || this._readonly) {
      return;
    }
    this.AudioSpec.Audio.NarrationLinesById[lineId] = nextText;
    this.rebuildTimelineAndDerivedViews();
    if (commitImmediately) {
      this.commitCurrentSpec();
    } else {
      this.scheduleDebouncedSpecCommit();
    }
    this.cdr.markForCheck();
  }

  public FlushPendingSpecCommit(): void {
    if (!this.hasPendingDraftCommit) {
      return;
    }
    this.clearPendingDraftCommitTimer();
    this.commitCurrentSpec();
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
    const ns = aSpec.Audio.NarrationSettings;
    const speakerId = `spk-${Date.now().toString(36)}`;
    aSpec.Audio.SpeakersById[speakerId] = {
      SpeakerID: speakerId,
      Name: this.NewSpeakerName.trim(),
      Role: 'Host',
      Provider: ns?.TTSVendorName?.trim() || 'OpenAI',
      VoiceID: this.NewSpeakerVoiceID.trim() || ns?.VoiceID?.trim() || 'coral',
      ...(ns?.TTSModelID ? { TTSModelID: ns.TTSModelID } : {}),
      ...(ns?.TTSModelName ? { TTSModelName: ns.TTSModelName } : {}),
      ...(ns?.TTSVendorID ? { TTSVendorID: ns.TTSVendorID } : {}),
      ...(ns?.TTSVendorName ? { TTSVendorName: ns.TTSVendorName } : {}),
    };
    this.NewSpeakerName = '';
    this.NewSpeakerVoiceID = '';
    this.commitCurrentSpec();
    this.cdr.markForCheck();
  }

  public OnVideoNarrationToggleChange(event: Event): void {
    const input = event.target as HTMLInputElement | null;
    if (input) {
      this.ToggleVideoNarrationEnabled(input.checked);
    }
  }

  public ToggleVideoNarrationEnabled(enabled: boolean): void {
    const vSpec = this.VideoSpec;
    if (!vSpec || this._readonly) {
      return;
    }
    vSpec.Video.NarrationEnabled = enabled;
    this.commitCurrentSpec();
    this.cdr.markForCheck();
  }

  public UpdateVideoCaptionsMode(mode: VideoMediaProjectSpec['Video']['CaptionsMode']): void {
    const vSpec = this.VideoSpec;
    if (!vSpec || this._readonly) {
      return;
    }
    vSpec.Video.CaptionsMode = mode;
    this.commitCurrentSpec();
    this.cdr.markForCheck();
  }

  public OnVideoTTSSettingsChange(next: MediaTTSSettings): void {
    const vSpec = this.VideoSpec;
    if (!vSpec || this._readonly) {
      return;
    }
    vSpec.Video.NarrationSettings = { ...next };
    const existingSpeaker =
      vSpec.Video.SpeakersById['narrator-primary'] ??
      Object.values(vSpec.Video.SpeakersById).find((s) => s && IsMediaRecordActive(s.DeletedAt));
    const speakerId = existingSpeaker?.SpeakerID ?? 'narrator-primary';
    vSpec.Video.SpeakersById[speakerId] = {
      ...(existingSpeaker ?? { SpeakerID: speakerId, Name: 'Primary Narrator', Role: 'Narrator' }),
      Provider: next.TTSVendorName?.trim() || existingSpeaker?.Provider || '',
      VoiceID: next.VoiceID?.trim() || existingSpeaker?.VoiceID || '',
      ...(next.VoiceName ? { VoiceName: next.VoiceName } : {}),
      ...(next.TTSModelID ? { TTSModelID: next.TTSModelID } : {}),
      ...(next.TTSModelName ? { TTSModelName: next.TTSModelName } : {}),
      ...(next.TTSVendorID ? { TTSVendorID: next.TTSVendorID } : {}),
      ...(next.TTSVendorName ? { TTSVendorName: next.TTSVendorName } : {}),
      ...(typeof next.Speed === 'number' ? { SpeakingRate: next.Speed } : {}),
      ...(typeof next.Stability === 'number' ? { Stability: next.Stability } : {}),
      ...(typeof next.SimilarityBoost === 'number' ? { SimilarityBoost: next.SimilarityBoost } : {}),
      ...(typeof next.Style === 'number' ? { Style: next.Style } : {}),
      ...(typeof next.UseSpeakerBoost === 'boolean' ? { UseSpeakerBoost: next.UseSpeakerBoost } : {}),
      ...(next.Instructions !== undefined ? { Instructions: next.Instructions } : {}),
    };
    this.commitCurrentSpec();
    this.cdr.markForCheck();
  }

  public OnAudioTTSSettingsChange(next: MediaTTSSettings): void {
    const aSpec = this.AudioSpec;
    if (!aSpec || this._readonly) {
      return;
    }
    aSpec.Audio.NarrationSettings = { ...next };
    this.commitCurrentSpec();
    this.cdr.markForCheck();
  }

  public OnAudioSpeakersChange(nextSpeakers: MediaSpeakerSpec[]): void {
    const aSpec = this.AudioSpec;
    if (!aSpec || this._readonly) {
      return;
    }
    const nowIso = new Date().toISOString();
    const nextIds = new Set(nextSpeakers.map((s) => s.SpeakerID));
    for (const [id, existing] of Object.entries(aSpec.Audio.SpeakersById)) {
      if (existing && IsMediaRecordActive(existing.DeletedAt) && !nextIds.has(id)) {
        existing.DeletedAt = nowIso;
      }
    }
    for (const spk of nextSpeakers) {
      aSpec.Audio.SpeakersById[spk.SpeakerID] = {
        ...spk,
        DeletedAt: null,
      };
    }
    this.rebuildTimelineAndDerivedViews();
    this.commitCurrentSpec();
    this.cdr.markForCheck();
  }

  // ---------------------------------------------------------------------------
  // Anchored @Agent Comments (ImageRegion & TimelineRange)
  // ---------------------------------------------------------------------------

  public IsSubmittingComment = false;

  public async SubmitAnchoredComment(): Promise<void> {
    if (!this.Spec || this.IsSubmittingComment) {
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
    const thread: MediaStudioCommentThread = {
      ThreadID: `cmt-${Date.now().toString(36)}`,
      AuthorName: authorName,
      Body: body,
      CreatedAt: new Date().toISOString(),
      Resolved: false,
      AgentMentions: mentions,
      Anchor: anchor,
    };

    this.IsSubmittingComment = true;
    this.cdr.markForCheck();
    try {
      // Persist anchored comment separately from the Media spec via MJ: Conversations + MJ: Conversation Details
      if (this._artifactVersion?.ArtifactID?.trim()) {
        const persisted = await this.persistAnchoredMediaThread(thread);
        if (!persisted) {
          this.cdr.markForCheck();
          return;
        }
      }
    } finally {
      this.IsSubmittingComment = false;
      this.cdr.markForCheck();
    }

    // Only mirror region pin into editable spec when NOT readonly; readonly viewers persist comments separately
    if (anchor.AnchorType === 'ImageRegion') {
      if (this.ImageSpec && !this._readonly) {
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
          ...(thread.ConversationID ? { ConversationID: thread.ConversationID } : {}),
          CreatedAt: thread.CreatedAt,
        };
        this.SelectedAnnotationID = annotationId;
        this.rebuildImageViewModels();
        this.commitCurrentSpec();
      }
      this.PendingRegionPin = null;
      this.IsPinCommentMode = false;
    }

    this.CommentThreads = [thread, ...this.CommentThreads];
    this.HighlightedThreadID = thread.ThreadID;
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
        (this.StoragePlayer ?? this.studioController)?.SeekToMs(ms);
      }
    } else if (thread.Anchor.AnchorType === 'ImageRegion') {
      this.SelectedVariantID = thread.Anchor.VariantID;
    }
    this.cdr.markForCheck();
  }

  public async ToggleResolveComment(thread: MediaStudioCommentThread): Promise<void> {
    const previousResolved = thread.Resolved;
    const nextResolved = !previousResolved;
    this.CommentError = null;
    this.CommentThreads = this.CommentThreads.map((t) =>
      t.ThreadID === thread.ThreadID ? { ...t, Resolved: nextResolved } : t,
    );
    this.cdr.markForCheck();

    const conversationId = thread.ConversationID?.trim();
    if (!conversationId) {
      return;
    }
    const provider = this.ProviderToUse;
    const user = provider?.CurrentUser;
    if (!provider || !user) {
      this.revertThreadResolvedState(thread.ThreadID, previousResolved, 'Unable to update comment status: no active user session.');
      return;
    }

    try {
      const conv = await provider.GetEntityObject<MJConversationEntity>('MJ: Conversations', user);
      const loaded = await conv.Load(conversationId);
      if (!loaded) {
        this.revertThreadResolvedState(
          thread.ThreadID,
          previousResolved,
          'Failed to load comment thread to update resolution status.',
        );
        return;
      }
      ApplyThreadResolvedState(conv, nextResolved);
      const saved = await conv.Save();
      if (!saved) {
        const errMsg =
          conv.LatestResult?.CompleteMessage || 'Failed to save comment resolution status.';
        LogError(errMsg);
        this.revertThreadResolvedState(thread.ThreadID, previousResolved, errMsg);
      }
    } catch (err) {
      const errMsg =
        err instanceof Error ? err.message : 'Failed to update comment resolution status.';
      LogError(errMsg);
      this.revertThreadResolvedState(thread.ThreadID, previousResolved, errMsg);
    }
  }

  private revertThreadResolvedState(
    threadId: string,
    previousResolved: boolean,
    errorMessage: string,
  ): void {
    if (this.destroyed) {
      return;
    }
    this.CommentThreads = this.CommentThreads.map((t) =>
      t.ThreadID === threadId ? { ...t, Resolved: previousResolved } : t,
    );
    this.CommentError = errorMessage;
    this.cdr.markForCheck();
  }

  private buildCanonicalAnchorKey(anchor: MediaTimelineRangeAnchor | MediaImageRegionAnchor): string {
    return anchor.AnchorType === 'TimelineRange'
      ? `${anchor.BeatID}:${anchor.StartOffsetTicks}-${anchor.EndOffsetTicks}`
      : `${anchor.VariantID}:${anchor.X},${anchor.Y}`;
  }

  private async persistAnchoredMediaThread(thread: MediaStudioCommentThread): Promise<boolean> {
    const artifactId = this._artifactVersion?.ArtifactID?.trim();
    const provider = this.ProviderToUse;
    const user = provider?.CurrentUser;
    if (!artifactId || !provider || !user) {
      this.CommentError = 'Cannot save comment: metadata provider or user context unavailable.';
      return false;
    }

    const artifactEntityId = provider.EntityByName('MJ: Artifacts')?.ID;
    if (!artifactEntityId) {
      this.CommentError = 'Cannot save comment: MJ: Artifacts entity metadata unavailable.';
      return false;
    }

    try {
      const anchorKey = this.buildCanonicalAnchorKey(thread.Anchor);
      const anchorLabel = this.FormatCommentAnchorBadge(thread) || thread.Anchor.AnchorType;
      const conv = await provider.GetEntityObject<MJConversationEntity>('MJ: Conversations', user);
      conv.NewRecord();
      conv.UserID = user.ID;
      conv.Name = `MediaComment: ${anchorLabel} (${anchorKey})`;
      conv.Description = thread.Body;
      conv.Status = 'Available';
      conv.LinkedEntityID = artifactEntityId;
      conv.LinkedRecordID = artifactId;
      conv.AnchorType = thread.Anchor.AnchorType;
      conv.AnchorKey = anchorKey;
      conv.AnchorMetadata = JSON.stringify({
        ...thread.Anchor,
        status: 'Open',
      });
      ApplyThreadResolvedState(conv, false);

      const convSaved = await conv.Save();
      if (!convSaved || !conv.ID) {
        const msg =
          conv.LatestResult?.CompleteMessage || 'Failed to save anchored comment conversation.';
        LogError(msg);
        this.CommentError = msg;
        return false;
      }

      try {
        const detail = await provider.GetEntityObject<MJConversationDetailEntity>(
          'MJ: Conversation Details',
          user,
        );
        detail.NewRecord();
        detail.ConversationID = conv.ID;
        detail.UserID = user.ID;
        detail.Message = thread.Body;
        detail.Role = 'User';
        const detailSaved = await detail.Save();
        if (!detailSaved) {
          const msg =
            detail.LatestResult?.CompleteMessage || 'Failed to save anchored comment detail.';
          LogError(msg);
          this.CommentError = msg;
          await this.rollbackOrphanedCommentConversation(conv);
          return false;
        }
      } catch (detailErr) {
        await this.rollbackOrphanedCommentConversation(conv);
        throw detailErr;
      }

      thread.ConversationID = conv.ID;
      thread.ThreadID = conv.ID;
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to save anchored comment.';
      LogError(msg);
      this.CommentError = msg;
      return false;
    }
  }

  private async rollbackOrphanedCommentConversation(conv: MJConversationEntity): Promise<void> {
    if (typeof conv.Delete !== 'function') {
      return;
    }
    try {
      await conv.Delete();
    } catch (rollbackErr) {
      LogError(rollbackErr);
    }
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

    const resolvedAtPlayhead = ResolveTimelineCommentAnchorAtPlayhead(
      this.MasterTimeline,
      this.CurrentPlayheadMs,
      DEFAULT_COMMENT_RANGE_TICKS,
      this.SelectedBeat?.BeatID ?? null,
    );
    if (!resolvedAtPlayhead) {
      this.CommentError = 'Add or select a beat/chapter before adding a timeline comment.';
      return null;
    }
    const anchor: MediaTimelineRangeAnchor = {
      AnchorType: 'TimelineRange',
      BeatID: resolvedAtPlayhead.BeatID,
      StartOffsetTicks: resolvedAtPlayhead.StartOffsetTicks,
      EndOffsetTicks: resolvedAtPlayhead.EndOffsetTicks,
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
    const conversationId = thread.ConversationID?.trim();
    if (!conversationId) {
      const msg = 'Cannot invoke @Agent: comment conversation has not been persisted.';
      this.CommentError = msg;
      thread.AgentError = msg;
      this.cdr.markForCheck();
      return;
    }
    thread.IsInvokingAgent = true;
    thread.AgentError = undefined;
    this.cdr.markForCheck();
    try {
      const anchorKey = this.buildCanonicalAnchorKey(thread.Anchor);
      const res = await this.collabService.InvokeAgentInCommentThread(
        {
          ConversationID: conversationId,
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
      if (this.destroyed) {
        return;
      }
      if (res.Success) {
        thread.AgentReply = `Dispatched @${res.AgentName || agentHandle} (${agentMode}).`;
        thread.AgentError = undefined;
      } else {
        const errMsg =
          res.ErrorMessage || `Failed to invoke @${agentHandle} in comment thread.`;
        LogError(errMsg);
        thread.AgentError = errMsg;
        this.CommentError = errMsg;
      }
    } catch (err) {
      const errMsg =
        err instanceof Error ? err.message : `Failed to invoke @${agentHandle} in comment thread.`;
      LogError(errMsg);
      if (!this.destroyed) {
        thread.AgentError = errMsg;
        this.CommentError = errMsg;
      }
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
    this.clearPendingDraftCommitTimer();
    this.selfCommittedContents.clear();
    this.commentLoadSeq++;
    this.lastLoadedArtifactId = this._artifactVersion?.ArtifactID ?? null;
    this.SlotValidationErrors = [];
    this.publishGovernanceSeq++;
    this.IsPublishing = false;
    this.OnPublishCancelled();
    this.LastPublishBanner = null;
    this.IsPublishGovernanceVerified = false;
    this.StatusNotice = null;
    this.CommentError = null;
    this.PendingRegionPin = null;
    this.HeroOverlayBounds = null;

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
    const seq = ++this.commentLoadSeq;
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
      if (
        this.destroyed ||
        seq !== this.commentLoadSeq ||
        !res.Success ||
        !Array.isArray(res.Results) ||
        res.Results.length === 0
      ) {
        return;
      }
      const loaded: MediaStudioCommentThread[] = [];
      for (const conv of res.Results) {
        const anchor = this.parseConversationAnchor(conv);
        if (!anchor) {
          continue;
        }
        const meta = ParseAnchorMetadataRecord(conv.AnchorMetadata);
        loaded.push({
          ThreadID: conv.ID,
          ConversationID: conv.ID,
          AuthorName: conv.User || 'Collaborator',
          Body: conv.Description || conv.Name || 'Anchored comment',
          CreatedAt:
            conv.__mj_CreatedAt instanceof Date
              ? conv.__mj_CreatedAt.toISOString()
              : new Date().toISOString(),
          Resolved: ReadThreadResolvedState(conv, meta),
          AgentMentions: ExtractAnchoredCommentMentions(conv.Description || ''),
          Anchor: anchor,
        });
      }
      if (loaded.length > 0) {
        // Persisted conversations hold the authoritative Resolved state and author name:
        // let them replace spec-derived annotation stubs when ConversationIDs match, while
        // keeping spec-only or newly posted local threads as fallbacks.
        const persistedConversationIds = new UUIDSet(
          loaded.map((t) => t.ConversationID).filter((id): id is string => Boolean(id)),
        );
        const fallbackThreads = this.CommentThreads.filter(
          (t) => !t.ConversationID || !persistedConversationIds.Has(t.ConversationID),
        );
        const merged = [...loaded, ...fallbackThreads];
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
    const meta = ParseAnchorMetadataRecord(conv.AnchorMetadata);
    if (conv.AnchorType === 'TimelineRange') {
      const colonIdx = rawKey.indexOf(':');
      const beatId = colonIdx > 0 ? rawKey.slice(0, colonIdx) : rawKey;
      const span = colonIdx > 0 ? rawKey.slice(colonIdx + 1) : '0-0';
      const [sRaw, eRaw] = span.split('-');
      const startTicks = Number.parseInt(sRaw ?? '0', 10);
      const endTicks = Number.parseInt(eRaw ?? String(startTicks), 10);
      const quoted = typeof meta['QuotedText'] === 'string' ? meta['QuotedText'] : undefined;
      return {
        AnchorType: 'TimelineRange',
        BeatID: beatId,
        StartOffsetTicks: Number.isFinite(startTicks) && startTicks >= 0 ? startTicks : 0,
        EndOffsetTicks: Number.isFinite(endTicks) && endTicks >= startTicks ? endTicks : Math.max(0, startTicks),
        ...(quoted ? { QuotedText: quoted } : {}),
      };
    }
    if (conv.AnchorType === 'ImageRegion') {
      const colonIdx = rawKey.indexOf(':');
      const variantId = colonIdx > 0 ? rawKey.slice(0, colonIdx) : rawKey;
      const coords = colonIdx > 0 ? rawKey.slice(colonIdx + 1).split(',').map(Number) : [0.5, 0.5];
      const x = Number.isFinite(coords[0]) ? Math.max(0, Math.min(1, coords[0])) : 0.5;
      const y = Number.isFinite(coords[1]) ? Math.max(0, Math.min(1, coords[1])) : 0.5;
      const label = typeof meta['Label'] === 'string' ? meta['Label'] : undefined;
      const width = typeof meta['Width'] === 'number' && meta['Width'] > 0 ? meta['Width'] : undefined;
      const height = typeof meta['Height'] === 'number' && meta['Height'] > 0 ? meta['Height'] : undefined;
      return {
        AnchorType: 'ImageRegion',
        VariantID: variantId,
        X: x,
        Y: y,
        ...(width !== undefined ? { Width: width } : {}),
        ...(height !== undefined ? { Height: height } : {}),
        ...(label ? { Label: label } : {}),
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
          (this.StoragePlayer ?? this.studioController)?.SeekToMs(ms);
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

  private isSelfOriginatedVersionUpdate(nextVersion: MJArtifactVersionEntity | null): boolean {
    if (!nextVersion || !this.Spec || !this.lastLoadedArtifactId) {
      return false;
    }
    if (!nextVersion.ArtifactID || !UUIDsEqual(this.lastLoadedArtifactId, nextVersion.ArtifactID)) {
      return false;
    }
    return typeof nextVersion.Content === 'string' && this.selfCommittedContents.has(nextVersion.Content);
  }

  private scheduleDebouncedSpecCommit(): void {
    if (!this.Spec || this._readonly) {
      return;
    }
    this.hasPendingDraftCommit = true;
    if (this.draftCommitTimer !== null) {
      clearTimeout(this.draftCommitTimer);
    }
    this.draftCommitTimer = setTimeout(() => {
      this.draftCommitTimer = null;
      if (!this.destroyed && this.hasPendingDraftCommit) {
        this.commitCurrentSpec();
      }
    }, DRAFT_COMMIT_DEBOUNCE_MS);
  }

  private clearPendingDraftCommitTimer(): void {
    if (this.draftCommitTimer !== null) {
      clearTimeout(this.draftCommitTimer);
      this.draftCommitTimer = null;
    }
    this.hasPendingDraftCommit = false;
  }

  private commitCurrentSpec(): void {
    if (!this.Spec || this._readonly) {
      return;
    }
    this.clearPendingDraftCommitTimer();
    const serialized = SerializeMediaStudioSpec(this.Spec, this.IsLegacyVideoFormat);
    this.selfCommittedContents.add(serialized);
    this.ContentCommitted.emit(serialized);
  }

  private mountStudioController(): void {
    if (this.studioMounted || !this.studioHostRef?.nativeElement) {
      return;
    }
    this.studioController = new MJMediaStudioController(this.buildStudioControllerOptions());
    this.studioController.Mount(this.studioHostRef.nativeElement);
    this.studioMounted = true;
  }

  private syncStudioController(): void {
    if (!this.studioController || !this.studioMounted) {
      return;
    }
    this.studioController.Update(this.buildStudioControllerOptions());
  }

  private mapSuggestionsForController(): MediaStudioSuggestionItem[] {
    return this.Suggestions.map((s) => ({
      SuggestionID: s.SuggestionID,
      TargetKind: s.TargetKind === 'beat-slot' ? 'beat-slot' : s.TargetKind === 'narration-line' ? 'narration' : 'prompt',
      AuthorName: s.AuthorName || 'Agent',
      Rationale: s.Rationale,
      OriginalValue: s.OriginalValue ?? '',
      ProposedValue: s.ProposedValue ?? '',
      Status: s.Status === 'Accepted' ? 'accepted' : s.Status === 'Rejected' ? 'rejected' : 'pending',
    }));
  }

  private buildStudioControllerOptions(): MediaStudioControllerOptions {
    const captionsEnabled = this.VideoSpec?.Video.CaptionsMode !== 'None';
    const rawTracks =
      this.resolvedPlayerTracks.length > 0 ? this.resolvedPlayerTracks : this.InlineVideoTracks;
    const activePlayerTracks = rawTracks.map((t) =>
      t.CaptionsUrl ? { ...t, CaptionsDefault: captionsEnabled } : t,
    );
    const rawStatusVariant = this.StatusVariant;
    const mappedStatusVariant =
      rawStatusVariant === 'error'
        ? 'failed'
        : rawStatusVariant === 'warning'
          ? 'blocked'
          : rawStatusVariant === 'success'
            ? this.StatusText.toLowerCase().includes('publish') || this.StatusText.toLowerCase().includes('deliver')
              ? 'published'
              : 'rendered'
            : rawStatusVariant === 'info'
              ? 'rendering'
              : 'draft';
    return {
      Spec: this.Spec,
      Readonly: this.Readonly,
      IsRendering: this.StatusText.toLowerCase().includes('rendering'),
      StatusLabel: this.StatusText,
      StatusVariant: mappedStatusVariant,
      HasPlayableMedia: this.HasPlayableMedia,
      ShowOpenInStudioButton: this.ShowOpenInStudioButton,
      CanRequestDirectRender: this.CanRequestDirectRender,
      CanSubmitImagePrompt: this.IsGenerationAvailable,
      CanJumpToRenderInStudio: this.CanJumpToRenderInStudio,
      PlayerTracks: activePlayerTracks,
      TranscriptCues: this.TimelineTranscriptCues,
      AvailableVideoFormats: this.AvailableVideoFormats,
      ImageVariantCardsOverride: this.ImageVariantCards,
      RegionAnnotationsOverride: this.ActiveVariantAnnotations,
      HighlightedThreadID: this.HighlightedThreadID,
      MediaAccessError: this.signedMediaError,
      BrandKitBadgeLabel: this.BrandKitBadgeLabel,
      BrandKitPolicy: this.BrandKitPolicy,
      BrandKitVoiceTone: this.BrandKitVoiceTone,
      BrandKitTTSDefaults: this.BrandKitTTSDefaults,
      TTSModels: this.ttsCatalogModels,
      TTSLoading: this.ttsLoading,
      TTSPreviewingKey: this.ttsPreviewingKey,
      TTSStatusMessage: this.ttsStatusMessage,
      TTSStatusIsError: this.ttsStatusIsError,
      LastPublishBanner: this.LastPublishBanner,
      StatusNotice: this.StatusNotice,
      Suggestions: this.mapSuggestionsForController(),
      CommentThreads: this.CommentThreads,
      CommentError: this.CommentError,
      SlotValidationErrors: this.SlotValidationErrors,
      SelectedVideoFormat: this.SelectedVideoFormat,
      SelectedBeatID: this.SelectedBeatID,
      SelectedVariantID: this.SelectedVariantID,
      CompareVariantID: this.CompareVariantID,
      IsCompareMode: this.IsCompareMode,
      IsPinCommentMode: this.IsPinCommentMode,
      IsSuggestingMode: this.IsSuggestingMode,
      PendingRegionPin: this.PendingRegionPin,
      DraftPrompt: this.DraftPrompt,
      DraftNegativePrompt: this.DraftNegativePrompt,
      PromptEditMode: this.PromptEditMode,
      DraftCommentLabel: this.DraftCommentLabel,
      DraftCommentBody: this.DraftCommentBody,
      OnSpecChange: (nextSpec, flush) => {
        this.Spec = nextSpec;
        if (flush) {
          this.commitCurrentSpec();
        } else {
          this.scheduleDebouncedSpecCommit();
        }
        this.cdr.markForCheck();
      },
      OnSlotValueChange: (_beatId, slot, value, flush) => {
        if (flush) {
          this.UpdateBeatSlotValue(slot, value);
          this.FlushPendingSpecCommit();
        } else {
          this.OnSlotDraftChange(slot, value);
        }
      },
      OnAddBeatCopyLine: () => this.AddBeatOnScreenLine(),
      OnUpdateBeatCopyLine: (_beatId, idx, value, flush) => {
        if (flush) {
          this.UpdateBeatOnScreenText(idx, value);
          this.FlushPendingSpecCommit();
        } else {
          this.OnBeatOnScreenTextDraftChange(idx, value);
        }
      },
      OnVideoNarrationEnabledChange: (enabled) => this.ToggleVideoNarrationEnabled(enabled),
      OnTTSSettingsChange: (settings) => {
        if (this.MediaKind === 'audio') this.OnAudioTTSSettingsChange(settings);
        else this.OnVideoTTSSettingsChange(settings);
      },
      OnTTSSpeakersChange: (speakers) => this.OnAudioSpeakersChange(speakers),
      OnAddAudioSpeaker: (name, voiceId) => {
        this.NewSpeakerName = name;
        this.NewSpeakerVoiceID = voiceId;
        this.AddAudioSpeaker();
      },
      OnAddAudioLine: (beatId, text) => {
        this.NewLineText = text;
        this.AddAudioNarrationLine(beatId);
      },
      OnUpdateAudioLineText: (lineId, text, flush) => {
        if (flush) {
          this.UpdateAudioLineText(lineId, text);
          this.FlushPendingSpecCommit();
        } else {
          this.OnAudioLineTextDraftChange(lineId, text);
        }
      },
      OnUpdateAudioLineSpeaker: (lineId, speakerId) => this.UpdateAudioLineSpeaker(lineId, speakerId),
      OnRequestRender: () => this.RequestRender(),
      OnOpenInStudio: (openCopilot) => this.RequestOpenInVideoStudio(openCopilot),
      OnOpenPublishModal: () => this.OpenPublishModal(),
      OnOpenBrandKitPicker: () => this.OpenBrandKitPicker(),
      OnOpenSourcePicker: () => this.OpenSourcePicker(),
      OnRemoveSource: (sourceId) => this.RemoveSource(sourceId),
      OnToggleSuggesting: () => this.ToggleSuggestingMode(),
      OnAcceptSuggestion: (sug) => {
        const match = this.Suggestions.find((x) => x.SuggestionID === sug.SuggestionID);
        if (match) this.AcceptSuggestion(match);
      },
      OnRejectSuggestion: (sug) => {
        const match = this.Suggestions.find((x) => x.SuggestionID === sug.SuggestionID);
        if (match) this.RejectSuggestion(match);
      },
      OnSelectVideoFormat: (fmt) => this.SelectVideoFormat(fmt),
      OnToggleVideoBriefFormat: (fmt) => this.ToggleVideoBriefFormat(fmt),
      OnSelectBeat: (beatId) => this.OnBeatSelected(beatId),
      OnSelectVariant: (variantId) => this.SelectImageVariant(variantId),
      OnCompareVariant: (variantId) => this.SetCompareVariant(variantId),
      OnToggleCompareMode: (active) => {
        if (typeof active === 'boolean') {
          if (this.IsCompareMode !== active) this.ToggleCompareMode();
        } else {
          this.ToggleCompareMode();
        }
      },
      OnTogglePinCommentMode: () => this.TogglePinCommentMode(),
      OnSelectRegionAnnotation: (ann) => this.SelectRegionAnnotation(ann),
      OnRetryMediaAccess: () => {
        this.lastTrackFileKey = '';
        this.signedMediaErrorRetryCount = 0;
        void this.hydrateSignedPlayerTracks();
      },
      OnRegionPinPicked: (pin, bounds) => {
        this.PendingRegionPin = pin;
        if (bounds) {
          this.HeroOverlayBounds = bounds;
        }
        this.cdr.markForCheck();
      },
      OnDraftPromptChange: (prompt, neg, mode) => {
        this.DraftPrompt = prompt;
        this.DraftNegativePrompt = neg;
        this.PromptEditMode = mode;
      },
      OnImagePromptSubmit: () => {
        this.SubmitImagePrompt();
      },
      OnPreviewTTSVoice: (req) => {
        void this.previewTTSVoice(req);
      },
      OnDraftCommentChange: (label, body) => {
        this.DraftCommentLabel = label;
        this.DraftCommentBody = body;
      },
      OnSubmitComment: (c) => {
        this.DraftCommentLabel = c.Label;
        this.DraftCommentBody = c.Body;
        if (c.Pin) this.PendingRegionPin = c.Pin;
        void this.SubmitAnchoredComment();
      },
      OnResolveComment: (threadId) => {
        const match = this.CommentThreads.find((t) => t.ThreadID === threadId);
        if (match) void this.ToggleResolveComment(match);
      },
      OnFocusComment: (thread) => {
        const match = this.CommentThreads.find((t) => t.ThreadID === thread.ThreadID) ?? thread;
        this.FocusCommentThread(match);
      },
      OnPlayerTimeUpdate: (ms) => this.OnPlayerTimeUpdate(ms),
      OnPlayerMediaError: (posMs) => {
        if (this.signedMediaErrorRetryCount < 1) {
          this.signedMediaErrorRetryCount += 1;
          this.CurrentPlayheadMs = posMs;
          void this.hydrateSignedPlayerTracks(posMs, true);
        } else {
          this.signedMediaError = 'Signed media access expired or could not be loaded.';
          this.resolvedPlayerTracks = [];
          this.syncStudioController();
          this.cdr.markForCheck();
        }
      },
    };
  }

  private getProviderScopeToken(provider: IMetadataProvider | null): string {
    if (!provider || typeof provider !== 'object') return 'none';
    let id = MediaStudioComponent.providerScopeIds.get(provider);
    if (!id) {
      id = MediaStudioComponent.nextProviderScopeId++;
      MediaStudioComponent.providerScopeIds.set(provider, id);
    }
    const userId = provider.CurrentUser?.ID ?? '';
    return `p${id}:u${userId}`;
  }

  private async hydrateSignedPlayerTracks(resumeAtMs?: number, isRecoveryRetry = false): Promise<void> {
    const provider = this.ProviderToUse;
    const fileId = this.MediaKind === 'audio' ? this.AudioFileID : this.SelectedVideoFileID;
    const key = [
      this.getProviderScopeToken(provider),
      this.MediaKind ?? '',
      fileId ?? '',
      this.SidecarFileIds.PosterFileID ?? '',
      this.SidecarFileIds.CaptionsFileID ?? '',
      this.SidecarFileIds.PeaksFileID ?? '',
    ].join('|');
    if (!isRecoveryRetry && key === this.lastTrackFileKey) return;
    if (!isRecoveryRetry && key !== this.lastTrackFileKey) {
      // Reset recovery retry budget only when underlying file, user, or provider actually changes (H-1)
      this.signedMediaErrorRetryCount = 0;
    }
    this.lastTrackFileKey = key;

    // Always bump sequence & clear stale media before any early return (H8)
    const seq = ++this.trackHydrateSeq;
    this.resolvedPlayerTracks = [];
    this.signedMediaError = null;

    if (!fileId || fileId.trim().startsWith('inline:') || !provider) {
      this.syncStudioController();
      this.cdr.markForCheck();
      return;
    }

    try {
      const [primary, poster, captions, peaksRes] = await Promise.all([
        MintMediaAccessUrl(provider, fileId),
        this.SidecarFileIds.PosterFileID
          ? MintMediaAccessUrl(provider, this.SidecarFileIds.PosterFileID)
          : Promise.resolve(null),
        this.SidecarFileIds.CaptionsFileID
          ? MintMediaAccessUrl(provider, this.SidecarFileIds.CaptionsFileID)
          : Promise.resolve(null),
        this.SidecarFileIds.PeaksFileID
          ? MintMediaAccessUrl(provider, this.SidecarFileIds.PeaksFileID)
          : Promise.resolve(null),
      ]);
      if (this.destroyed || seq !== this.trackHydrateSeq) return;
      if (!primary?.Success || !primary.Url) {
        this.resolvedPlayerTracks = [];
        this.signedMediaError = primary?.ErrorMessage || 'Access denied or media file could not be loaded.';
        this.syncStudioController();
        this.cdr.markForCheck();
        return;
      }

      let peaks = primary.Peaks;
      if (!peaks && peaksRes?.Success && peaksRes.Url && typeof fetch === 'function') {
        try {
          const r = await fetch(peaksRes.Url);
          if (this.destroyed || seq !== this.trackHydrateSeq) return;
          if (r.ok) {
            const parsed = ParseWaveformPeaksJson(await r.text());
            if (parsed) peaks = parsed;
          }
        } catch {
          // Graceful fallback
        }
      }

      let parsedCaptionCues: MediaTranscriptCue[] | null = null;
      if (captions?.Success && captions.Url && typeof fetch === 'function') {
        try {
          const r = await fetch(captions.Url);
          if (this.destroyed || seq !== this.trackHydrateSeq) return;
          if (r.ok) {
            const cues = ParseWebVtt(await r.text());
            if (cues.length > 0) parsedCaptionCues = cues;
          }
        } catch {
          // Retain spec-derived transcript cues
        }
      }
      if (this.destroyed || seq !== this.trackHydrateSeq) return;

      if (parsedCaptionCues) {
        this.TimelineTranscriptCues = parsedCaptionCues;
      }
      this.signedMediaError = null;
      this.resolvedPlayerTracks = [
        {
          Id: fileId,
          Kind: this.MediaKind === 'audio' ? 'audio' : 'video',
          Url: primary.Url,
          ...(primary.MimeType ? { MimeType: primary.MimeType } : {}),
          ...(poster?.Success && poster.Url ? { PosterUrl: poster.Url } : {}),
          ...(captions?.Success && captions.Url
            ? {
                CaptionsUrl: captions.Url,
                CaptionsLang: this.VideoSpec?.Video.Brief.Language || 'en',
              }
            : {}),
          ...(peaks ? { Peaks: peaks } : {}),
        },
      ];
      this.syncStudioController();
      if (typeof resumeAtMs === 'number' && resumeAtMs > 0) {
        this.studioController?.SeekToMs(resumeAtMs);
      }
      this.cdr.markForCheck();
    } catch (err) {
      if (this.destroyed || seq !== this.trackHydrateSeq) return;
      this.resolvedPlayerTracks = [];
      this.signedMediaError = err instanceof Error ? err.message : 'Unable to load signed media.';
      this.syncStudioController();
      this.cdr.markForCheck();
    }
  }

  private async hydrateTTSCatalog(): Promise<void> {
    this.ttsLoading = true;
    this.syncStudioController();
    const provider = this.ProviderToUse;
    const user = provider?.CurrentUser;
    try {
      const op = new MediaStudioGetTTSCatalogOperation();
      const res = await op.Execute(
        { IncludeUnconfigured: true, RefreshVoices: true },
        { provider: provider ?? undefined, user: user ?? undefined },
      );
      if (!this.destroyed && res.Success && res.Output?.Success && res.Output.Models.length > 0) {
        this.ttsCatalogModels = res.Output.Models;
        this.ttsLoading = false;
        this.syncStudioController();
        this.cdr.markForCheck();
        return;
      }
    } catch {
      // Fall back to AIEngineBase metadata
    }
    try {
      await AIEngineBase.Instance.Config(false, user ?? undefined, provider ?? undefined);
      if (!this.destroyed) {
        const engine = AIEngineBase.Instance;
        this.ttsCatalogModels = BuildTTSCatalogModelsFromRawRecords(
          (engine.Models ?? []).map((model) => ({
            ID: model.ID,
            Name: model.Name,
            Description: model.Description,
            APIName: model.APIName,
            AIModelType: model.AIModelType,
            IsActive: model.IsActive,
            PowerRank: model.PowerRank,
            ActiveInferenceVendors: (model.ModelVendors ?? [])
              .filter((mv) => mv?.Status === 'Active' && engine.IsInferenceProvider(mv))
              .map((mv) => ({
                VendorID: mv.VendorID,
                VendorName: mv.Vendor,
                DriverClass: mv.DriverClass,
                APIName: mv.APIName,
                Priority: mv.Priority,
                IsConfigured: true,
              })),
          })),
        );
      }
    } catch {
      if (!this.destroyed) this.ttsCatalogModels = [];
    } finally {
      if (!this.destroyed) {
        this.ttsLoading = false;
        this.syncStudioController();
        this.cdr.markForCheck();
      }
    }
  }

  private stopTTSPreviewAudio(): void {
    this.ttsPreviewSeq += 1;
    if (this.ttsPreviewAudio) {
      this.ttsPreviewAudio.onended = null;
      this.ttsPreviewAudio.onerror = null;
      this.ttsPreviewAudio.pause();
      this.ttsPreviewAudio.src = '';
      this.ttsPreviewAudio = null;
    }
    if (this.ttsPreviewUrl) {
      URL.revokeObjectURL(this.ttsPreviewUrl);
      this.ttsPreviewUrl = null;
    }
    this.ttsPreviewingKey = null;
  }

  private async previewTTSVoice(request: MediaTTSVoicePreviewRequest): Promise<void> {
    const key = request.SpeakerID ?? 'production';
    if (this.ttsPreviewingKey === key) {
      this.stopTTSPreviewAudio();
      this.syncStudioController();
      return;
    }
    this.stopTTSPreviewAudio();
    const seq = this.ttsPreviewSeq;
    this.ttsPreviewingKey = key;
    this.ttsStatusMessage = null;
    this.ttsStatusIsError = false;
    this.syncStudioController();

    const playUrl = (url: string, revoke: boolean): void => {
      if (this.destroyed || seq !== this.ttsPreviewSeq) {
        if (revoke) URL.revokeObjectURL(url);
        return;
      }
      const audio = new Audio(url);
      this.ttsPreviewAudio = audio;
      if (revoke) this.ttsPreviewUrl = url;
      audio.onended = () => {
        if (seq === this.ttsPreviewSeq) {
          this.stopTTSPreviewAudio();
          this.syncStudioController();
        }
      };
      audio.onerror = () => {
        if (seq === this.ttsPreviewSeq) {
          this.stopTTSPreviewAudio();
          this.ttsStatusMessage = 'Audio preview playback failed.';
          this.ttsStatusIsError = true;
          this.syncStudioController();
        }
      };
      void audio.play().catch(() => undefined);
    };

    if (request.PreviewUrl && IsSafeAudioPreviewUrl(request.PreviewUrl)) {
      playUrl(request.PreviewUrl, false);
      return;
    }
    if (!request.ModelID) {
      this.stopTTSPreviewAudio();
      this.ttsStatusMessage = 'Select an active TTS model to preview this voice.';
      this.ttsStatusIsError = true;
      this.syncStudioController();
      return;
    }
    try {
      const op = new MediaStudioPreviewTTSVoiceOperation();
      const res = await op.Execute(
        {
          ModelID: request.ModelID,
          ...(request.VendorID ? { VendorID: request.VendorID } : {}),
          VoiceID: request.VoiceID,
          Speed: request.Speed,
          Stability: request.Stability,
          SimilarityBoost: request.SimilarityBoost,
          Style: request.Style,
          UseSpeakerBoost: request.UseSpeakerBoost,
          Instructions: request.Instructions,
        },
        { provider: this.ProviderToUse ?? undefined, user: this.ProviderToUse?.CurrentUser ?? undefined },
      );
      if (this.destroyed || seq !== this.ttsPreviewSeq) return;
      if (!res.Success || !res.Output?.Success || !res.Output.AudioBase64) {
        this.stopTTSPreviewAudio();
        this.ttsStatusMessage = res.Output?.ErrorMessage || res.ErrorMessage || 'Preview synthesis failed.';
        this.ttsStatusIsError = true;
        this.syncStudioController();
        return;
      }
      const binary = atob(res.Output.AudioBase64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      const blobUrl = URL.createObjectURL(new Blob([bytes], { type: res.Output.MimeType || 'audio/mpeg' }));
      playUrl(blobUrl, true);
    } catch (err) {
      if (this.destroyed || seq !== this.ttsPreviewSeq) return;
      this.stopTTSPreviewAudio();
      this.ttsStatusMessage = err instanceof Error ? err.message : 'Preview synthesis failed.';
      this.ttsStatusIsError = true;
      this.syncStudioController();
    }
  }

}

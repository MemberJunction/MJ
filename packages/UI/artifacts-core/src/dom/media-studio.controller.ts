/**
 * Pure L1 Vanilla DOM controller for MemberJunction Media Studio.
 *
 * Composes {@link MJMediaPlayerController} and {@link MJMediaTTSSettingsController}
 * to render the unified Video, Audio, and Image Production workspace with zero Angular,
 * React, or MemberJunction runtime dependencies.
 *
 * Mounted identically by `@memberjunction/artifacts-react` (L1R/L2R) and
 * `@memberjunction/ng-artifacts` (`<mj-media-studio>`, L3A).
 */

import type { MediaBrandKitPolicyResult } from '../media/brand-kit-policy.js';
import {
  MEDIA_TICKS_PER_SECOND,
  type AudioMediaProjectSpec,
  type AudioProductionBrief,
  type ImageAspectRatio,
  type ImageEditMode,
  type ImageMediaProjectSpec,
  type ImageOutputFormat,
  type ImageStylePreset,
  type MediaBeatSlotDefinition,
  type MediaBeatSlotValue,
  type MediaKind,
  type MediaProjectSpec,
  type MediaSpeakerSpec,
  type MediaTTSSettings,
  type MediaVideoFormat,
  type VideoMediaProjectSpec,
} from '../media/media-project-spec.js';
import {
  BuildMediaBeatStripItems,
  BuildTranscriptCuesFromMediaSpec,
  ComputeContainedImageRect,
  FindSlottedModuleForBeat,
  GetActiveImageVariants,
  GetActiveOrderedBeats,
  IsMediaRecordActive,
  ResolveMediaStudioRenderAction,
  type MediaBeatStripItem,
  type MediaImageVariantCard,
  type MediaStudioCommentThread,
  type MediaStudioSuggestionItem,
} from '../media/media-studio-state.js';
import { ComputeMediaMasterTimeline } from '../media/media-timeline.js';
import type { MediaTrack, MediaTranscriptCue } from '../media/media-player-types.js';
import type { MediaBrandKitTTSDefaults, MediaTTSModelOption } from '../media/tts-catalog.js';
import { MJMediaPlayerController } from './media-player.controller.js';
import {
  MJMediaTTSSettingsController,
  type MediaTTSVoicePreviewRequest,
} from './media-tts-settings.controller.js';
import {
  AUDIO_FORMAT_STYLES,
  BuildBeatTimelineSection,
  BuildCommentsPanel,
  BuildImageIterationHistory,
  BuildImageVariantGallery,
  BuildMediaStudioHeader,
  BuildSourcesPanel,
  BuildSuggestionsBanner,
  CreateMsButton,
  CreateMsEl,
  CreateMsIcon,
  CreateMsInputField,
  CreateMsSelectField,
  CreateMsTextareaField,
  FormatAudioLineTimecode,
  IMAGE_ASPECT_RATIOS,
  IMAGE_EDIT_MODES,
  IMAGE_OUTPUT_FORMATS,
  IMAGE_STYLE_PRESETS,
  VIDEO_BRIEF_FORMATS,
  VIDEO_CAPTION_MODES,
} from './media-studio.helpers.js';
import { EnsureMediaStudioStyles } from './media-studio.styles.js';

/** Rendered image overlay bounds aligned to `object-fit: contain`. */
export interface MediaStudioHeroOverlayBounds {
  OffsetLeft: number;
  OffsetTop: number;
  Width: number;
  Height: number;
}

/** Options accepted by {@link MJMediaStudioController}. */
export interface MediaStudioControllerOptions {
  Spec: MediaProjectSpec | null;
  Readonly?: boolean;
  IsRendering?: boolean;
  /** Optional explicit override for playable-media status (used when host tracks signed FileIDs). */
  HasPlayableMedia?: boolean;
  ShowOpenInStudioButton?: boolean;
  CanRequestDirectRender?: boolean;
  /** Optional separate flag for image prompt submission availability (defaults to `CanRequestDirectRender`). */
  CanSubmitImagePrompt?: boolean;
  CanJumpToRenderInStudio?: boolean;
  PlayerTracks?: MediaTrack[];
  TranscriptCues?: MediaTranscriptCue[];
  ImageVariantUrls?: Record<string, string>;
  /** Optional explicit variant cards override (e.g. when host injects signed URLs on cards). */
  ImageVariantCardsOverride?: MediaImageVariantCard[];
  BrandKitBadgeLabel?: string;
  BrandKitPolicy?: MediaBrandKitPolicyResult | null;
  BrandKitVoiceTone?: string | null;
  BrandKitTTSDefaults?: MediaBrandKitTTSDefaults | null;
  TTSModels?: MediaTTSModelOption[];
  TTSLoading?: boolean;
  TTSPreviewingKey?: string | null;
  TTSStatusMessage?: string | null;
  TTSStatusIsError?: boolean;
  LastPublishBanner?: string | null;
  StatusNotice?: string | null;
  Suggestions?: MediaStudioSuggestionItem[];
  CommentThreads?: MediaStudioCommentThread[];
  CommentError?: string | null;
  SlotValidationErrors?: string[];
  SelectedVideoFormat?: MediaVideoFormat;
  SelectedBeatID?: string | null;
  SelectedVariantID?: string | null;
  CompareVariantID?: string | null;
  IsCompareMode?: boolean;
  IsPinCommentMode?: boolean;
  IsSuggestingMode?: boolean;
  PendingRegionPin?: { X: number; Y: number } | null;
  DraftPrompt?: string;
  DraftNegativePrompt?: string;
  PromptEditMode?: ImageEditMode;
  DraftCommentLabel?: string;
  DraftCommentBody?: string;
  OnSpecChange?: (nextSpec: MediaProjectSpec, flush: boolean) => void;
  OnSlotValueChange?: (
    beatId: string,
    slot: MediaBeatSlotDefinition,
    value: MediaBeatSlotValue,
    flush: boolean,
  ) => void;
  OnAddBeatCopyLine?: (beatId: string) => void;
  OnUpdateBeatCopyLine?: (beatId: string, index: number, value: string, flush: boolean) => void;
  OnVideoNarrationEnabledChange?: (enabled: boolean) => void;
  OnTTSSettingsChange?: (settings: MediaTTSSettings) => void;
  OnTTSSpeakersChange?: (speakers: MediaSpeakerSpec[]) => void;
  OnAddAudioSpeaker?: (name: string, voiceId: string) => void;
  OnAddAudioLine?: (beatId: string, text: string) => void;
  OnUpdateAudioLineText?: (lineId: string, text: string, flush: boolean) => void;
  OnUpdateAudioLineSpeaker?: (lineId: string, speakerId: string) => void;
  OnRequestRender?: () => void;
  OnOpenInStudio?: (openCopilot: boolean) => void;
  OnOpenPublishModal?: () => void;
  OnOpenBrandKitPicker?: () => void;
  OnOpenSourcePicker?: () => void;
  OnRemoveSource?: (sourceId: string) => void;
  OnToggleSuggesting?: (active: boolean) => void;
  OnAcceptSuggestion?: (suggestion: MediaStudioSuggestionItem) => void;
  OnRejectSuggestion?: (suggestion: MediaStudioSuggestionItem) => void;
  OnSelectVideoFormat?: (format: MediaVideoFormat) => void;
  OnSelectBeat?: (beatId: string) => void;
  OnSelectVariant?: (variantId: string) => void;
  OnCompareVariant?: (variantId: string) => void;
  OnToggleCompareMode?: (active: boolean) => void;
  OnTogglePinCommentMode?: (active: boolean) => void;
  OnRegionPinPicked?: (
    pin: { X: number; Y: number },
    bounds?: MediaStudioHeroOverlayBounds,
  ) => void;
  OnDraftPromptChange?: (prompt: string, negativePrompt: string, editMode: ImageEditMode) => void;
  OnImagePromptSubmit?: (req: {
    EditMode: ImageEditMode;
    Prompt: string;
    NegativePrompt: string;
  }) => void;
  OnPreviewTTSVoice?: (request: MediaTTSVoicePreviewRequest) => void;
  OnDraftCommentChange?: (label: string, body: string) => void;
  OnSubmitComment?: (comment: {
    Label: string;
    Body: string;
    Pin: { X: number; Y: number } | null;
    PlayheadMs: number;
  }) => void;
  OnResolveComment?: (threadId: string) => void;
  OnPlayerTimeUpdate?: (ms: number) => void;
}

/**
 * Pure L1 Vanilla DOM controller for MemberJunction Media Studio.
 */
export class MJMediaStudioController {
  private container: HTMLElement | null = null;
  private options: MediaStudioControllerOptions;

  private playerCtrl: MJMediaPlayerController | null = null;
  private ttsCtrl: MJMediaTTSSettingsController | null = null;

  private selectedVideoFormat: MediaVideoFormat = '16:9';
  private selectedBeatId: string | null = null;
  private selectedVariantId: string | null = null;
  private compareVariantId: string | null = null;
  private isCompareMode = false;
  private isPinCommentMode = false;
  private isSuggestingMode = false;
  private pendingRegionPin: { X: number; Y: number } | null = null;
  private currentPlayheadMs = 0;

  private imageEditMode: ImageEditMode = 'generate';
  private draftPrompt = '';
  private draftNegativePrompt = '';
  private draftCommentLabel = '';
  private draftCommentBody = '';
  private newSpeakerName = '';
  private newSpeakerVoice = '';
  private newAudioLineText = '';
  private lastRenderFingerprint = '';
  private isInternalDraftInput = false;

  constructor(options: MediaStudioControllerOptions) {
    this.options = { ...options };
    this.syncControlledUiState(options);
  }

  /** Mounts the Media Studio workspace into `container`. */
  public Mount(container: HTMLElement): void {
    this.container = container;
    EnsureMediaStudioStyles(container.ownerDocument);
    this.render();
  }

  /** Updates controller inputs and re-renders cleanly without dropping active text input focus. */
  public Update(next: Partial<MediaStudioControllerOptions>): void {
    const prevTtsModels = this.options.TTSModels;
    const prevTtsLoading = this.options.TTSLoading;
    const prevTtsPreview = this.options.TTSPreviewingKey;
    const prevTtsMsg = this.options.TTSStatusMessage;
    const prevTtsErr = this.options.TTSStatusIsError;

    this.options = { ...this.options, ...next };
    this.syncControlledUiState(next);
    if (!this.container) return;

    const nextFingerprint = this.computeRenderFingerprint();
    if (nextFingerprint === this.lastRenderFingerprint) {
      // Update child TTS controller in-place if only TTS runtime state changed
      if (
        this.ttsCtrl &&
        (prevTtsModels !== this.options.TTSModels ||
          prevTtsLoading !== this.options.TTSLoading ||
          prevTtsPreview !== this.options.TTSPreviewingKey ||
          prevTtsMsg !== this.options.TTSStatusMessage ||
          prevTtsErr !== this.options.TTSStatusIsError)
      ) {
        this.ttsCtrl.Update({
          Models: this.options.TTSModels ?? [],
          IsLoading: Boolean(this.options.TTSLoading),
          PreviewingKey: this.options.TTSPreviewingKey ?? null,
          StatusMessage: this.options.TTSStatusMessage ?? null,
          StatusIsError: Boolean(this.options.TTSStatusIsError),
        });
      }
      return;
    }

    if (this.isInternalDraftInput) {
      return;
    }

    this.render();
  }

  /** Destroys nested Media Player and TTS controllers and clears DOM cleanly. */
  public Destroy(): void {
    this.destroyChildControllers();
    if (this.container) {
      this.container.innerHTML = '';
      this.container = null;
    }
    this.lastRenderFingerprint = '';
  }

  /** Seeks the embedded Video/Audio player to `ms`. */
  public SeekToMs(ms: number): void {
    this.currentPlayheadMs = ms;
    this.playerCtrl?.SeekToMs(ms);
  }

  /** Selects a beat in Video or Audio mode and seeks the player to the beat's start time. */
  public SelectBeat(beatId: string): void {
    this.selectedBeatId = beatId;
    this.options.OnSelectBeat?.(beatId);
    const spec = this.options.Spec;
    if (spec && spec.MediaKind !== 'image') {
      const items = BuildMediaBeatStripItems(spec);
      const item = items.find((b) => b.BeatID === beatId);
      if (item) {
        this.SeekToMs(item.StartTicks);
      }
    }
    if (this.container) this.render();
  }

  /** Returns the active nested {@link MJMediaPlayerController}, if mounted. */
  public GetPlayerController(): MJMediaPlayerController | null {
    return this.playerCtrl;
  }

  /** Returns the active nested {@link MJMediaTTSSettingsController}, if mounted. */
  public GetTTSController(): MJMediaTTSSettingsController | null {
    return this.ttsCtrl;
  }

  private computeRenderFingerprint(): string {
    const spec = this.options.Spec;
    const imgCards = this.options.ImageVariantCardsOverride;
    const cardUrls = imgCards
      ? imgCards.map((c) => `${c.Variant.VariantID}:${c.ImageUrl ?? ''}`).join(',')
      : Object.entries(this.options.ImageVariantUrls ?? {})
          .map(([k, v]) => `${k}:${v}`)
          .join(',');
    const tracksKey = (this.options.PlayerTracks ?? [])
      .map((t) => `${t.Id}:${t.Url}:${t.CaptionsUrl ?? ''}`)
      .join(',');
    return JSON.stringify([
      spec?.ProjectID ?? '',
      spec?.MediaKind ?? 'empty',
      spec?.BrandKitID ?? '',
      spec?.UpdatedAt ?? '',
      spec ? Object.keys(spec.SourcesById).length : 0,
      spec?.MediaKind === 'image' ? Object.keys(spec.Image.VariantsById).length : 0,
      spec?.MediaKind === 'image' ? Object.keys(spec.Image.IterationsById).length : 0,
      spec?.MediaKind === 'image' ? Object.keys(spec.Image.RegionAnnotations).length : 0,
      spec?.MediaKind === 'video' ? Object.keys(spec.Video.BeatsById).length : 0,
      spec?.MediaKind === 'video' ? spec.Video.NarrationEnabled : null,
      spec?.MediaKind === 'video' ? spec.Video.CaptionsMode : null,
      spec?.MediaKind === 'video' ? spec.Video.Brief.Formats.join(',') : '',
      spec?.MediaKind === 'video' ? JSON.stringify(spec.Video.NarrationSettings ?? null) : '',
      spec?.MediaKind === 'video' && this.selectedBeatId
        ? (spec.Video.BeatsById[this.selectedBeatId]?.OnScreenText?.length ?? 0)
        : 0,
      spec?.MediaKind === 'audio' ? Object.keys(spec.Audio.SpeakersById).length : 0,
      spec?.MediaKind === 'audio' ? Object.keys(spec.Audio.LineMetaById).length : 0,
      spec?.MediaKind === 'audio' ? JSON.stringify(spec.Audio.NarrationSettings ?? null) : '',
      Boolean(this.options.Readonly),
      Boolean(this.options.IsRendering),
      this.options.HasPlayableMedia ?? null,
      this.options.ShowOpenInStudioButton ?? true,
      Boolean(this.options.CanRequestDirectRender),
      this.options.CanSubmitImagePrompt ?? null,
      Boolean(this.options.CanJumpToRenderInStudio),
      this.options.BrandKitBadgeLabel ?? '',
      this.options.BrandKitPolicy?.Mode ?? '',
      this.options.BrandKitVoiceTone ?? '',
      this.options.LastPublishBanner ?? '',
      this.options.StatusNotice ?? '',
      this.options.CommentError ?? '',
      (this.options.SlotValidationErrors ?? []).join('|'),
      (this.options.Suggestions ?? []).map((s) => `${s.SuggestionID}:${s.Status}`).join(','),
      (this.options.CommentThreads ?? [])
        .map((c) => `${c.ThreadID}:${c.Resolved}:${c.AgentReply ?? ''}:${c.AgentError ?? ''}`)
        .join(','),
      this.selectedVideoFormat,
      this.selectedBeatId ?? '',
      this.selectedVariantId ?? '',
      this.compareVariantId ?? '',
      this.isCompareMode,
      this.isPinCommentMode,
      this.isSuggestingMode,
      this.pendingRegionPin ? `${this.pendingRegionPin.X},${this.pendingRegionPin.Y}` : '',
      this.imageEditMode,
      cardUrls,
      tracksKey,
      (this.options.TTSModels ?? []).length,
    ]);
  }

  private syncControlledUiState(opts: Partial<MediaStudioControllerOptions>): void {
    if (opts.SelectedVideoFormat !== undefined) this.selectedVideoFormat = opts.SelectedVideoFormat;
    if (opts.SelectedBeatID !== undefined) this.selectedBeatId = opts.SelectedBeatID;
    if (opts.SelectedVariantID !== undefined) this.selectedVariantId = opts.SelectedVariantID;
    if (opts.CompareVariantID !== undefined) this.compareVariantId = opts.CompareVariantID;
    if (opts.IsCompareMode !== undefined) this.isCompareMode = opts.IsCompareMode;
    if (opts.IsPinCommentMode !== undefined) this.isPinCommentMode = opts.IsPinCommentMode;
    if (opts.IsSuggestingMode !== undefined) this.isSuggestingMode = opts.IsSuggestingMode;
    if (opts.PendingRegionPin !== undefined) this.pendingRegionPin = opts.PendingRegionPin;
    if (opts.DraftPrompt !== undefined) this.draftPrompt = opts.DraftPrompt;
    if (opts.DraftNegativePrompt !== undefined) this.draftNegativePrompt = opts.DraftNegativePrompt;
    if (opts.PromptEditMode !== undefined) this.imageEditMode = opts.PromptEditMode;
    if (opts.DraftCommentLabel !== undefined) this.draftCommentLabel = opts.DraftCommentLabel;
    if (opts.DraftCommentBody !== undefined) this.draftCommentBody = opts.DraftCommentBody;

    const spec = this.options.Spec;
    if (!spec) return;
    if (spec.MediaKind === 'image') {
      const variants = GetActiveImageVariants(spec);
      if (!this.selectedVariantId && variants.length > 0) {
        this.selectedVariantId =
          variants.find((v) => v.IsSelected)?.VariantID ?? variants[0].VariantID;
      }
      if (!this.compareVariantId && variants.length > 1) {
        this.compareVariantId =
          variants.find((v) => v.VariantID !== this.selectedVariantId)?.VariantID ?? null;
      }
    } else {
      const beats = GetActiveOrderedBeats(spec);
      if (!this.selectedBeatId && beats.length > 0) {
        this.selectedBeatId = beats[0].BeatID;
      }
    }
  }

  private destroyChildControllers(): void {
    this.playerCtrl?.Destroy();
    this.playerCtrl = null;
    this.ttsCtrl?.Destroy();
    this.ttsCtrl = null;
  }

  private cloneSpec(): MediaProjectSpec | null {
    if (!this.options.Spec) return null;
    return JSON.parse(JSON.stringify(this.options.Spec)) as MediaProjectSpec;
  }

  private commitSpec(next: MediaProjectSpec, flush: boolean): void {
    this.options.Spec = next;
    this.isInternalDraftInput = !flush;
    try {
      this.options.OnSpecChange?.(next, flush);
    } finally {
      this.isInternalDraftInput = false;
    }
  }

  private hasPlayableMedia(spec: MediaProjectSpec): boolean {
    if (typeof this.options.HasPlayableMedia === 'boolean') {
      return this.options.HasPlayableMedia;
    }
    if (spec.MediaKind === 'image') {
      if (this.options.ImageVariantCardsOverride) {
        return this.options.ImageVariantCardsOverride.some((c) => Boolean(c.ImageUrl || c.Variant.FileID));
      }
      const urls = this.options.ImageVariantUrls ?? {};
      return GetActiveImageVariants(spec).some((v) => Boolean(urls[v.VariantID] || v.FileID));
    }
    return Boolean(this.options.PlayerTracks && this.options.PlayerTracks.length > 0);
  }

  private render(): void {
    if (!this.container) return;
    const doc = this.container.ownerDocument;
    const activeEl = doc.activeElement as HTMLElement | null;
    const activeTestId =
      activeEl && this.container.contains(activeEl)
        ? activeEl.getAttribute('data-testid')
        : null;

    this.destroyChildControllers();
    this.container.innerHTML = '';

    const spec = this.options.Spec;
    const root = CreateMsEl(doc, 'div', 'ms-studio');
    root.setAttribute('data-testid', 'mj-media-studio');
    root.setAttribute('data-media-kind', spec?.MediaKind ?? 'empty');

    if (!spec) {
      const empty = CreateMsEl(doc, 'div', 'ms-empty-stage');
      empty.appendChild(CreateMsIcon(doc, 'fa-solid fa-triangle-exclamation ms-empty-stage__icon'));
      empty.appendChild(CreateMsEl(doc, 'h3', 'ms-empty-stage__title', 'Media production unavailable'));
      empty.appendChild(
        CreateMsEl(doc, 'p', 'ms-empty-stage__msg', 'The media production specification could not be parsed.'),
      );
      root.appendChild(empty);
      this.container.appendChild(root);
      this.lastRenderFingerprint = this.computeRenderFingerprint();
      return;
    }

    const readonly = Boolean(this.options.Readonly);
    const hasMedia = this.hasPlayableMedia(spec);
    const pendingSuggestions = (this.options.Suggestions ?? []).filter((s) => s.Status === 'pending');

    root.appendChild(
      BuildMediaStudioHeader(doc, {
        Spec: spec,
        HasPlayableMedia: hasMedia,
        IsRendering: Boolean(this.options.IsRendering),
        Readonly: readonly,
        CanRequestDirectRender: Boolean(this.options.CanRequestDirectRender),
        CanJumpToRenderInStudio: Boolean(this.options.CanJumpToRenderInStudio),
        ShowOpenInStudioButton: this.options.ShowOpenInStudioButton ?? true,
        BrandKitBadgeLabel: this.options.BrandKitBadgeLabel || 'Brand Kit',
        BrandKitPolicy: this.options.BrandKitPolicy ?? null,
        BrandKitVoiceTone: this.options.BrandKitVoiceTone ?? null,
        TTSModels: this.options.TTSModels ?? [],
        IsSuggestingMode: this.isSuggestingMode,
        PendingSuggestionCount: pendingSuggestions.length,
        OnOpenBrandKitPicker: () => this.options.OnOpenBrandKitPicker?.(),
        OnRequestRender: () => this.options.OnRequestRender?.(),
        OnOpenInStudio: (openCopilot) => this.options.OnOpenInStudio?.(openCopilot),
        OnOpenPublishModal: () => this.options.OnOpenPublishModal?.(),
        OnOpenSourcePicker: () => this.options.OnOpenSourcePicker?.(),
        OnToggleSuggesting: () => {
          this.isSuggestingMode = !this.isSuggestingMode;
          this.options.OnToggleSuggesting?.(this.isSuggestingMode);
          this.render();
        },
      }),
    );

    this.appendStatusBanners(doc, root, readonly);

    if (pendingSuggestions.length > 0 && (this.isSuggestingMode || spec.MediaKind === 'image')) {
      root.appendChild(
        BuildSuggestionsBanner(
          doc,
          pendingSuggestions,
          readonly,
          (s) => this.options.OnAcceptSuggestion?.(s),
          (s) => this.options.OnRejectSuggestion?.(s),
        ),
      );
    }

    if (spec.MediaKind === 'image') {
      root.appendChild(this.buildImageWorkspace(doc, spec, readonly));
    } else if (spec.MediaKind === 'video') {
      root.appendChild(this.buildVideoWorkspace(doc, spec, readonly));
    } else {
      root.appendChild(this.buildAudioWorkspace(doc, spec, readonly));
    }

    this.container.appendChild(root);
    this.lastRenderFingerprint = this.computeRenderFingerprint();

    if (activeTestId) {
      const restored = this.container.querySelector<HTMLElement>(`[data-testid="${activeTestId}"]`);
      restored?.focus();
    }
  }

  private appendStatusBanners(doc: Document, root: HTMLElement, readonly: boolean): void {
    const policy = this.options.BrandKitPolicy;
    if (policy?.Mode === 'selection-required') {
      const b = CreateMsEl(doc, 'div', 'ms-banner');
      b.setAttribute('data-testid', 'brand-kit-selection-required-banner');
      const copy = CreateMsEl(doc, 'div', 'ms-banner__copy');
      copy.appendChild(CreateMsIcon(doc, 'fa-solid fa-palette'));
      copy.appendChild(CreateMsEl(doc, 'span', undefined, policy.Notice || 'Select a Brand Kit before rendering.'));
      b.appendChild(copy);
      if (!readonly) {
        b.appendChild(
          CreateMsButton(doc, {
            Label: 'Choose Brand Kit',
            Variant: 'primary',
            Small: true,
            TestId: 'brand-kit-choose-now-btn',
            OnClick: () => this.options.OnOpenBrandKitPicker?.(),
          }),
        );
      }
      root.appendChild(b);
    } else if (policy?.Mode === 'neutral-fallback') {
      const b = CreateMsEl(doc, 'div', 'ms-banner ms-banner--info');
      b.setAttribute('data-testid', 'brand-kit-neutral-fallback-banner');
      b.textContent = policy.Notice || 'Using neutral brand styling.';
      root.appendChild(b);
    }

    if (this.options.LastPublishBanner) {
      const pub = CreateMsEl(doc, 'div', 'ms-banner ms-banner--success', this.options.LastPublishBanner);
      pub.setAttribute('data-testid', 'media-studio-publish-success');
      root.appendChild(pub);
    }

    if (this.options.StatusNotice) {
      const st = CreateMsEl(doc, 'div', 'ms-status-strip');
      st.setAttribute('role', 'status');
      st.setAttribute('data-testid', 'media-studio-status-notice');
      st.appendChild(CreateMsIcon(doc, 'fa-solid fa-circle-info'));
      st.appendChild(CreateMsEl(doc, 'span', undefined, this.options.StatusNotice));
      root.appendChild(st);
    }
  }

  private buildSideRail(doc: Document, spec: MediaProjectSpec, readonly: boolean): HTMLElement {
    const aside = CreateMsEl(doc, 'aside', 'ms-side-column');
    aside.setAttribute('aria-label', 'Comments and sources');
    aside.appendChild(
      BuildCommentsPanel(doc, {
        Kind: spec.MediaKind,
        Threads: this.options.CommentThreads ?? [],
        PendingPin: this.pendingRegionPin,
        DraftLabel: this.draftCommentLabel,
        DraftBody: this.draftCommentBody,
        CommentError: this.options.CommentError ?? null,
        OnDraftLabelChange: (v) => {
          this.draftCommentLabel = v;
          this.options.OnDraftCommentChange?.(this.draftCommentLabel, this.draftCommentBody);
        },
        OnDraftBodyChange: (v) => {
          this.draftCommentBody = v;
          this.options.OnDraftCommentChange?.(this.draftCommentLabel, this.draftCommentBody);
        },
        OnSubmit: () => {
          if (!this.draftCommentBody.trim()) return;
          this.options.OnSubmitComment?.({
            Label: this.draftCommentLabel.trim(),
            Body: this.draftCommentBody.trim(),
            Pin: this.pendingRegionPin,
            PlayheadMs: this.currentPlayheadMs,
          });
          this.draftCommentLabel = '';
          this.draftCommentBody = '';
          this.pendingRegionPin = null;
          this.isPinCommentMode = false;
          this.render();
        },
        OnResolve: (threadId) => this.options.OnResolveComment?.(threadId),
        OnFocusAnchor: (thread) => {
          if (thread.Anchor.AnchorType === 'TimelineRange') {
            this.SeekToMs((thread.Anchor.ComputedStartSec ?? 0) * 1000);
          } else if (thread.Anchor.VariantID) {
            this.selectedVariantId = thread.Anchor.VariantID;
            this.options.OnSelectVariant?.(thread.Anchor.VariantID);
            this.render();
          }
        },
      }),
    );
    aside.appendChild(
      BuildSourcesPanel(doc, spec, readonly, (srcId) => this.options.OnRemoveSource?.(srcId)),
    );
    return aside;
  }

  private mountPlayerInto(host: HTMLElement, spec: MediaProjectSpec, isAudio: boolean): void {
    const tracks = this.options.PlayerTracks ?? [];
    const cues =
      this.options.TranscriptCues && this.options.TranscriptCues.length > 0
        ? this.options.TranscriptCues
        : BuildTranscriptCuesFromMediaSpec(spec);

    const ctrl = new MJMediaPlayerController({
      Tracks: tracks,
      Transcript: cues,
      ShowTranscript: true,
      ShowTranscriptToggle: true,
      ShowWaveform: isAudio,
      OnTimeUpdate: (ms) => {
        this.currentPlayheadMs = ms;
        this.options.OnPlayerTimeUpdate?.(ms);
      },
    });
    ctrl.Mount(host);
    this.playerCtrl = ctrl;
  }

  private mountTTSInto(
    host: HTMLElement,
    settings: MediaTTSSettings | undefined,
    speakers: MediaSpeakerSpec[],
    showMultiSpeaker: boolean,
    readonly: boolean,
    onSettingsChange: (next: MediaTTSSettings) => void,
    onSpeakersChange?: (next: MediaSpeakerSpec[]) => void,
  ): void {
    const ctrl = new MJMediaTTSSettingsController({
      Models: this.options.TTSModels ?? [],
      Settings: settings,
      Speakers: speakers,
      BrandKitDefaults: this.options.BrandKitTTSDefaults ?? null,
      ShowMultiSpeaker: showMultiSpeaker,
      HideTitle: true,
      Readonly: readonly,
      IsLoading: Boolean(this.options.TTSLoading),
      PreviewingKey: this.options.TTSPreviewingKey ?? null,
      StatusMessage: this.options.TTSStatusMessage ?? null,
      StatusIsError: Boolean(this.options.TTSStatusIsError),
      OnSettingsChange: onSettingsChange,
      OnSpeakersChange: onSpeakersChange,
      OnPreviewVoice: (req) => this.options.OnPreviewTTSVoice?.(req),
    });
    ctrl.Mount(host);
    this.ttsCtrl = ctrl;
  }

  // =========================================================================
  // VIDEO PRODUCTION WORKSPACE
  // =========================================================================

  private buildVideoWorkspace(
    doc: Document,
    spec: VideoMediaProjectSpec,
    readonly: boolean,
  ): HTMLElement {
    const ws = CreateMsEl(doc, 'div', 'ms-workspace');
    ws.setAttribute('data-testid', 'media-studio-video-view');

    const main = CreateMsEl(doc, 'div', 'ms-main-column');
    main.appendChild(this.buildVideoPlayerCard(doc, spec, readonly));
    main.appendChild(this.buildVideoBriefCard(doc, spec, readonly));
    main.appendChild(this.buildVideoTTSCard(doc, spec, readonly));

    const beats = BuildMediaBeatStripItems(spec);
    if (beats.length > 0) {
      main.appendChild(
        BuildBeatTimelineSection(doc, beats, this.selectedBeatId, (id) => this.SelectBeat(id)),
      );
      main.appendChild(this.buildVideoSlotInspectorCard(doc, spec, beats, readonly));
    }

    ws.appendChild(main);
    ws.appendChild(this.buildSideRail(doc, spec, readonly));
    return ws;
  }

  private buildVideoPlayerCard(
    doc: Document,
    spec: VideoMediaProjectSpec,
    readonly: boolean,
  ): HTMLElement {
    const card = CreateMsEl(doc, 'section', 'ms-card');
    card.setAttribute('aria-label', 'Video player');

    const tracks = this.options.PlayerTracks ?? [];
    if (tracks.length > 0) {
      const host = CreateMsEl(doc, 'div', 'ms-stage');
      this.mountPlayerInto(host, spec, false);
      card.appendChild(host);
    } else {
      card.appendChild(
        this.buildUnrenderedStageEmptyState(
          doc,
          'video',
          'fa-solid fa-clapperboard',
          'Not rendered yet',
          'Edit beat slots below or render a cut to preview video playback with synced captions.',
          readonly,
          'video-stage-render-btn',
          'video-stage-render-in-studio-btn',
        ),
      );
    }

    const formats = spec.Video.Brief.Formats.length > 0 ? spec.Video.Brief.Formats : VIDEO_BRIEF_FORMATS;
    const fmtBar = CreateMsEl(doc, 'div', 'ms-format-bar');
    fmtBar.setAttribute('role', 'group');
    fmtBar.setAttribute('aria-label', 'Video aspect ratios');
    for (const fmt of formats) {
      const btn = CreateMsButton(doc, {
        Label: fmt,
        Variant: this.selectedVideoFormat === fmt ? 'active' : 'outline',
        Small: true,
        OnClick: () => {
          this.selectedVideoFormat = fmt;
          this.options.OnSelectVideoFormat?.(fmt);
          this.render();
        },
      });
      btn.setAttribute('data-format', fmt);
      fmtBar.appendChild(btn);
    }
    card.appendChild(fmtBar);
    return card;
  }

  private buildVideoBriefCard(
    doc: Document,
    spec: VideoMediaProjectSpec,
    readonly: boolean,
  ): HTMLElement {
    const card = CreateMsEl(doc, 'section', 'ms-card');
    card.setAttribute('data-testid', 'video-brief-card');
    card.setAttribute('aria-label', 'Video production brief');

    const hdr = CreateMsEl(doc, 'div', 'ms-card__header');
    const title = CreateMsEl(doc, 'h3', 'ms-card__title');
    title.appendChild(CreateMsIcon(doc, 'fa-solid fa-file-lines'));
    title.appendChild(CreateMsEl(doc, 'span', undefined, 'Production Brief'));
    hdr.appendChild(title);
    if (spec.Video.Archetype?.Name) {
      const pill = CreateMsEl(doc, 'span', 'ms-pill', spec.Video.Archetype.Name);
      pill.setAttribute('data-testid', 'video-brief-archetype-pill');
      hdr.appendChild(pill);
    }
    card.appendChild(hdr);

    const stack = CreateMsEl(doc, 'div', 'ms-composer-stack');
    stack.appendChild(
      CreateMsTextareaField(doc, {
        Label: 'Creative Brief / What should this video cover?',
        Value: spec.Video.Brief.OneSentence ?? '',
        Rows: 3,
        Disabled: readonly,
        TestId: 'video-brief-prompt-input',
        OnInput: (v) => {
          const next = this.cloneSpec() as VideoMediaProjectSpec | null;
          if (!next) return;
          next.Video.Brief.OneSentence = v;
          this.commitSpec(next, false);
        },
        OnBlur: () => {
          if (this.options.Spec) this.commitSpec(this.options.Spec, true);
        },
      }),
    );

    const row = CreateMsEl(doc, 'div', 'ms-field-row');
    row.appendChild(
      CreateMsInputField(doc, {
        Label: 'Audience',
        Value: spec.Video.Brief.Audience ?? '',
        Disabled: readonly,
        TestId: 'video-brief-audience-input',
        OnInput: (v) => {
          const next = this.cloneSpec() as VideoMediaProjectSpec | null;
          if (!next) return;
          next.Video.Brief.Audience = v;
          this.commitSpec(next, false);
        },
        OnBlur: () => {
          if (this.options.Spec) this.commitSpec(this.options.Spec, true);
        },
      }),
    );
    const durationSec = Math.round((spec.Video.Brief.TargetDurationTicks ?? 30_000) / MEDIA_TICKS_PER_SECOND);
    row.appendChild(
      CreateMsInputField(doc, {
        Label: 'Target Duration (sec)',
        Type: 'number',
        Min: 5,
        Max: 600,
        Value: String(durationSec),
        Disabled: readonly,
        TestId: 'video-brief-duration-input',
        OnInput: (v) => {
          const parsed = Number(v);
          const next = this.cloneSpec() as VideoMediaProjectSpec | null;
          if (!next || !Number.isFinite(parsed)) return;
          next.Video.Brief.TargetDurationTicks = Math.round(parsed * MEDIA_TICKS_PER_SECOND);
          this.commitSpec(next, false);
        },
        OnBlur: () => {
          if (this.options.Spec) this.commitSpec(this.options.Spec, true);
        },
      }),
    );
    row.appendChild(
      CreateMsInputField(doc, {
        Label: 'Purpose / Key Message',
        Value: spec.Video.Brief.Purpose ?? '',
        Disabled: readonly,
        TestId: 'video-brief-purpose-input',
        OnInput: (v) => {
          const next = this.cloneSpec() as VideoMediaProjectSpec | null;
          if (!next) return;
          next.Video.Brief.Purpose = v;
          this.commitSpec(next, false);
        },
        OnBlur: () => {
          if (this.options.Spec) this.commitSpec(this.options.Spec, true);
        },
      }),
    );
    stack.appendChild(row);

    const pillsRow = CreateMsEl(doc, 'div', 'ms-format-bar');
    for (const fmt of VIDEO_BRIEF_FORMATS) {
      const selected = spec.Video.Brief.Formats.includes(fmt);
      pillsRow.appendChild(
        CreateMsButton(doc, {
          Label: fmt,
          Variant: selected ? 'active' : 'outline',
          Small: true,
          Disabled: readonly,
          TestId: `video-brief-format-${fmt}`,
          OnClick: () => {
            const next = this.cloneSpec() as VideoMediaProjectSpec | null;
            if (!next) return;
            next.Video.Brief.Formats = [fmt];
            this.selectedVideoFormat = fmt;
            this.commitSpec(next, true);
            this.render();
          },
        }),
      );
    }
    for (const mode of VIDEO_CAPTION_MODES) {
      pillsRow.appendChild(
        CreateMsButton(doc, {
          Label: `Captions: ${mode}`,
          Variant: spec.Video.CaptionsMode === mode ? 'active' : 'outline',
          Small: true,
          Disabled: readonly,
          TestId: `video-caption-mode-${mode}`,
          OnClick: () => {
            const next = this.cloneSpec() as VideoMediaProjectSpec | null;
            if (!next) return;
            next.Video.CaptionsMode = mode;
            this.commitSpec(next, true);
            this.render();
          },
        }),
      );
    }
    stack.appendChild(pillsRow);

    if (!readonly && this.options.ShowOpenInStudioButton !== false) {
      const ctaRow = CreateMsEl(doc, 'div', 'ms-format-bar');
      ctaRow.appendChild(
        CreateMsButton(doc, {
          Label: 'Produce in Media Studio',
          Icon: 'fa-solid fa-wand-magic-sparkles',
          Variant: 'outline',
          Small: true,
          TestId: 'video-brief-produce-in-studio-btn',
          OnClick: () => this.options.OnOpenInStudio?.(true),
        }),
      );
      stack.appendChild(ctaRow);
    }
    card.appendChild(stack);
    return card;
  }

  private buildVideoTTSCard(
    doc: Document,
    spec: VideoMediaProjectSpec,
    readonly: boolean,
  ): HTMLElement {
    const card = CreateMsEl(doc, 'section', 'ms-card');
    card.setAttribute('data-testid', 'video-tts-settings-card');
    card.setAttribute('aria-label', 'Voice and narration settings');

    const hdr = CreateMsEl(doc, 'div', 'ms-card__header');
    const title = CreateMsEl(doc, 'h3', 'ms-card__title');
    title.appendChild(CreateMsIcon(doc, 'fa-solid fa-microphone-lines'));
    title.appendChild(CreateMsEl(doc, 'span', undefined, 'Voice & Narration Settings'));
    hdr.appendChild(title);

    const narrationOn = spec.Video.NarrationEnabled !== false;
    const toggleLbl = CreateMsEl(doc, 'label', 'ms-inline-toggle');
    toggleLbl.setAttribute('data-testid', 'video-narration-enabled-toggle');
    const chk = doc.createElement('input');
    chk.type = 'checkbox';
    chk.checked = narrationOn;
    chk.disabled = readonly;
    chk.addEventListener('change', () => {
      if (this.options.OnVideoNarrationEnabledChange) {
        this.options.OnVideoNarrationEnabledChange(chk.checked);
        return;
      }
      const next = this.cloneSpec() as VideoMediaProjectSpec | null;
      if (!next) return;
      next.Video.NarrationEnabled = chk.checked;
      this.commitSpec(next, true);
      this.render();
    });
    toggleLbl.appendChild(chk);
    toggleLbl.appendChild(CreateMsEl(doc, 'span', undefined, 'Enable voiceover narration'));
    hdr.appendChild(toggleLbl);
    card.appendChild(hdr);

    if (narrationOn) {
      const ttsHost = CreateMsEl(doc, 'div');
      this.mountTTSInto(
        ttsHost,
        spec.Video.NarrationSettings,
        [],
        false,
        readonly,
        (nextSettings) => {
          if (this.options.OnTTSSettingsChange) {
            this.options.OnTTSSettingsChange(nextSettings);
            return;
          }
          const next = this.cloneSpec() as VideoMediaProjectSpec | null;
          if (!next) return;
          next.Video.NarrationSettings = nextSettings;
          this.commitSpec(next, true);
        },
      );
      card.appendChild(ttsHost);
    } else {
      const note = CreateMsEl(
        doc,
        'p',
        'ms-muted-text',
        'Voiceover narration is disabled for this video production.',
      );
      note.setAttribute('data-testid', 'video-narration-disabled-note');
      card.appendChild(note);
    }
    return card;
  }

  private buildVideoSlotInspectorCard(
    doc: Document,
    spec: VideoMediaProjectSpec,
    beats: readonly MediaBeatStripItem[],
    readonly: boolean,
  ): HTMLElement {
    const activeBeatId = this.selectedBeatId ?? beats[0]?.BeatID ?? null;
    const beat = activeBeatId ? spec.Video.BeatsById[activeBeatId] : null;
    const card = CreateMsEl(doc, 'section', 'ms-card');
    card.setAttribute('data-testid', 'video-slot-inspector');
    card.setAttribute('aria-label', 'Beat slot inspector');
    if (!beat) return card;

    const hdr = CreateMsEl(doc, 'div', 'ms-card__header');
    const title = CreateMsEl(doc, 'h3', 'ms-card__title');
    title.appendChild(CreateMsIcon(doc, 'fa-solid fa-sliders'));
    title.appendChild(CreateMsEl(doc, 'span', undefined, `Beat Inspector — ${beat.Label}`));
    hdr.appendChild(title);
    card.appendChild(hdr);

    const slotErrors = this.options.SlotValidationErrors ?? [];
    if (slotErrors.length > 0) {
      const alert = CreateMsEl(doc, 'div', 'ms-banner ms-banner--error', slotErrors.join(' '));
      alert.setAttribute('role', 'alert');
      alert.setAttribute('data-testid', 'slot-validation-error');
      card.appendChild(alert);
    }

    const slotMod = FindSlottedModuleForBeat(spec, beat.BeatID);
    if (slotMod && slotMod.SlotSchema.length > 0) {
      const grid = CreateMsEl(doc, 'div', 'ms-slot-grid');
      grid.setAttribute('data-testid', 'typed-slot-fields');
      for (const slot of slotMod.SlotSchema) {
        grid.appendChild(this.buildSlotField(doc, spec, beat.BeatID, slot, readonly));
      }
      card.appendChild(grid);
    }

    const copyHeader = CreateMsEl(doc, 'div', 'ms-card__header');
    copyHeader.appendChild(CreateMsEl(doc, 'strong', undefined, 'On-Screen Headlines & KPI Copy'));
    if (!readonly) {
      copyHeader.appendChild(
        CreateMsButton(doc, {
          Label: 'Add Line',
          Icon: 'fa-solid fa-plus',
          Variant: 'outline',
          Small: true,
          TestId: 'add-beat-copy-line-btn',
          OnClick: () => {
            if (this.options.OnAddBeatCopyLine) {
              this.options.OnAddBeatCopyLine(beat.BeatID);
              return;
            }
            const next = this.cloneSpec() as VideoMediaProjectSpec | null;
            if (!next) return;
            const target = next.Video.BeatsById[beat.BeatID];
            if (!target) return;
            target.OnScreenText = [...(target.OnScreenText ?? []), ''];
            this.commitSpec(next, true);
            this.render();
          },
        }),
      );
    }
    card.appendChild(copyHeader);

    const copyLines = beat.OnScreenText ?? [];
    copyLines.forEach((line, idx) => {
      const input = CreateMsEl(doc, 'input', 'ms-input');
      input.type = 'text';
      input.value = line;
      input.disabled = readonly;
      input.setAttribute('data-testid', `beat-copy-line-${idx}`);
      input.addEventListener('input', () => {
        if (this.options.OnUpdateBeatCopyLine) {
          this.options.OnUpdateBeatCopyLine(beat.BeatID, idx, input.value, false);
          return;
        }
        const next = this.cloneSpec() as VideoMediaProjectSpec | null;
        if (!next) return;
        const target = next.Video.BeatsById[beat.BeatID];
        if (!target) return;
        const updated = [...(target.OnScreenText ?? [])];
        updated[idx] = input.value;
        target.OnScreenText = updated;
        this.commitSpec(next, false);
      });
      input.addEventListener('blur', () => {
        if (this.options.OnUpdateBeatCopyLine) {
          this.options.OnUpdateBeatCopyLine(beat.BeatID, idx, input.value, true);
          return;
        }
        if (this.options.Spec) this.commitSpec(this.options.Spec, true);
      });
      card.appendChild(input);
    });
    return card;
  }

  private buildSlotField(
    doc: Document,
    spec: VideoMediaProjectSpec,
    beatId: string,
    slot: MediaBeatSlotDefinition,
    readonly: boolean,
  ): HTMLElement {
    const slotMod = FindSlottedModuleForBeat(spec, beatId);
    const current = slotMod?.SlotValues[slot.Key];
    const applySlotValue = (value: MediaBeatSlotValue, flush: boolean): void => {
      if (this.options.OnSlotValueChange) {
        this.options.OnSlotValueChange(beatId, slot, value, flush);
        return;
      }
      const next = this.cloneSpec() as VideoMediaProjectSpec | null;
      if (!next) return;
      const mod = FindSlottedModuleForBeat(next, beatId);
      if (!mod) return;
      mod.SlotValues[slot.Key] = value;
      this.commitSpec(next, flush);
    };

    if (slot.Type === 'boolean') {
      const lbl = CreateMsEl(doc, 'label', 'ms-inline-toggle');
      const chk = doc.createElement('input');
      chk.type = 'checkbox';
      chk.checked = current === true;
      chk.disabled = readonly;
      chk.setAttribute('data-testid', `slot-input-${slot.Key}`);
      chk.addEventListener('change', () => applySlotValue(chk.checked, true));
      lbl.appendChild(chk);
      lbl.appendChild(CreateMsEl(doc, 'span', undefined, slot.Label));
      return lbl;
    }

    if (slot.Type === 'enum' && slot.AllowedValues && slot.AllowedValues.length > 0) {
      return CreateMsSelectField(doc, {
        Label: slot.Label,
        Value: String(current ?? slot.AllowedValues[0]),
        Options: slot.AllowedValues.map((v) => ({ Value: String(v), Label: String(v) })),
        Disabled: readonly,
        TestId: `slot-input-${slot.Key}`,
        OnChange: (v) => applySlotValue(v, true),
      });
    }

    let lastRaw: MediaBeatSlotValue = current ?? '';
    return CreateMsInputField(doc, {
      Label: slot.Label,
      Type: slot.Type === 'number' ? 'number' : 'text',
      Value: current === null || current === undefined ? '' : String(current),
      Min: slot.Min,
      Max: slot.Max,
      Disabled: readonly,
      TestId: `slot-input-${slot.Key}`,
      OnInput: (raw) => {
        if (slot.Type === 'number') {
          const parsed = Number(raw);
          lastRaw = Number.isFinite(parsed) ? parsed : raw;
        } else {
          lastRaw = raw;
        }
        applySlotValue(lastRaw, false);
      },
      OnBlur: () => {
        applySlotValue(lastRaw, true);
      },
    });
  }

  // =========================================================================
  // AUDIO PRODUCTION WORKSPACE
  // =========================================================================

  private buildAudioWorkspace(
    doc: Document,
    spec: AudioMediaProjectSpec,
    readonly: boolean,
  ): HTMLElement {
    const ws = CreateMsEl(doc, 'div', 'ms-workspace');
    ws.setAttribute('data-testid', 'media-studio-audio-view');

    const main = CreateMsEl(doc, 'div', 'ms-main-column');
    main.appendChild(this.buildAudioPlayerCard(doc, spec, readonly));
    main.appendChild(this.buildAudioBriefCard(doc, spec, readonly));
    main.appendChild(this.buildAudioTTSCard(doc, spec, readonly));
    main.appendChild(this.buildAudioScriptEditorCard(doc, spec, readonly));

    ws.appendChild(main);
    ws.appendChild(this.buildSideRail(doc, spec, readonly));
    return ws;
  }

  private buildAudioPlayerCard(
    doc: Document,
    spec: AudioMediaProjectSpec,
    readonly: boolean,
  ): HTMLElement {
    const card = CreateMsEl(doc, 'section', 'ms-card');
    card.setAttribute('aria-label', 'Audio waveform player');

    const tracks = this.options.PlayerTracks ?? [];
    if (tracks.length > 0) {
      const host = CreateMsEl(doc, 'div', 'ms-stage');
      this.mountPlayerInto(host, spec, true);
      card.appendChild(host);
    } else {
      card.appendChild(
        this.buildUnrenderedStageEmptyState(
          doc,
          'audio',
          'fa-solid fa-waveform-lines',
          'Audio not rendered yet',
          'Configure voices and script below, then render to preview waveform playback.',
          readonly,
          'audio-stage-render-btn',
          'audio-stage-render-in-studio-btn',
        ),
      );
    }

    const beats = BuildMediaBeatStripItems(spec);
    if (beats.length > 0) {
      const strip = CreateMsEl(doc, 'div', 'ms-chapters');
      strip.setAttribute('data-testid', 'audio-chapters-strip');
      for (const b of beats) {
        strip.appendChild(
          CreateMsButton(doc, {
            Label: `${b.Timecode} · ${b.Label}`,
            Variant: this.selectedBeatId === b.BeatID ? 'active' : 'outline',
            Small: true,
            TestId: `audio-chapter-${b.BeatID}`,
            OnClick: () => this.SelectBeat(b.BeatID),
          }),
        );
      }
      card.appendChild(strip);
    }
    return card;
  }

  private buildAudioBriefCard(
    doc: Document,
    spec: AudioMediaProjectSpec,
    readonly: boolean,
  ): HTMLElement {
    const card = CreateMsEl(doc, 'section', 'ms-card');
    card.setAttribute('data-testid', 'audio-brief-card');
    card.setAttribute('aria-label', 'Audio production brief');

    const hdr = CreateMsEl(doc, 'div', 'ms-card__header');
    const title = CreateMsEl(doc, 'h3', 'ms-card__title');
    title.appendChild(CreateMsIcon(doc, 'fa-solid fa-file-lines'));
    title.appendChild(CreateMsEl(doc, 'span', undefined, 'Audio Production Brief'));
    hdr.appendChild(title);
    card.appendChild(hdr);

    const stack = CreateMsEl(doc, 'div', 'ms-composer-stack');
    stack.appendChild(
      CreateMsTextareaField(doc, {
        Label: 'Objective / Topic',
        Value: spec.Audio.Brief.Objective ?? '',
        Rows: 2,
        Disabled: readonly,
        TestId: 'audio-brief-objective-input',
        OnInput: (v) => {
          const next = this.cloneSpec() as AudioMediaProjectSpec | null;
          if (!next) return;
          next.Audio.Brief.Objective = v;
          this.commitSpec(next, false);
        },
        OnBlur: () => {
          if (this.options.Spec) this.commitSpec(this.options.Spec, true);
        },
      }),
    );

    const row = CreateMsEl(doc, 'div', 'ms-field-row');
    row.appendChild(
      CreateMsInputField(doc, {
        Label: 'Audience',
        Value: spec.Audio.Brief.Audience ?? '',
        Disabled: readonly,
        TestId: 'audio-brief-audience-input',
        OnInput: (v) => {
          const next = this.cloneSpec() as AudioMediaProjectSpec | null;
          if (!next) return;
          next.Audio.Brief.Audience = v;
          this.commitSpec(next, false);
        },
        OnBlur: () => {
          if (this.options.Spec) this.commitSpec(this.options.Spec, true);
        },
      }),
    );
    row.appendChild(
      CreateMsSelectField(doc, {
        Label: 'Format Style',
        Value: spec.Audio.Brief.FormatStyle ?? 'briefing',
        Options: AUDIO_FORMAT_STYLES.map((s) => ({ Value: s, Label: s })),
        Disabled: readonly,
        TestId: 'audio-brief-style-select',
        OnChange: (v) => {
          const next = this.cloneSpec() as AudioMediaProjectSpec | null;
          if (!next) return;
          next.Audio.Brief.FormatStyle = v as AudioProductionBrief['FormatStyle'];
          this.commitSpec(next, true);
        },
      }),
    );
    row.appendChild(
      CreateMsSelectField(doc, {
        Label: 'Output Format',
        Value: spec.Audio.OutputFormat ?? 'mp3',
        Options: [
          { Value: 'mp3', Label: 'MP3' },
          { Value: 'wav', Label: 'WAV' },
        ],
        Disabled: readonly,
        TestId: 'audio-brief-format-select',
        OnChange: (v) => {
          const next = this.cloneSpec() as AudioMediaProjectSpec | null;
          if (!next) return;
          next.Audio.OutputFormat = v === 'wav' ? 'wav' : 'mp3';
          this.commitSpec(next, true);
        },
      }),
    );
    stack.appendChild(row);

    if (!readonly && this.options.ShowOpenInStudioButton !== false) {
      const ctaRow = CreateMsEl(doc, 'div', 'ms-format-bar');
      ctaRow.appendChild(
        CreateMsButton(doc, {
          Label: 'Produce in Media Studio',
          Icon: 'fa-solid fa-wand-magic-sparkles',
          Variant: 'outline',
          Small: true,
          TestId: 'audio-brief-produce-in-studio-btn',
          OnClick: () => this.options.OnOpenInStudio?.(true),
        }),
      );
      stack.appendChild(ctaRow);
    }
    card.appendChild(stack);
    return card;
  }

  private buildAudioTTSCard(
    doc: Document,
    spec: AudioMediaProjectSpec,
    readonly: boolean,
  ): HTMLElement {
    const card = CreateMsEl(doc, 'section', 'ms-card');
    card.setAttribute('data-testid', 'audio-tts-settings-card');
    card.setAttribute('aria-label', 'Voice and TTS model settings');

    const hdr = CreateMsEl(doc, 'div', 'ms-card__header');
    const title = CreateMsEl(doc, 'h3', 'ms-card__title');
    title.appendChild(CreateMsIcon(doc, 'fa-solid fa-microphone-lines'));
    title.appendChild(CreateMsEl(doc, 'span', undefined, 'Voice & TTS Model Settings'));
    hdr.appendChild(title);
    card.appendChild(hdr);

    const activeSpeakers = Object.values(spec.Audio.SpeakersById).filter((s) =>
      IsMediaRecordActive(s.DeletedAt),
    );
    const ttsHost = CreateMsEl(doc, 'div');
    this.mountTTSInto(
      ttsHost,
      spec.Audio.NarrationSettings,
      activeSpeakers,
      true,
      readonly,
      (nextSettings) => {
        if (this.options.OnTTSSettingsChange) {
          this.options.OnTTSSettingsChange(nextSettings);
          return;
        }
        const next = this.cloneSpec() as AudioMediaProjectSpec | null;
        if (!next) return;
        next.Audio.NarrationSettings = nextSettings;
        this.commitSpec(next, true);
      },
      (nextSpeakers) => {
        if (this.options.OnTTSSpeakersChange) {
          this.options.OnTTSSpeakersChange(nextSpeakers);
          return;
        }
        const next = this.cloneSpec() as AudioMediaProjectSpec | null;
        if (!next) return;
        const map: Record<string, MediaSpeakerSpec> = {};
        for (const spk of nextSpeakers) map[spk.SpeakerID] = spk;
        next.Audio.SpeakersById = map;
        this.commitSpec(next, true);
        this.render();
      },
    );
    card.appendChild(ttsHost);
    return card;
  }

  private buildAudioScriptEditorCard(
    doc: Document,
    spec: AudioMediaProjectSpec,
    readonly: boolean,
  ): HTMLElement {
    const card = CreateMsEl(doc, 'section', 'ms-card');
    card.setAttribute('data-testid', 'audio-script-editor');
    card.setAttribute('aria-label', 'Narration script and speaker editor');

    const hdr = CreateMsEl(doc, 'div', 'ms-card__header');
    const title = CreateMsEl(doc, 'h3', 'ms-card__title');
    title.appendChild(CreateMsIcon(doc, 'fa-solid fa-align-left'));
    title.appendChild(CreateMsEl(doc, 'span', undefined, 'Narration Script & Speakers'));
    hdr.appendChild(title);
    card.appendChild(hdr);

    const speakers = Object.values(spec.Audio.SpeakersById).filter((s) =>
      IsMediaRecordActive(s.DeletedAt),
    );
    const spkBar = CreateMsEl(doc, 'div', 'ms-speakers-bar');
    spkBar.setAttribute('data-testid', 'audio-speakers-list');
    for (const spk of speakers) {
      const pill = CreateMsEl(
        doc,
        'span',
        'ms-pill',
        `${spk.Name} (${spk.VoiceName || spk.VoiceID || 'Default'})`,
      );
      pill.setAttribute('data-testid', `audio-speaker-${spk.SpeakerID}`);
      spkBar.appendChild(pill);
    }
    card.appendChild(spkBar);

    if (!readonly) {
      const addSpkRow = CreateMsEl(doc, 'div', 'ms-add-line-row');
      const nameIn = CreateMsEl(doc, 'input', 'ms-input');
      nameIn.placeholder = 'Speaker name';
      nameIn.value = this.newSpeakerName;
      nameIn.setAttribute('data-testid', 'new-speaker-name-input');
      nameIn.addEventListener('input', () => {
        this.newSpeakerName = nameIn.value;
      });
      const voiceIn = CreateMsEl(doc, 'input', 'ms-input');
      voiceIn.placeholder = 'Voice ID (e.g. coral)';
      voiceIn.value = this.newSpeakerVoice;
      voiceIn.setAttribute('data-testid', 'new-speaker-voice-input');
      voiceIn.addEventListener('input', () => {
        this.newSpeakerVoice = voiceIn.value;
      });
      addSpkRow.appendChild(nameIn);
      addSpkRow.appendChild(voiceIn);
      addSpkRow.appendChild(
        CreateMsButton(doc, {
          Label: 'Add Speaker',
          Variant: 'outline',
          Small: true,
          TestId: 'add-speaker-btn',
          OnClick: () => {
            if (!this.newSpeakerName.trim()) return;
            const n = this.newSpeakerName.trim();
            const v = this.newSpeakerVoice.trim() || 'coral';
            this.newSpeakerName = '';
            this.newSpeakerVoice = '';
            if (this.options.OnAddAudioSpeaker) {
              this.options.OnAddAudioSpeaker(n, v);
              return;
            }
            const next = this.cloneSpec() as AudioMediaProjectSpec | null;
            if (!next) return;
            const id = `spk-${Date.now()}`;
            next.Audio.SpeakersById[id] = {
              SpeakerID: id,
              Name: n,
              Provider: 'OpenAI',
              VoiceID: v,
              VoiceName: v,
            };
            this.commitSpec(next, true);
            this.render();
          },
        }),
      );
      card.appendChild(addSpkRow);
    }

    const timeline = ComputeMediaMasterTimeline(spec);
    const beats = GetActiveOrderedBeats(spec);
    const spansByLineId = timeline?.LinesById ?? {};
    const spansByBeatId = timeline?.BeatsById ?? {};

    for (const beat of beats) {
      const chap = CreateMsEl(doc, 'div', 'ms-script-chapter');
      const chapHdr = CreateMsEl(doc, 'button', 'ms-script-chapter__hdr');
      chapHdr.type = 'button';
      chapHdr.appendChild(CreateMsEl(doc, 'span', undefined, beat.Label));
      const bSpan = spansByBeatId[beat.BeatID];
      chapHdr.appendChild(
        CreateMsEl(doc, 'span', 'ms-timecode', FormatAudioLineTimecode(bSpan?.StartTicks ?? 0)),
      );
      chapHdr.addEventListener('click', () => this.SelectBeat(beat.BeatID));
      chap.appendChild(chapHdr);

      const beatLineMetas = Object.values(spec.Audio.LineMetaById).filter(
        (m) => IsMediaRecordActive(m.DeletedAt) && m.BeatID === beat.BeatID,
      );
      for (const metaRec of beatLineMetas) {
        const lineBox = CreateMsEl(doc, 'div', 'ms-script-line');
        lineBox.setAttribute('data-testid', `audio-line-${metaRec.LineID}`);
        const meta = CreateMsEl(doc, 'div', 'ms-script-line__meta');
        const lSpan = spansByLineId[metaRec.LineID];
        meta.appendChild(
          CreateMsEl(doc, 'span', 'ms-timecode', FormatAudioLineTimecode(lSpan?.StartTicks ?? 0)),
        );
        if (speakers.length > 0) {
          const sel = CreateMsEl(doc, 'select', 'ms-select');
          sel.disabled = readonly;
          for (const spk of speakers) {
            const opt = doc.createElement('option');
            opt.value = spk.SpeakerID;
            opt.textContent = spk.Name;
            if (spk.SpeakerID === metaRec.SpeakerID) opt.selected = true;
            sel.appendChild(opt);
          }
          sel.addEventListener('change', () => {
            if (this.options.OnUpdateAudioLineSpeaker) {
              this.options.OnUpdateAudioLineSpeaker(metaRec.LineID, sel.value);
              return;
            }
            const next = this.cloneSpec() as AudioMediaProjectSpec | null;
            if (!next || !next.Audio.LineMetaById[metaRec.LineID]) return;
            next.Audio.LineMetaById[metaRec.LineID].SpeakerID = sel.value;
            this.commitSpec(next, true);
          });
          meta.appendChild(sel);
        }
        lineBox.appendChild(meta);

        const ta = CreateMsEl(doc, 'textarea', 'ms-textarea');
        ta.rows = 2;
        ta.value = spec.Audio.NarrationLinesById[metaRec.LineID] ?? '';
        ta.disabled = readonly;
        ta.setAttribute('data-testid', `audio-line-input-${metaRec.LineID}`);
        ta.addEventListener('input', () => {
          if (this.options.OnUpdateAudioLineText) {
            this.options.OnUpdateAudioLineText(metaRec.LineID, ta.value, false);
            return;
          }
          const next = this.cloneSpec() as AudioMediaProjectSpec | null;
          if (!next) return;
          next.Audio.NarrationLinesById[metaRec.LineID] = ta.value;
          this.commitSpec(next, false);
        });
        ta.addEventListener('blur', () => {
          if (this.options.OnUpdateAudioLineText) {
            this.options.OnUpdateAudioLineText(metaRec.LineID, ta.value, true);
            return;
          }
          if (this.options.Spec) this.commitSpec(this.options.Spec, true);
        });
        lineBox.appendChild(ta);
        chap.appendChild(lineBox);
      }

      if (!readonly && this.selectedBeatId === beat.BeatID) {
        const addRow = CreateMsEl(doc, 'div', 'ms-add-line-row');
        const lineIn = CreateMsEl(doc, 'input', 'ms-input');
        lineIn.placeholder = 'Add spoken line to this chapter...';
        lineIn.value = this.newAudioLineText;
        lineIn.setAttribute('data-testid', 'audio-new-line-input');
        lineIn.addEventListener('input', () => {
          this.newAudioLineText = lineIn.value;
        });
        addRow.appendChild(lineIn);
        addRow.appendChild(
          CreateMsButton(doc, {
            Label: 'Add Line',
            Variant: 'outline',
            Small: true,
            TestId: 'audio-add-line-btn',
            OnClick: () => {
              if (!this.newAudioLineText.trim()) return;
              const txt = this.newAudioLineText.trim();
              this.newAudioLineText = '';
              if (this.options.OnAddAudioLine) {
                this.options.OnAddAudioLine(beat.BeatID, txt);
                return;
              }
              const next = this.cloneSpec() as AudioMediaProjectSpec | null;
              if (!next) return;
              const id = `line-${Date.now()}`;
              next.Audio.NarrationLinesById[id] = txt;
              next.Audio.LineMetaById[id] = {
                LineID: id,
                BeatID: beat.BeatID,
                OrderKey: `z${Object.keys(next.Audio.LineMetaById).length}`,
                ...(speakers[0] ? { SpeakerID: speakers[0].SpeakerID } : {}),
              };
              this.commitSpec(next, true);
              this.render();
            },
          }),
        );
        chap.appendChild(addRow);
      }
      card.appendChild(chap);
    }
    return card;
  }

  // =========================================================================
  // IMAGE PRODUCTION WORKSPACE
  // =========================================================================

  private buildImageWorkspace(
    doc: Document,
    spec: ImageMediaProjectSpec,
    readonly: boolean,
  ): HTMLElement {
    const ws = CreateMsEl(doc, 'div', 'ms-workspace');
    ws.setAttribute('data-testid', 'media-studio-image-view');

    let cards: MediaImageVariantCard[];
    if (this.options.ImageVariantCardsOverride) {
      cards = this.options.ImageVariantCardsOverride;
    } else {
      const variants = GetActiveImageVariants(spec);
      const urls = this.options.ImageVariantUrls ?? {};
      cards = variants.map((v) => ({
        Variant: v,
        Iteration: v.IterationID ? (spec.Image.IterationsById[v.IterationID] ?? null) : null,
        ImageUrl: urls[v.VariantID] ?? null,
        AnnotationCount: Object.values(spec.Image.RegionAnnotations).filter(
          (a) => IsMediaRecordActive(a.DeletedAt) && a.VariantID === v.VariantID,
        ).length,
      }));
    }

    const selectedCard =
      cards.find((c) => c.Variant.VariantID === this.selectedVariantId) ?? cards[0] ?? null;
    const compareCard =
      cards.find((c) => c.Variant.VariantID === this.compareVariantId) ??
      cards.find((c) => c.Variant.VariantID !== selectedCard?.Variant.VariantID) ??
      null;

    const main = CreateMsEl(doc, 'div', 'ms-main-column');
    main.appendChild(
      this.buildImageHeroCard(doc, spec, selectedCard, compareCard, cards.length, readonly),
    );
    if (cards.length > 0) {
      main.appendChild(
        BuildImageVariantGallery(
          doc,
          cards,
          selectedCard?.Variant.VariantID ?? null,
          compareCard?.Variant.VariantID ?? null,
          (id) => {
            this.selectedVariantId = id;
            this.options.OnSelectVariant?.(id);
            this.render();
          },
          (id) => {
            this.compareVariantId = id;
            this.isCompareMode = true;
            this.options.OnCompareVariant?.(id);
            this.options.OnToggleCompareMode?.(true);
            this.render();
          },
        ),
      );
    }
    main.appendChild(this.buildImageBriefComposerCard(doc, spec, readonly));

    ws.appendChild(main);
    ws.appendChild(this.buildSideRail(doc, spec, readonly));
    return ws;
  }

  private buildImageHeroCard(
    doc: Document,
    spec: ImageMediaProjectSpec,
    selectedCard: MediaImageVariantCard | null,
    compareCard: MediaImageVariantCard | null,
    totalVariants: number,
    readonly: boolean,
  ): HTMLElement {
    const card = CreateMsEl(doc, 'section', 'ms-card');
    card.setAttribute('aria-label', 'Selected image preview');

    const hdr = CreateMsEl(doc, 'div', 'ms-card__header');
    const title = CreateMsEl(doc, 'h3', 'ms-card__title');
    title.appendChild(CreateMsIcon(doc, 'fa-solid fa-image'));
    title.appendChild(
      CreateMsEl(
        doc,
        'span',
        undefined,
        this.isCompareMode ? 'Side-by-Side Variant Compare' : 'Selected Hero Preview',
      ),
    );
    hdr.appendChild(title);

    const ctrls = CreateMsEl(doc, 'div', 'ms-card__controls');
    ctrls.appendChild(
      CreateMsButton(doc, {
        Label: this.isPinCommentMode ? 'Click Image to Pin' : 'Pin @Agent Comment',
        Icon: 'fa-solid fa-location-dot',
        Variant: this.isPinCommentMode ? 'primary' : 'outline',
        Small: true,
        TestId: 'image-pin-comment-toggle',
        OnClick: () => {
          this.isPinCommentMode = !this.isPinCommentMode;
          this.options.OnTogglePinCommentMode?.(this.isPinCommentMode);
          this.render();
        },
      }),
    );
    if (totalVariants > 1) {
      ctrls.appendChild(
        CreateMsButton(doc, {
          Label: this.isCompareMode ? 'Single View' : 'Compare Side-by-Side',
          Icon: 'fa-solid fa-table-columns',
          Variant: this.isCompareMode ? 'primary' : 'outline',
          Small: true,
          TestId: 'image-compare-toggle',
          OnClick: () => {
            this.isCompareMode = !this.isCompareMode;
            this.options.OnToggleCompareMode?.(this.isCompareMode);
            this.render();
          },
        }),
      );
    }
    hdr.appendChild(ctrls);
    card.appendChild(hdr);

    if (this.isCompareMode && selectedCard && compareCard) {
      const grid = CreateMsEl(doc, 'div', 'ms-compare-grid');
      grid.setAttribute('data-testid', 'image-compare-grid');
      grid.appendChild(this.buildComparePane(doc, selectedCard, 'image-compare-left'));
      grid.appendChild(this.buildComparePane(doc, compareCard, 'image-compare-right'));
      card.appendChild(grid);
    } else if (selectedCard) {
      card.appendChild(this.buildImageHeroCanvas(doc, spec, selectedCard, readonly));
    } else {
      card.appendChild(
        this.buildUnrenderedStageEmptyState(
          doc,
          'image',
          'fa-solid fa-wand-magic-sparkles',
          'No image variants yet',
          'Write a creative brief or prompt below to generate your first image variant.',
          readonly,
          'image-stage-render-btn',
          'image-stage-render-in-studio-btn',
        ),
      );
    }
    return card;
  }

  private buildComparePane(
    doc: Document,
    item: MediaImageVariantCard,
    testId: string,
  ): HTMLElement {
    const pane = CreateMsEl(doc, 'div', 'ms-compare-pane');
    pane.setAttribute('data-testid', testId);
    pane.appendChild(
      CreateMsEl(
        doc,
        'div',
        'ms-compare-pane__label',
        `${item.Variant.Label || item.Variant.VariantID} (${item.Variant.Width}×${item.Variant.Height})`,
      ),
    );
    if (item.ImageUrl) {
      const img = CreateMsEl(doc, 'img', 'ms-hero-img');
      img.src = item.ImageUrl;
      img.alt = item.Variant.Label || item.Variant.VariantID;
      pane.appendChild(img);
    } else {
      pane.appendChild(
        CreateMsEl(
          doc,
          'div',
          'ms-empty-stage',
          `${item.Variant.Format.toUpperCase()} · ${item.Variant.Width}×${item.Variant.Height}`,
        ),
      );
    }
    return pane;
  }

  private buildImageHeroCanvas(
    doc: Document,
    spec: ImageMediaProjectSpec,
    hero: MediaImageVariantCard,
    readonly: boolean,
  ): HTMLElement {
    const canvas = CreateMsEl(
      doc,
      'div',
      this.isPinCommentMode ? 'ms-hero-canvas ms-hero-canvas--pinning' : 'ms-hero-canvas',
    );
    canvas.setAttribute('data-testid', 'image-hero-canvas');

    const stage = CreateMsEl(doc, 'div', 'ms-hero-stage');
    stage.setAttribute('data-testid', 'image-hero-stage');

    let imgEl: HTMLImageElement | null = null;
    if (hero.ImageUrl) {
      imgEl = CreateMsEl(doc, 'img', 'ms-hero-img');
      imgEl.src = hero.ImageUrl;
      imgEl.alt = hero.Variant.Label || spec.Title;
      stage.appendChild(imgEl);
    } else {
      stage.appendChild(
        this.buildUnrenderedStageEmptyState(
          doc,
          'image',
          'fa-solid fa-wand-magic-sparkles',
          hero.Variant.Label || hero.Variant.VariantID,
          `${hero.Variant.Width}×${hero.Variant.Height} ${hero.Variant.Format.toUpperCase()}`,
          readonly,
          'image-stage-render-btn',
          'image-stage-render-in-studio-btn',
        ),
      );
    }

    const overlay = CreateMsEl(doc, 'div', 'ms-hero-pin-overlay');
    overlay.setAttribute('data-testid', 'image-hero-pin-overlay');
    const annotations = Object.values(spec.Image.RegionAnnotations).filter(
      (a) => IsMediaRecordActive(a.DeletedAt) && a.VariantID === hero.Variant.VariantID,
    );
    annotations.forEach((ann, idx) => {
      const pin = CreateMsEl(doc, 'button', 'ms-region-pin', String(idx + 1));
      pin.type = 'button';
      pin.style.left = `${ann.X * 100}%`;
      pin.style.top = `${ann.Y * 100}%`;
      pin.setAttribute('data-testid', `image-region-pin-${ann.AnnotationID}`);
      pin.title = ann.Label || `Region pin #${idx + 1}`;
      overlay.appendChild(pin);
    });
    if (this.pendingRegionPin) {
      const pending = CreateMsEl(doc, 'span', 'ms-region-pin ms-region-pin--pending', '+');
      pending.style.left = `${this.pendingRegionPin.X * 100}%`;
      pending.style.top = `${this.pendingRegionPin.Y * 100}%`;
      pending.setAttribute('data-testid', 'image-region-pin-pending');
      overlay.appendChild(pending);
    }
    stage.appendChild(overlay);
    canvas.appendChild(stage);

    canvas.addEventListener('click', (ev) => {
      if (!this.isPinCommentMode) return;
      let stageRect = stage.getBoundingClientRect();
      if (stageRect.width <= 0 || stageRect.height <= 0) {
        stageRect = canvas.getBoundingClientRect();
      }
      if (stageRect.width <= 0 || stageRect.height <= 0) return;
      let normX = (ev.clientX - stageRect.left) / stageRect.width;
      let normY = (ev.clientY - stageRect.top) / stageRect.height;
      let bounds: MediaStudioHeroOverlayBounds | undefined;
      if (imgEl && imgEl.naturalWidth > 0 && imgEl.naturalHeight > 0) {
        const imgRect = imgEl.getBoundingClientRect();
        const refRect = imgRect.width > 0 && imgRect.height > 0 ? imgRect : stageRect;
        const contained = ComputeContainedImageRect(
          refRect.width,
          refRect.height,
          imgEl.naturalWidth,
          imgEl.naturalHeight,
        );
        if (contained) {
          const offsetLeft = refRect.left - stageRect.left + contained.Left;
          const offsetTop = refRect.top - stageRect.top + contained.Top;
          const rx = ev.clientX - stageRect.left - offsetLeft;
          const ry = ev.clientY - stageRect.top - offsetTop;
          if (rx < 0 || ry < 0 || rx > contained.Width || ry > contained.Height) return;
          normX = rx / contained.Width;
          normY = ry / contained.Height;
          bounds = {
            OffsetLeft: offsetLeft,
            OffsetTop: offsetTop,
            Width: contained.Width,
            Height: contained.Height,
          };
        }
      }
      this.pendingRegionPin = {
        X: Math.max(0, Math.min(1, normX)),
        Y: Math.max(0, Math.min(1, normY)),
      };
      this.options.OnRegionPinPicked?.(this.pendingRegionPin, bounds);
      this.render();
    });
    return canvas;
  }

  private buildImageBriefComposerCard(
    doc: Document,
    spec: ImageMediaProjectSpec,
    readonly: boolean,
  ): HTMLElement {
    const card = CreateMsEl(doc, 'section', 'ms-card');
    card.setAttribute('aria-label', 'Creative brief and prompt composer');
    const hdr = CreateMsEl(doc, 'div', 'ms-card__header');
    const title = CreateMsEl(doc, 'h3', 'ms-card__title');
    title.appendChild(CreateMsIcon(doc, 'fa-solid fa-wand-magic-sparkles'));
    title.appendChild(CreateMsEl(doc, 'span', undefined, 'Creative Brief & Prompt Composer'));
    hdr.appendChild(title);
    card.appendChild(hdr);

    const stack = CreateMsEl(doc, 'div', 'ms-composer-stack');
    stack.appendChild(
      CreateMsTextareaField(doc, {
        Label: 'Objective',
        Value: spec.Image.CreativeBrief.Objective ?? '',
        Rows: 2,
        Disabled: readonly,
        TestId: 'image-brief-objective-input',
        OnInput: (v) => {
          const next = this.cloneSpec() as ImageMediaProjectSpec | null;
          if (!next) return;
          next.Image.CreativeBrief.Objective = v;
          this.commitSpec(next, false);
        },
        OnBlur: () => {
          if (this.options.Spec) this.commitSpec(this.options.Spec, true);
        },
      }),
    );

    const row1 = CreateMsEl(doc, 'div', 'ms-field-row');
    row1.appendChild(
      CreateMsInputField(doc, {
        Label: 'Subject',
        Value: spec.Image.CreativeBrief.Subject ?? '',
        Disabled: readonly,
        TestId: 'image-brief-subject-input',
        OnInput: (v) => {
          const next = this.cloneSpec() as ImageMediaProjectSpec | null;
          if (!next) return;
          next.Image.CreativeBrief.Subject = v;
          this.commitSpec(next, false);
        },
        OnBlur: () => {
          if (this.options.Spec) this.commitSpec(this.options.Spec, true);
        },
      }),
    );
    row1.appendChild(
      CreateMsInputField(doc, {
        Label: 'Audience',
        Value: spec.Image.CreativeBrief.Audience ?? '',
        Disabled: readonly,
        TestId: 'image-brief-audience-input',
        OnInput: (v) => {
          const next = this.cloneSpec() as ImageMediaProjectSpec | null;
          if (!next) return;
          next.Image.CreativeBrief.Audience = v;
          this.commitSpec(next, false);
        },
        OnBlur: () => {
          if (this.options.Spec) this.commitSpec(this.options.Spec, true);
        },
      }),
    );
    stack.appendChild(row1);

    const row2 = CreateMsEl(doc, 'div', 'ms-field-row');
    row2.appendChild(
      CreateMsSelectField(doc, {
        Label: 'Style Preset',
        Value: spec.Image.CreativeBrief.StylePreset ?? 'editorial',
        Options: IMAGE_STYLE_PRESETS.map((s) => ({ Value: s, Label: s })),
        Disabled: readonly,
        TestId: 'image-style-preset-select',
        OnChange: (v) => {
          const next = this.cloneSpec() as ImageMediaProjectSpec | null;
          if (!next) return;
          next.Image.CreativeBrief.StylePreset = v as ImageStylePreset;
          this.commitSpec(next, true);
        },
      }),
    );
    row2.appendChild(
      CreateMsSelectField(doc, {
        Label: 'Aspect Ratio',
        Value: spec.Image.CreativeBrief.AspectRatio ?? '16:9',
        Options: IMAGE_ASPECT_RATIOS.map((r) => ({ Value: r, Label: r })),
        Disabled: readonly,
        TestId: 'image-aspect-ratio-select',
        OnChange: (v) => {
          const next = this.cloneSpec() as ImageMediaProjectSpec | null;
          if (!next) return;
          next.Image.CreativeBrief.AspectRatio = v as ImageAspectRatio;
          this.commitSpec(next, true);
        },
      }),
    );
    row2.appendChild(
      CreateMsSelectField(doc, {
        Label: 'Output Format',
        Value: spec.Image.CreativeBrief.OutputFormat ?? 'png',
        Options: IMAGE_OUTPUT_FORMATS.map((f) => ({ Value: f, Label: f.toUpperCase() })),
        Disabled: readonly,
        TestId: 'image-format-select',
        OnChange: (v) => {
          const next = this.cloneSpec() as ImageMediaProjectSpec | null;
          if (!next) return;
          next.Image.CreativeBrief.OutputFormat = v as ImageOutputFormat;
          this.commitSpec(next, true);
        },
      }),
    );
    stack.appendChild(row2);

    const modesRow = CreateMsEl(doc, 'div', 'ms-edit-modes');
    for (const m of IMAGE_EDIT_MODES) {
      modesRow.appendChild(
        CreateMsButton(doc, {
          Label: m.Label,
          Icon: m.Icon,
          Variant: this.imageEditMode === m.Id ? 'active' : 'outline',
          Small: true,
          Disabled: readonly,
          TestId: `image-edit-mode-${m.Id}`,
          OnClick: () => {
            this.imageEditMode = m.Id;
            this.options.OnDraftPromptChange?.(this.draftPrompt, this.draftNegativePrompt, this.imageEditMode);
            this.render();
          },
        }),
      );
    }
    stack.appendChild(modesRow);

    stack.appendChild(
      CreateMsTextareaField(doc, {
        Label: 'Generation Prompt',
        Value: this.draftPrompt,
        Rows: 2,
        Placeholder: 'Describe lighting, composition, and focal details...',
        Disabled: readonly,
        TestId: 'image-prompt-input',
        OnInput: (v) => {
          this.draftPrompt = v;
          this.options.OnDraftPromptChange?.(this.draftPrompt, this.draftNegativePrompt, this.imageEditMode);
        },
      }),
    );
    stack.appendChild(
      CreateMsInputField(doc, {
        Label: 'Negative Prompt (optional)',
        Value: this.draftNegativePrompt,
        Placeholder: 'Elements to avoid...',
        Disabled: readonly,
        TestId: 'image-negative-prompt-input',
        OnInput: (v) => {
          this.draftNegativePrompt = v;
          this.options.OnDraftPromptChange?.(this.draftPrompt, this.draftNegativePrompt, this.imageEditMode);
        },
      }),
    );

    const canSubmitPrompt = this.options.CanSubmitImagePrompt ?? Boolean(this.options.CanRequestDirectRender);
    if (!canSubmitPrompt) {
      const notice = CreateMsEl(
        doc,
        'div',
        'ms-banner ms-banner--info',
        'Direct image generation is unavailable in this host. Open in Media Studio to generate.',
      );
      notice.setAttribute('data-testid', 'image-generation-unavailable-notice');
      stack.appendChild(notice);
    }

    const submitRow = CreateMsEl(doc, 'div', 'ms-format-bar');
    // Primary action button ALWAYS leftmost
    submitRow.appendChild(
      CreateMsButton(doc, {
        Label: 'Generate Image',
        Icon: 'fa-solid fa-wand-magic-sparkles',
        Variant: 'primary',
        Disabled: readonly || !canSubmitPrompt,
        TestId: 'image-prompt-submit-btn',
        OnClick: () => {
          this.options.OnImagePromptSubmit?.({
            EditMode: this.imageEditMode,
            Prompt: this.draftPrompt.trim() || spec.Image.CreativeBrief.Objective || spec.Title,
            NegativePrompt: this.draftNegativePrompt.trim(),
          });
        },
      }),
    );
    if (!readonly && this.options.ShowOpenInStudioButton !== false) {
      submitRow.appendChild(
        CreateMsButton(doc, {
          Label: 'Produce in Media Studio',
          Icon: 'fa-solid fa-up-right-from-square',
          Variant: 'outline',
          TestId: 'image-brief-produce-in-studio-btn',
          OnClick: () => this.options.OnOpenInStudio?.(true),
        }),
      );
    }
    stack.appendChild(submitRow);
    stack.appendChild(BuildImageIterationHistory(doc, spec));
    card.appendChild(stack);
    return card;
  }

  private buildUnrenderedStageEmptyState(
    doc: Document,
    kind: MediaKind,
    icon: string,
    title: string,
    message: string,
    readonly: boolean,
    renderBtnTestId: string,
    jumpBtnTestId: string,
  ): HTMLElement {
    const empty = CreateMsEl(doc, 'div', 'ms-empty-stage');
    empty.appendChild(CreateMsIcon(doc, `${icon} ms-empty-stage__icon`));
    empty.appendChild(CreateMsEl(doc, 'h3', 'ms-empty-stage__title', title));
    empty.appendChild(CreateMsEl(doc, 'p', 'ms-empty-stage__msg', message));
    if (!readonly && this.options.CanRequestDirectRender) {
      const action = ResolveMediaStudioRenderAction(kind, false);
      empty.appendChild(
        CreateMsButton(doc, {
          Label: action.Label,
          Icon: action.Icon,
          Variant: 'primary',
          TestId: renderBtnTestId,
          OnClick: () => this.options.OnRequestRender?.(),
        }),
      );
    } else if (!readonly && this.options.CanJumpToRenderInStudio) {
      empty.appendChild(
        CreateMsButton(doc, {
          Label: 'Render in Media Studio',
          Icon: 'fa-solid fa-play',
          Variant: 'primary',
          TestId: jumpBtnTestId,
          OnClick: () => this.options.OnOpenInStudio?.(true),
        }),
      );
    }
    return empty;
  }
}

/**
 * Pure L1R React 19 wrapper mounting {@link MJMediaStudioController} from
 * `@memberjunction/artifacts-core/dom` with zero MJ runtime dependencies and zero duplicated HTML.
 */

import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  type CSSProperties,
} from 'react';
import type {
  ImageEditMode,
  MediaBrandKitPolicyResult,
  MediaBrandKitTTSDefaults,
  MediaProjectSpec,
  MediaStudioCommentThread,
  MediaStudioSuggestionItem,
  MediaTrack,
  MediaTranscriptCue,
  MediaTTSModelOption,
  MediaVideoFormat,
} from '@memberjunction/artifacts-core';
import {
  MJMediaStudioController,
  type MediaTTSVoicePreviewRequest,
  type MJMediaPlayerController,
  type MJMediaTTSSettingsController,
} from '@memberjunction/artifacts-core/dom';

/** Imperative ref handle exposed by {@link MJMediaStudio}. */
export interface MJMediaStudioHandle {
  SeekToMs: (ms: number) => void;
  SelectBeat: (beatId: string) => void;
  GetPlayerController: () => MJMediaPlayerController | null;
  GetTTSController: () => MJMediaTTSSettingsController | null;
  GetRootElement: () => HTMLDivElement | null;
}

/** Props for the pure L1R {@link MJMediaStudio} React 19 widget. */
export interface MJMediaStudioProps {
  Spec: MediaProjectSpec | null;
  Readonly?: boolean;
  IsRendering?: boolean;
  ShowOpenInStudioButton?: boolean;
  CanRequestDirectRender?: boolean;
  CanJumpToRenderInStudio?: boolean;
  PlayerTracks?: MediaTrack[];
  TranscriptCues?: MediaTranscriptCue[];
  ImageVariantUrls?: Record<string, string>;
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
  OnSpecChange?: (nextSpec: MediaProjectSpec, flush: boolean) => void;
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
  OnRegionPinPicked?: (pin: { X: number; Y: number }) => void;
  OnImagePromptSubmit?: (req: {
    EditMode: ImageEditMode;
    Prompt: string;
    NegativePrompt: string;
  }) => void;
  OnPreviewTTSVoice?: (request: MediaTTSVoicePreviewRequest) => void;
  OnSubmitComment?: (comment: {
    Label: string;
    Body: string;
    Pin: { X: number; Y: number } | null;
    PlayheadMs: number;
  }) => void;
  OnResolveComment?: (threadId: string) => void;
  OnPlayerTimeUpdate?: (ms: number) => void;
  ClassName?: string;
  Style?: CSSProperties;
  TestId?: string;
}

/** Pure L1R React 19 Media Studio workspace mounting {@link MJMediaStudioController}. */
export const MJMediaStudio = forwardRef<MJMediaStudioHandle, MJMediaStudioProps>(
  function MJMediaStudio(props, ref) {
    const hostRef = useRef<HTMLDivElement | null>(null);
    const ctrlRef = useRef<MJMediaStudioController | null>(null);

    useEffect(() => {
      const host = hostRef.current;
      if (!host) return;
      const ctrl = new MJMediaStudioController({
        Spec: props.Spec,
        Readonly: props.Readonly,
        IsRendering: props.IsRendering,
        ShowOpenInStudioButton: props.ShowOpenInStudioButton,
        CanRequestDirectRender: props.CanRequestDirectRender,
        CanJumpToRenderInStudio: props.CanJumpToRenderInStudio,
        PlayerTracks: props.PlayerTracks,
        TranscriptCues: props.TranscriptCues,
        ImageVariantUrls: props.ImageVariantUrls,
        BrandKitBadgeLabel: props.BrandKitBadgeLabel,
        BrandKitPolicy: props.BrandKitPolicy,
        BrandKitVoiceTone: props.BrandKitVoiceTone,
        BrandKitTTSDefaults: props.BrandKitTTSDefaults,
        TTSModels: props.TTSModels,
        TTSLoading: props.TTSLoading,
        TTSPreviewingKey: props.TTSPreviewingKey,
        TTSStatusMessage: props.TTSStatusMessage,
        TTSStatusIsError: props.TTSStatusIsError,
        LastPublishBanner: props.LastPublishBanner,
        StatusNotice: props.StatusNotice,
        Suggestions: props.Suggestions,
        CommentThreads: props.CommentThreads,
        CommentError: props.CommentError,
        SlotValidationErrors: props.SlotValidationErrors,
        SelectedVideoFormat: props.SelectedVideoFormat,
        SelectedBeatID: props.SelectedBeatID,
        SelectedVariantID: props.SelectedVariantID,
        CompareVariantID: props.CompareVariantID,
        IsCompareMode: props.IsCompareMode,
        IsPinCommentMode: props.IsPinCommentMode,
        IsSuggestingMode: props.IsSuggestingMode,
        PendingRegionPin: props.PendingRegionPin,
        OnSpecChange: props.OnSpecChange,
        OnRequestRender: props.OnRequestRender,
        OnOpenInStudio: props.OnOpenInStudio,
        OnOpenPublishModal: props.OnOpenPublishModal,
        OnOpenBrandKitPicker: props.OnOpenBrandKitPicker,
        OnOpenSourcePicker: props.OnOpenSourcePicker,
        OnRemoveSource: props.OnRemoveSource,
        OnToggleSuggesting: props.OnToggleSuggesting,
        OnAcceptSuggestion: props.OnAcceptSuggestion,
        OnRejectSuggestion: props.OnRejectSuggestion,
        OnSelectVideoFormat: props.OnSelectVideoFormat,
        OnSelectBeat: props.OnSelectBeat,
        OnSelectVariant: props.OnSelectVariant,
        OnCompareVariant: props.OnCompareVariant,
        OnToggleCompareMode: props.OnToggleCompareMode,
        OnTogglePinCommentMode: props.OnTogglePinCommentMode,
        OnRegionPinPicked: props.OnRegionPinPicked,
        OnImagePromptSubmit: props.OnImagePromptSubmit,
        OnPreviewTTSVoice: props.OnPreviewTTSVoice,
        OnSubmitComment: props.OnSubmitComment,
        OnResolveComment: props.OnResolveComment,
        OnPlayerTimeUpdate: props.OnPlayerTimeUpdate,
      });
      ctrl.Mount(host);
      ctrlRef.current = ctrl;
      return () => {
        ctrl.Destroy();
        ctrlRef.current = null;
      };
      // Mount once; prop updates synchronize via controller.Update below.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
      ctrlRef.current?.Update({
        Spec: props.Spec,
        Readonly: props.Readonly,
        IsRendering: props.IsRendering,
        ShowOpenInStudioButton: props.ShowOpenInStudioButton,
        CanRequestDirectRender: props.CanRequestDirectRender,
        CanJumpToRenderInStudio: props.CanJumpToRenderInStudio,
        PlayerTracks: props.PlayerTracks,
        TranscriptCues: props.TranscriptCues,
        ImageVariantUrls: props.ImageVariantUrls,
        BrandKitBadgeLabel: props.BrandKitBadgeLabel,
        BrandKitPolicy: props.BrandKitPolicy,
        BrandKitVoiceTone: props.BrandKitVoiceTone,
        BrandKitTTSDefaults: props.BrandKitTTSDefaults,
        TTSModels: props.TTSModels,
        TTSLoading: props.TTSLoading,
        TTSPreviewingKey: props.TTSPreviewingKey,
        TTSStatusMessage: props.TTSStatusMessage,
        TTSStatusIsError: props.TTSStatusIsError,
        LastPublishBanner: props.LastPublishBanner,
        StatusNotice: props.StatusNotice,
        Suggestions: props.Suggestions,
        CommentThreads: props.CommentThreads,
        CommentError: props.CommentError,
        SlotValidationErrors: props.SlotValidationErrors,
        SelectedVideoFormat: props.SelectedVideoFormat,
        SelectedBeatID: props.SelectedBeatID,
        SelectedVariantID: props.SelectedVariantID,
        CompareVariantID: props.CompareVariantID,
        IsCompareMode: props.IsCompareMode,
        IsPinCommentMode: props.IsPinCommentMode,
        IsSuggestingMode: props.IsSuggestingMode,
        PendingRegionPin: props.PendingRegionPin,
        OnSpecChange: props.OnSpecChange,
        OnRequestRender: props.OnRequestRender,
        OnOpenInStudio: props.OnOpenInStudio,
        OnOpenPublishModal: props.OnOpenPublishModal,
        OnOpenBrandKitPicker: props.OnOpenBrandKitPicker,
        OnOpenSourcePicker: props.OnOpenSourcePicker,
        OnRemoveSource: props.OnRemoveSource,
        OnToggleSuggesting: props.OnToggleSuggesting,
        OnAcceptSuggestion: props.OnAcceptSuggestion,
        OnRejectSuggestion: props.OnRejectSuggestion,
        OnSelectVideoFormat: props.OnSelectVideoFormat,
        OnSelectBeat: props.OnSelectBeat,
        OnSelectVariant: props.OnSelectVariant,
        OnCompareVariant: props.OnCompareVariant,
        OnToggleCompareMode: props.OnToggleCompareMode,
        OnTogglePinCommentMode: props.OnTogglePinCommentMode,
        OnRegionPinPicked: props.OnRegionPinPicked,
        OnImagePromptSubmit: props.OnImagePromptSubmit,
        OnPreviewTTSVoice: props.OnPreviewTTSVoice,
        OnSubmitComment: props.OnSubmitComment,
        OnResolveComment: props.OnResolveComment,
        OnPlayerTimeUpdate: props.OnPlayerTimeUpdate,
      });
    }, [
      props.Spec,
      props.Readonly,
      props.IsRendering,
      props.ShowOpenInStudioButton,
      props.CanRequestDirectRender,
      props.CanJumpToRenderInStudio,
      props.PlayerTracks,
      props.TranscriptCues,
      props.ImageVariantUrls,
      props.BrandKitBadgeLabel,
      props.BrandKitPolicy,
      props.BrandKitVoiceTone,
      props.BrandKitTTSDefaults,
      props.TTSModels,
      props.TTSLoading,
      props.TTSPreviewingKey,
      props.TTSStatusMessage,
      props.TTSStatusIsError,
      props.LastPublishBanner,
      props.StatusNotice,
      props.Suggestions,
      props.CommentThreads,
      props.CommentError,
      props.SlotValidationErrors,
      props.SelectedVideoFormat,
      props.SelectedBeatID,
      props.SelectedVariantID,
      props.CompareVariantID,
      props.IsCompareMode,
      props.IsPinCommentMode,
      props.IsSuggestingMode,
      props.PendingRegionPin,
      props.OnSpecChange,
      props.OnRequestRender,
      props.OnOpenInStudio,
      props.OnOpenPublishModal,
      props.OnOpenBrandKitPicker,
      props.OnOpenSourcePicker,
      props.OnRemoveSource,
      props.OnToggleSuggesting,
      props.OnAcceptSuggestion,
      props.OnRejectSuggestion,
      props.OnSelectVideoFormat,
      props.OnSelectBeat,
      props.OnSelectVariant,
      props.OnCompareVariant,
      props.OnToggleCompareMode,
      props.OnTogglePinCommentMode,
      props.OnRegionPinPicked,
      props.OnImagePromptSubmit,
      props.OnPreviewTTSVoice,
      props.OnSubmitComment,
      props.OnResolveComment,
      props.OnPlayerTimeUpdate,
    ]);

    useImperativeHandle(
      ref,
      () => ({
        SeekToMs: (ms: number) => ctrlRef.current?.SeekToMs(ms),
        SelectBeat: (beatId: string) => ctrlRef.current?.SelectBeat(beatId),
        GetPlayerController: () => ctrlRef.current?.GetPlayerController() ?? null,
        GetTTSController: () => ctrlRef.current?.GetTTSController() ?? null,
        GetRootElement: () => hostRef.current,
      }),
      [],
    );

    return (
      <div
        ref={hostRef}
        className={props.ClassName}
        style={props.Style}
        data-testid={props.TestId ?? 'mj-media-studio-react'}
      />
    );
  },
);

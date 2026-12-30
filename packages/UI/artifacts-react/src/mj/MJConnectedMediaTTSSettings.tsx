/**
 * L2R MemberJunction-connected React 19 wrapper for Media Studio TTS Model, Voice & Settings.
 *
 * Hydrates active TTS models from `MediaStudio.GetTTSCatalog` (falling back to client-side
 * `AIEngineBase` metadata + L0 curated voice catalogs when the remote operation is unavailable),
 * plays live voice previews through `PreviewUrl` or `MediaStudio.PreviewTTSVoice`, and delegates
 * all rendering to the pure L1R {@link MJMediaTTSSettings} component.
 */

import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import {
  BuildTTSCatalogModelsFromRawRecords,
  IsSafeAudioPreviewUrl,
  type MediaBrandKitTTSDefaults,
  type MediaSpeakerSpec,
  type MediaTTSModelOption,
  type MediaTTSSettings,
} from '@memberjunction/artifacts-core';
import type { MediaTTSVoicePreviewRequest } from '@memberjunction/artifacts-core/dom';
import { Metadata, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import {
  MediaStudioGetTTSCatalogOperation,
  MediaStudioPreviewTTSVoiceOperation,
} from '@memberjunction/core-entities';
import { MJMediaTTSSettings } from '../index.js';

/** Props for {@link MJConnectedMediaTTSSettings} (L2R). */
export interface MJConnectedMediaTTSSettingsProps {
  /** Optional explicit metadata provider (defaults to `Metadata.Provider`). */
  Provider?: IMetadataProvider | null;
  /** Optional explicit current user (defaults to `Provider.CurrentUser`). */
  ContextUser?: UserInfo | null;
  /** Controlled TTS settings value. */
  Value?: MediaTTSSettings | null;
  /** Optional multi-speaker list for Audio Productions. */
  Speakers?: MediaSpeakerSpec[];
  /** Optional Brand Kit voice defaults for inheritance display. */
  BrandKitDefaults?: MediaBrandKitTTSDefaults | null;
  /** Show multi-speaker voice mapping controls. */
  ShowMultiSpeaker?: boolean;
  /** Compact mode for dialogs and sidebars. */
  Compact?: boolean;
  /** Hides the inner heading when embedded inside an outer card/dialog header. */
  HideTitle?: boolean;
  /** Read-only mode. */
  Readonly?: boolean;
  /** Optional pre-supplied catalog override (useful in Storybook / tests). */
  CatalogModelsOverride?: MediaTTSModelOption[] | null;
  /** Called whenever production TTS settings change. */
  OnChange?: (next: MediaTTSSettings) => void;
  /** Called whenever multi-speaker voice mappings change. */
  OnSpeakersChange?: (next: MediaSpeakerSpec[]) => void;
  ClassName?: string;
  Style?: CSSProperties;
  TestId?: string;
}

/**
 * Builds a client-side `MediaTTSModelOption[]` snapshot directly from `AIEngineBase` metadata
 * and L0 curated provider voices when the server-side `MediaStudio.GetTTSCatalog` operation is
 * unavailable.
 */
export function BuildLocalFallbackTTSCatalogFromMetadata(): MediaTTSModelOption[] {
  const engine = AIEngineBase.Instance;
  return BuildTTSCatalogModelsFromRawRecords(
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

function base64ToAudioObjectUrl(base64: string, mimeType: string): string {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const blob = new Blob([bytes], { type: mimeType || 'audio/mpeg' });
  return URL.createObjectURL(blob);
}

/**
 * Connected L2R React 19 Media Studio TTS settings component.
 */
export function MJConnectedMediaTTSSettings(props: MJConnectedMediaTTSSettingsProps) {
  const [models, setModels] = useState<MediaTTSModelOption[]>(() =>
    props.CatalogModelsOverride ? [...props.CatalogModelsOverride] : [],
  );
  const [isLoading, setIsLoading] = useState<boolean>(!props.CatalogModelsOverride);
  const [previewingKey, setPreviewingKey] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [statusIsError, setStatusIsError] = useState<boolean>(false);

  const activeAudioRef = useRef<HTMLAudioElement | null>(null);
  const activeObjectUrlRef = useRef<string | null>(null);
  const previewSeqRef = useRef<number>(0);
  const previewingKeyRef = useRef<string | null>(null);

  const stopActiveAudio = useCallback(() => {
    previewSeqRef.current += 1;
    previewingKeyRef.current = null;
    if (activeAudioRef.current) {
      activeAudioRef.current.onended = null;
      activeAudioRef.current.onerror = null;
      activeAudioRef.current.pause();
      activeAudioRef.current.src = '';
      activeAudioRef.current = null;
    }
    if (activeObjectUrlRef.current) {
      URL.revokeObjectURL(activeObjectUrlRef.current);
      activeObjectUrlRef.current = null;
    }
    setPreviewingKey(null);
  }, []);

  useEffect(() => {
    return () => {
      stopActiveAudio();
    };
  }, [stopActiveAudio]);

  useEffect(() => {
    if (props.CatalogModelsOverride) {
      setModels([...props.CatalogModelsOverride]);
      setIsLoading(false);
      return;
    }

    let cancelled = false;
    const loadCatalog = async (): Promise<void> => {
      setIsLoading(true);
      const provider = props.Provider ?? Metadata.Provider;
      const user = props.ContextUser ?? provider?.CurrentUser;

      try {
        const op = new MediaStudioGetTTSCatalogOperation();
        const opRes = await op.Execute(
          { IncludeUnconfigured: true, RefreshVoices: true },
          { provider: provider ?? undefined, user: user ?? undefined },
        );
        if (!cancelled && opRes.Success && opRes.Output?.Success && opRes.Output.Models.length > 0) {
          setModels(opRes.Output.Models);
          setIsLoading(false);
          return;
        }
      } catch {
        // Fall through to client-side AIEngineBase metadata fallback.
      }

      try {
        await AIEngineBase.Instance.Config(false, user ?? undefined, provider ?? undefined);
        if (!cancelled) {
          setModels(BuildLocalFallbackTTSCatalogFromMetadata());
        }
      } catch {
        if (!cancelled) {
          setModels([]);
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    };

    void loadCatalog();
    return () => {
      cancelled = true;
    };
  }, [props.CatalogModelsOverride, props.Provider, props.ContextUser]);

  const handlePreviewVoice = useCallback(
    async (request: MediaTTSVoicePreviewRequest): Promise<void> => {
      const targetKey = request.SpeakerID ?? 'production';
      if (previewingKeyRef.current === targetKey) {
        stopActiveAudio();
        setStatusMessage(null);
        setStatusIsError(false);
        return;
      }

      stopActiveAudio();
      const seq = previewSeqRef.current;
      previewingKeyRef.current = targetKey;
      setPreviewingKey(targetKey);
      setStatusMessage(null);
      setStatusIsError(false);

      const playAudioUrl = (url: string, revokeAfter: boolean): void => {
        if (seq !== previewSeqRef.current) {
          if (revokeAfter) URL.revokeObjectURL(url);
          return;
        }
        const audio = new Audio(url);
        activeAudioRef.current = audio;
        if (revokeAfter) {
          activeObjectUrlRef.current = url;
        }
        audio.onended = () => {
          if (seq === previewSeqRef.current) {
            stopActiveAudio();
          }
        };
        audio.onerror = () => {
          if (seq === previewSeqRef.current) {
            stopActiveAudio();
            setStatusMessage('Audio playback failed.');
            setStatusIsError(true);
          }
        };
        void audio.play().catch((err: unknown) => {
          if (seq === previewSeqRef.current) {
            stopActiveAudio();
            setStatusMessage(err instanceof Error ? err.message : 'Unable to play voice preview.');
            setStatusIsError(true);
          }
        });
      };

      if (request.PreviewUrl && IsSafeAudioPreviewUrl(request.PreviewUrl)) {
        playAudioUrl(request.PreviewUrl, false);
        return;
      }

      if (!request.ModelID) {
        stopActiveAudio();
        setStatusMessage('Select an active TTS model to preview this voice.');
        setStatusIsError(true);
        return;
      }

      setStatusMessage(`Synthesizing sample with ${request.VoiceName || request.VoiceID}…`);
      setStatusIsError(false);

      const provider = props.Provider ?? Metadata.Provider;
      const user = props.ContextUser ?? provider?.CurrentUser;
      try {
        const op = new MediaStudioPreviewTTSVoiceOperation();
        const opRes = await op.Execute(
          {
            ModelID: request.ModelID,
            ...(request.VendorID ? { VendorID: request.VendorID } : {}),
            VoiceID: request.VoiceID,
            ...(request.Speed !== undefined ? { Speed: request.Speed } : {}),
            ...(request.Stability !== undefined ? { Stability: request.Stability } : {}),
            ...(request.SimilarityBoost !== undefined ? { SimilarityBoost: request.SimilarityBoost } : {}),
            ...(request.Style !== undefined ? { Style: request.Style } : {}),
            ...(request.UseSpeakerBoost !== undefined ? { UseSpeakerBoost: request.UseSpeakerBoost } : {}),
            ...(request.Instructions ? { Instructions: request.Instructions } : {}),
          },
          { provider: provider ?? undefined, user: user ?? undefined },
        );
        if (seq !== previewSeqRef.current) {
          return;
        }
        if (!opRes.Success || !opRes.Output?.Success || !opRes.Output.AudioBase64) {
          stopActiveAudio();
          setStatusMessage(
            opRes.Output?.ErrorMessage || opRes.ErrorMessage || 'Voice preview is unavailable for this model.',
          );
          setStatusIsError(true);
          return;
        }
        setStatusMessage(null);
        const objectUrl = base64ToAudioObjectUrl(opRes.Output.AudioBase64, opRes.Output.MimeType ?? 'audio/mpeg');
        playAudioUrl(objectUrl, true);
      } catch (err: unknown) {
        if (seq === previewSeqRef.current) {
          stopActiveAudio();
          setStatusMessage(err instanceof Error ? err.message : 'Voice preview request failed.');
          setStatusIsError(true);
        }
      }
    },
    [props.Provider, props.ContextUser, stopActiveAudio],
  );

  return (
    <MJMediaTTSSettings
      Models={models}
      Value={props.Value}
      Speakers={props.Speakers}
      BrandKitDefaults={props.BrandKitDefaults}
      ShowMultiSpeaker={props.ShowMultiSpeaker}
      Compact={props.Compact}
      HideTitle={props.HideTitle}
      Readonly={props.Readonly}
      IsLoading={isLoading}
      PreviewingKey={previewingKey}
      StatusMessage={statusMessage}
      StatusIsError={statusIsError}
      OnChange={props.OnChange}
      OnSpeakersChange={props.OnSpeakersChange}
      OnPreviewVoice={handlePreviewVoice}
      ClassName={props.ClassName}
      Style={props.Style}
      TestId={props.TestId ?? 'mj-connected-media-tts-settings-react'}
    />
  );
}

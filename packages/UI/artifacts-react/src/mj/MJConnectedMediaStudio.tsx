/**
 * L2R MemberJunction-connected React 19 wrapper for {@link MJMediaStudio}.
 *
 * Hydrates active TTS catalog models via `MediaStudio.GetTTSCatalog` (with `AIEngineBase`
 * fallback), auditions voices via `MediaStudio.PreviewTTSVoice`, and delegates all workspace
 * rendering to L1R {@link MJMediaStudio}.
 */

import { forwardRef, useCallback, useEffect, useRef, useState } from 'react';
import {
  IsSafeAudioPreviewUrl,
  type MediaTTSModelOption,
} from '@memberjunction/artifacts-core';
import type { MediaTTSVoicePreviewRequest } from '@memberjunction/artifacts-core/dom';
import { Metadata, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import {
  MediaStudioGetTTSCatalogOperation,
  MediaStudioPreviewTTSVoiceOperation,
} from '@memberjunction/core-entities';
import {
  MJMediaStudio,
  type MJMediaStudioHandle,
  type MJMediaStudioProps,
} from '../components/MJMediaStudio.js';
import { BuildLocalFallbackTTSCatalogFromMetadata } from './MJConnectedMediaTTSSettings.js';

/** Props for the L2R MJ-connected {@link MJConnectedMediaStudio} component. */
export interface MJConnectedMediaStudioProps
  extends Omit<
    MJMediaStudioProps,
    'TTSModels' | 'TTSLoading' | 'TTSPreviewingKey' | 'TTSStatusMessage' | 'TTSStatusIsError' | 'OnPreviewTTSVoice'
  > {
  /** Optional explicit metadata provider (defaults to `Metadata.Provider`). */
  Provider?: IMetadataProvider | null;
  /** Optional explicit context user (defaults to `Provider.CurrentUser`). */
  ContextUser?: UserInfo | null;
  /** Optional pre-supplied TTS catalog override for Storybook, Showcase, or unit tests. */
  CatalogModelsOverride?: MediaTTSModelOption[] | null;
}

function base64ToObjectUrl(base64: string, mimeType: string): string {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const blob = new Blob([bytes], { type: mimeType || 'audio/mpeg' });
  return URL.createObjectURL(blob);
}

/** Connected L2R React 19 Media Studio workspace with live Catalog TTS & voice auditioning. */
export const MJConnectedMediaStudio = forwardRef<MJMediaStudioHandle, MJConnectedMediaStudioProps>(
  function MJConnectedMediaStudio(props, ref) {
    const { Provider, ContextUser, CatalogModelsOverride, ...rest } = props;

    const [ttsModels, setTtsModels] = useState<MediaTTSModelOption[]>(() =>
      CatalogModelsOverride ? [...CatalogModelsOverride] : [],
    );
    const [ttsLoading, setTtsLoading] = useState<boolean>(!CatalogModelsOverride);
    const [previewingKey, setPreviewingKey] = useState<string | null>(null);
    const [ttsStatusMessage, setTtsStatusMessage] = useState<string | null>(null);
    const [ttsStatusIsError, setTtsStatusIsError] = useState<boolean>(false);

    const activeAudioRef = useRef<HTMLAudioElement | null>(null);
    const activeUrlRef = useRef<string | null>(null);
    const previewSeqRef = useRef<number>(0);

    const stopAudio = useCallback(() => {
      previewSeqRef.current += 1;
      if (activeAudioRef.current) {
        activeAudioRef.current.onended = null;
        activeAudioRef.current.onerror = null;
        activeAudioRef.current.pause();
        activeAudioRef.current.src = '';
        activeAudioRef.current = null;
      }
      if (activeUrlRef.current) {
        URL.revokeObjectURL(activeUrlRef.current);
        activeUrlRef.current = null;
      }
      setPreviewingKey(null);
    }, []);

    useEffect(() => () => stopAudio(), [stopAudio]);

    useEffect(() => {
      if (CatalogModelsOverride) {
        setTtsModels([...CatalogModelsOverride]);
        setTtsLoading(false);
        return;
      }
      let cancelled = false;
      const hydrate = async (): Promise<void> => {
        setTtsLoading(true);
        try {
          const activeProvider = Provider ?? Metadata.Provider;
          const user = ContextUser ?? activeProvider?.CurrentUser;
          if (activeProvider && user) {
            const op = new MediaStudioGetTTSCatalogOperation();
            const res = await op.Execute(
              { IncludeUnconfigured: true, RefreshVoices: true },
              { provider: activeProvider, user },
            );
            if (!cancelled && res.Success && res.Output?.Success && res.Output.Models.length > 0) {
              setTtsModels(res.Output.Models);
              setTtsLoading(false);
              return;
            }
          }
          if (!cancelled) {
            setTtsModels(BuildLocalFallbackTTSCatalogFromMetadata());
          }
        } catch {
          if (!cancelled) {
            setTtsModels(BuildLocalFallbackTTSCatalogFromMetadata());
          }
        } finally {
          if (!cancelled) setTtsLoading(false);
        }
      };
      void hydrate();
      return () => {
        cancelled = true;
      };
    }, [Provider, ContextUser, CatalogModelsOverride]);

    const handlePreviewVoice = useCallback(
      async (req: MediaTTSVoicePreviewRequest): Promise<void> => {
        const key = req.SpeakerID || 'production';
        if (previewingKey === key) {
          stopAudio();
          return;
        }
        stopAudio();
        const seq = previewSeqRef.current;
        setPreviewingKey(key);
        setTtsStatusMessage(null);
        setTtsStatusIsError(false);

        const playUrl = async (url: string, revokeOnDone: boolean): Promise<void> => {
          if (seq !== previewSeqRef.current) {
            if (revokeOnDone) URL.revokeObjectURL(url);
            return;
          }
          const audio = new Audio(url);
          activeAudioRef.current = audio;
          if (revokeOnDone) activeUrlRef.current = url;
          audio.onended = () => stopAudio();
          audio.onerror = () => {
            stopAudio();
            setTtsStatusMessage('Voice preview audio could not be played.');
            setTtsStatusIsError(true);
          };
          await audio.play();
        };

        try {
          if (req.PreviewUrl && IsSafeAudioPreviewUrl(req.PreviewUrl)) {
            await playUrl(req.PreviewUrl, false);
            return;
          }
          const activeProvider = Provider ?? Metadata.Provider;
          const user = ContextUser ?? activeProvider?.CurrentUser;
          if (!activeProvider || !user) {
            stopAudio();
            setTtsStatusMessage('Connect to MJAPI to synthesize live voice previews.');
            setTtsStatusIsError(false);
            return;
          }
          if (!req.ModelID) {
            stopAudio();
            setTtsStatusMessage('Select an active TTS model to preview this voice.');
            setTtsStatusIsError(true);
            return;
          }
          const op = new MediaStudioPreviewTTSVoiceOperation();
          const res = await op.Execute(
            {
              ModelID: req.ModelID,
              ...(req.VendorID ? { VendorID: req.VendorID } : {}),
              VoiceID: req.VoiceID,
              Speed: req.Speed,
              Stability: req.Stability,
              SimilarityBoost: req.SimilarityBoost,
              Style: req.Style,
              UseSpeakerBoost: req.UseSpeakerBoost,
              Instructions: req.Instructions,
            },
            { provider: activeProvider, user },
          );
          if (seq !== previewSeqRef.current) return;
          if (!res.Success || !res.Output?.Success || !res.Output.AudioBase64) {
            stopAudio();
            setTtsStatusMessage(res.Output?.ErrorMessage || res.ErrorMessage || 'Voice preview synthesis failed.');
            setTtsStatusIsError(true);
            return;
          }
          const objUrl = base64ToObjectUrl(res.Output.AudioBase64, res.Output.MimeType || 'audio/mpeg');
          await playUrl(objUrl, true);
        } catch (err) {
          if (seq !== previewSeqRef.current) return;
          stopAudio();
          setTtsStatusMessage(err instanceof Error ? err.message : 'Voice preview failed.');
          setTtsStatusIsError(true);
        }
      },
      [Provider, ContextUser, previewingKey, stopAudio],
    );

    return (
      <MJMediaStudio
        ref={ref}
        {...rest}
        TTSModels={ttsModels}
        TTSLoading={ttsLoading}
        TTSPreviewingKey={previewingKey}
        TTSStatusMessage={ttsStatusMessage}
        TTSStatusIsError={ttsStatusIsError}
        OnPreviewTTSVoice={(req) => {
          void handlePreviewVoice(req);
        }}
        TestId={rest.TestId ?? 'mj-connected-media-studio-react'}
      />
    );
  },
);

/**
 * Pure L1R React 19 wrapper mounting {@link MJMediaTTSSettingsController} from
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
  MediaBrandKitTTSDefaults,
  MediaSpeakerSpec,
  MediaTTSModelOption,
  MediaTTSSettings,
} from '@memberjunction/artifacts-core';
import {
  MJMediaTTSSettingsController,
  type MediaTTSVoicePreviewRequest,
} from '@memberjunction/artifacts-core/dom';

/** Imperative handle exposed by {@link MJMediaTTSSettings}. */
export interface MJMediaTTSSettingsHandle {
  GetRootElement: () => HTMLDivElement | null;
}

/** Props for the pure L1R {@link MJMediaTTSSettings} React 19 widget. */
export interface MJMediaTTSSettingsProps {
  Models: MediaTTSModelOption[];
  Value?: MediaTTSSettings | null;
  Speakers?: MediaSpeakerSpec[];
  BrandKitDefaults?: MediaBrandKitTTSDefaults | null;
  ShowMultiSpeaker?: boolean;
  Compact?: boolean;
  HideTitle?: boolean;
  Readonly?: boolean;
  IsLoading?: boolean;
  PreviewingKey?: string | null;
  StatusMessage?: string | null;
  StatusIsError?: boolean;
  OnChange?: (next: MediaTTSSettings) => void;
  OnSpeakersChange?: (next: MediaSpeakerSpec[]) => void;
  OnPreviewVoice?: (request: MediaTTSVoicePreviewRequest) => void;
  ClassName?: string;
  Style?: CSSProperties;
  TestId?: string;
}

/**
 * Pure L1R React 19 TTS Model, Voice & Audio Settings panel mounting
 * {@link MJMediaTTSSettingsController}.
 */
export const MJMediaTTSSettings = forwardRef<MJMediaTTSSettingsHandle, MJMediaTTSSettingsProps>(
  function MJMediaTTSSettings(props, ref) {
    const hostRef = useRef<HTMLDivElement | null>(null);
    const ctrlRef = useRef<MJMediaTTSSettingsController | null>(null);

    useEffect(() => {
      const host = hostRef.current;
      if (!host) return;
      const ctrl = new MJMediaTTSSettingsController({
        Models: props.Models,
        Settings: props.Value ?? undefined,
        Speakers: props.Speakers,
        BrandKitDefaults: props.BrandKitDefaults,
        ShowMultiSpeaker: props.ShowMultiSpeaker,
        Compact: props.Compact,
        HideTitle: props.HideTitle,
        Readonly: props.Readonly,
        IsLoading: props.IsLoading,
        PreviewingKey: props.PreviewingKey,
        StatusMessage: props.StatusMessage,
        StatusIsError: props.StatusIsError,
        OnSettingsChange: props.OnChange,
        OnSpeakersChange: props.OnSpeakersChange,
        OnPreviewVoice: props.OnPreviewVoice,
      });
      ctrl.Mount(host);
      ctrlRef.current = ctrl;
      return () => {
        ctrl.Destroy();
        ctrlRef.current = null;
      };
      // Mount once; subsequent updates sync via controller.Update below.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
      ctrlRef.current?.Update({
        Models: props.Models,
        Settings: props.Value ?? undefined,
        Speakers: props.Speakers,
        BrandKitDefaults: props.BrandKitDefaults,
        ShowMultiSpeaker: props.ShowMultiSpeaker,
        Compact: props.Compact,
        HideTitle: props.HideTitle,
        Readonly: props.Readonly,
        IsLoading: props.IsLoading,
        PreviewingKey: props.PreviewingKey,
        StatusMessage: props.StatusMessage,
        StatusIsError: props.StatusIsError,
        OnSettingsChange: props.OnChange,
        OnSpeakersChange: props.OnSpeakersChange,
        OnPreviewVoice: props.OnPreviewVoice,
      });
    }, [
      props.Models,
      props.Value,
      props.Speakers,
      props.BrandKitDefaults,
      props.ShowMultiSpeaker,
      props.Compact,
      props.HideTitle,
      props.Readonly,
      props.IsLoading,
      props.PreviewingKey,
      props.StatusMessage,
      props.StatusIsError,
      props.OnChange,
      props.OnSpeakersChange,
      props.OnPreviewVoice,
    ]);

    useImperativeHandle(
      ref,
      () => ({
        GetRootElement: () => hostRef.current,
      }),
      [],
    );

    return (
      <div
        ref={hostRef}
        className={props.ClassName}
        style={props.Style}
        data-testid={props.TestId ?? 'mj-media-tts-settings-react'}
      />
    );
  },
);

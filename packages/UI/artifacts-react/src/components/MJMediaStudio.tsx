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
import {
  MJMediaStudioController,
  type MediaStudioControllerOptions,
  type MJMediaPlayerController,
  type MJMediaTTSSettingsController,
} from '@memberjunction/artifacts-core/dom';

export interface MJMediaStudioHandle {
  SeekToMs: (ms: number) => void;
  SelectBeat: (beatId: string) => void;
  GetPlayerController: () => MJMediaPlayerController | null;
  GetTTSController: () => MJMediaTTSSettingsController | null;
  GetRootElement: () => HTMLDivElement | null;
}

export interface MJMediaStudioProps extends MediaStudioControllerOptions {
  ClassName?: string;
  Style?: CSSProperties;
  TestId?: string;
}

/**
 * Pure React 19 Media Studio workspace component (L1R).
 * Delegates all Video, Audio, and Image Production DOM rendering to {@link MJMediaStudioController}.
 */
export const MJMediaStudio = forwardRef<MJMediaStudioHandle, MJMediaStudioProps>(
  function MJMediaStudio(props, ref) {
    const { ClassName, Style, TestId, ...controllerOptions } = props;
    const hostRef = useRef<HTMLDivElement | null>(null);
    const ctrlRef = useRef<MJMediaStudioController | null>(null);
    const initialOptionsRef = useRef<MediaStudioControllerOptions>(controllerOptions);

    useEffect(() => {
      const host = hostRef.current;
      if (!host) return;
      const ctrl = new MJMediaStudioController(initialOptionsRef.current);
      ctrl.Mount(host);
      ctrlRef.current = ctrl;
      return () => {
        ctrl.Destroy();
        ctrlRef.current = null;
      };
    }, []);

    useEffect(() => {
      ctrlRef.current?.Update(controllerOptions);
    });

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
        className={ClassName}
        style={Style}
        data-testid={TestId ?? 'mj-media-studio-react'}
      />
    );
  },
);

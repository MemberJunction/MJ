/**
 * Thin L1R React wrapper for `@memberjunction/artifacts-core/dom`'s `MJSlideDeckController`.
 */

import {
    forwardRef,
    useEffect,
    useImperativeHandle,
    useLayoutEffect,
    useRef,
    type CSSProperties,
} from 'react';
import type {
    AfterSlideChangeEventArgs,
    ArtifactBrandKitTokens,
    ArtifactEmbedOpenRequestedEventArgs,
    ArtifactSlideDeckModel,
    BeforeSlideChangeEventArgs,
} from '@memberjunction/artifacts-core';
import { MJSlideDeckController } from '@memberjunction/artifacts-core/dom';
import {
    UseArtifactEmbedPortals,
    type ReactEmbedSlotRenderer,
} from '../core/use-portal-collector.js';

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

export interface MJSlideDeckViewerProps {
    Content: string | Partial<ArtifactSlideDeckModel>;
    Title?: string;
    BrandKit?: ArtifactBrandKitTokens | null;
    ActiveSlideIndex?: number;
    ShowFilmstrip?: boolean;
    ShowSpeakerNotes?: boolean;
    PresentMode?: boolean;
    AriaLabel?: string;
    ClassName?: string;
    Style?: CSSProperties;
    TestId?: string;
    RenderEmbedSlot?: ReactEmbedSlotRenderer;
    OnBeforeSlideChange?: (args: BeforeSlideChangeEventArgs) => void;
    OnAfterSlideChange?: (args: AfterSlideChangeEventArgs) => void;
    OnPresentModeChange?: (isPresenting: boolean) => void;
    OnEmbedOpenRequested?: (args: ArtifactEmbedOpenRequestedEventArgs) => void;
}

export interface MJSlideDeckViewerHandle {
    GoToSlide(index: number): boolean;
    NextSlide(): boolean;
    PreviousSlide(): boolean;
    SetPresentMode(presenting: boolean): void;
}

export const MJSlideDeckViewer = forwardRef<MJSlideDeckViewerHandle, MJSlideDeckViewerProps>(
    function MJSlideDeckViewer(props, ref) {
        const hostRef = useRef<HTMLDivElement | null>(null);
        const ctrlRef = useRef<MJSlideDeckController | null>(null);
        const propsRef = useRef(props);
        propsRef.current = props;

        const { DomRenderer, Portals, ClearPortals } = UseArtifactEmbedPortals(props.RenderEmbedSlot);

        useIsomorphicLayoutEffect(() => {
            const host = hostRef.current;
            if (!host) return;
            const p = propsRef.current;
            const ctrl = new MJSlideDeckController({
                Content: p.Content,
                Title: p.Title,
                BrandKit: p.BrandKit,
                ActiveSlideIndex: p.ActiveSlideIndex,
                ShowFilmstrip: p.ShowFilmstrip,
                ShowSpeakerNotes: p.ShowSpeakerNotes,
                PresentMode: p.PresentMode,
                AriaLabel: p.AriaLabel,
                OnRenderEmbedSlot: DomRenderer,
                OnBeforeSlideChange: (args) => propsRef.current.OnBeforeSlideChange?.(args),
                OnAfterSlideChange: (args) => propsRef.current.OnAfterSlideChange?.(args),
                OnPresentModeChange: (presenting) => propsRef.current.OnPresentModeChange?.(presenting),
                OnEmbedOpenRequested: (args) => propsRef.current.OnEmbedOpenRequested?.(args),
            });
            ctrlRef.current = ctrl;
            ctrl.Mount(host);
            return () => {
                ctrl.Destroy();
                ctrlRef.current = null;
                ClearPortals();
            };
        }, [DomRenderer, ClearPortals]);

        useIsomorphicLayoutEffect(() => {
            ctrlRef.current?.Update({
                Content: props.Content,
                Title: props.Title,
                BrandKit: props.BrandKit,
                ActiveSlideIndex: props.ActiveSlideIndex,
                ShowFilmstrip: props.ShowFilmstrip,
                ShowSpeakerNotes: props.ShowSpeakerNotes,
                PresentMode: props.PresentMode,
                AriaLabel: props.AriaLabel,
                OnRenderEmbedSlot: DomRenderer,
            });
        }, [
            props.Content,
            props.Title,
            props.BrandKit,
            props.ActiveSlideIndex,
            props.ShowFilmstrip,
            props.ShowSpeakerNotes,
            props.PresentMode,
            props.AriaLabel,
            DomRenderer,
        ]);

        useImperativeHandle(
            ref,
            (): MJSlideDeckViewerHandle => ({
                GoToSlide: (idx) => ctrlRef.current?.GoToSlide(idx) ?? false,
                NextSlide: () => ctrlRef.current?.NextSlide() ?? false,
                PreviousSlide: () => ctrlRef.current?.PreviousSlide() ?? false,
                SetPresentMode: (presenting) => ctrlRef.current?.SetPresentMode(presenting),
            }),
            [],
        );

        return (
            <>
                <div
                    ref={hostRef}
                    data-mj-ui-layer="L1R"
                    data-mj-ui-name="MJSlideDeckViewer"
                    data-testid={props.TestId ?? 'mj-slide-deck-viewer'}
                    className={props.ClassName ? `mj-art-react-host ${props.ClassName}` : 'mj-art-react-host'}
                    style={props.Style}
                />
                {Portals}
            </>
        );
    },
);

/**
 * Thin L1R React wrapper for `@memberjunction/artifacts-core/dom`'s `MJDocViewerController`.
 * Zero MemberJunction runtime dependencies — works in any React / Next.js / Skip host.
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
    AfterHeadingNavigateEventArgs,
    ArtifactBrandKitTokens,
    ArtifactEmbedOpenRequestedEventArgs,
    BeforeHeadingNavigateEventArgs,
} from '@memberjunction/artifacts-core';
import { MJDocViewerController } from '@memberjunction/artifacts-core/dom';
import {
    UseArtifactEmbedPortals,
    type ReactEmbedSlotRenderer,
} from '../core/use-portal-collector.js';

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

export interface MJDocViewerProps {
    Markdown: string;
    Title?: string;
    BrandKit?: ArtifactBrandKitTokens | null;
    ShowOutline?: boolean;
    ShowHeader?: boolean;
    AriaLabel?: string;
    ClassName?: string;
    Style?: CSSProperties;
    TestId?: string;
    RenderEmbedSlot?: ReactEmbedSlotRenderer;
    OnBeforeHeadingNavigate?: (args: BeforeHeadingNavigateEventArgs) => void;
    OnAfterHeadingNavigate?: (args: AfterHeadingNavigateEventArgs) => void;
    OnEmbedOpenRequested?: (args: ArtifactEmbedOpenRequestedEventArgs) => void;
}

export interface MJDocViewerHandle {
    NavigateToHeading(slug: string): boolean;
    GetController(): MJDocViewerController | null;
}

export const MJDocViewer = forwardRef<MJDocViewerHandle, MJDocViewerProps>(function MJDocViewer(
    props,
    ref,
) {
    const hostRef = useRef<HTMLDivElement | null>(null);
    const ctrlRef = useRef<MJDocViewerController | null>(null);
    const propsRef = useRef(props);
    propsRef.current = props;

    const { DomRenderer, Portals, ClearPortals } = UseArtifactEmbedPortals(props.RenderEmbedSlot);

    useIsomorphicLayoutEffect(() => {
        const host = hostRef.current;
        if (!host) return;
        const p = propsRef.current;
        const ctrl = new MJDocViewerController({
            Markdown: p.Markdown,
            Title: p.Title,
            BrandKit: p.BrandKit,
            ShowOutline: p.ShowOutline,
            ShowHeader: p.ShowHeader,
            AriaLabel: p.AriaLabel,
            OnRenderEmbedSlot: DomRenderer,
            OnBeforeHeadingNavigate: (args) => propsRef.current.OnBeforeHeadingNavigate?.(args),
            OnAfterHeadingNavigate: (args) => propsRef.current.OnAfterHeadingNavigate?.(args),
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
            Markdown: props.Markdown,
            Title: props.Title,
            BrandKit: props.BrandKit,
            ShowOutline: props.ShowOutline,
            ShowHeader: props.ShowHeader,
            AriaLabel: props.AriaLabel,
            OnRenderEmbedSlot: DomRenderer,
        });
    }, [
        props.Markdown,
        props.Title,
        props.BrandKit,
        props.ShowOutline,
        props.ShowHeader,
        props.AriaLabel,
        DomRenderer,
    ]);

    useImperativeHandle(
        ref,
        (): MJDocViewerHandle => ({
            NavigateToHeading: (slug) => ctrlRef.current?.NavigateToHeading(slug) ?? false,
            GetController: () => ctrlRef.current,
        }),
        [],
    );

    return (
        <>
            <div
                ref={hostRef}
                data-mj-ui-layer="L1R"
                data-mj-ui-name="MJDocViewer"
                data-testid={props.TestId ?? 'mj-doc-viewer'}
                className={props.ClassName ? `mj-art-react-host ${props.ClassName}` : 'mj-art-react-host'}
                style={props.Style}
            />
            {Portals}
        </>
    );
});

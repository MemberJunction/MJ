/**
 * Thin L1R React wrapper for `@memberjunction/artifacts-core/dom`'s `MJArtifactDiffController`.
 */

import {
    forwardRef,
    useEffect,
    useImperativeHandle,
    useLayoutEffect,
    useRef,
    type CSSProperties,
} from 'react';
import {
    MJArtifactDiffController,
    type ArtifactDiffDomainKind,
    type ArtifactDiffViewMode,
} from '@memberjunction/artifacts-core/dom';

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

export interface MJArtifactDiffViewerProps {
    BaseContent: string;
    TargetContent: string;
    BaseLabel?: string;
    TargetLabel?: string;
    DomainKind?: ArtifactDiffDomainKind;
    ViewMode?: ArtifactDiffViewMode;
    AriaLabel?: string;
    ClassName?: string;
    Style?: CSSProperties;
    TestId?: string;
}

export interface MJArtifactDiffViewerHandle {
    SetViewMode(mode: ArtifactDiffViewMode): void;
}

export const MJArtifactDiffViewer = forwardRef<MJArtifactDiffViewerHandle, MJArtifactDiffViewerProps>(
    function MJArtifactDiffViewer(props, ref) {
        const hostRef = useRef<HTMLDivElement | null>(null);
        const ctrlRef = useRef<MJArtifactDiffController | null>(null);
        const propsRef = useRef(props);
        propsRef.current = props;

        useIsomorphicLayoutEffect(() => {
            const host = hostRef.current;
            if (!host) return;
            const p = propsRef.current;
            const ctrl = new MJArtifactDiffController({
                BaseContent: p.BaseContent,
                TargetContent: p.TargetContent,
                BaseLabel: p.BaseLabel,
                TargetLabel: p.TargetLabel,
                DomainKind: p.DomainKind,
                ViewMode: p.ViewMode,
                AriaLabel: p.AriaLabel,
            });
            ctrlRef.current = ctrl;
            ctrl.Mount(host);
            return () => {
                ctrl.Destroy();
                ctrlRef.current = null;
            };
        }, []);

        useIsomorphicLayoutEffect(() => {
            ctrlRef.current?.Update({
                BaseContent: props.BaseContent,
                TargetContent: props.TargetContent,
                BaseLabel: props.BaseLabel,
                TargetLabel: props.TargetLabel,
                DomainKind: props.DomainKind,
                ViewMode: props.ViewMode,
                AriaLabel: props.AriaLabel,
            });
        }, [
            props.BaseContent,
            props.TargetContent,
            props.BaseLabel,
            props.TargetLabel,
            props.DomainKind,
            props.ViewMode,
            props.AriaLabel,
        ]);

        useImperativeHandle(
            ref,
            (): MJArtifactDiffViewerHandle => ({
                SetViewMode: (mode) => ctrlRef.current?.SetViewMode(mode),
            }),
            [],
        );

        return (
            <div
                ref={hostRef}
                data-mj-ui-layer="L1R"
                data-mj-ui-name="MJArtifactDiffViewer"
                data-testid={props.TestId ?? 'mj-artifact-diff-viewer'}
                className={props.ClassName ? `mj-art-react-host ${props.ClassName}` : 'mj-art-react-host'}
                style={props.Style}
            />
        );
    },
);

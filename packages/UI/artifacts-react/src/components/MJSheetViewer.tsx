/**
 * Thin L1R React wrapper for `@memberjunction/artifacts-core/dom`'s `MJSheetViewerController`.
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
    AfterCellEditEventArgs,
    AfterSheetSelectEventArgs,
    ArtifactEmbedOpenRequestedEventArgs,
    ArtifactWorkbookModel,
    BeforeCellEditEventArgs,
    BeforeSheetSelectEventArgs,
} from '@memberjunction/artifacts-core';
import { MJSheetViewerController } from '@memberjunction/artifacts-core/dom';
import {
    UseArtifactEmbedPortals,
    type ReactEmbedSlotRenderer,
} from '../core/use-portal-collector.js';

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

export interface MJSheetViewerProps {
    Content: string | Partial<ArtifactWorkbookModel>;
    Title?: string;
    ReadOnly?: boolean;
    ActiveSheetID?: string;
    AriaLabel?: string;
    ClassName?: string;
    Style?: CSSProperties;
    TestId?: string;
    RenderEmbedSlot?: ReactEmbedSlotRenderer;
    OnBeforeSheetSelect?: (args: BeforeSheetSelectEventArgs) => void;
    OnAfterSheetSelect?: (args: AfterSheetSelectEventArgs) => void;
    OnBeforeCellEdit?: (args: BeforeCellEditEventArgs) => void;
    OnAfterCellEdit?: (args: AfterCellEditEventArgs) => void;
    OnWorkbookChange?: (workbook: ArtifactWorkbookModel) => void;
    OnEmbedOpenRequested?: (args: ArtifactEmbedOpenRequestedEventArgs) => void;
}

export interface MJSheetViewerHandle {
    SelectSheet(sheetId: string): boolean;
    CommitCellEdit(address: string, input: string): boolean;
    GetWorkbook(): ArtifactWorkbookModel | null;
}

export const MJSheetViewer = forwardRef<MJSheetViewerHandle, MJSheetViewerProps>(function MJSheetViewer(
    props,
    ref,
) {
    const hostRef = useRef<HTMLDivElement | null>(null);
    const ctrlRef = useRef<MJSheetViewerController | null>(null);
    const propsRef = useRef(props);
    propsRef.current = props;

    const { DomRenderer, Portals, ClearPortals } = UseArtifactEmbedPortals(props.RenderEmbedSlot);

    useIsomorphicLayoutEffect(() => {
        const host = hostRef.current;
        if (!host) return;
        const p = propsRef.current;
        const ctrl = new MJSheetViewerController({
            Content: p.Content,
            Title: p.Title,
            ReadOnly: p.ReadOnly,
            ActiveSheetID: p.ActiveSheetID,
            AriaLabel: p.AriaLabel,
            OnRenderEmbedSlot: DomRenderer,
            OnBeforeSheetSelect: (args) => propsRef.current.OnBeforeSheetSelect?.(args),
            OnAfterSheetSelect: (args) => propsRef.current.OnAfterSheetSelect?.(args),
            OnBeforeCellEdit: (args) => propsRef.current.OnBeforeCellEdit?.(args),
            OnAfterCellEdit: (args) => propsRef.current.OnAfterCellEdit?.(args),
            OnWorkbookChange: (wb) => propsRef.current.OnWorkbookChange?.(wb),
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
            ReadOnly: props.ReadOnly,
            ActiveSheetID: props.ActiveSheetID,
            AriaLabel: props.AriaLabel,
            OnRenderEmbedSlot: DomRenderer,
        });
    }, [props.Content, props.Title, props.ReadOnly, props.ActiveSheetID, props.AriaLabel, DomRenderer]);

    useImperativeHandle(
        ref,
        (): MJSheetViewerHandle => ({
            SelectSheet: (sheetId) => ctrlRef.current?.SelectSheet(sheetId) ?? false,
            CommitCellEdit: (address, input) => ctrlRef.current?.CommitCellEdit(address, input) ?? false,
            GetWorkbook: () => ctrlRef.current?.Workbook ?? null,
        }),
        [],
    );

    return (
        <>
            <div
                ref={hostRef}
                data-mj-ui-layer="L1R"
                data-mj-ui-name="MJSheetViewer"
                data-testid={props.TestId ?? 'mj-sheet-viewer'}
                className={props.ClassName ? `mj-art-react-host ${props.ClassName}` : 'mj-art-react-host'}
                style={props.Style}
            />
            {Portals}
        </>
    );
});

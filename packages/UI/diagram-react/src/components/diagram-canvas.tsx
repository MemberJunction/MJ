/**
 * L1R React 19 wrapper mounting exactly one `MJDiagramCanvasController` from
 * `@memberjunction/diagram-core/dom` and disposing it cleanly on unmount.
 *
 * Props in, callbacks out — zero providers, zero Router, zero Studio coupling.
 */
import {
    forwardRef,
    useEffect,
    useImperativeHandle,
    useRef,
    type CSSProperties,
} from 'react';
import type {
    BeforeDiagramDocumentMutationEventArgs,
    BeforeDiagramNodeMoveEventArgs,
    DiagramDocument,
    DiagramDocumentChangedEventArgs,
    DiagramElementActivatedEventArgs,
    DiagramLayoutDirection,
} from '@memberjunction/diagram-core';
import {
    MJDiagramCanvasController,
    type DiagramCanvasOptions,
} from '@memberjunction/diagram-core/dom';

/** Imperative handle exposed by {@link MJDiagramCanvas}. */
export interface MJDiagramCanvasHandle {
    ZoomIn: () => void;
    ZoomOut: () => void;
    FitToView: () => void;
    ExportSvg: () => string;
    ExportMermaid: () => string;
    ExportJson: () => string;
}

/** Props for {@link MJDiagramCanvas}. */
export interface MJDiagramCanvasProps {
    Document: DiagramDocument;
    ReadOnly?: boolean;
    Controlled?: boolean;
    ShowMinimap?: boolean;
    ShowToolbar?: boolean;
    ShowPalette?: boolean;
    ShowGrid?: boolean;
    LayoutDirection?: DiagramLayoutDirection;
    ClassName?: string;
    Style?: CSSProperties;
    TestId?: string;
    OnDocumentChanged?: (e: DiagramDocumentChangedEventArgs<MJDiagramCanvasController>) => void;
    OnBeforeNodeMove?: (e: BeforeDiagramNodeMoveEventArgs<MJDiagramCanvasController>) => void;
    OnBeforeDocumentMutation?: (e: BeforeDiagramDocumentMutationEventArgs<MJDiagramCanvasController>) => void;
    OnElementActivated?: (e: DiagramElementActivatedEventArgs<MJDiagramCanvasController>) => void;
}

/** Pure L1R React 19 diagram canvas component wrapping `MJDiagramCanvasController`. */
export const MJDiagramCanvas = forwardRef<MJDiagramCanvasHandle, MJDiagramCanvasProps>(
    function MJDiagramCanvas(props, ref) {
        const hostRef = useRef<HTMLDivElement | null>(null);
        const ctrlRef = useRef<MJDiagramCanvasController | null>(null);
        const appliedShowGridRef = useRef<boolean | undefined>(props.ShowGrid);
        const callbacksRef = useRef(props);
        callbacksRef.current = props;

        useImperativeHandle(ref, () => ({
            ZoomIn: () => ctrlRef.current?.ZoomIn(),
            ZoomOut: () => ctrlRef.current?.ZoomOut(),
            FitToView: () => ctrlRef.current?.FitToView(),
            ExportSvg: () => ctrlRef.current?.ExportSvg() ?? '',
            ExportMermaid: () => ctrlRef.current?.ExportMermaid() ?? '',
            ExportJson: () => ctrlRef.current?.ExportJson() ?? '',
        }), []);

        useEffect(() => {
            const host = hostRef.current;
            if (!host) return;
            const opts: DiagramCanvasOptions = {
                Document: callbacksRef.current.Document,
                ReadOnly: callbacksRef.current.ReadOnly ?? false,
                Controlled: callbacksRef.current.Controlled ?? true,
                ShowMinimap: callbacksRef.current.ShowMinimap ?? true,
                ShowToolbar: callbacksRef.current.ShowToolbar ?? true,
                ShowPalette: callbacksRef.current.ShowPalette ?? false,
                ...(callbacksRef.current.ShowGrid !== undefined ? { ShowGrid: callbacksRef.current.ShowGrid } : {}),
                LayoutDirection: callbacksRef.current.LayoutDirection,
            };
            const ctrl = new MJDiagramCanvasController(host, opts);
            appliedShowGridRef.current = callbacksRef.current.ShowGrid;
            const unsubs = [
                ctrl.On('DocumentChanged', (e) => callbacksRef.current.OnDocumentChanged?.(e)),
                ctrl.On('BeforeNodeMove', (e) => callbacksRef.current.OnBeforeNodeMove?.(e)),
                ctrl.On('BeforeDocumentMutation', (e) => callbacksRef.current.OnBeforeDocumentMutation?.(e)),
                ctrl.On('ElementActivated', (e) => callbacksRef.current.OnElementActivated?.(e)),
            ];
            ctrlRef.current = ctrl;
            return () => {
                for (const off of unsubs) off();
                ctrl.Destroy();
                ctrlRef.current = null;
            };
        }, []);

        useEffect(() => {
            ctrlRef.current?.SetDocument(props.Document);
        }, [props.Document]);

        useEffect(() => {
            ctrlRef.current?.UpdateOptions({ ReadOnly: props.ReadOnly ?? false });
        }, [props.ReadOnly]);

        useEffect(() => {
            ctrlRef.current?.UpdateOptions({ Controlled: props.Controlled ?? true });
        }, [props.Controlled]);

        useEffect(() => {
            if (appliedShowGridRef.current === props.ShowGrid) {
                return;
            }
            appliedShowGridRef.current = props.ShowGrid;
            ctrlRef.current?.UpdateOptions({ ShowGrid: props.ShowGrid });
        }, [props.ShowGrid]);

        return (
            <div
                ref={hostRef}
                className={props.ClassName ?? 'mj-diagram-react-canvas'}
                style={props.Style}
                data-testid={props.TestId ?? 'mj-diagram-canvas'}
            />
        );
    },
);

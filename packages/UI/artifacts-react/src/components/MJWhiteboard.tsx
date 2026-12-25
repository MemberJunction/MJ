/**
 * Thin L1R React wrapper for `@memberjunction/whiteboard-core/dom`'s `MJWhiteboardController`.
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
    WhiteboardChange,
    WhiteboardItemProtection,
    WhiteboardState,
    WhiteboardToolJSONObject,
    WhiteboardToolResult,
    WhiteboardToolRoster,
} from '@memberjunction/whiteboard-core';
import {
    MJWhiteboardController,
    type MJWhiteboardActiveTool,
} from '@memberjunction/whiteboard-core/dom';

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

export interface MJWhiteboardProps {
    State?: WhiteboardState;
    InitialJson?: string;
    ReadOnly?: boolean;
    AriaLabel?: string;
    ShowToolbar?: boolean;
    ShowPageTabs?: boolean;
    ActiveTool?: MJWhiteboardActiveTool;
    ItemProtection?: WhiteboardItemProtection;
    ToolRoster?: WhiteboardToolRoster;
    ClassName?: string;
    Style?: CSSProperties;
    TestId?: string;
    OnStateChange?: (change: WhiteboardChange, json: string) => void;
    OnSelectionChange?: (selectedIds: readonly string[]) => void;
    OnExport?: (format: 'svg' | 'html', content: string) => void;
}

export interface MJWhiteboardHandle {
    GetState(): WhiteboardState | null;
    ApplyAgentTool(toolName: string, args: WhiteboardToolJSONObject | string): WhiteboardToolResult;
    ExportSvg(): string;
    ExportHtml(): string;
    FitToView(): void;
}

export const MJWhiteboard = forwardRef<MJWhiteboardHandle, MJWhiteboardProps>(function MJWhiteboard(
    props,
    ref,
) {
    const hostRef = useRef<HTMLDivElement | null>(null);
    const ctrlRef = useRef<MJWhiteboardController | null>(null);
    const propsRef = useRef(props);
    propsRef.current = props;

    useIsomorphicLayoutEffect(() => {
        const host = hostRef.current;
        if (!host) return;
        const p = propsRef.current;
        const ctrl = new MJWhiteboardController({
            State: p.State,
            InitialJson: p.InitialJson,
            ReadOnly: p.ReadOnly,
            AriaLabel: p.AriaLabel,
            ShowToolbar: p.ShowToolbar,
            ShowPageTabs: p.ShowPageTabs,
            ActiveTool: p.ActiveTool,
            ItemProtection: p.ItemProtection,
            ToolRoster: p.ToolRoster,
            OnStateChange: (ch, json) => propsRef.current.OnStateChange?.(ch, json),
            OnSelectionChange: (ids) => propsRef.current.OnSelectionChange?.(ids),
            OnExport: (fmt, content) => propsRef.current.OnExport?.(fmt, content),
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
            State: props.State,
            ReadOnly: props.ReadOnly,
            AriaLabel: props.AriaLabel,
            ShowToolbar: props.ShowToolbar,
            ShowPageTabs: props.ShowPageTabs,
            ActiveTool: props.ActiveTool,
            ItemProtection: props.ItemProtection,
            ToolRoster: props.ToolRoster,
        });
    }, [
        props.State,
        props.ReadOnly,
        props.AriaLabel,
        props.ShowToolbar,
        props.ShowPageTabs,
        props.ActiveTool,
        props.ItemProtection,
        props.ToolRoster,
    ]);

    // Dedicated effect for InitialJson so unrelated prop updates never reload seed state (H7)
    useIsomorphicLayoutEffect(() => {
        if (props.InitialJson !== undefined) {
            ctrlRef.current?.Update({ InitialJson: props.InitialJson });
        }
    }, [props.InitialJson]);

    useImperativeHandle(
        ref,
        (): MJWhiteboardHandle => ({
            GetState: () => ctrlRef.current?.State ?? null,
            ApplyAgentTool: (toolName, args) =>
                ctrlRef.current?.ApplyAgentTool(toolName, args) ?? {
                    success: false,
                    error: 'Whiteboard controller is not mounted.',
                },
            ExportSvg: () => ctrlRef.current?.ExportSvg() ?? '',
            ExportHtml: () => ctrlRef.current?.ExportHtml() ?? '',
            FitToView: () => ctrlRef.current?.FitToView(),
        }),
        [],
    );

    return (
        <div
            ref={hostRef}
            data-mj-ui-layer="L1R"
            data-mj-ui-name="MJWhiteboard"
            data-testid={props.TestId ?? 'mj-whiteboard'}
            className={props.ClassName ? `mj-art-react-host ${props.ClassName}` : 'mj-art-react-host'}
            style={props.Style}
        />
    );
});

/**
 * Thin L1R React wrapper for `@memberjunction/html-editor-core/dom`'s `MJHtmlEditorController`.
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
    AfterPasteEventArgs,
    HtmlEditorCommand,
    HtmlEditorContentChangeEvent,
    HtmlEditorPathChangeEvent,
    HtmlEditorToolbarItem,
    HtmlEditorUndoStateChangeEvent,
} from '@memberjunction/html-editor-core';
import {
    MJHtmlEditorController,
    type BeforePasteEventArgs,
    type HtmlEditorConfig,
    type HtmlEditorPasteImageEvent,
} from '@memberjunction/html-editor-core/dom';

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

export interface MJHtmlEditorProps {
    Html?: string;
    Config?: HtmlEditorConfig;
    ToolbarItems?: readonly HtmlEditorToolbarItem[] | null;
    ShowToolbar?: boolean;
    Placeholder?: string;
    AriaLabel?: string;
    MinHeight?: string;
    MaxHeight?: string | null;
    Disabled?: boolean;
    ReadOnly?: boolean;
    AutoFocus?: boolean;
    ImagePaste?: 'event' | 'data-uri';
    ClassName?: string;
    Style?: CSSProperties;
    TestId?: string;
    OnContentChange?: (event: HtmlEditorContentChangeEvent) => void;
    OnPathChange?: (event: HtmlEditorPathChangeEvent) => void;
    OnUndoStateChange?: (event: HtmlEditorUndoStateChangeEvent) => void;
    OnPasteImage?: (event: HtmlEditorPasteImageEvent) => void;
    OnBeforePaste?: (event: BeforePasteEventArgs) => void;
    OnAfterPaste?: (event: AfterPasteEventArgs) => void;
    OnFocusChange?: (hasFocus: boolean) => void;
}

export interface MJHtmlEditorHandle {
    GetHTML(): string;
    SetHTML(html: string): void;
    ExecuteCommand(command: HtmlEditorCommand): void;
    Focus(): void;
}

export const MJHtmlEditor = forwardRef<MJHtmlEditorHandle, MJHtmlEditorProps>(function MJHtmlEditor(
    props,
    ref,
) {
    const hostRef = useRef<HTMLDivElement | null>(null);
    const ctrlRef = useRef<MJHtmlEditorController | null>(null);
    const propsRef = useRef(props);
    propsRef.current = props;

    useIsomorphicLayoutEffect(() => {
        const host = hostRef.current;
        if (!host) return;
        const p = propsRef.current;
        const ctrl = new MJHtmlEditorController({
            Html: p.Html,
            Config: p.Config,
            ToolbarItems: p.ToolbarItems,
            ShowToolbar: p.ShowToolbar,
            Placeholder: p.Placeholder,
            AriaLabel: p.AriaLabel,
            MinHeight: p.MinHeight,
            MaxHeight: p.MaxHeight,
            Disabled: p.Disabled,
            ReadOnly: p.ReadOnly,
            AutoFocus: p.AutoFocus,
            ImagePaste: p.ImagePaste,
            OnContentChange: (ev) => propsRef.current.OnContentChange?.(ev),
            OnPathChange: (ev) => propsRef.current.OnPathChange?.(ev),
            OnUndoStateChange: (ev) => propsRef.current.OnUndoStateChange?.(ev),
            OnPasteImage: (ev) => propsRef.current.OnPasteImage?.(ev),
            OnBeforePaste: (ev) => propsRef.current.OnBeforePaste?.(ev),
            OnAfterPaste: (ev) => propsRef.current.OnAfterPaste?.(ev),
            OnFocusChange: (focused) => propsRef.current.OnFocusChange?.(focused),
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
            Html: props.Html,
            Config: props.Config,
            ToolbarItems: props.ToolbarItems,
            ShowToolbar: props.ShowToolbar,
            Placeholder: props.Placeholder,
            AriaLabel: props.AriaLabel,
            MinHeight: props.MinHeight,
            MaxHeight: props.MaxHeight,
            Disabled: props.Disabled,
            ReadOnly: props.ReadOnly,
            ImagePaste: props.ImagePaste,
        });
    }, [
        props.Html,
        props.Config,
        props.ToolbarItems,
        props.ShowToolbar,
        props.Placeholder,
        props.AriaLabel,
        props.MinHeight,
        props.MaxHeight,
        props.Disabled,
        props.ReadOnly,
        props.ImagePaste,
    ]);

    useImperativeHandle(
        ref,
        (): MJHtmlEditorHandle => ({
            GetHTML: () => ctrlRef.current?.GetHTML() ?? '',
            SetHTML: (html) => ctrlRef.current?.SetHTML(html),
            ExecuteCommand: (cmd) => ctrlRef.current?.ExecuteCommand(cmd),
            Focus: () => ctrlRef.current?.Focus(),
        }),
        [],
    );

    return (
        <div
            ref={hostRef}
            data-mj-ui-layer="L1R"
            data-mj-ui-name="MJHtmlEditor"
            data-testid={props.TestId ?? 'mj-html-editor'}
            className={props.ClassName ? `mj-art-react-host ${props.ClassName}` : 'mj-art-react-host'}
            style={props.Style}
        />
    );
});

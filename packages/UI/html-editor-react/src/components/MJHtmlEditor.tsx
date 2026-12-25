import {
    forwardRef,
    useEffect,
    useImperativeHandle,
    useRef,
    type CSSProperties,
} from 'react';
import type {
    AfterPasteEventArgs,
    HtmlEditorContentChangeEvent,
    HtmlEditorPathChangeEvent,
    HtmlEditorToolbarItem,
    HtmlEditorUndoStateChangeEvent,
} from '@memberjunction/html-editor-core';
import {
    MJHtmlEditorController,
    type BeforePasteEventArgs,
    type HtmlEditorConfig,
    type HtmlEditorEngine,
    type HtmlEditorImagePasteMode,
    type HtmlEditorPasteImageEvent,
} from '@memberjunction/html-editor-core/dom';

/** Imperative ref handle exposed by {@link MJHtmlEditor}. */
export interface MJHtmlEditorHandle {
    /** Return serialized HTML with caret ballast stripped (or `''` when empty). */
    GetHTML(): string;
    /** Replace HTML programmatically and emit `OnContentChange` with `IsUserChange: false`. */
    SetHTML(html: string | null | undefined): void;
    /** Focus the editing surface, restoring the last caret position. */
    Focus(): void;
    /** Blur the editing surface. */
    Blur(): void;
    /** Open or re-focus the inline link editor popover. */
    OpenLinkEditor(): void;
    /** Underlying DOM-native `HtmlEditorEngine` instance, or `null` before mount / after unmount. */
    readonly Engine: HtmlEditorEngine | null;
    /** Mounted L1 `MJHtmlEditorController` instance, or `null` before mount / after unmount. */
    readonly Controller: MJHtmlEditorController | null;
}

/** Strict-PascalCase props for {@link MJHtmlEditor}. */
export interface MJHtmlEditorProps {
    /** Controlled HTML value. Echoing back emitted HTML is a no-op so caret & undo survive. */
    Value?: string | null;
    /** Initial HTML value for uncontrolled usage. */
    DefaultValue?: string | null;
    /** Engine configuration passed to `HtmlEditorEngine`. */
    Config?: HtmlEditorConfig;
    /** Ordered toolbar commands and `'separator'` entries (`null` / omitted renders defaults). */
    ToolbarItems?: readonly HtmlEditorToolbarItem[] | null;
    /** Whether to render the formatting toolbar. Defaults to `true`. */
    ShowToolbar?: boolean;
    /** Placeholder text displayed while the surface is empty. */
    Placeholder?: string;
    /** Accessible name (`aria-label`) for the `role="textbox"` editing surface. */
    AriaLabel?: string;
    /** Minimum CSS height of the editing surface. Defaults to `'10rem'`. */
    MinHeight?: string;
    /** Maximum CSS height of the editing surface (`null` for unbounded). */
    MaxHeight?: string | null;
    /** Focus the surface immediately after mount. */
    AutoFocus?: boolean;
    /** Clipboard image handling: `'event'` (default) or `'data-uri'`. */
    ImagePaste?: HtmlEditorImagePasteMode;
    /** Maximum data-URI character length when `ImagePaste === 'data-uri'` (`null` disables limit). */
    MaxImageDataUriChars?: number | null;
    /** Disable editing and toolbar with dimmed presentation. */
    Disabled?: boolean;
    /** Present content as keyboard-focusable read-only without dimming. */
    ReadOnly?: boolean;
    /** Optional DOM `id` on the host wrapper element. */
    Id?: string;
    /** Additional CSS class name(s) applied to the host wrapper element. */
    ClassName?: string;
    /** Inline styles applied to the host wrapper element. */
    Style?: CSSProperties;
    /** Optional `data-testid` on the host wrapper element. */
    TestId?: string;
    /** Fired when content changes (`IsUserChange: true` on user edit, `false` on `SetHTML`). */
    OnContentChange?: (event: HtmlEditorContentChangeEvent) => void;
    /** Fired when the selection path changes. */
    OnPathChange?: (event: HtmlEditorPathChangeEvent) => void;
    /** Fired when Undo/Redo availability changes. */
    OnUndoStateChange?: (event: HtmlEditorUndoStateChangeEvent) => void;
    /** Fired when an image file is pasted from the clipboard. */
    OnPasteImage?: (event: HtmlEditorPasteImageEvent) => void;
    /** Cancelable callback fired before sanitized paste insertion. */
    OnBeforePaste?: (event: BeforePasteEventArgs) => void;
    /** Fired after an uncanceled paste has been inserted. */
    OnAfterPaste?: (event: AfterPasteEventArgs) => void;
    /** Fired with `true` on focus and `false` on blur. */
    OnFocusChange?: (hasFocus: boolean) => void;
}

/**
 * Pure L1R React wrapper over `@memberjunction/html-editor-core/dom` {@link MJHtmlEditorController}.
 *
 * Consumers should load `@memberjunction/html-editor-core/styles.css` (plus MJ design tokens)
 * at their app root.
 */
export const MJHtmlEditor = forwardRef<MJHtmlEditorHandle, MJHtmlEditorProps>(function MJHtmlEditor(props, ref) {
    const hostRef = useRef<HTMLDivElement | null>(null);
    const controllerRef = useRef<MJHtmlEditorController | null>(null);
    const propsRef = useRef<MJHtmlEditorProps>(props);
    propsRef.current = props;

    useEffect(() => {
        const host = hostRef.current;
        if (!host) {
            return;
        }
        const initialProps = propsRef.current;
        const initialHtml =
            initialProps.Value !== undefined
                ? (initialProps.Value ?? '')
                : (initialProps.DefaultValue ?? undefined);

        const controller = new MJHtmlEditorController(host, {
            Config: initialProps.Config,
            InitialHtml: initialHtml,
            ToolbarItems: initialProps.ToolbarItems,
            ShowToolbar: initialProps.ShowToolbar,
            Placeholder: initialProps.Placeholder,
            AriaLabel: initialProps.AriaLabel,
            MinHeight: initialProps.MinHeight,
            MaxHeight: initialProps.MaxHeight,
            AutoFocus: initialProps.AutoFocus,
            ImagePaste: initialProps.ImagePaste,
            MaxImageDataUriChars: initialProps.MaxImageDataUriChars,
            Disabled: initialProps.Disabled,
            ReadOnly: initialProps.ReadOnly,
            OnContentChange: (event) => propsRef.current.OnContentChange?.(event),
            OnPathChange: (event) => propsRef.current.OnPathChange?.(event),
            OnUndoStateChange: (event) => propsRef.current.OnUndoStateChange?.(event),
            OnPasteImage: (event) => propsRef.current.OnPasteImage?.(event),
            OnBeforePaste: (event) => propsRef.current.OnBeforePaste?.(event),
            OnAfterPaste: (event) => propsRef.current.OnAfterPaste?.(event),
            OnFocusChange: (focused) => propsRef.current.OnFocusChange?.(focused),
        });
        controllerRef.current = controller;

        return () => {
            controller.Destroy();
            if (controllerRef.current === controller) {
                controllerRef.current = null;
            }
        };
    }, []);

    useEffect(() => {
        const controller = controllerRef.current;
        if (!controller) {
            return;
        }
        controller.Update({
            Config: props.Config,
            ToolbarItems: props.ToolbarItems,
            ShowToolbar: props.ShowToolbar,
            Placeholder: props.Placeholder,
            AriaLabel: props.AriaLabel,
            MinHeight: props.MinHeight,
            MaxHeight: props.MaxHeight,
            ImagePaste: props.ImagePaste,
            MaxImageDataUriChars: props.MaxImageDataUriChars,
            Disabled: props.Disabled,
            ReadOnly: props.ReadOnly,
        });
    }, [
        props.Config,
        props.ToolbarItems,
        props.ShowToolbar,
        props.Placeholder,
        props.AriaLabel,
        props.MinHeight,
        props.MaxHeight,
        props.ImagePaste,
        props.MaxImageDataUriChars,
        props.Disabled,
        props.ReadOnly,
    ]);

    useEffect(() => {
        if (props.Value === undefined) {
            return;
        }
        controllerRef.current?.SyncHtmlInput(props.Value);
    }, [props.Value]);

    useImperativeHandle(
        ref,
        () => ({
            GetHTML: () => controllerRef.current?.GetHTML() ?? '',
            SetHTML: (html) => controllerRef.current?.SetHTML(html),
            Focus: () => controllerRef.current?.Focus(),
            Blur: () => controllerRef.current?.Blur(),
            OpenLinkEditor: () => controllerRef.current?.OpenLinkEditor(),
            get Engine() {
                return controllerRef.current?.Engine ?? null;
            },
            get Controller() {
                return controllerRef.current;
            },
        }),
        [],
    );

    const hostClassName = props.ClassName ? `mj-he-host ${props.ClassName}` : 'mj-he-host';

    return (
        <div
            ref={hostRef}
            id={props.Id}
            className={hostClassName}
            style={props.Style}
            data-testid={props.TestId}
            data-mj-ui-layer="L1R"
            data-mj-ui-name="MJHtmlEditor"
        />
    );
});

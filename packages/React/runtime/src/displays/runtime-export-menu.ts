/**
 * @fileoverview Host-React-agnostic export menu and `<Exportable>` fallback components
 * for `@memberjunction/react-runtime`. Uses the host's injected `DisplayReactRuntime`
 * (zero bundled React copy) and shares the identical DOM contract, WCAG 2.1 AA ARIA/keyboard
 * semantics, CSS classes, `data-testid`s, and `@memberjunction/display-core/export` engine
 * with `@memberjunction/display-react`.
 */

import {
  InferExportColumnsFromRows,
  type DisplayRecord,
  type ExportColumnSpec,
  type ExportColumnType,
} from '@memberjunction/display-core';
import {
  ExecuteImageExportDownload,
  ExecuteTabularExportDownload,
  type ExportMenuFormat,
  type ExportableImageSource,
} from '@memberjunction/display-core/export';
import type { DisplayComponentFn, DisplayReactChild, DisplayReactRuntime } from './mj-display-registry.js';

/** Result optionally returned by an export handler to surface a user-visible note. */
export interface RuntimeExportActionResult {
  readonly Note?: string;
}

/** Props for the runtime export menu component created by {@link CreateRuntimeExportMenuComponent}. */
export interface RuntimeExportMenuProps {
  Id?: string;
  Label: string;
  Formats: readonly ExportMenuFormat[];
  OnExport: (
    format: ExportMenuFormat,
  ) => Promise<RuntimeExportActionResult | void> | RuntimeExportActionResult | void;
  ClassName?: string;
  Notice?: string | null;
}

/** Props matching `@memberjunction/display-react` `ExportableProps` for `props.displays.Exportable`. */
export interface MJExportableProps {
  Id: string;
  Label: string;
  Kind: 'table' | 'chart';
  Rows?: readonly DisplayRecord[];
  GetRows?: () =>
    | readonly DisplayRecord[]
    | { readonly Rows: readonly DisplayRecord[]; readonly Note?: string }
    | Promise<readonly DisplayRecord[] | { readonly Rows: readonly DisplayRecord[]; readonly Note?: string }>;
  Columns?: readonly { readonly Name: string; readonly Header?: string; readonly Type?: ExportColumnType }[];
  GetImage?: () => ExportableImageSource | Promise<ExportableImageSource>;
  Placement?: 'overlay' | 'toolbar';
  ShowExport?: boolean;
  ClassName?: string;
  Style?: Record<string, string | number | undefined>;
  TestId?: string;
  children?: DisplayReactChild | readonly DisplayReactChild[];
}

interface KeyboardEventLike {
  key: string;
  preventDefault: () => void;
}

const FORMAT_LABELS: Readonly<Record<ExportMenuFormat, string>> = {
  csv: 'Export CSV (.csv)',
  xlsx: 'Export Excel (.xlsx)',
  png: 'Export PNG (.png)',
};

let runtimeExportMenuSeq = 0;

function useStableRef<T>(reactLib: DisplayReactRuntime, initial: T): { current: T } {
  if (typeof reactLib.useRef === 'function') {
    return reactLib.useRef<T>(initial);
  }
  const [box] = reactLib.useState<{ current: T }>(() => ({ current: initial }));
  return box;
}

/** Creates the host-React shared accessible Export menu component used by viewers and `<Exportable>`. */
export function CreateRuntimeExportMenuComponent(
  reactLib: DisplayReactRuntime,
): DisplayComponentFn<RuntimeExportMenuProps> {
  const h = reactLib.createElement;

  return function RuntimeDisplayExportMenu(props: RuntimeExportMenuProps) {
    const { Id, Label, Formats, OnExport, ClassName, Notice } = props;
    const [autoId] = reactLib.useState<string>(() => `mj-rt-export-${++runtimeExportMenuSeq}`);
    const baseId = Id && Id.trim().length > 0 ? Id.trim() : autoId;
    const menuId = `${baseId}-menu`;

    const [open, setOpen] = reactLib.useState<boolean>(false);
    const [busy, setBusy] = reactLib.useState<boolean>(false);
    const [internalNotice, setInternalNotice] = reactLib.useState<string | null>(null);

    const rootRef = useStableRef<HTMLElement | null>(reactLib, null);
    const triggerRef = useStableRef<HTMLButtonElement | null>(reactLib, null);
    const itemRefs = useStableRef<Array<HTMLButtonElement | null>>(reactLib, []);
    const pendingFocusTargetRef = useStableRef<'first' | 'last' | null>(reactLib, null);
    const formatCount = Formats ? Formats.length : 0;

    reactLib.useEffect(() => {
      if (!open) return;
      const target = pendingFocusTargetRef.current;
      if (target && formatCount > 0) {
        pendingFocusTargetRef.current = null;
        const idx = target === 'last' ? formatCount - 1 : 0;
        itemRefs.current[idx]?.focus();
      }
    }, [open, formatCount]);

    reactLib.useEffect(() => {
      if (!open) return;
      const doc = rootRef.current?.ownerDocument ?? (typeof document !== 'undefined' ? document : null);
      if (!doc || typeof doc.addEventListener !== 'function') return;

      const onMouseDown = (ev: MouseEvent) => {
        if (rootRef.current && !rootRef.current.contains(ev.target as Node)) {
          setOpen(false);
        }
      };
      const onKeyDown = (ev: KeyboardEvent) => {
        if (ev.key === 'Escape') {
          setOpen(false);
          triggerRef.current?.focus();
        }
      };
      const onFocusIn = (ev: FocusEvent) => {
        if (rootRef.current && ev.target instanceof Node && !rootRef.current.contains(ev.target)) {
          setOpen(false);
        }
      };
      doc.addEventListener('mousedown', onMouseDown);
      doc.addEventListener('keydown', onKeyDown);
      doc.addEventListener('focusin', onFocusIn);
      return () => {
        doc.removeEventListener('mousedown', onMouseDown);
        doc.removeEventListener('keydown', onKeyDown);
        doc.removeEventListener('focusin', onFocusIn);
      };
    }, [open]);

    if (!Formats || Formats.length === 0) {
      return null;
    }

    const resolvedLabel = (Label ?? '').trim() || 'Data';
    const activeNotice = Notice ?? internalNotice;

    const handleTriggerClick = (): void => {
      if (busy) return;
      if (!open) {
        pendingFocusTargetRef.current = 'first';
        setOpen(true);
      } else {
        pendingFocusTargetRef.current = null;
        setOpen(false);
      }
    };

    const handleTriggerKeyDown = (ev: KeyboardEventLike): void => {
      if (busy) return;
      const count = Formats.length;
      if (count === 0) return;

      if (ev.key === 'ArrowDown') {
        ev.preventDefault();
        if (!open) {
          pendingFocusTargetRef.current = 'first';
          setOpen(true);
        } else {
          itemRefs.current[0]?.focus();
        }
        return;
      }
      if (ev.key === 'ArrowUp') {
        ev.preventDefault();
        if (!open) {
          pendingFocusTargetRef.current = 'last';
          setOpen(true);
        } else {
          itemRefs.current[count - 1]?.focus();
        }
        return;
      }
      if (ev.key === 'Enter' || ev.key === ' ') {
        if (!open) {
          ev.preventDefault();
          pendingFocusTargetRef.current = 'first';
          setOpen(true);
        }
        return;
      }
      if (ev.key === 'Escape' && open) {
        ev.preventDefault();
        setOpen(false);
        return;
      }
      if (ev.key === 'Tab' && open) {
        setOpen(false);
      }
    };

    const handleMenuKeyDown = (ev: KeyboardEventLike, idx: number): void => {
      const count = Formats.length;
      if (count === 0) return;
      if (ev.key === 'Tab') {
        setOpen(false);
        return;
      }
      let nextIdx = -1;
      if (ev.key === 'ArrowDown') nextIdx = (idx + 1) % count;
      else if (ev.key === 'ArrowUp') nextIdx = (idx - 1 + count) % count;
      else if (ev.key === 'Home') nextIdx = 0;
      else if (ev.key === 'End') nextIdx = count - 1;
      else if (ev.key === 'Escape') {
        ev.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
        return;
      }
      if (nextIdx >= 0) {
        ev.preventDefault();
        itemRefs.current[nextIdx]?.focus();
      }
    };

    const handleSelect = async (fmt: ExportMenuFormat): Promise<void> => {
      if (busy) return;
      pendingFocusTargetRef.current = null;
      setOpen(false);
      triggerRef.current?.focus();
      setBusy(true);
      setInternalNotice(null);
      try {
        const res = await OnExport(fmt);
        if (res && typeof res.Note === 'string' && res.Note.trim().length > 0) {
          setInternalNotice(res.Note.trim());
        }
      } catch (err) {
        setInternalNotice(err instanceof Error ? err.message : 'Export failed.');
      } finally {
        setBusy(false);
      }
    };

    const noticeEl = activeNotice
      ? h(
          'div',
          {
            className: 'mj-export-notice',
            role: 'status',
            'data-testid': 'mj-export-notice',
          },
          h('span', null, activeNotice),
          h(
            'button',
            {
              type: 'button',
              className: 'mj-export-notice-dismiss',
              'aria-label': 'Dismiss export notice',
              onClick: () => {
                setInternalNotice(null);
                triggerRef.current?.focus();
              },
            },
            '✕',
          ),
        )
      : null;

    const triggerEl = h(
      'button',
      {
        ref: (el: HTMLButtonElement | null) => {
          triggerRef.current = el;
        },
        id: `${baseId}-trigger`,
        type: 'button',
        className: 'mj-export-trigger',
        'aria-haspopup': 'menu',
        'aria-expanded': open,
        ...(open ? { 'aria-controls': menuId } : {}),
        ...(busy ? { 'aria-disabled': true } : {}),
        'aria-label': `Export ${resolvedLabel}`,
        title: `Export ${resolvedLabel}`,
        'data-testid': 'mj-export-trigger',
        onClick: handleTriggerClick,
        onKeyDown: handleTriggerKeyDown,
      },
      h('span', null, busy ? 'Exporting…' : 'Export'),
    );

    const dropdownEl = open
      ? h(
          'div',
          {
            id: menuId,
            role: 'menu',
            'aria-label': `Export ${resolvedLabel} options`,
            className: 'mj-export-dropdown',
            'data-testid': 'mj-export-menu',
          },
          ...Formats.map((fmt, idx) =>
            h(
              'button',
              {
                key: fmt,
                ref: (el: HTMLButtonElement | null) => {
                  itemRefs.current[idx] = el;
                },
                type: 'button',
                role: 'menuitem',
                tabIndex: -1,
                className: 'mj-export-item',
                'data-testid': `mj-export-${fmt}`,
                'data-mj-export-format': fmt,
                onClick: () => {
                  void handleSelect(fmt);
                },
                onKeyDown: (ev: KeyboardEventLike) => handleMenuKeyDown(ev, idx),
              },
              FORMAT_LABELS[fmt],
            ),
          ),
        )
      : null;

    return h(
      'div',
      {
        ref: (el: HTMLElement | null) => {
          rootRef.current = el;
        },
        className: ClassName ? `mj-export-menu ${ClassName}` : 'mj-export-menu',
        'data-mj-export-menu': 'true',
      },
      noticeEl,
      triggerEl,
      dropdownEl,
    );
  };
}

/** Creates the runtime `<Exportable>` wrapper component fallback using the host's injected React. */
export function CreateRuntimeExportableComponent(
  reactLib: DisplayReactRuntime,
  exportMenuComponent?: DisplayComponentFn<RuntimeExportMenuProps>,
): DisplayComponentFn<MJExportableProps> {
  const h = reactLib.createElement;
  const ExportMenu = exportMenuComponent ?? CreateRuntimeExportMenuComponent(reactLib);

  return function RuntimeExportable(props: MJExportableProps) {
    const {
      Id,
      Label,
      Kind,
      Rows,
      GetRows,
      Columns,
      GetImage,
      Placement = 'toolbar',
      ShowExport = true,
      ClassName,
      Style,
      TestId,
      children,
    } = props;

    const contentRef = useStableRef<HTMLElement | null>(reactLib, null);

    const formats = reactLib.useMemo<readonly ExportMenuFormat[]>(() => {
      if (Kind === 'chart') {
        const hasTabular = Boolean(GetRows || Rows);
        return hasTabular ? ['png', 'csv', 'xlsx'] : ['png'];
      }
      return ['csv', 'xlsx'];
    }, [Kind, Rows, GetRows]);

    const handleExport = async (format: ExportMenuFormat): Promise<RuntimeExportActionResult | void> => {
      const doc = contentRef.current?.ownerDocument ?? (typeof document !== 'undefined' ? document : null);
      if (format === 'png') {
        const source = GetImage ? await GetImage() : contentRef.current;
        await ExecuteImageExportDownload(doc, source, Label);
        return;
      }

      const rawResult = GetRows ? await GetRows() : (Rows ?? []);
      const isResultObj = Boolean(rawResult) && !Array.isArray(rawResult) && typeof rawResult === 'object';
      const resultObj = isResultObj
        ? (rawResult as { readonly Rows?: readonly DisplayRecord[]; readonly Note?: string })
        : null;
      const resolvedRows: readonly DisplayRecord[] = Array.isArray(rawResult)
        ? rawResult
        : Array.isArray(resultObj?.Rows)
          ? resultObj.Rows
          : [];
      const resolvedNote =
        resultObj && typeof resultObj.Note === 'string' && resultObj.Note.trim().length > 0
          ? resultObj.Note.trim()
          : undefined;
      const effectiveCols: readonly ExportColumnSpec[] =
        Columns && Columns.length > 0 ? Columns : InferExportColumnsFromRows(resolvedRows);

      ExecuteTabularExportDownload(doc, format, { Columns: effectiveCols, Rows: resolvedRows }, Label);
      return resolvedNote ? { Note: resolvedNote } : undefined;
    };

    const menuNode =
      ShowExport !== false
        ? h(ExportMenu, { Id, Label, Formats: formats, OnExport: handleExport })
        : null;

    const toolbarNode =
      Placement === 'toolbar' && menuNode
        ? h(
            'div',
            { className: 'mj-exportable-toolbar', 'data-testid': 'mj-exportable-toolbar' },
            h('span', { className: 'mj-exportable-toolbar-label' }, Label),
            menuNode,
          )
        : null;

    const overlayNode =
      Placement === 'overlay' && menuNode
        ? h(
            'div',
            { className: 'mj-exportable-overlay-control', 'data-testid': 'mj-exportable-overlay' },
            menuNode,
          )
        : null;

    const childList: DisplayReactChild[] = Array.isArray(children)
      ? [...children]
      : children !== undefined
        ? [children]
        : [];

    const contentNode = h(
      'div',
      {
        ref: (el: HTMLElement | null) => {
          contentRef.current = el;
        },
        className: 'mj-exportable-content',
      },
      ...childList,
    );

    return h(
      'section',
      {
        id: Id,
        'aria-label': Label,
        'data-testid': TestId ?? `mj-exportable-${Id}`,
        'data-mj-ui-layer': 'L1R',
        'data-mj-ui-name': 'Exportable',
        'data-export-kind': Kind,
        'data-export-placement': Placement,
        className: ClassName
          ? `mj-exportable mj-exportable--${Placement} ${ClassName}`
          : `mj-exportable mj-exportable--${Placement}`,
        style: Style,
      },
      toolbarNode,
      overlayNode,
      contentNode,
    );
  };
}

/**
 * Shared accessible user-facing export menu (`<DisplayExportMenu />`) used across
 * all display widgets, composite viewers, and the `<Exportable>` hand-built UI wrapper.
 *
 * Implements WCAG 2.1 AA menu button semantics (`aria-haspopup="menu"`, `aria-expanded`,
 * focus entry into the menu on open, ArrowUp / ArrowDown / Home / End / Escape / Tab
 * keyboard navigation, focus retention on the trigger via `aria-disabled`, and
 * click-outside dismissal) and renders optional post-export status notices without
 * adding per-widget `aria-live` nodes at rest.
 */

import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import type { ExportMenuFormat } from '@memberjunction/display-core/dom';

/** Result optionally returned by an export handler to surface a user-visible note. */
export interface DisplayExportActionResult {
  readonly Note?: string;
}

/** Props for {@link DisplayExportMenu}. */
export interface DisplayExportMenuProps {
  /** Optional base id prefix for menu trigger and popup controls. */
  Id?: string;
  /** Human-readable label used for tooltip (`title`), `aria-label`, and downloaded filename. */
  Label: string;
  /** Ordered export formats shown inside the menu (`csv`, `xlsx`, `png`). */
  Formats: readonly ExportMenuFormat[];
  /** Invoked when the user picks a format from the menu. */
  OnExport: (
    format: ExportMenuFormat,
  ) => Promise<DisplayExportActionResult | void> | DisplayExportActionResult | void;
  /** Optional extra CSS class on the outer wrapper. */
  ClassName?: string;
  /** Optional external notice message to display alongside internal notices. */
  Notice?: string | null;
}

const FORMAT_LABELS: Readonly<Record<ExportMenuFormat, string>> = {
  csv: 'Export CSV (.csv)',
  xlsx: 'Export Excel (.xlsx)',
  png: 'Export PNG (.png)',
};

/** Shared accessible Export dropdown button and notice banner. */
export function DisplayExportMenu(props: DisplayExportMenuProps) {
  const { Id, Label, Formats, OnExport, ClassName, Notice } = props;
  const reactId = useId();
  const baseId = Id && Id.trim().length > 0 ? Id.trim() : `mj-export-${reactId.replace(/[^A-Za-z0-9_-]/g, '')}`;
  const menuId = `${baseId}-menu`;

  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [internalNotice, setInternalNotice] = useState<string | null>(null);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const pendingFocusTargetRef = useRef<'first' | 'last' | null>(null);

  useEffect(() => {
    if (!open) return;
    const target = pendingFocusTargetRef.current;
    if (target && Formats.length > 0) {
      pendingFocusTargetRef.current = null;
      const idx = target === 'last' ? Formats.length - 1 : 0;
      itemRefs.current[idx]?.focus();
    }
  }, [open, Formats.length]);

  useEffect(() => {
    if (!open) return;
    const doc = rootRef.current?.ownerDocument ?? (typeof document !== 'undefined' ? document : null);
    if (!doc) return;

    const handlePointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    const handleFocusIn = (event: FocusEvent) => {
      if (rootRef.current && event.target instanceof Node && !rootRef.current.contains(event.target)) {
        setOpen(false);
      }
    };
    doc.addEventListener('mousedown', handlePointerDown);
    doc.addEventListener('keydown', handleKeyDown);
    doc.addEventListener('focusin', handleFocusIn);
    return () => {
      doc.removeEventListener('mousedown', handlePointerDown);
      doc.removeEventListener('keydown', handleKeyDown);
      doc.removeEventListener('focusin', handleFocusIn);
    };
  }, [open]);

  const handleTriggerClick = () => {
    if (busy) return;
    if (!open) {
      pendingFocusTargetRef.current = 'first';
      setOpen(true);
    } else {
      pendingFocusTargetRef.current = null;
      setOpen(false);
    }
  };

  const handleTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (busy) return;
    const count = Formats.length;
    if (count === 0) return;

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (!open) {
        pendingFocusTargetRef.current = 'first';
        setOpen(true);
      } else {
        itemRefs.current[0]?.focus();
      }
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (!open) {
        pendingFocusTargetRef.current = 'last';
        setOpen(true);
      } else {
        itemRefs.current[count - 1]?.focus();
      }
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      if (!open) {
        event.preventDefault();
        pendingFocusTargetRef.current = 'first';
        setOpen(true);
      }
      return;
    }
    if (event.key === 'Escape' && open) {
      event.preventDefault();
      setOpen(false);
      return;
    }
    if (event.key === 'Tab' && open) {
      setOpen(false);
    }
  };

  const handleMenuKeyDown = (event: KeyboardEvent<HTMLButtonElement>, idx: number) => {
    const count = Formats.length;
    if (count === 0) return;
    if (event.key === 'Tab') {
      setOpen(false);
      return;
    }
    let nextIdx = -1;
    if (event.key === 'ArrowDown') nextIdx = (idx + 1) % count;
    else if (event.key === 'ArrowUp') nextIdx = (idx - 1 + count) % count;
    else if (event.key === 'Home') nextIdx = 0;
    else if (event.key === 'End') nextIdx = count - 1;
    else if (event.key === 'Escape') {
      event.preventDefault();
      setOpen(false);
      triggerRef.current?.focus();
      return;
    }
    if (nextIdx >= 0) {
      event.preventDefault();
      itemRefs.current[nextIdx]?.focus();
    }
  };

  const handleSelectFormat = async (format: ExportMenuFormat) => {
    if (busy) return;
    pendingFocusTargetRef.current = null;
    setOpen(false);
    triggerRef.current?.focus();
    setBusy(true);
    setInternalNotice(null);
    try {
      const result = await OnExport(format);
      if (result && typeof result.Note === 'string' && result.Note.trim().length > 0) {
        setInternalNotice(result.Note.trim());
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Export failed.';
      setInternalNotice(message);
    } finally {
      setBusy(false);
    }
  };

  if (Formats.length === 0) {
    return null;
  }

  const resolvedLabel = Label.trim() || 'Data';
  const activeNotice = Notice ?? internalNotice;

  return (
    <div
      ref={rootRef}
      className={ClassName ? `mj-export-menu ${ClassName}` : 'mj-export-menu'}
      data-mj-export-menu="true"
    >
      {activeNotice ? (
        <div className="mj-export-notice" role="status" data-testid="mj-export-notice">
          <span>{activeNotice}</span>
          <button
            type="button"
            className="mj-export-notice-dismiss"
            aria-label="Dismiss export notice"
            onClick={() => {
              setInternalNotice(null);
              triggerRef.current?.focus();
            }}
          >
            ✕
          </button>
        </div>
      ) : null}
      <button
        ref={triggerRef}
        id={`${baseId}-trigger`}
        type="button"
        className="mj-export-trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-disabled={busy || undefined}
        aria-label={`Export ${resolvedLabel}`}
        title={`Export ${resolvedLabel}`}
        data-testid="mj-export-trigger"
        onClick={handleTriggerClick}
        onKeyDown={handleTriggerKeyDown}
      >
        <span>{busy ? 'Exporting…' : 'Export'}</span>
      </button>
      {open ? (
        <div
          id={menuId}
          role="menu"
          aria-label={`Export ${resolvedLabel} options`}
          className="mj-export-dropdown"
          data-testid="mj-export-menu"
        >
          {Formats.map((fmt, idx) => (
            <button
              key={fmt}
              ref={(el) => {
                itemRefs.current[idx] = el;
              }}
              type="button"
              role="menuitem"
              tabIndex={-1}
              className="mj-export-item"
              data-testid={`mj-export-${fmt}`}
              data-mj-export-format={fmt}
              onClick={() => {
                void handleSelectFormat(fmt);
              }}
              onKeyDown={(ev) => handleMenuKeyDown(ev, idx)}
            >
              {FORMAT_LABELS[fmt]}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

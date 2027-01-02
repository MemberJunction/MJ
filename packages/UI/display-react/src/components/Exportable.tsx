/**
 * Pure L1R `<Exportable />` wrapper display for hand-built tables and charts that no built-in
 * display widget covers. Wraps arbitrary children with the exact same shared export menu
 * (CSV, Excel `.xlsx`, and PNG for charts) used across all display widgets and viewers.
 */

import { useMemo, useRef, type CSSProperties, type ReactNode } from 'react';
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
} from '@memberjunction/display-core/dom';
import { DisplayExportMenu, type DisplayExportActionResult } from './DisplayExportMenu.js';

/** Content kind wrapped by {@link Exportable}. */
export type ExportableKind = 'table' | 'chart';

/** Placement of the export control relative to wrapped content. */
export type ExportablePlacement = 'overlay' | 'toolbar';

/** Column descriptor accepted by {@link Exportable}. */
export interface ExportableColumn {
  readonly Name: string;
  readonly Header?: string;
  readonly Type?: ExportColumnType;
}

/** Structured result returned by `Exportable.GetRows` (with optional user-facing `Note`). */
export interface ExportableRowsResult {
  readonly Rows: readonly DisplayRecord[];
  readonly Note?: string;
}

/** Return type supported by `Exportable.GetRows` (plain row array or `{ Rows, Note? }`). */
export type ExportableGetRowsResult = readonly DisplayRecord[] | ExportableRowsResult;

/** Strict-PascalCase props for {@link Exportable}. */
export interface ExportableProps {
  /** Unique identifier for the exportable region and its accessible menu controls. */
  Id: string;
  /** Human-readable label used for tooltip, ARIA accessible name, and downloaded file name. */
  Label: string;
  /** Wrapped UI kind: `'table'` (CSV + Excel) or `'chart'` (PNG, plus CSV + Excel when rows are supplied). */
  Kind: ExportableKind;
  /** Static rows to export for CSV / Excel downloads. */
  Rows?: readonly DisplayRecord[];
  /** Sync or async row loader invoked on export; may return `{ Rows, Note? }` to display a user notice. */
  GetRows?: () => ExportableGetRowsResult | Promise<ExportableGetRowsResult>;
  /** Ordered column definitions (`Name`, optional `Header`, optional `Type`). */
  Columns?: readonly ExportableColumn[];
  /** Sync or async image capture callback for `Kind="chart"` PNG exports. */
  GetImage?: () => ExportableImageSource | Promise<ExportableImageSource>;
  /** Placement of the export menu: `'overlay'` (top-right over content) or `'toolbar'` (header bar above content). Defaults to `'toolbar'`. */
  Placement?: ExportablePlacement;
  /** Set to `false` to hide the export control. Defaults to `true`. */
  ShowExport?: boolean;
  ClassName?: string;
  Style?: CSSProperties;
  TestId?: string;
  children?: ReactNode;
}

function normalizeRowsResult(result: ExportableGetRowsResult | null | undefined): ExportableRowsResult {
  if (!result) {
    return { Rows: [] };
  }
  if (Array.isArray(result)) {
    return { Rows: result };
  }
  const obj = result as ExportableRowsResult;
  return {
    Rows: Array.isArray(obj.Rows) ? obj.Rows : [],
    ...(typeof obj.Note === 'string' && obj.Note.trim().length > 0 ? { Note: obj.Note.trim() } : {}),
  };
}

/** Wraps a hand-built table or chart with the shared display export menu. */
export function Exportable(props: ExportableProps) {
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

  const contentRef = useRef<HTMLDivElement | null>(null);

  const formats = useMemo<readonly ExportMenuFormat[]>(() => {
    if (Kind === 'chart') {
      const hasTabular = Boolean(GetRows || Rows);
      return hasTabular ? ['png', 'csv', 'xlsx'] : ['png'];
    }
    return ['csv', 'xlsx'];
  }, [Kind, Rows, GetRows]);

  const handleExport = async (format: ExportMenuFormat): Promise<DisplayExportActionResult | void> => {
    const doc = contentRef.current?.ownerDocument ?? (typeof document !== 'undefined' ? document : null);
    if (format === 'png') {
      const imageSource = GetImage ? await GetImage() : contentRef.current;
      await ExecuteImageExportDownload(doc, imageSource, Label);
      return;
    }

    const resolved = GetRows ? normalizeRowsResult(await GetRows()) : { Rows: Rows ?? [] };
    const effectiveColumns: readonly ExportColumnSpec[] =
      Columns && Columns.length > 0 ? Columns : InferExportColumnsFromRows(resolved.Rows);

    ExecuteTabularExportDownload(
      doc,
      format,
      { Columns: effectiveColumns, Rows: resolved.Rows },
      Label,
    );
    return resolved.Note ? { Note: resolved.Note } : undefined;
  };

  const menuNode =
    ShowExport !== false ? (
      <DisplayExportMenu Id={Id} Label={Label} Formats={formats} OnExport={handleExport} />
    ) : null;

  return (
    <section
      id={Id}
      aria-label={Label}
      data-testid={TestId ?? `mj-exportable-${Id}`}
      data-mj-ui-layer="L1R"
      data-mj-ui-name="Exportable"
      data-export-kind={Kind}
      data-export-placement={Placement}
      className={ClassName ? `mj-exportable mj-exportable--${Placement} ${ClassName}` : `mj-exportable mj-exportable--${Placement}`}
      style={Style}
    >
      {Placement === 'toolbar' && menuNode ? (
        <div className="mj-exportable-toolbar" data-testid="mj-exportable-toolbar">
          <span className="mj-exportable-toolbar-label">{Label}</span>
          {menuNode}
        </div>
      ) : null}
      {Placement === 'overlay' && menuNode ? (
        <div className="mj-exportable-overlay-control" data-testid="mj-exportable-overlay">
          {menuNode}
        </div>
      ) : null}
      <div ref={contentRef} className="mj-exportable-content">
        {children}
      </div>
    </section>
  );
}

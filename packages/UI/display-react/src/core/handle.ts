/**
 * Unified imperative handle and common PascalCase prop contract shared by every
 * `@memberjunction/display-react` (`L1R`) widget.
 */

import type { CSSProperties, ReactNode } from 'react';
import type { DisplayRecord, IDatasetSchema } from '@memberjunction/display-core';
import type {
  AfterExportEventArgs,
  AfterSelectionChangeEventArgs,
  BeforeExportEventArgs,
  BeforeSelectionChangeEventArgs,
  DisplayExportFormat,
  DisplayStateChangeEventArgs,
} from './events.js';

/** Authoritative list of imperative handle methods exposed via `forwardRef` on all widgets. */
export const DISPLAY_WIDGET_HANDLE_METHODS = [
  'Refresh',
  'ResetViewport',
  'FitToView',
  'ZoomIn',
  'ZoomOut',
  'SelectItems',
  'ClearSelection',
  'ScrollToItem',
  'ExpandAll',
  'CollapseAll',
  'Filter',
  'Export',
  'GetState',
  'ApplyState',
] as const;

/** Unified imperative API exposed through `forwardRef` by every display widget. */
export interface DisplayWidgetHandle {
  Refresh(): void;
  ResetViewport(): void;
  FitToView(): void;
  ZoomIn(): void;
  ZoomOut(): void;
  SelectItems(keys: readonly string[]): void;
  ClearSelection(): void;
  ScrollToItem(key: string): boolean;
  ExpandAll(): void;
  CollapseAll(): void;
  Filter(predicate: ((record: DisplayRecord, index: number) => boolean) | null): void;
  Export(format: DisplayExportFormat): string;
  GetState(): Record<string, unknown>;
  ApplyState(state: Record<string, unknown>): void;
}

/** Context passed to custom `RenderTooltip` slots. */
export interface DisplayTooltipContext {
  Title: string;
  Subtitle?: string;
  Record?: DisplayRecord;
  Value?: string | number | null;
}

/** L1 containment host-level options (FLS denied fields, key field, keyboard navigation). */
export interface DisplayWidgetHostProps {
  DeniedFields?: ReadonlySet<string> | readonly string[];
  KeyField?: string;
  KeyboardNavigation?: boolean;
}

/** Common strict-PascalCase props accepted by all 13 display modality widgets. */
export interface CommonDisplayWidgetProps extends DisplayWidgetHostProps {
  Data: readonly DisplayRecord[];
  Schema?: IDatasetSchema | null;
  GetRecordKey?: (record: DisplayRecord, index: number) => string;
  SelectedKeys?: readonly string[];
  AriaLabel?: string;
  AriaLabelledBy?: string;
  Summary?: string;
  HideTableToggle?: boolean;
  /** Set to `false` to hide the built-in user-facing Export menu control. Defaults to `true`. */
  ShowExport?: boolean;
  /** Optional explicit title used for downloaded export filenames (defaults to Schema.DisplayName or AriaLabel). */
  ExportTitle?: string;
  Loading?: boolean;
  ErrorMessage?: string | null;
  ClassName?: string;
  Style?: CSSProperties;
  Id?: string;
  TestId?: string;
  ReadOnly?: boolean;
  EmptyLabel?: string;
  RenderEmpty?: () => ReactNode;
  RenderTooltip?: (context: DisplayTooltipContext) => ReactNode;
  OnBeforeSelectionChange?: (args: BeforeSelectionChangeEventArgs) => void;
  OnAfterSelectionChange?: (args: AfterSelectionChangeEventArgs) => void;
  OnBeforeExport?: (args: BeforeExportEventArgs) => void;
  OnAfterExport?: (args: AfterExportEventArgs) => void;
  OnStateChange?: (args: DisplayStateChangeEventArgs) => void;
  OnAnnouncement?: (message: string) => void;
}

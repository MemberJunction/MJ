/**
 * Thin Angular-layer facade delegating MJ Sheets context-menu construction to
 * `@memberjunction/artifacts-core` (L0).
 */

import {
  BuildSheetsContextMenu as CoreBuildSheetsContextMenu,
  SHEETS_FILL_COLOR_SWATCHES as CoreSheetsFillColorSwatches,
  SHEETS_TEXT_COLOR_SWATCHES as CoreSheetsTextColorSwatches,
  type SheetsCellContextTarget as CoreSheetsCellContextTarget,
  type SheetsChartContextTarget as CoreSheetsChartContextTarget,
  type SheetsChartPlacement as CoreSheetsChartPlacement,
  type SheetsClearKind as CoreSheetsClearKind,
  type SheetsClipboardCellEntry as CoreSheetsClipboardCellEntry,
  type SheetsClipboardMode as CoreSheetsClipboardMode,
  type SheetsClipboardSnapshot as CoreSheetsClipboardSnapshot,
  type SheetsColorSwatchToken as CoreSheetsColorSwatchToken,
  type SheetsColumnHeaderContextTarget as CoreSheetsColumnHeaderContextTarget,
  type SheetsContextMenuCommand as CoreSheetsContextMenuCommand,
  type SheetsContextMenuSnapshot as CoreSheetsContextMenuSnapshot,
  type SheetsContextMenuTarget as CoreSheetsContextMenuTarget,
  type SheetsCopySpecialKind as CoreSheetsCopySpecialKind,
  type SheetsEmbeddedArtifactContextTarget as CoreSheetsEmbeddedArtifactContextTarget,
  type SheetsHorizontalAlign as CoreSheetsHorizontalAlign,
  type SheetsLiveTableContextTarget as CoreSheetsLiveTableContextTarget,
  type SheetsLiveTableMode as CoreSheetsLiveTableMode,
  type SheetsPasteKind as CoreSheetsPasteKind,
  type SheetsRowHeaderContextTarget as CoreSheetsRowHeaderContextTarget,
  type SheetsSwatchTarget as CoreSheetsSwatchTarget,
  type SheetsWorksheetTabContextTarget as CoreSheetsWorksheetTabContextTarget,
} from '@memberjunction/artifacts-core';

export type SheetsHorizontalAlign = CoreSheetsHorizontalAlign;
export type SheetsLiveTableMode = CoreSheetsLiveTableMode;
export type SheetsChartPlacement = CoreSheetsChartPlacement;
export type SheetsClipboardMode = CoreSheetsClipboardMode;
export type SheetsClipboardCellEntry = CoreSheetsClipboardCellEntry;
export type SheetsClipboardSnapshot = CoreSheetsClipboardSnapshot;
export type SheetsCopySpecialKind = CoreSheetsCopySpecialKind;
export type SheetsPasteKind = CoreSheetsPasteKind;
export type SheetsClearKind = CoreSheetsClearKind;
export type SheetsSwatchTarget = CoreSheetsSwatchTarget;
export type SheetsContextMenuCommand = CoreSheetsContextMenuCommand;
export type SheetsCellContextTarget = CoreSheetsCellContextTarget;
export type SheetsRowHeaderContextTarget = CoreSheetsRowHeaderContextTarget;
export type SheetsColumnHeaderContextTarget = CoreSheetsColumnHeaderContextTarget;
export type SheetsWorksheetTabContextTarget = CoreSheetsWorksheetTabContextTarget;
export type SheetsChartContextTarget = CoreSheetsChartContextTarget;
export type SheetsLiveTableContextTarget = CoreSheetsLiveTableContextTarget;
export type SheetsEmbeddedArtifactContextTarget = CoreSheetsEmbeddedArtifactContextTarget;
export type SheetsContextMenuTarget = CoreSheetsContextMenuTarget;
export type SheetsContextMenuSnapshot = CoreSheetsContextMenuSnapshot;
export type SheetsColorSwatchToken = CoreSheetsColorSwatchToken;
export const SHEETS_FILL_COLOR_SWATCHES = CoreSheetsFillColorSwatches;
export const SHEETS_TEXT_COLOR_SWATCHES = CoreSheetsTextColorSwatches;
export const BuildSheetsContextMenu = CoreBuildSheetsContextMenu;

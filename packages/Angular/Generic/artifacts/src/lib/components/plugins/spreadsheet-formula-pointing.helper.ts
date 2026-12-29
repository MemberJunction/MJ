/**
 * Thin Angular-layer facade delegating spreadsheet formula pointing, range reference
 * insertion, parenthesis auto-closing, and F4 absolute-lock cycling to
 * `@memberjunction/artifacts-core` (L0).
 */

import {
  AutoCloseFormulaParentheses as CoreAutoCloseFormulaParentheses,
  BuildPointedRangeHighlight as CoreBuildPointedRangeHighlight,
  CycleFormulaReferenceAbsoluteAtCaret as CoreCycleFormulaReferenceAbsoluteAtCaret,
  CycleSingleCellReferenceAbsolute as CoreCycleSingleCellReferenceAbsolute,
  FindFormulaReferenceTokenAtCaret as CoreFindFormulaReferenceTokenAtCaret,
  FormatNormalizedRangeReference as CoreFormatNormalizedRangeReference,
  FormatSheetPrefix as CoreFormatSheetPrefix,
  InsertOrReplaceFormulaReference as CoreInsertOrReplaceFormulaReference,
  IsFormulaPointingTriggerPosition as CoreIsFormulaPointingTriggerPosition,
  IsInsideDoubleQuotedString as CoreIsInsideDoubleQuotedString,
  type FormulaAbsoluteCycleResult as CoreFormulaAbsoluteCycleResult,
  type FormulaCellCoords as CoreFormulaCellCoords,
  type FormulaPointedRangeHighlight as CoreFormulaPointedRangeHighlight,
  type FormulaReferenceInsertionResult as CoreFormulaReferenceInsertionResult,
  type FormulaTextSpan as CoreFormulaTextSpan,
  type InsertFormulaReferenceParams as CoreInsertFormulaReferenceParams,
} from '@memberjunction/artifacts-core';

export type FormulaTextSpan = CoreFormulaTextSpan;
export type FormulaCellCoords = CoreFormulaCellCoords;
export type FormulaPointedRangeHighlight = CoreFormulaPointedRangeHighlight;
export type InsertFormulaReferenceParams = CoreInsertFormulaReferenceParams;
export type FormulaReferenceInsertionResult = CoreFormulaReferenceInsertionResult;
export type FormulaAbsoluteCycleResult = CoreFormulaAbsoluteCycleResult;

export const FormatSheetPrefix = CoreFormatSheetPrefix;
export const FormatNormalizedRangeReference = CoreFormatNormalizedRangeReference;
export const BuildPointedRangeHighlight = CoreBuildPointedRangeHighlight;
export const IsInsideDoubleQuotedString = CoreIsInsideDoubleQuotedString;
export const IsFormulaPointingTriggerPosition = CoreIsFormulaPointingTriggerPosition;
export const InsertOrReplaceFormulaReference = CoreInsertOrReplaceFormulaReference;
export const AutoCloseFormulaParentheses = CoreAutoCloseFormulaParentheses;
export const CycleSingleCellReferenceAbsolute = CoreCycleSingleCellReferenceAbsolute;
export const FindFormulaReferenceTokenAtCaret = CoreFindFormulaReferenceTokenAtCaret;
export const CycleFormulaReferenceAbsoluteAtCaret = CoreCycleFormulaReferenceAbsoluteAtCaret;

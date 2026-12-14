import { ColumnLetterToIndex, FormatCellAddress } from '@memberjunction/core-entities';

/**
 * Character span within a formula string (`[Start, End)`).
 */
export interface FormulaTextSpan {
  readonly Start: number;
  readonly End: number;
}

/**
 * 1-based worksheet grid coordinates for a cell.
 */
export interface FormulaCellCoords {
  readonly Row: number;
  readonly Col: number;
}

/**
 * Normalized rectangular range highlighted on a worksheet while pointing a formula reference.
 */
export interface FormulaPointedRangeHighlight {
  readonly SheetID: string;
  readonly MinRow: number;
  readonly MaxRow: number;
  readonly MinCol: number;
  readonly MaxCol: number;
}

/**
 * Parameters for inserting or replacing a cell/range reference in a formula draft.
 */
export interface InsertFormulaReferenceParams {
  readonly Formula: string;
  readonly SelectionStart: number;
  readonly SelectionEnd: number;
  readonly ActivePickedSpan: FormulaTextSpan | null;
  readonly Anchor: FormulaCellCoords;
  readonly Target: FormulaCellCoords;
  readonly CrossSheetName?: string | null;
}

/**
 * Result of inserting or replacing a pointed cell/range reference in a formula draft.
 */
export interface FormulaReferenceInsertionResult {
  readonly Formula: string;
  readonly TokenSpan: FormulaTextSpan;
  readonly CaretPosition: number;
  readonly ReferenceText: string;
}

/**
 * Result of cycling `$` absolute/relative locks on a formula cell or range reference via `F4`.
 */
export interface FormulaAbsoluteCycleResult {
  readonly Formula: string;
  readonly TokenSpan: FormulaTextSpan;
  readonly CaretPosition: number;
  readonly Changed: boolean;
}

const EXCEL_MAX_COLUMN_INDEX = 16384; // Excel OOXML column limit (XFD = 16,384)
const EXCEL_MAX_ROW_INDEX = 1048576; // Excel OOXML row limit (1,048,576)

const SIMPLE_SHEET_NAME_REGEX = /^[A-Za-z_][A-Za-z0-9_.]*$/;
const A1_LIKE_NAME_REGEX = /^[A-Za-z]{1,3}[1-9][0-9]*$/i;
const R1C1_LIKE_NAME_REGEX = /^R[0-9]*C[0-9]*$/i;
const SINGLE_CELL_REF_REGEX = /^(\$?)([A-Za-z]{1,3})(\$?)([1-9][0-9]*)$/;
const POINTING_DELIMITER_REGEX = /^[=(,+\-*/^&<>;\s]$/;
const FORMULA_REF_TOKEN_REGEX =
  /(?:(?:'(?:''|[^'])*'|[A-Za-z_][A-Za-z0-9_.]*)!)?(\$?[A-Za-z]{1,3}\$?[1-9][0-9]*)(?::(\$?[A-Za-z]{1,3}\$?[1-9][0-9]*))?/g;
const PRECEDING_IDENTIFIER_CHAR_REGEX = /[A-Za-z0-9_.$!]/;
const FOLLOWING_IDENTIFIER_CHAR_REGEX = /[A-Za-z0-9_.(]/;

/**
 * Formats a worksheet name into an Excel cross-sheet reference prefix ending in `!`.
 * Simple identifiers (e.g. `Data`) stay unquoted (`Data!`); names with spaces, special
 * characters, single quotes, or A1/R1C1-like names are single-quoted with doubled quotes
 * (e.g. `'Sheet 2'!`, `'O''Brien'!`).
 */
export function FormatSheetPrefix(sheetName: string): string {
  const needsQuotes =
    !SIMPLE_SHEET_NAME_REGEX.test(sheetName) ||
    A1_LIKE_NAME_REGEX.test(sheetName) ||
    R1C1_LIKE_NAME_REGEX.test(sheetName) ||
    sheetName.toUpperCase() === 'TRUE' ||
    sheetName.toUpperCase() === 'FALSE';

  if (!needsQuotes) {
    return `${sheetName}!`;
  }
  const escaped = sheetName.replace(/'/g, "''");
  return `'${escaped}'!`;
}

/**
 * Normalizes an anchor and target cell into a canonical A1 cell or `TopLeft:BottomRight` range
 * reference, optionally prefixed with a cross-sheet worksheet name.
 */
export function FormatNormalizedRangeReference(
  anchor: FormulaCellCoords,
  target: FormulaCellCoords,
  crossSheetName?: string | null,
): string {
  const minRow = Math.min(anchor.Row, target.Row);
  const maxRow = Math.max(anchor.Row, target.Row);
  const minCol = Math.min(anchor.Col, target.Col);
  const maxCol = Math.max(anchor.Col, target.Col);

  const startAddr = FormatCellAddress(minRow, minCol);
  const endAddr = FormatCellAddress(maxRow, maxCol);
  const rangeAddr = startAddr === endAddr ? startAddr : `${startAddr}:${endAddr}`;
  const prefix = crossSheetName ? FormatSheetPrefix(crossSheetName) : '';
  return `${prefix}${rangeAddr}`;
}

/**
 * Computes the normalized highlight bounds for a drag between `anchor` and `target` on `sheetID`.
 */
export function BuildPointedRangeHighlight(
  sheetID: string,
  anchor: FormulaCellCoords,
  target: FormulaCellCoords,
): FormulaPointedRangeHighlight {
  return {
    SheetID: sheetID,
    MinRow: Math.min(anchor.Row, target.Row),
    MaxRow: Math.max(anchor.Row, target.Row),
    MinCol: Math.min(anchor.Col, target.Col),
    MaxCol: Math.max(anchor.Col, target.Col),
  };
}

/**
 * Returns `true` when `index` falls strictly inside a double-quoted Excel string literal.
 */
export function IsInsideDoubleQuotedString(formula: string, index: number): boolean {
  const limit = Math.max(0, Math.min(index, formula.length));
  let inDoubleQuote = false;
  for (let i = 0; i < limit; i++) {
    if (formula[i] === '"') {
      if (inDoubleQuote && i + 1 < limit && formula[i + 1] === '"') {
        i++;
      } else {
        inDoubleQuote = !inDoubleQuote;
      }
    }
  }
  return inDoubleQuote;
}

/**
 * Returns `true` when the formula draft and caret/selection position are ready for Excel-style
 * cell/range click-or-drag pointing:
 * - Draft starts with `=` (ignoring leading whitespace) and caret is after `=`,
 * - Caret is outside double-quoted string literals, AND
 * - Either (a) `selectionStart` sits immediately after an operator/delimiter (`=`, `(`, `,`, `+`,
 *   `-`, `*`, `/`, `^`, `&`, `<`, `>`, `;`, whitespace), OR (b) the caret/selection is inside or at
 *   the end of the currently active picked cell/range token span.
 */
export function IsFormulaPointingTriggerPosition(
  formula: string,
  selectionStart: number,
  selectionEnd: number,
  activePickedSpan?: FormulaTextSpan | null,
): boolean {
  const eqIndex = formula.indexOf('=');
  if (eqIndex < 0 || formula.slice(0, eqIndex).trim().length > 0) {
    return false;
  }

  const clampedStart = Math.max(0, Math.min(selectionStart, formula.length));
  const clampedEnd = Math.max(clampedStart, Math.min(selectionEnd, formula.length));
  if (clampedStart <= eqIndex) {
    return false;
  }
  if (IsInsideDoubleQuotedString(formula, clampedStart)) {
    return false;
  }

  if (isSelectionWithinActivePickedSpan(formula, clampedStart, clampedEnd, activePickedSpan)) {
    return true;
  }

  const prevChar = formula[clampedStart - 1];
  return prevChar !== undefined && POINTING_DELIMITER_REGEX.test(prevChar);
}

/**
 * Inserts a new normalized cell/range reference at the caret/selection, or replaces the active
 * picked reference span when dragging or re-clicking to adjust a reference.
 */
export function InsertOrReplaceFormulaReference(
  params: InsertFormulaReferenceParams,
): FormulaReferenceInsertionResult {
  const referenceText = FormatNormalizedRangeReference(
    params.Anchor,
    params.Target,
    params.CrossSheetName,
  );
  const clampedStart = Math.max(0, Math.min(params.SelectionStart, params.Formula.length));
  const clampedEnd = Math.max(clampedStart, Math.min(params.SelectionEnd, params.Formula.length));

  const useActiveSpan = isSelectionWithinActivePickedSpan(
    params.Formula,
    clampedStart,
    clampedEnd,
    params.ActivePickedSpan,
  );
  const replaceStart = useActiveSpan && params.ActivePickedSpan ? params.ActivePickedSpan.Start : clampedStart;
  const replaceEnd = useActiveSpan && params.ActivePickedSpan ? params.ActivePickedSpan.End : clampedEnd;

  const nextFormula =
    params.Formula.slice(0, replaceStart) + referenceText + params.Formula.slice(replaceEnd);
  const newEnd = replaceStart + referenceText.length;

  return {
    Formula: nextFormula,
    TokenSpan: { Start: replaceStart, End: newEnd },
    CaretPosition: newEnd,
    ReferenceText: referenceText,
  };
}

/**
 * Appends missing trailing `)` characters to balance unmatched opening `(` in a formula draft
 * (ignoring parentheses inside double-quoted strings and single-quoted sheet names).
 * Non-formula text is returned unchanged.
 */
export function AutoCloseFormulaParentheses(formula: string): string {
  if (!formula.trimStart().startsWith('=')) {
    return formula;
  }

  let openDepth = 0;
  let inDoubleQuote = false;
  let inSingleQuote = false;

  for (let i = 0; i < formula.length; i++) {
    const ch = formula[i];
    if (inDoubleQuote) {
      if (ch === '"') {
        if (formula[i + 1] === '"') {
          i++;
        } else {
          inDoubleQuote = false;
        }
      }
      continue;
    }
    if (inSingleQuote) {
      if (ch === "'") {
        if (formula[i + 1] === "'") {
          i++;
        } else {
          inSingleQuote = false;
        }
      }
      continue;
    }

    if (ch === '"') {
      inDoubleQuote = true;
    } else if (ch === "'") {
      inSingleQuote = true;
    } else if (ch === '(') {
      openDepth++;
    } else if (ch === ')' && openDepth > 0) {
      openDepth--;
    }
  }

  if (openDepth <= 0) {
    return formula;
  }
  return `${formula.trimEnd()}${')'.repeat(openDepth)}`;
}

/**
 * Cycles a single A1 cell reference through Excel's `F4` absolute/relative lock sequence:
 * `A1` -> `$A$1` -> `A$1` -> `$A1` -> `A1`.
 */
export function CycleSingleCellReferenceAbsolute(cellRef: string): string {
  const match = SINGLE_CELL_REF_REGEX.exec(cellRef);
  if (!match) {
    return cellRef;
  }
  const [, absCol, col, absRow, row] = match;
  if (!absCol && !absRow) {
    return `$${col}$${row}`;
  }
  if (absCol && absRow) {
    return `${col}$${row}`;
  }
  if (!absCol && absRow) {
    return `$${col}${row}`;
  }
  return `${col}${row}`;
}

/**
 * Finds the cell or range reference token (with optional sheet prefix) in `formula` that contains
 * or touches `caretIndex`, skipping double-quoted string literals.
 */
export function FindFormulaReferenceTokenAtCaret(
  formula: string,
  caretIndex: number,
): FormulaTextSpan | null {
  if (!formula.trimStart().startsWith('=')) {
    return null;
  }
  const clampedCaret = Math.max(0, Math.min(caretIndex, formula.length));
  if (IsInsideDoubleQuotedString(formula, clampedCaret)) {
    return null;
  }

  const masked = maskDoubleQuotedStrings(formula);
  FORMULA_REF_TOKEN_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null = FORMULA_REF_TOKEN_REGEX.exec(masked);
  while (match !== null) {
    const start = match.index;
    const fullText = match[0];
    const end = start + fullText.length;

    if (
      start <= clampedCaret &&
      clampedCaret <= end &&
      isValidFormulaReferenceMatch(masked, start, end, fullText, match[1], match[2])
    ) {
      return { Start: start, End: end };
    }
    match = FORMULA_REF_TOKEN_REGEX.exec(masked);
  }
  return null;
}

/**
 * Cycles `$` relative/absolute locks (`A1` -> `$A$1` -> `A$1` -> `$A1` -> `A1`) on the cell or
 * range reference token touching `caretIndex` inside `formula`, preserving any sheet prefix.
 */
export function CycleFormulaReferenceAbsoluteAtCaret(
  formula: string,
  caretIndex: number,
): FormulaAbsoluteCycleResult {
  const token = FindFormulaReferenceTokenAtCaret(formula, caretIndex);
  if (!token) {
    const clamped = Math.max(0, Math.min(caretIndex, formula.length));
    return {
      Formula: formula,
      TokenSpan: { Start: clamped, End: clamped },
      CaretPosition: clamped,
      Changed: false,
    };
  }

  const tokenText = formula.slice(token.Start, token.End);
  const bangIdx = tokenText.lastIndexOf('!');
  const sheetPrefix = bangIdx >= 0 ? tokenText.slice(0, bangIdx + 1) : '';
  const refBody = bangIdx >= 0 ? tokenText.slice(bangIdx + 1) : tokenText;
  const cycledBody = refBody
    .split(':')
    .map((part) => CycleSingleCellReferenceAbsolute(part))
    .join(':');
  const replacement = `${sheetPrefix}${cycledBody}`;
  const nextFormula =
    formula.slice(0, token.Start) + replacement + formula.slice(token.End);
  const newEnd = token.Start + replacement.length;

  return {
    Formula: nextFormula,
    TokenSpan: { Start: token.Start, End: newEnd },
    CaretPosition: newEnd,
    Changed: replacement !== tokenText,
  };
}

function isSelectionWithinActivePickedSpan(
  formula: string,
  selectionStart: number,
  selectionEnd: number,
  activePickedSpan?: FormulaTextSpan | null,
): boolean {
  if (!activePickedSpan) {
    return false;
  }
  if (activePickedSpan.Start < 0 || activePickedSpan.End > formula.length || activePickedSpan.Start > activePickedSpan.End) {
    return false;
  }
  return selectionStart >= activePickedSpan.Start && selectionEnd <= activePickedSpan.End;
}

function maskDoubleQuotedStrings(formula: string): string {
  const chars = formula.split('');
  let inDoubleQuote = false;
  for (let i = 0; i < chars.length; i++) {
    if (chars[i] === '"') {
      if (inDoubleQuote && chars[i + 1] === '"') {
        chars[i] = ' ';
        chars[i + 1] = ' ';
        i++;
      } else {
        inDoubleQuote = !inDoubleQuote;
        chars[i] = ' ';
      }
    } else if (inDoubleQuote) {
      chars[i] = ' ';
    }
  }
  return chars.join('');
}

function isValidFormulaReferenceMatch(
  maskedFormula: string,
  start: number,
  end: number,
  fullText: string,
  firstCellRef: string,
  secondCellRef: string | undefined,
): boolean {
  const hasSheetPrefix = fullText.includes('!');
  if (!hasSheetPrefix && start > 0 && PRECEDING_IDENTIFIER_CHAR_REGEX.test(maskedFormula[start - 1])) {
    return false;
  }
  if (end < maskedFormula.length && FOLLOWING_IDENTIFIER_CHAR_REGEX.test(maskedFormula[end])) {
    return false;
  }
  if (!isWithinExcelBounds(firstCellRef)) {
    return false;
  }
  if (secondCellRef && !isWithinExcelBounds(secondCellRef)) {
    return false;
  }
  return true;
}

function isWithinExcelBounds(cellRef: string): boolean {
  const match = SINGLE_CELL_REF_REGEX.exec(cellRef);
  if (!match) {
    return false;
  }
  const colIndex = ColumnLetterToIndex(match[2]);
  const rowIndex = Number.parseInt(match[4], 10);
  return (
    colIndex >= 1 &&
    colIndex <= EXCEL_MAX_COLUMN_INDEX &&
    rowIndex >= 1 &&
    rowIndex <= EXCEL_MAX_ROW_INDEX
  );
}

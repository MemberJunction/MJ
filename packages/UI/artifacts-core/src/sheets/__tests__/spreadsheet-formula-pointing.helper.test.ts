import { describe, it, expect } from 'vitest';
import {
  AutoCloseFormulaParentheses,
  BuildPointedRangeHighlight,
  CycleFormulaReferenceAbsoluteAtCaret,
  CycleSingleCellReferenceAbsolute,
  FindFormulaReferenceTokenAtCaret,
  FormatNormalizedRangeReference,
  FormatSheetPrefix,
  InsertOrReplaceFormulaReference,
  IsFormulaPointingTriggerPosition,
  IsInsideDoubleQuotedString,
} from '../spreadsheet-formula-pointing.helper.js';

describe('spreadsheet-formula-pointing.helper', () => {
  describe('FormatSheetPrefix', () => {
    it('keeps simple identifier sheet names unquoted', () => {
      expect(FormatSheetPrefix('Data')).toBe('Data!');
      expect(FormatSheetPrefix('Sheet2')).toBe('Sheet2!');
      expect(FormatSheetPrefix('FY_2026.Rev')).toBe('FY_2026.Rev!');
    });

    it('single-quotes sheet names with spaces, punctuation, apostrophes, or A1/R1C1/boolean collisions', () => {
      expect(FormatSheetPrefix('Sheet 2')).toBe("'Sheet 2'!");
      expect(FormatSheetPrefix("O'Brien's P&L")).toBe("'O''Brien''s P&L'!");
      expect(FormatSheetPrefix('Q1')).toBe("'Q1'!");
      expect(FormatSheetPrefix('A1')).toBe("'A1'!");
      expect(FormatSheetPrefix('R1C1')).toBe("'R1C1'!");
      expect(FormatSheetPrefix('TRUE')).toBe("'TRUE'!");
      expect(FormatSheetPrefix('2026Plan')).toBe("'2026Plan'!");
    });
  });

  describe('FormatNormalizedRangeReference', () => {
    it('formats single cells and normalizes drags in all four directions', () => {
      expect(FormatNormalizedRangeReference({ Row: 2, Col: 2 }, { Row: 2, Col: 2 })).toBe('B2');
      expect(FormatNormalizedRangeReference({ Row: 2, Col: 2 }, { Row: 4, Col: 4 })).toBe('B2:D4');
      expect(FormatNormalizedRangeReference({ Row: 4, Col: 4 }, { Row: 2, Col: 2 })).toBe('B2:D4');
      expect(FormatNormalizedRangeReference({ Row: 5, Col: 2 }, { Row: 2, Col: 6 })).toBe('B2:F5');
      expect(FormatNormalizedRangeReference({ Row: 2, Col: 6 }, { Row: 5, Col: 2 })).toBe('B2:F5');
    });

    it('prepends cross-sheet prefix when target sheet differs from origin sheet', () => {
      expect(FormatNormalizedRangeReference({ Row: 1, Col: 1 }, { Row: 1, Col: 1 }, 'Sheet 2')).toBe("'Sheet 2'!A1");
      expect(FormatNormalizedRangeReference({ Row: 2, Col: 2 }, { Row: 1, Col: 1 }, 'Sheet 2')).toBe(
        "'Sheet 2'!A1:B2",
      );
      expect(FormatNormalizedRangeReference({ Row: 3, Col: 3 }, { Row: 5, Col: 5 }, 'Summary')).toBe('Summary!C3:E5');
    });
  });

  describe('BuildPointedRangeHighlight', () => {
    it('normalizes inverted drag bounds onto the specified sheet', () => {
      expect(BuildPointedRangeHighlight('sheet-2', { Row: 6, Col: 4 }, { Row: 2, Col: 2 })).toEqual({
        SheetID: 'sheet-2',
        MinRow: 2,
        MaxRow: 6,
        MinCol: 2,
        MaxCol: 4,
      });
    });
  });

  describe('IsInsideDoubleQuotedString', () => {
    it('tracks open, escaped, and closed double-quoted strings accurately', () => {
      expect(IsInsideDoubleQuotedString('=CONCAT("hello ", A1)', 12)).toBe(true);
      expect(IsInsideDoubleQuotedString('=CONCAT("hello ", A1)', 18)).toBe(false);
      expect(IsInsideDoubleQuotedString('="a""b"+A1', 5)).toBe(true);
      expect(IsInsideDoubleQuotedString('="a""b"+A1', 8)).toBe(false);
    });
  });

  describe('IsFormulaPointingTriggerPosition', () => {
    it('returns true immediately after supported formula operators and delimiters', () => {
      const delimiters = ['=', '(', ',', '+', '-', '*', '/', '^', '&', '<', '>', ';', ' '];
      for (const delim of delimiters) {
        const draft = delim === '=' ? '=' : `=A1${delim}`;
        expect(IsFormulaPointingTriggerPosition(draft, draft.length, draft.length, null)).toBe(true);
      }
    });

    it('returns false for non-formulas, before =, after closing ), or inside string literals', () => {
      expect(IsFormulaPointingTriggerPosition('SUM(', 4, 4, null)).toBe(false);
      expect(IsFormulaPointingTriggerPosition('=SUM(B2:D4)', 0, 0, null)).toBe(false);
      expect(IsFormulaPointingTriggerPosition('=SUM(B2:D4)', 11, 11, null)).toBe(false);
      expect(IsFormulaPointingTriggerPosition('=CONCAT("hi ', 12, 12, null)).toBe(false);
    });

    it('returns true when caret is inside or at end of activePickedSpan, and false once past it', () => {
      const span = { Start: 5, End: 10 };
      expect(IsFormulaPointingTriggerPosition('=SUM(B2:D4', 10, 10, span)).toBe(true);
      expect(IsFormulaPointingTriggerPosition('=SUM(B2:D4', 7, 7, span)).toBe(true);
      expect(IsFormulaPointingTriggerPosition('=SUM(B2:D4)', 11, 11, span)).toBe(false);
    });
  });

  describe('InsertOrReplaceFormulaReference', () => {
    it('inserts after delimiter, updates live during drag, and replaces without duplicating on re-click', () => {
      const first = InsertOrReplaceFormulaReference({
        Formula: '=SUM(',
        SelectionStart: 5,
        SelectionEnd: 5,
        ActivePickedSpan: null,
        Anchor: { Row: 2, Col: 2 },
        Target: { Row: 2, Col: 2 },
      });
      expect(first.Formula).toBe('=SUM(B2');
      expect(first.TokenSpan).toEqual({ Start: 5, End: 7 });
      expect(first.CaretPosition).toBe(7);

      const dragged = InsertOrReplaceFormulaReference({
        Formula: first.Formula,
        SelectionStart: first.CaretPosition,
        SelectionEnd: first.CaretPosition,
        ActivePickedSpan: first.TokenSpan,
        Anchor: { Row: 2, Col: 2 },
        Target: { Row: 4, Col: 4 },
      });
      expect(dragged.Formula).toBe('=SUM(B2:D4');
      expect(dragged.TokenSpan).toEqual({ Start: 5, End: 10 });
      expect(dragged.CaretPosition).toBe(10);

      const reclicked = InsertOrReplaceFormulaReference({
        Formula: dragged.Formula,
        SelectionStart: dragged.CaretPosition,
        SelectionEnd: dragged.CaretPosition,
        ActivePickedSpan: dragged.TokenSpan,
        Anchor: { Row: 5, Col: 5 },
        Target: { Row: 5, Col: 5 },
      });
      expect(reclicked.Formula).toBe('=SUM(E5');
      expect(reclicked.TokenSpan).toEqual({ Start: 5, End: 7 });
    });

    it('supports multi-argument formulas, mid-formula insertion, and cross-sheet ranges', () => {
      const secondArg = InsertOrReplaceFormulaReference({
        Formula: '=SUM(A1:A3, ',
        SelectionStart: 12,
        SelectionEnd: 12,
        ActivePickedSpan: null,
        Anchor: { Row: 1, Col: 3 },
        Target: { Row: 3, Col: 3 },
      });
      expect(secondArg.Formula).toBe('=SUM(A1:A3, C1:C3');
      expect(secondArg.CaretPosition).toBe(17);

      const midInsert = InsertOrReplaceFormulaReference({
        Formula: '=SUM()+10',
        SelectionStart: 5,
        SelectionEnd: 5,
        ActivePickedSpan: null,
        Anchor: { Row: 2, Col: 2 },
        Target: { Row: 4, Col: 2 },
      });
      expect(midInsert.Formula).toBe('=SUM(B2:B4)+10');
      expect(midInsert.CaretPosition).toBe(10);

      const crossSheet = InsertOrReplaceFormulaReference({
        Formula: '=SUM(',
        SelectionStart: 5,
        SelectionEnd: 5,
        ActivePickedSpan: null,
        Anchor: { Row: 2, Col: 2 },
        Target: { Row: 1, Col: 1 },
        CrossSheetName: 'Sheet 2',
      });
      expect(crossSheet.Formula).toBe("=SUM('Sheet 2'!A1:B2");
      expect(crossSheet.TokenSpan).toEqual({ Start: 5, End: 20 });
    });
  });

  describe('AutoCloseFormulaParentheses', () => {
    it('auto-closes one or more missing trailing closing parentheses in formulas', () => {
      expect(AutoCloseFormulaParentheses('=SUM(B2:B10')).toBe('=SUM(B2:B10)');
      expect(AutoCloseFormulaParentheses('=ROUND(SUM(A1:A5), 2')).toBe('=ROUND(SUM(A1:A5), 2)');
      expect(AutoCloseFormulaParentheses('=ROUND(SUM(A1:A5')).toBe('=ROUND(SUM(A1:A5))');
      expect(AutoCloseFormulaParentheses('=SUM(B2:B10)')).toBe('=SUM(B2:B10)');
    });

    it('ignores parentheses inside quoted strings, sheet names, and non-formula text', () => {
      expect(AutoCloseFormulaParentheses('=CONCAT("hello (", A1')).toBe('=CONCAT("hello (", A1)');
      expect(AutoCloseFormulaParentheses('="((("')).toBe('="((("');
      expect(AutoCloseFormulaParentheses("='Sheet (2)'!A1")).toBe("='Sheet (2)'!A1");
      expect(AutoCloseFormulaParentheses('Plain text (unclosed')).toBe('Plain text (unclosed');
    });
  });

  describe('F4 absolute/relative reference cycling', () => {
    it('cycles a single cell through A1 -> $A$1 -> A$1 -> $A1 -> A1', () => {
      expect(CycleSingleCellReferenceAbsolute('A1')).toBe('$A$1');
      expect(CycleSingleCellReferenceAbsolute('$A$1')).toBe('A$1');
      expect(CycleSingleCellReferenceAbsolute('A$1')).toBe('$A1');
      expect(CycleSingleCellReferenceAbsolute('$A1')).toBe('A1');
    });

    it('cycles single cells, ranges, and cross-sheet references at caret in full formulas', () => {
      const r1 = CycleFormulaReferenceAbsoluteAtCaret('=SUM(B2:D4)', 10);
      expect(r1.Changed).toBe(true);
      expect(r1.Formula).toBe('=SUM($B$2:$D$4)');
      expect(r1.CaretPosition).toBe(14);

      const r2 = CycleFormulaReferenceAbsoluteAtCaret(r1.Formula, r1.CaretPosition);
      expect(r2.Formula).toBe('=SUM(B$2:D$4)');

      const r3 = CycleFormulaReferenceAbsoluteAtCaret(r2.Formula, r2.CaretPosition);
      expect(r3.Formula).toBe('=SUM($B2:$D4)');

      const r4 = CycleFormulaReferenceAbsoluteAtCaret(r3.Formula, r3.CaretPosition);
      expect(r4.Formula).toBe('=SUM(B2:D4)');

      const cross1 = CycleFormulaReferenceAbsoluteAtCaret("=SUM('Sheet 2'!A1:B2", 20);
      expect(cross1.Formula).toBe("=SUM('Sheet 2'!$A$1:$B$2");
      const cross2 = CycleFormulaReferenceAbsoluteAtCaret(cross1.Formula, cross1.CaretPosition);
      expect(cross2.Formula).toBe("=SUM('Sheet 2'!A$1:B$2");
    });

    it('only cycles the token touching the caret and ignores function names or strings', () => {
      const onlyFirst = CycleFormulaReferenceAbsoluteAtCaret('=A1+B2', 3);
      expect(onlyFirst.Formula).toBe('=$A$1+B2');

      const onlySecond = CycleFormulaReferenceAbsoluteAtCaret('=A1+B2', 6);
      expect(onlySecond.Formula).toBe('=A1+$B$2');

      expect(FindFormulaReferenceTokenAtCaret('=LOG10(A1)', 5)).toBeNull();
      expect(CycleFormulaReferenceAbsoluteAtCaret('=LOG10(A1)', 5).Changed).toBe(false);
      expect(CycleFormulaReferenceAbsoluteAtCaret('="A1"+B2', 3).Changed).toBe(false);
      expect(CycleFormulaReferenceAbsoluteAtCaret('=SUM(A1)', 8).Changed).toBe(false);
    });
  });
});

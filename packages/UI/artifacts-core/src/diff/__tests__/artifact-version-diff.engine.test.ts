import { describe, expect, it } from 'vitest';
import {
  ComputeArtifactVersionDiff,
  GetDefaultArtifactVersionDiffEngine,
} from '../artifact-version-diff.engine.js';
import { GetDefaultSpreadsheetEngine, type WorkbookSpec } from '../../sheets/spreadsheet-engine.js';
import { GetDefaultSlideDeckEngine } from '../../slides/slide-deck-engine.js';

describe('ArtifactVersionDiffEngine (L0 pure)', () => {
  const engine = GetDefaultArtifactVersionDiffEngine();

  it('regression: detects a RawValue cell edit (100 -> 999999) on a real SpreadsheetEngine workbook', () => {
    const sheetEngine = GetDefaultSpreadsheetEngine();
    const baseWb: WorkbookSpec = sheetEngine.CreateEmptyWorkbook('Revenue Forecast');
    const baseSheet = baseWb.Worksheets[0];
    baseSheet.Cells['A1'] = { RawValue: 'Revenue' };
    baseSheet.Cells['B1'] = { RawValue: 100 };
    baseSheet.Cells['B2'] = { RawValue: null, Formula: '=B1*2' };
    sheetEngine.EvaluateWorkbook(baseWb);

    const targetWb: WorkbookSpec = sheetEngine.ParseWorkbook(JSON.stringify(baseWb));
    targetWb.Worksheets[0].Cells['B1'] = { RawValue: 999999 };
    sheetEngine.EvaluateWorkbook(targetWb);

    const diff = engine.ComputeSpreadsheetVisualDiff(
      JSON.stringify(baseWb),
      JSON.stringify(targetWb),
    );

    expect(diff.ModifiedSheets).toBe(1);
    expect(diff.TotalValueEdits).toBeGreaterThanOrEqual(2);
    const sheetDiff = diff.Sheets[0];
    const b1Entry = sheetDiff.ChangedEntries.find((e) => e.Address === 'B1');
    expect(b1Entry).toBeDefined();
    expect(b1Entry?.Status).toBe('modified');
    expect(b1Entry?.ValueChanged).toBe(true);
    expect(b1Entry?.OldDisplay).toBe('100');
    expect(b1Entry?.NewDisplay).toBe('999999');

    // Dependent formula cell B2 should also reflect recalculated value change (200 -> 1999998)
    const b2Entry = sheetDiff.ChangedEntries.find((e) => e.Address === 'B2');
    expect(b2Entry).toBeDefined();
    expect(b2Entry?.OldDisplay).toBe('200');
    expect(b2Entry?.NewDisplay).toBe('1999998');

    // Also verify ComputeArtifactVersionDiff dispatcher routes to spreadsheet diff
    const dispatched = ComputeArtifactVersionDiff(
      'spreadsheet',
      JSON.stringify(baseWb),
      JSON.stringify(targetWb),
    );
    expect(dispatched.Kind).toBe('spreadsheet');
    if (dispatched.Kind === 'spreadsheet') {
      expect(dispatched.Result.Sheets[0].ChangedEntries.some((e) => e.Address === 'B1')).toBe(true);
    }
  });

  it('computes visual diffs for MJ Docs markdown and :::mj-block directives', () => {
    const baseMd = [
      '# Quarterly Plan',
      '',
      'Revenue target is $1M.',
      '',
      ':::mj-block',
      JSON.stringify({ BlockID: 'blk-1', Kind: 'EntityView', Mode: 'Live', EntityName: 'Accounts', MaxRows: 25 }),
      ':::',
    ].join('\n');

    const targetMd = [
      '# Quarterly Plan',
      '',
      'Revenue target is $2M for Q4.',
      '',
      ':::mj-block',
      JSON.stringify({ BlockID: 'blk-1', Kind: 'EntityView', Mode: 'Frozen', EntityName: 'Accounts', MaxRows: 50 }),
      ':::',
    ].join('\n');

    const diff = engine.ComputeDocsVisualDiff(baseMd, targetMd);
    expect(diff.ModifiedBlocks).toBe(2);
    expect(diff.AddedWords).toBeGreaterThan(0);
    const liveBlockDiff = diff.Blocks.find((b) => b.Category === 'live-block');
    expect(liveBlockDiff?.BlockSpecDeltas.some((d) => d.Label === 'Mode' && d.NewValue === 'Frozen')).toBe(true);
  });

  it('computes visual diffs for real SlideDeckEngine presentations', () => {
    const deckEngine = GetDefaultSlideDeckEngine();
    const baseDeck = deckEngine.CreateDefaultDeck('Q1 Review');
    const targetDeck = deckEngine.ParseDeckSpec(JSON.stringify(baseDeck), 'Q1 Review');
    targetDeck.Title = 'Q2 Review';
    targetDeck.Slides[0].Title = 'Updated Opening Slide';

    const diff = engine.ComputeSlidesVisualDiff(JSON.stringify(baseDeck), JSON.stringify(targetDeck));
    expect(diff.ModifiedSlides).toBe(1);
    expect(diff.DeckDeltas.some((d) => d.Label === 'Deck Title' && d.NewValue === 'Q2 Review')).toBe(true);
  });

  it('computes structural JSON, ComponentSpec, and Query data diffs', () => {
    const jsonDiff = engine.ComputeStructuralJsonDiff(
      JSON.stringify({ a: 1, nested: { b: 'old' } }),
      JSON.stringify({ a: 1, nested: { b: 'new', c: true } }),
    );
    expect(jsonDiff.IsValidJson).toBe(true);
    expect(jsonDiff.ModifiedCount).toBe(1);
    expect(jsonDiff.AddedCount).toBe(1);

    const compDiff = engine.ComputeComponentSpecDiff(
      JSON.stringify({ name: 'MetricCard', code: 'export const A = 1;' }),
      JSON.stringify({ name: 'MetricCard', code: 'export const A = 2;' }),
    );
    expect(compDiff.IsValidSpec).toBe(true);
    expect(compDiff.CodeUnits[0].Status).toBe('modified');

    const queryDiff = engine.ComputeQueryDataDiff(
      JSON.stringify({ title: 'Sales', metadata: { sql: 'SELECT Id FROM Sales' }, columns: [{ field: 'Id' }], rows: [{ Id: 1 }] }),
      JSON.stringify({ title: 'Sales', metadata: { sql: 'SELECT Id, Amount FROM Sales' }, columns: [{ field: 'Id' }, { field: 'Amount' }], rows: [{ Id: 1, Amount: 50 }] }),
    );
    expect(queryDiff.SqlChanged).toBe(true);
    expect(queryDiff.AddedColumnsCount).toBe(1);
  });
});

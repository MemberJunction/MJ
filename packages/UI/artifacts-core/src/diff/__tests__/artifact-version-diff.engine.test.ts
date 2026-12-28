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

  it('regression F-2: extracts inline fenced and prefix-text JSON for both structural and Git text diffs', () => {
    const longSummary = 'A'.repeat(300);
    const basePayload = JSON.stringify({
      notes: `Review summary:\n\`\`\`json\n{"summary":"${longSummary}","score":1}\n\`\`\``,
      trailing: 'Action results: {"status":"pending"}',
      quoted: '"hello"',
    });
    const targetPayload = JSON.stringify({
      notes: `Review summary:\n\`\`\`json\n{"summary":"${longSummary}","score":2}\n\`\`\``,
      trailing: 'Action results: {"status":"done"}',
      quoted: '"world"',
    });

    const structDiff = engine.ComputeStructuralJsonDiff(basePayload, targetPayload);
    expect(structDiff.IsValidJson).toBe(true);

    const scoreItem = structDiff.FlatItems.find((i) => i.Path === 'notes.json.score');
    expect(scoreItem).toBeDefined();
    expect(scoreItem?.Status).toBe('modified');
    expect(scoreItem?.OldFormatted).toBe('1');
    expect(scoreItem?.NewFormatted).toBe('2');
    expect(scoreItem?.OldFormatted).not.toBe(scoreItem?.NewFormatted);
    expect(scoreItem?.Description).toBe('Changed from 1 to 2');

    const trailingStatus = structDiff.FlatItems.find((i) => i.Path === 'trailing.json.status');
    expect(trailingStatus).toBeDefined();
    expect(trailingStatus?.OldFormatted).toBe('pending');
    expect(trailingStatus?.NewFormatted).toBe('done');

    const quotedItem = structDiff.FlatItems.find((i) => i.Path === 'quoted');
    expect(quotedItem).toBeDefined();
    expect(quotedItem?.OldFormatted).toBe('hello');
    expect(quotedItem?.NewFormatted).toBe('world');

    const gitDiff = engine.ComputeGitTextDiff(basePayload, targetPayload, true);
    expect(gitDiff.IsIdentical).toBe(false);
    expect(gitDiff.UnifiedLines.some((l) => l.Kind === 'removed' && l.Text.includes('"score": 1'))).toBe(true);
    expect(gitDiff.UnifiedLines.some((l) => l.Kind === 'added' && l.Text.includes('"score": 2'))).toBe(true);
    expect(gitDiff.UnifiedLines.some((l) => l.Kind === 'added' && l.Text.includes('"status": "done"'))).toBe(true);
  });

  it('regression F-4: matches legacy DeepDiffer parity on arrays, dotted index paths, nesting, sorting, descriptions, and array-to-object changes', () => {
    const arrayDiff = engine.ComputeStructuralJsonDiff(
      JSON.stringify({ zeta: 1, items: [{ x: 1 }], alpha: 'old' }),
      JSON.stringify({ zeta: 2, items: [{ x: 2 }, { x: 3 }], alpha: 'new' }),
    );
    expect(arrayDiff.IsValidJson).toBe(true);
    // Legacy DeepDiffer reports: alpha (mod), items (mod length 1->2), items.[0].x (mod), items.[1] (added), zeta (mod)
    expect(arrayDiff.ModifiedCount).toBe(4);
    expect(arrayDiff.AddedCount).toBe(1);
    expect(arrayDiff.RemovedCount).toBe(0);
    expect(arrayDiff.TotalChanges).toBe(5);

    // Sorted by path via localeCompare
    expect(arrayDiff.FlatItems.map((i) => i.Path)).toEqual([
      'alpha',
      'items',
      'items.[0].x',
      'items.[1]',
      'zeta',
    ]);

    const itemsLenRow = arrayDiff.FlatItems.find((i) => i.Path === 'items');
    expect(itemsLenRow?.Description).toBe('Array length changed from 1 to 2');
    expect(itemsLenRow?.OldFormatted).toBe('Array[1]');
    expect(itemsLenRow?.NewFormatted).toBe('Array[2]');

    const elemModRow = arrayDiff.FlatItems.find((i) => i.Path === 'items.[0].x');
    expect(elemModRow?.DisplayKey).toBe('x');
    expect(elemModRow?.ParentPath).toBe('items.[0]');
    expect(elemModRow?.Depth).toBe(2);
    expect(elemModRow?.Description).toBe('Changed from 1 to 2');

    const elemAddedRow = arrayDiff.FlatItems.find((i) => i.Path === 'items.[1]');
    expect(elemAddedRow?.DisplayKey).toBe('[1]');
    expect(elemAddedRow?.ParentPath).toBe('items');
    expect(elemAddedRow?.Depth).toBe(1);
    expect(elemAddedRow?.Description).toBe('Added Object{1 key}');

    // Tree nesting: items.[1] nests under items
    const itemsTreeNode = arrayDiff.TreeItems.find((t) => t.Path === 'items');
    expect(itemsTreeNode?.Children.some((c) => c.Path === 'items.[1]')).toBe(true);

    // Array-to-object transition produces separate removed index rows and added key rows (matching DeepDiffer)
    const arrToObjDiff = engine.ComputeStructuralJsonDiff(
      JSON.stringify({ data: ['a', 'b'] }),
      JSON.stringify({ data: { foo: 1 } }),
    );
    expect(arrToObjDiff.RemovedCount).toBe(2);
    expect(arrToObjDiff.AddedCount).toBe(1);
    expect(arrToObjDiff.ModifiedCount).toBe(0);
    expect(arrToObjDiff.FlatItems.map((i) => `${i.Status}:${i.Path}`)).toEqual([
      'removed:data.0',
      'removed:data.1',
      'added:data.foo',
    ]);
  });
});

it('H15 detects motif, region visual, image, logo variants and master changes', () => {
  const engine = GetDefaultArtifactVersionDiffEngine();
  const deck = GetDefaultSlideDeckEngine().CreateDefaultDeck('Q1');
  const before = JSON.stringify(deck);
  deck.Slides[0].Visual = { Motif: 'editorial-rule' };
  deck.Theme = { ...deck.Theme, LogoVariants: { ForLightSurface: '/light.png' } };
  const diff = engine.ComputeSlidesVisualDiff(before, JSON.stringify(deck));
  expect(diff.Slides[0].Status).toBe('modified');
  expect(diff.DeckDeltas.length).toBeGreaterThan(0);
  const second = JSON.stringify(deck);
  deck.Master.HeaderText = 'Restricted';
  const region = deck.Slides[0].Regions[0];
  region.Visual = { Alignment: 'end' };
  region.ImageUrl = '/photo.png';
  region.ImageAlt = 'Boardroom';
  const updated = engine.ComputeSlidesVisualDiff(second, JSON.stringify(deck));
  expect(updated.DeckDeltas.some(d => d.NewValue === 'Restricted')).toBe(true);
  expect(updated.Slides[0].RegionDeltas[0].PropertyDeltas).toHaveLength(3);
});

it('H15 reports an image-only replacement in both the slide and deck changes', () => {
  const deck = GetDefaultSlideDeckEngine().CreateDefaultDeck('Q1');
  deck.Slides[0].Regions[0].Kind = 'image';
  deck.Slides[0].Regions[0].ImageUrl = '/old.png';
  const before = JSON.stringify(deck);
  deck.Slides[0].Regions[0].ImageUrl = '/new.png';
  const diff = GetDefaultArtifactVersionDiffEngine().ComputeSlidesVisualDiff(before, JSON.stringify(deck));
  expect(diff.Slides[0].Status).toBe('modified');
  expect(diff.DeckDeltas.some(delta => delta.NewValue === '/new.png')).toBe(true);
});

it.each(['region position', 'hidden', 'reveal step', 'transition', 'callout tone'])(
  'H13 reports an independent %s change to a TwoColumn composition', property => {
    const e = GetDefaultSlideDeckEngine();
    const d = e.CreateDefaultDeck();
    d.Slides = [e.CreateSlide('TwoColumn')];
    const slide = d.Slides[0];
    slide.Regions[0].MarkdownContent = 'Left';
    slide.Regions[1].MarkdownContent = 'Right';
    const before = JSON.stringify(d);
    switch (property) {
      case 'region position': slide.Regions.reverse(); break;
      case 'hidden': slide.Hidden = true; break;
      case 'transition': slide.Transition = 'zoom'; break;
      case 'reveal step': slide.Regions[0].RevealStep = 2; break;
      case 'callout tone': slide.Regions[0].CalloutTone = 'WARNING'; break;
    }
    const diff = GetDefaultArtifactVersionDiffEngine().ComputeSlidesVisualDiff(before, JSON.stringify(d));
    expect(diff.Slides[0].Status).toBe('modified');
    expect(diff.DeckDeltas.some(delta => delta.Label.toLowerCase().includes(property))).toBe(true);
  }
);

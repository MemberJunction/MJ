import { expect, it } from 'vitest';
import * as Y from 'yjs';
import { ValidateSlideDeckJsonInput } from '../slide-json-input.js';
import { GetDefaultSlideDeckEngine } from '../slide-deck-engine.js';
import { PrepareSlideDeckForExport } from '../../export/slide-export-preparation.js';
import { PopulateSlideDeckCrdt, ReorderSlidesInYDoc } from '../../collab/yjs-crdt-codec.js';

it('rejects non-string block identity fields', () => {
  const d = {
    Slides: [{
      Layout: 'TitleAndBody',
      Regions: [{
        Kind: 'mj-block',
        BlockSpec: {
          BlockID: 'b', Kind: 'SavedQuery', Mode: 'Live',
          QueryName: 'Count', ViewTypeName: 52
        }
      }]
    }]
  };

  expect(ValidateSlideDeckJsonInput(d).Valid).toBe(false);
});

it('rejects invalid block roles, enums, and nested snapshots', () => {
    const base = { Kind: 'EntityView', Mode: 'Live', BlockID: 'a' };
    for (const malformed of [{ Mode: 'Other' }, { Kind: 'Other' }, { DisplayMode: 'invalid' }, { ChartType: 'invalid' },
        { XColumn: 1 }, { YColumns: [1] }, { ViewID: {} }, { SheetRange: false }, { FrozenSnapshot: { Rows: [null] } },
        { FrozenSnapshot: { Columns: [{ Name: 3 }] } }, { ComponentSpec: [] }]) {
        const region = { BlockSpec: { ...base, ...malformed } };
        expect(ValidateSlideDeckJsonInput({ Slides: [{ Layout: 'Blank', Regions: [region] }] }).Valid).toBe(false);
    }
});

it('rejects collisions with synthesized identities before mutating CRDT metadata or order', () => {
    const doc = new Y.Doc();
    const slide = { Layout: 'TitleAndBody' };
    for (const Slides of [[slide, { ...slide, SlideID: ' SLIDE-1 ' }],
        [{ ...slide, Regions: [{}, { RegionID: 'Region-1' }] }]]) {
        const raw = JSON.stringify({ Title: 'Invalid', Slides });
        expect.soft(ValidateSlideDeckJsonInput(raw).Valid).toBe(false);
        expect.soft(() => PopulateSlideDeckCrdt(doc, raw)).toThrow(/duplicate/i);
        expect.soft(doc.getMap('deckMeta').size).toBe(0);
        expect.soft(doc.getArray('slideOrder').length).toBe(0);
    }
    doc.destroy();
});

it('C01 rejects normalized duplicate IDs in a scoped reorder without changing existing order', () => {
    const deck = GetDefaultSlideDeckEngine().CreateDefaultDeck();
    const doc = new Y.Doc();
    PopulateSlideDeckCrdt(doc, JSON.stringify(deck));
    const order = doc.getArray<string>('slideOrder');
    const before = order.toArray();
    expect(() => ReorderSlidesInYDoc(doc, [before[0], ' ' + before[0].toUpperCase()])).toThrow(/duplicate/i);
    expect(order.toArray()).toEqual(before);
    doc.destroy();
});

it('H06 withholds malformed legacy fields before publishing a live execution result', () => {
    const engine = GetDefaultSlideDeckEngine();
    const deck = engine.ParseDeckSpec(JSON.stringify({ Slides: [{ Layout: 'TitleAndBody', Regions: [{
        Kind: 'mj-block', BlockSpec: { BlockID: 'b', Kind: 'SavedQuery', Mode: 'Live', QueryName: 'Count', ViewTypeName: 52 }
    }] }] }));
    const result = PrepareSlideDeckForExport(deck, new Map([['b', {
        BlockID: 'b', Mode: 'Live', Success: true, Kind: 'SavedQuery', Rows: [{ X: 'restricted result' }],
        Columns: [{ Name: 'X', DisplayName: 'X' }], TotalRowCount: 1
    }]]));
    expect(JSON.stringify(result.FrozenDeck)).not.toContain('restricted result');
    expect(result.Verification.DeniedBlockIds.size).toBe(1);
});

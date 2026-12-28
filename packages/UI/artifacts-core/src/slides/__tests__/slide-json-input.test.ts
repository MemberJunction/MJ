import { expect, it } from 'vitest';
import * as Y from 'yjs';
import { ValidateSlideDeckJsonInput } from '../slide-json-input.js';
import { GetDefaultSlideDeckEngine } from '../slide-deck-engine.js';
import { PrepareSlideDeckForExport } from '../../export/slide-export-preparation.js';
import {
    DeleteSlideFromYDoc, InitializeSlideDeckMetadata, PopulateSlideDeckCrdt, ReadEffectiveContentFromYDoc, ReorderSlidesInYDoc,
    SyncContentTextFromSlideCrdt, UpdateDeckMetaInYDoc, UpdateSlideInYDoc
} from '../../collab/yjs-crdt-codec.js';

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

it('H01 does not resurrect the seed after concurrent deletes', () => {
    const engine = GetDefaultSlideDeckEngine();
    const d = engine.CreateDefaultDeck();
    d.Slides = d.Slides.slice(0, 2);
    const a = new Y.Doc();
    const b = new Y.Doc();
    const raw = JSON.stringify(d);
    a.getText('content').insert(0, raw);
    PopulateSlideDeckCrdt(a, raw);
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));

    DeleteSlideFromYDoc(a, d.Slides[0].SlideID);
    DeleteSlideFromYDoc(b, d.Slides[1].SlideID);
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));

    const current = ReadEffectiveContentFromYDoc(a, true);
    expect(current).not.toBe(raw);
    expect(a.getMap('slidesById').size).toBe(0);
    expect(ReadEffectiveContentFromYDoc(b, true)).toBe(current);
    expect(SyncContentTextFromSlideCrdt(a).toString()).toBe(current);
    expect(ValidateSlideDeckJsonInput(current).Valid).toBe(true);
    const deck = engine.ParseDeckSpec(current);
    expect(deck.DeckID).toBe(d.DeckID);
    expect(deck.Slides).toHaveLength(1);
    expect(deck.Slides[0]).toMatchObject({ Title: '', Layout: 'Blank' });

    // Even after order cleanup a stale full-deck fallback cannot seed this room again.
    const order = a.getArray('slideOrder');
    order.delete(0, order.length);
    UpdateDeckMetaInYDoc(a, { ...d, Title: 'Retitled deck' });
    UpdateSlideInYDoc(a, { ...deck.Slides[0], Title: 'New content' }, d);
    const edited = engine.ParseDeckSpec(ReadEffectiveContentFromYDoc(a, true));
    expect(edited.Title).toBe('Retitled deck');
    expect(edited.Slides.map(slide => slide.Title)).toEqual(['New content']);
    a.destroy();
    b.destroy();
});

it('M09 rejects a normalized collision with the retained blank before materializing either slide', () => {
    const doc = new Y.Doc();
    const engine = GetDefaultSlideDeckEngine();
    InitializeSlideDeckMetadata(doc, engine.CreateDefaultDeck());
    const deck = engine.ParseDeckSpec(ReadEffectiveContentFromYDoc(doc, true));
    const duplicate = { ...deck.Slides[0], SlideID: 'BLANK-AFTER-DELETE' };
    expect(() => UpdateSlideInYDoc(doc, duplicate, deck)).toThrow(/duplicate/i);
    expect(doc.getMap('slidesById').size).toBe(0);
    expect(doc.getArray('slideOrder').length).toBe(0);
    doc.destroy();
});

it('M04 migrates malformed legacy timestamps once without using the current clock', () => {
    const doc = new Y.Doc();
    const engine = GetDefaultSlideDeckEngine();
    const deck = engine.CreateDefaultDeck();
    const raw = JSON.stringify({ ...deck, UpdatedAt: 'not a timestamp' });
    doc.getText('content').insert(0, raw);
    PopulateSlideDeckCrdt(doc, raw);
    const meta = doc.getMap<string>('deckMeta');
    meta.delete('UpdatedAt');
    meta.delete('StructuredInitialized');

    expect(InitializeSlideDeckMetadata(doc)).toBe(true);
    expect(meta.get('StructuredInitialized')).toBe('true');
    expect(meta.get('UpdatedAt')).toBe('1970-01-01T00:00:00.000Z');
    const before = ReadEffectiveContentFromYDoc(doc, true);
    const state = Y.encodeStateVector(doc);
    expect(InitializeSlideDeckMetadata(doc)).toBe(false);
    expect(ReadEffectiveContentFromYDoc(doc, true)).toBe(before);
    expect(Y.encodeStateVector(doc)).toEqual(state);
    doc.destroy();
});

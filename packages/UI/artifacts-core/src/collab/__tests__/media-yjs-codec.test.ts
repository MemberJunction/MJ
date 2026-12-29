import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  AreMediaProjectContentsEqual,
  ClearMediaProjectFromYDoc,
  CreateAudioMediaProjectSpec,
  CreateImageMediaProjectSpec,
  DeriveActiveBlockIdFromAgentLocation,
  EvaluateMediaYDocRecovery,
  FilterMediaSuggestionsForYDoc,
  GenerateOrderKeyBetween,
  GenerateOrderKeySequence,
  HasYDocStructuredContent,
  HydrateYDocFromRoomResetPayload,
  MAX_MEDIA_SUGGESTION_ID_LENGTH,
  MEDIA_YJS_MAP_NAMES,
  MEDIA_YJS_MAX_BYTES,
  ReadEffectiveContentFromYDoc,
  ReadMediaProjectFromYDoc,
  SerializeMediaProjectFromYDoc,
  UpdateMediaNarrationLineTextInYDoc,
  UpsertImageIterationInYDoc,
  UpsertImageRegionAnnotationInYDoc,
  UpsertImageVariantInYDoc,
  UpsertMediaBeatInYDoc,
  UpsertMediaNarrationLineMetaInYDoc,
  ValidateMediaProjectSpec,
  ValidateMediaSuggestionEntry,
  ValidateMediaYDocState,
  WriteMediaProjectToYDoc,
  WriteMediaProjectToYDocDetailed,
  type AudioMediaProjectSpec,
  type ImageMediaProjectSpec,
} from '../../index.js';

function makeAudioFixture(): AudioMediaProjectSpec {
  const spec = CreateAudioMediaProjectSpec(
    'icf-audio-crdt',
    'ICF Climate Resilience Briefing',
    {
      Objective: 'Summarize regional adaptation milestones',
      Audience: 'ICF Advisory Council',
      FormatStyle: 'briefing',
      Language: 'en-US',
    },
    { CreatedAt: '2026-10-05T10:00:00.000Z' },
  );
  const [b1, b2] = GenerateOrderKeySequence(2);
  spec.Audio.SpeakersById['spk-1'] = {
    SpeakerID: 'spk-1',
    Name: 'Claire Dubois',
    Provider: 'ElevenLabs',
    VoiceID: 'voice-icf-claire',
  };
  spec.Audio.BeatsById['beat-1'] = { BeatID: 'beat-1', OrderKey: b1, Label: 'Intro', DurationTicks: 8_000 };
  spec.Audio.BeatsById['beat-2'] = { BeatID: 'beat-2', OrderKey: b2, Label: 'Findings', DurationTicks: 14_000 };
  const [l1, l2] = GenerateOrderKeySequence(2);
  spec.Audio.NarrationLinesById['line-1'] = 'Good morning from ICF.';
  spec.Audio.NarrationLinesById['line-2'] = 'Floodplain sensors expanded across twelve districts.';
  spec.Audio.LineMetaById['line-1'] = { LineID: 'line-1', BeatID: 'beat-1', OrderKey: l1, DurationTicks: 6_000 };
  spec.Audio.LineMetaById['line-2'] = { LineID: 'line-2', BeatID: 'beat-2', OrderKey: l2, DurationTicks: 12_000 };
  return spec;
}

function makeImageFixture(): ImageMediaProjectSpec {
  const spec = CreateImageMediaProjectSpec(
    'icf-image-crdt',
    'ICF Summit Stage Visual',
    {
      Objective: 'Hero visual for annual forum stage',
      Audience: 'ICF Summit attendees',
      Subject: 'Minimalist architectural pavilion at sunrise',
      StylePreset: 'editorial',
      AspectRatio: '16:9',
      OutputFormat: 'png',
    },
    { CreatedAt: '2026-10-05T11:00:00.000Z' },
  );
  spec.Image.IterationsById['iter-1'] = {
    IterationID: 'iter-1',
    OrderKey: GenerateOrderKeyBetween(),
    ParentIterationID: null,
    Prompt: 'Minimalist limestone pavilion with dawn light',
    EditMode: 'generate',
    CreatedAt: '2026-10-05T11:01:00.000Z',
  };
  spec.Image.VariantsById['var-1'] = {
    VariantID: 'var-1',
    IterationID: 'iter-1',
    RenditionID: '11111111-1111-4111-8111-111111111111',
    FileID: '22222222-2222-4222-8222-222222222222',
    Width: 1920,
    Height: 1080,
    Format: 'png',
    IsSelected: false,
    IsPublished: false,
  };
  return spec;
}

describe('media-yjs-codec (Pure L0 Yjs CRDT)', () => {
  it('converges two-client concurrent Y.Text narration edits, beat mutations, and zero-copy beat reassignments', () => {
    const baseSpec = makeAudioFixture();
    const docA = new Y.Doc();
    const docB = new Y.Doc();

    expect(WriteMediaProjectToYDoc(docA, baseSpec)).toBe(true);
    Y.applyUpdate(docB, Y.encodeStateAsUpdate(docA));

    // Verify narrationLinesById stores real Y.Text instances
    expect(docA.getMap(MEDIA_YJS_MAP_NAMES.NarrationLinesById).get('line-1')).toBeInstanceOf(Y.Text);

    const svA = Y.encodeStateVector(docA);
    const svB = Y.encodeStateVector(docB);

    // Client A edits prefix of line-1 Y.Text AND adds beat-3
    UpdateMediaNarrationLineTextInYDoc(docA, 'line-1', 'Claire Dubois: Good morning from ICF.');
    const b3Key = GenerateOrderKeyBetween(baseSpec.Audio.BeatsById['beat-2'].OrderKey, null);
    UpsertMediaBeatInYDoc(docA, { BeatID: 'beat-3', OrderKey: b3Key, Label: 'Closing', DurationTicks: 9_000 });

    // Client B concurrently appends to the SAME line-1 Y.Text AND reassigns line-2 to beat-1
    UpdateMediaNarrationLineTextInYDoc(docB, 'line-1', 'Good morning from ICF — Q3 edition.');
    UpsertMediaNarrationLineMetaInYDoc(docB, {
      ...baseSpec.Audio.LineMetaById['line-2'],
      BeatID: 'beat-1',
      OrderKey: GenerateOrderKeyBetween(baseSpec.Audio.LineMetaById['line-1'].OrderKey, null),
    });

    const deltaA = Y.encodeStateAsUpdate(docA, svB);
    const deltaB = Y.encodeStateAsUpdate(docB, svA);
    Y.applyUpdate(docA, deltaB);
    Y.applyUpdate(docB, deltaA);

    const readA = ReadMediaProjectFromYDoc(docA);
    const readB = ReadMediaProjectFromYDoc(docB);
    expect(readA).not.toBeNull();
    expect(readB).not.toBeNull();
    expect(readA).toEqual(readB);

    // Both concurrent Y.Text edits merged on line-1, beat-3 survived, and line-2 moved to beat-1
    if (readA?.MediaKind === 'audio') {
      expect(readA.Audio.NarrationLinesById['line-1']).toBe('Claire Dubois: Good morning from ICF — Q3 edition.');
      expect(readA.Audio.BeatsById['beat-3'].Label).toBe('Closing');
      expect(readA.Audio.LineMetaById['line-2'].BeatID).toBe('beat-1');
    }
    expect(ValidateMediaYDocState(docA).Valid).toBe(true);
    expect(ValidateMediaYDocState(docB).Valid).toBe(true);

    docA.destroy();
    docB.destroy();
  });

  it('converges two-client concurrent Image Production iteration, variant, and region annotation edits', () => {
    const baseSpec = makeImageFixture();
    const docA = new Y.Doc();
    const docB = new Y.Doc();
    expect(WriteMediaProjectToYDoc(docA, baseSpec)).toBe(true);
    Y.applyUpdate(docB, Y.encodeStateAsUpdate(docA));

    const svA = Y.encodeStateVector(docA);
    const svB = Y.encodeStateVector(docB);

    // Client A adds iter-2 + region annotation A
    UpsertImageIterationInYDoc(docA, {
      IterationID: 'iter-2',
      OrderKey: GenerateOrderKeyBetween(baseSpec.Image.IterationsById['iter-1'].OrderKey, null),
      ParentIterationID: 'iter-1',
      Prompt: 'Increase contrast on stone steps',
      EditMode: 'variation',
      SourceVariantID: 'var-1',
      CreatedAt: '2026-10-05T11:05:00.000Z',
    });
    UpsertImageRegionAnnotationInYDoc(docA, {
      AnnotationID: 'ann-a',
      VariantID: 'var-1',
      X: 0.2,
      Y: 0.3,
      Label: 'Columns',
    });

    // Client B concurrently marks var-1 selected + adds var-2 + region annotation B
    UpsertImageVariantInYDoc(docB, { ...baseSpec.Image.VariantsById['var-1'], IsSelected: true });
    UpsertImageVariantInYDoc(docB, {
      VariantID: 'var-2',
      IterationID: 'iter-1',
      RenditionID: '33333333-3333-4333-8333-333333333333',
      FileID: '44444444-4444-4444-8444-444444444444',
      Width: 1920,
      Height: 1080,
      Format: 'png',
      IsSelected: false,
      IsPublished: false,
    });
    UpsertImageRegionAnnotationInYDoc(docB, {
      AnnotationID: 'ann-b',
      VariantID: 'var-1',
      X: 0.7,
      Y: 0.8,
      Width: 0.2,
      Height: 0.15,
      Label: 'Logo Space',
    });

    Y.applyUpdate(docA, Y.encodeStateAsUpdate(docB, svA));
    Y.applyUpdate(docB, Y.encodeStateAsUpdate(docA, svB));

    const mergedA = ReadMediaProjectFromYDoc(docA);
    const mergedB = ReadMediaProjectFromYDoc(docB);
    expect(mergedA).toEqual(mergedB);
    if (mergedA?.MediaKind === 'image') {
      expect(Object.keys(mergedA.Image.IterationsById).sort()).toEqual(['iter-1', 'iter-2']);
      expect(Object.keys(mergedA.Image.VariantsById).sort()).toEqual(['var-1', 'var-2']);
      expect(mergedA.Image.VariantsById['var-1'].IsSelected).toBe(true);
      expect(Object.keys(mergedA.Image.RegionAnnotations).sort()).toEqual(['ann-a', 'ann-b']);
    }
    expect(ValidateMediaYDocState(docA).Valid).toBe(true);

    docA.destroy();
    docB.destroy();
  });

  it('enforces the 512 KiB cap and rejects binary Uint8Array, base64 URIs, legacy Y.Text, and cross-domain maps', () => {
    const baseSpec = makeImageFixture();
    const doc = new Y.Doc();
    expect(WriteMediaProjectToYDoc(doc, baseSpec)).toBe(true);
    expect(ValidateMediaYDocState(doc).Valid).toBe(true);

    // 1. Rejects WriteMediaProjectToYDoc with base64 URI without mutating existing doc
    const badSpec = structuredClone(baseSpec);
    badSpec.Image.VariantsById['var-1'].ReviewNotes = 'data:image/webp;base64,UklGRh4AAABXRUJQ';
    expect(WriteMediaProjectToYDoc(doc, badSpec)).toBe(false);
    expect(ValidateMediaYDocState(doc).Valid).toBe(true);

    // 2. Rejects raw Uint8Array smuggled into variantsById
    const binDoc = new Y.Doc();
    Y.applyUpdate(binDoc, Y.encodeStateAsUpdate(doc));
    binDoc.getMap<unknown>(MEDIA_YJS_MAP_NAMES.VariantsById).set('rogue-bin', new Uint8Array([137, 80, 78, 71]));
    const binCheck = ValidateMediaYDocState(binDoc);
    expect(binCheck.Valid).toBe(false);
    expect(binCheck.Errors.some((e) => e.includes('binary or non-string'))).toBe(true);
    binDoc.destroy();

    // 3. Rejects base64 and raw HTML smuggled into suggestions map
    const sugDoc = new Y.Doc();
    Y.applyUpdate(sugDoc, Y.encodeStateAsUpdate(doc));
    sugDoc.getMap<string>(MEDIA_YJS_MAP_NAMES.Suggestions).set('s-1', '{"ProposedValue":"data:image/png;base64,AAAA"}');
    expect(ValidateMediaYDocState(sugDoc).Valid).toBe(false);
    sugDoc.destroy();

    const sugHtmlDoc = new Y.Doc();
    Y.applyUpdate(sugHtmlDoc, Y.encodeStateAsUpdate(doc));
    sugHtmlDoc.getMap<string>(MEDIA_YJS_MAP_NAMES.Suggestions).set('s-2', '{"ProposedValue":"<script>alert(1)</script>"}');
    expect(ValidateMediaYDocState(sugHtmlDoc).Valid).toBe(false);
    sugHtmlDoc.destroy();

    // 3b. Rejects rogue unlisted root shared types (untyped Y.AbstractType arriving via remote update)
    const rogueClientDoc = new Y.Doc();
    Y.applyUpdate(rogueClientDoc, Y.encodeStateAsUpdate(doc));
    rogueClientDoc.getMap<unknown>('rogueBin').set('blob', new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
    const serverProbeDoc = new Y.Doc();
    Y.applyUpdate(serverProbeDoc, Y.encodeStateAsUpdate(rogueClientDoc));
    const rogueCheck = ValidateMediaYDocState(serverProbeDoc);
    expect(rogueCheck.Valid).toBe(false);
    expect(rogueCheck.Errors.some((e) => e.includes('Unexpected root shared type "rogueBin"'))).toBe(true);
    rogueClientDoc.destroy();
    serverProbeDoc.destroy();

    const rogueSeqClient = new Y.Doc();
    Y.applyUpdate(rogueSeqClient, Y.encodeStateAsUpdate(doc));
    rogueSeqClient.getArray<string>('rogueList').insert(0, ['smuggled']);
    const serverSeqProbe = new Y.Doc();
    Y.applyUpdate(serverSeqProbe, Y.encodeStateAsUpdate(rogueSeqClient));
    expect(ValidateMediaYDocState(serverSeqProbe).Valid).toBe(false);
    rogueSeqClient.destroy();
    serverSeqProbe.destroy();

    // 4. Rejects legacy Y.Text('content')
    const legacyTextDoc = new Y.Doc();
    Y.applyUpdate(legacyTextDoc, Y.encodeStateAsUpdate(doc));
    legacyTextDoc.getText('content').insert(0, 'unexpected legacy text');
    expect(ValidateMediaYDocState(legacyTextDoc).Valid).toBe(false);
    legacyTextDoc.destroy();

    // 5. Rejects > 512 KiB Yjs state
    const hugeDoc = new Y.Doc();
    Y.applyUpdate(hugeDoc, Y.encodeStateAsUpdate(doc));
    hugeDoc.getMap<string>(MEDIA_YJS_MAP_NAMES.IterationsById).set(
      'iter-huge',
      JSON.stringify({
        IterationID: 'iter-huge',
        OrderKey: 'z',
        Prompt: 'X'.repeat(MEDIA_YJS_MAX_BYTES + 1024),
        EditMode: 'generate',
        CreatedAt: '2026-10-05T12:00:00.000Z',
      }),
    );
    const hugeCheck = ValidateMediaYDocState(hugeDoc);
    expect(hugeCheck.Valid).toBe(false);
    expect(hugeCheck.StateByteLength).toBeGreaterThan(MEDIA_YJS_MAX_BYTES);
    expect(hugeCheck.Errors.some((e) => e.includes('512 KiB'))).toBe(true);
    hugeDoc.destroy();

    doc.destroy();
  });

  it('rejects Y.Text embeds, formatting attributes, JSON-escaped base64/HTML in suggestions, and binary values in meta root (F-4)', () => {
    const audioSpec = makeAudioFixture();
    const baseDoc = new Y.Doc();
    expect(WriteMediaProjectToYDoc(baseDoc, audioSpec)).toBe(true);

    // 1. Y.Text embed smuggling base64 image in narrationLinesById
    const embedDoc = new Y.Doc();
    Y.applyUpdate(embedDoc, Y.encodeStateAsUpdate(baseDoc));
    const embedLine = embedDoc.getMap<Y.Text>(MEDIA_YJS_MAP_NAMES.NarrationLinesById).get('line-1')!;
    embedLine.insertEmbed(0, { image: 'data:image/png;base64,' + 'A'.repeat(2048) });
    const embedCheck = ValidateMediaYDocState(embedDoc);
    expect(embedCheck.Valid).toBe(false);
    expect(embedCheck.Errors.some((e) => e.includes('embeds are forbidden'))).toBe(true);
    embedDoc.destroy();

    // 2. Y.Text formatting attributes smuggling data URI in narrationLinesById
    const attrDoc = new Y.Doc();
    Y.applyUpdate(attrDoc, Y.encodeStateAsUpdate(baseDoc));
    const attrLine = attrDoc.getMap<Y.Text>(MEDIA_YJS_MAP_NAMES.NarrationLinesById).get('line-1')!;
    attrLine.format(0, 4, { background: 'data:image/png;base64,iVBORw0KGgo=' });
    const attrCheck = ValidateMediaYDocState(attrDoc);
    expect(attrCheck.Valid).toBe(false);
    expect(attrCheck.Errors.some((e) => e.includes('formatting attributes'))).toBe(true);
    attrDoc.destroy();

    // 3. JSON-escaped base64 ('data:image\/png') and escaped HTML in suggestions map
    const escapedSugDoc = new Y.Doc();
    Y.applyUpdate(escapedSugDoc, Y.encodeStateAsUpdate(baseDoc));
    escapedSugDoc
      .getMap<string>(MEDIA_YJS_MAP_NAMES.Suggestions)
      .set('s-escaped-b64', '{"ProposedValue":"data:image\\/png;base64,AAAA"}');
    const escapedSugCheck = ValidateMediaYDocState(escapedSugDoc);
    expect(escapedSugCheck.Valid).toBe(false);
    expect(escapedSugCheck.Errors.some((e) => e.includes('base64'))).toBe(true);
    escapedSugDoc.destroy();

    const escapedHtmlSugDoc = new Y.Doc();
    Y.applyUpdate(escapedHtmlSugDoc, Y.encodeStateAsUpdate(baseDoc));
    escapedHtmlSugDoc
      .getMap<string>(MEDIA_YJS_MAP_NAMES.Suggestions)
      .set('s-escaped-html', '{"ProposedValue":"<script>alert(1)<\\/script>"}');
    expect(ValidateMediaYDocState(escapedHtmlSugDoc).Valid).toBe(false);
    escapedHtmlSugDoc.destroy();

    // 4. Uint8Array binary smuggled into allowed 'meta' root fails L0 validator while scalar meta & server art:* version vectors pass
    const validMetaDoc = new Y.Doc();
    Y.applyUpdate(validMetaDoc, Y.encodeStateAsUpdate(baseDoc));
    validMetaDoc.getMap<unknown>('meta').set('versionNumber', 2);
    validMetaDoc.getMap<unknown>('meta').set('roomEpoch', 'epoch-2');
    validMetaDoc.getMap<unknown>('meta').set(
      'art:9c9a7647-dd70-401c-b323-a761dcea99af:v:2',
      JSON.stringify({ sv: 'A'.repeat(400), snap: 'B'.repeat(600), versionId: 'v2', versionNumber: 2 }),
    );
    expect(ValidateMediaYDocState(validMetaDoc).Valid).toBe(true);
    validMetaDoc.getMap<unknown>('meta').set('smuggled', new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
    const badMetaCheck = ValidateMediaYDocState(validMetaDoc);
    expect(badMetaCheck.Valid).toBe(false);
    expect(badMetaCheck.Errors.some((e) => e.includes("Y.Map('meta')"))).toBe(true);
    validMetaDoc.destroy();

    // 5. F-5: Raw base64 bytes under b64_json and data:application/octet-stream;base64 rejected in Yjs maps
    const rawB64Doc = new Y.Doc();
    expect(WriteMediaProjectToYDoc(rawB64Doc, makeImageFixture())).toBe(true);
    const rawBase64 = Buffer.alloc(3000, 0x89).toString('base64');
    rawB64Doc.getMap<string>(MEDIA_YJS_MAP_NAMES.VariantsById).set(
      'var-1',
      JSON.stringify({
        VariantID: 'var-1',
        IterationID: 'iter-1',
        Width: 1920,
        Height: 1080,
        Format: 'png',
        IsSelected: false,
        IsPublished: false,
        b64_json: rawBase64,
      }),
    );
    expect(ValidateMediaYDocState(rawB64Doc).Valid).toBe(false);
    rawB64Doc.destroy();

    const octetSugDoc = new Y.Doc();
    Y.applyUpdate(octetSugDoc, Y.encodeStateAsUpdate(baseDoc));
    octetSugDoc
      .getMap<string>(MEDIA_YJS_MAP_NAMES.Suggestions)
      .set('s-octet', '{"ProposedValue":"data:application/octet-stream;base64,iVBORw0KGgo="}');
    expect(ValidateMediaYDocState(octetSugDoc).Valid).toBe(false);
    octetSugDoc.destroy();

    // 6. ClearMediaProjectFromYDoc removes all Media content maps while preserving server meta and suggestions
    const clearDoc = new Y.Doc();
    Y.applyUpdate(clearDoc, Y.encodeStateAsUpdate(baseDoc));
    clearDoc.getMap<unknown>('meta').set('roomEpoch', 'epoch-keep');
    clearDoc.getMap<string>(MEDIA_YJS_MAP_NAMES.Suggestions).set('s-keep', '{"Note":"keep"}');
    ClearMediaProjectFromYDoc(clearDoc);
    expect(ReadMediaProjectFromYDoc(clearDoc)).toBeNull();
    expect(clearDoc.getMap<unknown>('meta').get('roomEpoch')).toBe('epoch-keep');
    expect(clearDoc.getMap<string>(MEDIA_YJS_MAP_NAMES.Suggestions).get('s-keep')).toBe('{"Note":"keep"}');
    clearDoc.destroy();

    baseDoc.destroy();
  });

  it('pre-validates Yjs encoded state ceiling before mutating live doc when many small records exceed 512 KiB in Yjs (F-6)', () => {
    const liveDoc = new Y.Doc();
    const initial = makeAudioFixture();
    expect(WriteMediaProjectToYDoc(liveDoc, initial)).toBe(true);
    const beforeSnapshot = ReadMediaProjectFromYDoc(liveDoc);

    // Construct a valid JSON spec (<512 KiB) with 4,000 short lines whose Y.Text CRDT overhead pushes Yjs state >512 KiB
    const denseSpec = makeAudioFixture();
    const lineCount = 4_000;
    const keys = GenerateOrderKeySequence(lineCount);
    denseSpec.Audio.NarrationLinesById = {};
    denseSpec.Audio.LineMetaById = {};
    for (let i = 0; i < lineCount; i++) {
      const id = `l${i}`;
      denseSpec.Audio.NarrationLinesById[id] = 'ok';
      denseSpec.Audio.LineMetaById[id] = {
        LineID: id,
        BeatID: 'beat-1',
        OrderKey: keys[i],
        DurationTicks: 10,
      };
    }

    const writeRes = WriteMediaProjectToYDocDetailed(liveDoc, denseSpec);
    expect(writeRes.Written).toBe(false);
    expect(writeRes.SpecByteLength).toBeLessThanOrEqual(MEDIA_YJS_MAX_BYTES);
    expect(writeRes.StateByteLength).toBeGreaterThan(MEDIA_YJS_MAX_BYTES);
    expect(writeRes.Errors.some((e) => e.includes('512 KiB'))).toBe(true);

    // Live doc remains untouched and valid
    expect(ReadMediaProjectFromYDoc(liveDoc)).toEqual(beforeSnapshot);
    expect(ValidateMediaYDocState(liveDoc).Valid).toBe(true);
    liveDoc.destroy();
  });

  it('integrates with yjs-crdt-codec helpers (HasYDocStructuredContent, ReadEffectiveContentFromYDoc, HydrateYDocFromRoomResetPayload)', () => {
    const spec = makeAudioFixture();
    const doc = new Y.Doc();
    expect(WriteMediaProjectToYDoc(doc, spec)).toBe(true);
    expect(HasYDocStructuredContent(doc)).toBe(true);

    const serialized = SerializeMediaProjectFromYDoc(doc);
    expect(serialized).not.toBeNull();
    expect(ReadEffectiveContentFromYDoc(doc, true)).toBe(serialized);
    expect(AreMediaProjectContentsEqual(serialized!, JSON.stringify(spec))).toBe(true);

    const resetDoc = new Y.Doc();
    expect(HydrateYDocFromRoomResetPayload(resetDoc, serialized!)).toBe(true);
    expect(resetDoc.getText('content').length).toBe(0);
    expect(ReadMediaProjectFromYDoc(resetDoc)).toEqual(spec);

    expect(
      DeriveActiveBlockIdFromAgentLocation({ Domain: 'media', BeatID: 'beat-2', LineID: 'line-2' }),
    ).toBe('line-2');
    expect(
      DeriveActiveBlockIdFromAgentLocation({ Domain: 'media', VariantID: 'var-1' }),
    ).toBe('var-1');

    doc.destroy();
    resetDoc.destroy();
  });

  it('validates near-512 KiB adversarial HTML-like Y.Docs in linear time and returns early over 512 KiB (F-1)', () => {
    const adversarialCases = [
      '<svg '.repeat(90_000),
      '<svg>'.repeat(90_000),
      `<svg a=${'x'.repeat(450_000)}`,
    ];

    for (const payload of adversarialCases) {
      const doc = new Y.Doc();
      try {
        const spec = makeAudioFixture();
        spec.Audio.NarrationLinesById['line-1'] = payload;
        expect(WriteMediaProjectToYDoc(doc, spec)).toBe(true);

        const startMs = performance.now();
        const check = ValidateMediaYDocState(doc);
        const elapsedMs = performance.now() - startMs;

        expect(check.Valid).toBe(true);
        expect(check.StateByteLength).toBeLessThanOrEqual(MEDIA_YJS_MAX_BYTES);
        expect(elapsedMs).toBeLessThan(500);
      } finally {
        doc.destroy();
      }
    }

    // Over-512 KiB Y.Doc returns early with ONLY the byte-cap error before scanning map entries
    const overDoc = new Y.Doc();
    try {
      expect(WriteMediaProjectToYDoc(overDoc, makeAudioFixture())).toBe(true);
      const yLine = overDoc.getMap<Y.Text>(MEDIA_YJS_MAP_NAMES.NarrationLinesById).get('line-1')!;
      yLine.insert(0, `<script>evil()</script>${'<svg '.repeat(110_000)}`);

      const startMs = performance.now();
      const check = ValidateMediaYDocState(overDoc);
      const elapsedMs = performance.now() - startMs;

      expect(check.Valid).toBe(false);
      expect(check.StateByteLength).toBeGreaterThan(MEDIA_YJS_MAX_BYTES);
      expect(check.Errors).toHaveLength(1);
      expect(check.Errors[0]).toContain('512 KiB');
      expect(elapsedMs).toBeLessThan(500);
    } finally {
      overDoc.destroy();
    }
  });

  it('evaluates violation-reducing recovery updates while blocking worsening or prohibited edits (F-5)', () => {
    const base = makeAudioFixture();
    base.Audio.BeatsById = {
      'beat-1': { BeatID: 'beat-1', OrderKey: GenerateOrderKeySequence(1)[0], Label: 'Base 100s', DurationTicks: 100_000 },
    };
    base.Audio.NarrationLinesById = {};
    base.Audio.LineMetaById = {};

    const overDoc = new Y.Doc();
    try {
      expect(WriteMediaProjectToYDoc(overDoc, base)).toBe(true);
      const kA = GenerateOrderKeyBetween(base.Audio.BeatsById['beat-1'].OrderKey, null, { ClientToken: 'a' });
      const kB = GenerateOrderKeyBetween(kA, null, { ClientToken: 'b' });
      UpsertMediaBeatInYDoc(overDoc, { BeatID: 'beat-a', OrderKey: kA, Label: 'A', DurationTicks: 500_000 });
      UpsertMediaBeatInYDoc(overDoc, { BeatID: 'beat-b', OrderKey: kB, Label: 'B', DurationTicks: 500_000 });
      expect(ValidateMediaYDocState(overDoc).Valid).toBe(false);

      // Partial duration reduction (1100s -> 950s) is a valid recovery step
      const partialDoc = new Y.Doc();
      Y.applyUpdate(partialDoc, Y.encodeStateAsUpdate(overDoc));
      UpsertMediaBeatInYDoc(partialDoc, { BeatID: 'beat-a', OrderKey: kA, Label: 'A trimmed', DurationTicks: 350_000 });
      expect(EvaluateMediaYDocRecovery(overDoc, partialDoc).IsRecovery).toBe(true);
      partialDoc.destroy();

      // Unrelated label change with no duration reduction is rejected
      const noOpDoc = new Y.Doc();
      Y.applyUpdate(noOpDoc, Y.encodeStateAsUpdate(overDoc));
      UpsertMediaBeatInYDoc(noOpDoc, { BeatID: 'beat-a', OrderKey: kA, Label: 'Renamed', DurationTicks: 500_000 });
      expect(EvaluateMediaYDocRecovery(overDoc, noOpDoc).IsRecovery).toBe(false);
      noOpDoc.destroy();

      // Smuggling base64 while reducing duration is rejected
      const smuggleDoc = new Y.Doc();
      Y.applyUpdate(smuggleDoc, Y.encodeStateAsUpdate(overDoc));
      UpsertMediaBeatInYDoc(smuggleDoc, {
        BeatID: 'beat-a',
        OrderKey: kA,
        Label: 'data:image/png;base64,iVBORw0KGgo=',
        DurationTicks: 200_000,
      });
      expect(EvaluateMediaYDocRecovery(overDoc, smuggleDoc).IsRecovery).toBe(false);
      smuggleDoc.destroy();
    } finally {
      overDoc.destroy();
    }
  });

  it('tracks audio track EndTicks in AudioDurationExcessTicks so trimming an over-cap music/SFX track is recognized as recovery (F-4)', () => {
    const base = makeAudioFixture();
    base.Audio.BeatsById = {};
    base.Audio.NarrationLinesById = {};
    base.Audio.LineMetaById = {};
    base.Audio.AudioTracksById = {
      'track-music': {
        TrackID: 'track-music',
        OrderKey: GenerateOrderKeyBetween(),
        Kind: 'music',
        Label: 'ICF Ambient Bed',
        StartTicks: 0,
        DurationTicks: 600_000,
      },
    };

    const overDoc = new Y.Doc();
    try {
      expect(WriteMediaProjectToYDoc(overDoc, base)).toBe(true);
      // Simulate merged state where track duration exceeds the 900s cap (7,200,000 ticks = 2h)
      overDoc.getMap<string>(MEDIA_YJS_MAP_NAMES.AudioTracksById).set(
        'track-music',
        JSON.stringify({ ...base.Audio.AudioTracksById['track-music'], DurationTicks: 7_200_000 }),
      );
      expect(ValidateMediaYDocState(overDoc).Valid).toBe(false);

      // Trimming the music track from 7200s to 1200s reduces AudioDurationExcessTicks -> valid recovery step
      const partialTrimDoc = new Y.Doc();
      Y.applyUpdate(partialTrimDoc, Y.encodeStateAsUpdate(overDoc));
      partialTrimDoc.getMap<string>(MEDIA_YJS_MAP_NAMES.AudioTracksById).set(
        'track-music',
        JSON.stringify({ ...base.Audio.AudioTracksById['track-music'], DurationTicks: 1_200_000 }),
      );
      expect(EvaluateMediaYDocRecovery(overDoc, partialTrimDoc).IsRecovery).toBe(true);
      partialTrimDoc.destroy();

      // Renaming the over-cap track without reducing duration is NOT recovery
      const renameDoc = new Y.Doc();
      Y.applyUpdate(renameDoc, Y.encodeStateAsUpdate(overDoc));
      renameDoc.getMap<string>(MEDIA_YJS_MAP_NAMES.AudioTracksById).set(
        'track-music',
        JSON.stringify({ ...base.Audio.AudioTracksById['track-music'], Label: 'Renamed', DurationTicks: 7_200_000 }),
      );
      expect(EvaluateMediaYDocRecovery(overDoc, renameDoc).IsRecovery).toBe(false);
      renameDoc.destroy();
    } finally {
      overDoc.destroy();
    }
  });

  it('filters SVG, WordTimings, base64, and over-512-KiB suggestions on a probe doc without mutating the source Y.Doc', () => {
    const doc = new Y.Doc();
    try {
      expect(WriteMediaProjectToYDoc(doc, makeAudioFixture())).toBe(true);
      const beforeBytes = Y.encodeStateAsUpdate(doc);

      const svgJson = JSON.stringify({
        SuggestionID: 'sug-svg',
        ProposedValue: '<svg viewBox="0 0 1 1"><path d="M0 0"/></svg>',
      });
      const wordTimingsJson = JSON.stringify({
        SuggestionID: 'sug-wt',
        ProposedValue: 'Tighten ICF intro',
        WordTimings: [{ word: 'Tighten', start: 0, end: 0.3 }],
      });
      const validAJson = JSON.stringify({
        SuggestionID: 'sug-valid-a',
        ProposedValue: 'Tighten ICF Q3 civic mobility opener.',
      });
      const validBJson = JSON.stringify({
        SuggestionID: 'sug-valid-b',
        ProposedValue: 'Emphasize regional bus rapid transit gains.',
      });

      expect(ValidateMediaSuggestionEntry('sug-svg', svgJson).length).toBeGreaterThan(0);
      expect(ValidateMediaSuggestionEntry('sug-wt', wordTimingsJson).length).toBeGreaterThan(0);
      expect(ValidateMediaSuggestionEntry('sug-valid-a', validAJson)).toEqual([]);

      const mixedResult = FilterMediaSuggestionsForYDoc(
        doc,
        [
          { SuggestionID: 'sug-valid-a', SerializedJson: validAJson },
          { SuggestionID: 'sug-svg', SerializedJson: svgJson },
          { SuggestionID: 'sug-wt', SerializedJson: wordTimingsJson },
          { SuggestionID: 'sug-valid-b', SerializedJson: validBJson },
        ],
        { Replace: true },
      );

      expect(mixedResult.AcceptedEntries.map((e) => e.SuggestionID)).toEqual(['sug-valid-a', 'sug-valid-b']);
      expect(mixedResult.RejectedSuggestions.map((r) => r.SuggestionID)).toEqual(['sug-svg', 'sug-wt']);
      expect(mixedResult.Validation.Valid).toBe(true);
      // Source Y.Doc must remain completely untouched by probing
      expect(doc.getMap(MEDIA_YJS_MAP_NAMES.Suggestions).size).toBe(0);
      expect(Y.encodeStateAsUpdate(doc)).toEqual(beforeBytes);

      // 60 x ~10 KB suggestions (~609 KB) exceed MEDIA_YJS_MAX_BYTES: drop only overflow entries
      const tenKbBody = 'ICF regional transit insight. '.repeat(335); // ~10,050 bytes
      const sixtyEntries = Array.from({ length: 60 }, (_, idx) => ({
        SuggestionID: `sug-cap-${String(idx + 1).padStart(2, '0')}`,
        SerializedJson: JSON.stringify({
          SuggestionID: `sug-cap-${String(idx + 1).padStart(2, '0')}`,
          ProposedValue: tenKbBody,
        }),
      }));

      const capResult = FilterMediaSuggestionsForYDoc(doc, sixtyEntries, { Replace: true });
      expect(capResult.AcceptedEntries.length).toBeGreaterThan(45);
      expect(capResult.AcceptedEntries.length).toBeLessThan(60);
      expect(capResult.RejectedSuggestions.length).toBe(60 - capResult.AcceptedEntries.length);
      expect(capResult.Validation.Valid).toBe(true);
      expect(capResult.Validation.StateByteLength).toBeLessThanOrEqual(MEDIA_YJS_MAX_BYTES);

      // Empty-Content Media doc accepts valid suggestions while still rejecting SVG / WordTimings
      const emptyDoc = new Y.Doc();
      try {
        const emptyRes = FilterMediaSuggestionsForYDoc(
          emptyDoc,
          [
            { SuggestionID: 'sug-valid-a', SerializedJson: validAJson },
            { SuggestionID: 'sug-svg', SerializedJson: svgJson },
            { SuggestionID: 'sug-wt', SerializedJson: wordTimingsJson },
          ],
          { Replace: true },
        );
        expect(emptyRes.AcceptedEntries.map((e) => e.SuggestionID)).toEqual(['sug-valid-a']);
        expect(emptyRes.RejectedSuggestions.map((r) => r.SuggestionID)).toEqual(['sug-svg', 'sug-wt']);
        expect(emptyRes.Validation.Valid).toBe(true);
      } finally {
        emptyDoc.destroy();
      }
    } finally {
      doc.destroy();
    }
  });

  it('agrees with ValidateMediaProjectSpec when benign tag tokens appear in separate fields while rejecting single-field HTML, key-smuggled HTML, and malformed JSON HTML (F-3)', () => {
    const spec = makeAudioFixture();
    spec.Audio.BeatsById['beat-1'] = {
      ...spec.Audio.BeatsById['beat-1'],
      Notes: 'Use <style> here',
      Purpose: 'and close </style> there',
    };

    // Exact F-3 repro: ValidateMediaProjectSpec and Yjs codec must agree on cross-field tag tokens
    const specValidation = ValidateMediaProjectSpec(spec);
    expect(specValidation.Valid).toBe(true);

    const doc = new Y.Doc();
    try {
      const writeRes = WriteMediaProjectToYDocDetailed(doc, spec);
      expect(writeRes.Written).toBe(true);
      expect(writeRes.Errors).toEqual([]);
      expect(ValidateMediaYDocState(doc).Valid).toBe(true);

      const roundTripped = ReadMediaProjectFromYDoc(doc) as AudioMediaProjectSpec | null;
      expect(roundTripped?.Audio.BeatsById['beat-1'].Notes).toBe('Use <style> here');
      expect(roundTripped?.Audio.BeatsById['beat-1'].Purpose).toBe('and close </style> there');

      // Suggestions with benign tag tokens split across OriginalValue / ProposedValue are also accepted
      const crossFieldSuggestionJson = JSON.stringify({
        SuggestionID: 'sug-cross-field',
        OriginalValue: 'Use <style> here',
        ProposedValue: 'and close </style> there',
      });
      expect(ValidateMediaSuggestionEntry('sug-cross-field', crossFieldSuggestionJson)).toEqual([]);
      const filterRes = FilterMediaSuggestionsForYDoc(
        doc,
        [{ SuggestionID: 'sug-cross-field', SerializedJson: crossFieldSuggestionJson }],
        { Replace: true },
      );
      expect(filterRes.AcceptedEntries.map((e) => e.SuggestionID)).toEqual(['sug-cross-field']);
      expect(filterRes.RejectedSuggestions).toEqual([]);

      // Negative 1: paired <style>...</style> inside a single field still fails BOTH validator and codec
      const singleFieldHtmlSpec = structuredClone(spec);
      singleFieldHtmlSpec.Audio.BeatsById['beat-1'].Notes = 'Use <style>body{color:red}</style> here';
      expect(ValidateMediaProjectSpec(singleFieldHtmlSpec).Valid).toBe(false);
      const singleFieldDoc = new Y.Doc();
      try {
        expect(WriteMediaProjectToYDocDetailed(singleFieldDoc, singleFieldHtmlSpec).Written).toBe(false);
      } finally {
        singleFieldDoc.destroy();
      }

      // Negative 2: HTML smuggled inside a JSON object key fails BOTH validator and suggestion/Yjs scanners
      const keySmuggledJson = JSON.stringify({
        SuggestionID: 'sug-key-html',
        '<script>alert(1)</script>': 'harmless value',
      });
      expect(ValidateMediaSuggestionEntry('sug-key-html', keySmuggledJson).length).toBeGreaterThan(0);

      // Negative 3: malformed non-JSON string inserted directly into beatsById or suggestions falls back to raw scan
      const malformedDoc = new Y.Doc();
      try {
        Y.applyUpdate(malformedDoc, Y.encodeStateAsUpdate(doc));
        malformedDoc.getMap<string>(MEDIA_YJS_MAP_NAMES.BeatsById).set(
          'beat-corrupt',
          '{"Notes":"<script>alert(1)</script>',
        );
        const malformedCheck = ValidateMediaYDocState(malformedDoc);
        expect(malformedCheck.Valid).toBe(false);
        expect(malformedCheck.Errors.some((e) => /HTML\/SVG/i.test(e))).toBe(true);
      } finally {
        malformedDoc.destroy();
      }
      const malformedSugErrors = ValidateMediaSuggestionEntry('sug-malformed', '{"ProposedValue":"<svg></svg>');
      expect(malformedSugErrors.length).toBeGreaterThan(0);

      // Negative 4: scalar mediaMeta.Title containing JSON-shaped HTML still fails BOTH validator and codec
      const jsonTitleSpec = structuredClone(spec);
      jsonTitleSpec.Title = '{"a":"<style>","b":"</style>"}';
      expect(ValidateMediaProjectSpec(jsonTitleSpec).Valid).toBe(false);
      const jsonTitleDoc = new Y.Doc();
      try {
        expect(WriteMediaProjectToYDocDetailed(jsonTitleDoc, jsonTitleSpec).Written).toBe(false);
      } finally {
        jsonTitleDoc.destroy();
      }
    } finally {
      doc.destroy();
    }
  });

  it('rejects Y.Text attributes (binary, base64, HTML, scalar) on narration lines and root content, Y.Array _map entries, and Y.XmlText, and allows attribute-removal recovery (F-1)', () => {
    const base = makeAudioFixture();

    const makeBaseDoc = (): Y.Doc => {
      const doc = new Y.Doc();
      expect(WriteMediaProjectToYDoc(doc, base)).toBe(true);
      return doc;
    };

    // 1. Narration line Y.Text attributes: binary (200 KB & 500 KB), base64, HTML/SVG, and scalar
    const narrationPayloads: Array<{ Label: string; AttrKey: string; Value: unknown }> = [
      { Label: 'binary 200 KB Uint8Array', AttrKey: 'bin', Value: new Uint8Array(200_000) },
      { Label: 'binary 500 KB Uint8Array', AttrKey: 'x', Value: new Uint8Array(500_000) },
      { Label: 'base64 data URI', AttrKey: 'img', Value: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==' },
      { Label: 'HTML/SVG script', AttrKey: 'markup', Value: '<svg><script>alert(1)</script></svg>' },
      { Label: 'scalar metadata', AttrKey: 'note', Value: 'hidden-attr' },
    ];

    for (const payload of narrationPayloads) {
      const doc = makeBaseDoc();
      const roundTripDoc = new Y.Doc();
      try {
        const yLine = doc.getMap<Y.Text>(MEDIA_YJS_MAP_NAMES.NarrationLinesById).get('line-1')!;
        yLine.setAttribute(payload.AttrKey, payload.Value);

        const directCheck = ValidateMediaYDocState(doc);
        expect(directCheck.Valid, `direct narration attr (${payload.Label}) must fail`).toBe(false);
        expect(directCheck.Errors.some((e) => e.includes(payload.AttrKey))).toBe(true);

        // Survives encode/apply round-trip and is still rejected on the receiving doc
        Y.applyUpdate(roundTripDoc, Y.encodeStateAsUpdate(doc));
        const roundTripCheck = ValidateMediaYDocState(roundTripDoc);
        expect(roundTripCheck.Valid, `round-trip narration attr (${payload.Label}) must fail`).toBe(false);
      } finally {
        doc.destroy();
        roundTripDoc.destroy();
      }
    }

    // 2. Root Y.Text('content') attributes: binary, base64, HTML — direct, remote-untyped, and AllowEmptySpec
    const contentPayloads: Array<{ Label: string; AttrKey: string; Value: unknown }> = [
      { Label: 'binary 200 KB Uint8Array', AttrKey: 'bin', Value: new Uint8Array(200_000) },
      { Label: 'base64 data URI', AttrKey: 'uri', Value: 'data:audio/mp3;base64,SUQzAwAAAAAA' },
      { Label: 'HTML/SVG script', AttrKey: 'html', Value: '<svg><script>evil()</script></svg>' },
    ];

    for (const payload of contentPayloads) {
      const doc = makeBaseDoc();
      const remoteDoc = new Y.Doc();
      const emptyAttrDoc = new Y.Doc();
      try {
        doc.getText('content').setAttribute(payload.AttrKey, payload.Value);
        expect(ValidateMediaYDocState(doc).Valid, `direct content attr (${payload.Label}) must fail`).toBe(false);

        // Fresh doc never opened 'content' (untyped Y.AbstractType) still rejects it
        Y.applyUpdate(remoteDoc, Y.encodeStateAsUpdate(doc));
        expect(ValidateMediaYDocState(remoteDoc).Valid, `remote content attr (${payload.Label}) must fail`).toBe(false);

        // Empty-spec Media doc with ONLY a content attribute also fails even with AllowEmptySpec: true
        emptyAttrDoc.getText('content').setAttribute(payload.AttrKey, payload.Value);
        expect(
          ValidateMediaYDocState(emptyAttrDoc, { AllowEmptySpec: true }).Valid,
          `AllowEmptySpec content attr (${payload.Label}) must fail`,
        ).toBe(false);
      } finally {
        doc.destroy();
        remoteDoc.destroy();
        emptyAttrDoc.destroy();
      }
    }

    // 3. Y.Array root with non-deleted _map entries (via remote Y.Map update applied to opened Y.Array)
    const mapSourceDoc = new Y.Doc();
    const arrayTargetDoc = makeBaseDoc();
    try {
      mapSourceDoc.getMap('hiddenRoot').set('blob', new Uint8Array(1024));
      arrayTargetDoc.getArray('hiddenRoot');
      Y.applyUpdate(arrayTargetDoc, Y.encodeStateAsUpdate(mapSourceDoc));
      expect(arrayTargetDoc.getArray('hiddenRoot').length).toBe(0);
      const arrCheck = ValidateMediaYDocState(arrayTargetDoc);
      expect(arrCheck.Valid).toBe(false);
      expect(arrCheck.Errors.some((e) => e.includes('hiddenRoot') && e.includes('blob'))).toBe(true);
    } finally {
      mapSourceDoc.destroy();
      arrayTargetDoc.destroy();
    }

    // 4. Y.XmlText inserted into narrationLinesById is rejected
    const xmlDoc = makeBaseDoc();
    try {
      const xmlText = new Y.XmlText();
      xmlText.insert(0, 'ICF xml narration');
      xmlDoc.getMap<unknown>(MEDIA_YJS_MAP_NAMES.NarrationLinesById).set('line-1', xmlText);
      expect(ValidateMediaYDocState(xmlDoc).Valid).toBe(false);
    } finally {
      xmlDoc.destroy();
    }

    // 5. EvaluateMediaYDocRecovery accepts removing poisoned attributes (both single-step and staged multi-attr)
    const poisonedDoc = makeBaseDoc();
    try {
      const yLine = poisonedDoc.getMap<Y.Text>(MEDIA_YJS_MAP_NAMES.NarrationLinesById).get('line-1')!;
      yLine.setAttribute('bigBin', new Uint8Array(500_000));
      yLine.setAttribute('badHtml', '<svg><script>x</script></svg>');
      poisonedDoc.getText('content').setAttribute('contentBin', new Uint8Array(100_000));
      expect(ValidateMediaYDocState(poisonedDoc).Valid).toBe(false);

      // Step 1: removing bigBin from line-1 reduces both StateExcessBytes and RawErrors
      const step1Doc = new Y.Doc();
      Y.applyUpdate(step1Doc, Y.encodeStateAsUpdate(poisonedDoc));
      step1Doc.getMap<Y.Text>(MEDIA_YJS_MAP_NAMES.NarrationLinesById).get('line-1')!.removeAttribute('bigBin');
      expect(EvaluateMediaYDocRecovery(poisonedDoc, step1Doc).IsRecovery).toBe(true);

      // Step 2: removing badHtml from line-1 (while content attribute still exists) reduces RawErrors
      const step2Doc = new Y.Doc();
      Y.applyUpdate(step2Doc, Y.encodeStateAsUpdate(step1Doc));
      step2Doc.getMap<Y.Text>(MEDIA_YJS_MAP_NAMES.NarrationLinesById).get('line-1')!.removeAttribute('badHtml');
      expect(EvaluateMediaYDocRecovery(step1Doc, step2Doc).IsRecovery).toBe(true);

      // Step 3: removing contentBin from content restores full validity
      const step3Doc = new Y.Doc();
      Y.applyUpdate(step3Doc, Y.encodeStateAsUpdate(step2Doc));
      step3Doc.getText('content').removeAttribute('contentBin');
      expect(EvaluateMediaYDocRecovery(step2Doc, step3Doc).IsRecovery).toBe(true);
      expect(ValidateMediaYDocState(step3Doc).Valid).toBe(true);

      // Negative recovery: adding a new attribute while removing an old one is REJECTED
      const swapAttrDoc = new Y.Doc();
      Y.applyUpdate(swapAttrDoc, Y.encodeStateAsUpdate(step2Doc));
      swapAttrDoc.getText('content').removeAttribute('contentBin');
      swapAttrDoc.getText('content').setAttribute('newBad', 'still-bad');
      expect(EvaluateMediaYDocRecovery(step2Doc, swapAttrDoc).IsRecovery).toBe(false);

      step1Doc.destroy();
      step2Doc.destroy();
      step3Doc.destroy();
      swapAttrDoc.destroy();
    } finally {
      poisonedDoc.destroy();
    }
  });

  it('rejects map-key smuggling (base64, HTML, unknown mediaMeta keys, mismatched/long suggestions keys), truncates error keys, and recovers by deletion and rewrite/restore (Cycle 4 F-1)', () => {
    const base = makeAudioFixture();
    const makeBaseDoc = (): Y.Doc => {
      const doc = new Y.Doc();
      expect(WriteMediaProjectToYDoc(doc, base)).toBe(true);
      return doc;
    };

    const bigBase64Key = `data:image/png;base64,${'A'.repeat(513_000)}`;
    const rawBase64Key = 'B'.repeat(512);
    const htmlKey = '<script>alert(1)</script>';
    const prose468Kb = 'ICF regional corridor note. '.repeat(17_150); // ~480 KB plain prose

    // 1. Exact F-1 repro: 513 KB data-URI key in mediaMeta and suggestions must FAIL with truncated errors
    for (const targetMap of [MEDIA_YJS_MAP_NAMES.MediaMeta, MEDIA_YJS_MAP_NAMES.Suggestions] as const) {
      const doc = makeBaseDoc();
      try {
        doc.getMap<string>(targetMap).set(bigBase64Key, '{}');
        const check = ValidateMediaYDocState(doc);
        expect(check.Valid, `513 KB base64 key in ${targetMap} must fail`).toBe(false);
        expect(check.StateByteLength).toBeLessThanOrEqual(MEDIA_YJS_MAX_BYTES);
        expect(check.Errors.some((e) => /base64/i.test(e))).toBe(true);
        // Error messages must truncate huge keys so smuggled blobs never echo into logs or WS control frames
        for (const err of check.Errors) {
          expect(err.length).toBeLessThan(300);
          expect(err).not.toContain('A'.repeat(200));
        }
      } finally {
        doc.destroy();
      }
    }

    // 2. Data-URI, raw-base64, and HTML keys rejected across ALL Media root maps (including beatsById, narrationLinesById, sourcesById, meta)
    const rootMapsToProbe: ReadonlyArray<string> = [
      MEDIA_YJS_MAP_NAMES.MediaMeta,
      MEDIA_YJS_MAP_NAMES.Suggestions,
      MEDIA_YJS_MAP_NAMES.BeatsById,
      MEDIA_YJS_MAP_NAMES.SourcesById,
      'meta',
    ];
    for (const mapName of rootMapsToProbe) {
      for (const badKey of ['data:image/png;base64,iVBORw0KGgo=', rawBase64Key, htmlKey]) {
        const doc = makeBaseDoc();
        try {
          doc.getMap<string>(mapName).set(badKey, '{}');
          const check = ValidateMediaYDocState(doc);
          expect(check.Valid, `bad key "${badKey.slice(0, 24)}" in ${mapName} must fail`).toBe(false);
        } finally {
          doc.destroy();
        }
      }
    }

    // NarrationLinesById also scans keys directly
    const badLineKeyDoc = makeBaseDoc();
    try {
      const yText = new Y.Text();
      yText.insert(0, 'Plain ICF text');
      badLineKeyDoc.getMap<Y.Text>(MEDIA_YJS_MAP_NAMES.NarrationLinesById).set(htmlKey, yText);
      const check = ValidateMediaYDocState(badLineKeyDoc);
      expect(check.Valid).toBe(false);
      expect(check.Errors.some((e) => /HTML\/SVG/i.test(e))).toBe(true);
    } finally {
      badLineKeyDoc.destroy();
    }

    // 3. Unknown mediaMeta keys (including 468 KB plain prose), wrong-kind mediaMeta keys, and wrong-kind root maps fail
    const unknownProseDoc = makeBaseDoc();
    try {
      unknownProseDoc.getMap<string>(MEDIA_YJS_MAP_NAMES.MediaMeta).set('arbitraryHiddenNote', prose468Kb);
      const check = ValidateMediaYDocState(unknownProseDoc);
      expect(check.Valid).toBe(false);
      expect(check.Errors.some((e) => e.includes('disallowed key "arbitraryHiddenNote"'))).toBe(true);
    } finally {
      unknownProseDoc.destroy();
    }

    const crossKindMetaDoc = makeBaseDoc();
    try {
      crossKindMetaDoc.getMap<string>(MEDIA_YJS_MAP_NAMES.MediaMeta).set('VideoStyle', '{"prose":"hidden"}');
      const check = ValidateMediaYDocState(crossKindMetaDoc);
      expect(check.Valid).toBe(false);
      expect(check.Errors.some((e) => e.includes('disallowed key "VideoStyle"'))).toBe(true);
    } finally {
      crossKindMetaDoc.destroy();
    }

    const crossKindMapDoc = makeBaseDoc();
    try {
      crossKindMapDoc.getMap<string>(MEDIA_YJS_MAP_NAMES.IterationsById).set('iter-1', '{"prose":"hidden"}');
      const check = ValidateMediaYDocState(crossKindMapDoc);
      expect(check.Valid).toBe(false);
      expect(check.Errors.some((e) => e.includes("Y.Map('iterationsById')"))).toBe(true);
    } finally {
      crossKindMapDoc.destroy();
    }

    // 4. Suggestions key must match SuggestionID in JSON value and obey MAX_MEDIA_SUGGESTION_ID_LENGTH
    expect(ValidateMediaSuggestionEntry('sug-empty-obj', '{}').length).toBeGreaterThan(0);
    expect(
      ValidateMediaSuggestionEntry('sug-a', JSON.stringify({ SuggestionID: 'sug-b', ProposedValue: 'hi' })).length,
    ).toBeGreaterThan(0);
    const overLongId = 's'.repeat(MAX_MEDIA_SUGGESTION_ID_LENGTH + 1);
    const overLongErrors = ValidateMediaSuggestionEntry(
      overLongId,
      JSON.stringify({ SuggestionID: overLongId, ProposedValue: 'hi' }),
    );
    expect(overLongErrors.length).toBeGreaterThan(0);
    expect(overLongErrors.some((e) => e.includes(`${MAX_MEDIA_SUGGESTION_ID_LENGTH}-character`))).toBe(true);
    expect(overLongErrors.every((e) => e.length < 300)).toBe(true);
    const maxLenId = 's'.repeat(MAX_MEDIA_SUGGESTION_ID_LENGTH);
    expect(
      ValidateMediaSuggestionEntry(maxLenId, JSON.stringify({ SuggestionID: maxLenId, ProposedValue: 'hi' })),
    ).toEqual([]);

    // 5. Recovery by deletion (staged across mediaMeta and suggestions; swapping poisoned keys is rejected)
    const stagedDoc = makeBaseDoc();
    try {
      const b64Key10k = `data:image/png;base64,${'C'.repeat(10_000)}`;
      stagedDoc.getMap<string>(MEDIA_YJS_MAP_NAMES.MediaMeta).set('unknownProse', prose468Kb);
      stagedDoc.getMap<string>(MEDIA_YJS_MAP_NAMES.Suggestions).set(b64Key10k, '{}');
      expect(ValidateMediaYDocState(stagedDoc).Valid).toBe(false);

      const step1 = new Y.Doc();
      Y.applyUpdate(step1, Y.encodeStateAsUpdate(stagedDoc));
      step1.getMap<string>(MEDIA_YJS_MAP_NAMES.MediaMeta).delete('unknownProse');
      expect(EvaluateMediaYDocRecovery(stagedDoc, step1).IsRecovery).toBe(true);
      expect(ValidateMediaYDocState(step1).Valid).toBe(false);

      const step2 = new Y.Doc();
      Y.applyUpdate(step2, Y.encodeStateAsUpdate(step1));
      step2.getMap<string>(MEDIA_YJS_MAP_NAMES.Suggestions).delete(b64Key10k);
      expect(EvaluateMediaYDocRecovery(step1, step2).IsRecovery).toBe(true);
      expect(ValidateMediaYDocState(step2).Valid).toBe(true);

      // Replacing one bad key with another bad key of identical prefix & length is NOT a recovery
      const swapDoc = new Y.Doc();
      Y.applyUpdate(swapDoc, Y.encodeStateAsUpdate(step1));
      swapDoc.getMap<string>(MEDIA_YJS_MAP_NAMES.Suggestions).delete(b64Key10k);
      swapDoc.getMap<string>(MEDIA_YJS_MAP_NAMES.Suggestions).set(`data:image/png;base64,${'C'.repeat(9_999)}D`, '{}');
      expect(EvaluateMediaYDocRecovery(step1, swapDoc).IsRecovery).toBe(false);

      step1.destroy();
      step2.destroy();
      swapDoc.destroy();
    } finally {
      stagedDoc.destroy();
    }

    // 6. Recovery by rewrite / restore (ReplaceNarrationTextObjects: true AND false) deletes unknown mediaMeta keys and invalid suggestions
    const restoreDoc = makeBaseDoc();
    try {
      const validSugJson = JSON.stringify({
        SuggestionID: 'sug-keep-valid',
        ProposedValue: 'Keep this valid ICF suggestion.',
      });
      restoreDoc.getMap<string>(MEDIA_YJS_MAP_NAMES.MediaMeta).set('unknownProse', prose468Kb);
      restoreDoc.getMap<string>(MEDIA_YJS_MAP_NAMES.MediaMeta).set(`data:image/png;base64,${'E'.repeat(1_000)}`, '{}');
      restoreDoc.getMap<string>(MEDIA_YJS_MAP_NAMES.Suggestions).set('sug-keep-valid', validSugJson);
      restoreDoc.getMap<string>(MEDIA_YJS_MAP_NAMES.Suggestions).set('bad-no-id', '{}');
      expect(ValidateMediaYDocState(restoreDoc).Valid).toBe(false);
      expect(Y.encodeStateAsUpdate(restoreDoc).byteLength).toBeGreaterThan(460_000);

      const writeRes = WriteMediaProjectToYDocDetailed(restoreDoc, base, {
        ReplaceNarrationTextObjects: true,
        Origin: 'server-restore',
      });
      expect(writeRes.Written).toBe(true);
      expect(ValidateMediaYDocState(restoreDoc).Valid).toBe(true);
      expect(restoreDoc.getMap<string>(MEDIA_YJS_MAP_NAMES.MediaMeta).has('unknownProse')).toBe(false);
      expect(restoreDoc.getMap<string>(MEDIA_YJS_MAP_NAMES.Suggestions).has('bad-no-id')).toBe(false);
      expect(restoreDoc.getMap<string>(MEDIA_YJS_MAP_NAMES.Suggestions).get('sug-keep-valid')).toBe(validSugJson);
      // 468 KB prose value was GC'd so a subsequent 20 KB narration edit succeeds cleanly
      expect(Y.encodeStateAsUpdate(restoreDoc).byteLength).toBeLessThan(10_000);
      UpdateMediaNarrationLineTextInYDoc(restoreDoc, 'line-1', 'ICF transit update. '.repeat(1_050));
      expect(ValidateMediaYDocState(restoreDoc).Valid).toBe(true);
    } finally {
      restoreDoc.destroy();
    }
  });

  it('rejects unclosed trailing Y.Text ContentFormat markers and nested ContentType items, and repairs poisoned lines on rewrite (Cycle 4 F-2)', () => {
    const base = makeAudioFixture();
    base.Audio.NarrationLinesById['line-1'] = 'Hello from Claire Dubois.';

    const makeBaseDoc = (): Y.Doc => {
      const doc = new Y.Doc();
      expect(WriteMediaProjectToYDoc(doc, base)).toBe(true);
      return doc;
    };

    const poisonWithUnclosedFormat = (yText: Y.Text, attrs: Record<string, unknown>): void => {
      const doc = yText.doc!;
      doc.transact((tr) => {
        yText.insert(yText.length, 'x', attrs);
        for (let item = yText._start; item !== null; item = item.right) {
          if (item.deleted) {
            continue;
          }
          if (item.content instanceof Y.ContentString && item.content.str === 'x') {
            item.delete(tr);
          } else if (item.content instanceof Y.ContentFormat && item.content.value === null) {
            item.delete(tr);
          }
        }
      });
    };

    // 1. Exact F-2 repro: 513 KB base64 hidden inside an unclosed trailing ContentFormat marker
    const clientDoc = makeBaseDoc();
    const serverDoc = new Y.Doc();
    try {
      const clientLine = clientDoc.getMap<Y.Text>(MEDIA_YJS_MAP_NAMES.NarrationLinesById).get('line-1')!;
      poisonWithUnclosedFormat(clientLine, { src: `data:image/png;base64,${'A'.repeat(513_000)}` });
      Y.applyUpdate(serverDoc, Y.encodeStateAsUpdate(clientDoc));

      const serverLine = serverDoc.getMap<Y.Text>(MEDIA_YJS_MAP_NAMES.NarrationLinesById).get('line-1')!;
      expect(serverLine.toString()).toBe('Hello from Claire Dubois.');
      expect(serverLine.getAttributes()).toEqual({});
      expect(serverLine.toDelta()).toEqual([{ insert: 'Hello from Claire Dubois.' }]);

      const check = ValidateMediaYDocState(serverDoc);
      expect(check.Valid).toBe(false);
      expect(check.StateByteLength).toBeLessThanOrEqual(MEDIA_YJS_MAX_BYTES);
      expect(check.Errors.some((e) => e.includes('formatting attributes'))).toBe(true);

      // Rewrite WITHOUT ReplaceNarrationTextObjects repairs the line by replacing the poisoned Y.Text and GC'ing the 513 KB marker
      const repairRes = WriteMediaProjectToYDocDetailed(serverDoc, base);
      expect(repairRes.Written).toBe(true);
      expect(ValidateMediaYDocState(serverDoc).Valid).toBe(true);
      expect(Y.encodeStateAsUpdate(serverDoc).byteLength).toBeLessThan(10_000);
      expect(ReadMediaProjectFromYDoc(serverDoc)).toEqual(base);
    } finally {
      clientDoc.destroy();
      serverDoc.destroy();
    }

    // 2. Non-base64 unclosed ContentFormat ({ bold: true }) and nested Y.Map (ContentType) embed are also rejected
    const boldDoc = makeBaseDoc();
    try {
      const yLine = boldDoc.getMap<Y.Text>(MEDIA_YJS_MAP_NAMES.NarrationLinesById).get('line-1')!;
      poisonWithUnclosedFormat(yLine, { bold: true });
      const check = ValidateMediaYDocState(boldDoc);
      expect(check.Valid).toBe(false);
      expect(check.Errors.some((e) => e.includes('formatting attributes'))).toBe(true);

      // UpdateMediaNarrationLineTextInYDoc replaces the poisoned Y.Text and restores validity
      UpdateMediaNarrationLineTextInYDoc(boldDoc, 'line-1', 'Hello from Claire Dubois, updated.');
      expect(ValidateMediaYDocState(boldDoc).Valid).toBe(true);
    } finally {
      boldDoc.destroy();
    }

    const nestedTypeDoc = makeBaseDoc();
    try {
      const yLine = nestedTypeDoc.getMap<Y.Text>(MEDIA_YJS_MAP_NAMES.NarrationLinesById).get('line-1')!;
      const hiddenMap = new Y.Map<unknown>();
      hiddenMap.set('blob', new Uint8Array(1024));
      yLine.insertEmbed(0, hiddenMap);
      const check = ValidateMediaYDocState(nestedTypeDoc);
      expect(check.Valid).toBe(false);
      expect(check.Errors.some((e) => e.includes('non-string Y.Text items'))).toBe(true);
    } finally {
      nestedTypeDoc.destroy();
    }

    // 3. Unclosed ContentFormat marker on root Y.Text('content') is rejected on both structured and AllowEmptySpec docs
    const contentMarkerDoc = makeBaseDoc();
    const emptyContentMarkerDoc = new Y.Doc();
    try {
      poisonWithUnclosedFormat(contentMarkerDoc.getText('content'), { src: `data:image/png;base64,${'F'.repeat(5_000)}` });
      expect(contentMarkerDoc.getText('content').length).toBe(0);
      expect(ValidateMediaYDocState(contentMarkerDoc).Valid).toBe(false);
      // Rewrite clears unclosed ContentFormat from legacy root 'content' too
      expect(WriteMediaProjectToYDoc(contentMarkerDoc, base)).toBe(true);
      expect(ValidateMediaYDocState(contentMarkerDoc).Valid).toBe(true);

      poisonWithUnclosedFormat(emptyContentMarkerDoc.getText('content'), { src: 'data:image/png;base64,AAAA' });
      expect(ValidateMediaYDocState(emptyContentMarkerDoc, { AllowEmptySpec: true }).Valid).toBe(false);
    } finally {
      contentMarkerDoc.destroy();
      emptyContentMarkerDoc.destroy();
    }
  });
});

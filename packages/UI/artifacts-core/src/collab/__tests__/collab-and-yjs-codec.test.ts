import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import * as awarenessProtocol from 'y-protocols/awareness';
import {
  ComposeDocumentSegments,
  ComputeDocumentWordDiff,
  ComputeDocumentWordStats,
  ExtractAnchoredCommentMentions,
  ExtractDocumentOutline,
  FilterDocumentSlashCommands,
  ParseDocumentSegments,
  SanitizeAwarenessColor,
} from '../collab-helpers.js';
import {
  ApplyMinimalTextDiffToYText,
  DecodeCollaborationBinaryFrame,
  EncodeAwarenessUpdateFrame,
  EncodeYjsSyncStep1Frame,
  EncodeYjsUpdateFrame,
  ExtractCollaboratorsFromAwareness,
  HydrateYDocFromRoomResetPayload,
  PopulateSlideDeckCrdt,
  PopulateSpreadsheetCrdt,
  ReadEffectiveContentFromYDoc,
  ReconstructSlideDeckJsonFromCrdt,
  ReconstructWorkbookJsonFromCrdt,
  UpdateSlideInYDoc,
  UpdateSpreadsheetCellInYDoc,
} from '../yjs-crdt-codec.js';
import { GetDefaultSlideDeckEngine } from '../../slides/slide-deck-engine.js';
import { GetDefaultSpreadsheetEngine } from '../../sheets/spreadsheet-engine.js';

describe('collab-helpers & yjs-crdt-codec (L0 pure)', () => {
  it('sanitizes awareness colors and extracts @mentions while ignoring email addresses', () => {
    expect(SanitizeAwarenessColor('#2563eb')).toBe('#2563eb');
    expect(SanitizeAwarenessColor('var(--mj-brand-primary)')).toBe('var(--mj-brand-primary)');
    expect(SanitizeAwarenessColor('url(https://evil.example/beacon)')).toBe('var(--mj-brand-primary)');

    expect(
      ExtractAnchoredCommentMentions('Hey @research-agent check alice@example.com and (@analyst)'),
    ).toEqual(['research-agent', 'analyst']);
  });

  it('preserves masthead markers, original lines and artwork independently of surrounding prose', () => {
    const lines = [
      'Before', '  <!-- icf-masthead:start -->', '```svg', '<svg><title>Report masthead</title></svg>',
      '```', '<!-- icf-masthead:end -->', 'After',
    ];
    const md = lines.join('\n');
    const segments = ParseDocumentSegments(md);
    expect(segments.map(s => [s.StartLine, s.EndLine])).toEqual([[1, 1], [2, 2], [3, 5], [6, 6], [7, 7]]);
    expect(segments[1]).toMatchObject({ Kind: 'comment', RawMarkdown: lines[1] + '\n' });
    expect(ComposeDocumentSegments(md, segments, segments.map(s => s.RawMarkdown))).toBe(md);
    expect(ComputeDocumentWordStats(md).Words).toBe(2);
  });

  it('keeps multiline markers and fenced directives atomic even with CRLF and longer closers', () => {
    const marker = '  <!-- note\r\n\r\n:::mj-block\r\n{"Kind":"EntityView","BlockID":"hidden"}\r\n:::\r\n  -->  \r\n';
    const md = 'Before\r\n' + marker + '````SVG figure=1\r\n```\r\n<svg/>\r\n`````\r\nAfter';
    const segments = ParseDocumentSegments(md);
    expect(segments.map(s => s.BlockKind)).toEqual(['paragraph', 'comment', 'code', 'paragraph']);
    expect(segments[1].RawMarkdown).toBe(marker);
    expect(segments[2].Fence?.Code).toContain('```');
    expect(ComposeDocumentSegments(md, segments, [...segments.slice(0, 3).map(s => s.RawMarkdown), 'Changed']))
      .toBe(md.replace('After', 'Changed'));
    expect(ComputeDocumentWordStats(md)).toMatchObject({ Words: 2, LiveBlocks: 0 });
  });

  it('parses document segments, outline, word stats, slash commands, and word-level redlines', () => {
    const md = [
      '# Executive Summary',
      '',
      'Growth accelerated this quarter.',
      '',
      ':::mj-block',
      JSON.stringify({ BlockID: 'b1', Kind: 'EntityView', Mode: 'Live', EntityName: 'Accounts', Title: 'Top Accounts' }),
      ':::',
    ].join('\n');

    const segments = ParseDocumentSegments(md);
    expect(segments.some((s) => s.BlockKind === 'heading' && s.HeadingText === 'Executive Summary')).toBe(true);
    expect(segments.some((s) => s.Kind === 'mj-block' && s.SegmentID === 'b1')).toBe(true);

    const outline = ExtractDocumentOutline(md);
    expect(outline).toHaveLength(2);
    expect(outline[1].Title).toBe('Top Accounts');

    const stats = ComputeDocumentWordStats(md);
    expect(stats.LiveBlocks).toBe(1);
    expect(stats.Words).toBeGreaterThan(4);

    expect(FilterDocumentSlashCommands('table').some((c) => c.Command === '/table')).toBe(true);
    expect(FilterDocumentSlashCommands('', false).some((c) => c.Command === '/ai')).toBe(false);

    const wordDiff = ComputeDocumentWordDiff('Revenue grew 10% YoY', 'Revenue grew 25% YoY');
    expect(wordDiff.Hunks).toHaveLength(1);
    expect(wordDiff.Hunks[0].AcceptedMarkdown).toBe('Revenue grew 25% YoY');
    expect(wordDiff.Hunks[0].RejectedProposedMarkdown).toBe('Revenue grew 10% YoY');
  });

  it('syncs Yjs docs via binary frames, extracts awareness collaborators, and hydrates room-reset payloads', () => {
    const docA = new Y.Doc();
    const docB = new Y.Doc();
    const awarenessA = new awarenessProtocol.Awareness(docA);
    const awarenessB = new awarenessProtocol.Awareness(docB);

    awarenessA.setLocalStateField('user', {
      userId: 'u1',
      name: 'Alice',
      color: '#16a34a',
      canEdit: true,
    });

    docA.transact(() => {
      ApplyMinimalTextDiffToYText(docA.getText('content'), '# Hello World');
    }, 'local');

    const syncStep1 = EncodeYjsSyncStep1Frame(docB);
    const step1Result = DecodeCollaborationBinaryFrame(syncStep1, docA, awarenessA);
    expect(step1Result.Kind).toBe('sync');
    if (step1Result.Kind === 'sync' && step1Result.ReplyFrame) {
      DecodeCollaborationBinaryFrame(step1Result.ReplyFrame, docB, awarenessB);
    }
    expect(ReadEffectiveContentFromYDoc(docB, true)).toBe('# Hello World');

    const awarenessFrame = EncodeAwarenessUpdateFrame(awarenessA, [awarenessA.clientID]);
    DecodeCollaborationBinaryFrame(awarenessFrame, docB, awarenessB);
    const collaborators = ExtractCollaboratorsFromAwareness(awarenessB);
    expect(collaborators.some((c) => c.Name === 'Alice' && c.Color === '#16a34a')).toBe(true);

    // Room reset hydration from base64 binary Yjs state
    const stateUpdate = Y.encodeStateAsUpdate(docA);
    const base64State = Buffer.from(stateUpdate).toString('base64');
    const resetDoc = new Y.Doc();
    expect(HydrateYDocFromRoomResetPayload(resetDoc, base64State)).toBe(true);
    expect(resetDoc.getText('content').toString()).toBe('# Hello World');

    // Incremental update frame
    const incFrame = EncodeYjsUpdateFrame(stateUpdate);
    const docC = new Y.Doc();
    const awarenessC = new awarenessProtocol.Awareness(docC);
    DecodeCollaborationBinaryFrame(incFrame, docC, awarenessC);
    expect(docC.getText('content').toString()).toBe('# Hello World');

    awarenessA.destroy();
    awarenessB.destroy();
    awarenessC.destroy();
    docA.destroy();
    docB.destroy();
    docC.destroy();
    resetDoc.destroy();
  });

  it('round-trips SlideDeckSpec and WorkbookSpec through Yjs structured CRDT maps', () => {
    const deckEngine = GetDefaultSlideDeckEngine();
    const deck = deckEngine.CreateDefaultDeck('CRDT Deck');
    const slideDoc = new Y.Doc();
    PopulateSlideDeckCrdt(slideDoc, deckEngine.SerializeDeckSpec(deck));
    const editedSlide = { ...deck.Slides[0], Title: 'CRDT Updated Title' };
    UpdateSlideInYDoc(slideDoc, editedSlide, deck, true);
    const reconstructedDeck = ReconstructSlideDeckJsonFromCrdt(slideDoc);
    expect(reconstructedDeck).toContain('CRDT Updated Title');
    slideDoc.destroy();

    const sheetEngine = GetDefaultSpreadsheetEngine();
    const wb = sheetEngine.CreateEmptyWorkbook('CRDT Workbook');
    const ws = wb.Worksheets[0];
    const row1 = ws.Rows[0];
    const col1 = ws.Columns[0];
    ws.Cells['A1'] = { Address: 'A1', RowID: row1.RowID, ColumnID: col1.ColumnID, RawValue: 100 };
    sheetEngine.EvaluateWorkbook(wb);

    const sheetDoc = new Y.Doc();
    PopulateSpreadsheetCrdt(sheetDoc, sheetEngine.SerializeWorkbook(wb));
    UpdateSpreadsheetCellInYDoc(
      sheetDoc,
      ws.SheetID,
      { Address: 'A1', RowID: row1.RowID, ColumnID: col1.ColumnID, RawValue: 420 },
      wb,
      true,
    );
    const reconstructedWbJson = ReconstructWorkbookJsonFromCrdt(sheetDoc);
    expect(reconstructedWbJson).toContain('420');
    sheetDoc.destroy();
  });
});

import { describe, expect, it } from 'vitest';
import {
  ApplyThreadResolvedState,
  BuildArtifactSuggestionCardSummary,
  ParseAnchorMetadataRecord,
  ReadThreadResolvedState,
  type MutableConversationResolution,
} from './artifact-comment-sync.util';

describe('artifact-comment-sync.util', () => {
  describe('ParseAnchorMetadataRecord', () => {
    it('returns {} for null, empty, malformed, or array JSON values', () => {
      expect(ParseAnchorMetadataRecord(null)).toEqual({});
      expect(ParseAnchorMetadataRecord(undefined)).toEqual({});
      expect(ParseAnchorMetadataRecord('   ')).toEqual({});
      expect(ParseAnchorMetadataRecord('{not valid json')).toEqual({});
      expect(ParseAnchorMetadataRecord('["a","b"]')).toEqual({});
    });

    it('parses plain anchor metadata objects cleanly', () => {
      const parsed = ParseAnchorMetadataRecord(
        JSON.stringify({
          status: 'Open',
          blockId: 'blk-7',
          restrictedFields: ['Salary', 'SSN'],
        }),
      );
      expect(parsed).toEqual({
        status: 'Open',
        blockId: 'blk-7',
        restrictedFields: ['Salary', 'SSN'],
      });
    });
  });

  describe('ReadThreadResolvedState', () => {
    it('treats IsResolved, IsArchived, or meta.status === "Resolved" as resolved', () => {
      expect(ReadThreadResolvedState({ IsResolved: false, IsArchived: false }, null)).toBe(false);
      expect(
        ReadThreadResolvedState({ IsResolved: false, IsArchived: false }, { status: 'Open' }),
      ).toBe(false);
      expect(ReadThreadResolvedState({ IsResolved: true, IsArchived: false }, null)).toBe(true);
      expect(ReadThreadResolvedState({ IsResolved: false, IsArchived: true }, null)).toBe(true);
      expect(
        ReadThreadResolvedState({ IsResolved: false, IsArchived: false }, { status: 'Resolved' }),
      ).toBe(true);
    });
  });

  describe('ApplyThreadResolvedState', () => {
    it('updates both IsResolved and AnchorMetadata.status while preserving restrictedFields and sibling keys', () => {
      const conv: MutableConversationResolution = {
        IsResolved: false,
        AnchorMetadata: JSON.stringify({
          status: 'Open',
          blockId: 'block-10',
          quote: 'Revenue grew 18%',
          restrictedFields: ['Margin', 'Forecast'],
          sheetId: 'sheet-1',
        }),
      };

      ApplyThreadResolvedState(conv, true);
      expect(conv.IsResolved).toBe(true);
      expect(JSON.parse(conv.AnchorMetadata ?? '{}')).toEqual({
        status: 'Resolved',
        blockId: 'block-10',
        quote: 'Revenue grew 18%',
        restrictedFields: ['Margin', 'Forecast'],
        sheetId: 'sheet-1',
      });

      ApplyThreadResolvedState(conv, false);
      expect(conv.IsResolved).toBe(false);
      expect(JSON.parse(conv.AnchorMetadata ?? '{}')).toEqual({
        status: 'Open',
        blockId: 'block-10',
        quote: 'Revenue grew 18%',
        restrictedFields: ['Margin', 'Forecast'],
        sheetId: 'sheet-1',
      });
    });

    it('initializes clean AnchorMetadata JSON when previously null or corrupted', () => {
      const conv: MutableConversationResolution = {
        IsResolved: false,
        AnchorMetadata: null,
      };
      ApplyThreadResolvedState(conv, true);
      expect(conv.IsResolved).toBe(true);
      expect(JSON.parse(conv.AnchorMetadata ?? '{}')).toEqual({ status: 'Resolved' });

      conv.AnchorMetadata = 'corrupted';
      ApplyThreadResolvedState(conv, false);
      expect(conv.IsResolved).toBe(false);
      expect(JSON.parse(conv.AnchorMetadata ?? '{}')).toEqual({ status: 'Open' });
    });
  });

  describe('BuildArtifactSuggestionCardSummary', () => {
    it('classifies Insert, Delete, Replace, and No change accurately', () => {
      expect(BuildArtifactSuggestionCardSummary('', 'New paragraph')).toEqual({
        HasChange: true,
        OriginalPreview: '',
        ProposedPreview: 'New paragraph',
        ChangeKind: 'Insert',
      });

      expect(BuildArtifactSuggestionCardSummary('Old text', '')).toEqual({
        HasChange: true,
        OriginalPreview: 'Old text',
        ProposedPreview: '',
        ChangeKind: 'Delete',
      });

      expect(BuildArtifactSuggestionCardSummary('Old\n  text', 'New\ttext')).toEqual({
        HasChange: true,
        OriginalPreview: 'Old text',
        ProposedPreview: 'New text',
        ChangeKind: 'Replace',
      });

      expect(BuildArtifactSuggestionCardSummary('  Same  ', 'Same')).toEqual({
        HasChange: false,
        OriginalPreview: 'Same',
        ProposedPreview: 'Same',
        ChangeKind: 'No change',
      });
    });

    it('truncates long previews with an ellipsis at maxPreviewChars', () => {
      const summary = BuildArtifactSuggestionCardSummary('Short', 'A very long proposed sentence here', 12);
      expect(summary.ProposedPreview.endsWith('…')).toBe(true);
      expect(summary.ProposedPreview.length).toBeLessThanOrEqual(12);
    });
  });
});

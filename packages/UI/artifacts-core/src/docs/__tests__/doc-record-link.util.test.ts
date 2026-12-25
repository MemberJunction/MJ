import { describe, expect, it } from 'vitest';
import {
  DOC_LINK_PREVIEW_HREF_READABLE,
  DOC_LINK_PREVIEW_HREF_UNREADABLE,
  ExtractDocRecordLinksPure,
  FindActiveDocLinkTrigger,
  RenderDocRecordLinkChipHtml,
  ReplaceDocLinkTriggerWithToken,
  ReplaceDocRecordLinksWithChipHtml,
  ReplaceDocRecordLinksWithPreviewMarkdown,
  StripDocRecordLinksToPlainTextPure,
} from '../doc-record-link.util.js';

describe('doc-record-link.util (L0 pure)', () => {
  const accountToken =
    '@{"_mode":"mention","type":"record","entityName":"Accounts","name":"Acme Corp","id":"ACC-123"}';
  const artifactToken =
    '@{"_mode":"mention","type":"record","entityName":"MJ: Artifacts","name":"Q4 Plan","keys":{"ID":"ART-999"}}';

  it('extracts durable record-mention tokens while skipping fenced and inline code', () => {
    const md = [
      `See ${accountToken} and inline \`${artifactToken}\`.`,
      '```json',
      artifactToken,
      '```',
      `Final ref: ${artifactToken}`,
    ].join('\n');

    const links = ExtractDocRecordLinksPure(md);
    expect(links).toHaveLength(2);
    expect(links[0].EntityName).toBe('Accounts');
    expect(links[0].Label).toBe('Acme Corp');
    expect(links[0].Keys).toEqual({ ID: 'ACC-123' });
    expect(links[1].EntityName).toBe('MJ: Artifacts');
    expect(links[1].Label).toBe('Q4 Plan');
  });

  it('strips record-mention tokens to stored display labels for plain-text/DOCX export', () => {
    const md = `Account ${accountToken} linked to ${artifactToken}.`;
    expect(StripDocRecordLinksToPlainTextPure(md)).toBe('Account Acme Corp linked to Q4 Plan.');
  });

  it('renders readable vs unreadable preview markdown links and HTML chips', () => {
    const md = `Open ${accountToken}`;
    const previewReadable = ReplaceDocRecordLinksWithPreviewMarkdown(md, () => 'readable');
    expect(previewReadable).toContain(DOC_LINK_PREVIEW_HREF_READABLE);
    expect(previewReadable).toContain('[Acme Corp](');

    const previewUnreadable = ReplaceDocRecordLinksWithPreviewMarkdown(md, () => 'unreadable');
    expect(previewUnreadable).toContain(DOC_LINK_PREVIEW_HREF_UNREADABLE);

    const links = ExtractDocRecordLinksPure(md);
    const chipHtml = RenderDocRecordLinkChipHtml(links[0], 'readable', { Editable: true });
    expect(chipHtml).toContain('mj-doc-link-chip--readable');
    expect(chipHtml).toContain('contenteditable="false"');

    const replacedHtml = ReplaceDocRecordLinksWithChipHtml(md, () => 'unreadable');
    expect(replacedHtml).toContain('mj-doc-link-chip--unreadable');
    expect(replacedHtml).toContain('aria-disabled="true"');
  });

  it('detects and replaces active [[ trigger sequences', () => {
    expect(FindActiveDocLinkTrigger('Review [[Acme')).toEqual({ TriggerStart: 7, Query: 'Acme' });
    expect(FindActiveDocLinkTrigger('Closed [[Acme]]')).toBeNull();
    expect(FindActiveDocLinkTrigger('Line 1 [[Acme\nLine 2')).toBeNull();
    expect(ReplaceDocLinkTriggerWithToken('Review [[Acme', 'Acme', accountToken)).toBe(
      `Review ${accountToken}`,
    );
  });
});

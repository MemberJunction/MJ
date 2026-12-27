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

  it('regression F-1: parses literal ConversationUtility.CreateRecordLink tokens with sibling ID, composite keys, and reserved-name keys', () => {
    // Literal ConversationUtility.CreateRecordLink output puts non-reserved PKs as sibling fields
    const publicDocToken =
      '@{"_mode":"mention","type":"record","entityName":"MJ: Artifacts","name":"Public Doc","ID":"aaa-1"}';
    const secretDocToken =
      '@{"_mode":"mention","type":"record","entityName":"MJ: Artifacts","name":"Secret Doc","ID":"bbb-2"}';
    const compositeKeyToken =
      '@{"_mode":"mention","type":"record","entityName":"Order Lines","name":"Line 2","OrderID":"ORD-100","LineNo":2}';
    const reservedKeyToken =
      '@{"_mode":"mention","type":"record","entityName":"Weird","name":"Row","ID":"1","keys":{"type":"x","name":"pk-name"}}';

    const md = `Compare ${publicDocToken} with ${secretDocToken}, ${compositeKeyToken}, and ${reservedKeyToken}.`;
    const links = ExtractDocRecordLinksPure(md);
    expect(links).toHaveLength(4);

    // Distinct records of the same entity MUST get distinct KeySignatures
    expect(links[0].Keys).toEqual({ ID: 'aaa-1' });
    expect(links[0].KeySignature).toBe('mj: artifacts|ID=aaa-1');
    expect(links[1].Keys).toEqual({ ID: 'bbb-2' });
    expect(links[1].KeySignature).toBe('mj: artifacts|ID=bbb-2');
    expect(links[0].KeySignature).not.toBe(links[1].KeySignature);

    // Composite key siblings preserved
    expect(links[2].Keys).toEqual({ OrderID: 'ORD-100', LineNo: 2 });
    expect(links[2].KeySignature).toBe('order lines|LineNo=2&OrderID=ord-100');

    // Reserved PK names inside nested `keys` merged with non-reserved sibling `ID`
    expect(links[3].Keys).toEqual({ type: 'x', name: 'pk-name', ID: '1' });
    expect(links[3].KeySignature).toBe('weird|ID=1&name=pk-name&type=x');

    // Access map keyed by KeySignature must distinguish Public Doc (readable) from Secret Doc (unreadable)
    const accessBySig = new Map<string, 'readable' | 'unreadable'>([
      [links[0].KeySignature, 'readable'],
      [links[1].KeySignature, 'unreadable'],
    ]);
    const preview = ReplaceDocRecordLinksWithPreviewMarkdown(
      `See ${publicDocToken} and ${secretDocToken}`,
      (link) => accessBySig.get(link.KeySignature) ?? 'unreadable',
    );
    expect(preview).toContain(`[Public Doc](${DOC_LINK_PREVIEW_HREF_READABLE}${encodeURIComponent('mj: artifacts|ID=aaa-1')}`);
    expect(preview).toContain(`[Secret Doc](${DOC_LINK_PREVIEW_HREF_UNREADABLE}${encodeURIComponent('mj: artifacts|ID=bbb-2')}`);
  });
});

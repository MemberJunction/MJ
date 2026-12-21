import { describe, expect, it } from 'vitest';
import {
  BuildSampleMergeDataJson,
  BuildSendTestMessageInput,
  ExtractMergeVariables,
  FormatMergeToken,
  FormatSendTestResultHeadline,
  IsComplianceMergeToken,
  RenderSafeSamplePreview,
  ResolveDefaultTestPreviewTab,
  SanitizePreviewLinkUrl,
} from './comms-template-test.helpers';

describe('comms-template-test.helpers', () => {
  it('extracts unique sorted merge variables from strings and arrays', () => {
    expect(ExtractMergeVariables('Hi {{ FirstName }}, click {{UnsubscribeUrl}} and {{FirstName}}!')).toEqual([
      'FirstName',
      'UnsubscribeUrl',
    ]);
    expect(ExtractMergeVariables(['Hello {{LastName}}', null, 'Visit {{Company}}'])).toEqual([
      'Company',
      'LastName',
    ]);
  });

  it('strips HTML/script/style tags and substitutes sample values in safe previews', () => {
    const html = '<style>.x{color:red}</style><script>alert(1)</script   ><p>Hi {{FirstName}} at {{UnknownToken}}!</p><br/>Bye';
    const preview = RenderSafeSamplePreview(html);
    expect(preview).not.toContain('<script>');
    expect(preview).not.toContain('alert(1)');
    expect(preview).toContain('Hi Alex at [UnknownToken]!');
    expect(preview).toContain('Bye');
  });

  it('handles repeated unclosed <style and <script tags in linear time without backtracking', () => {
    const repeatedUnclosed = 'Start ' + '<script>'.repeat(10_000) + '<style>'.repeat(10_000);
    const t0 = performance.now();
    const preview = RenderSafeSamplePreview(repeatedUnclosed);
    const elapsedMs = performance.now() - t0;
    expect(preview).toBe('Start');
    expect(elapsedMs).toBeLessThan(200);

    const noCloseBracket = 'Hello {{FirstName}} ' + '<style'.repeat(10_000);
    expect(RenderSafeSamplePreview(noCloseBracket)).toBe('Hello Alex');
  });

  it('builds sample merge data JSON with sensible defaults', () => {
    expect(JSON.parse(BuildSampleMergeDataJson([]))).toEqual({ FirstName: 'Alex' });
    expect(JSON.parse(BuildSampleMergeDataJson(['FirstName', 'OrderCode']))).toEqual({
      FirstName: 'Alex',
      OrderCode: 'Sample OrderCode',
    });
  });

  it('identifies compliance tokens and formats merge tokens', () => {
    expect(IsComplianceMergeToken('UnsubscribeUrl')).toBe(true);
    expect(IsComplianceMergeToken('preferencecenterurl')).toBe(true);
    expect(IsComplianceMergeToken('FirstName')).toBe(false);
    expect(FormatMergeToken('FirstName')).toBe('{{FirstName}}');
  });

  it('builds SendTestMessage inputs cleanly for custom and template modes', () => {
    const templateInput = BuildSendTestMessageInput({
      Mode: 'Preview',
      ToAddress: '  to@example.com ',
      FromAddress: ' from@example.com ',
      MessageClass: 'Marketing',
      CheckComplianceGate: true,
      SenderID: 'sender-1',
      ProviderID: 'prov-1',
      ContentMode: 'template',
      TemplateID: 'tpl-1',
      TemplateDataJSON: ' {"FirstName":"Ada"} ',
      Subject: ' Override ',
      Body: 'ignored',
      HTMLBody: '<p>ignored</p>',
    });
    expect(templateInput).toEqual({
      Mode: 'Preview',
      ToAddress: 'to@example.com',
      FromAddress: 'from@example.com',
      MessageClass: 'Marketing',
      CheckComplianceGate: true,
      SenderID: 'sender-1',
      ProviderID: 'prov-1',
      TemplateID: 'tpl-1',
      Subject: 'Override',
      TemplateDataJSON: '{"FirstName":"Ada"}',
    });

    const customInput = BuildSendTestMessageInput({
      Mode: 'Send',
      ToAddress: 'to@example.com',
      MessageClass: 'Transactional',
      CheckComplianceGate: false,
      ContentMode: 'custom',
      Subject: 'Hello',
      Body: 'Plain',
      HTMLBody: '   ',
    });
    expect(customInput).toEqual({
      Mode: 'Send',
      ToAddress: 'to@example.com',
      MessageClass: 'Transactional',
      CheckComplianceGate: false,
      Subject: 'Hello',
      Body: 'Plain',
    });
  });

  it('formats result headlines and picks the default preview tab', () => {
    expect(FormatSendTestResultHeadline(null)).toBe('');
    expect(FormatSendTestResultHeadline({ Success: false, Mode: 'Send', ComplianceBlocked: true })).toBe(
      'Blocked by Compliance Gate',
    );
    expect(FormatSendTestResultHeadline({ Success: false, Mode: 'Send' })).toBe('Test Message Failed');
    expect(FormatSendTestResultHeadline({ Success: true, Mode: 'Preview' })).toBe('Rendered Preview Ready');
    expect(FormatSendTestResultHeadline({ Success: true, Mode: 'DryRun' })).toBe(
      'Dry-Run Completed (No External Delivery)',
    );
    expect(FormatSendTestResultHeadline({ Success: true, Mode: 'Send', ToAddress: 'a@b.com' })).toBe(
      'Test Message Sent to a@b.com',
    );
    expect(ResolveDefaultTestPreviewTab({ Success: true, Mode: 'Preview', RenderedHTMLBody: '<p>Hi</p>' })).toBe(
      'html-rendered',
    );
    expect(ResolveDefaultTestPreviewTab({ Success: true, Mode: 'Preview', RenderedBody: 'Hi' })).toBe('text');
  });

  it('includes PreviewEntityID and PreviewRecordID only when both are provided, and sanitizes preview link URLs', () => {
    const withPerson = BuildSendTestMessageInput({
      Mode: 'Preview',
      ToAddress: 'tester@example.com',
      MessageClass: 'Marketing',
      CheckComplianceGate: false,
      ContentMode: 'template',
      TemplateID: 'tpl-1',
      Subject: '',
      Body: '',
      HTMLBody: '',
      PreviewEntityID: ' ent-1 ',
      PreviewRecordID: ' rec-1 ',
    });
    expect(withPerson.PreviewEntityID).toBe('ent-1');
    expect(withPerson.PreviewRecordID).toBe('rec-1');

    const partialPerson = BuildSendTestMessageInput({
      Mode: 'Preview',
      ToAddress: 'tester@example.com',
      MessageClass: 'Marketing',
      CheckComplianceGate: false,
      ContentMode: 'custom',
      Subject: 'Hi',
      Body: 'Hello',
      HTMLBody: '',
      PreviewEntityID: 'ent-1',
      PreviewRecordID: '',
    });
    expect(partialPerson.PreviewEntityID).toBeUndefined();
    expect(partialPerson.PreviewRecordID).toBeUndefined();

    expect(SanitizePreviewLinkUrl('https://api.example.com/comms/preview/unsubscribe?senderId=1')).toBe(
      'https://api.example.com/comms/preview/unsubscribe?senderId=1',
    );
    expect(SanitizePreviewLinkUrl('javascript:alert(1)')).toBe('');
    expect(SanitizePreviewLinkUrl('not a url')).toBe('');
    expect(SanitizePreviewLinkUrl(undefined)).toBe('');
  });
});

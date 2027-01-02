import { describe, expect, it } from 'vitest';
import {
    SanitizeInboxMessageBody,
    SanitizeInboxSnippet,
    StripHtmlToCleanPlainText,
} from '@/inbox/inbox-text-sanitizer';

describe('inbox-text-sanitizer', () => {
    it('strips Substack & PitchBook bracketed tracking-pixel URLs from snippets', () => {
        const substack =
            '[https://eotrx.substackcdn.com/o/5884563aa28b2def/p.gif?token=eyJtljoiPDlwMjcwMTAyMTMzMTU2LjMuODFkZWFIZDJhMWQxMmU5N0BtZy1kMC5zdWJzdGFjay5jb20+Il0] The More AI Can Build, the More Trust Is Worth';
        expect(SanitizeInboxSnippet(substack)).toBe('The More AI Can Build, the More Trust Is Worth');

        const truncatedPitchBook =
            '[https://url6380.news.pitchbook.com/wf/open?upn=u001.UdQIRHETcs5SwuC9m-2Bm3tCq9x...';
        expect(SanitizeInboxSnippet(truncatedPitchBook)).toBe('');
    });

    it('strips inline [cid:...] attachment tokens from SharePoint snippets', () => {
        const sharepoint =
            'File Expired And Deleted Icon [cid:a99fb3aa-c85b-4a38-b988-2c44eb6a37e4@namprd11.prod.outlook.com] Recording expired';
        expect(SanitizeInboxSnippet(sharepoint)).toBe('File Expired And Deleted Icon Recording expired');
    });

    it('strips multiline wrapped tracking-pixel URLs from email bodies while preserving prose & paragraphs', () => {
        const rawBody = [
            '[https://eotrx.substackcdn.com/o/',
            '5884563aa28b2def/p.gif?',
            'token=eyJtljoiPDlwMjcwMTAyMTMzMTU2LjMuODFk',
            'ZWFIZDJhMWQxMmU5N0BtZy1kMC5zdWJzdGFjay5jb20+]',
            '',
            'The More AI Can Build, the More Trust Is Worth',
            '',
            'Read the full analysis at https://example.com/report.',
        ].join('\n');

        const clean = SanitizeInboxMessageBody(rawBody);
        expect(clean).not.toContain('substackcdn.com');
        expect(clean).not.toContain('token=');
        expect(clean).toContain('The More AI Can Build, the More Trust Is Worth');
        expect(clean).toContain('Read the full analysis at https://example.com/report.');
    });

    it('falls back to sanitized BodyHTML when BodyPlainText only contains tracking tokens', () => {
        const rawPlain =
            '[https://url6380.news.pitchbook.com/wf/open?upn=u001.UdQIRHETcs5SwuC9m-2Bm3tCq9x]';
        const rawHtml =
            '<html><head><style>.hidden{display:none}</style></head><body>' +
            '<div style="display:none">Preheader spacer &zwnj;&nbsp;</div>' +
            '<img src="https://eotrx.substackcdn.com/o/pixel.gif" />' +
            '<p>Eight predictions for 2027.</p>' +
            '<p>Private markets &amp; AI infrastructure lead growth.</p>' +
            '</body></html>';

        const clean = SanitizeInboxMessageBody(rawPlain, rawHtml);
        expect(clean).toBe('Eight predictions for 2027.\nPrivate markets & AI infrastructure lead growth.');
    });

    it('strips zero-width spacer floods and decodes HTML entities cleanly', () => {
        const noisy = 'Hello\u034f\u200c\u200b&nbsp;World &mdash; Q1 &ldquo;Update&rdquo;';
        expect(StripHtmlToCleanPlainText(noisy)).toBe('Hello World — Q1 “Update”');
    });

    it('handles malformed, out-of-range, and surrogate numeric HTML entities without throwing RangeError', () => {
        const untrusted = '<p>Safe &#9999999; &#xFFFFFF; &#xD800; &#xDFFF; &#12ab; &lt;div&gt; text</p>';
        const clean = StripHtmlToCleanPlainText(untrusted);
        expect(clean).toContain('Safe');
        expect(clean).toContain('<div>');
        expect(clean).toContain('text');
    });
});

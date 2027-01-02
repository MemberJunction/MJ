import { describe, expect, it } from 'vitest';
import {
    SanitizeInboxMessageBody,
    SanitizeInboxSnippet,
    StripHtmlToCleanPlainText,
} from '@/inbox/inbox-text-sanitizer';
import { MapUnifiedInboxMessageRow } from '@/data/services/unified-inbox';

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

    describe('Blocker 3 regressions: preserves legitimate URLs, emojis, code tokens, visible HTML, and outbound bodies', () => {
        it('preserves verification links, docs links, /open/123, and long >60-char meeting URLs in complete messages', () => {
            expect(SanitizeInboxMessageBody('Confirm https://example.org/verify?token=abc')).toBe(
                'Confirm https://example.org/verify?token=abc',
            );
            expect(SanitizeInboxMessageBody('Docs [https://example.org/help]')).toBe(
                'Docs [https://example.org/help]',
            );
            expect(SanitizeInboxMessageBody('https://example.org/open/123')).toBe(
                'https://example.org/open/123',
            );
            const meetingInvite =
                'Join Zoom: https://us02web.zoom.us/j/89123456789?pwd=LongMeetingPasswordToken1234567890abcdef';
            expect(SanitizeInboxMessageBody(meetingInvite)).toBe(meetingInvite);
        });

        it('preserves code parentheses and empty brackets (foo() and [])', () => {
            const msg = 'Call foo() then use []';
            expect(SanitizeInboxMessageBody(msg)).toBe(msg);
            expect(SanitizeInboxSnippet(msg)).toBe(msg);
        });

        it('preserves Unicode ZWJ emojis like 👨‍👩‍👧‍👦 across body, snippet, and HTML cleanup', () => {
            const emojiText = 'Family 👨‍👩‍👧‍👦';
            expect(SanitizeInboxMessageBody(emojiText)).toBe(emojiText);
            expect(SanitizeInboxSnippet(emojiText)).toBe(emojiText);
            expect(StripHtmlToCleanPlainText(`<p>${emojiText}</p>`)).toBe(emojiText);
        });

        it('never strips visible HTML with opacity:0.9 while still stripping opacity:0 and 1x1 hidden tracking tags', () => {
            expect(SanitizeInboxMessageBody('<p style="opacity:0.9">Visible</p><p>Next</p>')).toBe(
                'Visible\nNext',
            );
            expect(
                StripHtmlToCleanPlainText(
                    '<div style="opacity:0">Hidden zero</div><div style="opacity: 0.0; color: red">Hidden zero float</div><iframe width="1" height="1" src="https://track.example.com"></iframe><p style="opacity:0.9">Kept</p>',
                ),
            ).toBe('Kept');
        });

        it('reflows fragmented Substack newsletter line wraps cleanly without excessive vertical gaps', () => {
            const fragmented = [
                'The More AI Can Build, the More Trust Is Worth',
                '',
                'Forwarded this email? Subscribe here',
                '',
                'for more',
                '',
                '',
                'THE MORE AI CAN BUILD, THE MORE TRUST IS',
                'WORTH',
                '',
                'READ IN',
                'APP',
                '',
                'Happy New Year! I hope you all had time to reflect',
                'on the year that was, recharge with your family,',
                'and prep for the insane speed',
                'of AI to come in 2027.',
            ].join('\n');

            const clean = SanitizeInboxMessageBody(fragmented);
            expect(clean).toContain('Forwarded this email? Subscribe here for more');
            expect(clean).toContain('THE MORE AI CAN BUILD, THE MORE TRUST IS WORTH');
            expect(clean).toContain('READ IN APP');
            expect(clean).toContain(
                'Happy New Year! I hope you all had time to reflect on the year that was, recharge with your family, and prep for the insane speed of AI to come in 2027.',
            );
            expect(clean).not.toContain('\n\n\n');
        });

        it('preserves outbound user-authored plain-text bodies verbatim in MapUnifiedInboxMessageRow', () => {
            const outboundBody =
                'Confirm https://example.org/verify?token=abc\nCall foo() then use []\nFamily 👨‍👩‍👧‍👦';
            const mapped = MapUnifiedInboxMessageRow({
                ID: 'M-OUT-1',
                ThreadID: 'T-1',
                Direction: 'Outbound',
                BodyPlainText: outboundBody,
            });
            expect(mapped.BodyText).toBe(outboundBody);
        });

        it('preserves verification URLs in multipart email', () => {
            const url = 'https://example.org/verify?token=abc';

            expect(
                SanitizeInboxMessageBody(
                    `Confirm ${url} [cid:logo@example.org]`,
                    `<p><a href="${url}">Confirm</a></p>`,
                ),
            ).toContain(url);

            const mapped = MapUnifiedInboxMessageRow({
                ID: 'M-IN-CID-1',
                ThreadID: 'T-1',
                Direction: 'Inbound',
                BodyPlainText: `Confirm ${url} [cid:logo@example.org]`,
                BodyHTML: `<p><a href="${url}">Confirm</a></p>`,
            });
            expect(mapped.BodyText).toContain(url);
            expect(mapped.BodyText).not.toContain('cid:');
        });

        it('preserves non-tracking HTML anchor destination URLs when rendering HTML-only messages', () => {
            const url = 'https://example.org/verify?token=abc';
            const clean = SanitizeInboxMessageBody('', `<p><a href="${url}">Confirm</a></p>`);
            expect(clean).toContain('Confirm');
            expect(clean).toContain(url);
        });

        it('preserves intra-word Unicode ZWNJ (e.g. Persian می‌خواهم) across body, snippet, and HTML cleanup', () => {
            const persian = 'می\u200cخواهم';
            expect(SanitizeInboxMessageBody(persian)).toBe(persian);
            expect(SanitizeInboxSnippet(persian)).toBe(persian);
            expect(StripHtmlToCleanPlainText(`<p>${persian}</p>`)).toBe(persian);
        });

        it('does not join adjacent code-like lines such as first()\\nsecond()', () => {
            expect(SanitizeInboxMessageBody('first()\nsecond()')).toBe('first()\nsecond()');
        });

        it('evaluates inline CSS cascade order so display:none;display:block remains visible while display:none !important;display:block is hidden', () => {
            expect(
                SanitizeInboxMessageBody('<p style="display:none;display:block">Visible</p>'),
            ).toBe('Visible');
            expect(
                SanitizeInboxMessageBody('<p style="display:none !important;display:block">Hidden</p>'),
            ).toBe('');
        });

        it('preserves actionable HTML verification URLs when multipart plain text has no URLs', () => {
            const url = 'https://example.org/verify?token=abc';
            const clean = SanitizeInboxMessageBody(
                'Confirm [cid:logo@example.org]',
                `<a href="${url}">Confirm</a>`,
            );
            expect(clean).toContain('Confirm');
            expect(clean).toContain(url);
            expect(clean).not.toContain('cid:');

            const multiLine = SanitizeInboxMessageBody(
                'Your code is 4242. [cid:logo@example.org]',
                `<p>Your code is 4242.</p><a href="${url}">Verify account</a>`,
            );
            expect(multiLine).toContain('Your code is 4242.');
            expect(multiLine).toContain(`Verify account (${url})`);
        });

        it('preserves image-only anchor alt text and non-tracking href URL instead of empty message', () => {
            const url = 'https://example.org/verify?token=abc';
            expect(
                SanitizeInboxMessageBody(
                    '',
                    `<a href="${url}"><img alt="Verify" src="cid:btn"></a>`,
                ),
            ).toBe(`Verify (${url})`);

            expect(
                SanitizeInboxMessageBody(
                    '',
                    `<a href="${url}"><img src="cid:btn"></a>`,
                ),
            ).toBe(url);

            expect(
                SanitizeInboxMessageBody(
                    '',
                    '<a href="https://eotrx.substackcdn.com/o/123/p.gif?token=abc"><img alt="Tracker" src="cid:px"></a>',
                ),
            ).toBe('');
        });

        it('strips nested hidden HTML elements inside a visible styled parent', () => {
            expect(
                StripHtmlToCleanPlainText(
                    '<div style="color:black"><span style="display:none">Secret</span>Hello</div>',
                ),
            ).toBe('Hello');

            expect(
                StripHtmlToCleanPlainText(
                    '<div style="color:black"><div style="display:none"><div>Deep secret</div>Still hidden</div>Hello</div>',
                ),
            ).toBe('Hello');

            expect(
                StripHtmlToCleanPlainText(
                    '<div style="opacity:0.9"><span style="opacity:0">Hidden</span>Visible</div>',
                ),
            ).toBe('Visible');
        });

        it('appends missing actionable HTML links even when plain text already contains another URL (e.g. footer help link)', () => {
            const verifyUrl = 'https://example.org/verify?token=abc';
            const helpUrl = 'https://example.org/help';
            const trackingUrl = 'https://eotrx.substackcdn.com/o/123/p.gif?token=xyz';

            const clean = SanitizeInboxMessageBody(
                `Verify your email to continue.\nNeed help? ${helpUrl}`,
                `<p><a href="${verifyUrl}">Verify email</a></p>` +
                    `<p><a href="${helpUrl}">Help center</a></p>` +
                    `<a href="${trackingUrl}"><img alt="Tracker" src="cid:px"></a>`,
            );

            expect(clean).toContain(`Need help? ${helpUrl}`);
            expect(clean).toContain(`Verify email (${verifyUrl})`);
            expect(clean).not.toContain(`Help center (${helpUrl})`);
            expect(clean).not.toContain(trackingUrl);
            expect(clean.match(/https:\/\/example\.org\/help/g)).toHaveLength(1);
        });

        it('implicitly closes an open <p> before HTML5 block-level opening tags so hidden unclosed <p> does not hide following blocks', () => {
            expect(
                SanitizeInboxMessageBody('', '<p style="display:none">Preview<div>Verify</div>'),
            ).toBe('Verify');

            expect(
                StripHtmlToCleanPlainText('<p style="display:none">Preview<div>Verify</div>'),
            ).toBe('Verify');

            expect(
                StripHtmlToCleanPlainText('<p style="display:none"><span>Preview</span><section><h2>Heading</h2><p>Body</p></section>'),
            ).toBe('Heading\nBody');

            expect(
                StripHtmlToCleanPlainText('<p style="display:none">Preview<hr>After rule'),
            ).toBe('After rule');

            expect(
                StripHtmlToCleanPlainText('<div style="display:none"><p>Hidden<div>Still hidden</div></div>Visible'),
            ).toBe('Visible');
        });
    });

    it('does not let a /verify.html footer URL suppress a distinct /verify HTML link', () => {
        const result = SanitizeInboxMessageBody(
            'Confirm\nDocs https://example.org/verify.html',
            '<a href="https://example.org/verify">Confirm</a>',
        );
        expect(result).toContain('https://example.org/verify.html');
        expect(result).toMatch(/https:\/\/example\.org\/verify(?!\.html)/);
    });

    it('implicitly closes a hidden paragraph before HTML5 <menu> and <search> elements', () => {
        expect(SanitizeInboxMessageBody('', '<p style="display:none">Preview<menu>Menu item</menu>')).toBe('Menu item');
        expect(SanitizeInboxMessageBody('', '<p style="display:none">Preview<search>Find</search>')).toBe('Find');
    });
});

import { describe, expect, it } from 'vitest';
import {
  EscapeInboxHtml,
  HasInboxRichFormattingOrLineBreaks,
  IsSafeInboxHref,
  NormalizePlainTextBody,
  RenderInboxHtmlToSlackMrkdwn,
  RenderInboxMarkdownToSafeHtml,
  RenderInboxMarkdownToSlackMrkdwn,
  SanitizeInboxChannelHtml,
} from '../engines/message-format.engine.js';

const TEAMS_BULLET_REPLY =
  '* re: the Pavilion sponsorship, did Artisan Creamery confirm the terms?\n* prospectus draft looks good overall, I left comments inside the doc';

describe('message-format.engine (L0)', () => {
  describe('RenderInboxMarkdownToSafeHtml', () => {
    it('renders bullet-list Teams replies into crisp <ul><li> HTML', () => {
      const html = RenderInboxMarkdownToSafeHtml(TEAMS_BULLET_REPLY);
      expect(html).toBe(
        '<ul><li>re: the Pavilion sponsorship, did Artisan Creamery confirm the terms?</li><li>prospectus draft looks good overall, I left comments inside the doc</li></ul>',
      );
    });

    it('renders dash unordered lists and ordered lists cleanly', () => {
      const md = 'Action items:\n- Review contract\n- Send follow-up\n\nNext steps:\n1. Schedule demo\n2. Share pricing';
      const html = RenderInboxMarkdownToSafeHtml(md);
      expect(html).toBe(
        '<p>Action items:</p><ul><li>Review contract</li><li>Send follow-up</li></ul><p>Next steps:</p><ol><li>Schedule demo</li><li>Share pricing</li></ol>',
      );
    });

    it('converts blank-line paragraphs to <p> and preserves single line breaks as <br>', () => {
      const md = 'Line one\nLine two\n\nSecond paragraph';
      const html = RenderInboxMarkdownToSafeHtml(md);
      expect(html).toBe('<p>Line one<br>Line two</p><p>Second paragraph</p>');
    });

    it('renders bold, italic, inline code, strikethrough, blockquotes, and links', () => {
      const md = [
        'Hello **team**, please check *this* and _that_ plus `const x = 1 < 2` and ~~old~~.',
        '',
        '> Quoted note with **emphasis**',
        '',
        'See [MJ Docs](https://docs.memberjunction.org/guide?a=1&b=2) or https://example.com/status.',
      ].join('\n');

      const html = RenderInboxMarkdownToSafeHtml(md);
      expect(html).toContain('<strong>team</strong>');
      expect(html).toContain('<em>this</em>');
      expect(html).toContain('<em>that</em>');
      expect(html).toContain('<code>const x = 1 &lt; 2</code>');
      expect(html).toContain('<s>old</s>');
      expect(html).toContain('<blockquote><p>Quoted note with <strong>emphasis</strong></p></blockquote>');
      expect(html).toContain(
        '<a href="https://docs.memberjunction.org/guide?a=1&amp;b=2" target="_blank" rel="noopener noreferrer">MJ Docs</a>',
      );
      expect(html).toContain(
        '<a href="https://example.com/status" target="_blank" rel="noopener noreferrer">https://example.com/status</a>.',
      );
    });

    it('does not italicize underscores inside snake_case identifiers', () => {
      const html = RenderInboxMarkdownToSafeHtml('Check my_variable_name and user_id_count.');
      expect(html).toBe('<p>Check my_variable_name and user_id_count.</p>');
      expect(html).not.toContain('<em>');
    });

    it('does not parse Markdown syntax inside inline code spans', () => {
      const html = RenderInboxMarkdownToSafeHtml('Use `**not bold** and https://no-link.test` here');
      expect(html).toBe('<p>Use <code>**not bold** and https://no-link.test</code> here</p>');
      expect(html).not.toContain('<strong>');
      expect(html).not.toContain('<a ');
    });

    it('preserves balanced parentheses in auto-linked URLs and Markdown links', () => {
      const html = RenderInboxMarkdownToSafeHtml(
        '(See https://en.wikipedia.org/wiki/Markdown_(markup)) and [Wiki](https://en.wikipedia.org/wiki/Markdown_(markup))',
      );
      expect(html).toBe(
        '<p>(See <a href="https://en.wikipedia.org/wiki/Markdown_(markup)" target="_blank" rel="noopener noreferrer">https://en.wikipedia.org/wiki/Markdown_(markup)</a>) and <a href="https://en.wikipedia.org/wiki/Markdown_(markup)" target="_blank" rel="noopener noreferrer">Wiki</a></p>',
      );
    });

    it('supports mailto: links safely', () => {
      const html = RenderInboxMarkdownToSafeHtml('Email [Support](mailto:support@memberjunction.org)');
      expect(html).toBe(
        '<p>Email <a href="mailto:support@memberjunction.org" target="_blank" rel="noopener noreferrer">Support</a></p>',
      );
    });

    it('is 100% XSS-safe against raw HTML tags, event handlers, and dangerous URI schemes', () => {
      const payloads = [
        '<script>alert("xss")</script>',
        '<img src=x onerror=alert(1)>',
        '<img src="https://evil.example/x.png" onerror="alert(1)">',
        '"><svg onload=alert(1)>',
        '[Click me](javascript:alert(1))',
        '[Click me](  JaVaScRiPt:alert(1))',
        '[Click me](data:text/html,<script>alert(1)</script>)',
        '[Click me](vbscript:msgbox(1))',
      ];

      for (const payload of payloads) {
        const html = RenderInboxMarkdownToSafeHtml(payload);
        expect(html).not.toMatch(/<script\b/i);
        expect(html).not.toMatch(/<img\b/i);
        expect(html).not.toMatch(/<svg\b/i);
        expect(html).not.toMatch(/<a\b/i);
        expect(html).not.toMatch(/<[^>]+\son[a-z]+\s*=/i);
        expect(html.toLowerCase()).not.toContain('javascript:');
        expect(html.toLowerCase()).not.toContain('vbscript:');
      }
    });

    it('returns empty string for empty or whitespace-only input', () => {
      expect(RenderInboxMarkdownToSafeHtml('')).toBe('');
      expect(RenderInboxMarkdownToSafeHtml('   \n\t  ')).toBe('');
    });
  });

  describe('SanitizeInboxChannelHtml', () => {
    it('strips scripts, iframes, inline event handlers, and dangerous href/src while preserving safe tags', () => {
      const dirty =
        '<p onclick="evil()">Hello <strong>Team</strong></p>' +
        '<script>alert(1)</script>' +
        '<iframe src="https://evil.test"></iframe>' +
        '<a href="javascript:alert(1)">bad</a>' +
        '<a href="https://memberjunction.org">good</a>';
      const clean = SanitizeInboxChannelHtml(dirty);
      expect(clean).not.toMatch(/<script/i);
      expect(clean).not.toMatch(/<iframe/i);
      expect(clean).not.toMatch(/onclick/i);
      expect(clean).not.toContain('javascript:');
      expect(clean).toContain('<strong>Team</strong>');
      expect(clean).toContain('href="https://memberjunction.org"');
    });
  });

  describe('RenderInboxMarkdownToSlackMrkdwn & RenderInboxHtmlToSlackMrkdwn', () => {
    it('converts bullet replies, bold, italic, strike, and links to Slack mrkdwn with intact newlines', () => {
      expect(RenderInboxMarkdownToSlackMrkdwn(TEAMS_BULLET_REPLY)).toBe(
        '• re: the Pavilion sponsorship, did Artisan Creamery confirm the terms?\n• prospectus draft looks good overall, I left comments inside the doc',
      );

      const md = 'Check **urgent** *note* ~~old~~ [spec](https://example.com/spec) and `**code**`:\n- item one\n- item two';
      expect(RenderInboxMarkdownToSlackMrkdwn(md)).toBe(
        'Check *urgent* _note_ ~old~ <https://example.com/spec|spec> and `**code**`:\n• item one\n• item two',
      );
    });

    it('neutralizes unsafe URL schemes in Slack mrkdwn links', () => {
      expect(RenderInboxMarkdownToSlackMrkdwn('[run](javascript:alert(1))')).toBe('run');
    });

    it('converts WYSIWYG HTML from @memberjunction/html-editor-core to Slack mrkdwn', () => {
      const wysiwygHtml =
        '<div>Check <b>this</b> <a href="https://example.com/spec">spec</a>:</div>' +
        '<ul><li>re: the <strong>Pavilion sponsorship</strong></li><li>prospectus looks <i>good</i></li></ul>';
      expect(RenderInboxHtmlToSlackMrkdwn(wysiwygHtml)).toBe(
        'Check *this* <https://example.com/spec|spec>:\n• re: the *Pavilion sponsorship*\n• prospectus looks _good_',
      );
    });
  });

  describe('NormalizePlainTextBody & helpers', () => {
    it('normalizes CRLF/CR to LF and preserves internal newlines', () => {
      expect(NormalizePlainTextBody('\r\nLine 1\r\n\r\n* Bullet 1\r* Bullet 2\r\n  \n')).toBe(
        'Line 1\n\n* Bullet 1\n* Bullet 2',
      );
    });

    it('validates safe href schemes strictly', () => {
      expect(IsSafeInboxHref('https://memberjunction.org')).toBe(true);
      expect(IsSafeInboxHref('http://localhost:4201')).toBe(true);
      expect(IsSafeInboxHref('mailto:team@memberjunction.org')).toBe(true);
      expect(IsSafeInboxHref('javascript:alert(1)')).toBe(false);
      expect(IsSafeInboxHref('data:text/html,hi')).toBe(false);
      expect(IsSafeInboxHref('https://')).toBe(false);
    });

    it('detects rich formatting or line breaks accurately', () => {
      expect(HasInboxRichFormattingOrLineBreaks('Simple single line')).toBe(false);
      expect(HasInboxRichFormattingOrLineBreaks('Line 1\nLine 2')).toBe(true);
      expect(HasInboxRichFormattingOrLineBreaks('Hello **bold**')).toBe(true);
      expect(HasInboxRichFormattingOrLineBreaks('- bullet')).toBe(true);
      expect(HasInboxRichFormattingOrLineBreaks('Visit https://example.com')).toBe(true);
    });

    it('escapes HTML entities cleanly', () => {
      expect(EscapeInboxHtml(`& < > " '`)).toBe('&amp; &lt; &gt; &quot; &#39;');
    });
  });
});

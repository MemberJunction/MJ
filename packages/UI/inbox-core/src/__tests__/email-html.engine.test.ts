import { describe, expect, it } from 'vitest';
import {
  ComputeRelativeLuminance,
  DARK_MODE_TEXT_LUMINANCE_THRESHOLD,
  DarkenBackgroundForDarkMode,
  LiftColorForDarkMode,
  LiftDarkModeHtmlColors,
  ParseCssColorToRgb,
} from '../engines/email-dark-mode.engine.js';
import {
  AddNoReferrerToEmailImages,
  BlockExternalEmailImages,
  BuildSafeInlineImageDataUrl,
  ComputeSnoozePresetIso,
  DoesSenderMatchTrustedImages,
  EvaluateEmailImagePolicy,
  ExtractCidReferences,
  IsForwardedEmailMessage,
  NormalizeContentId,
  ReplaceCidImagesWithDataUrls,
  ValidateAndNormalizeTrustedImageSender,
} from '../engines/email-html.engine.js';
import {
  ExtractVisibleTextFromHtml,
  SplitHtmlQuotedHistory,
} from '../engines/email-quote.engine.js';

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

describe('L0 Email HTML Engine — inline cid: & safe data URLs', () => {
  it('normalizes angle brackets and cid: prefixes and extracts all HTML/CSS cid references', () => {
    expect(NormalizeContentId('cid:<Logo_ICF@cheese-federation.org>')).toBe(
      'logo_icf@cheese-federation.org',
    );
    expect(NormalizeContentId('  <banner001@mail.test>  ')).toBe('banner001@mail.test');

    const html = `
      <div>
        <img src="cid:Logo_ICF@cheese-federation.org" alt="ICF" />
        <img src='CID:sig-badge@icf.test' />
        <div style="background-image: url('cid:bg_tile@icf.test')">Hi</div>
      </div>
    `;
    expect(ExtractCidReferences(html)).toEqual([
      'logo_icf@cheese-federation.org',
      'sig-badge@icf.test',
      'bg_tile@icf.test',
    ]);
  });

  it('builds safe raster data URLs and strictly rejects SVG, HTML, and malformed base64', () => {
    expect(BuildSafeInlineImageDataUrl(TINY_PNG_BASE64, 'image/png')).toBe(
      `data:image/png;base64,${TINY_PNG_BASE64}`,
    );
    expect(BuildSafeInlineImageDataUrl(TINY_PNG_BASE64, 'image/jpg; name="logo.jpg"')).toBe(
      `data:image/jpeg;base64,${TINY_PNG_BASE64}`,
    );
    expect(BuildSafeInlineImageDataUrl(TINY_PNG_BASE64, 'image/svg+xml')).toBeNull();
    expect(BuildSafeInlineImageDataUrl(TINY_PNG_BASE64, 'text/html')).toBeNull();
    expect(BuildSafeInlineImageDataUrl('not valid base64!!!', 'image/png')).toBeNull();
  });

  it('replaces resolved cid: images with data URLs and hides pending unresolved cid: tags without broken icons', () => {
    const cidMap = new Map<string, string>([
      ['logo@icf.test', `data:image/png;base64,${TINY_PNG_BASE64}`],
    ]);
    const html = `<p><img src="cid:logo@icf.test"><img src="cid:missing@icf.test"></p>`;
    const result = ReplaceCidImagesWithDataUrls(html, cidMap);
    expect(result.ResolvedCount).toBe(1);
    expect(result.UnresolvedCids).toEqual(['missing@icf.test']);
    expect(result.Html).toContain(`src="data:image/png;base64,${TINY_PNG_BASE64}"`);
    expect(result.Html).toContain('data-mj-pending-cid="missing@icf.test"');
    expect(result.Html).not.toContain('src="cid:missing@icf.test"');
  });
});

describe('L0 Email HTML Engine — Smart Remote Image Privacy Policy', () => {
  it('blocks external untrusted senders, auto-loads internal org domain & trusted senders, and ALWAYS blocks forwarded messages', () => {
    const externalDecision = EvaluateEmailImagePolicy({
      SenderAddress: 'newsletter@artisan-dairy.test',
      AccountAddress: 'claire@cheese-federation.org',
      InternalDomains: [],
      TrustedImageSenders: [],
      Subject: 'Autumn Curd Dispatch',
      BodyHTML: '<img src="https://cdn.artisan-dairy.test/hero.jpg">',
    });
    expect(externalDecision.AllowExternalImages).toBe(false);
    expect(externalDecision.Reason).toBe('external-blocked');
    expect(externalDecision.CanAlwaysTrustSender).toBe(true);

    const internalDecision = EvaluateEmailImagePolicy({
      SenderAddress: 'marcus@cheese-federation.org',
      AccountAddress: 'claire@cheese-federation.org',
      InternalDomains: [],
      TrustedImageSenders: [],
      Subject: 'Q3 Tasting Schedule',
    });
    expect(internalDecision.AllowExternalImages).toBe(true);
    expect(internalDecision.Reason).toBe('internal-sender');
    expect(internalDecision.IsInternalSender).toBe(true);

    // Consumer account domains must NOT treat every consumer sender as internal
    const consumerDecision = EvaluateEmailImagePolicy({
      SenderAddress: 'stranger@gmail.com',
      AccountAddress: 'claire@gmail.com',
      InternalDomains: [],
      TrustedImageSenders: [],
      Subject: 'Promo',
    });
    expect(consumerDecision.AllowExternalImages).toBe(false);
    expect(consumerDecision.IsInternalSender).toBe(false);

    // Trusted exact sender & trusted domain auto-load on non-forwarded emails
    expect(DoesSenderMatchTrustedImages('elena@partner-dairy.test', ['elena@partner-dairy.test'])).toBe(true);
    expect(DoesSenderMatchTrustedImages('ops@partner-dairy.test', ['partner-dairy.test'])).toBe(true);
    expect(DoesSenderMatchTrustedImages('ops@evilpartner-dairy.test', ['partner-dairy.test'])).toBe(false);

    const trustedDecision = EvaluateEmailImagePolicy({
      SenderAddress: 'elena@partner-dairy.test',
      AccountAddress: 'claire@cheese-federation.org',
      TrustedImageSenders: ['elena@partner-dairy.test'],
      Subject: 'Invoice Confirmation',
    });
    expect(trustedDecision.AllowExternalImages).toBe(true);
    expect(trustedDecision.Reason).toBe('trusted-sender');

    // Forwarded message from an INTERNAL colleague MUST stay blocked by default!
    const forwardedInternal = EvaluateEmailImagePolicy({
      SenderAddress: 'marcus@cheese-federation.org',
      AccountAddress: 'claire@cheese-federation.org',
      Subject: 'Fwd: External Vendor Proposal',
      BodyHTML: '<img src="https://tracker.vendor.test/open.gif">',
    });
    expect(forwardedInternal.IsForwarded).toBe(true);
    expect(forwardedInternal.AllowExternalImages).toBe(false);
    expect(forwardedInternal.Reason).toBe('forwarded-blocked');

    // Forwarded block detected in body even without Fwd: subject prefix
    expect(
      IsForwardedEmailMessage({
        Subject: 'FYI take a look',
        BodyHTML: '<div>---------- Forwarded message ----------<br>From: promo@vendor.test</div>',
      }),
    ).toBe(true);

    // Explicit user click overrides forwarded block for that message
    const userLoadedForwarded = EvaluateEmailImagePolicy({
      SenderAddress: 'marcus@cheese-federation.org',
      AccountAddress: 'claire@cheese-federation.org',
      Subject: 'FW: External Vendor Proposal',
      UserExplicitlyLoaded: true,
    });
    expect(userLoadedForwarded.AllowExternalImages).toBe(true);
    expect(userLoadedForwarded.Reason).toBe('user-loaded');
  });

  it('rewrites remote https:// images to data-mj-blocked-src while preserving local data: URLs', () => {
    const html = `
      <table background="https://tracker.test/bg.png">
        <tr><td style="background-image: url('https://tracker.test/tile.png')">
          <img src="https://tracker.test/pixel.gif" srcset="https://tracker.test/pixel@2x.gif 2x">
          <img src="data:image/png;base64,${TINY_PNG_BASE64}">
        </td></tr>
      </table>
    `;
    const blocked = BlockExternalEmailImages(html);
    expect(blocked.BlockedCount).toBe(3);
    expect(blocked.Html).toContain('data-mj-blocked-src="https://tracker.test/pixel.gif"');
    expect(blocked.Html).toContain('data-mj-blocked-img="true"');
    expect(blocked.Html).toContain(`src="data:image/png;base64,${TINY_PNG_BASE64}"`);
    expect(blocked.Html).not.toMatch(/(?:^|\s)src="https:\/\/tracker\.test\/pixel\.gif"/);
    expect(blocked.Html).not.toContain("url('https://tracker.test/tile.png')");

    const withNoRef = AddNoReferrerToEmailImages('<img src="https://cdn.partner.test/logo.png">');
    expect(withNoRef).toContain('referrerpolicy="no-referrer"');
  });
});

describe('L0 Email HTML Engine — Dark-Mode Luminance Color Lifting', () => {
  it('lifts dark corporate navies (#004B87, #003366, #1F4E79), dark greens/reds, and neutral darks while preserving hue', () => {
    const navyRgb = ParseCssColorToRgb('#004B87')!;
    expect(ComputeRelativeLuminance(navyRgb.R, navyRgb.G, navyRgb.B)).toBeLessThan(
      DARK_MODE_TEXT_LUMINANCE_THRESHOLD,
    );

    for (const darkBlue of ['#004B87', '#003366', '#1F4E79']) {
      const lifted = LiftColorForDarkMode(darkBlue, '#e5e7eb');
      expect(lifted).not.toBeNull();
      const liftedRgb = ParseCssColorToRgb(lifted!)!;
      expect(ComputeRelativeLuminance(liftedRgb.R, liftedRgb.G, liftedRgb.B)).toBeGreaterThanOrEqual(0.44);
      // Blue hue preserved (blue channel remains strictly dominant over red)
      expect(liftedRgb.B).toBeGreaterThan(liftedRgb.R);
    }

    const liftedGreen = LiftColorForDarkMode('#0b4f24', '#e5e7eb');
    expect(liftedGreen).not.toBeNull();
    const liftedGreenRgb = ParseCssColorToRgb(liftedGreen!)!;
    expect(ComputeRelativeLuminance(liftedGreenRgb.R, liftedGreenRgb.G, liftedGreenRgb.B)).toBeGreaterThanOrEqual(0.44);
    expect(liftedGreenRgb.G).toBeGreaterThan(liftedGreenRgb.R);

    // Neutral dark grays lift cleanly to primary text token
    expect(LiftColorForDarkMode('#000000', '#e5e7eb')).toBe('#e5e7eb');
    expect(LiftColorForDarkMode('rgb(38, 38, 38)', '#e5e7eb')).toBe('#e5e7eb');
    expect(LiftColorForDarkMode('windowtext', '#e5e7eb')).toBe('#e5e7eb');

    // Already readable colors stay untouched
    expect(LiftColorForDarkMode('#7cb3ff', '#e5e7eb')).toBeNull();
    expect(LiftColorForDarkMode('#f8fafc', '#e5e7eb')).toBeNull();
  });

  it('transforms inline styles, <style> blocks, <font color>, and white bgcolor wrappers', () => {
    const html = `
      <style>.sig-name { color: #004B87; background-color: #ffffff; }</style>
      <table bgcolor="#ffffff"><tr><td>
        <p style="color: #003366; font-weight: 600">Claire Dubois, General Counsel</p>
        <font color="#1F4E79">International Cheese Federation</font>
      </td></tr></table>
    `;
    const lifted = LiftDarkModeHtmlColors(html, '#e5e7eb', '#111827');
    expect(lifted).not.toContain('#004B87');
    expect(lifted).not.toContain('#003366');
    expect(lifted).not.toContain('#1F4E79');
    expect(lifted).toContain('bgcolor="#111827"');
    expect(lifted).toContain('background-color: #111827');
  });
});

describe('L0 Email HTML Engine — Embedded Quoted History Splitting & Snooze Presets', () => {
  it('splits Outlook divRplyFwdMsg, Gmail .gmail_quote, Apple Mail cite blockquote, and <hr> From/Sent chains', () => {
    const outlook = `
      <div><p>Sounds great — see you at the tasting room!</p></div>
      <hr><div id="divRplyFwdMsg"><p><b>From:</b> Marcus Vance<br><b>Sent:</b> Monday<br>Original text</p></div>
    `;
    const outSplit = SplitHtmlQuotedHistory(outlook);
    expect(outSplit.MainHtml).toContain('tasting room');
    expect(outSplit.MainHtml).not.toContain('divRplyFwdMsg');
    expect(outSplit.QuotedHtml).toContain('divRplyFwdMsg');

    const gmail = `
      <div dir="ltr">Approved for Q3 release.</div>
      <div class="gmail_quote"><div class="gmail_attr">On Mon, Elena wrote:</div><blockquote>Prior notes</blockquote></div>
    `;
    const gmailSplit = SplitHtmlQuotedHistory(gmail);
    expect(gmailSplit.MainHtml).toContain('Approved for Q3 release.');
    expect(gmailSplit.QuotedHtml).toContain('gmail_quote');

    const hrChain = `
      <p>Following up on the draft contract.</p>
      <hr>
      <div><b>From:</b> Elena Rossi &lt;elena@partner-dairy.test&gt;<br><b>Sent:</b> Dec 20, 2026<br><b>To:</b> Claire Dubois<br><b>Subject:</b> Contract</div>
      <p>Attached draft.</p>
    `;
    const hrSplit = SplitHtmlQuotedHistory(hrChain);
    expect(hrSplit.MainHtml).toContain('Following up on the draft contract.');
    expect(hrSplit.QuotedHtml).toContain('Elena Rossi');
  });

  it('computes valid future ISO timestamps for Later Today, Tomorrow 9 AM, and Next Week', () => {
    const ref = new Date(2026, 11, 28, 10, 15, 0, 0); // Monday Dec 28, 2026 10:15 AM local
    const later = new Date(ComputeSnoozePresetIso('laterToday', ref));
    const tomorrow = new Date(ComputeSnoozePresetIso('tomorrowMorning', ref));
    const nextWeek = new Date(ComputeSnoozePresetIso('nextWeek', ref));

    expect(later.getTime()).toBeGreaterThan(ref.getTime());
    expect(tomorrow.getHours()).toBe(9);
    expect(tomorrow.getDate()).toBe(29);
    expect(nextWeek.getDay()).toBe(1); // Monday
    expect(nextWeek.getHours()).toBe(9);
    expect(nextWeek.getTime()).toBeGreaterThan(tomorrow.getTime());

    // Late-night "Later Today" (22:30) clamps to 23:55 today instead of spilling to 01:30 AM tomorrow
    const lateRef = new Date(2026, 11, 28, 22, 30, 0, 0);
    const lateTarget = new Date(ComputeSnoozePresetIso('laterToday', lateRef));
    expect(lateTarget.getDate()).toBe(28);
    expect(lateTarget.getHours()).toBe(23);
    expect(lateTarget.getMinutes()).toBe(55);
  });

  it('hardens remote URL blocking (backslash, scheme-relative, alt="src=x", data-src, &quot;, @import, image-set, CSS escape) and unquoted cid CSS', () => {
    const adversarial = `
      <style>@import "https://evil.test/s.css"; .a { background: image-set("https://evil.test/p.png" 1x); } .b { background: \\75rl(https://evil.test/esc.png); }</style>
      <img alt="src=x" src="https://evil.test/sneaky.gif">
      <img data-src="" src="https://evil.test/lazy.gif">
      <img src="\\\\evil.test/backslash.gif">
      <img src="/\\evil.test/mixed.gif">
      <img src="http:evil.test/noslash.gif">
      <div style="background:url(&quot;https://evil.test/entity.gif&quot;)"></div>
      <video poster="https://evil.test/poster.jpg"></video>
    `;
    const blocked = BlockExternalEmailImages(adversarial);
    expect(blocked.BlockedCount).toBeGreaterThanOrEqual(8);
    expect(blocked.Html).not.toMatch(/(?:^|\s)src="(?:https?:|\\\\|\/\\)/i);
    expect(blocked.Html).not.toContain('@import');
    expect(blocked.Html).not.toContain('image-set(');
    expect(blocked.Html).not.toContain('\\75rl(');
    expect(blocked.Html).not.toContain('url(&quot;https://evil.test/entity.gif&quot;)');
    expect(blocked.Html).toContain('data-mj-blocked-poster="https://evil.test/poster.jpg"');

    // Unquoted url(data:...) inside double-quoted style="..." never breaks the attribute!
    const cidMap = new Map([['bg-tile@icf.test', `data:image/png;base64,${TINY_PNG_BASE64}`]]);
    const replaced = ReplaceCidImagesWithDataUrls(
      `<div style="background:url(cid:bg-tile@icf.test)">ICF Banner</div>`,
      cidMap,
    );
    expect(replaced.ResolvedCount).toBe(1);
    expect(replaced.Html).toContain(`style="background:url(data:image/png;base64,${TINY_PNG_BASE64})"`);

    // Slash/quote attribute separators and unclosed image-set(...) ReDoS regression (<50ms)
    const slashQuote = BlockExternalEmailImages('<img/src="https://evil.test/s1.gif"><img alt="x"src="https://evil.test/s2.gif">');
    expect(slashQuote.BlockedCount).toBe(2);
    expect(slashQuote.Html).not.toMatch(/(?:^|[\s/"'])src="https:/i);

    const t0 = Date.now();
    const unclosedImageSet = BlockExternalEmailImages(`<p>image-set(${'a'.repeat(120)}</p>`);
    expect(Date.now() - t0).toBeLessThan(100);
    expect(unclosedImageSet.BlockedCount).toBe(0);
  });

  it('keeps near-black slates neutral (#111827/#1f2937/#0f172a), darkens mid-light backgrounds (#eeeeee/#e3f2fd/#ffc107), and hardens forwarded/itinerary splitting + trusted sender validation', () => {
    // Near-black slates must lift to neutral text, NOT saturated periwinkle blue!
    expect(LiftColorForDarkMode('#111827', '#e5e7eb')).toBe('#e5e7eb');
    expect(LiftColorForDarkMode('#1f2937', '#e5e7eb')).toBe('#e5e7eb');
    expect(LiftColorForDarkMode('#0f172a', '#e5e7eb')).toBe('#e5e7eb');

    // Mid-light backgrounds (#eeeeee, #e9ecef, #e3f2fd, #ffc107) must darken so lifted light text stays readable
    for (const bg of ['#eeeeee', '#e9ecef', '#e3f2fd', '#ffc107']) {
      const darkened = DarkenBackgroundForDarkMode(bg, '#111827');
      expect(darkened).not.toBeNull();
      const rgb = ParseCssColorToRgb(darkened!)!;
      expect(ComputeRelativeLuminance(rgb.R, rgb.G, rgb.B)).toBeLessThan(0.15);
    }

    // Localized forwarded subjects & bracketed external tags
    expect(IsForwardedEmailMessage({ Subject: 'WG: Q4 Tasting Schedule' })).toBe(true);
    expect(IsForwardedEmailMessage({ Subject: 'TR: Allocation Draft' })).toBe(true);
    expect(IsForwardedEmailMessage({ Subject: '[EXTERNAL] FW: Invoice' })).toBe(true);

    // SplitHtmlQuotedHistory skips forwarded messages, preserves <style> in QuotedHtml, and ignores itineraries
    const fwdWithQuote = `<p>FYI</p><div class="gmail_quote"><p>Forwarded details</p></div>`;
    expect(SplitHtmlQuotedHistory(fwdWithQuote, { IsForwarded: true }).QuotedHtml).toBeNull();

    const itinerary = `<p>Flight confirmed</p><hr><p><b>From:</b> SFO</p><p><b>Date:</b> Dec 29</p><p><b>To:</b> JFK</p>`;
    expect(SplitHtmlQuotedHistory(itinerary).QuotedHtml).toBeNull();

    const styledReply = `<style>.mso { font-size: 13px; }</style><p>See below.</p><div id="divRplyFwdMsg"><p class="mso">Old message</p></div>`;
    const styledSplit = SplitHtmlQuotedHistory(styledReply);
    expect(styledSplit.QuotedHtml).toContain('<style>.mso { font-size: 13px; }</style>');

    // Trusted sender validator rejects bare TLDs, wildcards, and malformed tokens
    expect(ValidateAndNormalizeTrustedImageSender('com')).toBeNull();
    expect(ValidateAndNormalizeTrustedImageSender('*')).toBeNull();
    expect(ValidateAndNormalizeTrustedImageSender('partner')).toBeNull();
    expect(ValidateAndNormalizeTrustedImageSender('@partner-dairy.test')).toBe('partner-dairy.test');
    expect(ValidateAndNormalizeTrustedImageSender('Elena@Partner-Dairy.TEST')).toBe('elena@partner-dairy.test');
  });

  it('runs strictly O(n) linear on CodeQL adversarial inputs (url(cid:!), divRplyFwdMsg tabs, rgb/hsl tabs, </script >)', () => {
    const t0 = Date.now();
    expect(ExtractCidReferences('url(cid:!'.repeat(10_000))).toEqual([]);
    expect(IsForwardedEmailMessage({ BodyHTML: 'id="divrplyfwdmsg">objet:' + '\t'.repeat(25_000) })).toBe(false);
    expect(ParseCssColorToRgb('rgb(0' + '\t'.repeat(25_000))).toBeNull();
    expect(ParseCssColorToRgb('hsl(0\t0%' + '\t'.repeat(25_000))).toBeNull();
    expect(Date.now() - t0).toBeLessThan(200);

    // Valid CSS Color 3 & Color 4 parsing still works cleanly
    expect(ParseCssColorToRgb('rgba(0, 75, 135, 0.5)')).toEqual({ R: 0, G: 75, B: 135, Alpha: 0.5 });
    expect(ParseCssColorToRgb('rgb(38 38 38 / 50%)')).toEqual({ R: 38, G: 38, B: 38, Alpha: 0.5 });
    expect(ParseCssColorToRgb('hsl(210deg 100% 25%)')).toEqual({ R: 0, G: 64, B: 128, Alpha: 1 });

    // Malformed closing script/style tags with trailing whitespace are stripped completely without regex tag filters
    const stripped = ExtractVisibleTextFromHtml(
      '<style>.x{color:red}</style ><script>alert(1)</script ><p>ICF &amp; More Cheese<br>Notes</p>',
    );
    expect(stripped).toBe('ICF & More Cheese\nNotes');
  });
});

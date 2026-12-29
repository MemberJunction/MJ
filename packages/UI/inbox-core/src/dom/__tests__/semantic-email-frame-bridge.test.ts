// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { InboxEntityLinkModel } from '../../types/inbox-models.js';
import { CreateSandboxedHtmlFrame, InboxDomListenerBag } from '../dom-helpers.js';
import { SendSemanticFrameFeedback } from '../semantic-email-frame-bridge.js';

const link: InboxEntityLinkModel = {
  ID: 'private-link', ThreadID: 'private-thread', EntityID: 'private-entity', EntityName: 'MJ: Files',
  RecordID: 'private-record', DisplayName: 'private-title', StoragePath: 'private-path', Rationale: 'private-reason',
  State: 'Proposed', MatchedText: 'cold chain', StartOffset: 7, EndOffset: 17,
  SourceOrigin: 'SemanticSpan', IsAIMatched: true, VisualCategory: 'DocumentOrPolicy',
};
const listeners = new InboxDomListenerBag();
const html = '<p>Please <strong>cold</strong> chain today.</p>';
const text = 'Please cold chain today.';

function mount(body = html, canonical = text, selected = link) {
  const intent = vi.fn();
  const frame = CreateSandboxedHtmlFrame(document, body, 'Message', {
    Mentions: { Text: canonical, Links: [selected], Listeners: listeners, OnIntent: intent },
  });
  document.body.appendChild(frame);
  const doc = new DOMParser().parseFromString(frame.srcdoc, 'text/html');
  const capability = doc.querySelector('script')?.dataset['capability'];
  const dispatch = (data: object, origin = 'null', source = frame.contentWindow) =>
    window.dispatchEvent(new MessageEvent('message', { source, origin, data: { Version: 1, Capability: capability, ...data } }));
  return { frame, intent, doc, capability, dispatch };
}

afterEach(() => {
  listeners.Clear();
  document.body.replaceChildren();
  document.documentElement.removeAttribute('style');
});

describe('semantic email frame', () => {
  it('rebuilds trusted markers after stripping sender attributes, resource loads and forged controls', () => {
    const { frame, doc, capability } = mount(`
      <style>@import "https://sender.invalid/mail";</style><script nonce="attacker">alert(0)</script>
      <p style="position:fixed" onclick="alert(1)">Please <strong data-mj-mention="fake" nonce="attacker">cold</strong> chain today.</p>
      <a href="java&#x73;cript:alert(2)">bad</a><a href="https://example.test">external</a>
      <img src="https://sender.invalid/track"><svg onload="alert(3)"><script>alert(4)</script></svg>`);
    expect(frame.sandbox?.contains('allow-same-origin') ?? frame.getAttribute('sandbox')?.includes('allow-same-origin')).toBe(false);
    expect(frame.getAttribute('sandbox')).toContain('allow-scripts');
    expect(doc.querySelectorAll('script')).toHaveLength(1);
    const nonce = doc.querySelector('script')!.nonce;
    expect(nonce).toHaveLength(32);
    expect(frame.srcdoc).toContain("script-src 'nonce-" + nonce + "'");
    expect(capability).toHaveLength(32);
    expect(capability).not.toBe(nonce);
    expect(mount().capability).not.toBe(capability);
    expect(frame.srcdoc).not.toMatch(/private-|attacker|alert\(|sender\.invalid|position:fixed|fake/);
    expect(doc.querySelector('a')?.hasAttribute('href')).toBe(false);
    expect(doc.querySelector('a[href]')?.getAttribute('rel')).toBe('noopener noreferrer');
    const markers = doc.querySelectorAll('[data-mj-mention]');
    expect(markers).toHaveLength(1);
    expect(markers[0]?.matches('[role="button"][tabindex="0"][data-verification="suggested"][data-category="DocumentOrPolicy"]')).toBe(true);
    expect(markers[0]?.textContent).toBe('cold chain');
    expect(markers[0]?.querySelector('strong')?.textContent).toBe('cold');
  });

  it('keeps quotes, excluded regions, stale offsets and unmapped HTML script-free', () => {
    const quote = CreateSandboxedHtmlFrame(document, html, 'Quoted message');
    for (const frame of [quote, mount(html, text, { ...link, StartOffset: 0 }).frame,
      mount('Unrelated cold chain').frame, mount('<p>Please <a href="https://example.test">cold chain</a> today.</p>').frame,
      mount('<p>Please <code>cold chain</code> today.</p>').frame]) {
      expect(frame.getAttribute('sandbox')).not.toContain('allow-scripts');
      expect(frame.srcdoc).not.toContain('<script');
    }
  });

  it('uses canonical CRLF positions for duplicate phrases and allows only literal theme colors', () => {
    document.documentElement.style.setProperty('--mj-text-violet', 'url(https://sender.invalid/x)');
    document.documentElement.style.setProperty('--mj-text-link', 'rgb(20, 70, 150)');
    const { doc, frame } = mount('<p>cold chain</p><p>cold chain</p>', 'cold chain\r\ncold chain',
      { ...link, StartOffset: 11, EndOffset: 21 });
    expect(doc.querySelector('p:first-child [data-mj-mention]')).toBeNull();
    expect(doc.querySelector('p:nth-child(2) [data-mj-mention]')?.textContent).toBe('cold chain');
    expect(frame.srcdoc).toContain('rgb(20, 70, 150)');
    expect(frame.srcdoc).not.toContain('sender.invalid');
  });

  it('retains safe inline CID bytes and only enables explicit HTTPS image consent', () => {
    const src = 'data:image/png;base64,AQID';
    const body = html + '<img src="cid:asset"><img src="https://sender.invalid/ok"><img src="http://sender.invalid/no">';
    const frame = CreateSandboxedHtmlFrame(document, body, 'Mail', {
      Mentions: { Text: text, Links: [link], Listeners: listeners, OnIntent: vi.fn() },
      AllowExternalImages: true, CidDataUrlMap: new Map([['asset', src]]), IsDarkTheme: true,
    });
    const doc = new DOMParser().parseFromString(frame.srcdoc, 'text/html');
    expect(Array.from(doc.images, img => img.src)).toEqual([src, 'https://sender.invalid/ok']);
    expect(Array.from(doc.images, img => img.getAttribute('referrerpolicy'))).toEqual(['no-referrer', 'no-referrer']);
    expect(frame.srcdoc).toContain('img-src data: https:');
    expect(frame.srcdoc).toContain('color-scheme:dark');
  });

  it('accepts only registered opaque-origin intent with the current capability, source and bounded rectangle', () => {
    const { frame, intent, dispatch } = mount();
    vi.spyOn(frame, 'getBoundingClientRect').mockReturnValue(new DOMRect(15, 30, 400, 200));
    Object.defineProperties(frame, { clientWidth: { value: 200 }, clientHeight: { value: 100 } });
    const Rect = { X: 10, Y: 20, Width: 30, Height: 12 };
    const valid = { Type: 'Focus', MentionID: 'm0', Rect };
    dispatch(valid);
    dispatch({ Type: 'Ready' });
    dispatch(valid, 'https://sender.invalid');
    dispatch(valid, 'null', mount().frame.contentWindow);
    for (const invalid of [{ Capability: 'wrong' }, { Version: 2 }, { Type: 'Confirm' }, { MentionID: 'fake' },
      { Rect: null }, { Rect: { ...Rect, X: -1 } }, { Rect: { ...Rect, Width: 210 } },
      { Rect: { ...Rect, Height: Infinity } }, { Rect: { ...Rect, Y: NaN } }]) dispatch({ ...valid, ...invalid });
    expect(intent).not.toHaveBeenCalled();
    dispatch(valid);
    expect(intent).toHaveBeenCalledWith(link,
      { top: 70, left: 35, width: 60, height: 24, bottom: 94, right: 95 }, 'Focus', expect.any(Function));
    frame.remove();
    dispatch(valid);
    expect(intent).toHaveBeenCalledTimes(1);
  });

  it('queues early feedback and sends only opaque occurrence keys into the original frame', () => {
    const { frame, capability, dispatch } = mount();
    const original = frame.srcdoc;
    const post = vi.spyOn(frame.contentWindow!, 'postMessage').mockImplementation(() => {});
    SendSemanticFrameFeedback(document.body, link.ID, 'Confirm');
    expect(post).not.toHaveBeenCalled();
    dispatch({ Type: 'Ready' });
    SendSemanticFrameFeedback(document.body, link.ID, 'Dismiss');
    SendSemanticFrameFeedback(document.body, link.ID, 'Restore');
    SendSemanticFrameFeedback(document.body, 'different-link', 'Dismiss');
    expect(post.mock.calls).toEqual(['Confirm', 'Dismiss', 'Restore'].map(Type =>
      [{ Type, Version: 1, Capability: capability, MentionID: 'm0' }, '*']));
    expect(document.querySelector('iframe')).toBe(frame);
    expect(frame.srcdoc).toBe(original);
  });

  it('runs the trusted bootstrap and reversibly updates the exact marker without replacing the document', () => {
    const { frame, capability } = mount();
    // jsdom does not navigate srcdoc. Explicitly load this synthetic fixture to exercise both command branches.
    const out = vi.spyOn(frame.contentWindow!.parent, 'postMessage').mockImplementation(() => {});
    const doc = frame.contentDocument!;
    doc.open();
    doc.write(frame.srcdoc);
    doc.close();
    const marker = doc.querySelector<HTMLElement>('[data-mj-mention]')!;
    expect(doc.body.classList.contains('interactive')).toBe(true);
    vi.spyOn(marker, 'getBoundingClientRect').mockReturnValue(new DOMRect(8, 10, 60, 12));
    marker.focus();
    marker.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    marker.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    marker.click();
    marker.blur();
    expect(out.mock.calls.map(([event]) => event.Type)).toEqual(['Ready', 'Focus', 'Activate', 'Escape', 'Activate', 'Blur']);
    expect(out).toHaveBeenCalledWith({
      Version: 1, Capability: capability, Type: 'Activate', MentionID: 'm0', Rect: { X: 8, Y: 10, Width: 60, Height: 12 },
    }, '*');
    const send = (Type: string, Capability = capability, source: Window = frame.contentWindow!.parent) =>
      frame.contentWindow!.dispatchEvent(new MessageEvent('message', {
        source, data: { Version: 1, Capability, Type, MentionID: 'm0' },
      }));
    send('Dismiss', 'bad');
    send('Dismiss', capability, frame.contentWindow!);
    expect(marker.isConnected).toBe(true);
    send('Focus');
    expect(doc.activeElement).toBe(marker);
    expect(out).toHaveBeenCalledTimes(6);
    send('Confirm');
    expect(marker.dataset['verification']).toBe('verified');
    send('Restore');
    expect(marker.dataset['verification']).toBe('suggested');
    send('Dismiss');
    expect(doc.querySelector('[data-mj-mention]')).toBeNull();
    expect(doc.querySelector('p')?.textContent).toBe(text);
    send('Restore');
    expect(doc.querySelector('[data-mj-mention]')).toBe(marker);
    expect(frame.contentDocument).toBe(doc);
  });
});

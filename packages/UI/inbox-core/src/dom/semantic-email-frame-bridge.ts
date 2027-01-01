import type { RecordPreviewAnchorRect } from '@memberjunction/record-preview-core';
import { InboxIdsEqual } from '../engines/inbox-ids.js';
import { ResolveInboxMentionDecoration } from '../engines/semantic-mention-decoration.engine.js';
import { ResolveInboxMentionRanges } from '../engines/semantic-mention-ranges.engine.js';
import type { InboxEntityLinkModel } from '../types/inbox-models.js';
import type { InboxDomListenerBag } from './dom-helpers.js';

type Intent = 'PointerEnter' | 'PointerLeave' | 'Focus' | 'Blur' | 'Activate' | 'Escape';
type Feedback = 'Confirm' | 'Dismiss' | 'Restore';
type Command = Feedback | 'Focus';
type Occurrences = Map<string, InboxEntityLinkModel>;

/** Supplied only for the primary body. Link and storage identities stay outside the frame. */
export interface SemanticEmailMentions {
  Text: string;
  Links: readonly InboxEntityLinkModel[];
  Listeners: InboxDomListenerBag;
  OnIntent: (link: InboxEntityLinkModel, rect: RecordPreviewAnchorRect, intent: Intent, restoreFocus: () => void) => void;
  OnLinkActivate?: () => void;
}

const bridges = new WeakMap<HTMLIFrameElement, (linkID: string, command: Feedback) => void>();

/** Propagate a local transition or its rollback without reloading mail or losing scroll. */
export function SendSemanticFrameFeedback(root: HTMLElement, linkID: string, command: Feedback): void {
  for (const frame of root.querySelectorAll('iframe')) bridges.get(frame)?.(linkID, command);
}

const allowedTags = new Set([
  'p', 'div', 'span', 'strong', 'b', 'i', 'em', 'u', 's', 'sub', 'sup', 'small', 'a', 'img',
  'br', 'hr', 'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td',
  'blockquote', 'code', 'pre', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'section', 'article',
]);
const dropSubtree = new Set([
  'script', 'style', 'noscript', 'template', 'form', 'textarea', 'select', 'object', 'iframe',
  'audio', 'video', 'embed', 'title', 'xmp', 'plaintext', 'noembed', 'noframes',
]);

/** Keep only already authorized raster images and explicit external navigation. */
function sanitizeAttributes(element: Element, externalImages: boolean): void {
  const href = element.getAttribute('href')?.trim();
  const src = element.getAttribute('src')?.trim();
  const alt = element.getAttribute('alt');
  for (const attr of Array.from(element.attributes)) element.removeAttributeNode(attr);
  if (element.localName === 'a' && href && /^(?:https?:\/\/|mailto:|tel:)/i.test(href)) {
    element.setAttribute('href', href);
    element.setAttribute('target', '_blank');
    element.setAttribute('rel', 'noopener noreferrer');
  }
  if (element.localName !== 'img') return;
  if (!src || !(/^data:image\/(?:png|jpe?g|gif|webp|avif);base64,[\w+/=]+$/i.test(src)
    || (externalImages && /^https:\/\//i.test(src)))) {
    element.remove();
    return;
  }
  element.setAttribute('referrerpolicy', 'no-referrer');
  element.setAttribute('src', src);
  if (alt) element.setAttribute('alt', alt);
}

/** The template's inert owner document cannot issue resource requests or upgrade custom elements. */
function sanitizeBody(doc: Document, html: string, externalImages: boolean): HTMLTemplateElement {
  const template = doc.createElement('template');
  template.innerHTML = html;
  for (const element of template.content.querySelectorAll('*')) {
    const tag = element.localName;
    if (element.namespaceURI !== 'http://www.w3.org/1999/xhtml' || dropSubtree.has(tag)) {
      element.remove();
    } else if (!allowedTags.has(tag)) {
      const wrapper = template.content.ownerDocument.createElement('span');
      if (tag === 'button') wrapper.dataset['excluded'] = '';
      while (element.firstChild) wrapper.appendChild(element.firstChild);
      element.replaceWith(wrapper);
    } else {
      sanitizeAttributes(element, externalImages);
    }
  }
  // Discard comments too, including conditional mail-client markup.
  const comments = doc.createTreeWalker(template.content, NodeFilter.SHOW_COMMENT);
  const removed: Node[] = [];
  while (comments.nextNode()) removed.push(comments.currentNode);
  for (const comment of removed) comment.parentNode?.removeChild(comment);
  return template;
}

interface TextRun {
  Node: Text;
  Start: number;
  End: number;
  NodeOffset: number;
}

const blocks = 'p,div,li,tr,td,th,h1,h2,h3,h4,h5,h6,section,article,blockquote,pre';

/** Align text at the start of the canonical body, tolerating only HTML whitespace differences.
 * Never search for a matching phrase. An ambiguous body stops alignment at its first divergence. */
function alignedRuns(content: DocumentFragment, text: string): TextRun[] {
  const walker = content.ownerDocument.createTreeWalker(content, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  const runs: TextRun[] = [];
  let offset = 0;
  let whitespace = false;
  let previousBlock: Element | null = null;
  while (walker.nextNode()) {
    if (walker.currentNode.nodeType === Node.ELEMENT_NODE) {
      if ((walker.currentNode as Element).matches(blocks + ',br,hr')) whitespace = true;
      continue;
    }
    const node = walker.currentNode as Text;
    const block = node.parentElement?.closest(blocks) ?? null;
    for (const word of node.data.matchAll(/\S+/gu)) {
      const start = offset;
      while (offset < text.length && /\s/u.test(text.charAt(offset))) offset++;
      const separated = whitespace || word.index > 0 || previousBlock !== block;
      if (start && separated !== (offset > start)) {
        // A joined word in the HTML cannot be a standalone match in the canonical body.
        if (!separated) runs.pop();
        return runs;
      }
      if (!text.startsWith(word[0], offset)) return runs;
      runs.push({ Node: node, NodeOffset: word.index, Start: offset, End: offset + word[0].length });
      offset += word[0].length;
      previousBlock = block;
      whitespace = false;
    }
    whitespace ||= /\s$/u.test(node.data);
  }
  return runs;
}

function mappedRange(runs: TextRun[], start: number, end: number, exact: string): Range | null {
  const first = runs.find(run => run.End > start);
  const last = runs.find(run => run.End >= end);
  if (!first || !last || first.Start > start || last.Start >= end) return null;
  const from = first.Node.parentElement;
  const to = last.Node.parentElement;
  const excluded = 'a,pre,code,blockquote,[data-excluded]';
  if (from?.closest(excluded) || to?.closest(excluded) || (from?.closest(blocks) ?? null) !== (to?.closest(blocks) ?? null)) return null;
  const range = first.Node.ownerDocument.createRange();
  range.setStart(first.Node, first.NodeOffset + start - first.Start);
  range.setEnd(last.Node, last.NodeOffset + end - last.Start);
  if (range.toString() !== exact || range.cloneContents().querySelector(excluded + ',img,br,hr')) return null;
  return range;
}

/** Small local line icons avoid loading fonts or remote assets in the opaque document. */
function iconPath(icon: string): string {
  if (icon.includes('dropbox')) return 'M6 2 1 5l5 3 5-3zM16 2l-5 3 5 3 5-3zM6 8l-5 3 5 3 5-3zM16 8l-5 3 5 3 5-3zM6 17l5 3 5-3';
  if (icon.includes('book')) return 'M5 18V4h14v16H5a2 2 0 0 1 0-4h14M10 4v7l3-2 3 2V4';
  if (icon.includes('file')) return 'M5 2h9l5 5v15H5zM14 2v6h5M9 12h6M9 16h5';
  if (icon.includes('clock')) return 'M3 10a9 9 0 1 1 1 7M3 4v6h6M12 7v6l4 2';
  if (icon.includes('triangle')) return 'M12 3 2 21h20zM12 10v4m0 3v1';
  return 'M2 4h20v16H2zM6 10a2 2 0 1 1 4 0 2 2 0 0 1-4 0M5 16q3-5 6 0M14 10h5M14 14h4';
}

function markMentions(template: HTMLTemplateElement, options: SemanticEmailMentions): Occurrences {
  const text = options.Text.replace(/\r\n/g, '\n');
  // Rich mail may only use an exact anchor, even for legacy unpositioned T0 rows.
  const anchored = options.Links.filter(link =>
    link.StartOffset != null && link.EndOffset != null && Number.isSafeInteger(link.StartOffset) &&
    Number.isSafeInteger(link.EndOffset) && link.StartOffset >= 0 && link.EndOffset <= text.length &&
    text.slice(link.StartOffset, link.EndOffset) === link.MatchedText);
  const ranges = ResolveInboxMentionRanges(text, anchored);
  const occurrences: Occurrences = new Map();
  const runs = alignedRuns(template.content, text);
  for (const { Start, End, Link } of [...ranges].reverse()) {
    const range = mappedRange(runs, Start, End, Link.MatchedText);
    if (!range) continue;
    const decoration = ResolveInboxMentionDecoration(Link);
    const marker = template.content.ownerDocument.createElement('span');
    const key = 'm' + occurrences.size;
    marker.dataset['mjMention'] = key;
    marker.dataset['category'] = decoration.Category;
    marker.dataset['verification'] = decoration.Verification;
    marker.setAttribute('role', 'button');
    marker.setAttribute('aria-haspopup', 'dialog');
    // A host CSP may disallow even the nonced bootstrap. Keep a readable, non-interactive fallback.
    marker.setAttribute('inert', '');
    marker.tabIndex = 0;
    marker.innerHTML = `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${iconPath(decoration.IconClass)}"/></svg>`;
    marker.appendChild(range.extractContents());
    range.insertNode(marker);
    occurrences.set(key, Link);
  }
  return occurrences;
}

// Fixed bootstrap, never interpolate sender content, targets, or even capability values here.
// Only the parent may mutate presentation. The frame sends intent and clipped viewport geometry.
const bootstrap = `
(() => {
  const Capability = document.currentScript.dataset.capability;
  const markers = new Map();
  const send = message => parent.postMessage({ Version: 1, Capability, ...message }, '*');
  let restoring = false;
  for (const marker of document.querySelectorAll('[data-mj-mention]')) {
    const MentionID = marker.dataset.mjMention;
    markers.set(MentionID, { marker });
    marker.removeAttribute('inert');
    marker.setAttribute('aria-description', marker.dataset.verification);
    const notify = Type => {
      if (restoring || !marker.isConnected) return;
      const rect = marker.getBoundingClientRect();
      const X = Math.max(0, rect.left), Y = Math.max(0, rect.top);
      const Width = Math.min(innerWidth, rect.right) - X;
      const Height = Math.min(innerHeight, rect.bottom) - Y;
      if (Width > 0 && Height > 0) send({ Type, MentionID, Rect: { X, Y, Width, Height } });
    };
    marker.onpointerenter = () => notify('PointerEnter');
    marker.onpointerleave = () => notify('PointerLeave');
    marker.onfocus = () => notify('Focus');
    marker.onblur = () => notify('Blur');
    marker.onclick = () => notify('Activate');
    marker.onkeydown = e => {
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'Escape') {
        e.preventDefault();
        notify(e.key === 'Escape' ? 'Escape' : 'Activate');
      }
    };
  }
  addEventListener('message', event => {
    const data = event.data;
    if (event.source !== parent || data?.Version !== 1 || data.Capability !== Capability) return;
    const entry = markers.get(data.MentionID);
    if (!entry) return;
    const marker = entry.marker;
    switch (data.Type) {
      case 'Confirm':
        entry.previous = marker.dataset.verification;
        marker.dataset.verification = 'verified';
        marker.setAttribute('aria-description', 'verified');
        break;
      case 'Dismiss':
        if (!marker.isConnected) return;
        entry.text = document.createTextNode(marker.textContent);
        marker.replaceWith(entry.text);
        break;
      case 'Restore':
        if (entry.text) {
          entry.text.replaceWith(marker);
          delete entry.text;
        } else if (entry.previous) {
          marker.dataset.verification = entry.previous;
          marker.setAttribute('aria-description', entry.previous);
          delete entry.previous;
        }
        break;
      case 'Focus':
        restoring = true;
        marker.focus({ preventScroll: true });
        restoring = false;
        break;
    }
  });
  document.addEventListener('click', event => {
    const anchor = event.target instanceof Element ? event.target.closest('a[href]') : null;
    if (anchor) send({ Type: 'LinkActivate' });
  });
  document.body.classList.add('interactive');
  send({ Type: 'Ready' });
})();
`;

interface FrameEvent {
  Version: number;
  Capability: string;
  Type: Intent | 'Ready' | 'LinkActivate';
  MentionID?: string;
  Rect?: { X: number; Y: number; Width: number; Height: number };
}

const intents = new Set<Intent>(['PointerEnter', 'PointerLeave', 'Focus', 'Blur', 'Activate', 'Escape']);

function anchorRect(frame: HTMLIFrameElement, rect: FrameEvent['Rect']): RecordPreviewAnchorRect | null {
  if (!rect) return null;
  const { X, Y, Width, Height } = rect;
  const bounds = frame.getBoundingClientRect();
  const widthPx = frame.clientWidth || bounds.width;
  const heightPx = frame.clientHeight || bounds.height;
  if (![X, Y, Width, Height].every(Number.isFinite) || X < 0 || Y < 0 || Width <= 0 || Height <= 0 ||
      X + Width > widthPx || Y + Height > heightPx || bounds.width <= 0 || bounds.height <= 0) return null;
  const sx = bounds.width / (frame.offsetWidth || widthPx);
  const sy = bounds.height / (frame.offsetHeight || heightPx);
  const left = bounds.left + (frame.clientLeft + X) * sx;
  const top = bounds.top + (frame.clientTop + Y) * sy;
  const width = Width * sx, height = Height * sy;
  return { left, top, width, height, right: left + width, bottom: top + height };
}

function listen(frame: HTMLIFrameElement, options: SemanticEmailMentions, occurrences: Occurrences, capability: string): void {
  const pending: Array<() => void> = [];
  let ready = false;
  const send = (MentionID: string, Type: Command) => {
    const post = () => frame.contentWindow?.postMessage({ Version: 1, Capability: capability, MentionID, Type }, '*');
    if (ready) post();
    else pending.push(post);
  };
  bridges.set(frame, (linkID, command) => {
    for (const [key, link] of occurrences) {
      if (InboxIdsEqual(linkID, link.ID)) send(key, command);
    }
  });
  options.Listeners.Add(frame.ownerDocument.defaultView!, 'message', event => {
    const message = event as MessageEvent<FrameEvent>;
    if (!frame.isConnected || !frame.contentWindow || message.source !== frame.contentWindow || message.origin !== 'null') return;
    const data = message.data;
    if (data?.Version !== 1 || data.Capability !== capability) return;
    if (data.Type === 'Ready') {
      ready = true;
      pending.splice(0).forEach(post => post());
      return;
    }
    if (data.Type === 'LinkActivate') {
      if (ready) options.OnLinkActivate?.();
      return;
    }
    const key = data.MentionID;
    if (!ready || !intents.has(data.Type) || typeof key !== 'string') return;
    const link = occurrences.get(key);
    const rect = anchorRect(frame, data.Rect);
    if (link && rect) options.OnIntent(link, rect, data.Type, () => send(key, 'Focus'));
  });
}

function randomToken(crypto: Crypto): string {
  // Independent 128-bit nonce and capability for each generated document.
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
}

/** Only simple color literals cross the document boundary, never arbitrary host CSS. */
function themeStyles(doc: Document, dark: boolean): string {
  const style = doc.defaultView!.getComputedStyle(doc.documentElement);
  const color = (token: string, fallback: string): string => {
    const value = style.getPropertyValue(token).trim();
    return /^(?:#[\da-f]{3,8}|(?:rgba?|hsla?|oklch)\([\d.,%\s/+\-]+\))$/i.test(value) ? value : fallback;
  };
  const link = color('--mj-text-link', 'LinkText');
  return `
    body{margin:0;padding:8px 12px;overflow-wrap:anywhere;font:14px/1.55 system-ui,sans-serif;
      color-scheme:${dark ? 'dark' : 'light'};background:${dark ? color('--mj-bg-surface', 'Canvas') : 'Canvas'};
      color:${dark ? color('--mj-text-primary', 'CanvasText') : 'CanvasText'}}
    p{margin:0 0 8px}img,table{max-width:100%}pre{white-space:pre-wrap}a{color:${link}}
    [data-mj-mention]>svg{display:none}
    .interactive [data-mj-mention]{--mj-inbox-mention-accent:${link};color:var(--mj-inbox-mention-accent);font-weight:500;
      border-bottom:1.5px dotted color-mix(in srgb,var(--mj-inbox-mention-accent) 69%,transparent);
      padding-bottom:1px;cursor:pointer;border-radius:2px 2px 0 0;box-decoration-break:clone;
      transition:color 180ms,background-color 180ms,border-color 180ms,box-shadow 180ms}
    .interactive [data-category="DocumentOrPolicy"]{--mj-inbox-mention-accent:${color('--mj-text-violet', link)}}
    .interactive [data-category="SimilarOrCommitment"]{--mj-inbox-mention-accent:${color('--mj-status-warning', link)};
      color:${color('--mj-status-warning-text', link)}}
    .interactive [data-verification="verified"]{border-bottom:1.5px solid color-mix(in srgb,var(--mj-inbox-mention-accent) 79%,transparent)}
    .interactive [data-mj-mention]>svg{display:inline;width:.82em;height:.82em;margin-inline-end:0.28em;
      vertical-align:-.065em;opacity:.78;stroke:currentColor;stroke-width:2;stroke-linejoin:round;fill:none}
    .interactive [data-mj-mention]:is(:hover,:focus-visible){background:color-mix(in srgb,var(--mj-inbox-mention-accent) 10%,transparent);
      border-color:var(--mj-inbox-mention-accent);box-shadow:0 0 0 2px color-mix(in srgb,var(--mj-inbox-mention-accent) 10%,transparent)}
    .interactive [data-mj-mention]:focus-visible{outline:2px solid currentColor;outline-offset:2px}
    @media(forced-colors:active){.interactive [data-mj-mention]{color:LinkText;border-color:LinkText}}
    @media(prefers-reduced-motion:reduce){.interactive [data-mj-mention]{transition:none}}
  `;
}

/** Upgrade only a primary message whose canonical text maps to trusted, sanitized markers. */
export function MountSemanticEmailFrame(
  frame: HTMLIFrameElement, html: string, options: SemanticEmailMentions, dark: boolean, externalImages: boolean,
): boolean {
  const doc = frame.ownerDocument;
  const crypto = doc.defaultView?.crypto;
  if (!crypto || !options.Text || !options.Links.length) return false;
  const template = sanitizeBody(doc, html, externalImages);
  const occurrences = markMentions(template, options);
  if (!occurrences.size) return false;
  const nonce = randomToken(crypto);
  const capability = randomToken(crypto);
  const csp = `default-src 'none'; script-src 'nonce-${nonce}'; script-src-attr 'none'; style-src 'unsafe-inline';
    img-src data:${externalImages ? ' https:' : ''}; base-uri 'none'; form-action 'none'; object-src 'none'; connect-src 'none'`;
  frame.setAttribute('sandbox', 'allow-scripts allow-popups allow-popups-to-escape-sandbox');
  frame.srcdoc = `<!doctype html><html><head><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="${csp}"><meta name="referrer" content="no-referrer">
    <style>${themeStyles(doc, dark)}</style></head><body>${template.innerHTML}
    <script nonce="${nonce}" data-capability="${capability}">${bootstrap}</script></body></html>`;
  listen(frame, options, occurrences, capability);
  return true;
}

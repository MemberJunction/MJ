/**
 * Inline entity hyperlink overlay and bare-URL auto-linker for sanitized native chat DOM nodes.
 * Keeps `chat-html-sanitizer.ts` focused on HTML parsing/sanitization and within line budgets.
 */

import type { InboxEntityLinkModel } from '../types/inbox-models.js';
import { NormalizeSafeChatHref } from './chat-html-sanitizer.js';
import { CreateSemanticMentionTrigger } from './semantic-mention-trigger.js';
import { ResolveInboxMentionRanges } from '../engines/semantic-mention-ranges.engine.js';

const SKIP_ENTITY_OVERLAY_ANCESTORS: ReadonlySet<string> = new Set([
  'A',
  'BUTTON',
  'CODE',
  'PRE',
]);

const BARE_URL_RE = /https?:\/\/[^\s<>()]+/gi;

function hasDisallowedEntityAncestor(node: Node, root: HTMLElement): boolean {
  let curr: Node | null = node.parentNode;
  while (curr && curr !== root) {
    if (curr.nodeType === 1) {
      const el = curr as Element;
      if (
        SKIP_ENTITY_OVERLAY_ANCESTORS.has(el.tagName.toUpperCase()) ||
        el.classList.contains('mj-inbox-chat-mention')
      ) {
        return true;
      }
    }
    curr = curr.parentNode;
  }
  return false;
}

function appendLinkifiedTextSegment(doc: Document, target: DocumentFragment, segment: string): void {
  BARE_URL_RE.lastIndex = 0;
  let lastIndex = 0;
  let match: RegExpExecArray | null = BARE_URL_RE.exec(segment);
  while (match !== null) {
    const start = match.index;
    let rawUrl = match[0];
    let trailing = '';
    while (/[.,;:!?)]$/.test(rawUrl)) {
      trailing = rawUrl.slice(-1) + trailing;
      rawUrl = rawUrl.slice(0, -1);
    }
    if (start > lastIndex) {
      target.appendChild(doc.createTextNode(segment.slice(lastIndex, start)));
    }
    const safeHref = rawUrl ? NormalizeSafeChatHref(rawUrl) : null;
    if (safeHref) {
      const anchor = doc.createElement('a');
      anchor.className = 'mj-inbox-chat-link';
      anchor.setAttribute('href', safeHref);
      anchor.setAttribute('target', '_blank');
      anchor.setAttribute('rel', 'noopener noreferrer');
      anchor.textContent = rawUrl;
      target.appendChild(anchor);
    } else if (rawUrl) {
      target.appendChild(doc.createTextNode(rawUrl));
    }
    if (trailing) {
      target.appendChild(doc.createTextNode(trailing));
    }
    lastIndex = start + match[0].length;
    match = BARE_URL_RE.exec(segment);
  }
  if (lastIndex < segment.length) {
    target.appendChild(doc.createTextNode(segment.slice(lastIndex)));
  }
}

/**
 * Overlay interactive inline entity hyperlink buttons (and auto-linkified bare URLs)
 * directly inside sanitized native chat DOM nodes, skipping `<a>`, `<button>`, `<code>`, `<pre>`,
 * and `@mention` spans so HTML structure stays clean and valid.
 */
export function OverlayInlineEntityLinksOnDom(
  doc: Document,
  container: HTMLElement,
  links: ReadonlyArray<InboxEntityLinkModel>,
  bindTrigger: (btn: HTMLButtonElement, link: InboxEntityLinkModel) => void,
  canonicalBody?: string,
): void {
  // Count excluded runs too. Dropping them shifts all following offsets.
  const canonical = canonicalBody?.replace(/\r\n/g, '\n');
  const { Runs: runs, Text: text } = collectRuns(doc, container, canonical);
  // Never slide an occurrence onto another copy of a phrase after stripping reply history.
  const candidates = canonical && canonical.trimEnd() !== text.trimEnd()
    ? links.filter(link => link.SourceOrigin !== 'SemanticSpan' && !link.IsAIMatched) : links;
  const urls = Array.from(text.matchAll(BARE_URL_RE));
  const hits = ResolveInboxMentionRanges(text, candidates, 0, (start, end) =>
    !runs.some(run => run.Excluded && run.Start < end && run.End > start) &&
    !urls.some(url => url.index! < end && url.index! + url[0].length > start));
  for (const hit of hits.reverse()) {
    const first = runs.find(run => run.End > hit.Start);
    const last = runs.find(run => run.End >= hit.End);
    if (!first || !last || first.Start > hit.Start || last.Start >= hit.End ||
        first.Node.parentElement?.closest('p,li,div') !== last.Node.parentElement?.closest('p,li,div')) continue;
    const range = doc.createRange();
    range.setStart(first.Node, hit.Start - first.Start);
    range.setEnd(last.Node, hit.End - last.Start);
    // Only span harmless inline formatting. Never extract interactive or block elements.
    if (Array.from(range.cloneContents().querySelectorAll('*')).some(el =>
      !/^(B|STRONG|EM|I|U|S|SPAN|SMALL|MARK|SUB|SUP)$/.test(el.tagName) ||
      el.classList.contains('mj-inbox-chat-mention'))) continue;
    const button = CreateSemanticMentionTrigger(doc, '', hit.Link);
    button.appendChild(range.extractContents());
    range.insertNode(button);
    bindTrigger(button, hit.Link);
  }

  for (const run of collectRuns(doc, container).Runs) {
    BARE_URL_RE.lastIndex = 0;
    if (run.Excluded || !BARE_URL_RE.test(run.Node.data)) continue;
    const fragment = doc.createDocumentFragment();
    appendLinkifiedTextSegment(doc, fragment, run.Node.data);
    run.Node.replaceWith(fragment);
  }
}

function collectRuns(doc: Document, container: HTMLElement, canonical?: string) {
  const walker = doc.createTreeWalker(container, 5 /* SHOW_ELEMENT | SHOW_TEXT */);
  const runs: { Node: Text; Start: number; End: number; Excluded: boolean }[] = [];
  let text = '';
  let separated = true;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeType === 1) {
      if ((node as Element).matches('br,p,li,div,pre')) separated = true;
      continue;
    }
    // The renderer turns line breaks into elements and trims paragraph edges.
    // Only recover whitespace at those boundaries, never search ahead for words.
    if (separated) {
      const whitespace = canonical?.slice(text.length).match(/^\s*/u)?.[0];
      text += whitespace ?? (text ? '\n' : '');
      separated = false;
    }
    const start = text.length;
    text += node.nodeValue ?? '';
    runs.push({ Node: node as Text, Start: start, End: text.length, Excluded: hasDisallowedEntityAncestor(node, container) });
  }
  return { Runs: runs, Text: text };
}

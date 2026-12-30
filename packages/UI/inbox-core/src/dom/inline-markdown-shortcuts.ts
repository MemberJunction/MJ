/**
 * Live inline Markdown input shortcuts for the Inbox WYSIWYG composer surface:
 * - `` `code` `` -> `<code>code</code>`
 * - ```` ```code``` ```` -> `<pre><code>code</code></pre>`
 * - `**bold**` -> `<strong>bold</strong>`
 * - `*italic*` -> `<em>italic</em>`
 *
 * Pure DOM manipulation (zero `innerHTML`), never triggers inside existing `<code>`,
 * `<pre>`, or `<a>` elements, and places the caret cleanly outside the inserted node
 * so subsequent typing continues in normal body prose.
 */

const EXCLUDED_ANCESTOR_TAGS: ReadonlySet<string> = new Set(['CODE', 'PRE', 'A']);

interface InlineMarkdownMatch {
  StartOffset: number;
  EndOffset: number;
  InnerText: string;
  Kind: 'fencedCode' | 'inlineCode' | 'bold' | 'italic';
}

function isInsideExcludedTag(node: Node, boundary: HTMLElement): boolean {
  let current: Node | null = node;
  while (current && current !== boundary) {
    if (current.nodeType === 1) {
      const tag = (current as Element).tagName.toUpperCase();
      if (EXCLUDED_ANCESTOR_TAGS.has(tag)) {
        return true;
      }
    }
    current = current.parentNode;
  }
  return false;
}

/**
 * Detect whether the text immediately preceding the caret ends with a completed
 * inline Markdown construct. Pure function for direct unit testing.
 */
export function DetectInlineMarkdownShortcut(textBeforeCaret: string): InlineMarkdownMatch | null {
  if (!textBeforeCaret || textBeforeCaret.length < 3) {
    return null;
  }
  const len = textBeforeCaret.length;
  const lastChar = textBeforeCaret[len - 1];

  if (lastChar === '`') {
    // 1. Triple-backtick fenced code block ```...```
    if (textBeforeCaret.endsWith('```') && len >= 7) {
      const openIdx = textBeforeCaret.lastIndexOf('```', len - 4);
      if (openIdx >= 0) {
        const inner = textBeforeCaret.slice(openIdx + 3, len - 3);
        if (inner.trim().length > 0 && !inner.includes('```')) {
          return {
            StartOffset: openIdx,
            EndOffset: len,
            InnerText: inner.replace(/^\n+|\n+$/g, ''),
            Kind: 'fencedCode',
          };
        }
      }
      return null;
    }

    // Never match inline code if typing double backtick (``) toward a triple-backtick fence.
    if (textBeforeCaret.endsWith('``')) {
      return null;
    }

    // 2. Single-backtick inline code `...`
    const openTick = textBeforeCaret.lastIndexOf('`', len - 2);
    if (openTick >= 0) {
      const prevBeforeOpen = openTick > 0 ? textBeforeCaret[openTick - 1] : '';
      const inner = textBeforeCaret.slice(openTick + 1, len - 1);
      if (
        prevBeforeOpen !== '`' &&
        inner.length > 0 &&
        !inner.startsWith('`') &&
        !inner.endsWith('`') &&
        !inner.includes('\n') &&
        inner.trim().length > 0
      ) {
        return {
          StartOffset: openTick,
          EndOffset: len,
          InnerText: inner,
          Kind: 'inlineCode',
        };
      }
    }
    return null;
  }

  if (lastChar === '*') {
    // 3. Bold **...**
    if (textBeforeCaret.endsWith('**') && len >= 5) {
      const openIdx = textBeforeCaret.lastIndexOf('**', len - 3);
      if (openIdx >= 0) {
        const prevBeforeOpen = openIdx > 0 ? textBeforeCaret[openIdx - 1] : '';
        const inner = textBeforeCaret.slice(openIdx + 2, len - 2);
        if (
          prevBeforeOpen !== '*' &&
          inner.length > 0 &&
          !/^\s|\s$/.test(inner) &&
          !inner.includes('*') &&
          !inner.includes('\n')
        ) {
          return {
            StartOffset: openIdx,
            EndOffset: len,
            InnerText: inner,
            Kind: 'bold',
          };
        }
      }
      return null;
    }

    // 4. Italic *...* (guarded so `**bold*` never triggers italic before the closing `**`!)
    const openStar = textBeforeCaret.lastIndexOf('*', len - 2);
    if (openStar >= 0) {
      const prevBeforeOpen = openStar > 0 ? textBeforeCaret[openStar - 1] : '';
      const inner = textBeforeCaret.slice(openStar + 1, len - 1);
      if (
        prevBeforeOpen !== '*' &&
        inner.length > 0 &&
        !/^\s|\s$/.test(inner) &&
        !inner.includes('*') &&
        !inner.includes('\n')
      ) {
        return {
          StartOffset: openStar,
          EndOffset: len,
          InnerText: inner,
          Kind: 'italic',
        };
      }
    }
  }

  return null;
}

function createFormattedNode(doc: Document, match: InlineMarkdownMatch): HTMLElement {
  if (match.Kind === 'fencedCode') {
    const pre = doc.createElement('pre');
    const code = doc.createElement('code');
    code.textContent = match.InnerText;
    pre.appendChild(code);
    return pre;
  }
  const tag =
    match.Kind === 'inlineCode' ? 'code' : match.Kind === 'bold' ? 'strong' : 'em';
  const el = doc.createElement(tag);
  el.textContent = match.InnerText;
  return el;
}

/**
 * Inspect the current collapsed caret inside `surface` and replace a completed inline Markdown
 * pattern (`` `code` ``, ```` ```code``` ````, `**bold**`, `*italic*`) with its semantic HTML
 * element, placing the caret cleanly outside the new element.
 *
 * Returns `true` if a replacement was performed.
 */
export function TryApplyInlineMarkdownShortcut(doc: Document, surface: HTMLElement): boolean {
  const sel = doc.defaultView?.getSelection?.() ?? doc.getSelection?.();
  if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) {
    return false;
  }
  const anchorNode = sel.anchorNode;
  if (!anchorNode || anchorNode.nodeType !== 3 || !surface.contains(anchorNode)) {
    return false;
  }
  if (isInsideExcludedTag(anchorNode, surface)) {
    return false;
  }

  const textNode = anchorNode as Text;
  const caretOffset = sel.anchorOffset;
  if (caretOffset < 3 || caretOffset > textNode.data.length) {
    return false;
  }

  const beforeCaret = textNode.data.slice(0, caretOffset);
  const match = DetectInlineMarkdownShortcut(beforeCaret);
  if (!match) {
    return false;
  }

  const parent = textNode.parentNode;
  if (!parent) {
    return false;
  }

  const prefixText = textNode.data.slice(0, match.StartOffset);
  const suffixText = textNode.data.slice(match.EndOffset);
  const formattedEl = createFormattedNode(doc, match);

  const frag = doc.createDocumentFragment();
  if (prefixText.length > 0) {
    frag.appendChild(doc.createTextNode(prefixText));
  }
  frag.appendChild(formattedEl);

  // Place a caret-exit text node immediately after the formatted element so subsequent typing
  // stays outside `<code>`/`<strong>`/`<em>`/`<pre>` rather than getting trapped inside.
  const exitText = suffixText.length > 0 ? suffixText : '\u200B';
  const exitNode = doc.createTextNode(exitText);
  frag.appendChild(exitNode);

  parent.replaceChild(frag, textNode);

  if (typeof doc.createRange === 'function') {
    const nextRange = doc.createRange();
    nextRange.setStart(exitNode, suffixText.length > 0 ? 0 : 1);
    nextRange.collapse(true);
    sel.removeAllRanges();
    sel.addRange(nextRange);
  }
  return true;
}

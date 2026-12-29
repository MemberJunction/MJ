import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

/**
 * Layout contract for the MJ Meet 2.0 whiteboard fixes, asserted against the shipped stylesheets
 * (jsdom has no layout engine, so overlap is proven from the CSS contract instead of pixels):
 *
 * 1. The floating toolbar reserves the bottom-left page-strip band (max-height with clearance) and
 *    folds into columns on short boards, so the two never overlap at any desktop / Studio Board height.
 * 2. The persistence chip shows exactly one phrasing: the short chip is hidden by default and only
 *    swapped in (with the long prose hidden) inside the narrow `wb-host` container query.
 */
const here = dirname(fileURLToPath(import.meta.url));
const css = (file: string): string => readFileSync(join(here, '..', 'lib', file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** Returns the declaration block of the first rule whose selector exactly matches, optionally inside an at-rule body. */
function ruleBody(source: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`(?:^|[}\\s])${escaped}\\s*\\{([^}]*)\\}`, 'm').exec(source);
  if (!match) {
    throw new Error(`rule "${selector}" not found`);
  }
  return match[1];
}

/** Returns the body of an `@container <name> (<query>)` block. */
function containerBlock(source: string, name: string, query: string): string {
  const start = source.indexOf(`@container ${name} (${query})`);
  if (start < 0) {
    throw new Error(`@container ${name} (${query}) not found`);
  }
  let depth = 0;
  let open = -1;
  for (let i = start; i < source.length; i++) {
    if (source[i] === '{') {
      depth++;
      if (open < 0) open = i;
    } else if (source[i] === '}') {
      depth--;
      if (depth === 0) return source.slice(open + 1, i);
    }
  }
  throw new Error('unterminated container block');
}

describe('whiteboard toolbar vs page strip — reserved, non-overlapping space', () => {
  const toolbar = css('whiteboard-toolbar.component.css');
  const pages = css('whiteboard-pages.component.css');
  const host = css('whiteboard-host.component.css');

  it('anchors the page strip to the bottom-left band', () => {
    const body = ruleBody(pages, ':host');
    expect(body).toMatch(/bottom:\s*14px/);
    expect(body).toMatch(/left:\s*14px/);
  });

  it('caps the toolbar height above the page-strip clearance band', () => {
    const body = ruleBody(toolbar, ':host');
    expect(body).toMatch(/top:\s*14px/);
    expect(body).toMatch(/max-height:\s*calc\(100% - 14px - var\(--wb-page-strip-clearance, 76px\)\)/);
  });

  it('declares the board wrap as a size container carrying the clearance token', () => {
    const body = ruleBody(host, '.board-wrap');
    expect(body).toMatch(/container-type:\s*size/);
    expect(body).toMatch(/container-name:\s*wb-board/);
    expect(body).toMatch(/--wb-page-strip-clearance:\s*76px/);
    // clearance must exceed the strip's own footprint (14px offset + 26px chips + 8px padding/border)
    const clearance = Number(/--wb-page-strip-clearance:\s*(\d+)px/.exec(body)?.[1]);
    expect(clearance).toBeGreaterThanOrEqual(14 + 26 + 8);
  });

  it('folds the tool column into 2 then 3 columns on short boards instead of overflowing', () => {
    expect(containerBlock(toolbar, 'wb-board', 'max-height: 600px')).toMatch(/grid-template-columns:\s*repeat\(2, 36px\)/);
    expect(containerBlock(toolbar, 'wb-board', 'max-height: 400px')).toMatch(/grid-template-columns:\s*repeat\(3, 36px\)/);
  });

  it('never scrolls the toolbar (which would clip the tool flyouts)', () => {
    expect(toolbar).not.toMatch(/overflow(-y)?:\s*(auto|scroll)/);
  });
});

describe('whiteboard persistence chip — one phrasing at a time', () => {
  const host = css('whiteboard-host.component.css');

  it('hides the short chip and shows the long prose by default', () => {
    expect(ruleBody(host, '.board-status .persist__short')).toMatch(/display:\s*none/);
    expect(ruleBody(host, '.board-status .persist__long')).toMatch(/display:\s*inline/);
  });

  it('swaps to the short chip only inside the narrow wb-host container query', () => {
    const narrow = containerBlock(host, 'wb-host', 'max-width: 680px');
    expect(ruleBody(narrow, '.board-status .persist__long')).toMatch(/display:\s*none/);
    expect(ruleBody(narrow, '.board-status .persist__short')).toMatch(/display:\s*inline/);
  });
});

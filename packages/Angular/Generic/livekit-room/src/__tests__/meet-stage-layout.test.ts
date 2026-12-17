import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * MJ Meet 2.0 stage geometry (M2): the minimal top bar and the dock FLOAT over the stage (absolute, no layout height),
 * so the stage keeps the whole room; on narrow screens the drawer is a full-width sheet; and the Meet styles carry no
 * raw rgb()/rgba()/hex colours (M8) — only tokens and token-derived color-mix().
 */
const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(resolve(here, '../lib/livekit-room.component.css'), 'utf8');
const bar = readFileSync(resolve(here, '../lib/components/livekit-control-bar.component.ts'), 'utf8');

function rule(selector: string): string {
  const start = css.indexOf(`${selector} {`);
  expect(start, `rule ${selector}`).toBeGreaterThanOrEqual(0);
  return css.slice(start, css.indexOf('}', start));
}

describe('Meet stage geometry and colour tokens', () => {
  it('floats the top bar and the dock over the stage instead of consuming layout height', () => {
    expect(rule('.lk-room__topbar')).toMatch(/position:\s*absolute/);
    expect(rule('.lk-room__footer')).toMatch(/position:\s*absolute/);
    expect(rule('.lk-room__footer')).toMatch(/pointer-events:\s*none/);
  });

  it('starts the desktop drawer below the floating top bar and stacks it above the bar (M3-R2)', () => {
    expect(rule('.lk-room__topbar')).toContain('min-height: var(--lk-topbar-height, 48px)');
    expect(rule('.lk-room__drawer')).toContain('margin: calc(var(--lk-topbar-height, 48px) + 8px) 14px 8px 0');
    expect(rule('.lk-room__panel')).toMatch(/z-index:\s*31/);
  });

  it('turns the drawer into a full-width sheet below 768px', () => {
    const media = css.slice(css.indexOf('@media (max-width: 767px)'));
    expect(media).toContain('.lk-room__panel');
    expect(media).toMatch(/inset:\s*0/);
    expect(media).toMatch(/width:\s*auto/);
  });

  it('uses no raw rgb/rgba/hex colours in the room or dock styles', () => {
    for (const source of [css, bar]) {
      expect(source).not.toMatch(/rgba?\(/);
      expect(source).not.toMatch(/:\s*#[0-9a-fA-F]{3,8}\b|,\s*#[0-9a-fA-F]{3,8}\)/);
    }
  });

  it('gives the AI count badge a contrast-safe fill paired with its on-colour', () => {
    expect(rule('.lk-room__drawer-count--ai')).toContain('color-mix(in srgb, var(--lk-ai-accent) 78%, var(--mj-text-primary))');
    expect(rule('.lk-room__drawer-count--ai')).toContain('var(--mj-brand-on-primary)');
  });
});

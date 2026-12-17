import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * MJ Meet 2.0 stage geometry (M2): the minimal top bar floats over the stage (absolute, no layout height); the dock sits
 * in its own in-flow band below the stage, so it can wrap without covering anything; on narrow screens the drawer is a
 * full-width sheet; and the Meet styles carry no raw rgb()/rgba()/hex colours (M8) — only tokens and token-derived
 * color-mix().
 */
const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(resolve(here, '../lib/livekit-room.component.css'), 'utf8');
const bar = readFileSync(resolve(here, '../lib/components/livekit-control-bar.component.ts'), 'utf8');
const diag = readFileSync(resolve(here, '../lib/diagnostics/livekit-diagnostics-drawer.component.ts'), 'utf8');

function rule(selector: string): string {
  const start = css.indexOf(`${selector} {`);
  expect(start, `rule ${selector}`).toBeGreaterThanOrEqual(0);
  return css.slice(start, css.indexOf('}', start));
}

describe('Meet stage geometry and colour tokens', () => {
  it('floats the top bar over the stage but keeps the dock in flow below it', () => {
    expect(rule('.lk-room__topbar')).toMatch(/position:\s*absolute/);
    // The footer is a flex item (positioned only to anchor the popovers), never an overlay on the stage.
    expect(rule('.lk-room__footer')).not.toMatch(/position:\s*absolute/);
    expect(rule('.lk-room__footer')).toMatch(/position:\s*relative/);
    expect(rule('.lk-room__footer')).toMatch(/flex-shrink:\s*0/);
  });

  it('starts the desktop drawer below the floating top bar and stacks it above the bar (M3-R2)', () => {
    expect(rule('.lk-room__topbar')).toContain('min-height: var(--lk-topbar-height, 48px)');
    expect(rule('.lk-room__drawer')).toContain('margin: calc(var(--lk-topbar-height, 48px) + 8px) 14px 8px 0');
    expect(rule('.lk-room__panel')).toMatch(/z-index:\s*31/);
  });

  it('gives the dock its own band below the stage, with no hardcoded clearance, so a wrapped dock never covers tiles', () => {
    // The stage column stacks the stage (which flexes and holds the inset: 0 media stage) over the dock band.
    expect(rule('.lk-room__stage-col')).toMatch(/flex-direction:\s*column/);
    expect(rule('.lk-room__stage-col')).toMatch(/min-height:\s*0/);
    expect(rule('.lk-room__stage')).toMatch(/flex:\s*1/);
    expect(rule('.lk-room__stage')).toMatch(/min-height:\s*0/);
    expect(rule('.lk-room__stage')).toMatch(/position:\s*relative/);
    // No magic dock-height clearance anywhere: the band sizes itself, however many rows the dock wraps to.
    expect(css).not.toContain('--lk-dock-clearance');
    expect(css).not.toMatch(/bottom:\s*76px/);
    expect(rule('.lk-room__reactions-overlay')).toMatch(/bottom:\s*20px/);
    // The dock popovers still stack above the dock and the host's floating overlays.
    for (const popover of ['.lk-room__more-popover', '.lk-room__device-popover', '.lk-room__layout-popover']) {
      expect(rule(popover)).toMatch(/z-index:\s*55/);
    }
  });

  it('tints the Stats trigger like the translucent top-bar pills in both themes', () => {
    const at = css.lastIndexOf('.lk-room__top-right {');
    const topRight = css.slice(at, css.indexOf('}', at));
    expect(topRight).toContain('--lk-diag-toggle-bg: var(--lk-pill-bg)');
    expect(topRight).toContain('--lk-diag-toggle-border: var(--lk-stage-border)');
    expect(topRight).toContain('--lk-diag-toggle-text: var(--lk-stage-text-muted)');
    expect(diag).toContain('background: var(--lk-diag-toggle-bg, var(--mj-bg-surface-card))');
    expect(diag).toContain('color: var(--lk-diag-toggle-text, var(--mj-text-secondary))');
    // The AI presence pill label reads on the always-dark stage scrim in both themes.
    expect(rule('.lk-room__pill-label')).toContain('color: var(--lk-stage-text)');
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

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * The room's control-bar popovers (Devices, Layout) and MJ Meet's room notices share one stacking context (no ancestor
 * between them sets one), so their z-indexes are a contract across the two packages: a popover the user opened must paint
 * above the notices. MJ Meet 2.0 has no floating toolbars: host, agent, turn-taking and share options live in the dock's
 * More popover and the one right drawer.
 */
const here = dirname(fileURLToPath(import.meta.url));
const bindingSource = readFileSync(resolve(here, '../lib/mj-livekit-room.component.ts'), 'utf8');
const roomCss = readFileSync(resolve(here, '../../../livekit-room/src/lib/livekit-room.component.css'), 'utf8');

/** The `z-index` declared in the first rule for `selector` in `css`. */
function zIndexOf(css: string, selector: string): number {
  const start = css.indexOf(`${selector} {`);
  expect(start, `rule ${selector}`).toBeGreaterThanOrEqual(0);
  const body = css.slice(start, css.indexOf('}', start));
  const match = /z-index:\s*(\d+)/.exec(body);
  expect(match, `z-index in ${selector}`).not.toBeNull();
  return Number(match?.[1]);
}

/** The body of the first rule for `selector` in `css` (`''` when there is none). */
function ruleBody(css: string, selector: string): string {
  const start = css.indexOf(`${selector} {`);
  return start < 0 ? '' : css.slice(start, css.indexOf('}', start));
}

describe('MJ Meet stacking: control-bar popovers over the room overlays', () => {
  const devices = zIndexOf(roomCss, '.lk-room__device-popover');
  const layout = zIndexOf(roomCss, '.lk-room__layout-popover');

  it('paints the Devices and Layout popovers above the room notices', () => {
    const notices = zIndexOf(bindingSource, '.mj-lk-notices');
    expect(devices).toBeGreaterThan(notices);
    expect(layout).toBeGreaterThan(notices);
  });

  it.each(['.mj-lk-host-bar', '.mj-lk-agents', '.mj-lk-turn', '.mj-lk-share-policy'])(
    'no longer floats %s over the stage (MJ Meet 2.0 moved it into the More popover / People & AI drawer)',
    (selector) => {
      expect(ruleBody(bindingSource, selector)).not.toMatch(/position:\s*absolute/);
    },
  );

  it('projects the host controls into the dock More popover and the drawer slots, never as a second toolbar row', () => {
    expect(bindingSource).toContain('lkMoreMenu');
    expect(bindingSource).toContain('lkDrawerPeopleAi');
    expect(bindingSource).toContain('lkDrawerMemory');
    expect(ruleBody(bindingSource, '.mj-lk-more')).not.toMatch(/position:\s*absolute/);
    expect(ruleBody(bindingSource, '.mj-lk-pai')).not.toMatch(/position:\s*absolute/);
  });

  it('opens the Devices and Layout popovers above the whole footer', () => {
    expect(ruleBody(roomCss, '.lk-room__device-popover')).toContain('bottom: calc(100% + 6px)');
    expect(ruleBody(roomCss, '.lk-room__layout-popover')).toContain('bottom: calc(100% + 6px)');
  });

  it('keeps them under the modal backdrops (z 60) so a dialog still covers them', () => {
    expect(devices).toBeLessThan(60);
    expect(layout).toBeLessThan(60);
  });
});

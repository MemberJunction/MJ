import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * The room's control-bar popovers (Devices, Layout) and MJ Meet's floating overlays share one stacking context (no
 * ancestor between them sets one), so their z-indexes are a contract across the two packages: a popover the user opened
 * must paint above the floating Share / Annotations toolbar, the agents panel and the notices.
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

describe('MJ Meet stacking: control-bar popovers over the floating meeting toolbars', () => {
  const devices = zIndexOf(roomCss, '.lk-room__device-popover');
  const layout = zIndexOf(roomCss, '.lk-room__layout-popover');

  it.each([
    ['.mj-lk-host-bar', 'the host moderation control'],
    ['.mj-lk-agents', 'the AI Agents control'],
    ['.mj-lk-notices', 'the room notices'],
    ['.mj-lk-turn', 'the turn-taking control'],
  ])('paints the Devices and Layout popovers above %s (%s)', (selector) => {
    const overlay = zIndexOf(bindingSource, selector);
    expect(devices).toBeGreaterThan(overlay);
    expect(layout).toBeGreaterThan(overlay);
  });

  it('keeps the Share / Annotations toolbar in-flow in the footer action strip, never floating over the stage', () => {
    const start = bindingSource.indexOf('.mj-lk-share-policy {');
    const body = bindingSource.slice(start, bindingSource.indexOf('}', start));
    expect(body).not.toMatch(/position:\s*absolute/);
    expect(bindingSource).toContain('mjLiveKitRoomActionStrip');
  });

  it('opens the Devices and Layout popovers above the whole footer, including the projected action strip', () => {
    const popoverBottom = (selector: string) => {
      const start = roomCss.indexOf(`${selector} {`);
      return roomCss.slice(start, roomCss.indexOf('}', start));
    };
    expect(popoverBottom('.lk-room__device-popover')).toContain('bottom: calc(100% + 6px)');
    expect(popoverBottom('.lk-room__layout-popover')).toContain('bottom: calc(100% + 6px)');
  });

  it('keeps them under the modal backdrops (z 60) so a dialog still covers them', () => {
    expect(devices).toBeLessThan(60);
    expect(layout).toBeLessThan(60);
  });
});

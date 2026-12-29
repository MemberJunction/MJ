import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * The control bar's Devices and Layout popovers open over the stage, where hosts float their own toolbars (MJ Meet's
 * Share / Annotations bar at z 38, agents and turn panels at z 40, notices at z 41, host drawers at z 44-45). Nothing
 * between them sets a stacking context, so the popovers' z-index must clear that whole band, and stay under modal
 * backdrops (z 60) and the bar's own leave / reaction menus (z 60-62).
 */
const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../lib/livekit-room.component.css'), 'utf8');

function rule(selector: string): string {
  const start = css.indexOf(`${selector} {`);
  expect(start, `rule ${selector}`).toBeGreaterThanOrEqual(0);
  return css.slice(start, css.indexOf('}', start));
}

function zIndexOf(selector: string): number {
  const match = /z-index:\s*(\d+)/.exec(rule(selector));
  expect(match, `z-index in ${selector}`).not.toBeNull();
  return Number(match?.[1]);
}

/** The highest z-index a host's floating stage overlay uses (MJ Meet's host drawers). */
const HOST_OVERLAY_CEILING = 45;
/** Modal backdrops and the control bar's own menus start here. */
const MODAL_FLOOR = 60;

describe('control-bar popover stacking', () => {
  it.each(['.lk-room__device-popover', '.lk-room__layout-popover'])('%s paints above every floating host toolbar', (selector) => {
    expect(zIndexOf(selector)).toBeGreaterThan(HOST_OVERLAY_CEILING);
  });

  it.each(['.lk-room__device-popover', '.lk-room__layout-popover'])('%s stays under modal backdrops and the bar menus', (selector) => {
    expect(zIndexOf(selector)).toBeLessThan(MODAL_FLOOR);
  });

  it('sets no stacking context on the room or footer that would trap the popovers under the host toolbars', () => {
    for (const selector of ['.lk-room', '.lk-room__footer']) {
      const body = rule(selector);
      expect(body, selector).not.toMatch(/z-index|isolation|transform|filter|will-change/);
    }
  });
});

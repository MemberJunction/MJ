import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The room's whiteboard surface styles only itself and its slim Studio header. The board host it renders lays itself
 * out (a flex column: the board filling the rest), and a rule on it from the surface, scoped and so more specific than
 * the host's own `:host`, replaced that layout: `.lk-wb { display: block }` left the board with no height, an empty
 * whiteboard in the room and in a share of it. Layout cannot be measured in jsdom, so this reads the surface's styles.
 */
const SOURCE = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../lib/components/livekit-whiteboard-surface.component.ts'), 'utf8');

/** The component's inline template: the text between the backticks after `template:`, nothing past the closing one. */
function template(): string {
  const start = SOURCE.indexOf('`', SOURCE.indexOf('template:')) + 1;
  return SOURCE.slice(start, SOURCE.indexOf('`', start));
}

/** The selectors of the component's style rules. */
function selectors(): string[] {
  const styles = SOURCE.slice(SOURCE.indexOf('styles: ['));
  const block = styles.slice(styles.indexOf('`') + 1, styles.indexOf('`', styles.indexOf('`') + 1));
  return [...block.matchAll(/([^{}]+)\{[^}]*\}/g)].map((match) => match[1].replace(/\/\*[\s\S]*?\*\//g, '').trim());
}

describe('the room whiteboard surface', () => {
  it('styles only itself and its Studio header, leaving the board host its layout', () => {
    const own = selectors();
    expect(own).toContain(':host');
    for (const selector of own) {
      expect(selector, selector).not.toMatch(/mj-realtime-whiteboard-host|\.lk-wb\b(?!s)/);
    }
  });

  it('renders one Studio header: the board host\'s own header is off, so no title or Save shows twice', () => {
    expect(template()).toMatch(/\[ShowHeader\]="false"/);
    expect(template().match(/save-whiteboard-artifact-btn/g)).toHaveLength(1);
    expect(template()).toMatch(/\[AgentActive\]="AgentActive"/);
  });

  it('turns the board host\'s Focus toggle off: the room has no stage to move the board to', () => {
    expect(template()).toMatch(/\[ShowFocusToggle\]="false"/);
    expect(template()).not.toMatch(/\(FocusModeChange\)/);
  });
});

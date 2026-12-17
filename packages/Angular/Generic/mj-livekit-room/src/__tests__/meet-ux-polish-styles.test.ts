import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * MJ Meet 2.0 UX polish contracts that live in component styles: the agent picker's flush-right chevron, the People & AI
 * drawer's two-row agent card and single People heading, and the Green Room's Meet-scoped secondary buttons.
 */
const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(resolve(here, rel), 'utf8');
const picker = read('../lib/meetings/meet-agent-picker.component.ts');
const lobby = read('../lib/meetings/meeting-lobby.component.ts');
const binding = read('../lib/mj-livekit-room.component.ts');

/** The body of the first rule for `selector` in `source`. */
function ruleBody(source: string, selector: string): string {
  const start = source.indexOf(`${selector} {`);
  expect(start, `rule ${selector}`).toBeGreaterThanOrEqual(0);
  return source.slice(start, source.indexOf('}', start));
}

describe('MJ Meet UX polish (style contracts)', () => {
  it('pins the agent picker chevron and clear button flush right of a full-width trigger', () => {
    expect(ruleBody(picker, ':host')).toMatch(/width:\s*100%/);
    expect(ruleBody(picker, '.mj-agent-picker__trigger')).toContain('padding: 6px 32px 6px 8px');
    expect(ruleBody(picker, '.mj-agent-picker__trigger-row--clearable .mj-agent-picker__trigger')).toContain('padding-right: 64px');
    const chevron = ruleBody(picker, '.mj-agent-picker__chevron');
    expect(chevron).toMatch(/position:\s*absolute/);
    expect(chevron).toMatch(/right:\s*12px/);
    expect(ruleBody(picker, '.mj-agent-picker__clear')).toMatch(/right:\s*28px/);
  });

  it('stacks each in-room agent card as identity on row 1 and Mute voice / Tune / Remove on row 2', () => {
    expect(ruleBody(binding, '.mj-lk-agents__row')).toMatch(/flex-wrap:\s*wrap/);
    const actions = ruleBody(binding, '.mj-lk-agents__actions');
    expect(actions).toContain('flex: 1 0 100%');
    expect(actions).toContain('justify-content: flex-start');
  });

  it('renders one People heading (the roster\'s "People (N)"), not a second bare "People" above it', () => {
    expect(binding).not.toContain('mj-lk-pai__head--people');
    expect(binding).not.toMatch(/<h4[^>]*>People<\/h4>/);
  });

  it('gives Green Room secondary buttons a card-toned fill and a gentle hover in both themes', () => {
    const scope = ruleBody(lobby, '.mj-mtg-lobby');
    expect(scope).toContain('--mj-button-secondary-bg: var(--mj-bg-surface-card)');
    expect(scope).toContain('--mj-button-secondary-bg-hover: color-mix(in srgb, var(--mj-bg-surface-hover) 60%, var(--mj-bg-surface-card))');
    expect(scope).toContain('--mj-button-secondary-border: var(--mj-border-default)');
    // Customized only through the directive's public properties, never by overriding .mj-btn rules.
    expect(lobby).not.toMatch(/^\s*\.mj-btn\b/m);
  });
});

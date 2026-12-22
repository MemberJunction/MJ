import { afterEach, describe, expect, it } from 'vitest';
import { ChangeDetectorRef } from '@angular/core';
import { clearOverlayContainers, renderComponentFixture } from '@memberjunction/ng-test-utils';
import { MJMeetAgentPickerComponent } from './meet-agent-picker.component';
import type { MeetAgentOption } from './meet-agent-catalog';

const AGENTS: MeetAgentOption[] = [
  { ID: 'AGENT-SAGE', Name: 'Sage', Description: 'The general assistant that knows your whole workspace and more' },
  { ID: 'agent-coach', Name: 'Writing Coach', Description: 'Helps with prose' },
  { ID: 'agent-data', Name: 'Data Analyst', Description: null },
];

/**
 * DOM spec for `mj-meet-agent-picker`: the trigger shows the chosen agent (or the people-only choice) with a clear
 * button; it opens a filterable list of agents with their descriptions and reports the choice.
 */
describe('MJMeetAgentPickerComponent (DOM)', () => {
  afterEach(() => clearOverlayContainers());

  const render = (inputs: Partial<Record<'Agents' | 'SelectedAgentID' | 'AllowNone' | 'Inline', MeetAgentOption[] | string | boolean | null>> = {}) => {
    const f = renderComponentFixture(MJMeetAgentPickerComponent, { inputs: { Agents: AGENTS, ...inputs } });
    const emitted: (string | null)[] = [];
    f.componentInstance.SelectedAgentIDChange.subscribe((id: string | null) => emitted.push(id));
    const refresh = () => {
      f.componentRef.injector.get(ChangeDetectorRef).markForCheck();
      f.detectChanges();
    };
    const q = <T extends Element = HTMLElement>(testId: string) => f.nativeElement.querySelector(`[data-testid="${testId}"]`) as T | null;
    const click = (testId: string) => {
      q<HTMLButtonElement>(testId)?.click();
      refresh();
    };
    const filter = (text: string) => {
      const input = q<HTMLInputElement>('agent-picker-filter');
      if (!input) throw new Error('filter box not shown');
      input.value = text;
      input.dispatchEvent(new Event('input'));
      refresh();
    };
    const optionNames = () =>
      Array.from(f.nativeElement.querySelectorAll('.mj-agent-picker__option .mj-agent-picker__name') as NodeListOf<HTMLElement>).map((n) => n.textContent?.trim());
    return { f, emitted, q, click, filter, optionNames, refresh };
  };

  it('shows the people-only choice, with no clear button, when no agent is chosen', () => {
    const { q } = render();
    expect(q('agent-picker-label')?.textContent?.trim()).toBe('No AI agent (people only)');
    expect(q('agent-picker-clear')).toBeNull();
    expect(q('agent-picker-panel')).toBeNull();
  });

  it("shows the chosen agent's name (matching its id case-insensitively) and a clear button", () => {
    const { q } = render({ SelectedAgentID: 'agent-sage' });
    expect(q('agent-picker-label')?.textContent?.trim()).toBe('Sage');
    expect(q('agent-picker-clear')).not.toBeNull();
  });

  it('fills the row and pins the chevron (and clear button) flush right, reserving their width only when shown', () => {
    const plain = render();
    const row = plain.f.nativeElement.querySelector('.mj-agent-picker__trigger-row') as HTMLElement;
    expect(row.classList.contains('mj-agent-picker__trigger-row--clearable')).toBe(false);
    const chosen = render({ SelectedAgentID: 'agent-sage' });
    const chosenRow = chosen.f.nativeElement.querySelector('.mj-agent-picker__trigger-row') as HTMLElement;
    expect(chosenRow.classList.contains('mj-agent-picker__trigger-row--clearable')).toBe(true);
    const required = render({ SelectedAgentID: 'agent-sage', AllowNone: false });
    expect((required.f.nativeElement.querySelector('.mj-agent-picker__trigger-row') as HTMLElement).classList.contains('mj-agent-picker__trigger-row--clearable')).toBe(false);
  });

  it('opens a list of the people-only choice and every agent, with each description on its own truncated line', () => {
    const { q, click, optionNames, f } = render();
    click('agent-picker-trigger');
    expect(q('agent-picker-panel')).not.toBeNull();
    expect(q('agent-picker-trigger')?.getAttribute('aria-expanded')).toBe('true');
    expect(optionNames()).toEqual(['No AI agent (people only)', 'Sage', 'Writing Coach', 'Data Analyst']);
    const descriptions = Array.from(f.nativeElement.querySelectorAll('.mj-agent-picker__desc') as NodeListOf<HTMLElement>).map((d) => d.textContent?.trim());
    expect(descriptions).toEqual([AGENTS[0].Description, 'Helps with prose']);
    expect(q('agent-picker-filter')?.getAttribute('placeholder')).toBe('Filter AI agents...');
  });

  it('filters by name or description and hides the people-only choice while filtering', () => {
    const { click, filter, optionNames, q } = render();
    click('agent-picker-trigger');
    filter('prose');
    expect(optionNames()).toEqual(['Writing Coach']);
    filter('zzz');
    expect(optionNames()).toEqual([]);
    expect(q('agent-picker-empty')?.textContent).toContain('No agents match "zzz"');
  });

  it('reports the picked agent and closes', () => {
    const { click, emitted, q } = render();
    click('agent-picker-trigger');
    click('agent-picker-option-agent-coach');
    expect(emitted).toEqual(['agent-coach']);
    expect(q('agent-picker-panel')).toBeNull();
    expect(q('agent-picker-label')?.textContent?.trim()).toBe('Writing Coach');
  });

  it('clears back to people-only without opening the list', () => {
    const { click, emitted, q } = render({ SelectedAgentID: 'agent-coach' });
    click('agent-picker-clear');
    expect(emitted).toEqual([null]);
    expect(q('agent-picker-panel')).toBeNull();
    expect(q('agent-picker-label')?.textContent?.trim()).toBe('No AI agent (people only)');
  });

  it('picks the first match on Enter and closes on Escape', () => {
    const { click, filter, emitted, q, refresh } = render();
    click('agent-picker-trigger');
    filter('data');
    q<HTMLInputElement>('agent-picker-filter')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    refresh();
    expect(emitted).toEqual(['agent-data']);

    click('agent-picker-trigger');
    q<HTMLInputElement>('agent-picker-filter')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    refresh();
    expect(q('agent-picker-panel')).toBeNull();
  });

  it('closes on a click outside it', () => {
    const { click, q, refresh } = render();
    click('agent-picker-trigger');
    document.body.click();
    refresh();
    expect(q('agent-picker-panel')).toBeNull();
  });

  it('offers no people-only choice or clear button when a choice is required (the in-room add picker)', () => {
    const { click, optionNames, q } = render({ AllowNone: false, SelectedAgentID: 'agent-data', Inline: true });
    expect(q('agent-picker-clear')).toBeNull();
    click('agent-picker-trigger');
    expect(optionNames()).toEqual(['Sage', 'Writing Coach', 'Data Analyst']);
  });
});

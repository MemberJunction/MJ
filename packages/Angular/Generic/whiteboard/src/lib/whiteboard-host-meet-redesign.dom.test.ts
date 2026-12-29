import { describe, it, expect, afterEach } from 'vitest';
import { renderComponentFixture } from '@memberjunction/ng-test-utils';
import { RealtimeWhiteboardHostComponent } from './whiteboard-host.component';
import { WhiteboardState } from './whiteboard-state';

/**
 * DOM spec for the MJ Meet 2.0 whiteboard fixes:
 * - `AgentActive` gates every agent-context affordance (legend chip, "What X sees", live-context
 *   indicator, agent element count) so a people-only meeting never advertises an absent agent.
 * - The persistence chip renders exactly one phrasing at a time (never "…call endssession artifact").
 */
describe('RealtimeWhiteboardHostComponent — MJ Meet 2.0 agent context + persistence chip (DOM)', () => {
  type Fix = ReturnType<typeof renderComponentFixture<RealtimeWhiteboardHostComponent>>;
  const fixtures: { destroy(): void }[] = [];

  afterEach(() => {
    while (fixtures.length > 0) {
      fixtures.pop()!.destroy();
    }
  });

  const render = (inputs: Partial<Record<string, unknown>> = {}): Fix => {
    const f = renderComponentFixture(RealtimeWhiteboardHostComponent, {
      inputs: { State: new WhiteboardState(), AgentName: 'Sage', ...inputs },
    });
    fixtures.push(f);
    f.detectChanges();
    return f;
  };

  const q = (f: Fix, selector: string): HTMLElement | null => f.nativeElement.querySelector(selector);
  const text = (f: Fix): string => (f.nativeElement.textContent ?? '').replace(/\s+/g, ' ');

  it('defaults AgentActive to true (backwards compatible with Notetaker Studio)', () => {
    const f = render();
    expect(f.componentInstance.AgentActive).toBe(true);
    expect(q(f, '.board-legend__agent')).not.toBeNull();
    expect(q(f, '.head-btn--sees')).not.toBeNull();
    expect(q(f, '.ctx-live')).not.toBeNull();
    expect(text(f)).toContain('What Sage sees');
    expect(text(f)).toContain("Sage's live context: current");
  });

  it('removes the agent legend, "What X sees" and live-context indicator when AgentActive is false', () => {
    const f = render({ AgentActive: false });
    expect(q(f, '.board-legend__agent')).toBeNull();
    expect(q(f, '.head-btn--sees')).toBeNull();
    expect(q(f, '.ctx-live')).toBeNull();
    expect(text(f)).not.toContain('What Sage sees');
    expect(text(f)).not.toContain('live context');
    // the user's own legend entry and the rest of the header stay
    expect(q(f, '.board-legend')).not.toBeNull();
    expect(text(f)).toContain('You');
    expect(text(f)).not.toMatch(/Sage\s*\d/);
  });

  it('keeps the status footer user count without the agent count when no agent is present', () => {
    const f = render({ AgentActive: false });
    const stats = Array.from(f.nativeElement.querySelectorAll('.board-status .stat')).map((s) => (s as HTMLElement).textContent ?? '');
    expect(stats.some((s) => /you\s*0/.test(s.replace(/\s+/g, ' ')))).toBe(true);
    expect(stats.some((s) => s.includes('Sage'))).toBe(false);
  });

  it('renders exactly one persistence phrasing at a time (short chip hidden by default)', () => {
    const f = render();
    const long = q(f, '.persist__long');
    const short = q(f, '.persist__short');
    expect(long).not.toBeNull();
    expect(short).not.toBeNull();
    const view = f.nativeElement.ownerDocument.defaultView as Window;
    expect(view.getComputedStyle(short as HTMLElement).display).toBe('none');
    expect(view.getComputedStyle(long as HTMLElement).display).not.toBe('none');
  });
});

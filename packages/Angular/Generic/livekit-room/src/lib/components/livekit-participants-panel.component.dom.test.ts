import { describe, it, expect } from 'vitest';
import { renderComponentFixture, query, queryAll } from '@memberjunction/ng-test-utils';
import type { LiveKitParticipantView } from '@memberjunction/livekit-room-core';
import { LiveKitParticipantsPanelComponent } from './livekit-participants-panel.component';

/**
 * DOM spec for <mj-livekit-participants-panel> — the roster's agent "Remove" control. The panel only emits intent; the
 * host stops the agent's session.
 */
describe('LiveKitParticipantsPanelComponent (DOM) — agent removal', () => {
  const view = (over: Partial<LiveKitParticipantView>): LiveKitParticipantView =>
    ({
      Identity: 'p1',
      DisplayName: 'Ada Lovelace',
      IsLocal: false,
      Role: 'participant',
      IsSpeaking: false,
      AudioLevel: 0,
      HasAudio: true,
      HasVideo: false,
      IsScreenSharing: false,
      ConnectionQuality: 'good',
      Raw: {},
      ...over,
    }) as unknown as LiveKitParticipantView;

  const human = view({ Identity: 'user-ada', DisplayName: 'Ada' });
  const roleAgent = view({ Identity: 'bot-1', DisplayName: 'Sage', Role: 'agent' });
  const prefixAgent = view({ Identity: ' Agent-xyz ', DisplayName: 'Coach' });

  const render = (inputs: Record<string, unknown> = {}) =>
    renderComponentFixture(LiveKitParticipantsPanelComponent, {
      inputs: { Participants: [human, roleAgent, prefixAgent], ...inputs },
    });

  it('shows no Remove control unless CanRemoveAgent is on', () => {
    const f = render();
    expect(queryAll(f, '[data-testid^="participants-remove-agent-"]').length).toBe(0);
  });

  it('shows Remove only on agent rows (by role or by the agent- identity prefix), never on humans', () => {
    const f = render({ CanRemoveAgent: true });
    expect(queryAll(f, '[data-testid^="participants-remove-agent-"]').length).toBe(2);
    expect(query(f, '[data-testid="participants-remove-agent-user-ada"]')).toBeNull();
    const btn = query(f, '[data-testid="participants-remove-agent-bot-1"]');
    expect(btn?.getAttribute('aria-label')).toBe('Remove Sage');
    expect(btn?.getAttribute('title')).toBe('Remove Sage from meeting');
    expect(btn?.textContent).toContain('Remove');
  });

  it('emits RemoveAgent with the agent participant when clicked', () => {
    const f = render({ CanRemoveAgent: true });
    const emitted: LiveKitParticipantView[] = [];
    f.componentInstance.RemoveAgent.subscribe((p: LiveKitParticipantView) => emitted.push(p));
    (query(f, '[data-testid="participants-remove-agent-bot-1"]') as HTMLButtonElement).click();
    expect(emitted).toEqual([roleAgent]);
  });

  it('IsAgent recognizes role and identity-prefix agents', () => {
    const f = render();
    const c = f.componentInstance;
    expect(c.IsAgent(roleAgent)).toBe(true);
    expect(c.IsAgent(prefixAgent)).toBe(true);
    expect(c.IsAgent(human)).toBe(false);
  });
});

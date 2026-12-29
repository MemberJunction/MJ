import '@angular/compiler';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { MessageItemComponent } from '../lib/components/message/message-item.component';

/**
 * A saved message draws a skill mention as a `.mention-badge.skill` chip. When the skill has its own
 * Color the chip's fill comes from that color, so its label must follow the fill too (MJ#3372): the
 * shipped skills use dark 600-800 fills meant for white, and a fixed dark label on them measured as
 * low as 1.22:1. The composer chip resolves the same pair, so both renderings must agree.
 */
function renderSkillChip(color: string | null): string {
  const skill = { ID: 'SKILL-1', Name: 'GitHub Engineering', IconClass: 'fa-brands fa-github', Color: color };
  vi.spyOn(AIEngineBase.Instance, 'Skills', 'get').mockReturnValue([skill] as never);
  const component = Object.create(MessageItemComponent.prototype) as MessageItemComponent;
  // The ID's case differs from the skill's on purpose: the lookup must go through UUIDsEqual.
  return component['renderMentionHTML']({ type: 'skill', id: 'skill-1', name: 'GitHub Engineering' }, [], []);
}

describe('MessageItemComponent skill chip label (MJ#3372)', () => {
  afterEach(() => vi.restoreAllMocks());

  it('labels a dark custom fill white', () => {
    const html = renderSkillChip('#24292F');
    expect(html).toContain('class="mention-badge skill"');
    expect(html).toContain('background: #24292F; color: #ffffff;');
  });

  it('labels a light custom fill near-black', () => {
    expect(renderSkillChip('#65A30D')).toContain('background: #65A30D; color: #0f172a;');
  });

  it('leaves a skill with no Color on the stylesheet pair (no inline style)', () => {
    expect(renderSkillChip(null)).not.toContain('style=');
  });
});

import { describe, it, expect } from 'vitest';
import { renderComponentFixture, query } from '@memberjunction/ng-test-utils';
import { SkillPermissionsPanelComponent } from './skill-permissions-panel.component';
import type { SkillPermissionRow } from '../services/skill-permissions.service';

/**
 * DOM coverage for <mj-skill-permissions-panel>'s access banner. A skill with no permission rows is
 * open to everyone at runtime, so the open banner is right — but only when the rows were actually
 * read. A failed read must say so rather than fall through to "Open to Everyone". No Skill input is
 * bound, so the panel's own service never runs and the state set here survives to the first render.
 */

const render = (Rows: SkillPermissionRow[], LoadError: string | null = null) =>
  renderComponentFixture(SkillPermissionsPanelComponent, {
    declarations: [SkillPermissionsPanelComponent],
    setup: (c) => {
      c.Rows = Rows;
      c.IsLoading = false;
      c.LoadError = LoadError;
    },
  });

describe('SkillPermissionsPanelComponent (DOM)', () => {
  it('shows the restricted owner-only banner when the skill has no permission rows', () => {
    const f = render([]);
    expect(query(f, '.ap-banner-private')).not.toBeNull();
    expect(query(f, '.ap-open-banner')).toBeNull();
    expect(query(f, '.ap-banner-error')).toBeNull();
  });

  it('reports a failed permission load instead of claiming the skill is open', () => {
    const f = render([], "Could not load this skill's permissions: timeout");
    expect(query(f, '.ap-open-banner')).toBeNull();
    expect(query(f, '.ap-banner-error')?.textContent).toContain('timeout');
  });
});

import { describe, it, expect, vi } from 'vitest';
import { FormsModule } from '@angular/forms';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { renderComponentFixture, query, text } from '@memberjunction/ng-test-utils';
import { SkillPermissionsPanelComponent } from './skill-permissions-panel.component';
import type { SkillPermissionRow } from '../services/skill-permissions.service';
import type { MJAISkillEntity } from '@memberjunction/core-entities';

/**
 * DOM coverage for <mj-skill-permissions-panel>. A skill with no permission rows is private to its
 * owner; an Everyone row opens it to every signed-in user. A failed read must say so rather than
 * fall through to either banner. With no Skill input bound, the panel's own service never runs and
 * the state set here survives to the first render.
 */

const makeRow = (over: Partial<SkillPermissionRow> = {}): SkillPermissionRow => ({
  ID: 'p1',
  SkillID: 's1',
  UserID: 'u1',
  RoleID: null,
  GrantedToName: 'Ada Lovelace',
  GrantType: 'user',
  CanView: true,
  CanRun: true,
  CanEdit: false,
  CanDelete: false,
  EffectiveCanView: true,
  EffectiveCanRun: true,
  EffectiveCanEdit: false,
  EffectiveCanDelete: false,
  Comments: null,
  Entity: {} as SkillPermissionRow['Entity'],
  ...over,
});
const everyoneRow = makeRow({ ID: 'pe', GrantType: 'everyone', UserID: null, GrantedToName: 'Everyone (all signed-in users)' });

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

  it('reports a failed permission load instead of either access banner', () => {
    const f = render([], "Could not load this skill's permissions: timeout");
    expect(query(f, '.ap-open-banner')).toBeNull();
    expect(query(f, '.ap-banner-private')).toBeNull();
    expect(query(f, '.ap-banner-error')?.textContent).toContain('timeout');
  });

  it('shows the open banner and names the Everyone row when an Everyone grant exists', () => {
    const f = render([everyoneRow]);
    expect(query(f, '.ap-open-banner')).not.toBeNull();
    expect(query(f, '.ap-banner-private')).toBeNull();
    expect(text(f, '.ap-row-name')).toBe('Everyone (all signed-in users)');
    expect(text(f, '.ap-row-type')).toBe('All signed-in users');
  });

  it('shows no access banner when only user or role rows exist', () => {
    const f = render([makeRow()]);
    expect(query(f, '.ap-open-banner')).toBeNull();
    expect(query(f, '.ap-banner-private')).toBeNull();
  });
});

describe('SkillPermissionsPanelComponent grants and removals', () => {
  const SKILL_ID = '33333333-0000-4000-8000-000000000001';

  function renderWithService(rows: SkillPermissionRow[]) {
    const mockSvc = {
      Users: [],
      Roles: [],
      LoadAll: vi.fn().mockResolvedValue(rows),
      ResolveOwnerName: vi.fn().mockResolvedValue('Not Set'),
      SavePermission: vi.fn().mockResolvedValue(true),
      RefreshPermissions: vi.fn().mockResolvedValue([]),
      DeletePermission: vi.fn().mockResolvedValue(true),
    };
    const f = renderComponentFixture(SkillPermissionsPanelComponent, {
      imports: [FormsModule, NoopAnimationsModule],
      declarations: [SkillPermissionsPanelComponent],
      setup: (c) => {
        (c as unknown as { permsSvc: typeof mockSvc }).permsSvc = mockSvc;
        (c as unknown as { _skill: MJAISkillEntity })._skill = { ID: SKILL_ID, Name: 'Research' } as unknown as MJAISkillEntity;
        c.IsLoading = false;
        c.Rows = rows;
      },
    });
    return { f, comp: f.componentInstance, mockSvc };
  }

  it('saves an Everyone grant with no grantee ID and never Edit or Delete', async () => {
    const { comp, mockSvc } = renderWithService([]);
    comp.OnAddNew();
    comp.FormCanEdit = true;
    comp.OnSelectGrantType('everyone');
    expect(comp.FormCanEdit).toBe(false);
    comp.FormCanRun = true;
    comp.OnPermToggle('run');
    expect(comp.CanSave).toBe(true);

    await comp.OnSave();
    expect(mockSvc.SavePermission).toHaveBeenCalledWith(
      expect.objectContaining({ ID: SKILL_ID }), 'everyone', null, true, true, false, false, null, undefined,
    );
  });

  it('offers the Everyone option only while the skill has no other Everyone row', () => {
    const { comp } = renderWithService([everyoneRow]);
    comp.OnAddNew();
    expect(comp.CanChooseEveryone).toBe(false);
  });

  it('asks before removing the Everyone row and removes it only on confirmation', async () => {
    const { f, comp, mockSvc } = renderWithService([everyoneRow]);
    await comp.OnDeleteRow(everyoneRow);
    f.detectChanges();
    expect(mockSvc.DeletePermission).not.toHaveBeenCalled();
    expect(query(f, '.ap-lockdown-banner')).not.toBeNull();

    await comp.OnConfirmEveryoneRemoval();
    expect(mockSvc.DeletePermission).toHaveBeenCalledTimes(1);
  });

  it('shows an error banner when the save is refused', async () => {
    const { f, comp, mockSvc } = renderWithService([]);
    mockSvc.SavePermission.mockResolvedValueOnce(false);
    comp.OnAddNew();
    comp.OnSelectGrantType('everyone');
    comp.FormCanView = true;

    await comp.OnSave();
    f.detectChanges();
    expect(comp.IsFormOpen).toBe(true);
    expect(query(f, '.ap-error-banner')).not.toBeNull();
  });
});

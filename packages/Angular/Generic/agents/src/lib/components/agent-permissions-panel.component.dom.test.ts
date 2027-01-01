import { describe, it, expect, vi } from 'vitest';
import { FormsModule } from '@angular/forms';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { renderComponentFixture, query, queryAll, text } from '@memberjunction/ng-test-utils';
import { AgentPermissionsPanelComponent } from './agent-permissions-panel.component';
import type { PermissionRow } from '../services/agent-permissions.service';
import type { MJAIAgentEntityExtended } from '@memberjunction/ai-core-plus';
import type { AncestorRunGate } from './agent-access-summary.model';

/**
 * DOM coverage for <mj-agent-permissions-panel> — the per-agent permission grantee list (~5×). Its
 * data comes from a self-provided AgentPermissionsService, but loadData() only runs when an Agent is
 * bound — so leaving Agent unset means the service is never invoked and we can drive the public
 * Rows / OwnerName state directly (before the first OnPush render). Covers the access banners (owner
 * only with no rows, open with an Everyone row, a failed load, ancestor run limits), the
 * owner row, one row per grantee with its name/type, the effective-permission pills (including
 * CanInstantiate), Everyone grants (banner, row label, saving one, at most one per agent), and the
 * confirmation before an Everyone row is removed.
 */

const makeRow = (over: Partial<PermissionRow> = {}): PermissionRow =>
  ({
    ID: 'p1',
    AgentID: 'a1',
    UserID: 'u1',
    RoleID: null,
    GrantedToName: 'Ada Lovelace',
    GrantType: 'user',
    CanView: true,
    CanRun: true,
    CanEdit: false,
    CanDelete: false,
    CanInstantiate: false,
    EffectiveCanView: true,
    EffectiveCanRun: true,
    EffectiveCanEdit: false,
    EffectiveCanDelete: false,
    EffectiveCanInstantiate: false,
    Comments: null,
    Entity: {} as PermissionRow['Entity'],
    ...over,
  });

interface State {
  Rows?: PermissionRow[];
  OwnerName?: string | null;
  IsLoading?: boolean;
  /** Simulates a derived agent (one built on a prototype via BaseAgentID). */
  Derived?: boolean;
  LoadError?: string | null;
  AncestorGate?: AncestorRunGate;
}
const render = (state: State = {}) =>
  renderComponentFixture(AgentPermissionsPanelComponent, {
    declarations: [AgentPermissionsPanelComponent],
    // no Agent input → ngOnInit's loadData short-circuits, so the service is never called and the
    // state we set here survives to the (OnPush) first render.
    setup: (c) => {
      if (state.Rows) c.Rows = state.Rows;
      if (state.OwnerName !== undefined) c.OwnerName = state.OwnerName;
      c.IsLoading = state.IsLoading ?? false;
      if (state.Derived) c.AccessSubject = { BaseAgentID: 'base-agent-1' };
      if (state.LoadError !== undefined) c.LoadError = state.LoadError;
      if (state.AncestorGate) c.AncestorGate = state.AncestorGate;
    },
  });

describe('AgentPermissionsPanelComponent (DOM)', () => {
  it('shows the restricted owner-only banner for a root agent with no grantees', () => {
    const f = render({ Rows: [] });
    expect(query(f, '.ap-banner-private')).not.toBeNull();
    expect(query(f, '.ap-open-banner')).toBeNull();
    expect(query(f, '.ap-row')).toBeNull();
  });

  it('says a derived agent with no grantees is restricted to its owner, not open', () => {
    const f = render({ Rows: [], Derived: true, OwnerName: 'Grace Hopper' });
    expect(query(f, '.ap-open-banner')).toBeNull();
    expect(query(f, '.ap-banner-private')).not.toBeNull();
    expect(text(f, '.ap-banner-private h4')).toContain('Restricted');
    expect(text(f, '.ap-banner-private')).toContain('Grace Hopper');
  });

  it.each([false, true])('shows no open or private banner once permission rows exist (derived: %s)', (Derived) => {
    const f = render({ Rows: [makeRow()], Derived });
    expect(query(f, '.ap-open-banner')).toBeNull();
    expect(query(f, '.ap-banner-private')).toBeNull();
  });

  it('reports a failed permission load instead of claiming the agent is open', () => {
    const f = render({ Rows: [], LoadError: "Could not load this agent's permissions: timeout" });
    expect(query(f, '.ap-open-banner')).toBeNull();
    const banner = query(f, '.ap-banner-error');
    expect(banner).not.toBeNull();
    expect(banner?.getAttribute('role')).toBe('alert');
    expect(banner?.textContent).toContain('timeout');
  });

  it('says when ancestor agents restrict who can run this one', () => {
    const f = render({ Rows: [makeRow()], Derived: true, AncestorGate: { Kind: 'restricted', AncestorNames: ['Chief of Staff'] } });
    expect(text(f, '.ap-banner-ancestor')).toContain('Chief of Staff');
  });

  it('shows the owner row when an owner name is set', () => {
    const f = render({ Rows: [], OwnerName: 'Grace Hopper' });
    expect(query(f, '.ap-owner-row')).not.toBeNull();
    expect(text(f, '.ap-owner-name')).toBe('Grace Hopper');
  });

  it('renders one row per grantee with its name', () => {
    const f = render({ Rows: [makeRow({ GrantedToName: 'Ada' }), makeRow({ ID: 'p2', GrantedToName: 'Admins', GrantType: 'role', RoleID: 'r1' })] });
    const rows = queryAll(f, '.ap-row');
    expect(rows.length).toBe(2);
    const names = queryAll(f, '.ap-row-name').map((n) => n.textContent?.trim());
    expect(names).toEqual(['Ada', 'Admins']);
  });

  it('renders the grantee type label (User vs Role)', () => {
    const f = render({ Rows: [makeRow({ GrantType: 'role', RoleID: 'r1', UserID: null })] });
    expect(text(f, '.ap-row-type')).toBe('Role');
  });

  it('renders a permission pill for each effective capability including Instantiate', () => {
    const f = render({
      Rows: [
        makeRow({
          EffectiveCanView: true,
          EffectiveCanRun: true,
          EffectiveCanInstantiate: true,
          EffectiveCanEdit: true,
          EffectiveCanDelete: true,
        }),
      ],
    });
    expect(query(f, '.ap-pill-view')).not.toBeNull();
    expect(query(f, '.ap-pill-run')).not.toBeNull();
    expect(query(f, '.ap-pill-instantiate')).not.toBeNull();
    expect(query(f, '.ap-pill-edit')).not.toBeNull();
    expect(query(f, '.ap-pill-delete')).not.toBeNull();
  });

  it('omits pills for capabilities the grantee does not have', () => {
    const f = render({
      Rows: [
        makeRow({
          EffectiveCanView: true,
          EffectiveCanRun: false,
          EffectiveCanInstantiate: false,
          EffectiveCanEdit: false,
          EffectiveCanDelete: false,
        }),
      ],
    });
    expect(query(f, '.ap-pill-view')).not.toBeNull();
    expect(query(f, '.ap-pill-run')).toBeNull();
    expect(query(f, '.ap-pill-instantiate')).toBeNull();
    expect(query(f, '.ap-pill-delete')).toBeNull();
  });

  it('shows the open banner and an Everyone row named as such when an Everyone grant exists', () => {
    const f = render({ Rows: [makeRow({ ID: 'pe', GrantType: 'everyone', UserID: null, RoleID: null, GrantedToName: 'Everyone (all signed-in users)' })] });
    expect(query(f, '.ap-open-banner')).not.toBeNull();
    expect(query(f, '.ap-banner-private')).toBeNull();
    expect(text(f, '.ap-row-name')).toBe('Everyone (all signed-in users)');
    expect(text(f, '.ap-row-type')).toBe('All signed-in users');
    expect(query(f, '.ap-avatar-everyone')).not.toBeNull();
  });
});

describe('AgentPermissionsPanelComponent grants and removals', () => {
  const ADMIN_ROLE_ID = '11111111-0000-4000-8000-000000000002';
  const ROOT_AGENT_ID = '22222222-0000-4000-8000-000000000001';
  const everyoneRow = makeRow({ ID: 'pe', GrantType: 'everyone', UserID: null, RoleID: null, GrantedToName: 'Everyone (all signed-in users)' });

  function renderWithService(rows: PermissionRow[]) {
    const mockSvc = {
      Users: [],
      Roles: [{ ID: ADMIN_ROLE_ID, Name: 'Administrator' }],
      LoadAll: vi.fn().mockResolvedValue(rows),
      LoadAncestorRunGate: vi.fn().mockResolvedValue({ Kind: 'none' }),
      ResolveOwnerName: vi.fn().mockResolvedValue('Not Set'),
      SavePermission: vi.fn().mockResolvedValue(true),
      RefreshPermissions: vi.fn().mockResolvedValue([]),
      DeletePermission: vi.fn().mockResolvedValue(true),
    };
    const f = renderComponentFixture(AgentPermissionsPanelComponent, {
      imports: [FormsModule, NoopAnimationsModule],
      declarations: [AgentPermissionsPanelComponent],
      setup: (c) => {
        // Replace the component-scoped AgentPermissionsService before ngOnInit runs
        (c as unknown as { permsSvc: typeof mockSvc }).permsSvc = mockSvc;
        (c as unknown as { _agent: MJAIAgentEntityExtended })._agent = {
          ID: ROOT_AGENT_ID,
          Name: 'Chief of Staff',
          BaseAgentID: null,
        } as unknown as MJAIAgentEntityExtended;
        c.IsLoading = false;
        c.Rows = rows;
      },
    });
    return { f, comp: f.componentInstance, mockSvc };
  }

  it('saves the first role grant on a root agent as that one row, adding no other grant', async () => {
    const { comp, mockSvc } = renderWithService([]);
    comp.OnAddNew();
    comp.OnSelectGrantType('role');
    comp.FormGranteeId = ADMIN_ROLE_ID;
    comp.FormCanEdit = true;
    comp.OnPermToggle('edit');
    // Edit implies View, Run, and Instantiate
    expect([comp.FormCanView, comp.FormCanRun, comp.FormCanInstantiate]).toEqual([true, true, true]);

    await comp.OnSave();
    expect(mockSvc.SavePermission).toHaveBeenCalledTimes(1);
    expect(mockSvc.SavePermission).toHaveBeenCalledWith(
      expect.objectContaining({ ID: ROOT_AGENT_ID }), 'role', ADMIN_ROLE_ID, true, true, true, false, null, undefined, true,
    );
  });

  it('saves an Everyone grant with no grantee ID and never Edit or Delete', async () => {
    const { f, comp, mockSvc } = renderWithService([]);
    comp.OnAddNew();
    comp.FormCanDelete = true;
    comp.OnSelectGrantType('everyone');
    expect(comp.FormCanEdit).toBe(false);
    expect(comp.FormCanDelete).toBe(false);
    expect(comp.CanSave).toBe(false);
    comp.FormCanInstantiate = true;
    comp.OnPermToggle('instantiate');
    expect(comp.CanSave).toBe(true);
    f.detectChanges();
    expect(query(f, '.ap-search-input')).toBeNull();

    await comp.OnSave();
    expect(mockSvc.SavePermission).toHaveBeenCalledWith(
      expect.objectContaining({ ID: ROOT_AGENT_ID }), 'everyone', null, true, true, false, false, null, undefined, true,
    );
  });

  it('offers the Everyone option only while the agent has no other Everyone row', () => {
    const { comp } = renderWithService([everyoneRow]);
    comp.OnAddNew();
    expect(comp.CanChooseEveryone).toBe(false);
    comp.OnEditRow(everyoneRow);
    expect(comp.CanChooseEveryone).toBe(true);
    expect(comp.FormGranteeId).toBeNull();
  });

  it('asks before removing the Everyone row and removes it only on confirmation', async () => {
    const { f, comp, mockSvc } = renderWithService([everyoneRow]);
    const changedSpy = vi.spyOn(comp.PermissionsChanged, 'emit');

    await comp.OnDeleteRow(everyoneRow);
    f.detectChanges();
    expect(mockSvc.DeletePermission).not.toHaveBeenCalled();
    expect(query(f, '.ap-lockdown-banner')).not.toBeNull();

    comp.OnCancelEveryoneRemoval();
    f.detectChanges();
    expect(query(f, '.ap-lockdown-banner')).toBeNull();
    expect(mockSvc.DeletePermission).not.toHaveBeenCalled();

    await comp.OnDeleteRow(everyoneRow);
    await comp.OnConfirmEveryoneRemoval();
    expect(mockSvc.DeletePermission).toHaveBeenCalledTimes(1);
    expect(changedSpy).toHaveBeenCalledTimes(1);
  });

  it('removes a user or role row without asking', async () => {
    const userRow = makeRow();
    const { comp, mockSvc } = renderWithService([userRow]);
    await comp.OnDeleteRow(userRow);
    expect(mockSvc.DeletePermission).toHaveBeenCalledWith(userRow.Entity);
    expect(comp.PendingEveryoneRemoval).toBeNull();
  });

  it('keeps the form open and shows an error banner when the save is refused', async () => {
    const { f, comp, mockSvc } = renderWithService([]);
    mockSvc.SavePermission.mockResolvedValueOnce(false);
    const changedSpy = vi.spyOn(comp.PermissionsChanged, 'emit');
    comp.OnAddNew();
    comp.OnSelectGrantType('role');
    comp.FormGranteeId = ADMIN_ROLE_ID;
    comp.FormCanView = true;

    await comp.OnSave();
    f.detectChanges();
    expect(comp.IsFormOpen).toBe(true);
    expect(query(f, '.ap-error-banner')).not.toBeNull();
    expect(changedSpy).not.toHaveBeenCalled();
  });

  it('keeps the Instantiate toggle rules: Instantiate enables View and Run; clearing Run clears Instantiate', () => {
    const { comp } = renderWithService([]);
    comp.FormCanInstantiate = true;
    comp.OnPermToggle('instantiate');
    expect(comp.FormCanRun).toBe(true);
    expect(comp.FormCanView).toBe(true);
    comp.FormCanRun = false;
    comp.OnPermToggle('run');
    expect(comp.FormCanInstantiate).toBe(false);
  });
});

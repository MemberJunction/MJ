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
 * Rows / OwnerName state directly (before the first OnPush render). Covers the access banners (open
 * for a root agent with no rows, private for a derived one, a failed load, ancestor run limits), the
 * owner row, one row per grantee with its name/type, the effective-permission pills (including
 * CanInstantiate), and the Scenario 7 public-root lockdown safeguard (warning + optional UI role
 * baseline row auto-creation).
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

  it('Scenario 7 safeguard: warns when locking down a public root and auto-creates a UI baseline row (CanInstantiate=false) on save', async () => {
    const UI_ROLE_ID = '11111111-0000-4000-8000-000000000001';
    const ADMIN_ROLE_ID = '11111111-0000-4000-8000-000000000002';
    const ROOT_AGENT_ID = '22222222-0000-4000-8000-000000000001';

    const savePermissionMock = vi.fn().mockResolvedValue(true);
    const refreshMock = vi.fn().mockResolvedValue([]);
    const mockSvc = {
      Users: [],
      Roles: [
        { ID: UI_ROLE_ID, Name: 'UI' },
        { ID: ADMIN_ROLE_ID, Name: 'Administrator' },
      ],
      LoadAll: vi.fn().mockResolvedValue([]),
      ResolveOwnerName: vi.fn().mockResolvedValue('Not Set'),
      FindUIRole: vi.fn(() => ({ ID: UI_ROLE_ID, Name: 'UI' })),
      SavePermission: savePermissionMock,
      RefreshPermissions: refreshMock,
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
        c.Rows = [];
        c.IsFormOpen = true;
        c.FormGrantType = 'role';
        c.FormGranteeId = ADMIN_ROLE_ID;
        c.FormCanEdit = true;
        c.OnPermToggle('edit');
      },
    });

    const comp = f.componentInstance;
    // Edit implies View, Run, and Instantiate
    expect(comp.FormCanView).toBe(true);
    expect(comp.FormCanRun).toBe(true);
    expect(comp.FormCanInstantiate).toBe(true);
    expect(comp.IsLockingDownPublicRoot).toBe(true);
    expect(query(f, '.ap-lockdown-banner')).not.toBeNull();
    expect(query(f, '.ap-lockdown-checkbox')).not.toBeNull();

    // Saving creates the UI baseline FIRST (preventing partial lockout), then the Admin row SECOND
    await comp.OnSave();
    expect(savePermissionMock).toHaveBeenCalledTimes(2);
    expect(savePermissionMock).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ ID: ROOT_AGENT_ID }),
      'role',
      UI_ROLE_ID,
      true,
      true,
      false,
      false,
      'Baseline View + Run grant for derived templates and personal instances',
      undefined,
      false
    );
    expect(savePermissionMock).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ ID: ROOT_AGENT_ID }),
      'role',
      ADMIN_ROLE_ID,
      true,
      true,
      true,
      false,
      null,
      undefined,
      true
    );

    // Toggle rules: Instantiate enables View+Run; unchecking Run clears Instantiate
    comp.FormCanView = false;
    comp.FormCanRun = false;
    comp.FormCanEdit = false;
    comp.FormCanDelete = false;
    comp.FormCanInstantiate = true;
    comp.OnPermToggle('instantiate');
    expect(comp.FormCanRun).toBe(true);
    expect(comp.FormCanView).toBe(true);
    comp.FormCanRun = false;
    comp.OnPermToggle('run');
    expect(comp.FormCanInstantiate).toBe(false);
  });

  it('Scenario 7 safeguard: aborts restrictive save, renders error banner, and does not emit PermissionsChanged when UI baseline save fails', async () => {
    const UI_ROLE_ID = '11111111-0000-4000-8000-000000000001';
    const ADMIN_ROLE_ID = '11111111-0000-4000-8000-000000000002';
    const ROOT_AGENT_ID = '22222222-0000-4000-8000-000000000001';

    const savePermissionMock = vi.fn().mockResolvedValueOnce(false);
    const refreshMock = vi.fn().mockResolvedValue([]);
    const mockSvc = {
      Users: [],
      Roles: [
        { ID: UI_ROLE_ID, Name: 'UI' },
        { ID: ADMIN_ROLE_ID, Name: 'Administrator' },
      ],
      LoadAll: vi.fn().mockResolvedValue([]),
      ResolveOwnerName: vi.fn().mockResolvedValue('Not Set'),
      FindUIRole: vi.fn(() => ({ ID: UI_ROLE_ID, Name: 'UI' })),
      SavePermission: savePermissionMock,
      RefreshPermissions: refreshMock,
      DeletePermission: vi.fn().mockResolvedValue(true),
    };

    const f = renderComponentFixture(AgentPermissionsPanelComponent, {
      imports: [FormsModule, NoopAnimationsModule],
      declarations: [AgentPermissionsPanelComponent],
      setup: (c) => {
        (c as unknown as { permsSvc: typeof mockSvc }).permsSvc = mockSvc;
        (c as unknown as { _agent: MJAIAgentEntityExtended })._agent = {
          ID: ROOT_AGENT_ID,
          Name: 'Chief of Staff',
          BaseAgentID: null,
        } as unknown as MJAIAgentEntityExtended;
        c.IsLoading = false;
        c.Rows = [];
        c.IsFormOpen = true;
        c.FormGrantType = 'role';
        c.FormGranteeId = ADMIN_ROLE_ID;
        c.FormCanEdit = true;
        c.OnPermToggle('edit');
      },
    });

    const comp = f.componentInstance;
    const changedSpy = vi.spyOn(comp.PermissionsChanged, 'emit');

    await comp.OnSave();
    f.detectChanges();

    // Only the UI baseline save was attempted; restrictive Admin row was NEVER saved
    expect(savePermissionMock).toHaveBeenCalledTimes(1);
    expect(savePermissionMock).toHaveBeenCalledWith(
      expect.objectContaining({ ID: ROOT_AGENT_ID }),
      'role',
      UI_ROLE_ID,
      true,
      true,
      false,
      false,
      'Baseline View + Run grant for derived templates and personal instances',
      undefined,
      false
    );
    expect(comp.IsFormOpen).toBe(true);
    expect(comp.ErrorMessage).toContain('UI role baseline');
    expect(query(f, '.ap-error-banner')).not.toBeNull();
    expect(text(f, '.ap-error-banner')).toContain('UI role baseline');
    expect(changedSpy).not.toHaveBeenCalled();
  });
});

import { describe, it, expect, vi } from 'vitest';
import { Component, Input } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule, ReactiveFormsModule } from '@angular/forms';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import { renderComponentFixture, query, queryAll, text, capture } from '@memberjunction/ng-test-utils';
import { UserDialogComponent, UserDialogData } from './user-dialog.component';
import type { UserAdminActor } from '../user-admin-permissions';
import type { MJRoleEntity, MJUserEntity } from '@memberjunction/core-entities';

/**
 * DOM coverage for <mj-user-dialog> — a standalone:false, default-CD reactive-form dialog
 * (`extends BaseAngularComponent`). Renders only when `[visible]` is true, takes create/edit intent +
 * the assignable role catalog via the `[data]` input, and emits its outcome on the `result` @Output.
 *
 * We test the CREATE path (edit mode's `loadExistingUserRoles` hits the provider; create mode's
 * ngOnChanges just `resetForm()`s synchronously, so a single detectChanges renders cleanly). Covered:
 * title, the required email/name validation gating the submit button, the `data.availableRoles`-driven
 * role cards + click-to-select toggling `selectedRoleIds`, and the cancel `result` emission. The
 * happy-path save (Metadata + transaction group) needs a backend, so it stays out of unit-DOM scope.
 *
 * `mj-alert` is a light stub. Save/Cancel obey the MJ convention: confirm on the LEFT, cancel on the RIGHT.
 */

@Component({ standalone: true, selector: 'mj-alert', template: '<span class="stub-alert"><ng-content></ng-content></span>' })
class StubAlert {
  @Input() Variant = '';
  @Input() Message = '';
}

const ROLES = [
  { ID: 'r1', Name: 'Administrator', Description: 'Full access' },
  { ID: 'r2', Name: 'User', Description: 'Standard access' },
] as unknown as MJRoleEntity[];

const OWNER: UserAdminActor = { ID: 'owner-1', IsOwner: true, RoleIDs: [] };
const CREATE: UserDialogData = { mode: 'create', availableRoles: ROLES, actor: OWNER };

const render = (data: UserDialogData = CREATE, visible = true) =>
  renderComponentFixture(UserDialogComponent, {
    imports: [CommonModule, FormsModule, ReactiveFormsModule, MJButtonDirective, StubAlert],
    declarations: [UserDialogComponent],
    inputs: { data, visible },
  });

const submitBtn = (f: ReturnType<typeof render>) => query(f, '.modal-footer button[type="submit"]') as HTMLButtonElement;
const cancelBtn = (f: ReturnType<typeof render>) => query(f, '.modal-footer button.btn-secondary') as HTMLButtonElement;

describe('UserDialogComponent (DOM)', () => {
  it('does not render the dialog body when not visible', () => {
    const fixture = render(CREATE, false);
    expect(query(fixture, '.modal-dialog')).toBeNull();
  });

  it('renders the Create title and one role-card per availableRole', () => {
    const fixture = render(CREATE);
    expect(text(fixture, '.dialog-title')).toContain('Create New User');
    const cards = queryAll(fixture, '.role-card');
    expect(cards.length).toBe(2);
    expect(cards[0].textContent).toContain('Administrator');
    expect(cards[1].textContent).toContain('User');
  });

  it('disables the submit button until name + email pass validation', () => {
    const fixture = render(CREATE);
    expect(submitBtn(fixture).disabled).toBe(true);
    fixture.componentInstance.userForm.patchValue({ name: 'jane@co.com', email: 'jane@co.com' });
    fixture.detectChanges();
    expect(submitBtn(fixture).disabled).toBe(false);
  });

  it('keeps the submit button disabled when the email is invalid', () => {
    const fixture = render(CREATE);
    fixture.componentInstance.userForm.patchValue({ name: 'jane@co.com', email: 'not-an-email' });
    fixture.detectChanges();
    expect(submitBtn(fixture).disabled).toBe(true);
  });

  it('accepts a username that is not an email address', () => {
    const fixture = render(CREATE);
    fixture.componentInstance.userForm.patchValue({ name: 'jsmith', email: 'jane@co.com' });
    fixture.detectChanges();
    expect(submitBtn(fixture).disabled).toBe(false);
  });

  it('toggles selectedRoleIds and the .selected class when a role card is clicked', () => {
    const fixture = render(CREATE);
    const card = queryAll(fixture, '.role-card')[0] as HTMLElement;
    expect(card.classList.contains('selected')).toBe(false);
    card.click();
    fixture.detectChanges();
    expect(fixture.componentInstance.selectedRoleIds.has('r1')).toBe(true);
    expect((queryAll(fixture, '.role-card')[0] as HTMLElement).classList.contains('selected')).toBe(true);
  });

  it('emits {action:cancel} when the Cancel button is clicked', () => {
    const fixture = render(CREATE);
    const results = capture(fixture.componentInstance.result);
    cancelBtn(fixture).click();
    expect(results).toEqual([{ action: 'cancel' }]);
  });

  it('scopes dialog styles with emulated encapsulation so .section-title does not leak globally', () => {
    const fixture = render(CREATE);
    const dialogTitle = query(fixture, '.section-title') as HTMLElement;
    const hasNgContentAttr = dialogTitle.getAttributeNames().some(a => a.startsWith('_ngcontent-'));
    expect(hasNgContentAttr).toBe(true);
  });
});

/**
 * The visible checkbox on a role card is a `<label for>`; the real `<input>` is transparent. A click
 * on the label is followed by a second click that the browser forwards to the input, and both used
 * to bubble to the card's own click handler.
 *
 * MJExplorer runs on zone.js, where Angular re-renders after EVERY listener — so also between those
 * two clicks. That pass wrote the first toggle into `input.checked`, the forwarded click flipped it
 * back, and the role ended where it started: the checkbox did nothing, while a click anywhere else
 * on the card worked. This harness is zoneless, so the listeners below supply the render pass
 * zone.js would run after each of the template's click handlers; without them the bug does not
 * reproduce here. They sit on the elements themselves because the dialog stops clicks from
 * bubbling any further.
 */
describe('UserDialogComponent (DOM) — clicking the role checkbox itself', () => {
  function renderWithRenderPassPerClick(data: UserDialogData = CREATE) {
    const fixture = render(data);
    for (const el of queryAll(fixture, '.role-card, .role-card .checkbox-field')) {
      el.addEventListener('click', () => fixture.detectChanges());
    }
    return fixture;
  }
  const checkbox = (f: ReturnType<typeof render>, roleId: string) =>
    query(f, `label[for="role-${roleId}"] .checkbox-indicator`) as HTMLElement;
  const isChecked = (f: ReturnType<typeof render>, roleId: string) =>
    (query(f, `#role-${roleId}`) as HTMLInputElement).checked;

  it('selects the role', () => {
    const fixture = renderWithRenderPassPerClick();
    checkbox(fixture, 'r1').click();
    fixture.detectChanges();
    expect([...fixture.componentInstance.SelectedRoleIds]).toEqual(['r1']);
    expect(isChecked(fixture, 'r1')).toBe(true);
    expect((queryAll(fixture, '.role-card')[0] as HTMLElement).classList.contains('selected')).toBe(true);
  });

  it('deselects a role that is selected', () => {
    const fixture = renderWithRenderPassPerClick();
    (query(fixture, '.role-card .role-name') as HTMLElement).click();
    expect(isChecked(fixture, 'r1')).toBe(true);
    checkbox(fixture, 'r1').click();
    fixture.detectChanges();
    expect([...fixture.componentInstance.SelectedRoleIds]).toEqual([]);
    expect(isChecked(fixture, 'r1')).toBe(false);
  });

  it('still toggles from the rest of the card', () => {
    const fixture = renderWithRenderPassPerClick();
    const name = query(fixture, '.role-card .role-name') as HTMLElement;
    name.click();
    expect([...fixture.componentInstance.SelectedRoleIds]).toEqual(['r1']);
    expect(isChecked(fixture, 'r1')).toBe(true);
    name.click();
    expect([...fixture.componentInstance.SelectedRoleIds]).toEqual([]);
  });

  it('leaves a role the administrator may not assign unchanged', () => {
    const admin: UserAdminActor = { ID: 'admin-1', IsOwner: false, RoleIDs: ['r2'] };
    const fixture = renderWithRenderPassPerClick({ mode: 'create', availableRoles: ROLES, actor: admin });
    checkbox(fixture, 'r1').click();
    fixture.detectChanges();
    expect([...fixture.componentInstance.SelectedRoleIds]).toEqual([]);
    expect(isChecked(fixture, 'r1')).toBe(false);
  });
});

/**
 * `data` and `visible` are the deprecated spellings of `Data` and `Visible`. Angular reports a change
 * under the name the parent bound, so a parent that follows the deprecation notice must get the same
 * dialog as one that has not migrated yet.
 */
describe('UserDialogComponent (DOM) — bound through [Data] and [Visible]', () => {
  it('loads the user being edited', async () => {
    const provider = { RunView: vi.fn().mockResolvedValue({ Success: true, Results: [{ RoleID: 'r2' }] }) };
    const target = { ID: 'u1', Name: 'u1@co.com', Email: 'u1@co.com', Type: 'User', IsActive: true } as unknown as MJUserEntity;
    const fixture = renderComponentFixture(UserDialogComponent, {
      imports: [CommonModule, FormsModule, ReactiveFormsModule, MJButtonDirective, StubAlert],
      declarations: [UserDialogComponent],
      inputs: { Provider: provider, Data: { mode: 'edit', user: target, availableRoles: ROLES, actor: OWNER }, Visible: true },
    });
    await new Promise(resolve => setTimeout(resolve));

    expect((query(fixture, '#name') as HTMLInputElement).value).toBe('u1@co.com');
    expect([...fixture.componentInstance.SelectedRoleIds]).toEqual(['r2']);
  });

  it('clears the previous selection when the dialog is reopened to create a user', () => {
    const fixture = renderComponentFixture(UserDialogComponent, {
      imports: [CommonModule, FormsModule, ReactiveFormsModule, MJButtonDirective, StubAlert],
      declarations: [UserDialogComponent],
      inputs: { Data: CREATE, Visible: true },
    });
    fixture.componentInstance.SelectedRoleIds.add('r1');

    fixture.componentRef.setInput('Data', { ...CREATE });
    fixture.detectChanges();
    expect([...fixture.componentInstance.SelectedRoleIds]).toEqual([]);
  });
});

/**
 * Edit mode loads the user's current roles through `RunView` AFTER the dialog has rendered. Nothing
 * in that load is a change Angular tracks (it adds to a Set), so the component must run change
 * detection itself; before it did, every card stayed unchecked until the admin clicked one (#6590).
 * These tests never call `fixture.detectChanges()` after the load, so they fail without that pass.
 */
describe('UserDialogComponent (DOM) — edit mode shows existing roles', () => {
  const user = (id: string) => ({ ID: id, Name: `${id}@co.com`, Email: `${id}@co.com`, Type: 'User', IsActive: true }) as unknown as MJUserEntity;
  const flush = () => new Promise(resolve => setTimeout(resolve));

  /** Provider stub whose RunView resolves only when the test releases it, keyed by the filtered user. */
  function deferredProvider() {
    const pending = new Map<string, (roleIds: string[]) => void>();
    const provider = {
      RunView: vi.fn().mockImplementation((params: { ExtraFilter: string }) => {
        const userId = /UserID='([^']+)'/.exec(params.ExtraFilter)![1];
        return new Promise(resolve => pending.set(userId, (roleIds: string[]) =>
          resolve({ Success: true, Results: roleIds.map(RoleID => ({ RoleID })) })));
      }),
    };
    return { provider, release: (userId: string, roleIds: string[]) => pending.get(userId)!(roleIds) };
  }

  const selectedCards = (f: ReturnType<typeof render>) =>
    queryAll(f, '.role-card.selected').map(c => c.textContent ?? '');

  it('checks the user\'s current roles as soon as they load, without a click', async () => {
    const { provider, release } = deferredProvider();
    const fixture = renderComponentFixture(UserDialogComponent, {
      imports: [CommonModule, FormsModule, ReactiveFormsModule, MJButtonDirective, StubAlert],
      declarations: [UserDialogComponent],
      inputs: { Provider: provider, data: { mode: 'edit', user: user('u1'), availableRoles: ROLES, actor: OWNER }, visible: true },
    });
    expect(selectedCards(fixture)).toEqual([]);

    release('u1', ['r2']);
    await flush();

    const selected = selectedCards(fixture);
    expect(selected.length).toBe(1);
    expect(selected[0]).toContain('User');
    expect((query(fixture, '#role-r2') as HTMLInputElement).checked).toBe(true);
  });

  it('ignores a role load that finishes after the dialog moved to another user', async () => {
    const { provider, release } = deferredProvider();
    const fixture = renderComponentFixture(UserDialogComponent, {
      imports: [CommonModule, FormsModule, ReactiveFormsModule, MJButtonDirective, StubAlert],
      declarations: [UserDialogComponent],
      inputs: { Provider: provider, data: { mode: 'edit', user: user('u1'), availableRoles: ROLES, actor: OWNER }, visible: true },
    });
    fixture.componentRef.setInput('data', { mode: 'edit', user: user('u2'), availableRoles: ROLES, actor: OWNER });
    fixture.detectChanges();

    release('u1', ['r1']);
    await flush();
    expect(fixture.componentInstance.SelectedRoleIds.has('r1')).toBe(false);

    release('u2', ['r2']);
    await flush();
    expect([...fixture.componentInstance.SelectedRoleIds]).toEqual(['r2']);
    expect(selectedCards(fixture).length).toBe(1);
  });

  const renderEdit = (provider: object, target: MJUserEntity, actor: UserAdminActor) =>
    renderComponentFixture(UserDialogComponent, {
      imports: [CommonModule, FormsModule, ReactiveFormsModule, StubAlert],
      declarations: [UserDialogComponent],
      inputs: { Provider: provider, data: { mode: 'edit', user: target, availableRoles: ROLES, actor }, visible: true },
    });
  const input = (f: ReturnType<typeof render>, id: string) => query(f, '#' + id) as HTMLInputElement;

  it("locks another user's account and the roles a non-Owner does not hold", async () => {
    const { provider, release } = deferredProvider();
    const admin: UserAdminActor = { ID: 'admin-1', IsOwner: false, RoleIDs: ['r2'] };
    const fixture = renderEdit(provider, user('u1'), admin);
    release('u1', ['r1']);
    await flush();

    expect(input(fixture, 'name').disabled).toBe(true);
    expect(input(fixture, 'firstName').disabled).toBe(true);
    expect(input(fixture, 'role-r1').disabled).toBe(true);
    expect(input(fixture, 'role-r2').disabled).toBe(false);

    // A click on the unheld role's card changes nothing; the held role still toggles.
    (queryAll(fixture, '.role-card')[0] as HTMLElement).click();
    (queryAll(fixture, '.role-card')[1] as HTMLElement).click();
    expect([...fixture.componentInstance.SelectedRoleIds].sort()).toEqual(['r1', 'r2']);
  });

  it('lets a non-Owner edit their own names but not their username, email or type', async () => {
    const { provider, release } = deferredProvider();
    const self: UserAdminActor = { ID: 'u1', IsOwner: false, RoleIDs: [] };
    const fixture = renderEdit(provider, user('u1'), self);
    release('u1', []);
    await flush();

    expect(input(fixture, 'firstName').disabled).toBe(false);
    expect(input(fixture, 'name').disabled).toBe(true);
    expect(input(fixture, 'email').disabled).toBe(true);
    expect((query(fixture, '#type') as HTMLSelectElement).disabled).toBe(true);
  });
});

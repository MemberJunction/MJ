import { ComponentFixture } from '@angular/core/testing';
import { EMPTY } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RunViewParams } from '@memberjunction/core';
import { NavigationService } from '@memberjunction/ng-shared';
import {
    MJAccordionModule,
    MJAlertComponent,
    MJButtonDirective,
    MJConfirmOptions,
    MJConfirmService,
    MJEmptyStateComponent,
    MJPageBodyInteriorComponent,
    MJPageHeaderInteriorComponent,
    MJRefreshButtonComponent,
    MJStatBadgeComponent,
} from '@memberjunction/ng-ui-components';
import { MJBadgeComponent } from '@memberjunction/ui-primitives-core/angular';
import { CreateFakeProvider, RenderComponentFixture, StubLoadingComponent, Text } from '@memberjunction/ng-test-utils';
import { ApplicationRolesResourceComponent } from './application-roles-resource.component';

/**
 * DOM coverage for App Roles saving. The provider double serves the applications, roles and saved
 * role assignments; its records and transaction group record what a save queues and can reject the
 * whole transaction with a server reason. MJConfirmService is a double that answers yes or no.
 */

const SALES_APP = { ID: 'A0000000-0000-4000-8000-000000000001', Name: 'Sales' };
const FINANCE_APP = { ID: 'A0000000-0000-4000-8000-000000000002', Name: 'Finance' };
const ADMIN_ROLE = { ID: 'R0000000-0000-4000-8000-000000000001', Name: 'Admin' };
const EDITOR_ROLE = { ID: 'R0000000-0000-4000-8000-000000000002', Name: 'Editor' };
const FINANCE_ADMIN_ROW = { ID: 'AR000000-0000-4000-8000-000000000001', ApplicationID: FINANCE_APP.ID, Application: 'Finance', RoleID: ADMIN_ROLE.ID, Role: 'Admin', CanAccess: true, CanAdmin: false };

/** The slice of a save/delete result the component reads. */
interface FakeResult {
    Success: boolean;
    CompleteMessage: string;
}

/** The slice of an MJ: Application Roles record the component drives. */
class FakeRoleRecord {
    public ID = '';
    public ApplicationID = '';
    public RoleID = '';
    public CanAccess = false;
    public CanAdmin = false;
    public TransactionGroup: FakeTransactionGroup | null = null;
    public LatestResult: FakeResult | null = null;
    public Operation: 'Save' | 'Delete' | null = null;

    constructor(private readonly backend: FakeBackend) {}

    public NewRecord(): boolean { return true; }
    public async Load(id: string): Promise<boolean> {
        this.ID = id;
        return true;
    }
    public async Save(): Promise<boolean> {
        this.Operation = 'Save';
        this.backend.Queue(this);
        return true;
    }
    public async Delete(): Promise<boolean> {
        this.Operation = 'Delete';
        this.backend.Queue(this);
        return true;
    }
}

/** A transaction group double: Submit applies every queued record, or rejects them all. */
class FakeTransactionGroup {
    public Queued: FakeRoleRecord[] = [];
    public Submit = vi.fn(async (): Promise<boolean> => {
        const reason = this.backend.RejectWith;
        for (const record of this.Queued) {
            record.LatestResult = reason ? { Success: false, CompleteMessage: reason } : { Success: true, CompleteMessage: '' };
            if (!reason && record.Operation === 'Save' && !record.ID) {
                record.ID = `NEW-${record.RoleID}`;
            }
        }
        if (!reason) {
            this.backend.Committed.push(...this.Queued);
        }
        return !reason;
    });

    constructor(private readonly backend: FakeBackend) {}
}

/** What the provider double has been asked to do. */
class FakeBackend {
    public Groups: FakeTransactionGroup[] = [];
    public Committed: FakeRoleRecord[] = [];
    /** Directly persisted records (a save or delete made outside any transaction group). */
    public Unbatched: FakeRoleRecord[] = [];
    public RejectWith: string | null = null;

    public Queue(record: FakeRoleRecord): void {
        if (record.TransactionGroup) {
            record.TransactionGroup.Queued.push(record);
        } else {
            this.Unbatched.push(record);
        }
    }
}

function fakeConfirm(answer: boolean) {
    return { Confirm: vi.fn(async (_options: MJConfirmOptions | string) => answer) };
}

function createProvider(backend: FakeBackend, isOwner: boolean) {
    const provider = CreateFakeProvider({
        currentUser: { IsOwner: isOwner },
        runViewResults: (params: RunViewParams) => (params.EntityName === 'MJ: Application Roles' ? [FINANCE_ADMIN_ROW] : []),
        roles: [ADMIN_ROLE, EDITOR_ROLE],
    });
    return Object.assign(provider, {
        Applications: [SALES_APP, FINANCE_APP],
        GetEntityObject: vi.fn(async () => new FakeRoleRecord(backend)),
        CreateTransactionGroup: vi.fn(async () => {
            const transactionGroup = new FakeTransactionGroup(backend);
            backend.Groups.push(transactionGroup);
            return transactionGroup;
        }),
    });
}

async function render(confirmAnswer: boolean, isOwner = true) {
    const backend = new FakeBackend();
    const confirm = fakeConfirm(confirmAnswer);
    const fixture = RenderComponentFixture(ApplicationRolesResourceComponent, {
        imports: [
            MJAccordionModule,
            MJAlertComponent,
            MJButtonDirective,
            MJPageBodyInteriorComponent,
            MJBadgeComponent,
            MJEmptyStateComponent,
            MJPageHeaderInteriorComponent,
            MJRefreshButtonComponent,
            MJStatBadgeComponent,
            StubLoadingComponent,
        ],
        declarations: [ApplicationRolesResourceComponent],
        providers: [
            {
                provide: NavigationService,
                useValue: {
                    QueryParamChanged$: EMPTY,
                    ResourceReattached$: EMPTY,
                    ObserveTabQueryParams: () => EMPTY,
                    IsTabShowingResource: vi.fn(() => true),
                    UpdateTabQueryParams: vi.fn(),
                    SetAgentContext: vi.fn(),
                    SetAgentClientTools: vi.fn(),
                },
            },
            { provide: MJConfirmService, useValue: confirm },
        ],
        inputs: { Provider: createProvider(backend, isOwner) },
    });
    await fixture.componentInstance.loadData();
    fixture.detectChanges();
    return { fixture, backend, confirm, component: fixture.componentInstance };
}

function group(component: ApplicationRolesResourceComponent, appName: string) {
    const found = component.ApplicationGroups.find(g => g.ApplicationName === appName);
    if (!found) {
        throw new Error(`No application group named ${appName}`);
    }
    return found;
}

function addRole(component: ApplicationRolesResourceComponent, appName: string, roleId: string): void {
    const target = group(component, appName);
    component.OnAddRoleSelect(target, roleId);
    component.AddRole(target);
}

describe('ApplicationRolesResourceComponent saving (DOM)', () => {
    let active: ComponentFixture<ApplicationRolesResourceComponent> | null = null;
    afterEach(() => {
        active?.destroy();
        active = null;
    });

    it('asks before the first role restricts an open application, and saves nothing when declined', async () => {
        const { fixture, backend, confirm, component } = await render(false);
        active = fixture;
        addRole(component, 'Sales', EDITOR_ROLE.ID);

        await component.SaveChanges();

        expect(confirm.Confirm).toHaveBeenCalledTimes(1);
        const options = confirm.Confirm.mock.calls[0][0] as MJConfirmOptions;
        expect(options.title).toContain('Sales');
        expect(options.message).toContain('Sales');
        expect(options.message).toContain('everyone else loses access');
        expect(backend.Groups).toHaveLength(0);
        expect(backend.Unbatched).toHaveLength(0);
        expect(component.HasUnsavedChanges).toBe(true);
        expect(group(component, 'Sales').Roles[0].IsNew).toBe(true);
    });

    it('asks before removing the last role opens an application to every user', async () => {
        const { fixture, backend, confirm, component } = await render(false);
        active = fixture;
        const finance = group(component, 'Finance');
        component.RemoveRole(finance, finance.Roles[0]);

        await component.SaveChanges();

        expect(confirm.Confirm).toHaveBeenCalledTimes(1);
        const options = confirm.Confirm.mock.calls[0][0] as MJConfirmOptions;
        expect(options.title).toContain('Finance');
        expect(options.message).toContain('every authenticated user');
        expect(backend.Groups).toHaveLength(0);
        expect(backend.Unbatched).toHaveLength(0);
    });

    it('does not ask when the change keeps every application\'s open/restricted state', async () => {
        const { fixture, confirm, component } = await render(true);
        active = fixture;
        addRole(component, 'Finance', EDITOR_ROLE.ID);

        await component.SaveChanges();

        expect(confirm.Confirm).not.toHaveBeenCalled();
        expect(component.SuccessMessage).toBe('All changes saved successfully.');
    });

    it('saves every change in one transaction once confirmed, and stops asking afterwards', async () => {
        const { fixture, backend, confirm, component } = await render(true);
        active = fixture;
        const finance = group(component, 'Finance');
        component.RemoveRole(finance, finance.Roles[0]);
        addRole(component, 'Finance', EDITOR_ROLE.ID);
        addRole(component, 'Sales', ADMIN_ROLE.ID);

        await component.SaveChanges();

        expect(confirm.Confirm).toHaveBeenCalledTimes(1);
        expect(backend.Unbatched).toHaveLength(0);
        expect(backend.Groups).toHaveLength(1);
        expect(backend.Groups[0].Submit).toHaveBeenCalledTimes(1);
        expect(backend.Groups[0].Queued.map(r => r.Operation)).toEqual(['Delete', 'Save', 'Save']);
        expect(group(component, 'Sales').Roles[0]).toMatchObject({ ID: `NEW-${ADMIN_ROLE.ID}`, IsNew: false, IsDirty: false });
        expect(component.HasUnsavedChanges).toBe(false);

        // Sales is now restricted, so editing it again changes nothing about who can open it.
        component.ToggleCanAdmin(group(component, 'Sales').Roles[0]);
        await component.SaveChanges();
        expect(confirm.Confirm).toHaveBeenCalledTimes(1);
    });

    it('applies nothing when the transaction is rejected, shows the server reason and keeps the edits to retry', async () => {
        const { fixture, backend, component } = await render(true);
        active = fixture;
        backend.RejectWith = 'Role assignment violates a unique constraint';
        const finance = group(component, 'Finance');
        component.RemoveRole(finance, finance.Roles[0]);
        addRole(component, 'Sales', EDITOR_ROLE.ID);

        await component.SaveChanges();
        fixture.detectChanges();

        expect(backend.Committed).toHaveLength(0);
        expect(component.ErrorMessage).toContain('Role assignment violates a unique constraint');
        expect(component.ErrorMessage).not.toContain('Unknown error');
        expect(Text(fixture, 'mj-alert')).toContain('Role assignment violates a unique constraint');
        expect(component.HasUnsavedChanges).toBe(true);
        expect(group(component, 'Sales').Roles[0]).toMatchObject({ IsNew: true, IsDirty: true });

        // A retry re-queues the same removal and addition.
        backend.RejectWith = null;
        await component.SaveChanges();
        expect(backend.Groups[1].Queued.map(r => [r.Operation, r.ID || r.RoleID])).toEqual([
            ['Delete', FINANCE_ADMIN_ROW.ID],
            ['Save', `NEW-${EDITOR_ROLE.ID}`],
        ]);
        expect(component.HasUnsavedChanges).toBe(false);
    });

    it('keeps an edited application visible under an active policy filter, without letting an unedited expanded app bypass the filter', async () => {
        const { fixture, component } = await render(false);
        active = fixture;
        const sales = group(component, 'Sales');
        component.OnGroupExpandedChange(sales, true);

        // Merely expanding an unedited open app must NOT keep it visible under the 'restricted' filter.
        component.SetAccessFilter('restricted');
        expect(component.FilteredApplicationGroups.some(g => g.ApplicationID === sales.ApplicationID)).toBe(false);

        // Adding a role while viewing 'open' keeps the edited app visible so the user can finish configuring or save.
        component.SetAccessFilter('open');
        addRole(component, 'Sales', EDITOR_ROLE.ID);
        expect(component.FilteredApplicationGroups.some(g => g.ApplicationID === sales.ApplicationID)).toBe(true);
    });
});

describe('ApplicationRolesResourceComponent for a non-Owner (DOM)', () => {
    it('shows the assignments read-only and saves nothing', async () => {
        const { fixture, backend, confirm, component } = await render(true, false);

        expect(component.CanEdit).toBe(false);
        expect(fixture.nativeElement.textContent).toContain('Only an Owner can change who may open or administer an application.');

        const before = group(component, 'Sales').Roles.length;
        addRole(component, 'Sales', EDITOR_ROLE.ID);
        expect(group(component, 'Sales').Roles.length).toBe(before);
        await component.SaveChanges();
        expect(confirm.Confirm).not.toHaveBeenCalled();
        expect(backend.Groups.length + backend.Committed.length + backend.Unbatched.length).toBe(0);
    });
});

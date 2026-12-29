import { Component } from '@angular/core';
import { ComponentFixture } from '@angular/core/testing';
import { BehaviorSubject, Subject } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthorizationInfo, AuthorizationRoleInfo, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { ResourceData } from '@memberjunction/core-entities';
import { BaseResourceComponent, NavigationService } from '@memberjunction/ng-shared';
import {
    MJLeftNavComponent,
    MJLeftNavContentComponent,
    MJPageBodyComponent,
    MJPageHeaderComponent,
    MJPageLayoutComponent,
} from '@memberjunction/ng-ui-components';
import { MJBadgeComponent, MJSurfaceComponent } from '@memberjunction/ui-primitives-core/angular';
import { RenderComponentFixture, Text } from '@memberjunction/ng-test-utils';
import { AdminSection, BaseAdminContainerComponent } from './base-admin-container.component';

/**
 * DOM coverage for the shared Admin container (left-nav shell + page header). A test container
 * renders the real admin-container template with two resource sections whose components are empty
 * stubs. NavigationService is a double whose tab params behave like the workspace (writes merge in,
 * `null` removes a key, and every change replays to the tab), so the real BaseResourceComponent
 * deep-link and back/forward delivery runs.
 */

@RegisterClass(BaseResourceComponent, 'AdminContainerSpecRolesSection')
@Component({ standalone: true, selector: 'mj-admin-container-spec-roles', template: '<p class="spec-roles">roles</p>' })
class RolesSectionStub extends BaseResourceComponent {
    public override async GetResourceDisplayName(): Promise<string> { return 'Roles'; }
    public override async GetResourceIconClass(): Promise<string> { return ''; }
}

@RegisterClass(BaseResourceComponent, 'AdminContainerSpecSecuritySection')
@Component({ standalone: true, selector: 'mj-admin-container-spec-security', template: '<p class="spec-security">security</p>' })
class SecuritySectionStub extends BaseResourceComponent {
    public override async GetResourceDisplayName(): Promise<string> { return 'Security'; }
    public override async GetResourceIconClass(): Promise<string> { return ''; }
}

@Component({
    standalone: false,
    selector: 'mj-admin-container-spec',
    templateUrl: './admin-container.component.html',
    styleUrls: ['./admin-container.component.css'],
})
class SpecAdminContainerComponent extends BaseAdminContainerComponent {
    public readonly ContainerTitle = 'Spec Admin';
    public readonly ContainerIcon = 'fa-solid fa-shield-halved';
    public readonly ContainerSubtitle = 'Container under test';
    public readonly Sections: AdminSection[] = [
        { id: 'app-roles', label: 'App Roles', icon: 'fa-solid fa-people-roof', description: '', source: { kind: 'resource', driverClass: 'AdminContainerSpecRolesSection' } },
        { id: 'security', label: 'Security Center', icon: 'fa-solid fa-lock', description: '', source: { kind: 'resource', driverClass: 'AdminContainerSpecSecuritySection' } },
    ];
}

const TAB_ID = 'admin-spec-tab';

/** A NavigationService double whose tab params act like the workspace. */
function fakeNavigation(initialParams: Record<string, string>) {
    const params$ = new BehaviorSubject<Record<string, string>>(initialParams);
    const service = {
        QueryParamChanged$: new Subject<never>(),
        ResourceReattached$: new Subject<never>(),
        ObserveTabQueryParams: () => params$.asObservable(),
        IsTabShowingResource: vi.fn(() => true),
        UpdateTabQueryParams: vi.fn((_tabId: string, update: Record<string, string | null>) => {
            const next: Record<string, string> = { ...params$.value };
            for (const [key, value] of Object.entries(update)) {
                if (value === null) {
                    delete next[key];
                } else {
                    next[key] = value;
                }
            }
            params$.next(next);
            return true;
        }),
        SetAgentContext: vi.fn(),
        SetAgentClientTools: vi.fn(),
    };
    return { params$, service };
}

/** Lets the async section creation and any param deliveries finish. */
async function settle(fixture: ComponentFixture<SpecAdminContainerComponent>): Promise<void> {
    for (let i = 0; i < 5; i++) {
        await new Promise(resolve => setTimeout(resolve, 0));
    }
    fixture.detectChanges();
}

async function render(initialParams: Record<string, string>) {
    const navigation = fakeNavigation(initialParams);
    const fixture = RenderComponentFixture(SpecAdminContainerComponent, {
        imports: [
            MJPageLayoutComponent,
            MJPageHeaderComponent,
            MJPageBodyComponent,
            MJLeftNavComponent,
            MJLeftNavContentComponent,
            MJSurfaceComponent,
            MJBadgeComponent,
            // The section components the container creates by their registered driver class.
            RolesSectionStub,
            SecuritySectionStub,
        ],
        declarations: [SpecAdminContainerComponent],
        providers: [{ provide: NavigationService, useValue: navigation.service }],
        setup: instance => {
            instance.Data = new ResourceData({
                Configuration: { tabId: TAB_ID, resourceType: 'Custom', driverClass: 'SpecAdmin', queryParams: initialParams },
            });
        },
    });
    await settle(fixture);
    return { fixture, navigation };
}

describe('Admin container (DOM)', () => {
    let active: ComponentFixture<SpecAdminContainerComponent> | null = null;
    afterEach(() => {
        active?.destroy();
        active = null;
    });

    it('resolves ActiveSectionLabel and renders the requested section on initial mount', async () => {
        const { fixture } = await render({ section: 'app-roles' });
        active = fixture;

        expect(fixture.componentInstance.ActiveSection).toBe('app-roles');
        expect(fixture.componentInstance.ActiveSectionLabel).toBe('App Roles');
        expect(Text(fixture, '.spec-roles')).toBe('roles');
    });

    it('updates ActiveSectionLabel and swaps rendered content when the user switches section', async () => {
        const { fixture } = await render({ section: 'app-roles' });
        active = fixture;

        fixture.componentInstance.OnNavItemClicked({ id: 'security', label: 'Security Center' });
        await settle(fixture);

        expect(fixture.componentInstance.ActiveSection).toBe('security');
        expect(fixture.componentInstance.ActiveSectionLabel).toBe('Security Center');
        expect(Text(fixture, '.spec-security')).toBe('security');
    });

    it('drops the previous section\'s query params when the user switches section from the nav', async () => {
        const { fixture, navigation } = await render({ section: 'security', entity: 'MJ: Employees' });
        active = fixture;
        expect(fixture.componentInstance.ActiveSection).toBe('security');

        fixture.componentInstance.OnNavItemClicked({ id: 'app-roles', label: 'App Roles' });
        await settle(fixture);

        expect(navigation.service.UpdateTabQueryParams).toHaveBeenLastCalledWith(
            TAB_ID, { section: 'app-roles', entity: null }, expect.anything());
        expect(navigation.params$.value).toEqual({ section: 'app-roles' });
    });

    it('drops params a section wrote after it was opened', async () => {
        const { fixture, navigation } = await render({ section: 'security' });
        active = fixture;

        // The Security Center section records its selected entity in the tab's URL.
        navigation.params$.next({ section: 'security', entity: 'MJ: Employees', tab: 'fields' });
        await settle(fixture);
        fixture.componentInstance.OnNavItemClicked({ id: 'app-roles', label: 'App Roles' });
        await settle(fixture);

        expect(navigation.params$.value).toEqual({ section: 'app-roles' });
    });

    it('keeps every param of a deep link and of a back/forward navigation', async () => {
        const { fixture, navigation } = await render({ section: 'security', entity: 'MJ: Employees' });
        active = fixture;
        expect(navigation.service.UpdateTabQueryParams).not.toHaveBeenCalled();

        // Back/forward lands on App Roles with a param of its own.
        navigation.params$.next({ section: 'app-roles', entity: 'MJ: Users' });
        await settle(fixture);

        expect(fixture.componentInstance.ActiveSection).toBe('app-roles');
        expect(navigation.service.UpdateTabQueryParams).not.toHaveBeenCalled();
        expect(navigation.params$.value).toEqual({ section: 'app-roles', entity: 'MJ: Users' });
    });

    it('groups sections by optional group label into labeled MJLeftNavSection entries', async () => {
        const { fixture } = await render({ section: 'app-roles' });
        active = fixture;
        (fixture.componentInstance as unknown as { Sections: AdminSection[] }).Sections = [
            { id: 'app-roles', group: 'Directory', label: 'App Roles', icon: 'fa-solid fa-people-roof', description: '', source: { kind: 'resource', driverClass: 'AdminContainerSpecRolesSection' } },
            { id: 'security', group: 'Access Control', label: 'Security Center', icon: 'fa-solid fa-lock', description: '', source: { kind: 'resource', driverClass: 'AdminContainerSpecSecuritySection' } },
        ];

        const navSections = fixture.componentInstance.NavSections;
        expect(navSections).toHaveLength(2);
        expect(navSections[0].label).toBe('Directory');
        expect(navSections[0].items.map(i => i.id)).toEqual(['app-roles']);
        expect(navSections[1].label).toBe('Access Control');
        expect(navSections[1].items.map(i => i.id)).toEqual(['security']);
    });

    it('hides unauthorized sections and refuses deep links into unauthorized sections', async () => {
        const devRoleId = '11111111-1111-1111-1111-111111111111';
        const viewerRoleId = '22222222-2222-2222-2222-222222222222';
        const authId = 'aaaa0000-0000-0000-0000-000000000099';
        const viewerProvider = {
            CurrentUser: { ID: 'u-viewer', Name: 'Viewer', Type: 'User', UserRoles: [{ RoleID: viewerRoleId }] } as unknown as UserInfo,
            Authorizations: [] as AuthorizationInfo[],
            AuthorizationRoles: [
                new AuthorizationRoleInfo({
                    ID: 'bbbb0000-0000-0000-0000-000000000099',
                    AuthorizationID: authId,
                    RoleID: devRoleId,
                    Type: 'Allow',
                }),
            ],
        } as unknown as IMetadataProvider;
        viewerProvider.Authorizations.push(
            new AuthorizationInfo({
                ID: authId,
                Name: 'Admin: Security Only',
                ParentID: null,
                IsActive: true,
                UseAuditLog: false,
            }, viewerProvider),
        );

        const navigation = fakeNavigation({ section: 'security' });
        const fixture = RenderComponentFixture(SpecAdminContainerComponent, {
            imports: [
                MJPageLayoutComponent,
                MJPageHeaderComponent,
                MJPageBodyComponent,
                MJLeftNavComponent,
                MJLeftNavContentComponent,
                MJSurfaceComponent,
                MJBadgeComponent,
                RolesSectionStub,
                SecuritySectionStub,
            ],
            declarations: [SpecAdminContainerComponent],
            providers: [{ provide: NavigationService, useValue: navigation.service }],
            setup: instance => {
                instance.Provider = viewerProvider;
                (instance as unknown as { Sections: AdminSection[] }).Sections = [
                    { id: 'app-roles', label: 'App Roles', icon: 'fa-solid fa-people-roof', description: '', source: { kind: 'resource', driverClass: 'AdminContainerSpecRolesSection' } },
                    { id: 'security', label: 'Security Center', icon: 'fa-solid fa-lock', description: '', authorizationName: 'Admin: Security Only', source: { kind: 'resource', driverClass: 'AdminContainerSpecSecuritySection' } },
                ];
                instance.Data = new ResourceData({
                    Configuration: { tabId: TAB_ID, resourceType: 'Custom', driverClass: 'SpecAdmin', queryParams: { section: 'security' } },
                });
            },
        });
        active = fixture;
        await settle(fixture);

        // Unauthorized 'security' section must be excluded from NavSections and deep-link falls back to 'app-roles'
        expect(fixture.componentInstance.NavSections.flatMap(s => s.items.map(i => i.id))).toEqual(['app-roles']);
        expect(fixture.componentInstance.ActiveSection).toBe('app-roles');
    });
});

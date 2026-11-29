import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ChangeDetectorRef, ElementRef } from '@angular/core';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { TestBed } from '@angular/core/testing';
import { CompositeKey, EntityInfo, Metadata, RunView, type IMetadataProvider, type RunViewResult } from '@memberjunction/core';
import { MJListEntity } from '@memberjunction/core-entities';
import { MJGlobal } from '@memberjunction/global';
import { BaseFormComponent, BaseFormPolicy, type FormChromeContext, type FormChromeGroup, type FormChromeSpec } from '@memberjunction/ng-base-forms';
import { SharedService } from '@memberjunction/ng-shared';
import { MJConfirmService } from '@memberjunction/ng-ui-components';
import { MemberJunctionCoreEntityFormsModule } from '../custom-forms.module';
import { LoadMJListFormComponentExtended, MJListFormComponentExtended, MJListFormPolicy } from './list-form.component';

/**
 * DOM & policy verification for `MJ: Lists` (`MJListFormComponentExtended`, `MJListFormPolicy`).
 * Ensures the form renders inside `<mj-record-form-container>` with sticky header `[before-toolbar]`,
 * all 6 `<mj-collapsible-panel>` sections, MJ UI Primitives, left-nav chrome policy,
 * programmatic + interactive section switching, and `super.ngOnDestroy()`.
 */

const LIST_ENTITY_INFO = new EntityInfo({
    ID: '11111111-1111-1111-1111-111111111111',
    Name: 'MJ: Lists',
    Fields: ['ID', 'Name', 'Description', 'EntityID', 'CategoryID', 'UserID', '__mj_CreatedAt', '__mj_UpdatedAt'].map((Name) => ({
        Name,
        Type: Name.endsWith('ID') ? 'uniqueidentifier' : 'nvarchar',
        IsPrimaryKey: Name === 'ID',
        AllowUpdateAPI: Name !== 'ID',
        AllowsNull: true,
    })),
    UserPermissions: { CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: false },
});

async function makeListRecord(): Promise<MJListEntity> {
    const record = new MJListEntity(LIST_ENTITY_INFO);
    await record.LoadFromData({
        ID: '22222222-2222-2222-2222-222222222222',
        Name: 'VIP Accounts',
        Description: 'Strategic accounts for Q4 outreach',
        EntityID: '33333333-3333-3333-3333-333333333333',
        UserID: 'user-1',
        __mj_CreatedAt: '2026-11-01T10:00:00Z',
        __mj_UpdatedAt: '2026-11-15T14:30:00Z',
    });
    return record;
}

const MOCK_PROVIDER = {
    CurrentUser: { ID: 'user-1', Name: 'Ada Lovelace', Email: 'ada@example.com', UserRoles: [] },
    Entities: [LIST_ENTITY_INFO],
    EntityByName: (name: string) => (name === 'MJ: Lists' ? LIST_ENTITY_INFO : undefined),
    EntityByID: (id: string) => (id === LIST_ENTITY_INFO.ID ? LIST_ENTITY_INFO : undefined),
    GetRecordFavoriteStatus: vi.fn().mockResolvedValue(false),
    SetRecordFavoriteStatus: vi.fn().mockResolvedValue(true),
    GetRecordChanges: vi.fn().mockResolvedValue([]),
    RunViews: vi.fn().mockResolvedValue([]),
    Roles: [],
    Authorizations: [],
    Applications: [],
    LocalMetadataStore: null,
} as unknown as IMetadataProvider;

function makeGroup(Key: string, Label: string): FormChromeGroup {
    return {
        Key,
        Label,
        Icon: 'fa-solid fa-folder',
        IsLead: false,
        SectionKeys: [Key],
        BadgeCount: undefined,
    };
}

describe('MJListFormPolicy & registration', () => {
    it('registers MJListFormComponentExtended and MJListFormPolicy with ClassFactory', () => {
        LoadMJListFormComponentExtended();
        const formReg = MJGlobal.Instance.ClassFactory
            .GetAllRegistrations(BaseFormComponent)
            .find((r) => r.SubClass === MJListFormComponentExtended);
        expect(formReg?.Key).toBe('MJ: Lists');

        const policyReg = MJGlobal.Instance.ClassFactory
            .GetAllRegistrations(BaseFormPolicy)
            .find((r) => r.SubClass === MJListFormPolicy);
        expect(policyReg?.Metadata).toMatchObject({ entity: 'MJ: Lists' });
    });

    it('forces left-nav layout, marks overview as lead, and orders the 6 core list sections first without dropping extra groups', () => {
        const policy = new MJListFormPolicy();
        const spec: FormChromeSpec = {
            Layout: 'accordion',
            Density: 'comfortable',
            ShowRail: true,
            Groups: [
                makeGroup('customExtra', 'Extra'),
                makeGroup('settings', 'Settings'),
                makeGroup('sharing', 'Sharing'),
                makeGroup('activity', 'Activity'),
                makeGroup('refresh', 'Refresh history'),
                makeGroup('items', 'Items'),
                makeGroup('overview', 'Overview'),
            ],
        };

        const decorated = policy.DecorateChrome(spec, {} as FormChromeContext);
        expect(decorated.Layout).toBe('left-nav');
        expect(decorated.Groups.map((g) => g.Key)).toEqual([
            'overview',
            'items',
            'refresh',
            'sharing',
            'activity',
            'settings',
            'customExtra',
        ]);
        expect(decorated.Groups[0].IsLead).toBe(true);
    });
});

describe('MJListFormComponentExtended API & DOM container', () => {
    beforeEach(() => {
        vi.spyOn(RunView.prototype, 'RunView').mockResolvedValue({
            Success: true,
            Results: [],
            RowCount: 0,
            TotalRowCount: 0,
            ExecutionTime: 1,
            ErrorMessage: '',
            UserViewRunID: '',
        } as RunViewResult);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        TestBed.resetTestingModule();
    });

    it('synchronizes SetActiveSection and OnContainerSectionActivated with the container', () => {
        TestBed.configureTestingModule({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn(), detectChanges: vi.fn() } },
                { provide: ElementRef, useValue: new ElementRef(document.createElement('div')) },
                { provide: SharedService, useValue: { CreateSimpleNotification: vi.fn() } },
                { provide: MJConfirmService, useValue: { confirm: vi.fn() } },
            ],
        });
        const form = TestBed.runInInjectionContext(() => new MJListFormComponentExtended());
        const activateSpy = vi.fn();
        (form as unknown as { formContainer?: { OnChromeGroupActivate(k: string): void } }).formContainer = {
            OnChromeGroupActivate: activateSpy,
        };

        form.SetActiveSection('items');
        expect(form.ActiveSection).toBe('items');
        expect(activateSpy).toHaveBeenCalledWith('items');

        form.OnContainerSectionActivated('sharing');
        expect(form.ActiveSection).toBe('sharing');

        form.OnContainerSectionActivated('nonexistent');
        expect(form.ActiveSection).toBe('sharing');
    });

    it('calls super.ngOnDestroy() cleanly on teardown', () => {
        TestBed.configureTestingModule({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn(), detectChanges: vi.fn() } },
                { provide: ElementRef, useValue: new ElementRef(document.createElement('div')) },
                { provide: SharedService, useValue: { CreateSimpleNotification: vi.fn() } },
                { provide: MJConfirmService, useValue: { confirm: vi.fn() } },
            ],
        });
        const form = TestBed.runInInjectionContext(() => new MJListFormComponentExtended());
        const superDestroySpy = vi.spyOn(Object.getPrototypeOf(Object.getPrototypeOf(MJListFormComponentExtended.prototype)), 'ngOnDestroy');
        form.ngOnDestroy();
        expect(superDestroySpy).toHaveBeenCalled();
    });

    it('renders inside <mj-record-form-container> with sticky [before-toolbar] header, 6 sections, and MJ UI Primitives', async () => {
        vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue(MOCK_PROVIDER);
        await TestBed.configureTestingModule({
            imports: [NoopAnimationsModule, MemberJunctionCoreEntityFormsModule],
            providers: [
                {
                    provide: SharedService,
                    useValue: {
                        CreateSimpleNotification: vi.fn(),
                        OpenEntityRecord: vi.fn(),
                    },
                },
                { provide: MJConfirmService, useValue: { confirm: vi.fn() } },
            ],
        }).compileComponents();

        const fixture = TestBed.createComponent(MJListFormComponentExtended);
        const component = fixture.componentInstance;
        component.record = await makeListRecord();
        component.EditMode = false;
        Object.defineProperty(component, 'ProviderToUse', { value: MOCK_PROVIDER, configurable: true });
        vi.spyOn(CompositeKey, 'FromID').mockReturnValue(new CompositeKey([{ FieldName: 'ID', Value: component.record.ID }]));

        fixture.detectChanges();
        await new Promise((resolve) => setTimeout(resolve, 25));
        fixture.detectChanges();

        const host = fixture.nativeElement as HTMLElement;
        expect(host.querySelector('mj-record-form-container')).not.toBeNull();
        expect(host.querySelector('[before-toolbar] header.list-header')).not.toBeNull();
        expect(host.textContent).toContain('VIP Accounts');

        const panels = Array.from(host.querySelectorAll('mj-collapsible-panel'));
        expect(panels.length).toBeGreaterThanOrEqual(6);

        expect(host.querySelector('mj-surface')).not.toBeNull();
        expect(host.querySelector('mj-card')).not.toBeNull();
        expect(host.querySelectorAll('mj-stat-tile').length).toBeGreaterThanOrEqual(3);
        expect(host.querySelector('mj-badge')).not.toBeNull();
        expect(host.querySelector('mj-row')).not.toBeNull();

        const statTiles = Array.from(host.querySelectorAll('.header-stats mj-stat-tile')) as HTMLElement[];
        expect(statTiles.length).toBe(3);
        statTiles[0].click();
        fixture.detectChanges();
        expect(component.ActiveSection).toBe('items');

        expect(host.innerHTML).not.toMatch(/\bfa-(?:light|duotone|thin|sharp)\b|\bfal\s|\bfad\s|\bfat\s/);
        fixture.destroy();
    });
});

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ChangeDetectorRef, ElementRef } from '@angular/core';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { TestBed } from '@angular/core/testing';
import { EntityInfo, Metadata, RunView, type IMetadataProvider, type RunViewResult } from '@memberjunction/core';
import { MJEntityEntity } from '@memberjunction/core-entities';
import { MJGlobal } from '@memberjunction/global';
import {
    BaseFormComponent,
    BaseFormPolicy,
    FormStateService,
    type FormChromeContext,
    type FormChromeGroup,
    type FormChromeSpec,
} from '@memberjunction/ng-base-forms';
import { SharedService } from '@memberjunction/ng-shared';
import { MemberJunctionCoreEntityFormsModule } from '../custom-forms.module';
import {
    LoadMJEntityFormComponentExtended,
    MJEntityFormComponentExtended,
    MJEntityFormPolicy,
} from './entity-form.component';

/**
 * Unit & DOM verification for `MJ: Entities` (`MJEntityFormComponentExtended`, `MJEntityFormPolicy`).
 * Verifies `'full-width'` default via `getFormWidthMode()`, toolbar width toggle persistence through
 * `FormStateService`, `<mj-record-form-container>` left-nav integration across all 9 sections,
 * sticky `[before-toolbar]` header with IS-A context, clickable stat tiles, and MJ UI Primitives.
 */

const PARENT_ENTITY_INFO = new EntityInfo({
    ID: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
    Name: 'Products',
    SchemaName: 'dbo',
    BaseTable: 'Product',
    BaseView: 'vwProducts',
    Status: 'Active',
    IncludeInAPI: true,
    Fields: [
        { Name: 'ID', DisplayName: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1, Category: 'System' },
        { Name: 'Name', DisplayName: 'Product Name', Type: 'nvarchar', Length: 200, Sequence: 2, Category: 'Core' },
    ],
});

const CHILD_ENTITY_INFO = new EntityInfo({
    ID: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
    Name: 'Publications',
    SchemaName: 'dbo',
    BaseTable: 'Publication',
    BaseView: 'vwPublications',
    ParentID: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
    Status: 'Active',
    IncludeInAPI: true,
    TrackRecordChanges: true,
    Fields: [
        { Name: 'ID', DisplayName: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1, Category: 'System' },
        { Name: 'Name', DisplayName: 'Product Name', Type: 'nvarchar', Length: 200, IsVirtual: true, Sequence: 2, Category: 'Inherited' },
        { Name: 'ISBN', DisplayName: 'ISBN', Type: 'nvarchar', Length: 32, Sequence: 3, Category: 'Core' },
    ],
});

const MOCK_PROVIDER = {
    CurrentUser: { ID: 'user-1', Name: 'Schema Admin', Email: 'admin@example.com', UserRoles: [] },
    Entities: [PARENT_ENTITY_INFO, CHILD_ENTITY_INFO],
    Roles: [{ ID: 'role-1', Name: 'Administrators' }],
    Authorizations: [],
    Applications: [],
    EntityByName: (name: string) => [PARENT_ENTITY_INFO, CHILD_ENTITY_INFO].find((e) => e.Name === name),
    EntityByID: (id: string) => [PARENT_ENTITY_INFO, CHILD_ENTITY_INFO].find((e) => e.ID === id),
    GetRecordFavoriteStatus: vi.fn().mockResolvedValue(false),
    SetRecordFavoriteStatus: vi.fn().mockResolvedValue(true),
    GetRecordChanges: vi.fn().mockResolvedValue([]),
    RunViews: vi.fn().mockResolvedValue([]),
    LocalMetadataStore: null,
} as unknown as IMetadataProvider;

async function makeEntityRecord(): Promise<MJEntityEntity> {
    const entityMeta = new EntityInfo({
        ID: 'cccccccc-cccc-cccc-cccc-cccccccccccc',
        Name: 'MJ: Entities',
        Fields: ['ID', 'Name', 'DisplayName', 'Description', 'SchemaName', 'BaseTable', 'BaseView', 'Configuration'].map((Name) => ({
            Name,
            Type: Name === 'ID' ? 'uniqueidentifier' : 'nvarchar',
            IsPrimaryKey: Name === 'ID',
            AllowUpdateAPI: Name !== 'ID',
            AllowsNull: true,
        })),
        UserPermissions: { CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: false },
    });
    const record = new MJEntityEntity(entityMeta);
    await record.LoadFromData({
        ID: CHILD_ENTITY_INFO.ID,
        Name: CHILD_ENTITY_INFO.Name,
        DisplayName: CHILD_ENTITY_INFO.Name,
        Description: 'Publication catalog subtypes inheriting from Products',
        SchemaName: 'dbo',
        BaseTable: 'Publication',
        BaseView: 'vwPublications',
    });
    return record;
}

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

describe('MJEntityFormPolicy & ClassFactory registration', () => {
    it('registers MJEntityFormComponentExtended and MJEntityFormPolicy', () => {
        LoadMJEntityFormComponentExtended();
        const formReg = MJGlobal.Instance.ClassFactory
            .GetAllRegistrations(BaseFormComponent)
            .find((r) => r.SubClass === MJEntityFormComponentExtended);
        expect(formReg?.Key).toBe('MJ: Entities');

        const policyReg = MJGlobal.Instance.ClassFactory
            .GetAllRegistrations(BaseFormPolicy)
            .find((r) => r.SubClass === MJEntityFormPolicy);
        expect(policyReg?.Metadata).toMatchObject({ entity: 'MJ: Entities' });
    });

    it('forces left-nav layout, marks overview as lead, and orders all 9 sections ahead of extra groups', () => {
        const policy = new MJEntityFormPolicy();
        const spec: FormChromeSpec = {
            Layout: 'accordion',
            Density: 'comfortable',
            ShowRail: true,
            Groups: [
                makeGroup('extraPanel', 'Extra'),
                makeGroup('settings', 'Settings'),
                makeGroup('history', 'History'),
                makeGroup('lineage', 'Lineage'),
                makeGroup('data', 'Data'),
                makeGroup('permissions', 'Security'),
                makeGroup('organicKeys', 'Organic Keys'),
                makeGroup('relationships', 'Relations'),
                makeGroup('fields', 'Fields'),
                makeGroup('overview', 'Overview'),
            ],
        };

        const decorated = policy.DecorateChrome(spec, {} as FormChromeContext);
        expect(decorated.Layout).toBe('left-nav');
        expect(decorated.Groups.map((g) => g.Key)).toEqual([
            'overview',
            'fields',
            'relationships',
            'organicKeys',
            'permissions',
            'data',
            'lineage',
            'history',
            'settings',
            'extraPanel',
        ]);
        expect(decorated.Groups[0].IsLead).toBe(true);
    });
});

describe('MJEntityFormComponentExtended width mode & DOM container', () => {
    beforeEach(() => {
        vi.spyOn(RunView.prototype, 'RunView').mockResolvedValue({
            Success: true,
            Results: [],
            RowCount: 0,
            TotalRowCount: 42,
            ExecutionTime: 1,
            ErrorMessage: '',
            UserViewRunID: '',
        } as RunViewResult);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        TestBed.resetTestingModule();
    });

    it('defaults to full-width via getFormWidthMode() and honors user toolbar toggle in FormStateService', () => {
        let explicitMode: 'centered' | 'full-width' | null = null;
        const mockStateService = {
            hasExplicitWidthMode: () => explicitMode !== null,
            getWidthMode: () => explicitMode ?? 'centered',
            setWidthMode: (_entity: string, mode: 'centered' | 'full-width') => {
                explicitMode = mode;
            },
            toggleWidthMode: () => {
                explicitMode = (explicitMode ?? 'full-width') === 'centered' ? 'full-width' : 'centered';
            },
        };

        TestBed.configureTestingModule({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn(), detectChanges: vi.fn() } },
                { provide: ElementRef, useValue: new ElementRef(document.createElement('div')) },
                { provide: SharedService, useValue: { CreateSimpleNotification: vi.fn(), OpenEntityRecord: vi.fn() } },
                { provide: FormStateService, useValue: mockStateService },
            ],
        });

        const form = TestBed.runInInjectionContext(() => new MJEntityFormComponentExtended());
        vi.spyOn(form, 'getEntityName').mockReturnValue('MJ: Entities');

        expect(form.getDefaultFormWidthMode()).toBe('full-width');
        expect(form.getFormWidthMode()).toBe('full-width');
        expect(form.EffectiveEntityWidthMode).toBe('full-width');

        form.setFormWidthMode('centered');
        expect(form.getFormWidthMode()).toBe('centered');
        expect(form.EffectiveEntityWidthMode).toBe('centered');

        form.toggleFormWidthMode();
        expect(form.getFormWidthMode()).toBe('full-width');
        expect(form.EffectiveEntityWidthMode).toBe('full-width');
    });

    it('synchronizes section activation, tracks data visits, and calls super.ngOnDestroy()', () => {
        TestBed.configureTestingModule({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn(), detectChanges: vi.fn() } },
                { provide: ElementRef, useValue: new ElementRef(document.createElement('div')) },
                { provide: SharedService, useValue: { CreateSimpleNotification: vi.fn() } },
            ],
        });
        const form = TestBed.runInInjectionContext(() => new MJEntityFormComponentExtended());
        const activateSpy = vi.fn();
        (form as unknown as { formContainer?: { OnChromeGroupActivate(k: string): void } }).formContainer = {
            OnChromeGroupActivate: activateSpy,
        };

        form.SetActiveSection('data');
        expect(form.ActiveSection).toBe('data');
        expect(form.HasVisitedData).toBe(true);
        expect(activateSpy).toHaveBeenCalledWith('data');

        form.OnContainerSectionActivated('fields');
        expect(form.ActiveSection).toBe('fields');

        const superDestroySpy = vi.spyOn(
            Object.getPrototypeOf(Object.getPrototypeOf(MJEntityFormComponentExtended.prototype)),
            'ngOnDestroy'
        );
        form.ngOnDestroy();
        expect(superDestroySpy).toHaveBeenCalled();
    });

    it('renders full-width inside <mj-record-form-container> with sticky [before-toolbar] header, 9 sections, IS-A badges, and MJ UI Primitives', async () => {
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
            ],
        }).compileComponents();

        const fixture = TestBed.createComponent(MJEntityFormComponentExtended);
        const component = fixture.componentInstance;
        component.record = await makeEntityRecord();
        component.EditMode = false;
        Object.defineProperty(component, 'ProviderToUse', { value: MOCK_PROVIDER, configurable: true });
        vi.spyOn(component, 'getEntityName').mockReturnValue('MJ: Entities');

        fixture.detectChanges();
        await new Promise((resolve) => setTimeout(resolve, 25));
        fixture.detectChanges();

        const host = fixture.nativeElement as HTMLElement;
        expect(component.EffectiveEntityWidthMode).toBe('full-width');
        expect(host.querySelector('mj-record-form-container')).not.toBeNull();
        expect(host.querySelector('[before-toolbar] header.explorer-header')).not.toBeNull();
        expect(host.textContent).toContain('Publications');
        expect(host.textContent).toContain('IS-A Products');

        const panels = Array.from(host.querySelectorAll('mj-collapsible-panel'));
        expect(panels.length).toBeGreaterThanOrEqual(9);

        expect(host.querySelector('mj-surface')).not.toBeNull();
        expect(host.querySelector('mj-card')).not.toBeNull();
        expect(host.querySelectorAll('mj-stat-tile').length).toBeGreaterThanOrEqual(8);
        expect(host.querySelector('mj-badge')).not.toBeNull();

        const headerStatTiles = Array.from(host.querySelectorAll('.header-stats mj-stat-tile')) as HTMLElement[];
        expect(headerStatTiles.length).toBe(4);
        headerStatTiles[0].click();
        fixture.detectChanges();
        expect(component.ActiveSection).toBe('fields');

        expect(host.innerHTML).not.toMatch(/\bfa-(?:light|duotone|thin|sharp)\b|\bfal\s|\bfad\s|\bfat\s/);
        fixture.destroy();
    });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { EntityInfo, Metadata, type IMetadataProvider, type RunViewParams } from '@memberjunction/core';
import { MJBrandKitAssetEntity, MJBrandKitEntity, MJBrandKitVersionEntity, MJPageEntity, MJSplitTestEntity, MJBrandEntity } from '@memberjunction/core-entities';
import { MJGlobal } from '@memberjunction/global';
import { BaseFormComponent, BaseFormPolicy, ExplorerEntityDataGridComponent, type FormChromeContext, type FormChromeGroup, type FormChromeSpec } from '@memberjunction/ng-base-forms';
import { SharedService } from '@memberjunction/ng-shared';
import { MJConfirmService } from '@memberjunction/ng-ui-components';
import { CreateFakeProvider } from '@memberjunction/ng-test-utils';
import { MemberJunctionCoreEntityFormsModule } from '../custom-forms.module';
import { LoadMJBrandKitFormComponentExtended, MJBrandKitFormComponentExtended, MJBrandKitFormPolicy } from './brand-kit-form.component';

/**
 * DOM + registration coverage for the custom `MJ: Brand Kits` form: the lead "Brand Kit Preview"
 * panel embeds `<mj-brand-kit-overview>` (palette + WCAG, typography, assets, guardrails, policy,
 * usage summary) fed by one batched provider-scoped load, re-renders live when Style / NeverInvent
 * are edited, keeps the 14 Details fields and 5 related sections, and registers via ClassFactory.
 */

const KIT_ID = 'BK000000-0000-4000-8000-000000000001';
const BRAND_ID = 'BR000000-0000-4000-8000-000000000001';
const LOGO_SVG = 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciLz4=';
const DETAIL_FIELDS = [
    'Name', 'Description', 'CompanyID', 'IsDefault', 'Status', 'Style', 'Voice', 'GenerationPolicy', 'NeverInvent',
    '__mj_CreatedAt', '__mj_UpdatedAt', 'BrandID', 'CurrentPublishedVersionID', 'Configuration',
];
const RELATED_SECTIONS = ['mJBrandKitAssets', 'mJPages', 'mJThemes', 'mJBrandKitVersions', 'mJCommunicationSenders'];

const STYLE = {
    Palette: [
        { Name: 'Primary', Value: '#1747A6' }, { Name: 'Accent', Value: '#F2A93B' }, { Name: 'Background', Value: '#FFFFFF' }, { Name: 'Surface', Value: '#F2F5FB' },
        { Name: 'Text', Value: '#0E1A33' }, { Name: 'Muted', Value: '#4A5671' }, { Name: 'Border', Value: '#D5DCEA' },
    ],
    Typography: [{ Role: 'Headline', FontFamily: 'Avenir Next', Weight: 700 }, { Role: 'Body', FontFamily: 'Helvetica Neue', Weight: 400 }],
};

const BRAND_KIT_ENTITY_INFO = new EntityInfo({
    ID: 'E0000000-0000-4000-8000-0000000000BK',
    Name: 'MJ: Brand Kits',
    Fields: ['ID', ...DETAIL_FIELDS].map((Name) => ({
        Name,
        Type: Name.endsWith('ID') ? 'uniqueidentifier' : Name === 'IsDefault' ? 'bit' : Name.startsWith('__mj') ? 'datetimeoffset' : 'nvarchar',
        IsPrimaryKey: Name === 'ID',
        AllowUpdateAPI: Name !== 'ID',
        AllowsNull: Name !== 'ID' && Name !== 'Name',
    })),
    UserPermissions: { CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: false },
});

const ASSETS: Partial<MJBrandKitAssetEntity>[] = [
    { ID: 'BA1', BrandKitID: KIT_ID, Name: 'Northstar Primary Logo', AssetType: 'Logo', IsPrimary: true, IsGenerationReference: true, Sequence: 1, FileID: 'F1', ConfigurationObject: { ColorScheme: 'light', PublicURL: LOGO_SVG } },
];
const VERSIONS: Partial<MJBrandKitVersionEntity>[] = [{ ID: 'BV3', BrandKitID: KIT_ID, VersionNumber: 3, Status: 'Published' }];
const PAGES: Partial<MJPageEntity>[] = [
    { ID: 'P1', BrandKitID: KIT_ID, SplitTestID: 'T1', Status: 'Published' },
    { ID: 'P2', BrandKitID: KIT_ID, SplitTestID: null, Status: 'Draft' },
];
const TESTS: Partial<MJSplitTestEntity>[] = [{ ID: 'T1', Status: 'Running' }];
const BRANDS: Partial<MJBrandEntity>[] = [{ ID: BRAND_ID, Name: 'Northstar Labs' }];

type Row = Partial<MJBrandKitAssetEntity> | Partial<MJBrandKitVersionEntity> | Partial<MJPageEntity> | Partial<MJSplitTestEntity> | Partial<MJBrandEntity>;

function createProvider(seen: RunViewParams[]): IMetadataProvider {
    return Object.assign(
        CreateFakeProvider<Row>({
            currentUser: { ID: 'user-1', Name: 'Ada Lovelace', Email: 'ada@example.com', UserRoles: [] },
            entities: [BRAND_KIT_ENTITY_INFO],
            roles: [],
            entityByName: (name: string) => (name === 'MJ: Brand Kits' ? BRAND_KIT_ENTITY_INFO : undefined),
            runViewResults: (params: RunViewParams) => {
                seen.push(params);
                switch (params.EntityName) {
                    case 'MJ: Brand Kit Assets': return ASSETS;
                    case 'MJ: Brand Kit Versions': return VERSIONS;
                    case 'MJ: Pages': return PAGES;
                    case 'MJ: Split Tests': return TESTS;
                    case 'MJ: Brands': return BRANDS;
                    default: return [];
                }
            },
        }),
        {
            Authorizations: [],
            Applications: [],
            GetRecordFavoriteStatus: vi.fn().mockResolvedValue(false),
            SetRecordFavoriteStatus: vi.fn().mockResolvedValue(true),
            GetRecordChanges: vi.fn().mockResolvedValue([]),
        },
    );
}

async function makeKit(saved = true): Promise<MJBrandKitEntity> {
    const record = new MJBrandKitEntity(BRAND_KIT_ENTITY_INFO);
    if (!saved) {
        record.NewRecord();
        record.Name = 'Draft kit';
        record.Style = JSON.stringify(STYLE);
        return record;
    }
    await record.LoadFromData({
        ID: KIT_ID, Name: 'Northstar Labs Brand Kit', Description: 'Primary brand', IsDefault: true, Status: 'Active', BrandID: BRAND_ID,
        CurrentPublishedVersionID: 'BV3', Style: JSON.stringify(STYLE), NeverInvent: JSON.stringify(['Speaker names', 'Ticket prices', 'CE credits']),
        GenerationPolicy: JSON.stringify({ AllowGeneratedImages: true, AllowGeneratedVideo: false, AllowSyntheticPeople: false, MaxGenerationCostPerRun: 4 }),
        Configuration: JSON.stringify({ WebTokens: { BorderRadiusPx: 10 } }),
        __mj_CreatedAt: '2027-01-01T00:00:00Z', __mj_UpdatedAt: '2027-02-01T00:00:00Z',
    });
    return record;
}

async function settle(fixture: ComponentFixture<MJBrandKitFormComponentExtended>): Promise<void> {
    for (let i = 0; i < 5; i++) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        fixture.detectChanges();
        await fixture.whenStable();
    }
    fixture.detectChanges();
}

async function render(saved = true): Promise<{ fixture: ComponentFixture<MJBrandKitFormComponentExtended>; host: HTMLElement; seen: RunViewParams[] }> {
    const seen: RunViewParams[] = [];
    const provider = createProvider(seen);
    vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue(provider);
    await TestBed.configureTestingModule({
        imports: [NoopAnimationsModule, MemberJunctionCoreEntityFormsModule],
        providers: [
            { provide: SharedService, useValue: { CreateSimpleNotification: vi.fn(), OpenEntityRecord: vi.fn() } },
            { provide: MJConfirmService, useValue: { confirm: vi.fn() } },
        ],
    })
        // The related grids size themselves from live layout, which jsdom settles only after the first
        // check (a dev-mode NG0100 unrelated to this form); their own specs cover them, so render them empty.
        .overrideComponent(ExplorerEntityDataGridComponent, { set: { template: '', host: {} } })
        .compileComponents();
    const fixture = TestBed.createComponent(MJBrandKitFormComponentExtended);
    fixture.componentInstance.record = await makeKit(saved);
    fixture.componentInstance.EditMode = true;
    Object.defineProperty(fixture.componentInstance, 'ProviderToUse', { value: provider, configurable: true });
    await settle(fixture);
    return { fixture, host: fixture.nativeElement as HTMLElement, seen };
}

function group(Key: string): FormChromeGroup {
    return { Key, Title: Key, Icon: 'fa-solid fa-folder', IsMore: false, IsLead: false, SectionKeys: [Key] };
}

describe('MJBrandKitFormComponentExtended — registration & policy', () => {
    it('registers the form (priority 100) and the policy with ClassFactory', () => {
        LoadMJBrandKitFormComponentExtended();
        const formReg = MJGlobal.Instance.ClassFactory.GetAllRegistrations(BaseFormComponent).find((r) => r.SubClass === MJBrandKitFormComponentExtended);
        expect(formReg?.Key).toBe('MJ: Brand Kits');
        expect(formReg?.Priority).toBe(100);
        expect(MJGlobal.Instance.ClassFactory.GetRegistration(BaseFormComponent, 'MJ: Brand Kits')?.SubClass).toBe(MJBrandKitFormComponentExtended);
        const policyReg = MJGlobal.Instance.ClassFactory.GetAllRegistrations(BaseFormPolicy).find((r) => r.SubClass === MJBrandKitFormPolicy);
        expect(policyReg?.Metadata).toMatchObject({ entity: 'MJ: Brand Kits' });
    });

    it('makes the Brand Kit Preview the lead group, first on the rail, without dropping groups', () => {
        const spec: FormChromeSpec = { Layout: 'left-nav', RelatedRoles: new Map(), MoreSectionKeys: [], Groups: [group('details'), group('mJPages'), group('visualPreview')] };
        const decorated = new MJBrandKitFormPolicy().DecorateChrome(spec, {} as FormChromeContext);
        expect(decorated.Groups.map((g) => g.Key)).toEqual(['visualPreview', 'details', 'mJPages']);
        expect(decorated.Groups[0].IsLead).toBe(true);
    });
});

describe('MJBrandKitFormComponentExtended (DOM)', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        TestBed.resetTestingModule();
    });

    it('renders the preview widget with palette / WCAG / typography / assets / guardrails / policy and usage counts', async () => {
        const { host, seen } = await render();
        expect(host.querySelector('mj-record-form-container')).not.toBeNull();
        const widget = host.querySelector('mj-collapsible-panel [data-testid="bk-form-preview"] mj-brand-kit-overview');
        expect(widget).not.toBeNull();
        expect(widget?.querySelectorAll('[data-testid="bk-swatch"]')).toHaveLength(7);
        expect(widget?.querySelector('[data-testid="bk-wcag-status"]')?.textContent).toContain('All text pairs pass AA');
        expect(widget?.querySelectorAll('[data-testid="bk-type-row"]')).toHaveLength(5);
        expect(widget?.querySelectorAll('[data-testid="bk-asset"]')).toHaveLength(1);
        expect(widget?.querySelector('[data-testid="bk-asset"] img')?.getAttribute('src')).toBe(LOGO_SVG);
        expect(widget?.querySelectorAll('[data-testid="bk-rule"]')).toHaveLength(3);
        expect(widget?.querySelector('[data-testid="bk-policy-grid"]')?.textContent).toContain('$4.00');
        expect(widget?.querySelector('[data-testid="bk-summary-version"]')?.textContent).toContain('v3 · Published');
        expect(widget?.querySelector('[data-testid="bk-summary-brand"]')?.textContent).toContain('Northstar Labs');
        expect(widget?.querySelector('[data-testid="bk-summary-pins"]')?.textContent).toContain('Pinned by 2 pages · 1 test');
        expect(widget?.querySelector('[data-testid="bk-summary-wcag"]')?.textContent).toContain('WCAG AA · pass');
        expect(widget?.querySelector('[data-testid="bk-open-kit"]')).toBeNull();
        const loaded = seen.map((p) => p.EntityName);
        expect(loaded).toEqual(expect.arrayContaining(['MJ: Brand Kit Assets', 'MJ: Brand Kit Versions', 'MJ: Pages', 'MJ: Split Tests', 'MJ: Brands']));
    });

    it('live-updates swatches and rules when Style / NeverInvent are edited', async () => {
        const { fixture, host } = await render();
        const form = fixture.componentInstance;
        form.record.Style = JSON.stringify({ ...STYLE, Palette: [{ Name: 'Primary', Value: '#FFFF00' }, { Name: 'Background', Value: '#FFFFFF' }] });
        form.record.NeverInvent = JSON.stringify(['Award names']);
        form.OnPreviewFieldChanged();
        await settle(fixture);
        expect(host.querySelectorAll('mj-brand-kit-overview [data-testid="bk-swatch"]')).toHaveLength(2);
        expect(host.querySelector('mj-brand-kit-overview [data-testid="bk-wcag-status"]')?.textContent).toContain('fail AA');
        expect(Array.from(host.querySelectorAll('mj-brand-kit-overview [data-testid="bk-rule"]')).map((r) => r.textContent?.trim())).toEqual(['Award names']);

        form.record.Style = '{"Palette": [';
        form.OnPreviewFieldChanged();
        await settle(fixture);
        expect(host.querySelectorAll('mj-brand-kit-overview [data-testid="bk-swatch"]')).toHaveLength(0);
        expect(host.querySelector('mj-brand-kit-overview [data-testid="bk-grid"]')).not.toBeNull();
    });

    it('keeps all 14 Details fields, the 5 related sections and the panel slots', async () => {
        const { host } = await render();
        const fieldNames = Array.from(host.querySelectorAll('mj-collapsible-panel[SectionKey="details"] mj-form-field, mj-collapsible-panel[sectionkey="details"] mj-form-field'))
            .map((f) => f.getAttribute('FieldName') ?? f.getAttribute('fieldname'));
        expect(fieldNames).toEqual(DETAIL_FIELDS);
        // The after-fields slot panels (Brand Kit assets / generation policy) add their own panels; the form's own come in order.
        const ownKeys = ['visualPreview', 'details', ...RELATED_SECTIONS];
        const sectionKeys = Array.from(host.querySelectorAll('mj-collapsible-panel'))
            .map((p) => p.getAttribute('SectionKey') ?? p.getAttribute('sectionkey'))
            .filter((k): k is string => !!k && ownKeys.includes(k));
        expect(sectionKeys).toEqual(ownKeys);
        // The container adds its own header / after-everything slots; the form template owns these three.
        const formSlots = ['before-fields', 'after-fields', 'after-related'];
        const slots = Array.from(host.querySelectorAll('mj-form-panel-slot')).map((s) => s.getAttribute('Slot') ?? s.getAttribute('slot')).filter((s) => formSlots.includes(s ?? ''));
        expect(slots).toEqual(['before-fields', 'after-fields', 'after-related']);
    });

    it('renders an unsaved kit from the live record without loading linked rows', async () => {
        const { host, seen } = await render(false);
        // Neither the form nor the (now save-gated) assets panel queries anything for an unsaved kit.
        const linkedLoads = seen.map((p) => p.EntityName).filter((n) => ['MJ: Brand Kit Assets', 'MJ: Brand Kit Versions', 'MJ: Pages', 'MJ: Split Tests', 'MJ: Brands'].includes(n ?? ''));
        expect(linkedLoads).toEqual([]);
        expect(host.querySelector('mj-brand-kit-assets-editor')).toBeNull();
        expect(host.querySelectorAll('mj-brand-kit-overview [data-testid="bk-swatch"]')).toHaveLength(7);
        expect(host.querySelectorAll('mj-brand-kit-overview [data-testid="bk-asset"]')).toHaveLength(0);
        expect(host.querySelector('mj-brand-kit-overview [data-testid="bk-summary-pins"]')).toBeNull();
    });

    it('re-renders the preview from the reverted record when an edit is cancelled', async () => {
        const { fixture, host } = await render();
        const form = fixture.componentInstance;
        form.record.Style = JSON.stringify({ ...STYLE, Palette: [{ Name: 'Primary', Value: '#FFFF00' }] });
        form.OnPreviewFieldChanged();
        await settle(fixture);
        expect(host.querySelectorAll('mj-brand-kit-overview [data-testid="bk-swatch"]')).toHaveLength(1);

        form.CancelEdit();
        await settle(fixture);
        expect(form.record.Dirty).toBe(false);
        expect(host.querySelectorAll('mj-brand-kit-overview [data-testid="bk-swatch"]')).toHaveLength(7);
    });

    it('refreshes the preview when edit mode changes (e.g. structured editors wrote the record)', async () => {
        const { fixture, host } = await render();
        const form = fixture.componentInstance;
        form.record.NeverInvent = JSON.stringify(['Only this']);
        const before = form.PreviewRefreshToken;
        form.EndEditMode();
        await settle(fixture);
        expect(form.PreviewRefreshToken).toBeGreaterThan(before);
        expect(Array.from(host.querySelectorAll('mj-brand-kit-overview [data-testid="bk-rule"]')).map((r) => r.textContent?.trim())).toEqual(['Only this']);
    });

    it('ignores linked-data loads and preview edits after destroy', async () => {
        const { fixture } = await render();
        const form = fixture.componentInstance;
        const token = form.PreviewRefreshToken;
        const pending = form.LoadLinkedData();
        fixture.destroy();
        await pending;
        form.OnPreviewFieldChanged();
        expect(form.PreviewRefreshToken).toBe(token);
    });
});

import { describe, it, expect, vi, afterEach } from 'vitest';
import { EntityFieldInfo, EntityInfo, EntityRelationshipInfo, Metadata, UserInfo } from '@memberjunction/core';
import { AngularClientGeneratorBase, AngularFormSectionInfo } from '../Angular/angular-codegen';
import {
    AngularComponentInfo,
    ComponentConfigBase,
    GenerationResult,
    RelatedEntityDisplayComponentGeneratorBase,
} from '../Angular/related-entity-components';

class StubRelatedDisplayGenerator extends RelatedEntityDisplayComponentGeneratorBase {
    public override get ImportPath(): string {
        return '@memberjunction/ng-user-view-grid';
    }
    public override get ImportItems(): AngularComponentInfo[] {
        return [];
    }
    public override get ConfigType(): typeof ComponentConfigBase {
        return ComponentConfigBase;
    }
    public override async Generate(): Promise<GenerationResult> {
        const res = new GenerationResult();
        res.Success = true;
        res.TemplateOutput = '<mj-user-view-grid></mj-user-view-grid>';
        res.Component = this;
        return res;
    }
}

class TestableIconAngularGenerator extends AngularClientGeneratorBase {
    public CategoryIcon(category: string): string {
        return this.getIconForCategory(category);
    }

    public NormalizeIcon(icon: string | null | undefined): string {
        return this.normalizeIconClass(icon);
    }

    public AdditionalSections(entity: EntityInfo): AngularFormSectionInfo[] {
        return this.generateAngularAdditionalSections(entity, 0, entity.FieldCategories);
    }

    public async RelatedTabs(entity: EntityInfo): Promise<AngularFormSectionInfo[]> {
        return this.generateRelatedEntityTabs(entity, 0, new UserInfo());
    }

    public OrganicTabs(entity: EntityInfo): AngularFormSectionInfo[] {
        return this.generateOrganicKeyTabs(entity, 0);
    }
}

const FA6_SOLID_ICON_PATTERN = /^fa-solid fa-[a-z0-9-]+(?:\s+fa-[a-z0-9-]+)*$/;
const PRO_OR_LEGACY_PREFIX_PATTERN = /\b(fa|fa-light|fa-duotone|fa-thin|fa-regular|fa-brands|fas|far|fal|fad|fat|fab)\s+fa-/;

function assertValidFA6SolidIcon(icon: string): void {
    expect(icon).toMatch(FA6_SOLID_ICON_PATTERN);
    expect(icon).not.toMatch(PRO_OR_LEGACY_PREFIX_PATTERN);
    expect(icon).not.toContain('fa-light');
    expect(icon).not.toContain('fa-duotone');
    expect(icon).not.toContain('fa-thin');
}

describe('AngularClientGeneratorBase — Font Awesome 6 Free Solid Icon Generation', () => {
    const gen = new TestableIconAngularGenerator();

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('maps every field category in getIconForCategory to strictly fa-solid fa-* classes', () => {
        const categories = [
            'Billing Address',
            'Location',
            'Contact Information',
            'Pricing & Revenue',
            'Financial Summary',
            'Schedule & Dates',
            'Status Flags',
            'System Metadata',
            'Description & Notes',
            'Configuration Settings',
            'Shipping & Delivery',
            'Customer Profile',
            'Miscellaneous Other',
        ];

        for (const cat of categories) {
            const icon = gen.CategoryIcon(cat);
            assertValidFA6SolidIcon(icon);
        }

        expect(gen.CategoryIcon('Address')).toBe('fa-solid fa-location-dot');
        expect(gen.CategoryIcon('Contact')).toBe('fa-solid fa-address-card');
        expect(gen.CategoryIcon('Financial')).toBe('fa-solid fa-dollar-sign');
        expect(gen.CategoryIcon('Schedule')).toBe('fa-solid fa-calendar-days');
        expect(gen.CategoryIcon('Status')).toBe('fa-solid fa-flag');
        expect(gen.CategoryIcon('System Metadata')).toBe('fa-solid fa-gear');
        expect(gen.CategoryIcon('Details')).toBe('fa-solid fa-align-left');
        expect(gen.CategoryIcon('Settings')).toBe('fa-solid fa-sliders');
        expect(gen.CategoryIcon('Delivery')).toBe('fa-solid fa-truck');
        expect(gen.CategoryIcon('User')).toBe('fa-solid fa-user');
        expect(gen.CategoryIcon('Other')).toBe('fa-solid fa-circle-info');
    });

    it('normalizes legacy fa fa-* and FA Pro prefixes to fa-solid fa-*', () => {
        assertValidFA6SolidIcon(gen.NormalizeIcon('fa fa-map-marker-alt'));
        expect(gen.NormalizeIcon('fa fa-map-marker-alt')).toBe('fa-solid fa-location-dot');
        expect(gen.NormalizeIcon('fa-light fa-cog')).toBe('fa-solid fa-gear');
        expect(gen.NormalizeIcon('fa-duotone fa-sliders-h')).toBe('fa-solid fa-sliders');
        expect(gen.NormalizeIcon('fa-thin fa-info-circle')).toBe('fa-solid fa-circle-info');
        expect(gen.NormalizeIcon('fa-solid fa-chart-line')).toBe('fa-solid fa-chart-line');
    });

    it('emits only fa-solid fa-* Icon attributes in generated field and organic-key sections', () => {
        vi.spyOn(Metadata.prototype, 'Entities', 'get').mockReturnValue([]);
        vi.spyOn(Metadata.prototype, 'EntityByID').mockReturnValue(undefined);
        const entity = new EntityInfo({
            ID: 'E-ICON-1',
            Name: 'Deals',
            BaseTable: 'Deal',
            BaseView: 'vwDeals',
            SchemaName: 'crm',
            Status: 'Active',
        });
        const fields = [
            new EntityFieldInfo({
                ID: 'F1',
                EntityID: 'E-ICON-1',
                Name: 'Name',
                DisplayName: 'Name',
                Type: 'nvarchar',
                Sequence: 1,
                IncludeInGeneratedForm: true,
                GeneratedFormSection: 'Details',
                Category: 'General Info',
                Status: 'Active',
            }),
            new EntityFieldInfo({
                ID: 'F2',
                EntityID: 'E-ICON-1',
                Name: 'Amount',
                DisplayName: 'Amount',
                Type: 'money',
                Sequence: 2,
                IncludeInGeneratedForm: true,
                GeneratedFormSection: 'Category',
                Category: 'Financials',
                Status: 'Active',
            }),
        ];
        Object.defineProperty(entity, 'Fields', { value: fields, configurable: true });
        Object.defineProperty(entity, 'FieldCategories', {
            value: {
                'General Info': { icon: 'fa fa-info-circle', description: 'General' },
                Financials: { icon: 'fa-light fa-dollar-sign', description: 'Money' },
            },
            configurable: true,
        });
        Object.defineProperty(entity, 'OrganicKeys', {
            value: [
                {
                    Name: 'EmailMatch',
                    RelatedEntities: [
                        {
                            RelatedEntityID: 'E-REL-NONE',
                            RelatedEntity: 'Activities',
                            DisplayName: 'Matching Activities',
                            DisplayLocation: 'After Field Tabs',
                        },
                    ],
                },
            ],
            configurable: true,
        });

        const sections = gen.AdditionalSections(entity);
        const organic = gen.OrganicTabs(entity);
        const allCode = [...sections, ...organic].map((s) => s.TabCode).join('\n');

        const iconMatches = Array.from(allCode.matchAll(/Icon="([^"]+)"/g)).map((m) => m[1]);
        expect(iconMatches.length).toBeGreaterThanOrEqual(2);
        for (const icon of iconMatches) {
            assertValidFA6SolidIcon(icon);
        }
        expect(allCode).toContain('Icon="fa-solid fa-link"');
        expect(allCode).not.toMatch(/Icon="(?:fa |fa-light |fa-duotone |fa-thin )/);
    });

    it('emits fa-solid fa-table fallback and normalizes custom/entity icons in generateRelatedEntityTabs', async () => {
        vi.spyOn(Metadata.prototype, 'Entities', 'get').mockReturnValue([]);
        vi.spyOn(Metadata.prototype, 'EntityByID').mockReturnValue(undefined);
        vi.spyOn(RelatedEntityDisplayComponentGeneratorBase, 'GetComponent').mockResolvedValue(new StubRelatedDisplayGenerator());
        const entity = new EntityInfo({
            ID: 'E-ICON-2',
            Name: 'Accounts',
            BaseTable: 'Account',
            BaseView: 'vwAccounts',
            SchemaName: 'crm',
            Status: 'Active',
        });
        const relDefault = new EntityRelationshipInfo({
            ID: 'R1',
            EntityID: 'E-ICON-2',
            RelatedEntityID: 'E-MISSING-1',
            RelatedEntity: 'Notes',
            RelatedEntityJoinField: 'AccountID',
            DisplayInForm: true,
            DisplayLocation: 'After Field Tabs',
            DisplayIconType: 'Default',
        });
        const relCustomLegacy = new EntityRelationshipInfo({
            ID: 'R2',
            EntityID: 'E-ICON-2',
            RelatedEntityID: 'E-MISSING-2',
            RelatedEntity: 'LegacyTasks',
            RelatedEntityJoinField: 'AccountID',
            DisplayInForm: true,
            DisplayLocation: 'After Field Tabs',
            DisplayIconType: 'Custom',
            DisplayIcon: 'fa-duotone fa-cog',
        });
        Object.defineProperty(entity, 'RelatedEntities', { value: [relDefault, relCustomLegacy], configurable: true });

        const tabs = await gen.RelatedTabs(entity);
        const allCode = tabs.map((t) => t.TabCode).join('\n');
        const iconMatches = Array.from(allCode.matchAll(/Icon="([^"]+)"/g)).map((m) => m[1]);
        expect(iconMatches).toEqual(['fa-solid fa-gear', 'fa-solid fa-table']);
        for (const icon of iconMatches) {
            assertValidFA6SolidIcon(icon);
        }
    });
});

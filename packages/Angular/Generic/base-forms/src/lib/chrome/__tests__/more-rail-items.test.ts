import { describe, it, expect } from 'vitest';
import { EntityInfo, EntityRelationshipInfo, type IMetadataProvider } from '@memberjunction/core';
import type { FormContributionRegistration } from '../../panel-slot/form-contribution';
import {
    BuildRelationshipBySectionKeyMap,
    ExtractDomainLabel,
    FormatMoreRailTooltip,
    HumanizeSectionKey,
    MORE_RAIL_FILTER_THRESHOLD,
    MORE_RAIL_GROUPING_THRESHOLD,
    MatchesMoreRailFilter,
    OrderMoreRailItems,
    OrganizeMoreRailItems,
    ResolveEntityDomain,
    ResolveMoreRailItem,
    type MoreRailItem,
} from '../more-rail-items';

function makeProvider(entities: EntityInfo[]): Pick<IMetadataProvider, 'EntityByID' | 'EntityByName'> {
    return {
        EntityByID: (id: string) => entities.find((e) => e.ID.toLowerCase() === id.toLowerCase()) as EntityInfo,
        EntityByName: (name: string) => entities.find((e) => e.Name.toLowerCase() === name.toLowerCase()) as EntityInfo,
    };
}

function makeItem(partial: Partial<MoreRailItem> & { Key: string; Title: string }): MoreRailItem {
    const isAlwaysMore = partial.IsAlwaysMore ?? false;
    const rowCount = partial.RowCount;
    const domain = partial.Domain ?? '';
    return {
        Key: partial.Key,
        Title: partial.Title,
        Icon: partial.Icon ?? 'fa-solid fa-table',
        SectionKeys: [partial.Key],
        IsMore: true,
        Domain: domain,
        Tooltip: partial.Tooltip ?? FormatMoreRailTooltip(partial.Title, domain),
        RowCount: rowCount,
        IsKnownEmpty: partial.IsKnownEmpty ?? (!isAlwaysMore && rowCount === 0),
        IsAlwaysMore: isAlwaysMore,
        ...(partial.RelatedEntityName ? { RelatedEntityName: partial.RelatedEntityName } : {}),
    };
}

describe('HumanizeSectionKey', () => {
    it('humanizes kebab-case, snake_case, camelCase, PascalCase, and acronyms', () => {
        expect(HumanizeSectionKey('deal-team')).toBe('Deal Team');
        expect(HumanizeSectionKey('activity_sync_exclusions')).toBe('Activity Sync Exclusions');
        expect(HumanizeSectionKey('fooBarBaz')).toBe('Foo Bar Baz');
        expect(HumanizeSectionKey('systemMetadata')).toBe('System Metadata');
        expect(HumanizeSectionKey('APIKeys')).toBe('API Keys');
        expect(HumanizeSectionKey('userID')).toBe('User ID');
        expect(HumanizeSectionKey('ai-agents')).toBe('AI Agents');
        expect(HumanizeSectionKey('XMLHttpRequest')).toBe('XML HTTP Request');
    });

    it('strips schema prefixes before humanizing', () => {
        expect(HumanizeSectionKey('MJ_BizApps_Tasks: Task Check Ins')).toBe('Task Check Ins');
    });

    it('handles repeated uppercase runs in linear time without backtracking', () => {
        const longUpper = 'A'.repeat(5000);
        expect(HumanizeSectionKey(longUpper)).toBe(longUpper);
        expect(HumanizeSectionKey(`${longUpper}a`)).toBe(`${'A'.repeat(4999)} Aa`);
    });
});

describe('ExtractDomainLabel & ResolveEntityDomain', () => {
    it('strips redundant MJ_BizApps_ and MJ_ prefixes and humanizes schemas', () => {
        expect(ExtractDomainLabel('MJ_BizApps_ContactCenter')).toBe('Contact Center');
        expect(ExtractDomainLabel('MJ_BizApps_Contact_Center')).toBe('Contact Center');
        expect(ExtractDomainLabel('MJ_BizApps_Marketplace')).toBe('Marketplace');
        expect(ExtractDomainLabel('MJ_BizApps_Tasks')).toBe('Tasks');
        expect(ExtractDomainLabel('MJ_BizApps_Sales')).toBe('Sales');
        expect(ExtractDomainLabel('MJ_BizApps_Common')).toBe('Common');
        expect(ExtractDomainLabel('__mj')).toBe('System');
        expect(ExtractDomainLabel('dbo')).toBe('');
        expect(ExtractDomainLabel('public')).toBe('');
    });

    it('prefers entity name prefix over generic SQL schema and falls back to schema', () => {
        expect(ResolveEntityDomain('MJ_BizApps_ContactCenter: Caller Credentials', 'dbo')).toBe('Contact Center');
        expect(ResolveEntityDomain('MJ: AI Agents', '__mj')).toBe('System');
        expect(ResolveEntityDomain('Order Headers', 'sales')).toBe('Sales');
        expect(ResolveEntityDomain('Order Headers', 'dbo')).toBe('');
    });
});

describe('FormatMoreRailTooltip', () => {
    it('combines domain and title without duplicating the domain', () => {
        expect(FormatMoreRailTooltip('Caller Credentials', 'Contact Center')).toBe('Contact Center · Caller Credentials');
        expect(FormatMoreRailTooltip('Tasks', 'Tasks')).toBe('Tasks');
        expect(FormatMoreRailTooltip('Tasks Overview', 'Tasks')).toBe('Tasks Overview');
        expect(FormatMoreRailTooltip('Activity Sync Exclusions', '')).toBe('Activity Sync Exclusions');
    });
});

describe('ResolveMoreRailItem', () => {
    const relatedId = '11111111-1111-1111-1111-111111111111';
    const relatedEntity = new EntityInfo({
        ID: relatedId,
        Name: 'MJ_BizApps_ContactCenter: Caller Credentials',
        DisplayName: 'MJ_BizApps_ContactCenter: Caller Credentials',
        SchemaName: 'MJ_BizApps_ContactCenter',
        Icon: 'fa-solid fa-phone-volume',
    });
    const rel = new EntityRelationshipInfo({
        ID: '22222222-2222-2222-2222-222222222222',
        RelatedEntityID: relatedId,
        RelatedEntity: 'MJ_BizApps_ContactCenter: Caller Credentials',
        RelatedEntityJoinField: 'PersonID',
        DisplayInForm: true,
        DisplayName: 'MJ_BizApps_ContactCenter: Caller Credentials (Custom)',
        DisplayIconType: 'Custom',
        DisplayIcon: 'fa-solid fa-key',
    });
    const provider = makeProvider([relatedEntity]);

    it('follows strict 5-tier display name priority', () => {
        const contribution: FormContributionRegistration = {
            Priority: 10,
            Title: 'Contribution Title',
            Icon: 'fa-solid fa-users',
            Metadata: { entity: 'MJ_BizApps_Common: People', slot: 'after-related', contributionKey: 'deal-team' },
        };

        // 1) L3 TitleOverride wins over everything
        expect(ResolveMoreRailItem({
            SectionKey: 'deal-team',
            TitleOverride: 'Admin Override',
            ProjectedPanel: { SectionKey: 'deal-team', SectionName: 'Projected Name' },
            DomPanel: { SectionKey: 'deal-team', SectionName: 'DOM Name', Variant: 'related-entity' },
            Contribution: contribution,
            Relationship: rel,
            Provider: provider,
        }).Title).toBe('Admin Override');

        // 2a) Projected panel SectionName wins when distinct from raw key
        expect(ResolveMoreRailItem({
            SectionKey: 'deal-team',
            ProjectedPanel: { SectionKey: 'deal-team', SectionName: 'Projected Name' },
            DomPanel: { SectionKey: 'deal-team', SectionName: 'DOM Name', Variant: 'related-entity' },
            Contribution: contribution,
        }).Title).toBe('Projected Name');

        // 2b) DOM panel SectionName wins for slot-mounted contributions (e.g. deal-team -> Deal team)
        const domResolved = ResolveMoreRailItem({
            SectionKey: 'deal-team',
            DomPanel: { SectionKey: 'deal-team', SectionName: 'Deal team', Icon: 'fa-solid fa-users', Variant: 'related-entity' },
            Contribution: contribution,
        });
        expect(domResolved.Title).toBe('Deal team');
        expect(domResolved.Icon).toBe('fa-solid fa-users');

        // 2c) Skips DOM SectionName when equal to raw SectionKey and falls back to Contribution Title
        expect(ResolveMoreRailItem({
            SectionKey: 'deal-team',
            DomPanel: { SectionKey: 'deal-team', SectionName: 'deal-team', Variant: 'related-entity' },
            Contribution: contribution,
        }).Title).toBe('Contribution Title');

        // 3) Matching EntityRelationshipInfo.DisplayName (with schema prefix stripped)
        expect(ResolveMoreRailItem({
            SectionKey: 'mJBizAppsContactCenterCallerCredentials',
            Relationship: rel,
            Provider: provider,
        }).Title).toBe('Caller Credentials (Custom)');

        // 4) Related EntityInfo.DisplayNameOrName when DisplayName is blank
        const relNoDisplay = new EntityRelationshipInfo({
            ID: '33333333-3333-3333-3333-333333333333',
            RelatedEntityID: relatedId,
            RelatedEntity: 'MJ_BizApps_ContactCenter: Caller Credentials',
            RelatedEntityJoinField: 'PersonID',
            DisplayInForm: true,
        });
        const fromEntity = ResolveMoreRailItem({
            SectionKey: 'mJBizAppsContactCenterCallerCredentials',
            Relationship: relNoDisplay,
            Provider: provider,
        });
        expect(fromEntity.Title).toBe('Caller Credentials');
        expect(fromEntity.Domain).toBe('Contact Center');
        expect(fromEntity.Tooltip).toBe('Contact Center · Caller Credentials');
        expect(fromEntity.Icon).toBe('fa-solid fa-phone-volume');

        // 5) Clean humanizer fallback when no metadata exists
        expect(ResolveMoreRailItem({ SectionKey: 'deal-team' }).Title).toBe('Deal Team');
        expect(ResolveMoreRailItem({ SectionKey: 'fooBarBaz' }).Title).toBe('Foo Bar Baz');
    });

    it('resolves icons cleanly and respects DisplayIconType None and System Metadata utility icon', () => {
        const relIconNone = new EntityRelationshipInfo({
            ID: '44444444-4444-4444-4444-444444444444',
            RelatedEntityID: relatedId,
            RelatedEntity: 'MJ_BizApps_ContactCenter: Caller Credentials',
            RelatedEntityJoinField: 'PersonID',
            DisplayInForm: true,
            DisplayIconType: 'None',
            DisplayIcon: 'fa-solid fa-ban',
        });
        const resolved = ResolveMoreRailItem({
            SectionKey: 'mJBizAppsContactCenterCallerCredentials',
            Relationship: relIconNone,
            Provider: provider,
        });
        expect(resolved.Icon).toBe('fa-solid fa-phone-volume');

        const sysMeta = ResolveMoreRailItem({
            SectionKey: 'systemMetadata',
            RowCount: 0,
        });
        expect(sysMeta.Title).toBe('System Metadata');
        expect(sysMeta.IsAlwaysMore).toBe(true);
        expect(sysMeta.IsKnownEmpty).toBe(false);
        expect(sysMeta.Domain).toBe('');
        expect(sysMeta.Icon).toBe('fa-solid fa-circle-info');
    });

    it('indexes both DisplayInForm and non-DisplayInForm relationships via BuildRelationshipBySectionKeyMap', () => {
        const parent = new EntityInfo({
            ID: '55555555-5555-5555-5555-555555555555',
            Name: 'MJ_BizApps_Common: People',
            RelatedEntities: [
                {
                    ID: '66666666-6666-6666-6666-666666666666',
                    RelatedEntityID: relatedId,
                    RelatedEntity: 'MJ_BizApps_ContactCenter: Caller Credentials',
                    RelatedEntityJoinField: 'PersonID',
                    DisplayInForm: true,
                },
            ],
        });
        const map = BuildRelationshipBySectionKeyMap(parent);
        expect(map.get('mJBizAppsContactCenterCallerCredentials')?.RelatedEntityID).toBe(relatedId);
    });
});

describe('OrderMoreRailItems & OrganizeMoreRailItems', () => {
    it('pins System Metadata at the bottom and puts populated items first (count desc, title asc)', () => {
        const items: MoreRailItem[] = [
            makeItem({ Key: 'systemMetadata', Title: 'System Metadata', IsAlwaysMore: true }),
            makeItem({ Key: 'zeta', Title: 'Zeta', RowCount: 0 }),
            makeItem({ Key: 'alpha', Title: 'Alpha', RowCount: 2 }),
            makeItem({ Key: 'beta', Title: 'Beta', RowCount: 5 }),
            makeItem({ Key: 'gamma', Title: 'Gamma', RowCount: 2 }),
        ];

        const ordered = OrderMoreRailItems(items, { HasCustomOrder: false });
        expect(ordered.map((i) => i.Key)).toEqual(['beta', 'alpha', 'gamma', 'zeta', 'systemMetadata']);

        const organized = OrganizeMoreRailItems({ Items: items, HasCustomOrder: false });
        expect(organized.ShowFilter).toBe(false);
        expect(organized.ShowEmptyToggle).toBe(false);
        expect(organized.Groups.map((g) => ({ Key: g.Key, Label: g.Label, Divider: g.HasDividerBefore, Keys: g.Items.map((i) => i.Key) }))).toEqual([
            { Key: 'flat', Label: null, Divider: false, Keys: ['beta', 'alpha', 'gamma', 'zeta'] },
            { Key: 'always-more', Label: null, Divider: true, Keys: ['systemMetadata'] },
        ]);
    });

    it('groups large More lists by domain with populated With Records band on top and Other before System Metadata', () => {
        expect(MORE_RAIL_GROUPING_THRESHOLD).toBe(6);
        expect(MORE_RAIL_FILTER_THRESHOLD).toBe(6);

        const items: MoreRailItem[] = [
            makeItem({ Key: 'systemMetadata', Title: 'System Metadata', IsAlwaysMore: true }),
            makeItem({ Key: 'activitySync', Title: 'Activity Sync Exclusions', Domain: '', RowCount: 0 }),
            makeItem({ Key: 'deal-team', Title: 'Deal team', Domain: 'Sales', RowCount: 3 }),
            makeItem({ Key: 'cc1', Title: 'Caller Credentials', Domain: 'Contact Center', RowCount: 0 }),
            makeItem({ Key: 'cc2', Title: 'Human Agents', Domain: 'Contact Center', RowCount: 0 }),
            makeItem({ Key: 'mp1', Title: 'Inquiries', Domain: 'Marketplace', RowCount: 1 }),
            makeItem({ Key: 'mp2', Title: 'Listing Watchers', Domain: 'Marketplace', RowCount: 0 }),
            makeItem({ Key: 't1', Title: 'Task Check Ins', Domain: 'Tasks', RowCount: 0 }),
        ];

        const organized = OrganizeMoreRailItems({ Items: items, HasCustomOrder: false });
        expect(organized.ShowFilter).toBe(true);
        expect(organized.ShowEmptyToggle).toBe(true);
        expect(organized.EmptyCount).toBe(5);
        expect(organized.Groups.map((g) => ({ Label: g.Label, Divider: g.HasDividerBefore, Titles: g.Items.map((i) => i.Title) }))).toEqual([
            { Label: 'With Records', Divider: false, Titles: ['Deal team', 'Inquiries'] },
            { Label: 'Contact Center', Divider: false, Titles: ['Caller Credentials', 'Human Agents'] },
            { Label: 'Marketplace', Divider: false, Titles: ['Listing Watchers'] },
            { Label: 'Tasks', Divider: false, Titles: ['Task Check Ins'] },
            { Label: 'Other', Divider: false, Titles: ['Activity Sync Exclusions'] },
            { Label: null, Divider: true, Titles: ['System Metadata'] },
        ]);
    });

    it('respects custom user order while still pinning System Metadata at the bottom', () => {
        const items: MoreRailItem[] = [
            makeItem({ Key: 'systemMetadata', Title: 'System Metadata', IsAlwaysMore: true }),
            makeItem({ Key: 'a', Title: 'Alpha', Domain: 'Tasks', RowCount: 0 }),
            makeItem({ Key: 'b', Title: 'Beta', Domain: 'Sales', RowCount: 4 }),
            makeItem({ Key: 'c', Title: 'Gamma', Domain: 'Marketplace', RowCount: 0 }),
        ];
        const organized = OrganizeMoreRailItems({
            Items: items,
            HasCustomOrder: true,
            CustomSectionOrder: ['c', 'a', 'b'],
        });
        expect(organized.Groups.map((g) => g.Items.map((i) => i.Key))).toEqual([
            ['c', 'a', 'b'],
            ['systemMetadata'],
        ]);
    });

    it('supports inline filter across title/domain/key/entity and HideEmpty preserving active item and System Metadata', () => {
        const items: MoreRailItem[] = [
            makeItem({ Key: 'systemMetadata', Title: 'System Metadata', IsAlwaysMore: true }),
            makeItem({ Key: 'deal-team', Title: 'Deal team', Domain: 'Sales', RowCount: 2 }),
            makeItem({ Key: 'cc1', Title: 'Caller Credentials', Domain: 'Contact Center', RowCount: 0, RelatedEntityName: 'MJ_BizApps_ContactCenter: Caller Credentials' }),
            makeItem({ Key: 'cc2', Title: 'Human Agents', Domain: 'Contact Center', RowCount: 0 }),
            makeItem({ Key: 'mp1', Title: 'Inquiries', Domain: 'Marketplace', RowCount: 0 }),
            makeItem({ Key: 'mp2', Title: 'Listing Watchers', Domain: 'Marketplace', RowCount: 0 }),
            makeItem({ Key: 't1', Title: 'Task Check Ins', Domain: 'Tasks', RowCount: 0 }),
        ];

        // HideEmpty hides 0-count items except active item ('cc1') and keeps populated + System Metadata
        const hidden = OrganizeMoreRailItems({
            Items: items,
            HasCustomOrder: false,
            HideEmpty: true,
            ActiveGroupKey: 'cc1',
        });
        expect(hidden.EmptyCount).toBe(4); // cc2, mp1, mp2, t1 (excludes active cc1)
        expect(hidden.Groups.flatMap((g) => g.Items.map((i) => i.Key))).toEqual(['deal-team', 'cc1', 'systemMetadata']);

        // Inline filter matches by domain
        const byDomain = OrganizeMoreRailItems({
            Items: items,
            HasCustomOrder: false,
            InlineFilter: 'contact center',
        });
        expect(byDomain.VisibleCount).toBe(2);
        expect(byDomain.Groups.flatMap((g) => g.Items.map((i) => i.Key))).toEqual(['cc1', 'cc2']);

        // Smart search-through-empty: non-empty filter surfaces matching 0-count items even when HideEmpty is true
        const searchThroughEmpty = OrganizeMoreRailItems({
            Items: items,
            HasCustomOrder: false,
            InlineFilter: 'listing watchers',
            HideEmpty: true,
        });
        expect(searchThroughEmpty.VisibleCount).toBe(1);
        expect(searchThroughEmpty.Groups.flatMap((g) => g.Items.map((i) => i.Key))).toEqual(['mp2']);

        // Inline filter with no matches
        const noMatch = OrganizeMoreRailItems({
            Items: items,
            HasCustomOrder: false,
            InlineFilter: 'nonexistent-xyz',
        });
        expect(noMatch.VisibleCount).toBe(0);
        expect(noMatch.HasNoFilterMatches).toBe(true);
    });

    it('never marks Variant === default field panels as IsKnownEmpty even when RowCount is 0', () => {
        const fieldPanel = ResolveMoreRailItem({
            SectionKey: 'notes',
            DomPanel: { SectionKey: 'notes', SectionName: 'Notes', Variant: 'default' },
            RowCount: 0,
        });
        expect(fieldPanel.IsKnownEmpty).toBe(false);
    });

    it('MatchesMoreRailFilter checks Title, Domain, Key, and RelatedEntityName', () => {
        const item = makeItem({
            Key: 'mJBizAppsContactCenterCallerCredentials',
            Title: 'Caller Credentials',
            Domain: 'Contact Center',
            RelatedEntityName: 'MJ_BizApps_ContactCenter: Caller Credentials',
        });
        expect(MatchesMoreRailFilter(item, 'caller')).toBe(true);
        expect(MatchesMoreRailFilter(item, 'contact center')).toBe(true);
        expect(MatchesMoreRailFilter(item, 'mjbizappscontactcenter')).toBe(true);
        expect(MatchesMoreRailFilter(item, 'marketplace')).toBe(false);
    });
});

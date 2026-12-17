import { describe, it, expect } from 'vitest';
import {
    DEFAULT_AUTO_LEFT_NAV_AT,
    EntityInfo,
    type FormRole,
} from '@memberjunction/core';
import {
    BuildDefaultChromeSpec,
    ResolveFormChrome,
    ResolveInitialChromeActiveGroupKey,
} from '../lib/chrome/resolve-form-chrome';
import { DETAILS_SECTION_KEY, MORE_SECTION_KEY, type FormChromeGroup } from '../lib/chrome/form-chrome';
import { SlotDisplayOrder } from '../lib/panel-slot/slot-order';
import { FORM_SLOT_CHAIN, FormSlotCoordinator } from '../lib/panel-slot/form-slot-coordinator.service';
import { ResolveFormContributionWinners, type FormContributionRegistration } from '../lib/panel-slot/form-contribution';

describe('Wave S4.1a — Form Chrome Layout Threshold, Header Slot, and Initial Active Group', () => {
    describe('Non-More group count for AutoLeftNavAt (default 2)', () => {
        it('keeps Details + More in accordion layout because non-More group count is 1', () => {
            expect(DEFAULT_AUTO_LEFT_NAV_AT).toBe(2);
            const roles = new Map<string, FormRole>([
                ['tasks', 'Detail'],
                ['notes', 'Detail'],
            ]);
            const spec = BuildDefaultChromeSpec(
                [
                    { SectionKey: 'identity', SectionName: 'Identity', Variant: 'default' },
                    { SectionKey: 'tasks', SectionName: 'Tasks', Variant: 'related-entity' },
                    { SectionKey: 'notes', SectionName: 'Notes', Variant: 'related-entity' },
                ],
                roles,
                null,
            );
            expect(spec.Groups.filter((g) => !g.IsMore)).toHaveLength(1);
            expect(spec.Groups.some((g) => g.Key === MORE_SECTION_KEY && g.IsMore)).toBe(true);
            expect(spec.Layout).toBe('accordion');
        });

        it('switches Overview + Details (2 non-More groups) to left-nav', () => {
            const spec = BuildDefaultChromeSpec(
                [
                    { SectionKey: 'overview', SectionName: 'Overview', Variant: 'default' },
                    { SectionKey: 'identity', SectionName: 'Identity', Variant: 'default' },
                ],
                new Map(),
                null,
                ['overview'],
            );
            expect(spec.Groups.filter((g) => !g.IsMore)).toHaveLength(2);
            expect(spec.Layout).toBe('left-nav');
        });

        it('switches Details + PrimaryRelated (2 non-More groups) to left-nav in ResolveFormChrome', () => {
            const relatedId = '11111111-1111-1111-1111-111111111111';
            const entity = new EntityInfo({
                ID: '00000000-0000-0000-0000-000000000001',
                Name: 'Accounts',
                SchemaName: 'crm',
                RelatedEntities: [
                    {
                        ID: '22222222-2222-2222-2222-222222222222',
                        RelatedEntity: 'Contacts',
                        RelatedEntityID: relatedId,
                        RelatedEntityJoinField: 'AccountID',
                        DisplayInForm: true,
                        Configuration: JSON.stringify({ UI: { inclusion: 'Primary' } }),
                    },
                ],
            });
            const result = ResolveFormChrome({
                Entity: entity,
                Panels: [
                    { SectionKey: 'identity', SectionName: 'Identity', Variant: 'default' },
                    { SectionKey: 'systemMetadata', SectionName: 'System Metadata', Variant: 'default' },
                ],
                RelatedSchemaByEntityId: new Map([[relatedId, 'crm']]),
            });
            expect(result.Spec.Groups.filter((g) => !g.IsMore)).toHaveLength(2);
            expect(result.Spec.Groups.some((g) => g.Key === MORE_SECTION_KEY && g.IsMore)).toBe(true);
            expect(result.Spec.Layout).toBe('left-nav');
        });

        it('keeps Details + unbaked Detail-only related entity + System Metadata in accordion in ResolveFormChrome', () => {
            const relatedId = '33333333-3333-3333-3333-333333333333';
            const entity = new EntityInfo({
                ID: '00000000-0000-0000-0000-000000000002',
                Name: 'SimpleItems',
                SchemaName: 'crm',
                RelatedEntities: [
                    {
                        ID: '44444444-4444-4444-4444-444444444444',
                        RelatedEntity: 'AuditLogs',
                        RelatedEntityID: relatedId,
                        RelatedEntityJoinField: 'ItemID',
                        DisplayInForm: true,
                        Configuration: JSON.stringify({ UI: { inclusion: 'More' } }),
                    },
                ],
            });
            const result = ResolveFormChrome({
                Entity: entity,
                Panels: [
                    { SectionKey: 'identity', SectionName: 'Identity', Variant: 'default' },
                    { SectionKey: 'systemMetadata', SectionName: 'System Metadata', Variant: 'default' },
                ],
                RelatedSchemaByEntityId: new Map([[relatedId, 'crm']]),
            });
            expect(result.Spec.Groups.filter((g) => !g.IsMore)).toHaveLength(1);
            expect(result.Spec.Groups.some((g) => g.IsMore)).toBe(true);
            expect(result.Spec.Layout).toBe('accordion');
        });
    });

    describe('First-class header slot', () => {
        it('assigns SLOT_BANDS priority -3_000_000 to header, placing it before top-area', () => {
            expect(SlotDisplayOrder('header')).toBe(-3_000_000);
            expect(SlotDisplayOrder('header')).toBeLessThan(SlotDisplayOrder('top-area'));
            expect(SlotDisplayOrder('header', 10)).toBe(-3_000_010);
        });

        it('registers header at the head of FORM_SLOT_CHAIN and resolves header without fallback', () => {
            expect(FORM_SLOT_CHAIN[0]).toBe('header');
            const coordinator = new FormSlotCoordinator();
            coordinator.RegisterSlot('header');
            coordinator.RegisterSlot('after-everything');
            expect(coordinator.ResolveSlot('header')).toBe('header');
            expect(coordinator.PresentSlots).toEqual(['header', 'after-everything']);
        });

        it('excludes slot: "header" registrations from left-nav RailItems even when presentation is panel', () => {
            const regs: FormContributionRegistration[] = [
                {
                    Priority: 10,
                    Metadata: {
                        entity: 'Deals',
                        slot: 'header',
                        contributionKey: 'dealHeaderBanner',
                        presentation: 'panel',
                    },
                    Title: 'Deal Header Banner',
                },
                {
                    Priority: 10,
                    Metadata: {
                        entity: 'Deals',
                        slot: 'before-fields',
                        contributionKey: 'overview',
                        inclusion: 'Primary',
                        presentation: 'panel',
                    },
                    Title: 'Overview',
                },
            ];
            const resolved = ResolveFormContributionWinners('Deals', regs);
            expect(resolved.Winners.some((w) => w.Metadata.contributionKey === 'dealHeaderBanner')).toBe(true);
            expect(resolved.RailItems.has('dealHeaderBanner')).toBe(false);
            expect(resolved.RailItems.has('overview')).toBe(true);
        });
    });

    describe('ResolveInitialChromeActiveGroupKey (Overview default + New-Record Details guard)', () => {
        const groupsWithLead: FormChromeGroup[] = [
            { Key: 'overview', Title: 'Overview', Icon: 'fa-solid fa-gauge', SectionKeys: ['overview'], IsMore: false, IsLead: true },
            { Key: DETAILS_SECTION_KEY, Title: 'Details', Icon: 'fa-solid fa-id-card', SectionKeys: ['identity'], IsMore: false },
            { Key: 'orders', Title: 'Orders', Icon: 'fa-solid fa-table', SectionKeys: ['orders'], IsMore: false },
            { Key: MORE_SECTION_KEY, Title: 'More', Icon: 'fa-solid fa-folder', SectionKeys: ['audit'], IsMore: true },
        ];

        it('opens saved records on the Lead group when no persisted preference exists', () => {
            const key = ResolveInitialChromeActiveGroupKey({
                Groups: groupsWithLead,
                MoreSectionKeys: ['audit'],
                IsSaved: true,
                PersistedActiveGroupKey: null,
            });
            expect(key).toBe('overview');
        });

        it('honors a valid persisted activeGroup on saved records', () => {
            const key = ResolveInitialChromeActiveGroupKey({
                Groups: groupsWithLead,
                MoreSectionKeys: ['audit'],
                IsSaved: true,
                PersistedActiveGroupKey: 'orders',
            });
            expect(key).toBe('orders');
        });

        it('honors explicit UnsavedLeadGroupKey first on unsaved records', () => {
            const key = ResolveInitialChromeActiveGroupKey({
                Groups: groupsWithLead,
                MoreSectionKeys: ['audit'],
                IsSaved: false,
                UnsavedLeadGroupKey: 'orders',
            });
            expect(key).toBe('orders');
        });

        it('opens unsaved records on DETAILS_SECTION_KEY when first group is Lead and Details exists', () => {
            const key = ResolveInitialChromeActiveGroupKey({
                Groups: groupsWithLead,
                MoreSectionKeys: ['audit'],
                IsSaved: false,
                UnsavedLeadGroupKey: null,
            });
            expect(key).toBe(DETAILS_SECTION_KEY);
        });

        it('falls back to first group on unsaved records when Lead is first but Details does not exist', () => {
            const withoutDetails = groupsWithLead.filter((g) => g.Key !== DETAILS_SECTION_KEY);
            const key = ResolveInitialChromeActiveGroupKey({
                Groups: withoutDetails,
                MoreSectionKeys: ['audit'],
                IsSaved: false,
                UnsavedLeadGroupKey: null,
            });
            expect(key).toBe('overview');
        });

        it('preserves user-selected active group across subsequent resolves', () => {
            const key = ResolveInitialChromeActiveGroupKey({
                Groups: groupsWithLead,
                MoreSectionKeys: ['audit'],
                IsSaved: false,
                CurrentActiveGroupKey: 'orders',
                UserSelectedActiveGroup: true,
            });
            expect(key).toBe('orders');
        });
    });
});

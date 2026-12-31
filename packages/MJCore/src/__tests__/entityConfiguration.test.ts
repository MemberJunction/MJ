import { describe, it, expect } from 'vitest';
import {
    ApplyFormChromeRules,
    ContributionInclusionFromRules,
    DEFAULT_AUTO_LEFT_NAV_AT,
    DEFAULT_PRIMARY_RELATED_BUDGET,
    ParseEntityConfiguration,
    ParseEntityRelationshipConfiguration,
    ReadRelationshipInclusion,
    ReadRelationshipJoinFields,
    ReadRelationshipSortKey,
    ReadRelationshipShowCount,
    ReadRelationshipWhenEmpty,
    ResolveContributionShowCount,
    ResolveContributionWhenEmpty,
    ResolveEntitySaveReturnMode,
    RELATED_ROLE_SCORE,
    ResolveFormLayout,
    ResolveRelatedFormRoles,
    ScoreRelatedFormRole,
    type FormWhenEmpty,
    type RelatedFormRoleCandidate,
} from '../generic/entityConfiguration';
import { EntityInfo } from '../generic/entityInfo';
import { UserInfo } from '../generic/securityInfo';

const COMMON = 'MJ_BizApps_Common';
const ORDERS = 'MJ_BizApps_Orders';

function candidate(partial: Partial<RelatedFormRoleCandidate> & Pick<RelatedFormRoleCandidate, 'ID' | 'RelatedEntity'>): RelatedFormRoleCandidate {
    return {
        RelatedEntityID: partial.ID,
        RelatedEntityJoinField: 'PersonID',
        RelatedEntitySchemaName: COMMON,
        DisplayInForm: true,
        DisplayLocation: 'After Field Tabs',
        Type: 'One to Many',
        Sequence: 10,
        ...partial,
    };
}

describe('ParseEntityConfiguration', () => {
    it('returns null for empty input', () => {
        expect(ParseEntityConfiguration(null)).toBeNull();
        expect(ParseEntityConfiguration('')).toBeNull();
        expect(ParseEntityConfiguration('   ')).toBeNull();
    });

    it('parses a form bag including DefaultWidthMode', () => {
        const parsed = ParseEntityConfiguration(JSON.stringify({
            UI: {
                Form: {
                    Layout: 'left-nav',
                    RelatedRolePolicy: 'smart',
                    PrimaryRelatedBudget: 4,
                    DefaultWidthMode: 'full-width',
                },
            },
        }));
        expect(parsed?.UI?.Form?.Layout).toBe('left-nav');
        expect(parsed?.UI?.Form?.PrimaryRelatedBudget).toBe(4);
        expect(parsed?.UI?.Form?.DefaultWidthMode).toBe('full-width');

        const centeredParsed = ParseEntityConfiguration(JSON.stringify({
            UI: { Form: { DefaultWidthMode: 'centered' } },
        }));
        expect(centeredParsed?.UI?.Form?.DefaultWidthMode).toBe('centered');

        const omittedParsed = ParseEntityConfiguration(JSON.stringify({ UI: { Form: {} } }));
        expect(omittedParsed?.UI?.Form?.DefaultWidthMode).toBeUndefined();
    });
});

describe('ParseEntityRelationshipConfiguration', () => {
    it('reads FormRole', () => {
        const parsed = ParseEntityRelationshipConfiguration(JSON.stringify({ UI: { FormRole: 'Detail' } }));
        expect(parsed?.UI?.FormRole).toBe('Detail');
    });

    it('reads inclusion and join.fields', () => {
        const parsed = ParseEntityRelationshipConfiguration(JSON.stringify({
            UI: { inclusion: 'Primary', join: { mode: 'any', fields: ['BillToPersonID', 'ShipToPersonID'] } },
        }));
        expect(parsed?.UI?.inclusion).toBe('Primary');
        expect(parsed?.UI?.join?.fields).toEqual(['BillToPersonID', 'ShipToPersonID']);
    });

    // EntityRelationshipInfo.Configuration parses lazily and hands back an object, so the
    // already-parsed form reaches these helpers as often as the raw string does. Passing one
    // through must be an identity, not a re-parse — otherwise every caller reading
    // RelatedFormRoleCandidate.Configuration silently degrades to null.
    it('passes an already-parsed configuration through unchanged', () => {
        const config = { UI: { inclusion: 'Primary' as const, sortKey: 42 } };
        const parsed = ParseEntityRelationshipConfiguration(config);
        expect(parsed).toBe(config);
    });

    it('returns null for nullish input in either form', () => {
        expect(ParseEntityRelationshipConfiguration(null)).toBeNull();
        expect(ParseEntityRelationshipConfiguration(undefined)).toBeNull();
        expect(ParseEntityRelationshipConfiguration('')).toBeNull();
        expect(ParseEntityRelationshipConfiguration('   ')).toBeNull();
    });
});

describe('ReadRelationshipInclusion / ReadRelationshipJoinFields', () => {
    it('prefers inclusion over FormRole', () => {
        expect(ReadRelationshipInclusion(JSON.stringify({
            UI: { inclusion: 'None', FormRole: 'Primary' },
        }))).toBe('None');
    });

    it('maps FormRole Detail to More', () => {
        expect(ReadRelationshipInclusion(JSON.stringify({ UI: { FormRole: 'Detail' } }))).toBe('More');
        expect(ReadRelationshipInclusion(JSON.stringify({ UI: { FormRole: 'Primary' } }))).toBe('Primary');
    });

    it('reads sortKey from the UI bag', () => {
        expect(ReadRelationshipSortKey(JSON.stringify({ UI: { sortKey: 90 } }))).toBe(90);
        expect(ReadRelationshipSortKey(JSON.stringify({ UI: { inclusion: 'Primary' } }))).toBeNull();
        expect(ReadRelationshipSortKey(null)).toBeNull();
    });

    // The parsed form is what RelatedFormRoleCandidate.Configuration actually carries once it
    // has been populated from EntityRelationshipInfo — both shapes must read identically.
    it('reads the same values from a parsed bag as from its JSON string', () => {
        const config = {
            UI: { inclusion: 'Primary' as const, sortKey: 90, join: { fields: ['BillToPersonID'] } },
        };
        expect(ReadRelationshipInclusion(config)).toBe(ReadRelationshipInclusion(JSON.stringify(config)));
        expect(ReadRelationshipSortKey(config)).toBe(ReadRelationshipSortKey(JSON.stringify(config)));
        expect(ReadRelationshipJoinFields(config)).toEqual(ReadRelationshipJoinFields(JSON.stringify(config)));
        expect(ReadRelationshipInclusion(config)).toBe('Primary');
        expect(ReadRelationshipSortKey(config)).toBe(90);
        expect(ReadRelationshipJoinFields(config)).toEqual(['BillToPersonID']);
    });

    it('returns null when the bag is Auto', () => {
        expect(ReadRelationshipInclusion(null)).toBeNull();
        expect(ReadRelationshipInclusion('{}')).toBeNull();
    });

    it('reads cleaned join fields', () => {
        expect(ReadRelationshipJoinFields(JSON.stringify({
            UI: { join: { mode: 'any', fields: [' BillToPersonID ', '', 'ShipToPersonID'] } },
        }))).toEqual(['BillToPersonID', 'ShipToPersonID']);
        expect(ReadRelationshipJoinFields(null)).toBeNull();
    });
});

describe('ResolveFormLayout', () => {
    it('honors an explicit accordion or left-nav', () => {
        expect(ResolveFormLayout({ Layout: 'accordion' }, 40)).toBe('accordion');
        expect(ResolveFormLayout({ Layout: 'left-nav' }, 2)).toBe('left-nav');
    });

    it('auto switches at the threshold (default 2)', () => {
        expect(DEFAULT_AUTO_LEFT_NAV_AT).toBe(2);
        expect(ResolveFormLayout(null, 1)).toBe('accordion');
        expect(ResolveFormLayout(null, DEFAULT_AUTO_LEFT_NAV_AT - 1)).toBe('accordion');
        expect(ResolveFormLayout(undefined, 2)).toBe('left-nav');
        expect(ResolveFormLayout(undefined, DEFAULT_AUTO_LEFT_NAV_AT)).toBe('left-nav');
        expect(ResolveFormLayout({ AutoLeftNavAt: 3 }, 3)).toBe('left-nav');
        expect(ResolveFormLayout({ Layout: 'auto', AutoLeftNavAt: 3 }, 2)).toBe('accordion');
    });
});

describe('ScoreRelatedFormRole', () => {
    it('rewards same-schema 1:N children', () => {
        const score = ScoreRelatedFormRole(candidate({
            ID: '1',
            RelatedEntity: 'MJ_BizApps_Common: Contact Methods',
            Sequence: 1,
        }), COMMON);
        expect(score).toBeGreaterThanOrEqual(
            RELATED_ROLE_SCORE.SameSchema + RELATED_ROLE_SCORE.OneToMany,
        );
    });

    it('rewards declared collections and custom display components', () => {
        const score = ScoreRelatedFormRole(candidate({
            ID: '2',
            RelatedEntity: 'MJ_BizApps_Orders: Order Lines',
            RelatedEntitySchemaName: ORDERS,
            RelatedRecordCollection: '{"Name":"Lines"}',
            DisplayComponentID: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        }), ORDERS);
        expect(score).toBeGreaterThanOrEqual(
            RELATED_ROLE_SCORE.RelatedRecordCollection + RELATED_ROLE_SCORE.CustomDisplayComponent + RELATED_ROLE_SCORE.SameSchema,
        );
    });

    it('penalizes platform plumbing hanging off a business entity', () => {
        const business = ScoreRelatedFormRole(candidate({
            ID: '3',
            RelatedEntity: 'MJ_BizApps_Common: Contact Methods',
        }), COMMON);
        const platform = ScoreRelatedFormRole(candidate({
            ID: '4',
            RelatedEntity: 'MJ: Record Changes',
            RelatedEntitySchemaName: '__mj',
        }), COMMON);
        expect(platform).toBeLessThan(business);
        expect(business - platform).toBeGreaterThanOrEqual(
            RELATED_ROLE_SCORE.SameSchema - RELATED_ROLE_SCORE.PlatformSchema,
        );
    });

    it('does not penalize __mj children of an __mj parent', () => {
        const score = ScoreRelatedFormRole(candidate({
            ID: '5',
            RelatedEntity: 'MJ: Entity Fields',
            RelatedEntitySchemaName: '__mj',
        }), '__mj');
        expect(score).toBeGreaterThan(0);
    });

    it('boosts a hub entity with many inbound relationships over a satellite', () => {
        const orders = ScoreRelatedFormRole(candidate({
            ID: 'hub',
            RelatedEntity: 'MJ_BizApps_Orders: Order Headers',
            RelatedEntitySchemaName: ORDERS,
            InboundRelationshipCount: 22,
        }), COMMON);
        const activities = ScoreRelatedFormRole(candidate({
            ID: 'sat',
            RelatedEntity: 'MJ_BizApps_Tasks: Task Activities',
            RelatedEntitySchemaName: 'MJ_BizApps_Tasks',
            InboundRelationshipCount: 2,
        }), COMMON);
        expect(orders).toBeGreaterThan(activities);
    });

    it('penalizes CreatedBy join fields and activity/log satellites', () => {
        const created = ScoreRelatedFormRole(candidate({
            ID: 'cb',
            RelatedEntity: 'MJ_BizApps_Tasks: Tasks',
            RelatedEntityJoinField: 'CreatedByPersonID',
            RelatedEntitySchemaName: 'MJ_BizApps_Tasks',
        }), COMMON);
        const billed = ScoreRelatedFormRole(candidate({
            ID: 'bt',
            RelatedEntity: 'MJ_BizApps_Orders: Order Headers',
            RelatedEntityJoinField: 'BillToPersonID',
            RelatedEntitySchemaName: ORDERS,
            InboundRelationshipCount: 16,
        }), COMMON);
        expect(billed).toBeGreaterThan(created);
    });

    it('treats a JoinView as not 1:N', () => {
        const one = ScoreRelatedFormRole(candidate({
            ID: '6',
            RelatedEntity: 'One',
            JoinView: null,
        }), COMMON);
        const many = ScoreRelatedFormRole(candidate({
            ID: '7',
            RelatedEntity: 'Many',
            JoinView: 'vwPersonTags',
        }), COMMON);
        expect(one - many).toBe(RELATED_ROLE_SCORE.OneToMany);
    });
});

describe('ResolveRelatedFormRoles', () => {
    const contacts = candidate({ ID: 'c', RelatedEntity: 'MJ_BizApps_Common: Contact Methods', Sequence: 1 });
    const addresses = candidate({ ID: 'a', RelatedEntity: 'MJ_BizApps_Common: Addresses', Sequence: 2 });
    const relationships = candidate({ ID: 'r', RelatedEntity: 'MJ_BizApps_Common: Relationships', Sequence: 3 });
    const hierarchy = candidate({ ID: 'h', RelatedEntity: 'MJ_BizApps_Common: Organization Hierarchy', Sequence: 4 });
    const orders = candidate({
        ID: 'o',
        RelatedEntity: 'MJ_BizApps_Orders: Order Headers',
        RelatedEntitySchemaName: ORDERS,
        RelatedEntityJoinField: 'BillToPersonID',
        Sequence: 10,
    });
    const tasks = candidate({
        ID: 't',
        RelatedEntity: 'MJ_BizApps_Tasks: Tasks',
        RelatedEntitySchemaName: 'MJ_BizApps_Tasks',
        Sequence: 20,
    });
    const issues = candidate({
        ID: 'i',
        RelatedEntity: 'MJ_BizApps_Issues: Issues',
        RelatedEntitySchemaName: 'MJ_BizApps_Issues',
        Sequence: 30,
    });
    const recordChanges = candidate({
        ID: 'rc',
        RelatedEntity: 'MJ: Record Changes',
        RelatedEntitySchemaName: '__mj',
        Sequence: 90,
    });

    it('keeps every related Primary when the set is at or under the budget', () => {
        const result = ResolveRelatedFormRoles(COMMON, null, [contacts, addresses, orders]);
        expect(result.Policy).toBe('smart');
        expect(result.Budget).toBe(DEFAULT_PRIMARY_RELATED_BUDGET);
        expect(result.Assignments.every((a) => a.Role === 'Primary')).toBe(true);
        expect(result.Assignments.every((a) => a.Reason === 'under-budget')).toBe(true);
    });

    it('does not dump everything into More when the set exceeds the budget', () => {
        const result = ResolveRelatedFormRoles(
            COMMON,
            { PrimaryRelatedBudget: 4 },
            [contacts, addresses, relationships, hierarchy, orders, tasks, issues, recordChanges],
        );
        const primary = result.Assignments.filter((a) => a.Role === 'Primary');
        const detail = result.Assignments.filter((a) => a.Role === 'Detail');
        expect(primary.length).toBe(4);
        expect(detail.length).toBe(4);
        expect(primary.map((a) => a.RelatedEntity)).toEqual(expect.arrayContaining([
            contacts.RelatedEntity,
            addresses.RelatedEntity,
            relationships.RelatedEntity,
            hierarchy.RelatedEntity,
        ]));
        expect(detail.map((a) => a.RelatedEntity)).toEqual(expect.arrayContaining([
            orders.RelatedEntity,
            tasks.RelatedEntity,
            issues.RelatedEntity,
            recordChanges.RelatedEntity,
        ]));
    });

    it('lets an explicit Primary punch through the budget', () => {
        const billed = {
            ...orders,
            Configuration: JSON.stringify({ UI: { FormRole: 'Primary' } }),
        };
        const result = ResolveRelatedFormRoles(
            COMMON,
            { PrimaryRelatedBudget: 3 },
            [contacts, addresses, relationships, billed, tasks, issues],
        );
        const billedAssignment = result.Assignments.find((a) => a.RelationshipID === billed.ID);
        expect(billedAssignment?.Role).toBe('Primary');
        expect(billedAssignment?.Reason).toBe('explicit-primary');
        expect(result.Assignments.filter((a) => a.Role === 'Primary').length).toBe(4);
    });

    it('lets an explicit Detail fold even when under budget', () => {
        const folded = {
            ...orders,
            Configuration: JSON.stringify({ UI: { FormRole: 'Detail' } }),
        };
        const result = ResolveRelatedFormRoles(COMMON, null, [contacts, folded]);
        expect(result.Assignments.find((a) => a.RelationshipID === folded.ID)?.Role).toBe('Detail');
        expect(result.Assignments.find((a) => a.RelationshipID === contacts.ID)?.Role).toBe('Primary');
    });

    it('keep-all-primary restores today', () => {
        const result = ResolveRelatedFormRoles(
            COMMON,
            { RelatedRolePolicy: 'keep-all-primary', PrimaryRelatedBudget: 1 },
            [contacts, orders, tasks, issues, recordChanges],
        );
        expect(result.Assignments.every((a) => a.Role === 'Primary')).toBe(true);
        expect(result.Assignments.every((a) => a.Reason === 'keep-all-primary')).toBe(true);
    });

    it('skips relationships that are not DisplayInForm', () => {
        const hidden = candidate({ ID: 'x', RelatedEntity: 'Hidden', DisplayInForm: false });
        const result = ResolveRelatedFormRoles(COMMON, null, [contacts, hidden]);
        expect(result.Assignments.map((a) => a.RelationshipID)).toEqual(['c']);
    });

    it('drops inclusion None before the Auto pool and does not consume budget', () => {
        const comments = candidate({
            ID: 'tc',
            RelatedEntity: 'MJ_BizApps_Tasks: Task Comments',
            RelatedEntitySchemaName: 'MJ_BizApps_Tasks',
            Configuration: JSON.stringify({ UI: { inclusion: 'None' } }),
        });
        const result = ResolveRelatedFormRoles(COMMON, { PrimaryRelatedBudget: 2 }, [contacts, addresses, comments]);
        const dropped = result.Assignments.find((a) => a.RelationshipID === 'tc');
        expect(dropped?.Inclusion).toBe('None');
        expect(dropped?.Role).toBe('Detail');
        expect(dropped?.Reason).toBe('explicit-none');
        expect(result.Assignments.filter((a) => a.Reason === 'under-budget')).toHaveLength(2);
    });

    it('maps inclusion More to Detail and keeps JoinFields on the assignment', () => {
        const billed = {
            ...orders,
            Configuration: JSON.stringify({
                UI: {
                    inclusion: 'More',
                    join: { mode: 'any', fields: ['BillToPersonID', 'ShipToPersonID'] },
                },
            }),
        };
        const result = ResolveRelatedFormRoles(COMMON, null, [contacts, billed]);
        const billedAssignment = result.Assignments.find((a) => a.RelationshipID === billed.ID);
        expect(billedAssignment?.Inclusion).toBe('More');
        expect(billedAssignment?.Role).toBe('Detail');
        expect(billedAssignment?.ExplicitInclusion).toBe('More');
        expect(billedAssignment?.JoinFields).toEqual(['BillToPersonID', 'ShipToPersonID']);
    });

    it('does not offer sibling FKs when one relationship owns join.fields', () => {
        const billed = candidate({
            ID: 'bill',
            RelatedEntity: 'MJ_BizApps_Orders: Order Headers',
            RelatedEntityID: 'orders-entity',
            RelatedEntitySchemaName: ORDERS,
            RelatedEntityJoinField: 'BillToPersonID',
            Configuration: JSON.stringify({
                UI: {
                    inclusion: 'Primary',
                    join: { mode: 'any', fields: ['BillToPersonID', 'ShipToPersonID'] },
                },
            }),
        });
        const sold = candidate({
            ID: 'sold',
            RelatedEntity: 'MJ_BizApps_Orders: Order Headers',
            RelatedEntityID: 'orders-entity',
            RelatedEntitySchemaName: ORDERS,
            RelatedEntityJoinField: 'SoldToPersonID',
        });
        const result = ResolveRelatedFormRoles(COMMON, null, [contacts, billed, sold]);
        expect(result.Assignments.find((a) => a.RelationshipID === 'sold')?.Inclusion).toBe('None');
        expect(result.Assignments.find((a) => a.RelationshipID === 'sold')?.Reason).toBe('join-sibling-none');
        expect(result.Assignments.find((a) => a.RelationshipID === 'bill')?.Inclusion).toBe('Primary');
    });

    it('keeps None out of keep-all-primary', () => {
        const folded = {
            ...orders,
            Configuration: JSON.stringify({ UI: { inclusion: 'None' } }),
        };
        const result = ResolveRelatedFormRoles(
            COMMON,
            { RelatedRolePolicy: 'keep-all-primary' },
            [contacts, folded],
        );
        expect(result.Assignments.find((a) => a.RelationshipID === folded.ID)?.Inclusion).toBe('None');
        expect(result.Assignments.find((a) => a.RelationshipID === contacts.ID)?.Reason).toBe('keep-all-primary');
    });
});

describe('ApplyFormChromeRules', () => {
    const parentId = 'parent-people';
    const contacts = candidate({ ID: 'c', RelatedEntity: 'Contact Methods', RelatedEntityID: 'cm' });
    const orders = candidate({
        ID: 'o',
        RelatedEntity: 'Order Headers',
        RelatedEntityID: 'oh',
        RelatedEntitySchemaName: ORDERS,
    });

    it('pins a related entity to None and can attach JoinFields', () => {
        const resolved = ResolveRelatedFormRoles(COMMON, null, [contacts, orders]);
        const next = ApplyFormChromeRules(parentId, resolved.Assignments, [{
            EntityID: parentId,
            TargetKind: 'Relationship',
            RelatedEntityID: 'oh',
            Inclusion: 'None',
            JoinFields: ['BillToPersonID', 'ShipToPersonID'],
            Sequence: 1,
        }]);
        const order = next.find((a) => a.RelationshipID === 'o');
        expect(order?.Inclusion).toBe('None');
        expect(order?.Reason).toBe('install-none');
        expect(order?.JoinFields).toEqual(['BillToPersonID', 'ShipToPersonID']);
        expect(next.find((a) => a.RelationshipID === 'c')?.Inclusion).toBe('Primary');
    });

    it('last Sequence wins on the same related entity', () => {
        const resolved = ResolveRelatedFormRoles(COMMON, null, [orders]);
        const next = ApplyFormChromeRules(parentId, resolved.Assignments, [
            { EntityID: parentId, TargetKind: 'Relationship', RelatedEntityID: 'oh', Inclusion: 'None', Sequence: 1 },
            { EntityID: parentId, TargetKind: 'Relationship', RelatedEntityID: 'oh', Inclusion: 'Primary', Sequence: 2 },
        ]);
        expect(next[0]?.Inclusion).toBe('Primary');
        expect(next[0]?.Reason).toBe('install-primary');
    });

    it('reads a contribution pin by key', () => {
        expect(ContributionInclusionFromRules(parentId, 'addresses', [{
            EntityID: parentId,
            TargetKind: 'Contribution',
            ContributionKey: 'addresses',
            Inclusion: 'None',
        }])).toBe('None');
        expect(ContributionInclusionFromRules(parentId, 'addresses', [])).toBeNull();
    });
});

describe('ReadRelationshipWhenEmpty / ReadRelationshipShowCount', () => {
    it('defaults to show + counts on', () => {
        expect(ReadRelationshipWhenEmpty(null, null)).toBe('show');
        expect(ReadRelationshipShowCount(null, null)).toBe(true);
    });
    it('relationship (L1) wins over the parent entity default (L2)', () => {
        const entity = JSON.stringify({ UI: { Form: { RelatedWhenEmpty: 'hide', ShowRelatedCounts: false } } });
        expect(ReadRelationshipWhenEmpty(JSON.stringify({ UI: { whenEmpty: 'more' } }), entity)).toBe('more');
        expect(ReadRelationshipShowCount({ UI: { showCount: true } }, entity)).toBe(true);
    });
    it('falls back to the parent entity default when the relationship is silent', () => {
        const entity = { UI: { Form: { RelatedWhenEmpty: 'hide' as const, ShowRelatedCounts: false } } };
        expect(ReadRelationshipWhenEmpty({ UI: { inclusion: 'Primary' } }, entity)).toBe('hide');
        expect(ReadRelationshipShowCount({ UI: {} }, entity)).toBe(false);
    });
    it('ignores invalid values', () => {
        expect(ReadRelationshipWhenEmpty('{"UI":{"whenEmpty":"sometimes"}}', '{bad json')).toBe('show');
    });
    it('treats an invalid relationship value as unset, so the parent default applies', () => {
        const entity = { UI: { Form: { RelatedWhenEmpty: 'hide' as const, ShowRelatedCounts: false } } };
        expect(ReadRelationshipWhenEmpty('{"UI":{"whenEmpty":"sometimes"}}', entity)).toBe('hide');
        expect(ReadRelationshipShowCount('{"UI":{"showCount":"yes"}}', entity)).toBe(false);
    });
});

/**
 * A related grid and a contribution share one fallback chain. The relationship readers
 * answer exactly what the contribution resolvers answer for the relationship's own value.
 */
describe('relationship readers and contribution resolvers agree', () => {
    const parents: Array<string | null> = [
        null,
        '{bad json',
        JSON.stringify({ UI: { Form: {} } }),
        JSON.stringify({ UI: { Form: { RelatedWhenEmpty: 'more', ShowRelatedCounts: false } } }),
        JSON.stringify({ UI: { Form: { RelatedWhenEmpty: 'hide', ShowRelatedCounts: true } } }),
        JSON.stringify({ UI: { Form: { RelatedWhenEmpty: 'never', ShowRelatedCounts: 'no' } } }),
    ];
    const ownWhenEmpty: Array<string | undefined> = [undefined, 'show', 'hide', 'more', 'sometimes'];
    const ownShowCount: Array<boolean | string | undefined> = [undefined, true, false, 'yes'];

    it('give the same empty behaviour for every own value and parent default', () => {
        for (const parent of parents) {
            for (const own of ownWhenEmpty) {
                const relationship = JSON.stringify({ UI: { whenEmpty: own } });
                expect(ReadRelationshipWhenEmpty(relationship, parent))
                    .toBe(ResolveContributionWhenEmpty(own as FormWhenEmpty | undefined, parent));
            }
        }
    });

    it('give the same count flag for every own value and parent default', () => {
        for (const parent of parents) {
            for (const own of ownShowCount) {
                const relationship = JSON.stringify({ UI: { showCount: own } });
                expect(ReadRelationshipShowCount(relationship, parent))
                    .toBe(ResolveContributionShowCount(own as boolean | undefined, parent));
            }
        }
    });
});

describe('ResolveContributionWhenEmpty / ResolveContributionShowCount', () => {
    const entity = { UI: { Form: { RelatedWhenEmpty: 'more' as const, ShowRelatedCounts: false } } };
    it('registration value wins', () => {
        expect(ResolveContributionWhenEmpty('hide', entity)).toBe('hide');
        expect(ResolveContributionShowCount(true, entity)).toBe(true);
    });
    it('falls back to the entity default, then the built-in default', () => {
        expect(ResolveContributionWhenEmpty(undefined, entity)).toBe('more');
        expect(ResolveContributionShowCount(undefined, entity)).toBe(false);
        expect(ResolveContributionWhenEmpty(undefined, null)).toBe('show');
        expect(ResolveContributionShowCount(undefined, null)).toBe(true);
    });
});

describe('ResolveEntitySaveReturnMode & EntityInfo.SaveReturnMode / DatestampReturnFields', () => {
    it('defaults to full when Configuration is null, empty, or omits SaveReturnMode', () => {
        expect(ResolveEntitySaveReturnMode(null)).toBe('full');
        expect(ResolveEntitySaveReturnMode(undefined)).toBe('full');
        expect(ResolveEntitySaveReturnMode('')).toBe('full');
        expect(ResolveEntitySaveReturnMode({})).toBe('full');
        expect(ResolveEntitySaveReturnMode('{"SaveReturnMode":"full"}')).toBe('full');
        expect(ResolveEntitySaveReturnMode('{"SaveReturnMode":"invalid"}')).toBe('full');
    });

    it('resolves datestamps_only from both JSON string and parsed object', () => {
        expect(ResolveEntitySaveReturnMode('{"SaveReturnMode":"datestamps_only"}')).toBe('datestamps_only');
        expect(ResolveEntitySaveReturnMode({ SaveReturnMode: 'datestamps_only' })).toBe('datestamps_only');
    });

    it('exposes SaveReturnMode and DatestampReturnFields on EntityInfo', () => {
        const defaultEntity = new EntityInfo({
            ID: 'e-default',
            Name: 'Default Entity',
            SchemaName: '__mj',
            BaseTable: 'DefaultEntity',
            BaseView: 'vwDefaultEntities',
            EntityFields: [
                { ID: 'f1', EntityID: 'e-default', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, IsVirtual: false },
                { ID: 'f2', EntityID: 'e-default', Name: 'Name', Type: 'nvarchar', IsPrimaryKey: false, IsVirtual: false },
                { ID: 'f3', EntityID: 'e-default', Name: '__mj_CreatedAt', Type: 'datetimeoffset', IsPrimaryKey: false, IsVirtual: false },
                { ID: 'f4', EntityID: 'e-default', Name: '__mj_UpdatedAt', Type: 'datetimeoffset', IsPrimaryKey: false, IsVirtual: false },
                { ID: 'f5', EntityID: 'e-default', Name: 'VirtualLabel', Type: 'nvarchar', IsPrimaryKey: false, IsVirtual: true },
            ],
        });
        expect(defaultEntity.SaveReturnMode).toBe('full');
        expect(defaultEntity.DatestampReturnFields.map((f) => f.Name)).toEqual(['ID', '__mj_CreatedAt', '__mj_UpdatedAt']);

        const datestampsEntity = new EntityInfo({
            ID: 'e-ds',
            Name: 'Datestamps Entity',
            SchemaName: '__mj',
            BaseTable: 'DatestampsEntity',
            BaseView: 'vwDatestampsEntities',
            Configuration: JSON.stringify({ SaveReturnMode: 'datestamps_only' }),
            EntityFields: [
                { ID: 'f1', EntityID: 'e-ds', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, IsVirtual: false },
                { ID: 'f2', EntityID: 'e-ds', Name: 'Payload', Type: 'nvarchar', IsPrimaryKey: false, IsVirtual: false },
                { ID: 'f3', EntityID: 'e-ds', Name: '__mj_CreatedAt', Type: 'datetimeoffset', IsPrimaryKey: false, IsVirtual: false },
                { ID: 'f4', EntityID: 'e-ds', Name: '__mj_UpdatedAt', Type: 'datetimeoffset', IsPrimaryKey: false, IsVirtual: false },
            ],
        });
        expect(datestampsEntity.SaveReturnMode).toBe('datestamps_only');
        expect(datestampsEntity.DatestampReturnFields.map((f) => f.Name)).toEqual(['ID', '__mj_CreatedAt', '__mj_UpdatedAt']);
    });
});

describe('EntityInfo.CommentsConfig / AllowRecordComments / CanUserComment', () => {
    const readerUser = new UserInfo(null, {
        ID: 'u-reader',
        Name: 'Reader User',
        UserRoles: [{ UserID: 'u-reader', RoleID: 'r-reader', Role: 'Reader' }],
    });
    const editorUser = new UserInfo(null, {
        ID: 'u-editor',
        Name: 'Editor User',
        UserRoles: [{ UserID: 'u-editor', RoleID: 'r-editor', Role: 'Editor' }],
    });

    it('defaults AllowRecordComments to true and RequiredPermission to Read when Comments config is absent', () => {
        const entity = new EntityInfo({
            ID: 'e-comments-default',
            Name: 'Commentable Entity',
            SchemaName: '__mj',
            BaseTable: 'CommentableEntity',
            BaseView: 'vwCommentableEntities',
            EntityPermissions: [
                { ID: 'p1', EntityID: 'e-comments-default', RoleID: 'r-reader', CanRead: true, CanUpdate: false, CanCreate: false, CanDelete: false },
                { ID: 'p2', EntityID: 'e-comments-default', RoleID: 'r-editor', CanRead: true, CanUpdate: true, CanCreate: true, CanDelete: false },
            ],
        });

        expect(entity.CommentsConfig).toBeNull();
        expect(entity.AllowRecordComments).toBe(true);
        expect(entity.CanUserComment(readerUser)).toBe(true);
        expect(entity.CanUserComment(editorUser)).toBe(true);
    });

    it('disables commenting when Comments.Enabled is false', () => {
        const entity = new EntityInfo({
            ID: 'e-comments-off',
            Name: 'No Comments Entity',
            SchemaName: '__mj',
            BaseTable: 'NoCommentsEntity',
            BaseView: 'vwNoCommentsEntities',
            Configuration: JSON.stringify({ Comments: { Enabled: false } }),
            EntityPermissions: [
                { ID: 'p1', EntityID: 'e-comments-off', RoleID: 'r-editor', CanRead: true, CanUpdate: true, CanCreate: true, CanDelete: true },
            ],
        });

        expect(entity.AllowRecordComments).toBe(false);
        expect(entity.CanUserComment(editorUser)).toBe(false);
    });

    it('enforces RequiredPermission Update and AllowedRoles when configured', () => {
        const entity = new EntityInfo({
            ID: 'e-comments-restricted',
            Name: 'Restricted Comments Entity',
            SchemaName: '__mj',
            BaseTable: 'RestrictedCommentsEntity',
            BaseView: 'vwRestrictedCommentsEntities',
            AllowUpdateAPI: true,
            Configuration: JSON.stringify({
                Comments: {
                    Enabled: true,
                    RequiredPermission: 'Update',
                    AllowedRoles: ['Editor'],
                },
            }),
            EntityPermissions: [
                { ID: 'p1', EntityID: 'e-comments-restricted', RoleID: 'r-reader', CanRead: true, CanUpdate: false, CanCreate: false, CanDelete: false },
                { ID: 'p2', EntityID: 'e-comments-restricted', RoleID: 'r-editor', CanRead: true, CanUpdate: true, CanCreate: true, CanDelete: false },
            ],
        });

        expect(entity.AllowRecordComments).toBe(true);
        expect(entity.CanUserComment(readerUser)).toBe(false);
        expect(entity.CanUserComment(editorUser)).toBe(true);
    });
});



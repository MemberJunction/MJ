import { describe, it, expect } from 'vitest';
import { CompositeFilter } from '../compositeFilter';
import { FormatFilterField, ParseFilterField } from '../filter.types';
import type { CompositeFilterDescriptor } from '../filter.types';

describe('ParseFilterField', () => {
    it('treats a bare name as unscoped', () => {
        expect(ParseFilterField('Type')).toEqual({ Source: null, Name: 'Type' });
    });
    it('splits on the first dot', () => {
        expect(ParseFilterField('BillToOrganization.Type')).toEqual({
            Source: 'BillToOrganization',
            Name: 'Type',
        });
    });
    it('keeps extra dots on the field name', () => {
        expect(ParseFilterField('Order.Custom.JSON')).toEqual({ Source: 'Order', Name: 'Custom.JSON' });
    });
});

describe('FormatFilterField', () => {
    it('always writes the prefix', () => {
        expect(FormatFilterField('BillToOrganization', 'Type')).toBe('BillToOrganization.Type');
        expect(CompositeFilter.FormatFilterField('BillToOrganization', 'Type')).toBe('BillToOrganization.Type');
    });
});

describe('CompositeFilter.Evaluate', () => {
    const ctx = {
        '': { Type: 'Member', Status: 'Active' },
        BillToOrganization: { Type: 'Member', Status: 'Active' },
        Order: { CompanyID: 'co-1' },
        ShipToPerson: null,
    };

    it('empty group is true', () => {
        expect(new CompositeFilter({ logic: 'and', filters: [] }).Evaluate(ctx)).toBe(true);
        expect(CompositeFilter.FromJSON(null).Evaluate(ctx)).toBe(true);
    });

    it('reads a bare field from the unscoped record', () => {
        const f: CompositeFilterDescriptor = {
            logic: 'and',
            filters: [{ field: 'Type', operator: 'eq', value: 'Member' }],
        };
        expect(CompositeFilter.FromDescriptor(f).Evaluate(ctx)).toBe(true);
    });

    it('reads a prefixed field from that source', () => {
        const f: CompositeFilterDescriptor = {
            logic: 'and',
            filters: [{ field: 'BillToOrganization.Type', operator: 'eq', value: 'Member' }],
        };
        expect(CompositeFilter.FromJSON(JSON.stringify(f)).Evaluate(ctx)).toBe(true);
    });

    it('missing source record makes equality false', () => {
        const f: CompositeFilterDescriptor = {
            logic: 'and',
            filters: [{ field: 'ShipToPerson.Email', operator: 'eq', value: 'a@b.c' }],
        };
        expect(new CompositeFilter(f).Evaluate(ctx)).toBe(false);
    });

    it('isnull is true when the source record is missing', () => {
        const f: CompositeFilterDescriptor = {
            logic: 'and',
            filters: [{ field: 'ShipToPerson.Email', operator: 'isnull', value: null }],
        };
        expect(new CompositeFilter(f).Evaluate(ctx)).toBe(true);
    });

    it('OR / AND groups', () => {
        const f: CompositeFilterDescriptor = {
            logic: 'or',
            filters: [
                { field: 'Order.CompanyID', operator: 'eq', value: 'nope' },
                { field: 'BillToOrganization.Type', operator: 'eq', value: 'Member' },
            ],
        };
        expect(new CompositeFilter(f).Evaluate(ctx)).toBe(true);
    });

    it('Add builds a filter without a descriptor', () => {
        const filter = new CompositeFilter();
        filter.Add({ field: 'Type', operator: 'eq', value: 'Member' });
        expect(filter.Evaluate(ctx)).toBe(true);
        expect(filter.ToDescriptor().filters).toHaveLength(1);
    });

    it('throws fail-closed on unrecognized filter node objects inside a group or at top level', () => {
        const unknownNode = {
            futureKind: 'custom',
            payload: 123,
        };
        const partialRule = {
            field: 'Type',
        };
        const withUnknown = {
            logic: 'and',
            filters: [unknownNode],
        } as unknown as CompositeFilterDescriptor;

        expect(() => CompositeFilter.FromDescriptor(withUnknown).Evaluate(ctx)).toThrow(/Unsupported filter node/);
        expect(() => CompositeFilter.FromDescriptor(unknownNode as unknown as CompositeFilterDescriptor).Evaluate(ctx)).toThrow(
            /Unsupported filter node/,
        );
        expect(() => CompositeFilter.FromDescriptor(partialRule as unknown as CompositeFilterDescriptor).Evaluate(ctx)).toThrow(
            /Unsupported filter node/,
        );
        expect(CompositeFilter.HasUnsupportedInMemoryFeatures(withUnknown)).toBe(true);
    });

    it('normalizes legacy empty/partial FilterState shapes deliberately and fails closed on non-empty bare arrays', () => {
        // Legacy empty shapes -> always true (no restriction)
        expect(CompositeFilter.FromJSON('{}').Evaluate(ctx)).toBe(true);
        expect(CompositeFilter.FromJSON('[]').Evaluate(ctx)).toBe(true);
        expect(CompositeFilter.FromJSON('{"logic":"and"}').Evaluate(ctx)).toBe(true);
        expect(CompositeFilter.FromJSON('{"logic":"or"}').Evaluate(ctx)).toBe(true);
        expect(CompositeFilter.FromJSON('{"filters":[]}').Evaluate(ctx)).toBe(true);

        // Legacy partial group `{ filters: [...] }` without `logic` defaults to AND (never drops rules!)
        expect(
            CompositeFilter.FromJSON(JSON.stringify({ filters: [{ field: 'Type', operator: 'eq', value: 'Member' }] })).Evaluate(ctx),
        ).toBe(true);
        expect(
            CompositeFilter.FromJSON(JSON.stringify({ filters: [{ field: 'Type', operator: 'eq', value: 'NonMember' }] })).Evaluate(ctx),
        ).toBe(false);

        // Non-empty bare array fails closed rather than silently dropping rules
        expect(() =>
            CompositeFilter.FromJSON(JSON.stringify([{ field: 'Type', operator: 'eq', value: 'Member' }])).Evaluate(ctx),
        ).toThrow(/Unsupported filter node/);
    });

    it('throws fail-closed on non-Date, non-RelativeDateValue plain object values across operators', () => {
        const dateCtx = { '': { ChangedAt: '2026-09-15T00:00:00.000Z' } };
        const unknownObj = { customObject: true };

        for (const operator of ['neq', 'lt', 'lte', 'gt', 'gte', 'eq'] as const) {
            const f: CompositeFilterDescriptor = {
                logic: 'and',
                filters: [{ field: 'ChangedAt', operator, value: unknownObj }],
            };
            expect(() => CompositeFilter.FromDescriptor(f).Evaluate(dateCtx)).toThrow(/Unsupported object filter value/);
            expect(CompositeFilter.HasUnsupportedInMemoryFeatures(f)).toBe(true);
        }

        const betweenFilter: CompositeFilterDescriptor = {
            logic: 'and',
            filters: [{ field: 'ChangedAt', operator: 'between', value: [unknownObj, '2026-10-01T00:00:00.000Z'] }],
        };
        expect(() => CompositeFilter.FromDescriptor(betweenFilter).Evaluate(dateCtx)).toThrow(/Unsupported object filter value/);
        expect(CompositeFilter.HasUnsupportedInMemoryFeatures(betweenFilter)).toBe(true);
    });

    it('evaluates RelativeDateValue deterministically against explicit UTC now and fails closed on invalid bounds', () => {
        const now = new Date('2026-10-15T14:30:00.000Z'); // UTC day start = 2026-10-15T00:00:00.000Z
        const relLast30 = { relative: 'last' as const, amount: 30, unit: 'days' as const }; // 2026-09-15T00:00:00.000Z
        const relNext7 = { relative: 'next' as const, amount: 7, unit: 'days' as const }; // 2026-10-22T00:00:00.000Z

        const fLast: CompositeFilterDescriptor = {
            logic: 'and',
            filters: [{ field: 'ChangedAt', operator: 'gte', value: relLast30 }],
        };
        expect(CompositeFilter.HasUnsupportedInMemoryFeatures(fLast)).toBe(true);
        expect(CompositeFilter.FromDescriptor(fLast).Evaluate({ '': { ChangedAt: '2026-09-15T00:00:00.000Z' } }, { now })).toBe(true);
        expect(CompositeFilter.FromDescriptor(fLast).Evaluate({ '': { ChangedAt: '2026-09-14T23:59:59.999Z' } }, { now })).toBe(false);

        const fBetween: CompositeFilterDescriptor = {
            logic: 'and',
            filters: [{ field: 'DueAt', operator: 'between', value: [relLast30, relNext7] }],
        };
        expect(CompositeFilter.FromDescriptor(fBetween).Evaluate({ '': { DueAt: '2026-10-20T12:00:00.000Z' } }, { now })).toBe(true);
        expect(CompositeFilter.FromDescriptor(fBetween).Evaluate({ '': { DueAt: '2026-10-25T00:00:00.000Z' } }, { now })).toBe(false);

        const invalidRel = { relative: 'last' as const, amount: 5000, unit: 'days' as const };
        expect(() =>
            CompositeFilter.FromDescriptor({
                logic: 'and',
                filters: [{ field: 'ChangedAt', operator: 'gte', value: invalidRel }],
            }).Evaluate({ '': { ChangedAt: '2026-10-01T00:00:00.000Z' } }, { now }),
        ).toThrow(/Unsupported object filter value|3650/);
    });

    it('evaluates RelatedFilterDescriptor against pre-loaded related rows and fails closed when missing', () => {
        const ref = { kind: 'reverse' as const, relatedEntity: 'MJ: User Roles', joinField: 'UserID' };
        const key = 'reverse:MJ: User Roles:UserID';
        const fAny: CompositeFilterDescriptor = {
            logic: 'and',
            filters: [
                {
                    related: ref,
                    quantifier: 'any',
                    where: {
                        logic: 'and',
                        filters: [
                            { field: 'Role', operator: 'eq', value: 'Administrator' },
                            { field: 'Active', operator: 'eq', value: true },
                        ],
                    },
                },
            ],
        };
        const fNone: CompositeFilterDescriptor = {
            logic: 'and',
            filters: [
                {
                    related: ref,
                    quantifier: 'none',
                    where: {
                        logic: 'and',
                        filters: [{ field: 'Role', operator: 'eq', value: 'Blocked' }],
                    },
                },
            ],
        };

        expect(CompositeFilter.HasUnsupportedInMemoryFeatures(fAny)).toBe(true);
        // Missing pre-loaded collection throws fail-closed
        expect(() => CompositeFilter.FromDescriptor(fAny).Evaluate({ '': { ID: 'u-1' } })).toThrow(/pre-loaded related rows/);

        // Same related row must satisfy BOTH conditions (disjoint rows fail)
        expect(
            CompositeFilter.FromDescriptor(fAny).Evaluate({
                '': { ID: 'u-1' },
                [key]: [
                    { Role: 'Administrator', Active: false },
                    { Role: 'Viewer', Active: true },
                ],
            }),
        ).toBe(false);
        expect(
            CompositeFilter.FromDescriptor(fAny).Evaluate({
                '': { ID: 'u-1' },
                [key]: [{ Role: 'Administrator', Active: true }],
            }),
        ).toBe(true);
        expect(
            CompositeFilter.FromDescriptor(fNone).Evaluate({
                '': { ID: 'u-1' },
                [key]: [{ Role: 'Administrator', Active: true }],
            }),
        ).toBe(true);
        expect(
            CompositeFilter.FromDescriptor(fNone).Evaluate({
                '': { ID: 'u-1' },
                [key]: [{ Role: 'Blocked', Active: true }],
            }),
        ).toBe(false);
    });

    it('evaluates ListFilterDescriptor against pre-loaded membership sets (case-insensitive UUID) and fails closed when missing', () => {
        const listId = '11111111-2222-3333-4444-555555555555';
        const recordId = 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE';
        const fIn: CompositeFilterDescriptor = {
            logic: 'and',
            filters: [{ list: { listId }, quantifier: 'any' }],
        };
        const fNotIn: CompositeFilterDescriptor = {
            logic: 'and',
            filters: [{ list: { listId }, quantifier: 'none' }],
        };

        expect(CompositeFilter.HasUnsupportedInMemoryFeatures(fIn)).toBe(true);
        // Missing listMemberships throws fail-closed
        expect(() => CompositeFilter.FromDescriptor(fIn).Evaluate({ '': { ID: recordId } })).toThrow(/listMemberships/);

        const memberships = { [listId.toUpperCase()]: new Set([recordId.toLowerCase()]) };
        expect(CompositeFilter.FromDescriptor(fIn).Evaluate({ '': { ID: recordId } }, { listMemberships: memberships })).toBe(true);
        expect(CompositeFilter.FromDescriptor(fNotIn).Evaluate({ '': { ID: recordId } }, { listMemberships: memberships })).toBe(false);
        expect(
            CompositeFilter.FromDescriptor(fNotIn).Evaluate(
                { '': { ID: '99999999-9999-9999-9999-999999999999' } },
                { listMemberships: memberships },
            ),
        ).toBe(true);
    });

    it('continues to evaluate Date instances normally without throwing', () => {
        const dateCtx = { '': { ChangedAt: new Date('2026-09-15T00:00:00.000Z') } };
        const f: CompositeFilterDescriptor = {
            logic: 'and',
            filters: [{ field: 'ChangedAt', operator: 'gte', value: new Date('2026-09-01T00:00:00.000Z') }],
        };
        expect(CompositeFilter.HasUnsupportedInMemoryFeatures(f)).toBe(false);
        expect(CompositeFilter.FromDescriptor(f).Evaluate(dateCtx)).toBe(true);
    });
});

describe('CompositeFilter summary', () => {
    const filter = CompositeFilter.FromDescriptor({
        logic: 'and',
        filters: [{ field: 'BillToOrganization.Type', operator: 'eq', value: 'Member' }],
    });
    const options = {
        SourceLabels: { BillToOrganization: 'Bill-to organization' },
        Fields: [{ Name: 'Type', DisplayName: 'Type' }],
    };

    it('writes a compact sentence', () => {
        expect(filter.SummaryText(options)).toBe('Bill-to organization Type equals Member');
    });

    it('empty filter is empty text', () => {
        expect(new CompositeFilter().SummaryText(options)).toBe('');
    });
});

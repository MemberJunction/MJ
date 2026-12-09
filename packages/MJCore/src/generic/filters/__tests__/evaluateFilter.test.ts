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

    it('throws fail-closed on unrecognized filter node objects inside a group', () => {
        const relatedNode = {
            related: { kind: 'reverse', relatedEntity: 'MJ: User Roles', joinField: 'UserID' },
            quantifier: 'any',
            where: { logic: 'and', filters: [] },
        };
        const listNode = {
            list: { listId: '11111111-2222-3333-4444-555555555555' },
            quantifier: 'none',
        };
        const withRelated = {
            logic: 'and',
            filters: [relatedNode],
        } as unknown as CompositeFilterDescriptor;
        const withList = {
            logic: 'and',
            filters: [listNode],
        } as unknown as CompositeFilterDescriptor;

        expect(() => CompositeFilter.FromDescriptor(withRelated).Evaluate(ctx)).toThrow(/Unsupported filter node/);
        expect(() => CompositeFilter.FromDescriptor(withList).Evaluate(ctx)).toThrow(/Unsupported filter node/);
        expect(() => CompositeFilter.FromDescriptor(relatedNode as unknown as CompositeFilterDescriptor).Evaluate(ctx)).toThrow(
            /Unsupported filter node/,
        );
        expect(CompositeFilter.HasUnsupportedInMemoryFeatures(withRelated)).toBe(true);
        expect(CompositeFilter.HasUnsupportedInMemoryFeatures(withList)).toBe(true);
    });

    it('throws fail-closed on non-Date plain object values (e.g. relative-date objects) across neq, lt, gte, between', () => {
        const dateCtx = { '': { ChangedAt: '2026-09-15T00:00:00.000Z' } };
        const relativeVal = { relative: 'last', amount: 30, unit: 'days' };

        for (const operator of ['neq', 'lt', 'lte', 'gt', 'gte', 'eq'] as const) {
            const f: CompositeFilterDescriptor = {
                logic: 'and',
                filters: [{ field: 'ChangedAt', operator, value: relativeVal }],
            };
            expect(() => CompositeFilter.FromDescriptor(f).Evaluate(dateCtx)).toThrow(/Unsupported object filter value/);
            expect(CompositeFilter.HasUnsupportedInMemoryFeatures(f)).toBe(true);
        }

        const betweenFilter: CompositeFilterDescriptor = {
            logic: 'and',
            filters: [{ field: 'ChangedAt', operator: 'between', value: [relativeVal, '2026-10-01T00:00:00.000Z'] }],
        };
        expect(() => CompositeFilter.FromDescriptor(betweenFilter).Evaluate(dateCtx)).toThrow(/Unsupported object filter value/);
        expect(CompositeFilter.HasUnsupportedInMemoryFeatures(betweenFilter)).toBe(true);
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

import { describe, it, expect, vi } from 'vitest';
import { ResolveContextToken } from '../../contextTokens';
import { CompositeFilter } from '../compositeFilter';
import {
    FormatFilterField,
    IsRelativeDateValue,
    ParseFilterField,
    ParseRuntimeCompiledUserViewFilter,
    ResolveRelativeDateValue,
    UserViewRequiresRuntimeFilterCompilation,
} from '../filter.types';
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

    it('preserves legacy Evaluate and normalize parity for non-feature shapes while flagging new node kinds', () => {
        // Legacy shapes with no Related/List/RelativeDate nodes match BASE CompositeFilter behavior
        expect(CompositeFilter.FromJSON('{}').Evaluate(ctx)).toBe(true);
        expect(CompositeFilter.FromJSON('[]').Evaluate(ctx)).toBe(true);
        expect(CompositeFilter.FromJSON('{"logic":"and"}').Evaluate(ctx)).toBe(true);
        expect(CompositeFilter.FromJSON('{"logic":"or"}').Evaluate(ctx)).toBe(true);
        expect(CompositeFilter.FromJSON('{"filters":[]}').Evaluate(ctx)).toBe(true);
        expect(
            CompositeFilter.FromJSON(JSON.stringify({ filters: [{ field: 'Type', operator: 'eq', value: 'NonMember' }] })).Evaluate(ctx),
        ).toBe(true);

        const unknownNode = { futureKind: 'custom', payload: 123 };
        const withUnknown = {
            logic: 'and',
            filters: [unknownNode],
        } as unknown as CompositeFilterDescriptor;
        expect(CompositeFilter.FromDescriptor(withUnknown).Evaluate(ctx)).toBe(true);
        expect(CompositeFilter.HasUnsupportedInMemoryFeatures(withUnknown)).toBe(false);

        // R4: Named summary improvements on malformed legacy entries (no TypeError crash; empty text instead of "Status undefined ")
        expect(CompositeFilter.FromDescriptor({ logic: 'and', filters: [null as unknown as never] }).SummaryText()).toBe('');
        expect(CompositeFilter.FromDescriptor({ logic: 'and', filters: [null as unknown as never] }).SummaryHTML()).toBe('');
        const withUndef = {
            logic: 'and' as const,
            filters: [undefined as unknown as never, { field: 'Status', operator: 'eq' as const, value: 'Open' }],
        };
        expect(CompositeFilter.FromDescriptor(withUndef).SummaryText()).toBe('Status equals Open');
        expect(CompositeFilter.FromDescriptor(withUndef).SummaryHTML()).toContain('Status');
        const missingOp = {
            logic: 'and' as const,
            filters: [{ field: 'Status' } as unknown as never],
        };
        expect(CompositeFilter.FromDescriptor(missingOp).SummaryText()).toBe('');
        expect(CompositeFilter.FromDescriptor(missingOp).SummaryHTML()).toBe('');
    });

    it('preserves legacy plain-object evaluation parity while recognizing valid RelativeDateValue only', () => {
        const dateCtx = { '': { ChangedAt: '2026-09-15T00:00:00.000Z' } };
        const unknownObj = { customObject: true };

        for (const operator of ['neq', 'lt', 'lte', 'gt', 'gte', 'eq'] as const) {
            const f: CompositeFilterDescriptor = {
                logic: 'and',
                filters: [{ field: 'ChangedAt', operator, value: unknownObj }],
            };
            expect(() => CompositeFilter.FromDescriptor(f).Evaluate(dateCtx)).not.toThrow();
            expect(CompositeFilter.HasUnsupportedInMemoryFeatures(f)).toBe(false);
        }
    });

    it('evaluates RelativeDateValue deterministically against explicit UTC now and validates bounds via ResolveRelativeDateValue', () => {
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
        expect(IsRelativeDateValue(invalidRel)).toBe(false);
        expect(() => ResolveRelativeDateValue(invalidRel, now)).toThrow(/3650/);
    });

    it('resolves RelativeDateValue in the requested IANA time zone (matching Context.Today), handles DST transitions, defaults to UTC when omitted, and throws on invalid zones', () => {
        const relLast7 = { relative: 'last' as const, amount: 7, unit: 'days' as const };
        const relNext3 = { relative: 'next' as const, amount: 3, unit: 'days' as const };

        // 02:00 UTC on 2026-06-15:
        // - UTC: 2026-06-15 -> last 7d = 2026-06-08
        // - America/Chicago (UTC-5): still 2026-06-14 21:00 -> last 7d = 2026-06-07
        // - Pacific/Auckland (UTC+12): 2026-06-15 14:00 -> last 7d = 2026-06-08
        const twoAmUtc = new Date('2026-06-15T02:00:00.000Z');
        expect(ResolveRelativeDateValue(relLast7, twoAmUtc).toISOString()).toBe('2026-06-08T00:00:00.000Z');
        expect(ResolveRelativeDateValue(relLast7, twoAmUtc, undefined).toISOString()).toBe('2026-06-08T00:00:00.000Z');
        expect(ResolveRelativeDateValue(relLast7, twoAmUtc, 'America/Chicago').toISOString()).toBe('2026-06-07T00:00:00.000Z');
        expect(ResolveRelativeDateValue(relLast7, twoAmUtc, 'Pacific/Auckland').toISOString()).toBe('2026-06-08T00:00:00.000Z');

        // 14:00 UTC on 2026-06-15:
        // - Pacific/Auckland (UTC+12): already 2026-06-16 02:00 -> last 7d = 2026-06-09, next 3d = 2026-06-19
        const twoPmUtc = new Date('2026-06-15T14:00:00.000Z');
        expect(ResolveRelativeDateValue(relLast7, twoPmUtc, 'Pacific/Auckland').toISOString()).toBe('2026-06-09T00:00:00.000Z');
        expect(ResolveRelativeDateValue(relNext3, twoPmUtc, 'Pacific/Auckland').toISOString()).toBe('2026-06-19T00:00:00.000Z');

        // DST transition days in America/Chicago:
        // - Spring-forward 2026-03-08 (clocks jump 02:00->03:00 CST->CDT): 09:00 UTC is 2026-03-08 04:00 CDT
        const dstSpring = new Date('2026-03-08T09:00:00.000Z');
        expect(ResolveRelativeDateValue({ relative: 'last', amount: 1, unit: 'days' }, dstSpring, 'America/Chicago').toISOString()).toBe('2026-03-07T00:00:00.000Z');
        expect(ResolveRelativeDateValue({ relative: 'next', amount: 1, unit: 'days' }, dstSpring, 'America/Chicago').toISOString()).toBe('2026-03-09T00:00:00.000Z');

        // - Fall-back 2026-11-01 (clocks repeat 01:00->02:00 CDT->CST): 04:30 UTC is still 2026-10-31 23:30 CDT
        const dstFallBeforeMidnight = new Date('2026-11-01T04:30:00.000Z');
        expect(ResolveRelativeDateValue({ relative: 'last', amount: 1, unit: 'days' }, dstFallBeforeMidnight, 'America/Chicago').toISOString()).toBe('2026-10-30T00:00:00.000Z');
        // 07:30 UTC is 2026-11-01 01:30 CST (second pass)
        const dstFallAfterMidnight = new Date('2026-11-01T07:30:00.000Z');
        expect(ResolveRelativeDateValue({ relative: 'last', amount: 1, unit: 'days' }, dstFallAfterMidnight, 'America/Chicago').toISOString()).toBe('2026-10-31T00:00:00.000Z');

        // Evaluate honors options.timeZone
        const f: CompositeFilterDescriptor = {
            logic: 'and',
            filters: [{ field: 'ChangedAt', operator: 'gte', value: relLast7 }],
        };
        const rowOnJune7 = { '': { ChangedAt: '2026-06-07T12:00:00.000Z' } };
        expect(CompositeFilter.FromDescriptor(f).Evaluate(rowOnJune7, { now: twoAmUtc })).toBe(false);
        expect(CompositeFilter.FromDescriptor(f).Evaluate(rowOnJune7, { now: twoAmUtc, timeZone: 'America/Chicago' })).toBe(true);

        // Invalid time zone throws identically to Context.Today
        expect(() => ResolveRelativeDateValue(relLast7, twoAmUtc, 'Mars/Olympus')).toThrow(/Invalid time zone "Mars\/Olympus"/);
        expect(() => ResolveRelativeDateValue(relLast7, twoAmUtc, '')).toThrow(/Invalid time zone ""/);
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

describe('UserViewRequiresRuntimeFilterCompilation / ParseRuntimeCompiledUserViewFilter', () => {
    it('detects runtime-compiled saved views consistently across all caller shapes', () => {
        const runtimeJson = JSON.stringify({
            logic: 'and',
            filters: [{ field: 'CreatedAt', operator: 'gte', value: { relative: 'last', amount: 7, unit: 'days' } }],
        });
        const escapedJson = '{"logic":"and","filters":[{"\\u0072elated":{"kind":"reverse","relatedEntity":"MJ: User Roles","joinField":"UserID"},"quantifier":"any","where":{"logic":"and","filters":[]}}]}';
        const staticJson = JSON.stringify({
            logic: 'and',
            filters: [{ field: 'Status', operator: 'eq', value: 'Active' }],
        });

        expect(UserViewRequiresRuntimeFilterCompilation({ CustomWhereClause: false, SmartFilterEnabled: false, FilterState: runtimeJson })).toBe(true);
        expect(ParseRuntimeCompiledUserViewFilter({ CustomWhereClause: false, SmartFilterEnabled: false, FilterState: runtimeJson })).not.toBeNull();
        expect(UserViewRequiresRuntimeFilterCompilation({ CustomWhereClause: false, SmartFilterEnabled: false, FilterState: escapedJson })).toBe(true);

        // CustomWhereClause / SmartFilterEnabled override FilterState
        expect(UserViewRequiresRuntimeFilterCompilation({ CustomWhereClause: true, SmartFilterEnabled: false, FilterState: runtimeJson })).toBe(false);
        expect(UserViewRequiresRuntimeFilterCompilation({ CustomWhereClause: false, SmartFilterEnabled: true, FilterState: runtimeJson })).toBe(false);

        // Static, empty, null, and malformed FilterState return false / null
        expect(UserViewRequiresRuntimeFilterCompilation({ CustomWhereClause: false, SmartFilterEnabled: false, FilterState: staticJson })).toBe(false);
        expect(UserViewRequiresRuntimeFilterCompilation({ CustomWhereClause: false, SmartFilterEnabled: false, FilterState: '' })).toBe(false);
        expect(UserViewRequiresRuntimeFilterCompilation({ CustomWhereClause: false, SmartFilterEnabled: false, FilterState: '{not-json' })).toBe(false);
        expect(UserViewRequiresRuntimeFilterCompilation(null)).toBe(false);
    });
});

describe('ResolveRelativeDateValue — memoization parity, bounded Intl construction, and invalid-zone fail-closed', () => {
    it('matches Context.Today across DST/half-hour/extreme zones, 7-minute sweeps, and both directions, and matches legacy UTC arithmetic for no-zone/UTC', () => {
        const zones = [
            'UTC',
            'America/Chicago',
            'Pacific/Auckland',
            'Asia/Kolkata',
            'Asia/Kathmandu',
            'Australia/Lord_Howe',
            'Pacific/Kiritimati',
            'Pacific/Pago_Pago',
        ];
        const windows: Array<[string, string]> = [
            ['2026-03-07T00:00:00.000Z', '2026-03-09T23:59:59.000Z'],
            ['2026-10-31T00:00:00.000Z', '2026-11-02T23:59:59.000Z'],
            ['2026-12-31T00:00:00.000Z', '2027-01-01T23:59:59.000Z'],
        ];
        const amounts = [1, 7, 3650] as const;
        const directions = ['last', 'next'] as const;
        const stepMs = 7 * 60 * 1000;

        const instants: Date[] = [];
        for (const [startIso, endIso] of windows) {
            const start = Date.parse(startIso);
            const end = Date.parse(endIso);
            for (let t = start; t <= end; t += stepMs) {
                instants.push(new Date(t));
            }
        }

        // Check parity against ResolveContextToken for every (zone, instant, direction, amount).
        // Iterate instant-first per zone so both cache misses (new minute) and cache hits (6 calls per minute) are exercised.
        for (const tz of zones) {
            for (const now of instants) {
                for (const relative of directions) {
                    for (const amount of amounts) {
                        const offset = relative === 'last' ? -amount : amount;
                        const actual = ResolveRelativeDateValue({ relative, amount, unit: 'days' }, now, tz);
                        const expectedIso = `${ResolveContextToken('Context.Today', { Amount: offset, Unit: 'day' }, { Now: now, TimeZone: tz })}T00:00:00.000Z`;
                        expect(actual.toISOString()).toBe(expectedIso);
                    }
                }
            }
        }

        // No-zone and 'UTC' match legacy Date.UTC arithmetic across the entire sweep.
        for (const now of instants) {
            for (const relative of directions) {
                for (const amount of amounts) {
                    const offset = relative === 'last' ? -amount : amount;
                    const expectedMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + offset);
                    expect(ResolveRelativeDateValue({ relative, amount, unit: 'days' }, now).getTime()).toBe(expectedMs);
                    expect(ResolveRelativeDateValue({ relative, amount, unit: 'days' }, now, 'UTC').getTime()).toBe(expectedMs);
                }
            }
        }
    });

    it('constructs Intl.DateTimeFormat zero times without a zone and a small constant number of times for 1,000 rows in one zone', () => {
        const filter = CompositeFilter.FromDescriptor({
            logic: 'and',
            filters: [{ field: 'CreatedAt', operator: 'gte', value: { relative: 'last', amount: 7, unit: 'days' } }],
        });
        const now = new Date('2026-06-15T02:00:00.000Z');
        const rows = Array.from({ length: 1000 }, (_, i) => ({
            '': { CreatedAt: new Date(now.getTime() - (i % 14) * 86_400_000) },
        }));

        const OriginalDateTimeFormat = Intl.DateTimeFormat;
        const dtfSpy = vi
            .spyOn(Intl, 'DateTimeFormat')
            .mockImplementation(
                function (
                    this: unknown,
                    locales?: Intl.LocalesArgument,
                    options?: Intl.DateTimeFormatOptions,
                ) {
                    return new OriginalDateTimeFormat(locales, options);
                } as unknown as typeof Intl.DateTimeFormat,
            );
        try {
            // 1. No zone -> 0 Intl.DateTimeFormat constructions
            for (const row of rows) {
                filter.Evaluate(row, { now });
            }
            expect(dtfSpy).toHaveBeenCalledTimes(0);

            // 2. Explicit 'UTC' -> 0 Intl.DateTimeFormat constructions
            for (const row of rows) {
                filter.Evaluate(row, { now, timeZone: 'UTC' });
            }
            expect(dtfSpy).toHaveBeenCalledTimes(0);

            // 3. Real zone (fresh instant so cache starts cold) -> constant 2 constructions (IsValidTimeZone + wallClockIn) across all 1,000 rows
            const freshNow = new Date('2026-08-20T03:17:00.000Z');
            for (const row of rows) {
                filter.Evaluate(row, { now: freshNow, timeZone: 'America/Chicago' });
            }
            expect(dtfSpy).toHaveBeenCalledTimes(2);
        } finally {
            dtfSpy.mockRestore();
        }
    });

    it('never caches an invalid time zone and throws on repeated calls', () => {
        const now = new Date('2026-06-15T12:00:00.000Z');
        const val = { relative: 'last' as const, amount: 7, unit: 'days' as const };
        expect(() => ResolveRelativeDateValue(val, now, 'Mars/Olympus_Mons')).toThrow(/Invalid time zone/i);
        expect(() => ResolveRelativeDateValue(val, now, 'Mars/Olympus_Mons')).toThrow(/Invalid time zone/i);
        expect(() => ResolveRelativeDateValue(val, now, '')).toThrow(/Invalid time zone/i);
        expect(() => ResolveRelativeDateValue(val, now, '')).toThrow(/Invalid time zone/i);
    });
});

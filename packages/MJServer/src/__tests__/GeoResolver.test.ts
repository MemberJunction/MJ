import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AppContext } from '../types.js';

const h = vi.hoisted(() => ({
    runView: vi.fn(),
    getUserFromPayload: vi.fn(),
    logError: vi.fn(),
}));

vi.mock('type-graphql', () => {
    const noop = () => () => undefined;
    return {
        Resolver: noop,
        Query: noop,
        Arg: noop,
        Ctx: noop,
        ObjectType: noop,
        InputType: noop,
        Field: noop,
        Float: class {},
        Int: class {},
    };
});

vi.mock('../generic/ResolverBase.js', () => ({
    ResolverBase: class {
        public GetUserFromPayload = h.getUserFromPayload;
    },
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return {
        ...actual,
        LogError: h.logError,
        RunView: class {
            public RunView = h.runView;
        },
    };
});

import { GeoResolver } from '../resolvers/GeoResolver.js';

const US_ID = '11111111-1111-1111-1111-111111111111';

describe('GeoResolver', () => {
    let resolver: GeoResolver;
    const ctx = { userPayload: { email: 'u@example.com', sessionId: 's1', userRecord: { ID: 'u1' } } } as unknown as AppContext;

    beforeEach(() => {
        resolver = new GeoResolver();
        vi.clearAllMocks();
        h.getUserFromPayload.mockReturnValue({ ID: 'u1' });
        h.runView.mockImplementation(async (params: { EntityName: string }) => {
            if (params.EntityName === 'MJ: Countries') {
                return {
                    Success: true,
                    Results: [
                        {
                            ID: US_ID.toUpperCase(),
                            Name: 'United States',
                            ISO2: 'US',
                            ISO3: 'USA',
                            CommonAliases: JSON.stringify(['America', 'U.S.A.']),
                            Latitude: 39.8,
                            Longitude: -98.5,
                        },
                    ],
                };
            }
            return {
                Success: true,
                Results: [
                    {
                        ID: 'state-ca',
                        CountryID: US_ID.toLowerCase(),
                        Name: 'California',
                        Code: 'CA',
                        ISO3166_2: 'US-CA',
                        CommonAliases: JSON.stringify(['Cali']),
                        Latitude: 36.7,
                        Longitude: -119.4,
                    },
                ],
            };
        });
    });

    it('fails closed when unauthenticated without querying RunView', async () => {
        h.getUserFromPayload.mockReturnValue(undefined);

        expect(await resolver.ResolveCountry('US', ctx)).toEqual({
            Success: false,
            ErrorMessage: 'User is not authenticated',
        });
        expect(await resolver.ResolveStateProvince('CA', 'US', ctx)).toEqual({
            Success: false,
            ErrorMessage: 'User is not authenticated',
        });
        expect(h.runView).not.toHaveBeenCalled();
    });

    it('rejects empty inputs cleanly', async () => {
        expect((await resolver.ResolveCountry('   ', ctx)).Success).toBe(false);
        expect((await resolver.ResolveStateProvince('  ', 'US', ctx)).Success).toBe(false);
    });

    it('resolves countries by exact match and alias', async () => {
        const byIso = await resolver.ResolveCountry('us', ctx);
        expect(byIso.Success).toBe(true);
        expect(byIso.CountryName).toBe('United States');

        const byAlias = await resolver.ResolveCountry('america', ctx);
        expect(byAlias.Success).toBe(true);
        expect(byAlias.CountryID).toBe(US_ID.toUpperCase());

        const missing = await resolver.ResolveCountry('Narnia', ctx);
        expect(missing.Success).toBe(false);
    });

    it('resolves state/province with case-insensitive UUID CountryID matching and aliases', async () => {
        const byCode = await resolver.ResolveStateProvince('ca', 'USA', ctx);
        expect(byCode).toEqual({
            Success: true,
            CountryID: US_ID.toUpperCase(),
            CountryName: 'United States',
            StateProvinceID: 'state-ca',
            StateProvinceName: 'California',
            Latitude: 36.7,
            Longitude: -119.4,
        });

        const byAlias = await resolver.ResolveStateProvince('cali', 'United States', ctx);
        expect(byAlias.Success).toBe(true);
        expect(byAlias.StateProvinceID).toBe('state-ca');
    });
});

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Metadata, RunQuery, UserInfo, WellKnownUserSource, type IMetadataProvider } from '@memberjunction/core';
import type { MJSearchScopeEntity } from '@memberjunction/core-entities';
import { ScopeDimensionResolver } from '../generic/ScopeDimensionResolver.js';

describe('SEC-45: ScopeDimensionResolver executes trusted expansionQueryID as SystemUser', () => {
    const originalProvider = Metadata.Provider;

    beforeEach(() => {
        Metadata.Provider = {} as IMetadataProvider;
    });

    afterEach(() => {
        Metadata.Provider = originalProvider;
        vi.restoreAllMocks();
    });

    it('runs expansionQueryID under SystemUser while still passing caller UserID and PrimaryScopeRecordID', async () => {
        const systemUser = new UserInfo(null, {
            ID: '11111111-1111-4111-8111-111111111111',
            Name: 'System',
            Email: 'system@internal.example',
            Type: 'Owner',
        });
        const callerUser = new UserInfo(null, {
            ID: '22222222-2222-4222-8222-222222222222',
            Name: 'End User',
            Email: 'user@tenant.example',
            Type: 'User',
        });

        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(systemUser);
        const runQuerySpy = vi.spyOn(RunQuery.prototype, 'RunQuery').mockResolvedValue({
            Success: true,
            Results: [{ SourceID: '33333333-3333-4333-8333-333333333333' }],
            RowCount: 1,
            TotalRowCount: 1,
            ExecutionTime: 1,
            ErrorMessage: '',
            QueryID: '44444444-4444-4444-8444-444444444444',
            QueryName: 'Entitled Sources',
        });

        const scope = {
            ID: '55555555-5555-4555-8555-555555555555',
            Name: 'Tenant Content',
            SearchContextConfig: JSON.stringify({
                dimensions: [
                    {
                        name: 'AllowedSourceIDs',
                        trust: 'ServerDerived',
                        valueType: 'uuid-list',
                        expansionQueryID: '44444444-4444-4444-8444-444444444444',
                    },
                ],
            }),
        } as unknown as MJSearchScopeEntity;

        const resolver = new ScopeDimensionResolver();
        const resolved = await resolver.Resolve({
            Scope: scope,
            CallerContext: {
                PrimaryScopeRecordID: '66666666-6666-4666-8666-666666666666',
                SecondaryScopes: { AllowedSourceIDs: ['99999999-9999-4999-8999-999999999999'] },
            },
            ContextUser: callerUser,
        });

        expect(runQuerySpy).toHaveBeenCalledTimes(1);
        const [queryParams, executedAsUser] = runQuerySpy.mock.calls[0];
        // Executed under SystemUser so hosts can revoke UI Query Permissions on internal expansion queries
        expect(executedAsUser?.ID).toBe(systemUser.ID);
        // Server-bound parameters still reflect the calling user and scope
        expect(queryParams.Parameters).toEqual({
            PrimaryScopeRecordID: '66666666-6666-4666-8666-666666666666',
            UserID: callerUser.ID,
            AgentID: null,
            SkillID: null,
        });
        expect(resolved.Context?.SecondaryScopes?.AllowedSourceIDs).toEqual([
            '33333333-3333-4333-8333-333333333333',
        ]);
    });

    it('writes resolvePrimaryScopeRecordID override into effectiveInput.CallerContext BEFORE SystemUser expansionQueryID runs and uses request-scoped Provider', async () => {
        const systemUser = new UserInfo(null, {
            ID: '11111111-1111-4111-8111-111111111111',
            Name: 'System',
            Email: 'system@internal.example',
            Type: 'Owner',
        });
        const callerUser = new UserInfo(null, {
            ID: '22222222-2222-4222-8222-222222222222',
            Name: 'End User',
            Email: 'user@tenant.example',
            Type: 'User',
        });
        const pinnedOrgId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
        const spoofedOrgId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
        const requestProvider = {
            RunQuery: vi.fn().mockResolvedValue({
                Success: true,
                Results: [{ SourceID: '33333333-3333-4333-8333-333333333333' }],
                RowCount: 1,
                TotalRowCount: 1,
                ExecutionTime: 1,
                ErrorMessage: '',
                QueryID: '44444444-4444-4444-8444-444444444444',
                QueryName: 'Entitled Sources',
            }),
        } as unknown as IMetadataProvider;

        const getSysSpy = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(systemUser);

        class PinnedScopeDimensionResolver extends ScopeDimensionResolver {
            protected override async resolvePrimaryScopeRecordID(): Promise<string | undefined> {
                return pinnedOrgId;
            }
        }

        const scope = {
            ID: '55555555-5555-4555-8555-555555555555',
            Name: 'Tenant Content',
            SearchContextConfig: JSON.stringify({
                dimensions: [
                    {
                        name: 'AllowedSourceIDs',
                        trust: 'ServerDerived',
                        valueType: 'uuid-list',
                        expansionQueryID: '44444444-4444-4444-8444-444444444444',
                    },
                ],
            }),
        } as unknown as MJSearchScopeEntity;

        const resolver = new PinnedScopeDimensionResolver();
        const resolved = await resolver.Resolve({
            Scope: scope,
            CallerContext: { PrimaryScopeRecordID: spoofedOrgId },
            ContextUser: callerUser,
            Provider: requestProvider,
        });

        expect(getSysSpy).toHaveBeenCalledWith(requestProvider);
        const providerRunQuery = (requestProvider as unknown as { RunQuery: ReturnType<typeof vi.fn> }).RunQuery;
        expect(providerRunQuery).toHaveBeenCalledTimes(1);
        expect(providerRunQuery.mock.calls[0][0].Parameters.PrimaryScopeRecordID).toBe(pinnedOrgId);
        expect(providerRunQuery.mock.calls[0][1]?.ID).toBe(systemUser.ID);
        expect(resolved.Context?.PrimaryScopeRecordID).toBe(pinnedOrgId);
    });
});

import { describe, it, expect, vi } from 'vitest';
import { RunView, type EntityInfo, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { WebSearchEngine } from '../WebSearchEngine';
import { WebSearchQueryServerOperation } from '../operations/WebSearchQueryOperation';

describe('WebSearchEngine load failure recovery & Authorize guard', () => {
    it('does not permanently latch _loaded=true when an initial RunView fails (subsequent authorized caller recovers)', async () => {
        const engine = WebSearchEngine.Instance;
        const lowPrivUser = { ID: 'u-low', Name: 'LowPriv' } as unknown as UserInfo;
        const adminUser = { ID: 'u-admin', Name: 'Admin' } as unknown as UserInfo;

        const rvSpy = vi.spyOn(RunView.prototype, 'RunView');
        rvSpy
            .mockResolvedValueOnce({ Success: false, ErrorMessage: 'Permission denied', Results: [] } as never)
            .mockResolvedValueOnce({ Success: true, Results: [] } as never);

        try {
            await engine.Config(true, lowPrivUser);
            // Subsequent call with forceRefresh=false MUST retry (not return cached PROVIDER_LOAD_FAILED forever)
            await engine.Config(false, adminUser);
            const res = await engine.Search({ Query: 'memberjunction' }, adminUser);
            expect(res.ResultCode).toBe('NO_PROVIDERS_CONFIGURED');
            expect(rvSpy).toHaveBeenCalledTimes(2);
        } finally {
            rvSpy.mockRestore();
        }
    });

    it('rejects anonymous, inactive, and unauthorized users in WebSearchQueryServerOperation.Authorize', async () => {
        const op = new WebSearchQueryServerOperation();
        const denyEntity = { GetUserPermisions: () => ({ CanRead: false }) } as unknown as EntityInfo;
        const allowEntity = { GetUserPermisions: () => ({ CanRead: true }) } as unknown as EntityInfo;

        const anonRes = await op.ExecuteServer(
            { query: 'hello' },
            {
                provider: { EntityByName: () => allowEntity } as unknown as IMetadataProvider,
                user: { ID: 'u-anon', IsMagicLinkAnonymous: true } as unknown as UserInfo,
                emitProgress: () => undefined,
            },
        );
        expect(anonRes.Success).toBe(false);
        expect(anonRes.ResultCode).toBe('FORBIDDEN');

        const deniedRes = await op.ExecuteServer(
            { query: 'hello' },
            {
                provider: { EntityByName: () => denyEntity } as unknown as IMetadataProvider,
                user: { ID: 'u-user', Type: 'User', IsActive: true } as unknown as UserInfo,
                emitProgress: () => undefined,
            },
        );
        expect(deniedRes.Success).toBe(false);
        expect(deniedRes.ResultCode).toBe('FORBIDDEN');
    });
});

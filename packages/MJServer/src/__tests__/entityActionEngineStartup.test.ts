import { afterEach, describe, expect, it, vi } from 'vitest';
import { UserInfo, type IMetadataProvider } from '@memberjunction/core';
import { EntityActionEngineServer } from '@memberjunction/actions';
import { LoadEntityActionEngineAtStartup } from '../entityActionEngineStartup.js';

const systemUser = new UserInfo(undefined, { ID: '00000000-0000-4000-8000-000000000001', Name: 'System', Email: 'system@example.org', Type: 'Owner', IsActive: true });
const provider = { ProviderType: 'Database' } as unknown as IMetadataProvider; // test double: passed through to Config only

describe('LoadEntityActionEngineAtStartup', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('loads the engine as the system user, through the server provider', async () => {
        const config = vi.spyOn(EntityActionEngineServer.Instance, 'Config').mockResolvedValue(undefined);
        await LoadEntityActionEngineAtStartup(systemUser, provider);
        expect(config).toHaveBeenCalledOnce();
        expect(config).toHaveBeenCalledWith(false, systemUser, provider);
    });

    it('a failed load is logged and does not stop startup', async () => {
        vi.spyOn(EntityActionEngineServer.Instance, 'Config').mockRejectedValue(new Error('pool exhausted'));
        const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        await expect(LoadEntityActionEngineAtStartup(systemUser, provider)).resolves.toBeUndefined();
        expect(errors.mock.calls.flat().map(String).join(' ')).toContain('pool exhausted');
    });

    it('without a system user it loads nothing', async () => {
        const config = vi.spyOn(EntityActionEngineServer.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        await LoadEntityActionEngineAtStartup(undefined, provider);
        expect(config).not.toHaveBeenCalled();
    });
});

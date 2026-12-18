/**
 * CredentialEngine's shared cache loads as the MJ system user on the server, so the first
 * request to load it, whatever that user's own read permissions, still yields every credential.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const SYSTEM_USER = { ID: 'system-user', Name: 'System' };
const UI_USER = { ID: 'ui-user', Name: 'UI only' };
const CREDENTIAL = { ID: 'cred-1', Name: 'Storage key', IsActive: true };

const mocks = vi.hoisted(() => ({
    systemUserLookup: null as null | (() => unknown),
}));

vi.mock('@memberjunction/core', async () => {
    const actual = await vi.importActual<typeof import('../__mocks__/core')>('../__mocks__/core');
    class PermissionAwareEngine extends actual.BaseEngine<unknown> {
        public get ProviderToUse() {
            return {
                ProviderType: 'Database',
                EntityByName: (name: string) => ({ ID: 'cred-entity-id', Name: name }),
            };
        }
        // Mirrors BaseEngine on a role without read access: the configs load empty and the
        // engine is still marked loaded.
        protected override async Load(
            params: Array<{ PropertyName: string; EntityName: string }>,
            _provider?: unknown,
            _forceRefresh?: boolean,
            contextUser?: { ID: string }
        ): Promise<void> {
            const canRead = contextUser?.ID === SYSTEM_USER.ID;
            for (const param of params) {
                const rows = canRead && param.EntityName === 'MJ: Credentials' ? [CREDENTIAL] : [];
                (this as Record<string, unknown>)[param.PropertyName] = rows;
            }
            this._isLoaded = true;
        }
    }
    return {
        ...actual,
        BaseEngine: PermissionAwareEngine,
        GetSystemUserLookup: () => mocks.systemUserLookup,
    };
});

vi.mock('@memberjunction/core-entities', () => import('../__mocks__/core-entities'));

import { CredentialEngine } from '../CredentialEngine';
import { resetEngineInstances } from '../__mocks__/core';

describe('CredentialEngine shared cache load user', () => {
    beforeEach(() => {
        resetEngineInstances();
        mocks.systemUserLookup = () => SYSTEM_USER;
    });

    it('holds the credentials when a user without read access loads it first', async () => {
        const engine = CredentialEngine.Instance;

        await engine.Config(false, UI_USER as never);

        expect(engine.Credentials.map((c) => c.ID)).toEqual([CREDENTIAL.ID]);
    });

    it('loads as the calling user when no system user is registered', async () => {
        mocks.systemUserLookup = null;
        const engine = CredentialEngine.Instance;

        await engine.Config(false, UI_USER as never);

        expect(engine.Credentials).toEqual([]);
    });
});

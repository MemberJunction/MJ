import { describe, it, expect, afterEach } from 'vitest';
import {
    RegisterDataHook,
    GetDataHooks,
    ClearAllDataHooks,
    RegisterPostRunViewProtectedEntity,
    IsPostRunViewProtectedEntity,
    ClearPostRunViewProtectedEntities,
} from '../generic/dataHooks';
import { ProviderBase } from '../generic/providerBase';
import type { EntityInfo } from '../generic/entityInfo';
import type { RunViewParams } from '../views/runView';

describe('PostRunView protected entity registry', () => {
    afterEach(() => {
        ClearPostRunViewProtectedEntities();
        ClearAllDataHooks();
    });

    it('matches a registered entity trimmed and in any case, and nothing else', () => {
        expect(IsPostRunViewProtectedEntity('MJ: Conversations')).toBe(false);

        RegisterPostRunViewProtectedEntity('MJ: Conversations');

        expect(IsPostRunViewProtectedEntity('MJ: Conversations')).toBe(true);
        expect(IsPostRunViewProtectedEntity('  mj: conversations  ')).toBe(true);
        expect(IsPostRunViewProtectedEntity('MJ: CONVERSATIONS')).toBe(true);
        expect(IsPostRunViewProtectedEntity('MJ: Conversation Details')).toBe(false);
        expect(IsPostRunViewProtectedEntity('')).toBe(false);
        expect(IsPostRunViewProtectedEntity(undefined)).toBe(false);
    });

    it('ignores empty and whitespace names', () => {
        RegisterPostRunViewProtectedEntity('');
        RegisterPostRunViewProtectedEntity('   ');
        expect(IsPostRunViewProtectedEntity(' ')).toBe(false);
    });

    it('keeps registrations when ClearAllDataHooks runs, and drops them on ClearPostRunViewProtectedEntities', () => {
        RegisterPostRunViewProtectedEntity('MJ: Conversation Details');
        RegisterDataHook('PostRunView', () => undefined);

        ClearAllDataHooks();
        expect(GetDataHooks('PostRunView')).toHaveLength(0);
        expect(IsPostRunViewProtectedEntity('MJ: Conversation Details')).toBe(true);

        ClearPostRunViewProtectedEntities();
        expect(IsPostRunViewProtectedEntity('MJ: Conversation Details')).toBe(false);
    });
});

describe('ProviderBase server cache — runs that name only a stored view', () => {
    const ENTITIES = [
        { ID: 'E-CONV', Name: 'MJ: Conversations' },
        { ID: 'E-ACCT', Name: 'Accounts' },
    ];

    /** A ProviderBase with only the entity lookups the cache gate uses. */
    function provider(): { allowed(params: RunViewParams): boolean } {
        const p = Object.create(ProviderBase.prototype) as ProviderBase;
        Object.defineProperty(p, 'EntityByID', { value: (id: string) => ENTITIES.find((e) => e.ID === id) as unknown as EntityInfo });
        const gate = (p as unknown as { IsServerCacheAllowedForEntity(params: RunViewParams): boolean }).IsServerCacheAllowedForEntity;
        return { allowed: (params) => gate.call(p, params) };
    }

    function viewOver(entityID: string): RunViewParams {
        return { ViewEntity: { Get: (field: string) => (field === 'EntityID' ? entityID : undefined) } } as unknown as RunViewParams;
    }

    afterEach(() => {
        ClearPostRunViewProtectedEntities();
    });

    it('keeps a registered entity out of the cache when only its view is given', () => {
        RegisterPostRunViewProtectedEntity('MJ: Conversations');
        expect(provider().allowed(viewOver('E-CONV'))).toBe(false);
    });

    it('still allows caching for other entities and unresolvable views', () => {
        RegisterPostRunViewProtectedEntity('MJ: Conversations');
        expect(provider().allowed(viewOver('E-ACCT'))).toBe(true);
        expect(provider().allowed(viewOver('E-NONE'))).toBe(true);
        expect(provider().allowed({ ViewID: 'V1' } as RunViewParams)).toBe(true);
    });
});

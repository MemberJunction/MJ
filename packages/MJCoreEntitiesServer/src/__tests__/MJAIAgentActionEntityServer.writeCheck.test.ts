import { describe, expect, it, vi } from 'vitest';
import { EntitySaveOptions } from '@memberjunction/core';
import { MJAIAgentActionEntityServer } from '../custom/MJAIAgentActionEntityServer.server.js';

const saveOptions = (overrides: Partial<EntitySaveOptions>): EntitySaveOptions => Object.assign(new EntitySaveOptions(), overrides);

vi.mock('@memberjunction/core-entities', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core-entities')>();
    return {
        ...actual,
        MJAIAgentActionEntity: class {
            ValidateAsync() { return Promise.resolve({ Success: true, Errors: [] }); }
            async Save(options?: { SkipAsyncValidation?: boolean }) {
                return options?.SkipAsyncValidation ? true : (await this.ValidateAsync()).Success;
            }
            FieldIsDirty() { return true; }
            RegisterResultHistoryEntry = vi.fn();
        },
    };
});

vi.mock('@memberjunction/actions-base', () => ({
    CheckActionRunAuthorization: vi.fn(async () => ({ ActionID: 'act-1', Reason: 'denied' })),
}));

vi.mock('@memberjunction/generic-database-provider', () => ({
    UserCache: { Instance: { GetSystemUser: () => ({ ID: 'sys-1', IsActive: true }) } },
}));

describe('MJAIAgentActionEntityServer write check', () => {
    it('refuses unauthorized non-Owner action bindings even when ReplayOnly or SkipAsyncValidation is passed', async () => {
        const entity = Reflect.construct(MJAIAgentActionEntityServer, []) as MJAIAgentActionEntityServer;
        Object.assign(entity, {
            ID: 'bind-1',
            AgentID: 'agent-1',
            ActionID: 'act-1',
            Status: 'Active',
            IsSaved: false,
            ContextCurrentUser: { ID: 'user-1', IsActive: true, IsOwner: false },
            ProviderToUse: {},
        });

        expect(await entity.Save(saveOptions({ ReplayOnly: true }))).toBe(false);
        expect(await entity.Save(saveOptions({ SkipAsyncValidation: true }))).toBe(false);
    });
});

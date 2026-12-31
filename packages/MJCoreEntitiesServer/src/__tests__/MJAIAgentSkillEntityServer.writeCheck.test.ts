import { describe, expect, it, vi } from 'vitest';
import { MJAIAgentSkillEntityServer } from '../custom/MJAIAgentSkillEntityServer.server.js';

vi.mock('@memberjunction/core-entities', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core-entities')>();
    return {
        ...actual,
        MJAIAgentSkillEntity: class {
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

vi.mock('@memberjunction/ai-engine-base', () => ({
    AIAgentPermissionHelper: { HasPermission: vi.fn(async () => false) },
}));

vi.mock('@memberjunction/generic-database-provider', () => ({
    UserCache: { Instance: { GetSystemUser: () => ({ ID: 'sys-1', IsActive: true }) } },
}));

describe('MJAIAgentSkillEntityServer write check', () => {
    it('refuses unauthorized non-Owner skill bindings even when ReplayOnly or SkipAsyncValidation is passed', async () => {
        const entity = Reflect.construct(MJAIAgentSkillEntityServer, []) as MJAIAgentSkillEntityServer;
        Object.assign(entity, {
            ID: 'skill-bind-1',
            AgentID: 'agent-1',
            SkillID: 'skill-1',
            Status: 'Active',
            IsSaved: false,
            ContextCurrentUser: { ID: 'user-1', IsActive: true, IsOwner: false },
            ProviderToUse: {},
        });

        expect(await entity.Save({ ReplayOnly: true })).toBe(false);
        expect(await entity.Save({ SkipAsyncValidation: true })).toBe(false);
    });
});

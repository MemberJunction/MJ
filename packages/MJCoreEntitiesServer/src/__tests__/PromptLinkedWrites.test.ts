import { describe, it, expect, vi } from 'vitest';
import { EntityPermissionType, type UserInfo } from '@memberjunction/core';
import { MJAIPromptEntityServer } from '../custom/MJAIPromptEntityServer.server';

function makePrompt(caller: UserInfo, canSavePrompt: boolean, roles: Array<{ ID: string; Name: string }>) {
    const prompt = Object.create(MJAIPromptEntityServer.prototype) as MJAIPromptEntityServer;
    Object.defineProperty(prompt, 'ContextCurrentUser', { value: caller, configurable: true });
    Object.defineProperty(prompt, 'IsSaved', { value: false, configurable: true });
    Object.defineProperty(prompt, 'TemplateID', { value: null, writable: true, configurable: true });
    Object.defineProperty(prompt, 'TemplateText', { value: 'Hello {{ name }}', writable: true, configurable: true });
    Object.defineProperty(prompt, 'CheckPermissions', { value: vi.fn().mockReturnValue(canSavePrompt), configurable: true });
    Object.defineProperty(prompt, 'RegisterResultHistoryEntry', { value: vi.fn(), configurable: true });
    Object.defineProperty(prompt, 'ProviderToUse', {
        value: {
            Roles: roles,
            BeginTransaction: vi.fn().mockResolvedValue(undefined),
            CommitTransaction: vi.fn().mockResolvedValue(undefined),
            RollbackTransaction: vi.fn().mockResolvedValue(undefined),
        },
        configurable: true,
    });
    return prompt;
}

describe('MJAIPromptEntityServer linked template write authorization', () => {
    it('refuses prompt write when caller lacks prompt entity permission', async () => {
        const caller = { ID: '11111111-1111-1111-1111-111111111111', Type: 'User', IsActive: true, UserRoles: [] } as unknown as UserInfo;
        const prompt = makePrompt(caller, false, []);
        expect(await prompt.Save()).toBe(false);
        expect(prompt.CheckPermissions).toHaveBeenCalledWith(EntityPermissionType.Create, false);
    });

    it('refuses linked template content write for non-Developer/non-Owner user', async () => {
        const caller = {
            ID: '11111111-1111-1111-1111-111111111111',
            Type: 'User',
            IsActive: true,
            UserRoles: [{ RoleID: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' }],
        } as unknown as UserInfo;
        const prompt = makePrompt(caller, true, [{ ID: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', Name: 'UI' }]);
        expect(await prompt.Save()).toBe(false);
    });
});

describe('MJAIPromptEntityServer RootTemplateCategoryID transaction & multi-provider hygiene', () => {
    it('rolls back managed transaction and leaves RootTemplateCategoryID uncached when super.Save fails', async () => {
        const prevCached = MJAIPromptEntityServer.RootTemplateCategoryID;
        MJAIPromptEntityServer.RootTemplateCategoryID = null;
        try {
            const owner = { ID: '11111111-1111-1111-1111-111111111111', Type: 'Owner', IsActive: true, UserRoles: [] } as unknown as UserInfo;
            const prompt = Object.create(MJAIPromptEntityServer.prototype) as MJAIPromptEntityServer;
            const provider = {
                Roles: [],
                inTransaction: false,
                BeginTransaction: vi.fn().mockImplementation(async () => { provider.inTransaction = true; }),
                CommitTransaction: vi.fn().mockImplementation(async () => { provider.inTransaction = false; }),
                RollbackTransaction: vi.fn().mockImplementation(async () => { provider.inTransaction = false; }),
                GetEntityObject: vi.fn().mockResolvedValue({
                    ID: 'cat-rolled-back',
                    NewRecord: vi.fn(),
                    Save: vi.fn().mockResolvedValue(true),
                }),
            };
            Object.defineProperty(prompt, 'ProviderToUse', { value: provider, configurable: true });
            Object.defineProperty(prompt, 'ContextCurrentUser', { value: owner, configurable: true });
            Object.defineProperty(prompt, 'TransactionGroup', { value: null, configurable: true });
            Object.defineProperty(prompt, 'IsSaved', { value: false, configurable: true });
            Object.defineProperty(prompt, 'TemplateID', { value: null, writable: true, configurable: true });
            Object.defineProperty(prompt, 'TemplateText', { value: 'Hello {{ name }}', writable: true, configurable: true });
            Object.defineProperty(prompt, 'CheckPermissions', { value: vi.fn().mockReturnValue(true), configurable: true });
            Object.defineProperty(prompt, 'saveLinkedContent', {
                value: async () => {
                    await (prompt as unknown as { createRootTemplateCategory: (n: string) => Promise<string> }).createRootTemplateCategory('MJ: AI Prompts');
                    return true;
                },
                configurable: true,
            });
            const baseSaveSpy = vi.spyOn(Object.getPrototypeOf(MJAIPromptEntityServer.prototype), 'Save').mockResolvedValue(false);
            try {
                expect(await prompt.Save()).toBe(false);
                expect(provider.BeginTransaction).toHaveBeenCalledTimes(1);
                expect(provider.RollbackTransaction).toHaveBeenCalledTimes(1);
                expect(provider.CommitTransaction).not.toHaveBeenCalled();
                expect(MJAIPromptEntityServer.RootTemplateCategoryID).toBeNull();
            } finally {
                baseSaveSpy.mockRestore();
            }
        } finally {
            MJAIPromptEntityServer.RootTemplateCategoryID = prevCached;
        }
    });

    it('does not publish RootTemplateCategoryID after nested CommitTransaction while outer transaction remains open', async () => {
        const prevCached = MJAIPromptEntityServer.RootTemplateCategoryID;
        MJAIPromptEntityServer.RootTemplateCategoryID = null;
        try {
            const owner = { ID: '11111111-1111-1111-1111-111111111111', Type: 'Owner', IsActive: true, UserRoles: [] } as unknown as UserInfo;
            const prompt = Object.create(MJAIPromptEntityServer.prototype) as MJAIPromptEntityServer;
            const provider = {
                Roles: [],
                inTransaction: true,
                BeginTransaction: vi.fn().mockResolvedValue(undefined),
                CommitTransaction: vi.fn().mockResolvedValue(undefined),
                RollbackTransaction: vi.fn().mockResolvedValue(undefined),
                GetEntityObject: vi.fn().mockResolvedValue({
                    ID: 'cat-nested-tx',
                    NewRecord: vi.fn(),
                    Save: vi.fn().mockResolvedValue(true),
                }),
            };
            Object.defineProperty(prompt, 'ProviderToUse', { value: provider, configurable: true });
            Object.defineProperty(prompt, 'ContextCurrentUser', { value: owner, configurable: true });
            Object.defineProperty(prompt, 'TransactionGroup', { value: null, configurable: true });
            Object.defineProperty(prompt, 'IsSaved', { value: false, configurable: true });
            Object.defineProperty(prompt, 'TemplateID', { value: null, writable: true, configurable: true });
            Object.defineProperty(prompt, 'TemplateText', { value: 'Hello {{ name }}', writable: true, configurable: true });
            Object.defineProperty(prompt, 'CheckPermissions', { value: vi.fn().mockReturnValue(true), configurable: true });
            Object.defineProperty(prompt, 'saveLinkedContent', {
                value: async () => {
                    await (prompt as unknown as { createRootTemplateCategory: (n: string) => Promise<string> }).createRootTemplateCategory('MJ: AI Prompts');
                    return true;
                },
                configurable: true,
            });
            const baseSaveSpy = vi.spyOn(Object.getPrototypeOf(MJAIPromptEntityServer.prototype), 'Save').mockResolvedValue(true);
            try {
                expect(await prompt.Save()).toBe(true);
                expect(provider.CommitTransaction).toHaveBeenCalledTimes(1);
                expect(MJAIPromptEntityServer.RootTemplateCategoryID).toBeNull();
            } finally {
                baseSaveSpy.mockRestore();
            }
        } finally {
            MJAIPromptEntityServer.RootTemplateCategoryID = prevCached;
        }
    });

    it('isolates cached RootTemplateCategoryID per provider instance across separate databases', async () => {
        const prevCached = MJAIPromptEntityServer.RootTemplateCategoryID;
        MJAIPromptEntityServer.RootTemplateCategoryID = null;
        try {
            const owner = { ID: '11111111-1111-1111-1111-111111111111', Type: 'Owner', IsActive: true, UserRoles: [] } as unknown as UserInfo;
            const makeBoundPrompt = (catID: string) => {
                const provider = { Roles: [], inTransaction: false };
                const rv = { RunView: vi.fn().mockResolvedValue({ Success: true, Results: [{ ID: catID }] }) };
                const p = Object.create(MJAIPromptEntityServer.prototype) as MJAIPromptEntityServer;
                Object.defineProperty(p, 'ProviderToUse', { value: provider, configurable: true });
                Object.defineProperty(p, 'RunViewProviderToUse', { value: rv, configurable: true });
                Object.defineProperty(p, 'ContextCurrentUser', { value: owner, configurable: true });
                Object.defineProperty(p, 'TransactionGroup', { value: null, configurable: true });
                Object.defineProperty(p, 'EntityInfo', { value: { Settings: [] }, configurable: true });
                return { p, rv };
            };

            const a = makeBoundPrompt('cat-db-a');
            const b = makeBoundPrompt('cat-db-b');

            const idA = await (a.p as unknown as { getOrCreateRootTemplateCategoryID: () => Promise<string> }).getOrCreateRootTemplateCategoryID();
            const idB = await (b.p as unknown as { getOrCreateRootTemplateCategoryID: () => Promise<string> }).getOrCreateRootTemplateCategoryID();
            expect(idA).toBe('cat-db-a');
            expect(idB).toBe('cat-db-b');
            expect(a.rv.RunView).toHaveBeenCalledTimes(1);
            expect(b.rv.RunView).toHaveBeenCalledTimes(1);

            // Explicit non-null setter override must take precedence on bound lookups until cleared
            MJAIPromptEntityServer.RootTemplateCategoryID = 'preset-category-id';
            const overriddenA = await (a.p as unknown as { getOrCreateRootTemplateCategoryID: () => Promise<string> }).getOrCreateRootTemplateCategoryID();
            expect(overriddenA).toBe('preset-category-id');
        } finally {
            MJAIPromptEntityServer.RootTemplateCategoryID = prevCached;
        }
    });
});

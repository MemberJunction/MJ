import { describe, it, expect, vi } from 'vitest';
import { EntityInfo, EntityPermissionType, EntitySaveOptions, UserInfo } from '@memberjunction/core';
import { MJAIPromptEntityServer } from '../custom/MJAIPromptEntityServer.server.js';

const saveOptions = (overrides: Partial<EntitySaveOptions>): EntitySaveOptions => Object.assign(new EntitySaveOptions(), overrides);

vi.mock('../custom/template-extraction', () => ({ RunTemplateExtractionPipeline: vi.fn() }));
vi.mock('@memberjunction/core-entities', () => ({ MJTemplateContentEntity: class {} }));
vi.mock('@memberjunction/ai-core-plus', () => ({
    MJAIPromptEntityExtended: class {
        RegisterResultHistoryEntry = vi.fn();
        async Save() { return false; }
    },
}));

function prompt(saved: boolean, allowed: boolean, type = 'Owner') {
    const record: MJAIPromptEntityServer = Reflect.construct(MJAIPromptEntityServer, []);
    const tx = { Commit: vi.fn(), Rollback: vi.fn() };
    const provider = { Roles: [], GetEntityObject: vi.fn(), BeginEntityTransaction: vi.fn(async () => tx) };
    const check = vi.fn((_type: EntityPermissionType, throwError?: boolean) => {
        if (!allowed && throwError) {
            throw new Error('User does NOT have permission to write MJ: AI Prompts records.');
        }
        return allowed;
    });
    Object.assign(record, {
        IsSaved: saved, TemplateID: saved ? 'existing' : null, TemplateText: 'body', TemplateTextDirty: true,
        ProviderToUse: provider, RunViewProviderToUse: { RunView: vi.fn() },
        ContextCurrentUser: { ID: 'caller', Type: type }, CheckPermissions: check,
    });
    return { record, provider, check, tx };
}

describe('linked prompt writes', () => {
    it.each([true, false])('checks permission before linked records without throwing on saved=%s', async saved => {
        const { record, provider, check } = prompt(saved, false);
        expect(await record.Save()).toBe(false);
        expect(check).toHaveBeenCalledWith(saved ? EntityPermissionType.Update : EntityPermissionType.Create, false);
        expect(provider.BeginEntityTransaction).not.toHaveBeenCalled();
        expect(provider.GetEntityObject).not.toHaveBeenCalled();
        expect(record.RunViewProviderToUse.RunView).not.toHaveBeenCalled();
    });

    it('checks operation-specific template content permission (create vs update) before starting a transaction', async () => {
        const updateOnlyRoleId = '11111111-1111-4111-8111-111111111111';
        const createOnlyRoleId = '22222222-2222-4222-8222-222222222222';
        const templateContentsEntity = new EntityInfo({
            ID: '33333333-3333-4333-8333-333333333333',
            Name: 'MJ: Template Contents',
            AllowCreateAPI: true,
            AllowUpdateAPI: true,
            AllowDeleteAPI: true,
            Permissions: [
                { RoleID: updateOnlyRoleId, CanRead: true, CanCreate: false, CanUpdate: true, CanDelete: false, Type: 'Allow' },
                { RoleID: createOnlyRoleId, CanRead: true, CanCreate: true, CanUpdate: false, CanDelete: false, Type: 'Allow' },
            ],
        });

        const createPrompt = prompt(false, true, 'User');
        createPrompt.record.ContextCurrentUser = new UserInfo(undefined, {
            ID: 'caller', Type: 'User', IsActive: true,
            UserRoles: [{ UserID: 'caller', RoleID: updateOnlyRoleId, Role: 'Updater' }],
        });
        Object.assign(createPrompt.provider, {
            Roles: [{ ID: updateOnlyRoleId, Name: 'Updater' }],
            EntityByName: (name: string) => name === 'MJ: Template Contents' ? templateContentsEntity : undefined,
        });
        expect(await createPrompt.record.Save()).toBe(false);
        expect(createPrompt.provider.BeginEntityTransaction).not.toHaveBeenCalled();

        const updatePrompt = prompt(true, true, 'User');
        updatePrompt.record.ContextCurrentUser = new UserInfo(undefined, {
            ID: 'caller', Type: 'User', IsActive: true,
            UserRoles: [{ UserID: 'caller', RoleID: createOnlyRoleId, Role: 'Creator' }],
        });
        Object.assign(updatePrompt.provider, {
            Roles: [{ ID: createOnlyRoleId, Name: 'Creator' }],
            EntityByName: (name: string) => name === 'MJ: Template Contents' ? templateContentsEntity : undefined,
        });
        expect(await updatePrompt.record.Save()).toBe(false);
        expect(updatePrompt.provider.BeginEntityTransaction).not.toHaveBeenCalled();
    });

    it('requires linked write eligibility before creating a category', async () => {
        const { record, provider } = prompt(false, true, 'User');
        expect(await record.Save(saveOptions({ ReplayOnly: true }))).toBe(false);
        expect(provider.GetEntityObject).not.toHaveBeenCalled();
        expect(provider.BeginEntityTransaction).not.toHaveBeenCalled();
    });

    it('rolls back linked creation when the final prompt save fails', async () => {
        const { record, tx } = prompt(false, true);
        Object.assign(record, { CreateLinkedTemplateAndTemplateContents: async () => ({ ID: 'new-template' }) });
        expect(await record.Save()).toBe(false);
        expect(tx.Rollback).toHaveBeenCalledOnce();
        expect(tx.Commit).not.toHaveBeenCalled();
        expect(record.TemplateID).toBeNull();
    });
});

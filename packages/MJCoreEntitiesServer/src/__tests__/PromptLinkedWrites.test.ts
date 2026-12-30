import { describe, it, expect, vi } from 'vitest';
import { EntityPermissionType , EntitySaveOptions } from '@memberjunction/core';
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
    const check = vi.fn(() => allowed);
    Object.assign(record, {
        IsSaved: saved, TemplateID: saved ? 'existing' : null, TemplateText: 'body', TemplateTextDirty: true,
        ProviderToUse: provider, RunViewProviderToUse: { RunView: vi.fn() },
        ContextCurrentUser: { ID: 'caller', Type: type }, CheckPermissions: check,
    });
    return { record, provider, check, tx };
}

describe('linked prompt writes', () => {
    it.each([true, false])('checks permission before linked records on saved=%s', async saved => {
        const { record, provider, check } = prompt(saved, false);
        expect(await record.Save()).toBe(false);
        expect(check).toHaveBeenCalledWith(saved ? EntityPermissionType.Update : EntityPermissionType.Create, true);
        expect(provider.BeginEntityTransaction).not.toHaveBeenCalled();
        expect(provider.GetEntityObject).not.toHaveBeenCalled();
        expect(record.RunViewProviderToUse.RunView).not.toHaveBeenCalled();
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

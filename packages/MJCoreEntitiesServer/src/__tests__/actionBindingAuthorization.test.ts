import { MJEntityActionFilterEntityServer } from '../custom/MJEntityActionFilterEntityServer.server';
import { MJEntityActionInvocationEntityServer } from '../custom/MJEntityActionInvocationEntityServer.server';
import { MJAIAgentSkillEntityServer } from '../custom/MJAIAgentSkillEntityServer.server';
import { MJAISkillActionEntityServer } from '../custom/MJAISkillActionEntityServer.server';
import { beforeEach, expect, it, vi } from 'vitest';
import { RunView, DatabaseProviderBase , EntitySaveOptions } from '@memberjunction/core';
import { MJAIAgentActionEntityServer } from '../custom/MJAIAgentActionEntityServer.server';
import { MJAIAgentStepEntityServer } from '../custom/MJAIAgentStepEntityServer.server';
import { MJEntityActionEntityServer } from '../custom/MJEntityActionEntityServer.server';

const saveOptions = (overrides: Partial<EntitySaveOptions>): EntitySaveOptions => Object.assign(new EntitySaveOptions(), overrides);

const { check, binding } = vi.hoisted(() => ({
    check: vi.fn(),
    binding: class {
        ActionID = 'aaaaaaaa-aaaa-4000-8000-aaaaaaaaaaaa';
        EntityActionID = 'parent';
        SkillID = 'skill';
        AgentID = 'agent';
        RegisterResultHistoryEntry = vi.fn();
        async Save() { return (await this.ValidateAsync()).Success; }
        async Delete() { return true; }
        Status = 'Active';
        IsSaved = false;
        ContextCurrentUser = { ID: 'developer', IsActive: true, IsOwner: false };
        ProviderToUse = Object.create(DatabaseProviderBase.prototype);
        FieldIsDirty = (name: string, ...fields: string[]) => [name, ...fields].includes('Status');
        async ValidateAsync() { return { Success: true, Errors: [] }; }
    },
}));
vi.mock('@memberjunction/core-entities', () => ({ MJAIAgentActionEntity: binding, MJEntityActionFilterEntity: binding, MJEntityActionInvocationEntity: binding, MJAIAgentSkillEntity: binding, MJAISkillActionEntity: binding, MJAIAgentStepEntity: binding }));
vi.mock('@memberjunction/actions-base', () => ({ CheckActionRunAuthorization: check, MJEntityActionEntityExtended: binding }));
vi.mock('@memberjunction/generic-database-provider', () => ({ UserCache: { Instance: { GetSystemUser: () => ({ ID: 'system' }) } } }));
const { edit, read } = vi.hoisted(() => ({ edit: vi.fn(), read: vi.fn() }));
vi.mock('@memberjunction/ai-engine-base', () => ({ AIAgentPermissionHelper: { HasPermission: edit } }));
beforeEach(() => {
    check.mockReset().mockResolvedValue({ Reason: 'denied' });
    edit.mockReset().mockResolvedValue(true);
    read.mockReset().mockResolvedValue({ Success: true, Results: [{ ID: 'parent', ActionID: 'first' }] });
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue(Object.assign(new RunView(), { RunView: read }));
});

for (const Entity of [MJAIAgentActionEntityServer, MJAIAgentStepEntityServer, MJEntityActionEntityServer]) {
    it.each([false, true])('refuses unauthorized developer binding on ' + Entity.name + ' (existing=%s)', async IsSaved => {
        const row = Reflect.construct(Entity, []) as InstanceType<typeof Entity>;
        Object.assign(row, { IsSaved });
        const result = await row.ValidateAsync();
        expect(result.Success).toBe(false);
        expect(check).toHaveBeenCalledWith([row.ActionID], row.ContextCurrentUser, row.ProviderToUse, { ID: 'system' });
    });
}

for (const Entity of [MJAISkillActionEntityServer, MJAIAgentSkillEntityServer, MJEntityActionInvocationEntityServer, MJEntityActionFilterEntityServer]) {
    it.each([{ ReplayOnly: true }, { SkipAsyncValidation: true }])('rechecks ' + Entity.name + ' on %j', async options => {
        const row = Reflect.construct(Entity, []) as InstanceType<typeof Entity>;
        expect(row.DefaultSkipAsyncValidation).toBe(false);
        expect(await row.Save(saveOptions(options))).toBe(false);
        expect(check).toHaveBeenCalledOnce();
    });

    it.each(['owner', 'system'])('allows a privileged %s to save ' + Entity.name, async ID => {
        const row = Reflect.construct(Entity, []) as InstanceType<typeof Entity>;
        Object.assign(row, { ContextCurrentUser: { ID, IsOwner: ID === 'owner', IsActive: true } });
        expect(await row.Save()).toBe(true);
        expect(check).not.toHaveBeenCalled();
        expect(read).not.toHaveBeenCalled();
    });
}

it.each(['ActionID', 'ExposeToModel', 'SkillID'])('checks skill action changes to %s', async field => {
    const row = Reflect.construct(MJAISkillActionEntityServer, []) as MJAISkillActionEntityServer;
    Object.assign(row, { IsSaved: true, FieldIsDirty: (...names: string[]) => names.includes(field) });
    expect((await row.ValidateAsync()).Success).toBe(false);
    check.mockResolvedValue(null);
    expect(await row.Save()).toBe(true);
});

it.each(['AgentID', 'SkillID', 'Status'])('checks all skill actions when changing %s', async field => {
    const row = Reflect.construct(MJAIAgentSkillEntityServer, []) as MJAIAgentSkillEntityServer;
    Object.assign(row, { IsSaved: true, FieldIsDirty: (...names: string[]) => names.includes(field) });
    read.mockResolvedValue({ Success: true, Results: [{ ActionID: 'first' }, { ActionID: 'second' }] });
    expect(await row.Save()).toBe(false);
    expect(edit).toHaveBeenCalledWith(row.AgentID, row.ContextCurrentUser, 'edit');
    expect(read).toHaveBeenCalledWith(expect.objectContaining({ EntityName: 'MJ: AI Skill Actions', ExtraFilter: "SkillID='skill'" }), { ID: 'system' });
    expect(check).toHaveBeenCalledWith(['first', 'second'], row.ContextCurrentUser, row.ProviderToUse, { ID: 'system' });
    check.mockResolvedValue(null);
    expect(await row.Save()).toBe(true);
});

it('requires agent edit permission and a complete skill lookup', async () => {
    const row = Reflect.construct(MJAIAgentSkillEntityServer, []) as MJAIAgentSkillEntityServer;
    check.mockResolvedValue(null);
    edit.mockResolvedValueOnce(false);
    expect(await row.Save()).toBe(false);
    read.mockResolvedValueOnce({ Success: false, Results: [] });
    expect(await row.Save()).toBe(false);
    read.mockResolvedValueOnce({ Success: true, TotalRowCount: 2, Results: [{ ActionID: 'first' }] });
    expect(await row.Save()).toBe(false);
    read.mockResolvedValueOnce({ Success: true, Results: [] });
    expect(await row.Save()).toBe(true);
});

for (const Entity of [MJEntityActionInvocationEntityServer, MJEntityActionFilterEntityServer]) {
    it.each([false, true])('checks the parent before saving ' + Entity.name + ' existing=%s', async IsSaved => {
        const row = Reflect.construct(Entity, []) as InstanceType<typeof Entity>;
        Object.assign(row, { IsSaved });
        expect(await row.Save()).toBe(false);
        expect(read).toHaveBeenCalledWith(expect.objectContaining({ EntityName: 'MJ: Entity Actions' }), { ID: 'system' });
        expect(check).toHaveBeenCalledWith(['first'], row.ContextCurrentUser, row.ProviderToUse, { ID: 'system' });
        check.mockResolvedValue(null);
        expect(await row.Save()).toBe(true);
    });
    it('fails closed for missing and unauthorized parents on ' + Entity.name, async () => {
        const row = Reflect.construct(Entity, []) as InstanceType<typeof Entity>;
        expect(await row.Delete()).toBe(false);
        check.mockResolvedValue(null);
        expect(await row.Delete()).toBe(true);
        read.mockResolvedValue({ Success: true, Results: [] });
        expect(await row.Delete()).toBe(false);
        expect(await row.Save()).toBe(false);
        read.mockRejectedValue(new Error('unavailable'));
        expect(await row.Delete()).toBe(false);
    });
    it('requires both parents when moving ' + Entity.name, async () => {
        const row = Reflect.construct(Entity, []) as InstanceType<typeof Entity>;
        Object.assign(row, { IsSaved: true, FieldIsDirty: () => true, GetFieldByName: () => ({ OldValue: 'prior' }) });
        check.mockResolvedValue(null);
        expect(await row.Save()).toBe(false);
        read.mockResolvedValue({ Success: true, Results: [{ ID: 'prior', ActionID: 'old' }, { ID: 'parent', ActionID: 'new' }] });
        expect(await row.Save()).toBe(true);
        expect(check).toHaveBeenCalledWith(['old', 'new'], row.ContextCurrentUser, row.ProviderToUse, { ID: 'system' });
    });
}

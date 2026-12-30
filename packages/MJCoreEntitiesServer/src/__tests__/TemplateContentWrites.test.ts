import { EntitySaveOptions } from '@memberjunction/core';
import { describe, expect, it, vi } from 'vitest';
import { MJTemplateContentEntityServer } from '../custom/MJTemplateContentEntityServer.server.js';

const saveOptions = (overrides: Partial<EntitySaveOptions>): EntitySaveOptions => Object.assign(new EntitySaveOptions(), overrides);

vi.mock('../custom/template-extraction', () => ({ RunTemplateExtractionPipeline: vi.fn() }));
vi.mock('@memberjunction/core-entities', () => ({
    MJTemplateContentEntity: class {
        Validate() { return { Success: true, Errors: [] }; }
        RegisterResultHistoryEntry = vi.fn();
        Delete() { return Promise.resolve(true); }
    },
}));

function content(type: string, roleID = '') {
    const record: MJTemplateContentEntityServer = Reflect.construct(MJTemplateContentEntityServer, []);
    return Object.assign(record, {
        ContextCurrentUser: type ? { ID: 'author', Type: type, UserRoles: [{ RoleID: roleID, Role: 'Developer' }] } : null,
        ProviderToUse: {
            BeginTransaction: vi.fn(),
            Roles: [{ ID: 'DEV', Name: 'Developer' }, { ID: 'ADMIN', Name: 'Agent Administrator' }],
        },
    });
}

describe('template content writes', () => {
    it.each(['User', ''])('rejects unauthorized or missing callers before extraction (%#)', async type => {
        const row = content(type, 'unrelated');
        for (const saved of [false, true]) {
            Object.assign(row, { IsSaved: saved, TemplateID: 'another' });
            expect(row.Validate().Success).toBe(false);
            expect(await row.Save()).toBe(false);
            expect(await row.Save(saveOptions({ ReplayOnly: true }))).toBe(false);
            expect(await row.Delete()).toBe(false);
        }
        expect(row.ProviderToUse.BeginTransaction).not.toHaveBeenCalled();
    });

    it.each([['Owner ', ''], ['User', 'dev'], ['User', 'admin']])('accepts canonical role IDs or ownership (%#)', async (type, role) => {
        const row = content(type, role);
        expect(row.Validate().Success).toBe(true);
        expect(await row.Delete()).toBe(true);
    });

    it('honors MJ: Template Contents entity permission metadata for custom roles while ignoring UI-only grants', async () => {
        const uiRoleId = '11111111-1111-4111-8111-111111111111';
        const customEditorId = '22222222-2222-4222-8222-222222222222';
        const customViewerId = '33333333-3333-4333-8333-333333333333';

        const makePermissions = (user: { UserRoles?: Array<{ RoleID?: string }> }) => {
            const ids = new Set((user.UserRoles ?? []).map(r => r.RoleID));
            const hasUI = ids.has(uiRoleId);
            const hasEditor = ids.has(customEditorId);
            return {
                CanCreate: hasEditor,
                CanUpdate: hasUI || hasEditor,
                CanDelete: hasUI,
            };
        };
        const entityStub = { GetUserPermisions: makePermissions };

        // Default-install ordinary user holding only the shipped UI role (which has Update/Delete on MJ: Template Contents) is refused.
        const uiOnly = content('User', uiRoleId);
        uiOnly.ContextCurrentUser.UserRoles = [{ RoleID: uiRoleId, Role: 'UI' }];
        uiOnly.ProviderToUse.Roles = [{ ID: uiRoleId, Name: 'UI' }, { ID: customEditorId, Name: 'Template Editor' }];
        uiOnly.ProviderToUse.EntityByName = (name: string) => name === 'MJ: Template Contents' ? entityStub : undefined;
        Object.assign(uiOnly, { IsSaved: true });
        expect(uiOnly.Validate().Success).toBe(false);
        expect(await uiOnly.Save()).toBe(false);
        expect(await uiOnly.Delete()).toBe(false);

        // User holding UI + a read-only custom role is still refused.
        const uiPlusViewer = content('User', uiRoleId);
        uiPlusViewer.ContextCurrentUser.UserRoles = [
            { RoleID: uiRoleId, Role: 'UI' },
            { RoleID: customViewerId, Role: 'Analyst' },
        ];
        uiPlusViewer.ProviderToUse.Roles = [{ ID: uiRoleId, Name: 'UI' }, { ID: customViewerId, Name: 'Analyst' }];
        uiPlusViewer.ProviderToUse.EntityByName = (name: string) => name === 'MJ: Template Contents' ? entityStub : undefined;
        Object.assign(uiPlusViewer, { IsSaved: true });
        expect(uiPlusViewer.Validate().Success).toBe(false);
        expect(await uiPlusViewer.Delete()).toBe(false);

        // User holding UI + a custom role explicitly granted Create/Update (not Delete) may create/update but not delete.
        const uiPlusEditor = content('User', customEditorId);
        uiPlusEditor.ContextCurrentUser.UserRoles = [
            { RoleID: uiRoleId, Role: 'UI' },
            { RoleID: customEditorId, Role: 'Template Editor' },
        ];
        uiPlusEditor.ProviderToUse.Roles = [{ ID: uiRoleId, Name: 'UI' }, { ID: customEditorId, Name: 'Template Editor' }];
        uiPlusEditor.ProviderToUse.EntityByName = (name: string) => name === 'MJ: Template Contents' ? entityStub : undefined;
        Object.assign(uiPlusEditor, { IsSaved: true });
        expect(uiPlusEditor.Validate().Success).toBe(true);
        expect(await uiPlusEditor.Delete()).toBe(false);
    });
});

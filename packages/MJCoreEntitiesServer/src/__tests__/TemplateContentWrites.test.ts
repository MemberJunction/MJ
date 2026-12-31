import { EntityInfo, EntitySaveOptions, UserInfo } from '@memberjunction/core';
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

function makeRealUser(type: string, roles: Array<{ RoleID: string; Role: string }>): UserInfo {
    return new UserInfo(undefined, {
        ID: 'author',
        Type: type,
        IsActive: true,
        UserRoles: roles.map(r => ({ UserID: 'author', RoleID: r.RoleID, Role: r.Role })),
    });
}

function content(type: string, roleID = '') {
    const record: MJTemplateContentEntityServer = Reflect.construct(MJTemplateContentEntityServer, []);
    return Object.assign(record, {
        ContextCurrentUser: type ? makeRealUser(type, [{ RoleID: roleID, Role: 'Developer' }]) : null,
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

    it('honors MJ: Template Contents entity permission metadata for real UserInfo instances while ignoring UI-only grants', async () => {
        const uiRoleId = '11111111-1111-4111-8111-111111111111';
        const devRoleId = '22222222-2222-4222-8222-222222222222';
        const integrationRoleId = '33333333-3333-4333-8333-333333333333';
        const customEditorId = '44444444-4444-4444-8444-444444444444';
        const customViewerId = '55555555-5555-4555-8555-555555555555';

        const roles = [
            { ID: uiRoleId, Name: 'UI' },
            { ID: devRoleId, Name: 'Developer' },
            { ID: integrationRoleId, Name: 'Integration' },
            { ID: customEditorId, Name: 'Template Editor' },
            { ID: customViewerId, Name: 'Analyst' },
        ];
        const templateContentsEntity = new EntityInfo({
            ID: '66666666-6666-4666-8666-666666666666',
            Name: 'MJ: Template Contents',
            AllowCreateAPI: true,
            AllowUpdateAPI: true,
            AllowDeleteAPI: true,
            Permissions: [
                { RoleID: uiRoleId, CanRead: true, CanCreate: false, CanUpdate: true, CanDelete: true, Type: 'Allow' },
                { RoleID: devRoleId, CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: true, Type: 'Allow' },
                { RoleID: integrationRoleId, CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: true, Type: 'Allow' },
                { RoleID: customEditorId, CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: false, Type: 'Allow' },
                { RoleID: customViewerId, CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false, Type: 'Allow' },
            ],
        });
        const makeRow = (userRoles: Array<{ RoleID: string; Role: string }>) => {
            const record = content('User');
            record.ContextCurrentUser = makeRealUser('User', userRoles);
            record.ProviderToUse.Roles = roles;
            (record.ProviderToUse as Record<string, unknown>).EntityByName = (name: string) =>
                name === 'MJ: Template Contents' ? templateContentsEntity : undefined;
            Object.assign(record, { IsSaved: true });
            return record;
        };

        // Default-install ordinary user holding only the shipped UI role is refused.
        const uiOnly = makeRow([{ RoleID: uiRoleId, Role: 'UI' }]);
        expect(uiOnly.Validate().Success).toBe(false);
        expect(await uiOnly.Save()).toBe(false);
        expect(await uiOnly.Delete()).toBe(false);

        // User holding UI + a read-only custom role is still refused.
        const uiPlusViewer = makeRow([{ RoleID: uiRoleId, Role: 'UI' }, { RoleID: customViewerId, Role: 'Analyst' }]);
        expect(uiPlusViewer.Validate().Success).toBe(false);
        expect(await uiPlusViewer.Delete()).toBe(false);

        // Developer, UI + Developer, and Integration real UserInfo instances succeed without throwing on getter-only UserRoles.
        for (const roleList of [
            [{ RoleID: devRoleId, Role: 'Developer' }],
            [{ RoleID: uiRoleId, Role: 'UI' }, { RoleID: devRoleId, Role: 'Developer' }],
            [{ RoleID: integrationRoleId, Role: 'Integration' }],
        ]) {
            const row = makeRow(roleList);
            expect(row.Validate().Success).toBe(true);
            expect(await row.Delete()).toBe(true);
        }

        // User holding UI + a custom role explicitly granted Create/Update (not Delete) may create/update but not delete.
        const uiPlusEditor = makeRow([{ RoleID: uiRoleId, Role: 'UI' }, { RoleID: customEditorId, Role: 'Template Editor' }]);
        expect(uiPlusEditor.Validate().Success).toBe(true);
        expect(await uiPlusEditor.Delete()).toBe(false);
    });
});

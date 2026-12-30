import { describe, expect, it, vi } from 'vitest';
import { MJTemplateContentEntityServer } from '../custom/MJTemplateContentEntityServer.server.js';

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
            expect(await row.Save({ ReplayOnly: true })).toBe(false);
            expect(await row.Delete()).toBe(false);
        }
        expect(row.ProviderToUse.BeginTransaction).not.toHaveBeenCalled();
    });

    it.each([['Owner ', ''], ['User', 'dev'], ['User', 'admin']])('accepts canonical role IDs or ownership (%#)', async (type, role) => {
        const row = content(type, role);
        expect(row.Validate().Success).toBe(true);
        expect(await row.Delete()).toBe(true);
    });

    it('honors MJ: Template Contents entity permission metadata for custom roles', async () => {
        const row = content('User', 'custom-template-editor');
        row.ProviderToUse.EntityByName = (name: string) =>
            name === 'MJ: Template Contents'
                ? { GetUserPermisions: () => ({ CanCreate: true, CanUpdate: true, CanDelete: false }) }
                : undefined;
        expect(row.Validate().Success).toBe(true);
        expect(await row.Delete()).toBe(false);

        row.ProviderToUse.EntityByName = (name: string) =>
            name === 'MJ: Template Contents'
                ? { GetUserPermisions: () => ({ CanCreate: false, CanUpdate: false, CanDelete: false }) }
                : undefined;
        expect(row.Validate().Success).toBe(false);
    });
});

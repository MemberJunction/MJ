import { EntitySaveOptions } from '@memberjunction/core';
import { describe, expect, it, vi } from 'vitest';
import { MJAPIKeyScopeEntityServer } from '../custom/MJAPIKeyScopeEntityServer.server.js';
import { ValidateScopeRuleRowFilter } from '../custom/rowFilterValidation.js';

const saveOptions = (overrides: Partial<EntitySaveOptions>): EntitySaveOptions => Object.assign(new EntitySaveOptions(), overrides);

vi.mock('../custom/rowFilterValidation.js', () => ({
    ValidateScopeRuleRowFilter: vi.fn(async () => []),
    ToValidationErrors: vi.fn(() => []),
}));
vi.mock('@memberjunction/core-entities', () => ({
    MJAPIKeyScopeEntity: class {
        ValidateAsync() { return Promise.resolve({ Success: true, Errors: [] }); }
        async Save(options: { SkipAsyncValidation: boolean }) {
            return options.SkipAsyncValidation || (await this.ValidateAsync()).Success;
        }
        Delete() { return Promise.resolve(true); }
        RegisterResultHistoryEntry = vi.fn();
    },
}));

const user = 'aaaaaaaa-0000-4000-8000-000000000001';
const key = 'bbbbbbbb-0000-4000-8000-000000000002';
const scope = 'cccccccc-0000-4000-8000-000000000003';
const id = 'dddddddd-0000-4000-8000-000000000004';

function rule(path = 'entity:read', owner = user, type = 'User') {
    const entity: MJAPIKeyScopeEntityServer = Reflect.construct(MJAPIKeyScopeEntityServer, []);
    const stored = { ID: id, APIKeyID: key, ScopeID: scope, ResourcePattern: 'Contacts', Priority: 1 };
    const rows = new Map<string, object>([
        ['MJ: API Keys', { ID: key, UserID: owner }],
        ['MJ: API Scopes', { ID: scope, FullPath: path, IsActive: true }],
        ['MJ: API Key Scopes', stored],
    ]);
    const allowed = vi.fn(() => true);
    const record = Object.assign(entity, {
        ...stored, Scope: 'entity:read', IsSaved: false,
        ContextCurrentUser: { ID: user, Type: type },
        ProviderToUse: {
            GetEntityObject: async (name: string) => ({ ...rows.get(name), Load: async () => rows.has(name) }),
            EntityByName: () => ({ GetUserPermisions: () => ({ CanRead: allowed() }) }),
        },
    });
    return { record, rows, stored, allowed };
}

describe('API key scope authorization', () => {
    it.each(['full_access', 'admin:write', 'agent:execute', 'unrecognized'])('rejects %s despite the posted scope label', async path => {
        const { record } = rule(path);
        expect(await record.Save(saveOptions({ SkipAsyncValidation: true }))).toBe(false);
        expect(await record.Save(saveOptions({ ReplayOnly: true }))).toBe(false);
    });

    it('refuses grants and removal of restrictions on another key', async () => {
        const { record } = rule('entity:read', id);
        expect(await record.Save()).toBe(false);
        expect(await record.Delete()).toBe(false);
    });

    it.each([{ PatternType: 'Exclude' }, { ResourcePattern: '*' }, { ResourcePattern: 'Contacts,Users' }])(
        'refuses grants beyond the checked resource (%#)', async change => {
            const { record } = rule();
            Object.assign(record, change);
            expect(await record.Save()).toBe(false);
        });

    it('requires caller read permission and active metadata', async () => {
        const { record, allowed, rows } = rule();
        expect(await record.Save()).toBe(true);
        allowed.mockReturnValueOnce(false);
        expect(await record.Save()).toBe(false);
        rows.delete('MJ: API Scopes');
        expect(await record.Save()).toBe(false);
    });

    it.each([{ APIKeyID: user }, { ScopeID: user }, { RowFilterID: user }, { IsDeny: true }, { PatternType: 'Exclude' }])(
        'prevents moving or weakening persisted rules (%#)', async change => {
            const { record, rows, stored } = rule();
            Object.assign(record, { IsSaved: true });
            rows.set('MJ: API Key Scopes', { ...stored, ...change });
            expect(await record.Save()).toBe(false);
            expect(await record.Delete()).toBe(false);
        });

    it('keeps row-filter compatibility validation for Owners including replay', async () => {
        const { record } = rule('full_access', id, 'Owner');
        expect(await record.Save()).toBe(true);
        vi.mocked(ValidateScopeRuleRowFilter).mockResolvedValueOnce(['incompatible rules']);
        expect(await record.Save(saveOptions({ ReplayOnly: true }))).toBe(false);
    });
});

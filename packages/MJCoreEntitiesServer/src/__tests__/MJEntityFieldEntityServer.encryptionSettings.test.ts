import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BaseEntity } from '@memberjunction/core';
import { MJEntityFieldEntityServer } from '../custom/MJEntityFieldEntityServer.server';

/**
 * A field's encryption settings decide whether API callers can read its plaintext. Protected
 * secrets can never be opened up, even by an Owner; every other field's settings are Owner-only.
 */

const DEVELOPER = { ID: '22222222-2222-2222-2222-222222222222', Type: 'User' };
const OWNER = { ID: '11111111-1111-1111-1111-111111111111', Type: 'Owner          ' };

interface FieldState {
    entity: string;
    name: string;
    /** Columns this save sets, with their new values. */
    changes: Record<string, unknown>;
    isSaved?: boolean;
}

function fieldAs(caller: { ID: string; Type: string }, state: FieldState): MJEntityFieldEntityServer {
    const field = Object.create(MJEntityFieldEntityServer.prototype) as MJEntityFieldEntityServer;
    const isSaved = state.isSaved ?? true;
    const define = (name: string, value: unknown) => Object.defineProperty(field, name, { value, configurable: true });
    define('IsSaved', isSaved);
    define('Name', state.name);
    define('Entity', isSaved ? state.entity : null);
    define('EntityID', 'entity-1');
    define('ContextCurrentUser', caller);
    define('ProviderToUse', { EntityByID: () => ({ Name: state.entity }) });
    define('RegisterResultHistoryEntry', vi.fn());
    define('Get', (column: string) => state.changes[column] ?? null);
    define('GetFieldByName', (column: string) => ({ Dirty: column in state.changes }));
    return field;
}

const secret = (changes: Record<string, unknown>, isSaved = true): FieldState => ({ entity: 'MJ: Credentials', name: 'Values', changes, isSaved });
const ordinary = (changes: Record<string, unknown>, isSaved = true): FieldState => ({ entity: 'Contacts', name: 'SSN', changes, isSaved });

beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(Object.getPrototypeOf(MJEntityFieldEntityServer.prototype), 'Validate').mockImplementation(() => ({ Success: true, Errors: [] }));
});

describe('MJEntityFieldEntityServer encryption settings', () => {
    it.each([
        ['AllowDecryptInAPI', true],
        ['SendEncryptedValue', true],
        ['Encrypt', false],
        ['EncryptionKeyID', null],
    ])('refuses %s = %s on a protected secret, even for an Owner', (column, value) => {
        const result = fieldAs(OWNER, secret({ [column]: value })).Validate();
        expect(result.Success).toBe(false);
        expect(result.Errors[0].Source).toBe(column);
        expect(result.Errors[0].Message).toContain('never leaves the server');
    });

    it('recognizes a protected secret on a new record, which has no Entity name yet', () => {
        expect(fieldAs(OWNER, secret({ AllowDecryptInAPI: true }, false)).Validate().Success).toBe(false);
    });

    it('lets an Owner lock a protected secret down', () => {
        expect(fieldAs(OWNER, secret({ AllowDecryptInAPI: false, SendEncryptedValue: false })).Validate().Success).toBe(true);
    });

    it('leaves an ordinary field to Owners', () => {
        expect(fieldAs(OWNER, ordinary({ AllowDecryptInAPI: true })).Validate().Success).toBe(true);
        const refused = fieldAs(DEVELOPER, ordinary({ AllowDecryptInAPI: true })).Validate();
        expect(refused.Success).toBe(false);
        expect(refused.Errors[0].Message).toContain('Only an Owner');
        expect(fieldAs(DEVELOPER, ordinary({ Encrypt: true }, false)).Validate().Success).toBe(false);
    });

    it('does not get in the way of a non-Owner changing anything else', () => {
        expect(fieldAs(DEVELOPER, ordinary({ DisplayName: 'Tax ID' })).Validate().Success).toBe(true);
        expect(fieldAs(DEVELOPER, secret({ DisplayName: 'Secret' }, false)).Validate().Success).toBe(true);
    });

    it('checks a ReplayOnly save, which skips Validate()', async () => {
        const save = vi.spyOn(BaseEntity.prototype, 'Save').mockResolvedValue(true);
        expect(await fieldAs(OWNER, secret({ AllowDecryptInAPI: true })).Save({ ReplayOnly: true })).toBe(false);
        expect(await fieldAs(DEVELOPER, ordinary({ Encrypt: false })).Save({ ReplayOnly: true })).toBe(false);
        expect(save).not.toHaveBeenCalled();
        expect(await fieldAs(OWNER, ordinary({ Encrypt: false })).Save({ ReplayOnly: true })).toBe(true);
    });

    describe('together with a change to Configuration.DeclaredColumn', () => {
        const declared = JSON.stringify({ DeclaredColumn: { Sources: [{ Entity: 'Accounts', Field: 'Name' }] } });

        /** A save that both opens up an ordinary field's encryption and adds a declared-column record. */
        function changingBoth(caller: { ID: string; Type: string }): MJEntityFieldEntityServer {
            const field = fieldAs(caller, ordinary({ AllowDecryptInAPI: true, Configuration: declared }));
            const values: Record<string, unknown> = { Configuration: { OldValue: null, Value: declared, Dirty: true }, AllowDecryptInAPI: { Dirty: true } };
            Object.defineProperty(field, 'GetFieldByName', { value: (column: string) => values[column] ?? { Dirty: false }, configurable: true });
            return field;
        }

        it('reports both reasons, each on its own column', () => {
            const result = changingBoth(DEVELOPER).Validate();
            expect(result.Success).toBe(false);
            expect(result.Errors.map((e) => e.Source)).toEqual(['Configuration', 'AllowDecryptInAPI']);
        });

        it('still refuses the declared column when the caller may change the encryption', () => {
            expect(changingBoth(OWNER).Validate().Errors.map((e) => e.Source)).toEqual(['Configuration']);
        });

        it('gives both reasons for a ReplayOnly save', async () => {
            const save = vi.spyOn(BaseEntity.prototype, 'Save').mockResolvedValue(true);
            const field = changingBoth(DEVELOPER);
            expect(await field.Save({ ReplayOnly: true })).toBe(false);
            expect(save).not.toHaveBeenCalled();
            const recorded = JSON.stringify(vi.mocked(field.RegisterResultHistoryEntry).mock.calls);
            expect(recorded).toContain('Only CodeGen writes');
            expect(recorded).toContain('Only an Owner');
        });
    });
});

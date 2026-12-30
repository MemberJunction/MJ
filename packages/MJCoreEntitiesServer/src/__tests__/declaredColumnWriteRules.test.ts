/**
 * Who may write the declared-column metadata: `AdditionalSchemaInfo` on `MJ: Entities` comes only
 * from a metadata push, and `DeclaredColumn` on `MJ: Entity Fields` only from CodeGen.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { BaseEntity, ValidationResult } from '@memberjunction/core';
import { MJEntityEntityServer } from '../custom/MJEntityEntityServer.server';
import { MJEntityFieldEntityServer } from '../custom/MJEntityFieldEntityServer.server';
import { CompareConfigurationKey } from '../custom/configurationKeyChange';
import { RunAsMetadataPush } from '../custom/seededMetadataPush';

type ServerEntity = MJEntityEntityServer | MJEntityFieldEntityServer;
type Stored = { OldValue: string | null; Value: string | null };

function build<T extends ServerEntity>(prototype: T, configuration: Stored, isSaved: boolean): T {
    const entity = Object.create(prototype) as T;
    Object.defineProperty(entity, 'IsSaved', { value: isSaved, configurable: true });
    Object.defineProperty(entity, 'Configuration', { value: configuration.Value, configurable: true });
    Object.defineProperty(entity, 'EnableFieldLevelSecurity', { value: false, configurable: true });
    Object.defineProperty(entity, 'ContextCurrentUser', { value: { ID: 'owner-1', Type: 'Owner' }, configurable: true });
    Object.defineProperty(entity, 'ActiveUser', { value: { ID: 'owner-1', Type: 'Owner' }, configurable: true });
    entity.GetFieldByName = vi.fn((name: string) =>
        name === 'Configuration' ? { ...configuration, Dirty: configuration.OldValue !== configuration.Value } : { Dirty: false },
    ) as unknown as T['GetFieldByName'];
    entity.Get = vi.fn((name: string) => (name === 'Configuration' ? configuration.Value : null)) as unknown as T['Get'];
    entity.RegisterResultHistoryEntry = vi.fn();
    return entity;
}

const json = (value: object): string => JSON.stringify(value);
const changed = (before: object | null, after: object | null): Stored => ({
    OldValue: before && json(before),
    Value: after && json(after),
});

const passing = (): ValidationResult => Object.assign(new ValidationResult(), { Success: true, Errors: [] });

beforeEach(() => {
    vi.spyOn(Object.getPrototypeOf(MJEntityEntityServer.prototype), 'Validate').mockImplementation(passing);
    vi.spyOn(Object.getPrototypeOf(MJEntityFieldEntityServer.prototype), 'Validate').mockImplementation(passing);
    vi.spyOn(BaseEntity.prototype, 'Save').mockResolvedValue(true);
});

afterEach(() => {
    vi.restoreAllMocks();
});

describe('CompareConfigurationKey', () => {
    it('ignores formatting, key order and other keys', () => {
        const stored = '{"A":1,"Info":{"x":1,"y":2}}';
        expect(CompareConfigurationKey(stored, '{ "Info": { "y": 2, "x": 1 }, "A": 2 }', 'Info')).toBe('Unchanged');
    });

    it('treats null, blank and JSON null as empty', () => {
        expect(CompareConfigurationKey(null, '  ', 'Info')).toBe('Unchanged');
        expect(CompareConfigurationKey(null, 'null', 'Info')).toBe('Unchanged');
    });

    it.each(['{bad', '[]', '"text"', '5'])('reports the new value %s as unreadable', (next) => {
        expect(CompareConfigurationKey(null, next, 'Info')).toBe('Unreadable');
    });

    it('lets an unreadable stored value be repaired only when it never named the key', () => {
        expect(CompareConfigurationKey('{bad', '{}', 'Info')).toBe('Unchanged');
        expect(CompareConfigurationKey('{"Info":', '{}', 'Info')).toBe('Changed');
        expect(CompareConfigurationKey('{bad', '{"Info":1}', 'Info')).toBe('Changed');
    });
});

const INFO = { AdditionalSchemaInfo: { NewColumns: [{ Name: 'DisplayName' }] } };
const OTHER = { AdditionalSchemaInfo: { NewColumns: [{ Name: 'Other' }] } };

describe('MJ: Entities — AdditionalSchemaInfo comes only from a metadata push', () => {
    const entity = (configuration: Stored, isSaved = true) => build(MJEntityEntityServer.prototype, configuration, isSaved);

    it.each([
        ['adds it', changed({ UI: {} }, { UI: {}, ...INFO }), true],
        ['changes it', changed(INFO, OTHER), true],
        ['removes it', changed(INFO, {}), true],
        ['clears the whole column', changed(INFO, null), true],
        ['creates an entity with it', changed(null, INFO), false],
    ])('refuses a save that %s', (_label, configuration, isSaved) => {
        const result = entity(configuration, isSaved).Validate();

        expect(result.Success).toBe(false);
        expect(result.Errors[0].Message).toContain('mj sync push');
    });

    it('refuses a value it cannot parse', () => {
        const result = entity({ OldValue: null, Value: '{bad' }).Validate();

        expect(result.Success).toBe(false);
        expect(result.Errors[0].Message).toContain('not a JSON object');
    });

    it('saves edits to other Configuration settings', () => {
        expect(entity(changed(INFO, { ...INFO, UI: { Form: {} } })).Validate().Success).toBe(true);
    });

    it('allows a metadata push to write it', () => {
        const target = entity(changed(INFO, OTHER));

        expect(RunAsMetadataPush(() => target.Validate()).Success).toBe(true);
    });

    it('refuses a ReplayOnly save, which skips Validate()', async () => {
        const target = entity(changed(INFO, OTHER));

        await expect(target.Save({ ReplayOnly: true })).resolves.toBe(false);
        expect(BaseEntity.prototype.Save).not.toHaveBeenCalled();
    });

    it('validates again after transaction variables are applied', () => {
        expect(entity(changed(null, null)).EnforceSyncValidateOnTransactionVariable).toBe(true);
    });
});

const RECORD = { DeclaredColumn: { Sources: [{ Entity: 'Accounts', Field: 'Name' }] } };

describe('MJ: Entity Fields — DeclaredColumn comes only from CodeGen', () => {
    const field = (configuration: Stored, isSaved = true) => build(MJEntityFieldEntityServer.prototype, configuration, isSaved);

    it.each([
        ['adds it', changed({}, RECORD), true],
        ['changes it', changed(RECORD, { DeclaredColumn: { Sources: [] } }), true],
        ['removes it', changed(RECORD, null), true],
        ['creates a field with it', changed(null, RECORD), false],
    ])('refuses a save that %s, even during a push', (_label, configuration, isSaved) => {
        const target = field(configuration, isSaved);

        const result = RunAsMetadataPush(() => target.Validate());

        expect(result.Success).toBe(false);
        expect(result.Errors[0].Message).toContain('declaration\'s "Field"');
    });

    it('refuses a value it cannot parse', () => {
        expect(field({ OldValue: null, Value: '{bad' }).Validate().Success).toBe(false);
    });

    it('saves other Configuration keys beside an unchanged record', () => {
        expect(field(changed(RECORD, { ...RECORD, Label: 'x' })).Validate().Success).toBe(true);
    });

    it('refuses a ReplayOnly save and passes an allowed one through', async () => {
        await expect(field(changed({}, RECORD)).Save({ ReplayOnly: true })).resolves.toBe(false);
        expect(BaseEntity.prototype.Save).not.toHaveBeenCalled();

        await expect(field(changed({}, { Label: 'x' })).Save({ ReplayOnly: true })).resolves.toBe(true);
    });

    it('validates again after transaction variables are applied', () => {
        expect(field(changed(null, null)).EnforceSyncValidateOnTransactionVariable).toBe(true);
    });
});

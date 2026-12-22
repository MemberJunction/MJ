/**
 * `MJ: Entities` save validation of `RecordNameTemplate` (plan D-22): a template being set or
 * changed must parse and resolve against the entity's metadata; an untouched one is not checked;
 * during a metadata push a template that parses but does not resolve yet is only a warning.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { logWarningSpy } = vi.hoisted(() => ({ logWarningSpy: vi.fn() }));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return { ...actual, LogWarning: logWarningSpy };
});

import { EntityInfo, IMetadataProvider, ValidationErrorType } from '@memberjunction/core';
import { MJEntityEntityServer } from '../custom/MJEntityEntityServer.server';
import { RunAsMetadataPush } from '../custom/seededMetadataPush';

const ORDERS_ID = 'E0000000-0000-0000-0000-0000000000E1';
const CUSTOMERS_ID = 'E0000000-0000-0000-0000-0000000000E2';

function ordersEntity(): EntityInfo {
    return new EntityInfo({
        ID: ORDERS_ID, Name: 'Orders', SchemaName: '__mj', BaseTable: 'Order', BaseView: 'vwOrders',
        Fields: [
            { ID: 'or-id', EntityID: ORDERS_ID, Sequence: 1, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true },
            { ID: 'or-number', EntityID: ORDERS_ID, Sequence: 2, Name: 'Number', Type: 'nvarchar' },
            { ID: 'or-customer', EntityID: ORDERS_ID, Sequence: 3, Name: 'CustomerID', Type: 'uniqueidentifier', RelatedEntityID: CUSTOMERS_ID },
        ],
    });
}

function customersEntity(): EntityInfo {
    return new EntityInfo({
        ID: CUSTOMERS_ID, Name: 'Customers', SchemaName: '__mj', BaseTable: 'Customer', BaseView: 'vwCustomers',
        Fields: [
            { ID: 'cu-id', EntityID: CUSTOMERS_ID, Sequence: 1, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true },
            { ID: 'cu-name', EntityID: CUSTOMERS_ID, Sequence: 2, Name: 'Name', Type: 'nvarchar', IsNameField: true },
        ],
    });
}

function buildEntity(template: string | null, templateDirty: boolean, isSaved = true): MJEntityEntityServer {
    const entities = [ordersEntity(), customersEntity()];
    const provider = {
        Entities: entities,
        EntityByID: (id: string) => entities.find((e) => e.ID.toLowerCase() === id.toLowerCase()),
        EntityByName: (name: string) => entities.find((e) => e.Name.toLowerCase() === name.toLowerCase()),
    } as unknown as IMetadataProvider;
    const entity = Object.create(MJEntityEntityServer.prototype) as MJEntityEntityServer;
    Object.defineProperty(entity, 'ID', { value: ORDERS_ID, configurable: true });
    Object.defineProperty(entity, 'Name', { value: 'Orders', configurable: true });
    Object.defineProperty(entity, 'RecordNameTemplate', { value: template, configurable: true });
    Object.defineProperty(entity, 'EnableFieldLevelSecurity', { value: false, configurable: true });
    Object.defineProperty(entity, 'IsSaved', { value: isSaved, configurable: true });
    Object.defineProperty(entity, 'ProviderToUse', { value: provider, configurable: true });
    Object.defineProperty(entity, 'ContextCurrentUser', { value: { ID: 'owner-1', Type: 'Owner' }, configurable: true });
    entity.GetFieldByName = vi.fn((name: string) => ({ Dirty: name === 'RecordNameTemplate' ? templateDirty : false })) as unknown as MJEntityEntityServer['GetFieldByName'];
    return entity;
}

function templateErrors(entity: MJEntityEntityServer) {
    return entity.Validate().Errors.filter((e) => e.Source === 'RecordNameTemplate');
}

beforeEach(() => {
    logWarningSpy.mockReset();
    vi.spyOn(Object.getPrototypeOf(MJEntityEntityServer.prototype), 'Validate').mockReturnValue({ Success: true, Errors: [] });
});

afterEach(() => {
    vi.restoreAllMocks();
});

describe('MJEntityEntityServer — RecordNameTemplate validation', () => {
    it('accepts a template that parses and resolves', () => {
        const entity = buildEntity('{Number} · {CustomerID}', true);

        const result = entity.Validate();

        expect(result.Success).toBe(true);
        expect(templateErrors(entity)).toEqual([]);
    });

    it('fails closed when the record\'s provider serves no metadata', () => {
        const entity = buildEntity('{Number} · {CustomerID}', true);
        Object.defineProperty(entity, 'ProviderToUse', { value: { Save: vi.fn() }, configurable: true });

        expect(() => entity.Validate()).toThrow(/does not serve metadata/);
    });

    it('refuses a template that does not parse, naming where and how to fix it', () => {
        const entity = buildEntity('{Number', true);

        const result = entity.Validate();
        const [error] = result.Errors;

        expect(result.Success).toBe(false);
        expect(error.Source).toBe('RecordNameTemplate');
        expect(error.Type).toBe(ValidationErrorType.Failure);
        expect(error.Message).toContain('does not parse at character');
        expect(error.Message).toContain('Fix the template text');
    });

    it('refuses a template naming a field the entity does not have', () => {
        const entity = buildEntity('{Nope}', true);

        const result = entity.Validate();

        expect(result.Success).toBe(false);
        expect(result.Errors[0].Message).toContain('does not resolve (UnknownField)');
        expect(result.Errors[0].Message).toContain('Fix the path "Nope"');
    });

    it('refuses a template that hops through a field that is not a foreign key', () => {
        const entity = buildEntity('{Number.Name}', true);

        expect(entity.Validate().Success).toBe(false);
    });

    it('does not check a template that this save leaves untouched', () => {
        const entity = buildEntity('{Nope', false);

        const result = entity.Validate();

        expect(result.Success).toBe(true);
        expect(templateErrors(entity)).toEqual([]);
    });

    it('checks the template of a new entity', () => {
        const entity = buildEntity('{Number', false, false);

        expect(entity.Validate().Success).toBe(false);
    });

    it('only warns about a template that does not resolve during a metadata push', () => {
        const entity = buildEntity('{AddedByThisPush}', true);

        const result = RunAsMetadataPush(() => entity.Validate());

        expect(result.Success).toBe(true);
        expect(result.Errors).toHaveLength(1);
        expect(result.Errors[0].Type).toBe(ValidationErrorType.Warning);
        expect(logWarningSpy).toHaveBeenCalledTimes(1);
        expect(String(logWarningSpy.mock.calls[0][0])).toContain('Run CodeGen');
    });

    it('still refuses a template that does not parse during a metadata push', () => {
        const entity = buildEntity('{AddedByThisPush', true);

        const result = RunAsMetadataPush(() => entity.Validate());

        expect(result.Success).toBe(false);
        expect(result.Errors[0].Type).toBe(ValidationErrorType.Failure);
    });

    it('accepts a cleared template', () => {
        expect(buildEntity('', true).Validate().Success).toBe(true);
        expect(buildEntity(null, true).Validate().Success).toBe(true);
        // A blank template means "no template", so a new entity that cannot be resolved yet is not refused for it.
        expect(templateErrors(buildEntity('   ', true, false))).toEqual([]);
    });
});

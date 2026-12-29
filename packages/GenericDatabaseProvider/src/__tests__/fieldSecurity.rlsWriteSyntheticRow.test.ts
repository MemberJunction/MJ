/**
 * Write-side RLS builds a synthetic `newrow` projecting EVERY physical column of the entity being
 * saved. Reading those values through `BaseEntity.Get()` runs the field-level-security read gate,
 * so an entity combining write-side RLS with an FLS read-denied column (`MJ: Meetings.PasscodeHash`)
 * failed every save by a restricted user with `FieldSecurityError` ("Meet Now" smoke test on
 * PR #7041). The projection must read raw `EntityField.Value` instead, as `BaseEntity` documents
 * for framework-internal save/RLS machinery.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('sql-formatter', () => ({ format: (sql: string) => sql }));
vi.mock('@memberjunction/encryption', () => ({
    EncryptionEngine: {
        get Instance() {
            return { Config: vi.fn(), Encrypt: vi.fn(), IsEncrypted: vi.fn().mockReturnValue(false), GetKeyByID: vi.fn() };
        },
    },
}));

import { GenericDatabaseProvider } from '../GenericDatabaseProvider';
import type { RowFilterBoundParameter } from '../rowFilterParameters';
import {
    BaseEntity,
    EntityField,
    EntityFieldInfo,
    EntityFieldTSType,
    EntityInfo,
    FieldSecurityError,
} from '@memberjunction/core';

/** Typed access to the protected projection builders under test. */
interface SyntheticRowAccess {
    BuildRLSSyntheticRowProjections(entity: BaseEntity, entityInfo: EntityInfo, includeISAParentFields?: boolean): string;
    BuildRLSSyntheticRowProjectionsParameterized(
        entity: BaseEntity,
        entityInfo: EntityInfo,
        includeISAParentFields?: boolean,
        paramStartIndex?: number
    ): { projections: string; parameters: RowFilterBoundParameter[] };
    getDialect(): null;
    QuoteIdentifier(name: string): string;
}

/** A provider instance with no connection: only the pure projection methods are exercised. */
function makeProvider(): SyntheticRowAccess {
    const provider = Object.create(GenericDatabaseProvider.prototype) as SyntheticRowAccess;
    provider.getDialect = () => null;
    provider.QuoteIdentifier = (name: string) => `"${name}"`;
    return provider;
}

interface FieldSpec {
    Name: string;
    Value: string | Date | null;
    /** When true, `entity.Get(Name)` throws `FieldSecurityError` like a read-denied column. */
    ReadDenied?: boolean;
    TSType?: EntityFieldTSType;
}

const MEETINGS = 'MJ: Meetings';

function makeFieldInfo(spec: FieldSpec): EntityFieldInfo {
    return {
        Name: spec.Name,
        IsVirtual: false,
        IsComputed: false,
        NeedsQuotes: true,
        Type: 'nvarchar',
        SQLFullType: 'nvarchar(255)',
        Length: 510,
        MaxLength: 255,
        Precision: 0,
        Scale: 0,
        TSType: spec.TSType ?? EntityFieldTSType.String,
    } as EntityFieldInfo;
}

function makeEntityInfo(fieldInfos: EntityFieldInfo[], parentFieldNames?: Set<string>): EntityInfo {
    return {
        Name: MEETINGS,
        Fields: fieldInfos,
        ParentEntityFieldNames: parentFieldNames ?? new Set<string>(),
        FieldByName: (name: string) => fieldInfos.find(f => f.Name.toLowerCase() === name.toLowerCase()),
    } as unknown as EntityInfo;
}

/**
 * A BaseEntity-shaped stub whose `Get()` enforces FLS (throws for read-denied fields) while
 * `GetFieldByName()` exposes the raw `EntityField` — the exact split `BaseEntity` implements.
 */
function makeEntity(specs: FieldSpec[], entityInfo: EntityInfo, isaParent: BaseEntity | null = null): BaseEntity {
    const byName = new Map(specs.map(s => [s.Name.toLowerCase(), s]));
    return {
        EntityInfo: entityInfo,
        ISAParent: isaParent,
        Get: (name: string) => {
            const spec = byName.get(name.toLowerCase());
            if (spec?.ReadDenied) {
                throw new FieldSecurityError(spec.Name, MEETINGS);
            }
            return spec ? spec.Value : null;
        },
        GetFieldByName: (name: string) => {
            const spec = byName.get(name.toLowerCase());
            return spec
                ? ({ Name: spec.Name, Value: spec.Value, EntityFieldInfo: makeFieldInfo(spec) } as unknown as EntityField)
                : null;
        },
    } as unknown as BaseEntity;
}

const MEETING_FIELDS: FieldSpec[] = [
    { Name: 'ID', Value: '11111111-1111-1111-1111-111111111111' },
    { Name: 'Title', Value: 'Instant meeting' },
    // Read-denied for the restricted user: hydration leaves it empty, Get() throws.
    { Name: 'PasscodeHash', Value: null, ReadDenied: true },
];

describe('Write-side RLS synthetic row projection with an FLS read-denied column', () => {
    it('Get() on the denied column throws — the precondition of the bug', () => {
        const entity = makeEntity(MEETING_FIELDS, makeEntityInfo(MEETING_FIELDS.map(makeFieldInfo)));
        expect(() => entity.Get('PasscodeHash')).toThrow(FieldSecurityError);
    });

    it('builds the inline projection without throwing and casts the denied column to a typed NULL', () => {
        const entityInfo = makeEntityInfo(MEETING_FIELDS.map(makeFieldInfo));
        const entity = makeEntity(MEETING_FIELDS, entityInfo);

        const projections = makeProvider().BuildRLSSyntheticRowProjections(entity, entityInfo);

        expect(projections).toContain(`'11111111-1111-1111-1111-111111111111' AS "ID"`);
        expect(projections).toContain(`'Instant meeting' AS "Title"`);
        expect(projections).toContain('CAST(NULL AS nvarchar(255)) AS "PasscodeHash"');
    });

    it('builds the parameterized projection without throwing and binds readable values', () => {
        const entityInfo = makeEntityInfo(MEETING_FIELDS.map(makeFieldInfo));
        const entity = makeEntity(MEETING_FIELDS, entityInfo);

        const { projections, parameters } = makeProvider().BuildRLSSyntheticRowProjectionsParameterized(entity, entityInfo);

        expect(projections).toContain('CAST(NULL AS nvarchar(255)) AS "PasscodeHash"');
        expect(parameters.map(p => p.Value)).toEqual(['11111111-1111-1111-1111-111111111111', 'Instant meeting']);
    });

    it('falls back to entity.ISAParent for a field that exists only on the parent instance', () => {
        const childSpecs: FieldSpec[] = [{ Name: 'ID', Value: 'child-id' }];
        const parentSpecs: FieldSpec[] = [{ Name: 'Name', Value: 'from-parent' }];
        const childInfo = makeEntityInfo([...childSpecs, ...parentSpecs].map(makeFieldInfo));
        const parent = makeEntity(parentSpecs, makeEntityInfo(parentSpecs.map(makeFieldInfo)));
        const child = makeEntity(childSpecs, childInfo, parent);

        const { parameters } = makeProvider().BuildRLSSyntheticRowProjectionsParameterized(child, childInfo);

        expect(parameters.map(p => p.Value)).toEqual(['child-id', 'from-parent']);
    });

    it('routes IS-A parent-owned fields to the authoritative parent value, as Get() does', () => {
        const childSpecs: FieldSpec[] = [
            { Name: 'ID', Value: 'child-id' },
            { Name: 'Name', Value: 'stale-child-mirror' },
        ];
        const parentSpecs: FieldSpec[] = [{ Name: 'Name', Value: 'authoritative-parent' }];
        const childInfo = makeEntityInfo(childSpecs.map(makeFieldInfo), new Set(['Name']));
        const parent = makeEntity(parentSpecs, makeEntityInfo(parentSpecs.map(makeFieldInfo)));
        const child = makeEntity(childSpecs, childInfo, parent);

        const { parameters } = makeProvider().BuildRLSSyntheticRowProjectionsParameterized(child, childInfo);

        expect(parameters.map(p => p.Value)).toEqual(['child-id', 'authoritative-parent']);
    });

    it('converts a string date value to a Date, matching Get()', () => {
        const specs: FieldSpec[] = [{ Name: 'StartedAt', Value: '2026-12-15T10:00:00.000Z', TSType: EntityFieldTSType.Date }];
        const entityInfo = makeEntityInfo(specs.map(makeFieldInfo));
        const entity = makeEntity(specs, entityInfo);

        const { parameters } = makeProvider().BuildRLSSyntheticRowProjectionsParameterized(entity, entityInfo);

        expect(parameters).toHaveLength(1);
        const bound = parameters[0].Value;
        expect(bound).toBeInstanceOf(Date);
        expect(bound instanceof Date ? bound.toISOString() : bound).toBe('2026-12-15T10:00:00.000Z');
    });
});

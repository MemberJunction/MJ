/**
 * Unit tests for the server subclasses of the four telemetry entities. Only the system user may
 * create, update or delete their rows; audit rows can never be updated or deleted; and only one
 * telemetry config row may exist.
 *
 * The generated bases are mocked to stubs whose own permission check allows everything, so a
 * refusal in these tests comes from the subclass.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EntityPermissionType, WellKnownUserSource, type UserInfo } from '@memberjunction/core';
import { ValidationResult } from '@memberjunction/global';

vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/global')>();
    return { ...actual, RegisterClass: () => (target: unknown) => target };
});

const SYSTEM_USER_ID = 'ECAFCCEC-6A37-EF11-86D4-000D3A4E707E';
const { existingConfigRows } = vi.hoisted(() => ({ existingConfigRows: { value: 0 } }));

vi.mock('@memberjunction/core-entities', () => {
    class MockTelemetryBase {
        public CurrentUser: { ID: string } | undefined;
        public IsSaved = false;
        public get RunViewProviderToUse(): { RunView: () => Promise<{ Success: boolean; Results: { ID: string }[] }> } {
            return { RunView: async () => ({ Success: true, Results: Array.from({ length: existingConfigRows.value }, (_, i) => ({ ID: `C${i}` })) }) };
        }
        protected get ActiveUser(): { ID: string } | undefined {
            return this.CurrentUser;
        }
        public CheckPermissions(_type: EntityPermissionType, _throwError: boolean): boolean {
            return true;
        }
        public async ValidateAsync(): Promise<ValidationResult> {
            const result = new ValidationResult();
            result.Success = true;
            return result;
        }
    }
    return {
        MJTelemetryConfigEntity: class extends MockTelemetryBase {},
        MJTelemetryWatermarkEntity: class extends MockTelemetryBase {},
        MJTelemetryOutboundQueueEntity: class extends MockTelemetryBase {},
        MJTelemetryAuditLogEntity: class extends MockTelemetryBase {},
    };
});

import {
    MJTelemetryAuditLogEntityServer,
    MJTelemetryConfigEntityServer,
    MJTelemetryOutboundQueueEntityServer,
    MJTelemetryWatermarkEntityServer,
} from '../custom/TelemetryEntitiesServer.server';

type Row = { CurrentUser: { ID: string } | undefined; IsSaved: boolean; CheckPermissions(type: EntityPermissionType, throwError: boolean): boolean };

const SYSTEM = { ID: SYSTEM_USER_ID };
const ADMIN = { ID: 'A0000000-0000-0000-0000-00000000000A' };
const WRITES = [EntityPermissionType.Create, EntityPermissionType.Update, EntityPermissionType.Delete];

function rowOf(ctor: new () => object, user: { ID: string }): Row {
    const row = new ctor() as Row;
    row.CurrentUser = user;
    return row;
}

describe('telemetry entity server subclasses', () => {
    beforeEach(() => {
        existingConfigRows.value = 0;
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation((u: UserInfo | null | undefined) => u?.ID === SYSTEM_USER_ID);
    });

    const writable = [MJTelemetryConfigEntityServer, MJTelemetryWatermarkEntityServer, MJTelemetryOutboundQueueEntityServer];

    it.each(writable.map((c) => [c.name, c]))('%s refuses create, update and delete by a user other than the system user', (_name, ctor) => {
        for (const type of WRITES) {
            expect(rowOf(ctor, ADMIN).CheckPermissions(type, false)).toBe(false);
            expect(() => rowOf(ctor, ADMIN).CheckPermissions(type, true)).toThrow(/Only the server's own telemetry code/);
        }
    });

    it.each(writable.map((c) => [c.name, c]))('%s lets the system user write and anyone with read permission read', (_name, ctor) => {
        for (const type of WRITES) expect(rowOf(ctor, SYSTEM).CheckPermissions(type, false)).toBe(true);
        expect(rowOf(ctor, ADMIN).CheckPermissions(EntityPermissionType.Read, false)).toBe(true);
    });

    it('lets only the system user insert an audit row, and nobody update or delete one', () => {
        expect(rowOf(MJTelemetryAuditLogEntityServer, SYSTEM).CheckPermissions(EntityPermissionType.Create, false)).toBe(true);
        expect(rowOf(MJTelemetryAuditLogEntityServer, ADMIN).CheckPermissions(EntityPermissionType.Create, false)).toBe(false);
        for (const user of [SYSTEM, ADMIN]) {
            expect(rowOf(MJTelemetryAuditLogEntityServer, user).CheckPermissions(EntityPermissionType.Update, false)).toBe(false);
            expect(rowOf(MJTelemetryAuditLogEntityServer, user).CheckPermissions(EntityPermissionType.Delete, false)).toBe(false);
        }
    });

    it('refuses a second telemetry config row', async () => {
        existingConfigRows.value = 1;
        const row = new MJTelemetryConfigEntityServer();
        const result = await row.ValidateAsync();
        expect(result.Success).toBe(false);
        expect(result.Errors.map((e) => e.Message).join(' ')).toMatch(/one telemetry config row/i);
    });

    it('accepts the first telemetry config row and updates of the saved row', async () => {
        expect((await new MJTelemetryConfigEntityServer().ValidateAsync()).Success).toBe(true);
        existingConfigRows.value = 1;
        const saved = new MJTelemetryConfigEntityServer() as MJTelemetryConfigEntityServer & { IsSaved: boolean };
        saved.IsSaved = true;
        expect((await saved.ValidateAsync()).Success).toBe(true);
    });
});

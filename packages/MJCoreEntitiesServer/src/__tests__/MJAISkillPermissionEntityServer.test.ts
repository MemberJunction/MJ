/**
 * Unit tests for `MJAISkillPermissionEntityServer.Validate()` — the grantee-exclusivity
 * invariant: **exactly one** of `UserID` / `RoleID` must be set (never both, never neither).
 *
 * The override's logic is inline (no exported pure helper), so we instantiate the subclass
 * directly. The heavy generated base (`MJAISkillPermissionEntity`) and its dependencies are
 * mocked to a minimal, settable stub whose `Validate()` returns a passing `ValidationResult`,
 * so the test exercises ONLY the exclusivity gate the subclass adds. `@RegisterClass` is
 * neutralized. `ValidationResult`/`ValidationErrorInfo`/`ValidationErrorType` are the real
 * classes (from `@memberjunction/global`).
 */
import { describe, it, expect, vi } from 'vitest';
import { ValidationErrorType, ValidationResult } from '@memberjunction/global';

// Neutralize the class-factory registration decorator.
vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/global')>();
    return {
        ...actual,
        RegisterClass: () => (target: unknown) => target,
    };
});

// `@memberjunction/core` re-exports ValidationResult/ValidationErrorInfo/ValidationErrorType
// (from global) plus BaseEntity — keep them real so the subclass under test builds real errors.
vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return { ...actual };
});

// Minimal settable base standing in for the generated `MJAISkillPermissionEntity`. Its Validate()
// returns a passing result so the subclass's added exclusivity check is what's under test.
vi.mock('@memberjunction/core-entities', () => {
    class MockMJAISkillPermissionEntity {
        public Type: 'Everyone' | 'Role' | 'User' = 'Role';
        public RoleID: string | null = null;
        public UserID: string | null = null;
        public Validate(): ValidationResult {
            const r = new ValidationResult();
            r.Success = true;
            return r;
        }
    }
    return { MJAISkillPermissionEntity: MockMJAISkillPermissionEntity };
});

import { MJAISkillPermissionEntityServer } from '../custom/MJAISkillPermissionEntityServer.server';

function makeEntity(fields: { Type?: 'Everyone' | 'Role' | 'User'; RoleID?: string | null; UserID?: string | null }): MJAISkillPermissionEntityServer {
    const entity = new MJAISkillPermissionEntityServer();
    entity.Type = fields.Type ?? (fields.UserID ? 'User' : 'Role');
    entity.RoleID = fields.RoleID ?? null;
    entity.UserID = fields.UserID ?? null;
    return entity;
}

describe('MJAISkillPermissionEntityServer.Validate — 3-way grantee exclusivity', () => {
    it('FAILS when BOTH RoleID and UserID are set', () => {
        const result = makeEntity({ Type: 'Role', RoleID: 'ROLE-1', UserID: 'USER-1' }).Validate();
        expect(result.Success).toBe(false);
        expect(result.Errors.some((e) => e.Type === ValidationErrorType.Failure)).toBe(true);
    });

    it('FAILS when Type=Role and NEITHER RoleID nor UserID is set', () => {
        const result = makeEntity({ Type: 'Role', RoleID: null, UserID: null }).Validate();
        expect(result.Success).toBe(false);
        expect(result.Errors.some((e) => e.Type === ValidationErrorType.Failure)).toBe(true);
    });

    it('PASSES with Type=Everyone and both RoleID/UserID null', () => {
        const result = makeEntity({ Type: 'Everyone', RoleID: null, UserID: null }).Validate();
        expect(result.Success).toBe(true);
    });

    it('FAILS with Type=Everyone when RoleID or UserID is set', () => {
        expect(makeEntity({ Type: 'Everyone', RoleID: 'ROLE-1' }).Validate().Success).toBe(false);
        expect(makeEntity({ Type: 'Everyone', UserID: 'USER-1' }).Validate().Success).toBe(false);
    });

    it('PASSES with Type=User and only UserID set', () => {
        const result = makeEntity({ Type: 'User', UserID: 'USER-1' }).Validate();
        expect(result.Success).toBe(true);
    });

    it('PASSES with Type=Role and only RoleID set', () => {
        const result = makeEntity({ Type: 'Role', RoleID: 'ROLE-1' }).Validate();
        expect(result.Success).toBe(true);
    });
});

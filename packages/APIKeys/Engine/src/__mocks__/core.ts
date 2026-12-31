/**
 * Mock for @memberjunction/core
 * Used in unit tests to avoid database dependencies
 *
 * Note: These mocks are simplified versions. Use type assertions (as UserInfo)
 * when passing to functions that expect the real UserInfo type.
 */

import { vi } from 'vitest';

// Use 'any' base to allow type compatibility with the real UserInfo
export class UserInfo {
    ID: string;
    Name: string;
    Email: string;
    IsActive: boolean;
    // Add common properties that real UserInfo has
    Type: string;
    Roles: string[];
    UserRoles: unknown[];
    ApplicationID: string | null;
    EmployeeID: string | null;

    constructor(data?: Record<string, unknown>) {
        this.ID = (data?.ID as string) || 'mock-user-id';
        this.Name = (data?.Name as string) || 'Mock User';
        this.Email = (data?.Email as string) || 'mock@example.com';
        this.IsActive = (data?.IsActive as boolean) ?? true;
        this.Type = (data?.Type as string) || 'User';
        this.Roles = (data?.Roles as string[]) || [];
        this.UserRoles = (data?.UserRoles as unknown[]) || [];
        this.ApplicationID = (data?.ApplicationID as string) || null;
        this.EmployeeID = (data?.EmployeeID as string) || null;
    }

    // Add common methods that real UserInfo has
    get UserRolesList(): string[] {
        return this.Roles;
    }
}

// Mock RunView results storage - tests can configure this
let MockRunViewResults: Map<string, { Success: boolean; Results: unknown[]; ErrorMessage?: string }> = new Map();

export function SetMockRunViewResult(entityName: string, result: { Success: boolean; Results: unknown[]; ErrorMessage?: string }) {
    MockRunViewResults.set(entityName, result);
}

/** @deprecated Use {@link SetMockRunViewResult}. */
export function setMockRunViewResult(entityName: string, result: { Success: boolean; Results: unknown[]; ErrorMessage?: string }) {
    return SetMockRunViewResult(entityName, result);
}

export function ClearMockRunViewResults() {
    MockRunViewResults.clear();
}

/** @deprecated Use {@link ClearMockRunViewResults}. */
export function clearMockRunViewResults() {
    return ClearMockRunViewResults();
}

export class RunView {
    async RunView<T>(params: {
        EntityName: string;
        ExtraFilter?: string;
        OrderBy?: string;
        ResultType?: string;
        Fields?: string[];
    }, _contextUser?: UserInfo): Promise<{ Success: boolean; Results: T[]; ErrorMessage?: string }> {
        const result = MockRunViewResults.get(params.EntityName);
        if (result) {
            return result as { Success: boolean; Results: T[]; ErrorMessage?: string };
        }
        // Default: return empty results
        return { Success: true, Results: [] };
    }

    async RunViews(params: Array<{
        EntityName: string;
        ExtraFilter?: string;
        OrderBy?: string;
        ResultType?: string;
    }>, _contextUser?: UserInfo): Promise<Array<{ Success: boolean; Results: unknown[] }>> {
        return params.map(p => {
            const result = MockRunViewResults.get(p.EntityName);
            return result || { Success: true, Results: [] };
        });
    }
}

// Mock entity storage - tests can configure created entities
let MockEntities: Map<string, unknown> = new Map();

export function SetMockEntity(entityName: string, entity: unknown) {
    MockEntities.set(entityName, entity);
}

/** @deprecated Use {@link SetMockEntity}. */
export function setMockEntity(entityName: string, entity: unknown) {
    return SetMockEntity(entityName, entity);
}

export function ClearMockEntities() {
    MockEntities.clear();
}

/** @deprecated Use {@link ClearMockEntities}. */
export function clearMockEntities() {
    return ClearMockEntities();
}

// ---- Row-filter support: acting context, bindings, entity metadata, RLS filters ----

export interface APIKeyActingContext {
    ActingOrganizationID?: string;
    ActingPersonID?: string;
    ActingScopeID?: string;
    ActingCompanyIDs?: string[];
}

export interface APIKeyRowFilterBinding {
    EntityID: string;
    PermissionType: 'Read' | 'Create' | 'Update' | 'Delete';
    FilterID: string;
}

export class RowLevelSecurityFilterInfo {
    ID: string;
    Name: string;
    FilterText: string;

    constructor(data: { ID: string; Name?: string; FilterText?: string }) {
        this.ID = data.ID;
        this.Name = data.Name ?? 'Mock Filter';
        this.FilterText = data.FilterText ?? '';
    }
}

/** Minimal EntityInfo stand-in for EntityByName resolution in tests. */
export class EntityInfo {
    ID: string;
    Name: string;

    constructor(data: { ID: string; Name: string }) {
        this.ID = data.ID;
        this.Name = data.Name;
    }
}

let mockMetadataEntities: EntityInfo[] = [];
let mockRLSFilters: RowLevelSecurityFilterInfo[] = [];

export function SetMockMetadataEntities(entities: EntityInfo[]): void {
    mockMetadataEntities = entities;
}

/** @deprecated Use {@link SetMockMetadataEntities}. */
export function setMockMetadataEntities(entities: EntityInfo[]): void {
    return SetMockMetadataEntities(entities);
}

export function SetMockRowLevelSecurityFilters(filters: RowLevelSecurityFilterInfo[]): void {
    mockRLSFilters = filters;
}

/** @deprecated Use {@link SetMockRowLevelSecurityFilters}. */
export function setMockRowLevelSecurityFilters(filters: RowLevelSecurityFilterInfo[]): void {
    return SetMockRowLevelSecurityFilters(filters);
}

export function ClearMockMetadataState(): void {
    mockMetadataEntities = [];
    mockRLSFilters = [];
}

/** @deprecated Use {@link ClearMockMetadataState}. */
export function clearMockMetadataState(): void {
    return ClearMockMetadataState();
}

export function LogError(..._args: unknown[]): void {
    // no-op in tests
}

export class Metadata {
    async GetEntityObject<T>(entityName: string, _contextUser?: UserInfo): Promise<T> {
        const entity = MockEntities.get(entityName);
        if (entity) {
            return entity as T;
        }
        // Return a basic mock entity with all commonly used methods
        const mockData: Record<string, unknown> = { ID: 'mock-entity-id' };
        return {
            ID: 'mock-entity-id',
            Save: vi.fn().mockResolvedValue(true),
            Load: vi.fn().mockResolvedValue(true),
            GetAll: vi.fn().mockReturnValue(mockData),
            NewRecord: vi.fn(),
            // Support setting any property
            set(key: string, value: unknown) { mockData[key] = value; }
        } as unknown as T;
    }

    EntityByName(name: string): EntityInfo | undefined {
        const needle = name?.trim().toLowerCase();
        return mockMetadataEntities.find(e => e.Name.trim().toLowerCase() === needle);
    }

    static get Provider(): { RowLevelSecurityFilters: RowLevelSecurityFilterInfo[]; EntityByName(name: string): EntityInfo | undefined } {
        return {
            RowLevelSecurityFilters: mockRLSFilters,
            EntityByName: (name: string) => new Metadata().EntityByName(name) // global-provider-ok: this IS the mock provider — a self-contained test double with no real multi-provider concern
        };
    }
}

export const SYSTEM_USER_ID = 'ECAFCCEC-6A37-EF11-86D4-000D3A4E707E';
export const SYSTEM_USER_EMAIL = 'not.set@nowhere.com';
export const ANONYMOUS_USER_ID = '273910DF-28F1-45C1-A8F8-6E9AD8E5F008';
export const ANONYMOUS_USER_EMAIL = 'anonymous@magic-link.local';

export function IsSystemUserIdentity(target: string | { ID?: string; Email?: string } | null | undefined): boolean {
    if (!target) return false;
    if (typeof target === 'string') {
        const s = target.trim().toLowerCase();
        return s === SYSTEM_USER_ID.toLowerCase() || s === SYSTEM_USER_EMAIL;
    }
    return IsSystemUserIdentity(target.ID) || IsSystemUserIdentity(target.Email);
}

export function IsAnonymousUserIdentity(target: string | { ID?: string; Email?: string } | null | undefined): boolean {
    if (!target) return false;
    if (typeof target === 'string') {
        const s = target.trim().toLowerCase();
        return s === ANONYMOUS_USER_ID.toLowerCase() || s === ANONYMOUS_USER_EMAIL;
    }
    return IsAnonymousUserIdentity(target.ID) || IsAnonymousUserIdentity(target.Email);
}

// Re-export for convenience
export {
    MockRunViewResults,
    MockEntities,
    /** @deprecated Use {@link MockRunViewResults} instead. */
    MockRunViewResults as mockRunViewResults,
    /** @deprecated Use {@link MockEntities} instead. */
    MockEntities as mockEntities,
};

/**
 * Mock for @memberjunction/core
 * Used by Credentials/Engine unit tests
 */

import { vi } from 'vitest';

// ---- Configurable state ----
let mockLoadData: Map<string, unknown[]> = new Map();
let mockEntityObjects: Map<string, unknown> = new Map();
let mockEntityInfos: Array<{ ID: string; Name: string }> = [
    { ID: 'cred-entity-id', Name: 'MJ: Credentials' }
];

export function SetMockLoadData(entityName: string, data: unknown[]): void {
    mockLoadData.set(entityName, data);
}

/** @deprecated Use {@link SetMockLoadData}. */
export function setMockLoadData(entityName: string, data: unknown[]): void {
    return SetMockLoadData(entityName, data);
}

export function SetMockEntityObject(entityName: string, entity: unknown): void {
    mockEntityObjects.set(entityName, entity);
}

/** @deprecated Use {@link SetMockEntityObject}. */
export function setMockEntityObject(entityName: string, entity: unknown): void {
    return SetMockEntityObject(entityName, entity);
}

export function SetMockEntityInfos(infos: Array<{ ID: string; Name: string }>): void {
    mockEntityInfos = infos;
}

/** @deprecated Use {@link SetMockEntityInfos}. */
export function setMockEntityInfos(infos: Array<{ ID: string; Name: string }>): void {
    return SetMockEntityInfos(infos);
}

export function ClearAllCredentialMocks(): void {
    mockLoadData.clear();
    mockEntityObjects.clear();
    mockEntityInfos = [{ ID: 'cred-entity-id', Name: 'MJ: Credentials' }];
    _instances.clear();
}

/** @deprecated Use {@link ClearAllCredentialMocks}. */
export function clearAllCredentialMocks(): void {
    return ClearAllCredentialMocks();
}

// ---- BaseEngine singleton tracking ----
const _instances: Map<string, unknown> = new Map();

export function ResetEngineInstances(): void {
    _instances.clear();
}

/** @deprecated Use {@link ResetEngineInstances}. */
export function resetEngineInstances(): void {
    return ResetEngineInstances();
}

// ---- BaseEngine ----
export class BaseEngine<_T> {
    protected _isLoaded = false;

    protected async Load(
        params: Array<{ PropertyName: string; EntityName: string; CacheLocal?: boolean }>,
        _provider?: unknown,
        _forceRefresh?: boolean,
        _contextUser?: unknown
    ): Promise<void> {
        for (const param of params) {
            const data = mockLoadData.get(param.EntityName) || [];
            (this as Record<string, unknown>)[param.PropertyName] = data;
        }
        this._isLoaded = true;
    }

    protected TryThrowIfNotLoaded(): void {
        if (!this._isLoaded) {
            throw new Error('Engine has not been initialized. Call Config() first.');
        }
    }

    protected async RefreshItem(_propertyName: string): Promise<void> {
        // No-op in mock
    }

    protected static getInstance<U>(): U {
        const key = this.name || 'default';
        if (!_instances.has(key)) {
            _instances.set(key, new (this as unknown as new () => U)());
        }
        return _instances.get(key) as U;
    }
}

// ---- Metadata ----
export class Metadata {
    async GetEntityObject<T>(entityName: string, _contextUser?: unknown): Promise<T> {
        const entity = mockEntityObjects.get(entityName);
        if (entity) {
            return entity as T;
        }
        return {
            ID: 'mock-entity-id',
            Save: vi.fn().mockResolvedValue(true),
            Load: vi.fn().mockResolvedValue(true),
            GetAll: vi.fn().mockReturnValue({}),
            NewRecord: vi.fn(),
        } as unknown as T;
    }

    EntityByName(name: string): { ID: string; Name: string } | undefined {
        return mockEntityInfos.find(e =>
            e.Name?.trim().toLowerCase() === name.trim().toLowerCase()
        );
    }
}

// ---- UserInfo ----
export class UserInfo {
    ID: string;
    Name: string;
    Email: string;
    IsActive: boolean;
    Type?: string;
    IsOwner?: boolean;
    IsMagicLinkAnonymous?: boolean;
    WidgetGuestContext?: unknown;
    ImpersonationContext?: unknown;

    constructor(_provider?: unknown, data?: Record<string, unknown>) {
        this.ID = (data?.ID as string) || 'mock-user-id';
        this.Name = (data?.Name as string) || 'Mock User';
        this.Email = (data?.Email as string) || 'mock@example.com';
        this.IsActive = (data?.IsActive as boolean) ?? true;
        this.Type = data?.Type as string | undefined;
        this.IsOwner = data?.IsOwner as boolean | undefined;
    }
}

// ---- Types ----
export type EntityInfo = {
    ID: string;
    Name: string;
    CheckPermissions?: (user: UserInfo, type: string, throwError?: boolean) => boolean;
};

export type IMetadataProvider = {
    Entities: EntityInfo[];
    EntityByName?: (name: string) => EntityInfo | undefined;
};

// ---- Logging ----
export const LogError = vi.fn();
export const LogStatus = vi.fn();

// ---- System identity and usage stamps ----
// Stand-ins for a process with no system user. credential-engine.usage-stamps.test.ts replaces both
// with the real MJCore implementations, because there they are the behavior under test.
export const SYSTEM_USER_ID = 'ECAFCCEC-6A37-EF11-86D4-000D3A4E707E';
export const SYSTEM_USER_EMAIL = 'not.set@nowhere.com';
export const ANONYMOUS_USER_ID = '273910DF-28F1-45C1-A8F8-6E9AD8E5F008';
export const ANONYMOUS_USER_EMAIL = 'anonymous@magic-link.local';

export class WellKnownUserSource {
    public static readonly Instance = new WellKnownUserSource();
    public async GetSystemUserOr<T>(_provider: unknown, caller: T): Promise<T> {
        return caller;
    }
    public IsSystemUser(user: UserInfo | null | undefined): boolean {
        if (!user) return false;
        return user.ID?.toLowerCase() === SYSTEM_USER_ID.toLowerCase();
    }
}

export function IsSystemUserIdentity(userOrIdOrEmail: UserInfo | string | null | undefined): boolean {
    if (!userOrIdOrEmail) return false;
    if (typeof userOrIdOrEmail === 'string') {
        const norm = userOrIdOrEmail.trim().toLowerCase();
        return norm === SYSTEM_USER_ID.toLowerCase() || norm === SYSTEM_USER_EMAIL;
    }
    if (WellKnownUserSource.Instance.IsSystemUser(userOrIdOrEmail)) return true;
    return (
        userOrIdOrEmail.ID?.toLowerCase() === SYSTEM_USER_ID.toLowerCase() ||
        userOrIdOrEmail.Email?.trim().toLowerCase() === SYSTEM_USER_EMAIL
    );
}

export function IsAnonymousPrincipal(user: UserInfo | null | undefined): boolean {
    if (!user) return true;
    if (user.ID?.toLowerCase() === ANONYMOUS_USER_ID.toLowerCase()) return true;
    if (user.Email?.trim().toLowerCase() === ANONYMOUS_USER_EMAIL) return true;
    if (user.IsMagicLinkAnonymous === true) return true;
    if (Boolean(user.WidgetGuestContext)) return true;
    return false;
}

export function IsOwnerOrSystemUser(user: UserInfo | null | undefined): boolean {
    if (!user || IsAnonymousPrincipal(user)) return false;
    return user.IsOwner === true || user.Type?.trim().toLowerCase() === 'owner' || IsSystemUserIdentity(user);
}

export async function StampRecordAsSystem(_request: unknown): Promise<string> {
    return 'Stamped';
}

export const EntityPermissionType = { Read: 'Read', Create: 'Create', Update: 'Update', Delete: 'Delete' } as const;

export class CompositeKey {
    constructor(public readonly ID: string) {}
    public static FromID(id: string): CompositeKey {
        return new CompositeKey(id);
    }
}

export interface ImpersonationEntityRules {
    IsImpersonated(user: UserInfo): boolean;
    IsForbiddenEntity(entity: EntityInfo): boolean;
}

export class ImpersonationEntityPolicy {
    public static readonly Instance = new ImpersonationEntityPolicy();
    private rules: ImpersonationEntityRules | null = null;

    public Register(rules: ImpersonationEntityRules): void {
        this.rules = rules;
    }

    public Clear(): void {
        this.rules = null;
    }

    public IsImpersonated(user: UserInfo): boolean {
        return Boolean(user.ImpersonationContext) || (this.rules?.IsImpersonated(user) ?? false);
    }

    public IsForbidden(entity: EntityInfo, user: UserInfo): boolean {
        return this.IsImpersonated(user) && (this.rules === null || this.rules.IsForbiddenEntity(entity));
    }
}

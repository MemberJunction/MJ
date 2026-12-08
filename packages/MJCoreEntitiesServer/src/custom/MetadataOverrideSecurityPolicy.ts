import type { EntityFieldInfo, EntityInfo } from '@memberjunction/core';
import { RegisterMetadataOverrideTargetValidator } from '@memberjunction/core-entities';
import { SENSITIVE_RLS_ENTITY_NAMES } from '@memberjunction/generic-database-provider';

/**
 * Layer 2 — Hardcoded server-side security backstop denylist of entities that MUST NEVER be
 * targeted by `MJ: Metadata Overrides`, even if `Entity.AllowMetadataOverrides = 1` is forced
 * directly in SQL.
 *
 * Stored lowercased; always compare against trimmed, lowercased entity names.
 * Unions every explicit security/identity/permission/credential/audit/scheduler entity from the
 * approved architecture plan (§4.5) with {@link SENSITIVE_RLS_ENTITY_NAMES}.
 */
const EXPLICIT_DENYLISTED_ENTITIES: readonly string[] = [
    // Self- & Schema-Protection
    'MJ: Metadata Overrides',
    'MJ: Entities',
    'MJ: Entity Fields',
    'MJ: Entity Permissions',
    'MJ: Entity Field Permissions',
    'MJ: Row Level Security Filters',
    // Unified & Resource Permission Domains
    'MJ: Permission Domains',
    'MJ: AI Agent Permissions',
    'MJ: AI Skill Permissions',
    'MJ: Query Permissions',
    'MJ: Resource Permissions',
    'MJ: Artifact Permissions',
    'MJ: Collection Permissions',
    'MJ: Conversation Artifact Permissions',
    'MJ: Dashboard Permissions',
    'MJ: Dashboard Category Permissions',
    'MJ: File Storage Account Permissions',
    'MJ: MCP Server Connection Permissions',
    'MJ: Search Scope Permissions',
    'MJ: Graph Permissions',
    'MJ: Access Control Rules',
    'MJ: Entity Form Overrides',
    'MJ: Action Authorizations',
    'MJ: Action Filters',
    'MJ: Entity Action Filters',
    // Identity, RBAC & Authorization
    'MJ: Users',
    'MJ: User Roles',
    'MJ: Roles',
    'MJ: Authorizations',
    'MJ: Authorization Roles',
    'MJ: Application Roles',
    'MJ: Authentication Providers',
    'MJ: Identity Claims',
    'MJ: Identity Claim Types',
    'MJ: Communication Sender Permissions',
    // Keys, Credentials, Tokens & Encryption
    'MJ: API Keys',
    'MJ: API Key Scopes',
    'MJ: API Key Applications',
    'MJ: API Key Usage Logs',
    'MJ: API Applications',
    'MJ: API Application Scopes',
    'MJ: API Scopes',
    'MJ: Credentials',
    'MJ: Credential Categories',
    'MJ: Credential Types',
    'MJ: AI Agent Credentials',
    'MJ: AI Credential Bindings',
    'MJ: Encryption Keys',
    'MJ: Encryption Key Sources',
    'MJ: Encryption Algorithms',
    'MJ: User Connected Accounts',
    'MJ: User Connected Account Tokens',
    'MJ: User Connected Account Bindings',
    'MJ: User Connected Account Types',
    'MJ: O Auth Authorization States',
    'MJ: O Auth Tokens',
    'MJ: O Auth Client Registrations',
    'MJ: O Auth Auth Server Metadata Caches',
    'MJ: Magic Link Invites',
    'MJ: Magic Link Invite Roles',
    'MJ: Magic Link Invite Applications',
    'MJ: Magic Link Invite Allowed Domains',
    'MJ: Magic Link Invite Allowed Paths',
    'MJ: Magic Link Redemptions',
    'MJ: MCP Servers',
    'MJ: MCP Server Connections',
    // Schedulers, Audit & Ledgers
    'MJ: Scheduled Jobs',
    'MJ: Scheduled Job Runs',
    'MJ: Scheduled Job Types',
    'MJ: Audit Logs',
    'MJ: Record Changes',
    'MJ: Record Change Replay Runs',
    'MJ: Communication Consent Audit Logs',
];

let _cachedDenylistedEntities: ReadonlySet<string> | null = null;

/**
 * Lazily compiles and caches the lowercased set of entity names permanently barred from
 * `MJ: Metadata Overrides` (union of explicit security entities and `SENSITIVE_RLS_ENTITY_NAMES`).
 * Lazy initialization prevents module-import crashes in isolated unit-test environments that mock
 * `@memberjunction/generic-database-provider` without `SENSITIVE_RLS_ENTITY_NAMES`.
 */
export function GetMetadataOverrideDenylistedEntities(): ReadonlySet<string> {
    if (_cachedDenylistedEntities) {
        return _cachedDenylistedEntities;
    }
    const names = new Set<string>();
    for (const name of EXPLICIT_DENYLISTED_ENTITIES) {
        names.add(name.trim().toLowerCase());
    }
    if (SENSITIVE_RLS_ENTITY_NAMES) {
        for (const name of SENSITIVE_RLS_ENTITY_NAMES) {
            names.add(name.trim().toLowerCase());
        }
    }
    _cachedDenylistedEntities = names;
    return names;
}

/**
 * Lazy `ReadonlySet<string>` facade over {@link GetMetadataOverrideDenylistedEntities}.
 * Always wins over `Entity.AllowMetadataOverrides`.
 */
export const METADATA_OVERRIDE_DENYLISTED_ENTITIES: ReadonlySet<string> = {
    get size(): number {
        return GetMetadataOverrideDenylistedEntities().size;
    },
    has(value: string): boolean {
        return GetMetadataOverrideDenylistedEntities().has(value);
    },
    forEach(callbackfn: (value: string, value2: string, set: ReadonlySet<string>) => void, thisArg?: unknown): void {
        GetMetadataOverrideDenylistedEntities().forEach(callbackfn, thisArg);
    },
    entries(): SetIterator<[string, string]> {
        return GetMetadataOverrideDenylistedEntities().entries();
    },
    keys(): SetIterator<string> {
        return GetMetadataOverrideDenylistedEntities().keys();
    },
    values(): SetIterator<string> {
        return GetMetadataOverrideDenylistedEntities().values();
    },
    [Symbol.iterator](): SetIterator<string> {
        return GetMetadataOverrideDenylistedEntities()[Symbol.iterator]();
    },
};

/**
 * Layer 3 — Entity-specific sensitive capability/code columns excluded from `MJ: Metadata Overrides`
 * even on allowlisted entities. Keys and values are lowercased for case-insensitive lookup.
 */
export const METADATA_OVERRIDE_EXCLUDED_FIELDS: ReadonlyMap<string, ReadonlySet<string>> = new Map<
    string,
    ReadonlySet<string>
>([
    [
        'mj: actions',
        new Set<string>([
            'code',
            'driverclass',
            'type',
            'userprompt',
            'runtimeactionconfiguration',
            'codeapprovalstatus',
            'codeapprovalcomments',
            'codeapprovedbyuserid',
            'codeapprovedat',
            'codelocked',
            'forcecodegeneration',
        ]),
    ],
    [
        'mj: ai agents',
        new Set<string>([
            'driverclass',
            'owneruserid',
            'baseagentid',
            'configuration',
            'isrestricted',
            'searchscopeaccess',
            'isolation',
            'allowephemeralclienttools',
            'acceptunregisteredfiles',
            'allowmemorywrite',
            'payloaddownstreampaths',
            'payloadupstreampaths',
            'payloadselfreadpaths',
            'payloadselfwritepaths',
            'payloadscope',
            'attachmentstorageproviderid',
            'defaultstorageaccountid',
            'recordingstorageproviderid',
            'scopeconfig',
            'typeconfiguration',
        ]),
    ],
    [
        'mj: dashboards',
        new Set<string>([
            'code',
            'driverclass',
            'type',
            'approvalstatus',
            'approvalcomments',
            'approvedbyuserid',
            'approvedat',
            'approvedfingerprint',
            'userid',
            'scope',
        ]),
    ],
    ['mj: ai models', new Set<string>(['driverclass', 'driverimportpath'])],
    ['mj: ai model vendors', new Set<string>(['driverclass', 'driverimportpath'])],
    ['mj: templates', new Set<string>(['userid'])],
]);

/** Result of validating a target field against Layer 3 exclusion rules. */
export interface MetadataOverrideFieldCheckResult {
    readonly Field?: EntityFieldInfo;
    readonly Error?: string;
}

/**
 * Returns `true` when `entityName` is in the hardcoded Layer 2 security denylist.
 */
export function IsEntityDenylistedForMetadataOverrides(entityName: string | null | undefined): boolean {
    const normalized = (entityName ?? '').trim().toLowerCase();
    return normalized.length > 0 && GetMetadataOverrideDenylistedEntities().has(normalized);
}

/**
 * Enforces the two-layer fail-closed entity gate:
 * 1. Layer 2 hardcoded security backstop (`METADATA_OVERRIDE_DENYLISTED_ENTITIES`) — checked FIRST
 *    and ALWAYS wins even if `Entity.AllowMetadataOverrides` was forced to `1` in SQL.
 * 2. Layer 1 opt-in schema allow-list (`Entity.AllowMetadataOverrides === true`).
 *
 * Returns a human-readable refusal message, or `null` when the entity is permitted.
 */
export function ValidateEntityForMetadataOverride(entityInfo: EntityInfo | null | undefined): string | null {
    if (!entityInfo) {
        return 'Target entity could not be resolved in metadata.';
    }
    if (IsEntityDenylistedForMetadataOverrides(entityInfo.Name)) {
        return `Entity '${entityInfo.Name}' is permanently excluded from Metadata Overrides by the server security policy.`;
    }
    if (entityInfo.AllowMetadataOverrides !== true) {
        return `Entity '${entityInfo.Name}' does not allow Metadata Overrides (AllowMetadataOverrides is false).`;
    }
    return null;
}

/**
 * Enforces Layer 3 field-level exclusions against `entityInfo` and `fieldName`:
 * - Field must exist on `entityInfo`.
 * - Universal exclusions: primary keys (`IsPrimaryKey` / `IsSoftPrimaryKey`), `__mj_*` system
 *   columns, virtual fields, auto-increment columns, computed columns, and `!AllowUpdateAPI`.
 * - Entity-specific sensitive columns in {@link METADATA_OVERRIDE_EXCLUDED_FIELDS}.
 */
export function ValidateFieldForMetadataOverride(
    entityInfo: EntityInfo,
    fieldName: string | null | undefined,
): MetadataOverrideFieldCheckResult {
    const trimmed = (fieldName ?? '').trim();
    if (trimmed.length === 0) {
        return { Error: 'FieldName is required.' };
    }
    const normalizedField = trimmed.toLowerCase();
    const field = (entityInfo.Fields ?? []).find((f) => f.Name.toLowerCase() === normalizedField);
    if (!field) {
        return { Error: `Field '${trimmed}' does not exist on entity '${entityInfo.Name}'.` };
    }

    const universalError = checkUniversalFieldExclusions(entityInfo.Name, field);
    if (universalError) {
        return { Error: universalError };
    }

    const entityExcluded = METADATA_OVERRIDE_EXCLUDED_FIELDS.get(entityInfo.Name.trim().toLowerCase());
    if (entityExcluded?.has(field.Name.toLowerCase())) {
        return {
            Error: `Field '${entityInfo.Name}.${field.Name}' is excluded from Metadata Overrides by the server security policy.`,
        };
    }
    return { Field: field };
}

function checkUniversalFieldExclusions(entityName: string, field: EntityFieldInfo): string | null {
    if (field.IsPrimaryKey || field.IsSoftPrimaryKey) {
        return `Field '${entityName}.${field.Name}' is a primary key and cannot be overridden.`;
    }
    if (field.Name.toLowerCase().startsWith('__mj_')) {
        return `System column '${entityName}.${field.Name}' cannot be overridden.`;
    }
    if (field.IsVirtual) {
        return `Virtual field '${entityName}.${field.Name}' cannot be overridden.`;
    }
    if (field.AutoIncrement) {
        return `Auto-increment field '${entityName}.${field.Name}' cannot be overridden.`;
    }
    if (field.IsComputed) {
        return `Computed field '${entityName}.${field.Name}' cannot be overridden.`;
    }
    if (!field.AllowUpdateAPI) {
        return `Read-only field '${entityName}.${field.Name}' (AllowUpdateAPI is false) cannot be overridden.`;
    }
    return null;
}

// Register the full Layer 1 + Layer 2 + Layer 3 policy with @memberjunction/core-entities so
// decoupled server packages (e.g. @memberjunction/open-app-engine uninstall cleanup) enforce
// identical denylist and excluded-field checks without taking a direct dependency on this package.
RegisterMetadataOverrideTargetValidator((entityInfo, fieldInfo) => {
    const entityErr = ValidateEntityForMetadataOverride(entityInfo);
    if (entityErr) {
        return entityErr;
    }
    const fieldRes = ValidateFieldForMetadataOverride(entityInfo, fieldInfo.Name);
    return fieldRes.Error ?? null;
});

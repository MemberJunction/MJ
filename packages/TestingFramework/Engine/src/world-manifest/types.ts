/**
 * @fileoverview Pure TypeScript types for the unified WorldManifest contract.
 * Browser-safe: contains zero Node.js built-in imports.
 * @module @memberjunction/testing-engine
 */

/** Current supported WorldManifest schema version. */
export const WORLD_MANIFEST_SCHEMA_VERSION = 1; // Schema contract v1 literal

/** Canonical fixed-UUID test principal identifiers used across layers. */
export type WorldManifestCanonicalIdentityKey =
    | 'systemOwner'
    | 'admin'
    | 'editor'
    | 'viewer'
    | 'rlsTenantA'
    | 'rlsTenantB'
    | 'noGrant'
    | 'guestExternal'
    | 'apiKeyScoped'
    | 'impersonationTarget'
    | (string & {});

/** Metadata describing a single application layer in the OpenApp dependency DAG. */
export interface WorldManifestLayer {
    /** Unique slug identifying this layer (e.g. 'core-mj', 'bizapps-common'). */
    AppSlug: string;
    /** Semantic version or release tag of the layer. */
    Version: string;
    /** Exact git commit SHA this layer was built/seeded from. */
    GitSha: string;
    /** Whether this layer has commits after the prior edge tag. */
    HasNewCommitsSincePriorEdge: boolean;
    /** Upstream layer AppSlugs this layer depends on. */
    DependsOn: string[];
}

/** A canonical test principal seeded or bound into the test world. */
export interface WorldManifestIdentity {
    /** Canonical fixed UUID of the MJ: Users record. */
    UserId: string;
    /** Email address for lookup and dev-auth headers. */
    Email: string;
    /** Layer slug that owns this identity definition. */
    AppSlug: string;
    /** Optional human-readable description. */
    Description?: string;
    /** Optional MJ role names held by this identity. */
    RoleNames?: string[];
    /** Optional tenant isolation key for multi-tenant RLS suites. */
    TenantKey?: string;
}

/** A keyed domain record seeded into the shared test world. */
export interface WorldManifestRecord {
    /** MJ entity name (e.g. 'MJ: Queries', 'Common: People'). */
    Entity: string;
    /** Record primary key value (RFC-4122 UUID required for canonical non-scratch records). */
    Id: string;
    /** Layer slug that created/owns this record. */
    AppSlug: string;
    /** Optional human-meaningful key fields for assertions and lookups. */
    KeyFields?: Record<string, string | number | boolean | null>;
    /** Optional test ID that created this record. */
    CreatedByTestId?: string;
    /** True when the record is disposable scratch data rather than canonical world state. */
    Scratch?: boolean;
    /**
     * Optional key in `Records` that this entry aliases.
     * When present, must reference an existing record with the same `Entity` and `Id`.
     */
    AliasOf?: string;
}

/** Entity/field operations asserted by security expectations. */
export type WorldManifestSecurityOperation = 'read' | 'create' | 'update' | 'delete' | 'execute';

/** Expected access-control decision for a principal against an entity (and optional field). */
export interface WorldManifestSecurityExpectation {
    /** Identity key referencing {@link WorldManifest.Identities}. */
    Identity: string;
    /** Target MJ entity name. */
    Entity: string;
    /** Optional field name when asserting field-level security (FLS). */
    Field?: string;
    /** Operation being tested. */
    Operation: WorldManifestSecurityOperation;
    /** Expected enforcement outcome. */
    Expect: 'allow' | 'deny';
}

/** Mapping from an application / dashboard surface to required regression test IDs. */
export interface WorldManifestUiCoverageEntry {
    /** Application name in MJ Explorer. */
    AppName: string;
    /** Optional dashboard or resource name within the application. */
    DashboardOrResource?: string;
    /** Required test IDs (e.g. ['T001', 'T048']) covering this surface. */
    RequiredTestIds: string[];
}

/**
 * Unified, additive world manifest describing seeded identities, records,
 * security expectations, and UI coverage across an OpenApp dependency DAG.
 */
export interface WorldManifest {
    /** Schema version literal (currently `1`). */
    SchemaVersion: 1;
    /** Primary layer represented by this manifest (or topmost layer when composed). */
    Layer: WorldManifestLayer;
    /** Map of canonical identity key → identity descriptor. */
    Identities: Record<string, WorldManifestIdentity>;
    /** Map of dotted record key (e.g. 'world.mj.queries.revenueByRegion') → record descriptor. */
    Records: Record<string, WorldManifestRecord>;
    /** Declared RLS/FLS/entity permission expectations across layers. */
    SecurityExpectations: WorldManifestSecurityExpectation[];
    /** Declared UI regression coverage mappings across layers. */
    UiCoverageMap: WorldManifestUiCoverageEntry[];
    /** Optional topologically ordered list of all layers in a composed manifest. */
    Layers?: WorldManifestLayer[];
    /** ISO-8601 timestamp when this manifest was produced. */
    GeneratedAt: string;
}

/** Result returned by {@link ValidateWorldManifest}. */
export interface WorldManifestValidationResult {
    /** True when the input conforms to the WorldManifest schema. */
    Valid: boolean;
    /** Ordered list of schema validation errors (empty when Valid is true). */
    Errors: string[];
    /** Validated typed manifest when Valid is true. */
    Manifest?: WorldManifest;
}

/** Options controlling {@link ComposeWorldManifests}. */
export interface ComposeWorldManifestsOptions {
    /** When true, later manifests may overwrite an existing layer with the same AppSlug. */
    OverwriteLayers?: boolean;
}

/** Options controlling {@link ResolveWorldVariables}. */
export interface ResolveWorldVariablesOptions {
    /** When true (default), throw if any `{{world.*}}` token cannot be resolved. */
    Strict?: boolean;
}

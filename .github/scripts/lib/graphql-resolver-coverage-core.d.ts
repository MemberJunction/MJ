export type GraphQLOperationKind = 'Query' | 'Mutation' | 'Subscription';
export type ResolverSourceDir = 'resolvers' | 'generic';

export type PublicAllowlistCategory =
    | 'public'
    | 'introspection'
    | 'preauth-guest'
    | 'self-service-public';

export interface PublicAllowlistEntry {
    category: PublicAllowlistCategory;
    justification: string;
}

export interface ResolverOperationRecord {
    ResolverFile: string;
    SourceDir: ResolverSourceDir;
    OperationName: string;
    Kind: GraphQLOperationKind;
    MethodName: string;
    HasPublicDirective: boolean;
    HasRequireSystemUserDirective: boolean;
}

export interface ManifestOperationEntry {
    resolverFile: string;
    sourceDir: ResolverSourceDir;
    kind: GraphQLOperationKind;
    happyPathCovered: boolean;
    happyPathTestIds: string[];
    authNegativeCovered: boolean;
    authNegativeTestIds: string[];
    publicAllowlist?: PublicAllowlistEntry;
    uncoveredReason?: string;
    notes?: string;
}

export interface CoverageDebtBaseline {
    description?: string;
    maxMissingHappyPath: number;
    maxMissingAuthNegative: number;
    operations: string[];
}

export type ResolverFileCategory = 'generated-crud' | 'generated-base-extension' | 'hand-written';

export interface ResolverInventoryBreakdown {
    GeneratedCrudCount: number;
    GeneratedBaseExtensionCount: number;
    HandWrittenCount: number;
    GeneratedCrudFiles: string[];
    GeneratedBaseExtensionFiles: string[];
    HandWrittenFiles: string[];
}

export interface ResolverCoverageManifest {
    schemaVersion: number;
    resolverDirectories: string[];
    resolverFileCount: number;
    operationCount: number;
    burnDownQuotaPerRelease?: number;
    debtBaseline: CoverageDebtBaseline;
    operations: Record<string, ManifestOperationEntry>;
}

export interface BundleProbeInventory {
    HappyPath: ReadonlySet<string>;
    AuthNegative: ReadonlySet<string>;
}

export interface IntrospectionField {
    name: string;
}

export interface IntrospectionTypeDefinition {
    name: string;
    fields?: IntrospectionField[] | null;
}

export interface IntrospectionNamedTypeRef {
    name?: string | null;
}

export interface IntrospectionSchemaBody {
    queryType?: IntrospectionNamedTypeRef | null;
    mutationType?: IntrospectionNamedTypeRef | null;
    subscriptionType?: IntrospectionNamedTypeRef | null;
    types?: IntrospectionTypeDefinition[] | null;
}

export type IntrospectionSchemaPayload =
    | { data?: { __schema?: IntrospectionSchemaBody | null } | null }
    | { __schema?: IntrospectionSchemaBody | null }
    | IntrospectionSchemaBody;

export interface SchemaOperationRecord {
    OperationName: string;
    Kind: GraphQLOperationKind;
}

export type CoverageViolationCode =
    | 'INVALID_MANIFEST'
    | 'MISSING_RESOLVER_FILE'
    | 'MISSING_OPERATION'
    | 'STALE_OPERATION'
    | 'METADATA_MISMATCH'
    | 'MISSING_HAPPY_PATH_TEST_IDS'
    | 'MISSING_AUTH_NEGATIVE_TEST_IDS'
    | 'UNKNOWN_TEST_ID'
    | 'UNVERIFIED_BUNDLE_CLAIM'
    | 'NEW_COVERAGE_DEBT'
    | 'DEBT_BASELINE_EXCEEDED'
    | 'DEBT_BASELINE_GREW'
    | 'BURN_DOWN_QUOTA_NOT_MET'
    | 'STALE_DEBT_ENTRY'
    | 'INVALID_PUBLIC_ALLOWLIST'
    | 'DUPLICATE_OPERATION'
    | 'UNTRACKED_SCHEMA_OPERATION'
    | 'RESOLVER_FILE_COUNT_DRIFT'
    | 'OPERATION_COUNT_DRIFT'
    | 'BASE_REF_UNAVAILABLE'
    | 'BASE_MANIFEST_INVALID';

export interface CoverageViolation {
    Code: CoverageViolationCode;
    Message: string;
    OperationName?: string;
    ResolverFile?: string;
}

export interface CoverageRatchetResult {
    Ok: boolean;
    ResolverFileCount: number;
    CoveredResolverFileCount: number;
    OperationCount: number;
    ManifestOperationCount: number;
    HappyPathCoveredCount: number;
    AuthNegativeCoveredCount: number;
    AllowlistedPublicCount: number;
    MissingHappyPathCount: number;
    MissingAuthNegativeCount: number;
    DebtOperationCount: number;
    SchemaOperationCount: number;
    Inventory?: ResolverInventoryBreakdown;
    Violations: CoverageViolation[];
}

export interface EvaluateResolverCoverageInput {
    ResolverFiles: string[];
    Operations: ResolverOperationRecord[];
    Manifest: ResolverCoverageManifest;
    KnownTestIds?: ReadonlySet<string>;
    BundleInventories?: ReadonlyMap<string, BundleProbeInventory>;
    IntrospectionOps?: SchemaOperationRecord[];
    ExcludeSchemaPattern?: RegExp;
    BaseManifest?: ResolverCoverageManifest;
    BurnDownQuota?: number;
    Inventory?: ResolverInventoryBreakdown;
}

export interface GitBaseManifestResult {
    BaseManifest: ResolverCoverageManifest | null;
    ResolvedRef: string | null;
    ErrorCode?: 'BASE_REF_UNAVAILABLE' | 'BASE_MANIFEST_INVALID';
    Note?: string;
}

export interface CheckResolverCoverageOptions {
    RootDir?: string;
    ResolversPath?: string;
    ManifestPath?: string;
    SchemaPath?: string;
    ExcludeSchemaPattern?: string;
    BaseManifestPath?: string;
    BaseRef?: string;
    SkipGitBase?: boolean;
    FailOnMissingBaseRef?: boolean;
    BurnDownQuota?: number;
}

export interface CheckResolverCoverageOutput extends CoverageRatchetResult {
    BaseComparisonNote?: string;
    BaseComparisonRef?: string | null;
}

export declare const DEFAULT_RESOLVERS_REL: string;
export declare const DEFAULT_GENERIC_REL: string;
export declare const DEFAULT_MANIFEST_REL: string;
export declare const TEST_METADATA_SCAN_DIRS: readonly string[];
export declare const PEN_IT_BUNDLE_FILES: Readonly<Record<string, string>>;

export declare function ScanResolverSource(
    resolverFile: string,
    source: string,
    sourceDir?: ResolverSourceDir
): ResolverOperationRecord[];

export declare function ClassifyResolverFile(
    sourceDir: ResolverSourceDir | 'generated',
    source: string
): ResolverFileCategory;

export declare function ScanResolversDirectory(
    resolversDir: string,
    sourceDir?: ResolverSourceDir
): {
    ResolverFiles: string[];
    Operations: ResolverOperationRecord[];
    Inventory: ResolverInventoryBreakdown;
};

export declare function ScanAllMJServerResolvers(repoRoot: string): {
    ResolverFiles: string[];
    Operations: ResolverOperationRecord[];
    Inventory: ResolverInventoryBreakdown;
};

export declare function LoadKnownTestIds(repoRoot: string): Set<string>;
export declare function ExtractBundleProbeInventory(source: string): BundleProbeInventory;
export declare function CompareAgainstBaseManifest(
    currentManifest: ResolverCoverageManifest,
    baseManifest: ResolverCoverageManifest,
    options?: { BurnDownQuota?: number }
): CoverageViolation[];

export declare function LoadBaseManifestFromGit(
    repoRoot: string,
    explicitBaseRef?: string,
    options?: { FailOnMissingBaseRef?: boolean }
): GitBaseManifestResult;

export declare function LoadPenItBundleInventories(repoRoot: string): Map<string, BundleProbeInventory>;
export declare function ExtractOperationsFromIntrospection(payload: IntrospectionSchemaPayload): SchemaOperationRecord[];
export declare function LoadResolverCoverageManifest(manifestPath: string): ResolverCoverageManifest;
export declare function EvaluateResolverCoverage(input: EvaluateResolverCoverageInput): CoverageRatchetResult;
export declare function FormatCoverageReport(result: CoverageRatchetResult): string;
export declare function CheckResolverCoverage(options?: CheckResolverCoverageOptions): CheckResolverCoverageOutput;

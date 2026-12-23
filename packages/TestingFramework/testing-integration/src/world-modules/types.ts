/**
 * @fileoverview Types for the Core MJ world-module registry that absorbs loose
 * `packages/IntegrationTests/world/*.mjs` seeders under IntegrationTestDriver semantics.
 * @module @memberjunction/testing-integration
 */

/** Minimal descriptor for a registered Core MJ world seed module. */
export interface WorldModuleDescriptor {
    /** Stable canonical module identifier (e.g. 'core-mj/brand-core'). */
    Id: string;
    /** Source filename inside `packages/IntegrationTests/world/`. */
    FileName: string;
    /** Repository-relative path to the module file. */
    RelativePath: string;
    /** Functional domain group owning this world fixture. */
    Domain: string;
    /** Short description of the fixture entities and behaviors covered. */
    Description: string;
    /** Exact symbols exported by the underlying `.mjs` module. */
    ExportedSymbols: readonly string[];
    /** True when the module exposes a direct CLI entrypoint guard. */
    HasCliEntrypoint: boolean;
    /** Optional exported seed function name, if the module exposes one. */
    SeedFunctionName?: string;
    /** Optional exported cleanup/teardown function name, if the module exposes one. */
    CleanupFunctionName?: string;
    /** Optional exported record-count function name, if the module exposes one. */
    CountFunctionName?: string;
}

/** Record summary emitted into a WorldManifest layer after running a world module. */
export interface WorldModuleRecordSummary {
    /** MJ entity name (or table name for pure-fixture modules). */
    Entity: string;
    /** Dotted world key (e.g. 'world.mj.brandCore.northstar'). */
    Key: string;
    /** Created or discovered record ID, when known. */
    Id?: string;
    /** Owning application slug. */
    AppSlug: string;
}

/** Pluggable executor callback invoked by {@link RunWorldModule}. */
export type WorldModuleExecutor = (
    descriptor: WorldModuleDescriptor,
    context: {
        NoTeardown: boolean;
        ManifestLayer: string;
    }
) => Promise<{
    RecordCount: number;
    Records: WorldModuleRecordSummary[];
}>;

/** Options controlling {@link RunWorldModule}. */
export interface WorldModuleRunOptions {
    /** Explicit teardown override; falls back to MJ_IT_NO_TEARDOWN / MJ_ESTATE_CERTIFICATION. */
    NoTeardown?: boolean;
    /** Layer slug stamped on emitted record metadata (defaults to 'core-mj'). */
    ManifestLayer?: string;
    /** When true, return a planned result without invoking the executor. */
    DryRun?: boolean;
    /** Optional executor implementing the actual seed invocation. */
    Executor?: WorldModuleExecutor;
}

/** Outcome returned by {@link RunWorldModule}. */
export interface WorldModuleRunResult {
    ModuleId: string;
    FileName: string;
    Status: 'Seeded' | 'Planned' | 'Skipped' | 'Failed';
    TeardownSkipped: boolean;
    TeardownSkippedReason?: string;
    RecordCount: number;
    Records: WorldModuleRecordSummary[];
    ErrorMessage?: string;
}

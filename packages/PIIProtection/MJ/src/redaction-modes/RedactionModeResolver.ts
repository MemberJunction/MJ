/**
 * Provider-scoped `MJ: Redaction Modes` loader and ClassFactory plugin resolver (`RedactionModeResolver`).
 *
 * Loads active `MJ: Redaction Modes` rows via `RunView.FromMetadataProvider(provider)`, caches rows
 * per `IMetadataProvider` using a `WeakMap` (NEVER an unkeyed global mutable cache across providers!),
 * instantiates the row's `DriverClass` via `MJGlobal.Instance.ClassFactory.CreateInstance`, and registers
 * the resulting `IPIIRedactionOperator` into an L0 `PIIRedactionOperatorRegistry`.
 */

import { type IMetadataProvider, LogError, Metadata, RunView, type UserInfo } from '@memberjunction/core';
import type { MJRedactionModeEntity } from '@memberjunction/core-entities';
import { MJGlobal, NormalizeUUID, SafeJSONParse, UUIDsEqual } from '@memberjunction/global';
import {
    type IPIIRedactionOperator,
    PIIRedactionOperatorRegistry,
} from '@memberjunction/pii-protection';
import { KeyedHmacHashOperator } from '../PIIHashSecret.js';
import { BasePIIRedactionMode, type PIIRedactionModeDefaultConfig } from './BasePIIRedactionMode.js';
import { LoadBuiltInPIIRedactionModes } from './BuiltInRedactionModes.js';

/** Minimal projection of an `MJ: Redaction Modes` row required by the resolver. */
export interface RedactionModeRow {
    ID: string;
    Name: string;
    Description?: string | null;
    DriverClass: string;
    IsReversible: boolean;
    DefaultConfig?: string | null;
    IconClass?: string | null;
    DisplayOrder?: number | null;
    Status: MJRedactionModeEntity['Status'];
}

/** Resolved plugin bundle combining metadata row, driver instance, L0 operator, and parsed defaults. */
export interface ResolvedRedactionMode {
    Row: RedactionModeRow;
    Plugin: BasePIIRedactionMode;
    Operator: IPIIRedactionOperator;
    OperatorName: string;
    IsReversible: boolean;
    DefaultConfig: PIIRedactionModeDefaultConfig;
}

/** Optional loader override for unit tests or custom storage layers. */
export type RedactionModeRowLoader = (
    contextUser?: UserInfo,
    provider?: IMetadataProvider
) => Promise<RedactionModeRow[]>;

interface ProviderModeCacheEntry {
    Rows: RedactionModeRow[];
    LoadedAtMs: number;
}

/** Default per-provider metadata cache TTL in milliseconds (60 seconds). */
export const DEFAULT_REDACTION_MODE_CACHE_TTL_MS = 60_000; // 60s TTL keeps catalog lookups fast while picking up admin mode updates promptly

/**
 * Resolves `MJ: Redaction Modes` rows to instantiated `BasePIIRedactionMode` plugins and
 * L0 `IPIIRedactionOperator` instances, scoped strictly by `IMetadataProvider`.
 */
export class RedactionModeResolver {
    private readonly cacheByProvider = new WeakMap<IMetadataProvider, ProviderModeCacheEntry>();
    private readonly customLoader?: RedactionModeRowLoader;
    private readonly cacheTtlMs: number;

    constructor(options?: { Loader?: RedactionModeRowLoader; CacheTTLMs?: number }) {
        LoadBuiltInPIIRedactionModes();
        this.customLoader = options?.Loader;
        this.cacheTtlMs = options?.CacheTTLMs ?? DEFAULT_REDACTION_MODE_CACHE_TTL_MS;
    }

    /**
     * Loads all active `MJ: Redaction Modes` rows for `provider` (cached per provider via `WeakMap`).
     */
    public async LoadActiveModes(
        contextUser?: UserInfo,
        provider?: IMetadataProvider,
        forceRefresh: boolean = false
    ): Promise<RedactionModeRow[]> {
        if (this.customLoader) {
            const rows = await this.customLoader(contextUser, provider);
            return rows.filter((r) => r.Status === 'Active');
        }

        const effectiveProvider = provider ?? Metadata.Provider;
        if (!effectiveProvider) {
            return [];
        }

        if (!forceRefresh) {
            const cached = this.cacheByProvider.get(effectiveProvider);
            if (cached && Date.now() - cached.LoadedAtMs < this.cacheTtlMs) {
                return cached.Rows;
            }
        }

        const rv = RunView.FromMetadataProvider(effectiveProvider);
        const result = await rv.RunView<RedactionModeRow>(
            {
                EntityName: 'MJ: Redaction Modes',
                Fields: ['ID', 'Name', 'Description', 'DriverClass', 'IsReversible', 'DefaultConfig', 'IconClass', 'DisplayOrder', 'Status'],
                ExtraFilter: "Status = 'Active'",
                OrderBy: 'DisplayOrder ASC, Name ASC',
                ResultType: 'simple',
            },
            contextUser
        );

        if (!result.Success) {
            LogError(`RedactionModeResolver: failed to load MJ: Redaction Modes: ${result.ErrorMessage || 'unknown error'}`);
            throw new Error(`Failed to load MJ: Redaction Modes: ${result.ErrorMessage || 'unknown error'}`);
        }

        const activeRows = (result.Results ?? []).filter((r) => r.Status === 'Active');
        this.cacheByProvider.set(effectiveProvider, {
            Rows: activeRows,
            LoadedAtMs: Date.now(),
        });
        return activeRows;
    }

    /** Clears the cached mode list for a specific provider (no-op if not cached). */
    public InvalidateProvider(provider: IMetadataProvider): void {
        this.cacheByProvider.delete(provider);
    }

    /**
     * Resolves an active `MJ: Redaction Modes` row by `ID`, `Name` (case-insensitive), or `DriverClass`
     * (case-insensitive) and instantiates its `BasePIIRedactionMode` plugin via `ClassFactory`.
     */
    public async Resolve(
        idOrNameOrDriver: string,
        contextUser?: UserInfo,
        provider?: IMetadataProvider
    ): Promise<ResolvedRedactionMode | null> {
        const needle = idOrNameOrDriver.trim();
        if (needle.length === 0) {
            return null;
        }
        const rows = await this.LoadActiveModes(contextUser, provider);
        const row = this.findMatchingRow(rows, needle);
        if (!row) {
            return null;
        }
        return this.InstantiateRow(row);
    }

    /**
     * Resolves an active `MJ: Redaction Modes` row by `ID` specifically (using `UUIDsEqual`).
     */
    public async ResolveByID(
        redactionModeID: string,
        contextUser?: UserInfo,
        provider?: IMetadataProvider
    ): Promise<ResolvedRedactionMode | null> {
        const trimmed = redactionModeID.trim();
        if (trimmed.length === 0) {
            return null;
        }
        const rows = await this.LoadActiveModes(contextUser, provider);
        const row = rows.find((r) => UUIDsEqual(r.ID, trimmed));
        if (!row) {
            return null;
        }
        return this.InstantiateRow(row);
    }

    /**
     * Instantiates a single `RedactionModeRow`'s `BasePIIRedactionMode` plugin via `ClassFactory`
     * and converts it to an L0 `IPIIRedactionOperator`.
     */
    public InstantiateRow(row: RedactionModeRow): ResolvedRedactionMode {
        const driverKey = row.DriverClass?.trim();
        if (!driverKey) {
            throw new Error(`MJ: Redaction Modes row '${row.Name}' (${row.ID}) has an empty DriverClass.`);
        }
        const plugin = MJGlobal.Instance.ClassFactory.CreateInstance<BasePIIRedactionMode>(
            BasePIIRedactionMode,
            driverKey
        );
        if (!plugin || !(plugin instanceof BasePIIRedactionMode)) {
            throw new Error(
                `Redaction mode '${row.Name}' references DriverClass '${driverKey}', which is not registered with @RegisterClass(BasePIIRedactionMode, '${driverKey}').`
            );
        }

        const operator = plugin.ToOperator(row.DefaultConfig);
        const parsedConfig = this.parseDefaultConfig(row.DefaultConfig);
        return {
            Row: row,
            Plugin: plugin,
            Operator: operator,
            OperatorName: operator.Name,
            IsReversible: Boolean(row.IsReversible && operator.IsReversible),
            DefaultConfig: parsedConfig,
        };
    }

    /**
     * Builds a unique, collision-free per-row operator registry key for an `MJ: Redaction Modes` row
     * so multiple rows sharing the same `DriverClass` (with different `DefaultConfig`s) never overwrite
     * each other or clobber built-in operators in `PIIRedactionOperatorRegistry`.
     */
    public static GetScopedOperatorKey(row: Pick<RedactionModeRow, 'ID' | 'Name'>): string {
        const trimmedID = row.ID?.trim();
        if (trimmedID && trimmedID.length > 0) {
            return `__mj_redaction_mode:${NormalizeUUID(trimmedID)}`;
        }
        return `__mj_redaction_mode_name:${row.Name.trim().toLowerCase()}`;
    }

    /**
     * Builds a fresh `PIIRedactionOperatorRegistry` populated with all 5 L0 built-ins plus every
     * active `MJ: Redaction Modes` row (including custom customer-registered plugins), registered
     * under the row's unique scoped key and name without letting extra rows on a shared `DriverClass`
     * overwrite an already-registered base operator.
     */
    public async BuildOperatorRegistry(
        contextUser?: UserInfo,
        provider?: IMetadataProvider,
        baseRegistry?: PIIRedactionOperatorRegistry
    ): Promise<PIIRedactionOperatorRegistry> {
        const registry = baseRegistry ? baseRegistry.Clone() : PIIRedactionOperatorRegistry.CreateDefault();
        if (!baseRegistry) {
            // Ensure MJ-built registries never expose unsalted L0 HashOperator even if Hash row is disabled/filtered
            registry.Register(new KeyedHmacHashOperator());
        }
        const rows = await this.LoadActiveModes(contextUser, provider);
        for (const row of rows) {
            const resolved = this.InstantiateRow(row);
            const rowName = resolved.Row.Name.trim();
            const opName = resolved.Operator.Name.trim();
            const sameName = rowName.toLowerCase() === opName.toLowerCase();
            if (sameName || !registry.Has(opName)) {
                registry.Register(this.buildOperatorWithReversibility(resolved, opName));
            }
            if (!sameName) {
                registry.Register(this.buildOperatorWithReversibility(resolved, rowName));
            }
            this.RegisterResolvedScopedInto(resolved, registry);
        }
        return registry;
    }

    /**
     * Registers a single `ResolvedRedactionMode` into an existing `PIIRedactionOperatorRegistry`
     * under its canonical operator name (and row name when different), intended for single-mode
     * engines such as `CreateEngineForResolvedMode`.
     */
    public RegisterResolvedInto(
        resolved: ResolvedRedactionMode,
        registry: PIIRedactionOperatorRegistry
    ): void {
        registry.Register(this.buildOperatorWithReversibility(resolved, resolved.Operator.Name));
        if (resolved.Row.Name.trim().toLowerCase() !== resolved.Operator.Name.trim().toLowerCase()) {
            registry.Register(this.buildOperatorWithReversibility(resolved, resolved.Row.Name.trim()));
        }
    }

    /**
     * Registers a `ResolvedRedactionMode` ONLY under its unique per-row scoped key so multiple rows
     * sharing a `DriverClass` never overwrite each other or any operator already in `registry`.
     * Returns the unique scoped key for use as `Mode` or `EntityOperators[type].Type`.
     */
    public RegisterResolvedScopedInto(
        resolved: ResolvedRedactionMode,
        registry: PIIRedactionOperatorRegistry
    ): string {
        const scopedKey = RedactionModeResolver.GetScopedOperatorKey(resolved.Row);
        if (!registry.Has(scopedKey)) {
            registry.Register(this.buildOperatorWithReversibility(resolved, scopedKey));
        }
        return scopedKey;
    }

    private buildOperatorWithReversibility(
        resolved: ResolvedRedactionMode,
        name: string
    ): IPIIRedactionOperator {
        return {
            Name: name,
            IsReversible: resolved.IsReversible,
            Description: resolved.Operator.Description ?? resolved.Row.Description ?? undefined,
            Apply: (ctx) => resolved.Operator.Apply(ctx),
        };
    }

    private findMatchingRow(rows: readonly RedactionModeRow[], needle: string): RedactionModeRow | undefined {
        const byID = rows.find((r) => UUIDsEqual(r.ID, needle));
        if (byID) {
            return byID;
        }
        const lower = needle.toLowerCase();
        return (
            rows.find((r) => r.Name.trim().toLowerCase() === lower) ??
            rows.find((r) => r.DriverClass.trim().toLowerCase() === lower)
        );
    }

    private parseDefaultConfig(defaultConfigJson?: string | null): PIIRedactionModeDefaultConfig {
        if (!defaultConfigJson || defaultConfigJson.trim().length === 0) {
            return {};
        }
        const parsed = SafeJSONParse<Record<string, unknown>>(defaultConfigJson);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return {};
        }
        return parsed as PIIRedactionModeDefaultConfig;
    }
}

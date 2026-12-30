/**
 * @fileoverview Singleton registry for Record Digest source providers. OpenApps and core
 * source families register typed `IRecordDigestSourceProvider` implementations here.
 * @module @memberjunction/record-digests-base
 */

import { BaseSingleton } from '@memberjunction/global';
import type { MJRecordDigestTypeSourceEntity } from '@memberjunction/core-entities';
import type { IRecordDigestSourceProvider, RecordDigestSourceKind } from './types.js';

/**
 * Process-wide registry mapping `ProviderKey` (and default kind fallbacks) to
 * {@link IRecordDigestSourceProvider} instances.
 */
export class RecordDigestSourceProviderRegistry extends BaseSingleton<RecordDigestSourceProviderRegistry> {
    private readonly providersByKey = new Map<string, IRecordDigestSourceProvider>();
    private readonly defaultKeyByKind = new Map<RecordDigestSourceKind, string>();

    protected constructor() {
        super();
    }

    /** Process-wide singleton instance backed by `@memberjunction/global`. */
    public static get Instance(): RecordDigestSourceProviderRegistry {
        return super.getInstance<RecordDigestSourceProviderRegistry>();
    }

    /**
     * Registers a source provider by its unique `ProviderKey`.
     * @param provider - The provider implementation.
     * @param options - Optional flags to mark this provider as the default for its `SupportedKinds`.
     */
    public Register(
        provider: IRecordDigestSourceProvider,
        options?: { IsDefaultForKinds?: boolean },
    ): void {
        const key = provider.ProviderKey.trim().toLowerCase();
        if (!key) {
            throw new Error('IRecordDigestSourceProvider.ProviderKey must be non-empty.');
        }
        this.providersByKey.set(key, provider);
        if (options?.IsDefaultForKinds) {
            for (const kind of provider.SupportedKinds) {
                this.defaultKeyByKind.set(kind, key);
            }
        }
    }

    /** Unregisters a previously registered provider key. */
    public Unregister(providerKey: string): boolean {
        const key = providerKey.trim().toLowerCase();
        const removed = this.providersByKey.delete(key);
        for (const [kind, mappedKey] of this.defaultKeyByKind.entries()) {
            if (mappedKey === key) {
                this.defaultKeyByKind.delete(kind);
            }
        }
        return removed;
    }

    /** Looks up a provider by exact `ProviderKey` (case-insensitive). */
    public Get(providerKey: string): IRecordDigestSourceProvider | undefined {
        return this.providersByKey.get(providerKey.trim().toLowerCase());
    }

    /** Checks whether a provider key is registered. */
    public Has(providerKey: string): boolean {
        return this.providersByKey.has(providerKey.trim().toLowerCase());
    }

    /** Returns all registered source providers sorted by `ProviderKey`. */
    public List(): IRecordDigestSourceProvider[] {
        return Array.from(this.providersByKey.values()).sort((a, b) =>
            a.ProviderKey.localeCompare(b.ProviderKey),
        );
    }

    /**
     * Resolves the registered provider for a `MJ: Record Digest Type Sources` row.
     * Prefers explicit `source.ProviderKey`; falls back to the registered default for `source.Kind`
     * only when `source.ProviderKey` is unset (never silently substitutes for a missing plugin key).
     */
    public ResolveForSource(source: MJRecordDigestTypeSourceEntity): IRecordDigestSourceProvider | undefined {
        const explicitKey = source.ProviderKey?.trim();
        if (explicitKey) {
            return this.Get(explicitKey);
        }
        const defaultKey = this.defaultKeyByKind.get(source.Kind);
        return defaultKey ? this.providersByKey.get(defaultKey) : undefined;
    }
}

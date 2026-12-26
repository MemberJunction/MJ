/**
 * Pluggable `PIIVault` storage interface and default in-memory implementation.
 *
 * Uses explicit TTL expiration (`SweepExpired`) and deterministic teardown (`Dispose`)
 * with ZERO arbitrary entry count caps.
 */

import type { PIIEntityType } from '../types.js';

/** One stored pseudonymization entry inside a `PIIVault`. */
export interface PIIVaultEntry {
    Token: string;
    EntityType: PIIEntityType;
    NormalizedKey: string;
    OriginalValue: string;
    CreatedAt: number;
}

/** Serializable snapshot of a `PIIVault` for persistence layers. */
export interface PIIVaultSnapshot {
    VaultID: string;
    OwnerUserID?: string;
    ConversationID?: string;
    CreatedAt: number;
    ExpiresAt?: number;
    Counters: Record<string, number>;
    Entries: PIIVaultEntry[];
}

/** Pluggable persistence backend for `PIIVaultSnapshot` records. */
export interface IPIIVaultStorage {
    Save(snapshot: PIIVaultSnapshot): Promise<void>;
    Load(vaultID: string): Promise<PIIVaultSnapshot | undefined>;
    Delete(vaultID: string): Promise<boolean>;
    Has(vaultID: string): Promise<boolean>;
    SweepExpired(nowMs?: number): Promise<number>;
    Dispose(): Promise<void>;
}

/**
 * Default zero-dependency in-memory `IPIIVaultStorage` backed by a `Map`
 * with deterministic `SweepExpired()` and `Dispose()` lifecycle cleanup.
 */
export class InMemoryPIIVaultStorage implements IPIIVaultStorage {
    private readonly store = new Map<string, PIIVaultSnapshot>();

    public async Save(snapshot: PIIVaultSnapshot): Promise<void> {
        this.store.set(snapshot.VaultID, this.cloneSnapshot(snapshot));
    }

    public async Load(vaultID: string): Promise<PIIVaultSnapshot | undefined> {
        const snapshot = this.store.get(vaultID);
        if (!snapshot) {
            return undefined;
        }
        if (snapshot.ExpiresAt !== undefined && Date.now() >= snapshot.ExpiresAt) {
            this.store.delete(vaultID);
            return undefined;
        }
        return this.cloneSnapshot(snapshot);
    }

    public async Delete(vaultID: string): Promise<boolean> {
        return this.store.delete(vaultID);
    }

    public async Has(vaultID: string): Promise<boolean> {
        const loaded = await this.Load(vaultID);
        return loaded !== undefined;
    }

    public async SweepExpired(nowMs: number = Date.now()): Promise<number> {
        let removed = 0;
        for (const [key, snapshot] of this.store.entries()) {
            if (snapshot.ExpiresAt !== undefined && nowMs >= snapshot.ExpiresAt) {
                this.store.delete(key);
                removed++;
            }
        }
        return removed;
    }

    public async Dispose(): Promise<void> {
        this.store.clear();
    }

    /** Returns the current number of stored vault snapshots (including any not yet swept). */
    public get Size(): number {
        return this.store.size;
    }

    private cloneSnapshot(snapshot: PIIVaultSnapshot): PIIVaultSnapshot {
        return {
            VaultID: snapshot.VaultID,
            OwnerUserID: snapshot.OwnerUserID,
            ConversationID: snapshot.ConversationID,
            CreatedAt: snapshot.CreatedAt,
            ExpiresAt: snapshot.ExpiresAt,
            Counters: { ...snapshot.Counters },
            Entries: snapshot.Entries.map((e) => ({ ...e })),
        };
    }
}

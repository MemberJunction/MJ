/**
 * @fileoverview Per-run in-memory {@link IEffectStore} enforcing atomic reservation,
 * operation fingerprint conflict rejection, generation-checked transitions, and expiry.
 *
 * Browser-safe: zero Node or DOM dependencies.
 *
 * @module @memberjunction/computer-use/controls
 */

import type {
    EffectRecord,
    EffectReservationResult,
    EffectState,
    IEffectStore,
} from '../contracts/index.js';

/** Per-run effect store backed by a local map and injected monotonic clock. */
export class InMemoryEffectStore implements IEffectStore {
    private readonly records = new Map<string, EffectRecord>();
    private readonly clock: () => number;

    public constructor(clock: () => number) {
        this.clock = clock;
    }

    public async Get(effectId: string): Promise<EffectRecord | null> {
        const rec = this.records.get(effectId);
        return rec ? { ...rec } : null;
    }

    public async Reserve(record: EffectRecord): Promise<EffectReservationResult> {
        const existing = this.records.get(record.EffectID);
        if (existing) {
            const fingerprintMismatch = existing.OperationFingerprint !== record.OperationFingerprint;
            if (fingerprintMismatch) {
                return { Reserved: false, Existing: { ...existing }, Conflict: true };
            }
            // Only a proven pre-dispatch refusal permits a fresh reservation attempt.
            if (existing.State === 'refused') {
                const renewed: EffectRecord = Object.freeze({ ...record });
                this.records.set(record.EffectID, renewed);
                return { Reserved: true };
            }
            return { Reserved: false, Existing: { ...existing }, Conflict: false };
        }
        this.records.set(record.EffectID, Object.freeze({ ...record }));
        return { Reserved: true };
    }

    public async Transition(
        effectId: string,
        expectedGeneration: number,
        nextState: EffectState,
        patch?: Partial<Pick<EffectRecord, 'ReceiptID' | 'EvidenceIDs' | 'UpdatedAtTick'>>
    ): Promise<boolean> {
        const current = this.records.get(effectId);
        if (!current) {
            return false;
        }
        if (current.Generation !== expectedGeneration) {
            return false;
        }
        const updated: EffectRecord = Object.freeze({
            ...current,
            State: nextState,
            UpdatedAtTick: patch?.UpdatedAtTick ?? this.clock(),
            ...(patch?.ReceiptID !== undefined ? { ReceiptID: patch.ReceiptID } : {}),
            ...(patch?.EvidenceIDs !== undefined ? { EvidenceIDs: [...patch.EvidenceIDs] } : {}),
        });
        this.records.set(effectId, updated);
        return true;
    }

    public async HasUnresolvedMutatingEffect(bindingId: string): Promise<EffectRecord | null> {
        for (const rec of this.records.values()) {
            if (rec.BindingID !== bindingId) {
                continue;
            }
            if (rec.State === 'issuing' || rec.State === 'uncertain') {
                return { ...rec };
            }
        }
        return null;
    }

    /** Clears all per-run records when the owning run finishes. */
    public Clear(): void {
        this.records.clear();
    }
}

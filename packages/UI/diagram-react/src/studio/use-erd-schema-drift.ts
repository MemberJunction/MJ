/**
 * L2R React 19 hook computing non-blocking page-scoped ERD schema drift and
 * building optimistic-hash `ApplyErdSchemaRefresh` operations using shared L0 hashing.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
    ComputeErdRefreshHashes,
    DiffErdSchemaDrift,
    type ApplyErdSchemaRefresh,
    type DiagramDocument,
    type ErdMetadataSnapshot,
    type ErdPageDrift,
} from '@memberjunction/diagram-core';

/** Injected host resolver returning the authorized metadata snapshot for the current viewer. */
export type ErdMetadataSnapshotResolver = { ResolveSnapshot: () => Promise<ErdMetadataSnapshot> } | (() => Promise<ErdMetadataSnapshot>);

/** Options for {@link useErdSchemaDrift}. */
export interface UseErdSchemaDriftOptions {
    Document: DiagramDocument;
    PageID: string;
    BaseRevision: string;
    Resolver: ErdMetadataSnapshotResolver | null;
}

/** Return value of {@link useErdSchemaDrift}. */
export interface UseErdSchemaDriftResult {
    Drift: ErdPageDrift | null;
    Snapshot: ErdMetadataSnapshot | null;
    Dismissed: boolean;
    DismissCurrentDrift: () => void;
    BuildRefreshOperation: (entityIds: readonly string[]) => ApplyErdSchemaRefresh | null;
    CheckNow: () => void;
}

/** Computes non-blocking page-scoped schema drift with revision-scoped dismissal and shared hash building. */
export function UseErdSchemaDrift(options: UseErdSchemaDriftOptions): UseErdSchemaDriftResult {
    const [snapshot, setSnapshot] = useState<ErdMetadataSnapshot | null>(null);
    const [dismissedSig, setDismissedSig] = useState<string | null>(null);

    const checkNow = useCallback(async () => {
        if (!options.Resolver) return;
        try {
            const snap = typeof options.Resolver === "function" ? await options.Resolver() : await options.Resolver.ResolveSnapshot();
            setSnapshot(snap);
        } catch {
            // Non-blocking: failed metadata checks keep the editable diagram usable
        }
    }, [options.Resolver]);

    useEffect(() => {
        void checkNow();
    }, [checkNow, options.Document.ID]);

    const drift = useMemo<ErdPageDrift | null>(() => {
        if (!snapshot) return null;
        const pageDrifts = DiffErdSchemaDrift(options.Document, snapshot);
        return pageDrifts.find((p) => p.PageID === options.PageID) ?? pageDrifts[0] ?? null;
    }, [options.Document, options.PageID, snapshot]);

    const driftSig = useMemo(() => {
        if (!drift) return null;
        return `${drift.PageID}:${drift.Columns.length}:${drift.ForeignKeys.length}`;
    }, [drift]);

    const buildRefreshOperation = useCallback(
        (entityIds: readonly string[]): ApplyErdSchemaRefresh | null => {
            if (!snapshot || entityIds.length === 0) return null;
            const hashes = ComputeErdRefreshHashes(options.Document, options.PageID, snapshot, entityIds);
            if (!hashes) return null;

            return {
                Kind: 'ApplyErdSchemaRefresh',
                BaseRevision: options.BaseRevision,
                PageID: options.PageID,
                EntityIDs: [...entityIds],
                ExpectedBaselineHash: hashes.ExpectedBaselineHash,
                ExpectedMetadataHash: hashes.ExpectedMetadataHash,
            };
        },
        [options.BaseRevision, options.Document, options.PageID, snapshot],
    );

    return {
        Drift: drift,
        Snapshot: snapshot,
        Dismissed: Boolean(driftSig && dismissedSig === driftSig),
        DismissCurrentDrift: () => setDismissedSig(driftSig),
        BuildRefreshOperation: buildRefreshOperation,
        CheckNow: () => {
            void checkNow();
        },
    };
}

/** @deprecated React hook alias for {@link UseErdSchemaDrift}. */
export const useErdSchemaDrift = UseErdSchemaDrift;

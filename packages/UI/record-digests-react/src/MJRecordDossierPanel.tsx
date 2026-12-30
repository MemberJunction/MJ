/**
 * @fileoverview Pure L1R React 19 embeddable Record Dossier panel wrapping
 * `MJRecordDigestWorkspace` with zero `@memberjunction/core` dependencies.
 * @module @memberjunction/record-digests-react
 */

import { useCallback, useState } from 'react';
import {
    BuildSyntheticICFWorkspaceState,
    type RecordDigestWorkspaceState,
} from '@memberjunction/record-digests-core';
import { MJRecordDigestWorkspace } from './MJRecordDigestWorkspace.js';

export interface RecordDigestRefreshOutcome {
    Status: string;
    VersionNumber: number;
    ActualCostUSD: number;
}

export interface MJRecordDossierPanelProps {
    EntityName: string;
    RecordID: string;
    DigestTypeKey: string;
    InitialState?: RecordDigestWorkspaceState;
    OnRefreshRequest?: (params: {
        EntityName: string;
        RecordID: string;
        DigestTypeKey: string;
    }) => Promise<RecordDigestRefreshOutcome | null | void>;
    OnRecordOpenRequested?: (entityName: string, recordId: string) => void;
}

/** Pure L1R embeddable Record Dossier panel for any React entity surface. */
export function MJRecordDossierPanel(props: MJRecordDossierPanelProps) {
    const [state, setState] = useState<RecordDigestWorkspaceState>(
        () => props.InitialState ?? BuildSyntheticICFWorkspaceState(),
    );

    const handleRefresh = useCallback(async (digestTypeKey: string) => {
        if (!props.OnRefreshRequest) return;
        try {
            const out = await props.OnRefreshRequest({
                EntityName: props.EntityName,
                RecordID: props.RecordID,
                DigestTypeKey: digestTypeKey,
            });
            if (!out) return;
            setState((prev) => ({
                ...prev,
                Dossier: {
                    ...prev.Dossier,
                    RefreshProgressPct: 100,
                    RefreshStageText: `RecordDigest.Refresh completed: ${out.Status} (v${out.VersionNumber}, $${out.ActualCostUSD.toFixed(2)})`,
                },
            }));
        } catch (error) {
            setState((prev) => ({
                ...prev,
                Dossier: {
                    ...prev.Dossier,
                    RefreshProgressPct: 100,
                    RefreshStageText: `Refresh status: ${error instanceof Error ? error.message : String(error)}`,
                },
            }));
        }
    }, [props.OnRefreshRequest, props.EntityName, props.RecordID]);

    return (
        <MJRecordDigestWorkspace
            State={state}
            ActiveTab="dossier"
            HideSubnav={true}
            Callbacks={{
                OnRefreshDigest: (key) => { void handleRefresh(key); },
                OnRecordOpenRequested: props.OnRecordOpenRequested,
            }}
        />
    );
}

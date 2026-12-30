/**
 * @fileoverview React 19 L1R wrapper mounting `RecordDigestWorkspaceController` cleanly.
 * @module @memberjunction/record-digests-react
 */

import { useEffect, useRef } from 'react';
import type {
    RecordDigestWorkspaceCallbacks,
    RecordDigestWorkspaceState,
    RecordDigestWorkspaceTab,
} from '@memberjunction/record-digests-core';
import { RecordDigestWorkspaceController } from '@memberjunction/record-digests-core/dom';

export interface MJRecordDigestWorkspaceProps {
    State?: RecordDigestWorkspaceState;
    ActiveTab?: RecordDigestWorkspaceTab;
    HideSubnav?: boolean;
    Callbacks?: RecordDigestWorkspaceCallbacks;
    ClassName?: string;
}

/** L1R presentational React wrapper over the shared L1 `RecordDigestWorkspaceController`. */
export function MJRecordDigestWorkspace(props: MJRecordDigestWorkspaceProps) {
    const hostRef = useRef<HTMLDivElement | null>(null);
    const ctrlRef = useRef<RecordDigestWorkspaceController | null>(null);
    const callbacksRef = useRef<RecordDigestWorkspaceCallbacks | undefined>(props.Callbacks);
    callbacksRef.current = props.Callbacks;

    useEffect(() => {
        if (!hostRef.current) return;
        const ctrl = new RecordDigestWorkspaceController({
            Container: hostRef.current,
            InitialState: props.State,
            HideSubnav: props.HideSubnav,
            Callbacks: {
                OnTabChanged: (t) => callbacksRef.current?.OnTabChanged?.(t),
                OnRefreshDigest: (k) => callbacksRef.current?.OnRefreshDigest?.(k),
                OnVersionChanged: (v) => callbacksRef.current?.OnVersionChanged?.(v),
                OnDigestTypeChanged: (k) => callbacksRef.current?.OnDigestTypeChanged?.(k),
                OnToggleDiff: (s) => callbacksRef.current?.OnToggleDiff?.(s),
                OnCitationSelected: (c) => callbacksRef.current?.OnCitationSelected?.(c),
                OnResolveDisambiguation: (id, d) => callbacksRef.current?.OnResolveDisambiguation?.(id, d),
                OnToggleSourceEnabled: (k, e) => callbacksRef.current?.OnToggleSourceEnabled?.(k, e),
                OnSaveTypePolicy: (s) => callbacksRef.current?.OnSaveTypePolicy?.(s),
                OnQueueControlAction: (a) => callbacksRef.current?.OnQueueControlAction?.(a),
                OnRecordOpenRequested: (e, id) => callbacksRef.current?.OnRecordOpenRequested?.(e, id),
            },
        });
        ctrlRef.current = ctrl;
        if (props.ActiveTab) {
            ctrl.SetActiveTab(props.ActiveTab);
        }
        return () => {
            ctrl.Destroy();
            ctrlRef.current = null;
        };
    }, [props.HideSubnav]);

    useEffect(() => {
        if (ctrlRef.current && props.State) {
            ctrlRef.current.SetState(props.State);
        }
    }, [props.State]);

    useEffect(() => {
        if (ctrlRef.current && props.ActiveTab && ctrlRef.current.GetState().ActiveTab !== props.ActiveTab) {
            ctrlRef.current.SetActiveTab(props.ActiveTab);
        }
    }, [props.ActiveTab]);

    return <div ref={hostRef} className={props.ClassName} data-testid="mj-record-digest-workspace" />;
}

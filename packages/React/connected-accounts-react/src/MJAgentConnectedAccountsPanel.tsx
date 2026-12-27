/**
 * Thin L1R React wrapper over `@memberjunction/connected-accounts-core/dom`
 * {@link MJAgentConnectedAccountsController}. Zero duplicated rendering or state logic.
 */

import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import type {
  AgentAccountBindingRow,
  BatchCommitResult,
  BatcherStatusSnapshot,
  BindingChangeOperation,
  OrphanedCommitErrorInfo,
} from '@memberjunction/connected-accounts-core';
import {
  MJAgentConnectedAccountsController,
  type MJAgentConnectedAccountsState,
} from '@memberjunction/connected-accounts-core/dom';

/** Strict PascalCase props for {@link MJAgentConnectedAccountsPanel}. */
export interface MJAgentConnectedAccountsPanelProps {
  AgentId: string;
  AgentName: string;
  Rows: readonly AgentAccountBindingRow[];
  IsLoading?: boolean;
  ErrorMessage?: string | null;
  DebounceMs?: number;
  ClassName?: string;
  OnCommitBatch: (
    operations: readonly BindingChangeOperation[],
  ) => Promise<BatchCommitResult | void>;
  OnOpenConnectedAccounts?: () => void;
  OnStatusChange?: (snapshot: BatcherStatusSnapshot) => void;
  OnAfterCommit?: (info: {
    SavedChangeCount: number;
    OperationCount: number;
    Operations: readonly BindingChangeOperation[];
  }) => void;
  OnOrphanedCommitError?: (info: OrphanedCommitErrorInfo) => void;
}

/** Imperative ref handle exposed by {@link MJAgentConnectedAccountsPanel}. */
export interface MJAgentConnectedAccountsPanelHandle {
  FlushNow: () => Promise<boolean>;
  UndoPending: () => void;
  GetState: () => MJAgentConnectedAccountsState | null;
}

/** Thin React component mounting {@link MJAgentConnectedAccountsController}. */
export const MJAgentConnectedAccountsPanel = forwardRef<
  MJAgentConnectedAccountsPanelHandle,
  MJAgentConnectedAccountsPanelProps
>(function MJAgentConnectedAccountsPanel(props, ref) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const controllerRef = useRef<MJAgentConnectedAccountsController | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;

  useImperativeHandle(
    ref,
    () => ({
      FlushNow: async () => (controllerRef.current ? controllerRef.current.FlushNow() : true),
      UndoPending: () => controllerRef.current?.UndoPending(),
      GetState: () => controllerRef.current?.GetState() ?? null,
    }),
    [],
  );

  useEffect(() => {
    const el = hostRef.current;
    if (!el) {
      return undefined;
    }
    const controller = new MJAgentConnectedAccountsController(el, {
      AgentId: propsRef.current.AgentId,
      AgentName: propsRef.current.AgentName,
      Rows: propsRef.current.Rows,
      IsLoading: propsRef.current.IsLoading,
      ErrorMessage: propsRef.current.ErrorMessage,
      DebounceMs: propsRef.current.DebounceMs,
      OnCommitBatch: (ops) => propsRef.current.OnCommitBatch(ops),
      OnOpenConnectedAccounts: propsRef.current.OnOpenConnectedAccounts
        ? () => propsRef.current.OnOpenConnectedAccounts?.()
        : undefined,
      OnStatusChange: (snapshot) => propsRef.current.OnStatusChange?.(snapshot),
      OnAfterCommit: (info) => propsRef.current.OnAfterCommit?.(info),
      OnOrphanedCommitError: (info) => propsRef.current.OnOrphanedCommitError?.(info),
    });
    controllerRef.current = controller;
    return () => {
      const pending = controller.GetState().Batcher.PendingOperationCount;
      if (pending > 0) {
        void controller.FlushNow().finally(() => controller.Destroy());
      } else {
        controller.Destroy();
      }
      controllerRef.current = null;
    };
  }, []);

  useEffect(() => {
    controllerRef.current?.Update({
      AgentId: props.AgentId,
      AgentName: props.AgentName,
      Rows: props.Rows,
      IsLoading: props.IsLoading,
      ErrorMessage: props.ErrorMessage,
      DebounceMs: props.DebounceMs,
      OnOpenConnectedAccounts: props.OnOpenConnectedAccounts
        ? () => propsRef.current.OnOpenConnectedAccounts?.()
        : undefined,
    });
  }, [
    props.AgentId,
    props.AgentName,
    props.Rows,
    props.IsLoading,
    props.ErrorMessage,
    props.DebounceMs,
    props.OnOpenConnectedAccounts,
  ]);

  return <div ref={hostRef} className={props.ClassName} />;
});

/**
 * Thin L1R React wrapper over `@memberjunction/connected-accounts-core/dom`
 * {@link MJAccessBindingsDrawerController}. Zero duplicated rendering or state logic.
 */

import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import type {
  BatchCommitResult,
  BatcherStatusSnapshot,
  BindingChangeOperation,
  BindingTargetDescriptor,
  ConnectedAccountDescriptor,
  OrphanedCommitErrorInfo,
  TargetBindingState,
} from '@memberjunction/connected-accounts-core';
import {
  MJAccessBindingsDrawerController,
  type MJAccessBindingsDrawerState,
} from '@memberjunction/connected-accounts-core/dom';

/** Strict PascalCase props for {@link MJAccessBindingsDrawer}. */
export interface MJAccessBindingsDrawerProps {
  Visible: boolean;
  Account: ConnectedAccountDescriptor | null;
  Agents: readonly BindingTargetDescriptor[];
  Applications: readonly BindingTargetDescriptor[];
  Bindings: readonly TargetBindingState[];
  CurrentUserId?: string | null;
  DebounceMs?: number;
  Contained?: boolean;
  ClassName?: string;
  OnCommitBatch: (
    operations: readonly BindingChangeOperation[],
  ) => Promise<BatchCommitResult | void>;
  OnClosed?: () => void;
  OnStatusChange?: (snapshot: BatcherStatusSnapshot) => void;
  OnAfterCommit?: (info: {
    SavedChangeCount: number;
    OperationCount: number;
    Operations: readonly BindingChangeOperation[];
  }) => void;
  OnOrphanedCommitError?: (info: OrphanedCommitErrorInfo) => void;
}

/** Imperative ref handle exposed by {@link MJAccessBindingsDrawer}. */
export interface MJAccessBindingsDrawerHandle {
  FlushNow: () => Promise<boolean>;
  UndoPending: () => void;
  GetState: () => MJAccessBindingsDrawerState | null;
}

/** Thin React component mounting {@link MJAccessBindingsDrawerController}. */
export const MJAccessBindingsDrawer = forwardRef<
  MJAccessBindingsDrawerHandle,
  MJAccessBindingsDrawerProps
>(function MJAccessBindingsDrawer(props, ref) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const controllerRef = useRef<MJAccessBindingsDrawerController | null>(null);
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
    const controller = new MJAccessBindingsDrawerController(el, {
      Visible: propsRef.current.Visible,
      Account: propsRef.current.Account,
      Agents: propsRef.current.Agents,
      Applications: propsRef.current.Applications,
      Bindings: propsRef.current.Bindings,
      CurrentUserId: propsRef.current.CurrentUserId,
      DebounceMs: propsRef.current.DebounceMs,
      Contained: propsRef.current.Contained,
      OnCommitBatch: (ops) => propsRef.current.OnCommitBatch(ops),
      OnClosed: () => propsRef.current.OnClosed?.(),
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
      Visible: props.Visible,
      Account: props.Account,
      Agents: props.Agents,
      Applications: props.Applications,
      Bindings: props.Bindings,
      CurrentUserId: props.CurrentUserId,
      DebounceMs: props.DebounceMs,
      Contained: props.Contained,
    });
  }, [
    props.Visible,
    props.Account,
    props.Agents,
    props.Applications,
    props.Bindings,
    props.CurrentUserId,
    props.DebounceMs,
    props.Contained,
  ]);

  return <div ref={hostRef} className={props.ClassName} />;
});

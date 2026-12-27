/**
 * Thin L1R React wrapper over `@memberjunction/connected-accounts-core/dom`
 * {@link MJBindingRequestCardController}. Zero duplicated rendering or state logic.
 */

import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import type {
  BindingRequestCardModel,
  BindingRequestPhase,
  BindingRequestPresentation,
} from '@memberjunction/connected-accounts-core';
import {
  MJBindingRequestCardController,
  type BindingRequestActionOutcome,
  type BindingRequestPrimaryActionArgs,
  type MJBindingRequestCardState,
} from '@memberjunction/connected-accounts-core/dom';

/** Strict PascalCase props for {@link MJBindingRequestCard}. */
export interface MJBindingRequestCardProps {
  Model: BindingRequestCardModel;
  Presentation?: BindingRequestPresentation;
  ShowManageLink?: boolean;
  ShowCancelButton?: boolean;
  CancelLabel?: string;
  Disabled?: boolean;
  RequireTrustedClick?: boolean;
  ClassName?: string;
  OnPrimaryAction?: (
    args: BindingRequestPrimaryActionArgs,
  ) => Promise<BindingRequestActionOutcome | void> | BindingRequestActionOutcome | void;
  OnEnableForOrg?: (args: {
    ProviderCode: string;
    AccountTypeId?: string | null;
  }) => Promise<BindingRequestActionOutcome | void> | BindingRequestActionOutcome | void;
  OnContinue?: (args: {
    Phase: BindingRequestPhase;
    SelectedScopes: readonly string[];
  }) => void;
  OnManageAll?: () => void;
  OnCancel?: () => void;
  OnSelectedScopesChange?: (scopes: readonly string[]) => void;
}

/** Imperative ref handle exposed by {@link MJBindingRequestCard}. */
export interface MJBindingRequestCardHandle {
  GetState: () => MJBindingRequestCardState | null;
}

/** Thin React component mounting {@link MJBindingRequestCardController}. */
export const MJBindingRequestCard = forwardRef<
  MJBindingRequestCardHandle,
  MJBindingRequestCardProps
>(function MJBindingRequestCard(props, ref) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const controllerRef = useRef<MJBindingRequestCardController | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;

  useImperativeHandle(
    ref,
    () => ({
      GetState: () => controllerRef.current?.GetState() ?? null,
    }),
    [],
  );

  useEffect(() => {
    const el = hostRef.current;
    if (!el) {
      return undefined;
    }
    const controller = new MJBindingRequestCardController(el, {
      Model: propsRef.current.Model,
      Presentation: propsRef.current.Presentation,
      ShowManageLink: propsRef.current.ShowManageLink,
      ShowCancelButton: propsRef.current.ShowCancelButton,
      CancelLabel: propsRef.current.CancelLabel,
      Disabled: propsRef.current.Disabled,
      RequireTrustedClick: propsRef.current.RequireTrustedClick,
      OnPrimaryAction: (args) => propsRef.current.OnPrimaryAction?.(args),
      OnEnableForOrg: (args) => propsRef.current.OnEnableForOrg?.(args),
      OnContinue: (args) => propsRef.current.OnContinue?.(args),
      OnManageAll: () => propsRef.current.OnManageAll?.(),
      OnCancel: () => propsRef.current.OnCancel?.(),
      OnSelectedScopesChange: (scopes) => propsRef.current.OnSelectedScopesChange?.(scopes),
    });
    controllerRef.current = controller;
    return () => {
      controller.Destroy();
      controllerRef.current = null;
    };
  }, []);

  useEffect(() => {
    controllerRef.current?.Update({
      Model: props.Model,
      Presentation: props.Presentation,
      ShowManageLink: props.ShowManageLink,
      ShowCancelButton: props.ShowCancelButton,
      CancelLabel: props.CancelLabel,
      Disabled: props.Disabled,
      RequireTrustedClick: props.RequireTrustedClick,
    });
  }, [
    props.Model,
    props.Presentation,
    props.ShowManageLink,
    props.ShowCancelButton,
    props.CancelLabel,
    props.Disabled,
    props.RequireTrustedClick,
  ]);

  return <div ref={hostRef} className={props.ClassName} />;
});

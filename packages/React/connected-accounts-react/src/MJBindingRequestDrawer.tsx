/**
 * L1R React Slide-In Drawer wrapper composing {@link MJBindingRequestCard} (`Presentation="drawer-header"`)
 * with {@link MJAccessBindingsDrawer} for full multi-agent and application scope management.
 */

import { forwardRef } from 'react';
import type { BindingRequestCardModel } from '@memberjunction/connected-accounts-core';
import {
  MJAccessBindingsDrawer,
  type MJAccessBindingsDrawerHandle,
  type MJAccessBindingsDrawerProps,
} from './MJAccessBindingsDrawer.js';
import {
  MJBindingRequestCard,
  type MJBindingRequestCardProps,
} from './MJBindingRequestCard.js';

/** Strict PascalCase props for {@link MJBindingRequestDrawer}. */
export interface MJBindingRequestDrawerProps extends MJAccessBindingsDrawerProps {
  /** Optional active binding request pinned cleanly above the Access & Bindings drawer. */
  RequestModel?: BindingRequestCardModel | null;
  RequireTrustedClick?: boolean;
  OnRequestPrimaryAction?: MJBindingRequestCardProps['OnPrimaryAction'];
  OnRequestEnableForOrg?: MJBindingRequestCardProps['OnEnableForOrg'];
  OnRequestContinue?: MJBindingRequestCardProps['OnContinue'];
}

/** Composes the universal Binding Request Card header with the full Access & Bindings drawer. */
export const MJBindingRequestDrawer = forwardRef<
  MJAccessBindingsDrawerHandle,
  MJBindingRequestDrawerProps
>(function MJBindingRequestDrawer(props, ref) {
  const {
    RequestModel,
    RequireTrustedClick,
    OnRequestPrimaryAction,
    OnRequestEnableForOrg,
    OnRequestContinue,
    ...drawerProps
  } = props;

  return (
    <div className="mj-brc-drawer-wrapper">
      {drawerProps.Visible && RequestModel ? (
        <div className="mj-brc-drawer-slot">
          <MJBindingRequestCard
            Model={RequestModel}
            Presentation="drawer-header"
            ShowManageLink={false}
            ShowCancelButton={false}
            RequireTrustedClick={RequireTrustedClick}
            OnPrimaryAction={OnRequestPrimaryAction}
            OnEnableForOrg={OnRequestEnableForOrg}
            OnContinue={OnRequestContinue}
          />
        </div>
      ) : null}
      <MJAccessBindingsDrawer ref={ref} {...drawerProps} />
    </div>
  );
});

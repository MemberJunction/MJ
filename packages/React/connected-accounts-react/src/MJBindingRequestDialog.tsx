/**
 * L1R React Modal Dialog wrapper over {@link MJBindingRequestCard} (`Presentation="dialog-body"`).
 */

import { useEffect } from 'react';
import {
  MJBindingRequestCard,
  type MJBindingRequestCardProps,
} from './MJBindingRequestCard.js';

/** Strict PascalCase props for {@link MJBindingRequestDialog}. */
export interface MJBindingRequestDialogProps
  extends Omit<MJBindingRequestCardProps, 'Presentation' | 'ShowCancelButton' | 'OnCancel'> {
  Visible: boolean;
  Title?: string;
  OnClose: () => void;
}

/** Accessible modal dialog wrapping the universal L1 Binding Request Card. */
export function MJBindingRequestDialog(props: MJBindingRequestDialogProps) {
  const { Visible, Title, OnClose, ...cardProps } = props;

  useEffect(() => {
    if (!Visible) {
      return undefined;
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        OnClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [Visible, OnClose]);

  if (!Visible) {
    return null;
  }

  const dialogTitle =
    Title?.trim() ||
    `Connect ${cardProps.Model.Provider.ProviderName} for ${cardProps.Model.Principal.Name}`;

  return (
    <div
      className="mj-brc-dialog-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={dialogTitle}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          OnClose();
        }
      }}
    >
      <div className="mj-brc-dialog-shell">
        <div className="mj-brc-dialog-titlebar">
          <h3 className="mj-brc-dialog-title">{dialogTitle}</h3>
          <button
            type="button"
            className="mj-brc-dialog-close"
            aria-label="Close dialog"
            onClick={OnClose}
          >
            &times;
          </button>
        </div>
        <MJBindingRequestCard
          {...cardProps}
          Presentation="dialog-body"
          ShowCancelButton={true}
          OnCancel={OnClose}
        />
      </div>
    </div>
  );
}

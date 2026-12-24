/**
 * @fileoverview Drop-in wrapper around React Native's {@link Modal} that automatically yields
 * while {@link AppLockGate} is engaged (`UseIsAppLocked() === true`), preserving each caller's
 * own open state so the modal reappears seamlessly once the user authenticates.
 */

import { Modal, type ModalProps } from 'react-native';
import { UseIsAppLocked } from '@/auth/app-lock-context';

/**
 * Lock-aware wrapper around React Native's native `<Modal>`.
 *
 * Native `<Modal>` surfaces render in a separate OS layer above in-tree views, so every modal
 * rendered beneath {@link AppLockGate} must use this wrapper to prevent modals from floating
 * over (or intercepting taps on) the biometric lock screen.
 */
export function LockAwareModal({ visible = true, ...rest }: ModalProps) {
    const isAppLocked = UseIsAppLocked();
    return <Modal visible={Boolean(visible) && !isAppLocked} {...rest} />;
}

/**
 * @fileoverview Pure zero-leak copy formatters for the biometric App Lock screen and
 * OS Face ID / Touch ID prompt. Zero Expo native imports so unit tests can import
 * directly in pure Node without native module mocks.
 */

import { DEFAULT_MOBILE_BRAND_DISPLAY_NAME } from '@/brand/runtime-brand-hydration';

function resolveEffectiveBrandName(brandDisplayName?: string | null): string {
    const clean = typeof brandDisplayName === 'string' ? brandDisplayName.trim() : '';
    return clean.length > 0 ? clean : DEFAULT_MOBILE_BRAND_DISPLAY_NAME;
}

/** Formats the OS biometric prompt using the active white-label brand display name. */
export function FormatAppLockPrompt(brandDisplayName?: string | null): string {
    return `Unlock ${resolveEffectiveBrandName(brandDisplayName)}`;
}

/** Formats the full-screen lock title using the active white-label brand display name. */
export function FormatAppLockTitle(brandDisplayName?: string | null): string {
    return `${resolveEffectiveBrandName(brandDisplayName)} is locked`;
}

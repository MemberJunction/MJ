/**
 * @fileoverview Typed `<mj-desktop-app />` shell host configuration and titlebar/navigation
 * helpers for `@memberjunction/desktop-app`.
 *
 * Includes `Object.prototype.hasOwnProperty.call(proto, key)` safety helper for custom-element
 * prototype checks under `zone.js` / `Object.create(null)` objects.
 */

import type { UpdateStateSnapshot } from '@memberjunction/interactive-component-types';
import type { DesktopPrimaryRoute, DesktopTitlebarUpdatePillState } from '../adapters/electron-update-host-adapter.js';
import type { DesktopPlatform } from '../contracts/electron-host.js';
import { DESKTOP_ASSET_BASE_URL } from '../main/local-asset-protocol.js';
import { COMPONENT_SANDBOX_ATTRIBUTE } from '../preload/desktop-preload-bridge.js';

/** Canonical custom element tag name for the Desktop shell host component. */
export const DESKTOP_SHELL_CUSTOM_ELEMENT_TAG = 'mj-desktop-app' as const;

/** Primary navigation tab item displayed in the desktop shell left rail. */
export interface DesktopShellNavItem {
    readonly Id: DesktopPrimaryRoute;
    readonly Label: string;
    readonly ShortcutHint: string;
}

/** Complete immutable configuration model hydrated into `<mj-desktop-app />`. */
export interface DesktopShellHostConfig {
    readonly ElementTag: typeof DESKTOP_SHELL_CUSTOM_ELEMENT_TAG;
    readonly Platform: DesktopPlatform;
    readonly AssetBaseUrl: string;
    readonly ActiveRoute: DesktopPrimaryRoute;
    readonly QuickSummonShortcutLabel: string;
    readonly SandboxAttribute: typeof COMPONENT_SANDBOX_ATTRIBUTE;
    readonly NavItems: readonly DesktopShellNavItem[];
    readonly TitlebarPill: DesktopTitlebarUpdatePillState;
}

/**
 * Prototype-safe property check using `Object.prototype.hasOwnProperty.call(...)` so
 * `Object.create(null)` objects never throw `TypeError: proto.hasOwnProperty is not a function`.
 */
export function SafeHasOwnProperty(target: object | null | undefined, propertyKey: PropertyKey): boolean {
    if (target === null || target === undefined) {
        return false;
    }
    return Object.prototype.hasOwnProperty.call(target, propertyKey);
}

/** Builds the frozen primary navigation items (`Chat`, `Dashboards`, `Explorer`). */
export function BuildDesktopShellNavigationState(): readonly DesktopShellNavItem[] {
    return Object.freeze([
        { Id: 'chat', Label: 'Chat', ShortcutHint: 'Cmd/Ctrl+1' },
        { Id: 'dashboards', Label: 'Dashboards', ShortcutHint: 'Cmd/Ctrl+2' },
        { Id: 'explorer', Label: 'Explorer', ShortcutHint: 'Cmd/Ctrl+3' },
    ]);
}

/** Derives the custom titlebar update pill descriptor from an {@link UpdateStateSnapshot}. */
export function RenderDesktopShellTitlebarPillState(
    snapshot: UpdateStateSnapshot
): DesktopTitlebarUpdatePillState {
    if (snapshot.status === 'store-upgrade-required') {
        return {
            Visible: true,
            Kind: 'store-upgrade-required',
            Label: 'Update required · Download',
            ActionLabel: 'Download',
            TargetVersion: snapshot.minSupportedClientVersion,
            ReleaseNotesUrl: snapshot.releaseNotesUrl,
        };
    }
    if (snapshot.status === 'ready-to-apply') {
        return {
            Visible: true,
            Kind: 'ready-to-apply',
            Label: 'Update ready · Restart',
            ActionLabel: 'Restart',
            TargetVersion: snapshot.targetVersion,
            ReleaseNotesUrl: snapshot.releaseNotesUrl,
        };
    }
    if (snapshot.status === 'downloading') {
        const pct = Math.round(snapshot.downloadProgress ?? 0);
        return {
            Visible: true,
            Kind: 'downloading',
            Label: `Downloading update ${pct}%`,
            ActionLabel: 'Downloading',
            TargetVersion: snapshot.targetVersion,
            DownloadProgress: pct,
        };
    }
    return {
        Visible: false,
        Kind: 'hidden',
        Label: '',
        ActionLabel: '',
    };
}

/** Constructs an immutable {@link DesktopShellHostConfig} for `<mj-desktop-app />`. */
export function CreateDesktopShellHostConfig(params: {
    readonly Platform: DesktopPlatform;
    readonly ActiveRoute?: DesktopPrimaryRoute;
    readonly AssetBaseUrl?: string;
    readonly UpdateSnapshot?: UpdateStateSnapshot;
}): DesktopShellHostConfig {
    const shortcutLabel = params.Platform === 'darwin' ? 'Option+Space' : 'Alt+Space';
    const titlebarPill: DesktopTitlebarUpdatePillState = params.UpdateSnapshot
        ? RenderDesktopShellTitlebarPillState(params.UpdateSnapshot)
        : { Visible: false, Kind: 'hidden', Label: '', ActionLabel: '' };

    return Object.freeze({
        ElementTag: DESKTOP_SHELL_CUSTOM_ELEMENT_TAG,
        Platform: params.Platform,
        AssetBaseUrl: params.AssetBaseUrl ?? DESKTOP_ASSET_BASE_URL,
        ActiveRoute: params.ActiveRoute ?? 'chat',
        QuickSummonShortcutLabel: shortcutLabel,
        SandboxAttribute: COMPONENT_SANDBOX_ATTRIBUTE,
        NavItems: BuildDesktopShellNavigationState(),
        TitlebarPill: titlebarPill,
    });
}

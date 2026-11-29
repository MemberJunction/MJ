import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import type { UpdateStateSnapshot } from '@memberjunction/interactive-component-types';
import { MJBadgeComponent, MJSurfaceComponent } from '@memberjunction/ui-primitives-core/angular';
import { SHELL_DEEP_LINK_HOST_ADAPTER } from './shell-host-adapters';
import { UpdateNotificationService } from './update-notification.service';

/**
 * Renders a bottom-right update toast when a new app version is ready or when
 * backend policy requires a mandatory store/client upgrade (`'store-upgrade-required'`).
 *
 * - For `'ready-to-apply'`: offers **Reload now** and session-scoped **Later** / dismiss actions.
 * - For `'store-upgrade-required'`: renders a non-dismissible upgrade banner (no Later / close button).
 * - Interactive controls set `-webkit-app-region: no-drag` for frameless desktop titlebar safety.
 * - Composes `<mj-surface>` and `<mj-badge>` from `@memberjunction/ui-primitives-core/angular`
 *   with semantic `--mj-*` design tokens exclusively (no hardcoded colors).
 */
@Component({
    standalone: true,
    selector: 'mj-update-notification',
    imports: [CommonModule, MJSurfaceComponent, MJBadgeComponent],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
        @if (UpdateService.UpdateAvailable$ | async) {
            @if (UpdateService.UpdateState$ | async; as state) {
                @if (state.status === 'store-upgrade-required') {
                    <mj-surface
                        class="mj-sw-update-toast mj-sw-update-toast--required"
                        Level="overlay"
                        Elevation="lg"
                        Tone="neutral"
                        Padding="md"
                        Radius="overlay"
                        role="alert"
                        aria-live="assertive"
                    >
                        <div class="mj-sw-update-toast__icon" aria-hidden="true">
                            <i class="fa-solid fa-triangle-exclamation"></i>
                        </div>
                        <div class="mj-sw-update-toast__content">
                            <div class="mj-sw-update-toast__title">
                                <span>Update required</span>
                                <mj-badge Tone="warning" Variant="subtle" Size="xs" Pill>
                                    {{ state.minSupportedClientVersion || state.targetVersion || 'Required' }}
                                </mj-badge>
                            </div>
                            <div class="mj-sw-update-toast__subtitle">
                                Version {{ state.currentVersion }} is no longer supported. Please upgrade to {{ state.minSupportedClientVersion || state.targetVersion || 'the latest version' }} to continue.
                            </div>
                            <div class="mj-sw-update-toast__actions">
                                <button
                                    type="button"
                                    class="mj-sw-update-toast__btn mj-sw-update-toast__btn--primary"
                                    (click)="OnUpgradeAction(state)"
                                >
                                    <i class="fa-solid fa-arrow-up-right-from-square" aria-hidden="true"></i>
                                    <span>Update now</span>
                                </button>
                            </div>
                        </div>
                    </mj-surface>
                } @else {
                    <mj-surface
                        class="mj-sw-update-toast"
                        Level="overlay"
                        Elevation="lg"
                        Tone="neutral"
                        Padding="md"
                        Radius="overlay"
                        role="status"
                        aria-live="polite"
                    >
                        <div class="mj-sw-update-toast__icon" aria-hidden="true">
                            <i class="fa-solid fa-arrows-rotate"></i>
                        </div>
                        <div class="mj-sw-update-toast__content">
                            <div class="mj-sw-update-toast__title">
                                <span>Update available</span>
                                <mj-badge Tone="info" Variant="subtle" Size="xs" Pill>
                                    {{ state.targetVersion ? 'v' + state.targetVersion : 'Ready' }}
                                </mj-badge>
                            </div>
                            <div class="mj-sw-update-toast__subtitle">
                                @if (state.targetVersion) {
                                    Version {{ state.targetVersion }} of MemberJunction has been downloaded. Reload now to apply, or keep working and we'll prompt you again next time.
                                } @else {
                                    A newer version of MemberJunction has been downloaded. Reload now to apply, or keep working and we'll prompt you again next time.
                                }
                            </div>
                            <div class="mj-sw-update-toast__actions">
                                <button
                                    type="button"
                                    class="mj-sw-update-toast__btn mj-sw-update-toast__btn--primary"
                                    (click)="OnReload()"
                                >
                                    <i class="fa-solid fa-rotate-right" aria-hidden="true"></i>
                                    <span>Reload now</span>
                                </button>
                                <button
                                    type="button"
                                    class="mj-sw-update-toast__btn mj-sw-update-toast__btn--secondary"
                                    (click)="OnDismiss()"
                                >
                                    Later
                                </button>
                            </div>
                        </div>
                        <button
                            type="button"
                            class="mj-sw-update-toast__close"
                            aria-label="Dismiss"
                            (click)="OnDismiss()"
                        >
                            <i class="fa-solid fa-xmark" aria-hidden="true"></i>
                        </button>
                    </mj-surface>
                }
            }
        }
    `,
    styles: [`
        :host {
            position: fixed;
            bottom: 24px;
            right: 24px;
            z-index: 1000;
            pointer-events: none;
            max-width: 100%;
        }

        @keyframes mj-sw-toast-in {
            from {
                opacity: 0;
                transform: translateY(16px) scale(0.98);
            }
            to {
                opacity: 1;
                transform: translateY(0) scale(1);
            }
        }

        @keyframes mj-sw-toast-pulse {
            0%, 100% {
                box-shadow: 0 0 0 0 color-mix(in srgb, var(--mj-brand-primary) 35%, transparent);
            }
            50% {
                box-shadow: 0 0 0 8px color-mix(in srgb, var(--mj-brand-primary) 0%, transparent);
            }
        }

        .mj-sw-update-toast {
            display: flex;
            flex-direction: row;
            align-items: flex-start;
            gap: 14px;
            position: relative;
            background: var(--mj-bg-surface-elevated);
            color: var(--mj-text-primary);
            border: 1px solid var(--mj-border-default);
            border-radius: 12px;
            padding: 16px 18px 16px 16px;
            width: 380px;
            max-width: calc(100vw - 48px);
            box-shadow:
                0 1px 2px color-mix(in srgb, var(--mj-text-primary) 6%, transparent),
                0 12px 32px color-mix(in srgb, var(--mj-text-primary) 16%, transparent);
            pointer-events: auto;
            -webkit-app-region: no-drag;
            font-size: 13.5px;
            line-height: 1.45;
            animation: mj-sw-toast-in 220ms cubic-bezier(0.2, 0.9, 0.32, 1.15) both;
        }

        .mj-sw-update-toast--required {
            border-color: var(--mj-status-warning-border);
        }

        .mj-sw-update-toast__icon {
            flex: 0 0 auto;
            width: 36px;
            height: 36px;
            border-radius: 50%;
            display: grid;
            place-items: center;
            background: color-mix(in srgb, var(--mj-brand-primary) 12%, var(--mj-bg-surface));
            color: var(--mj-brand-primary);
            font-size: 16px;
            animation: mj-sw-toast-pulse 2.4s ease-in-out 0.4s 2;
        }

        .mj-sw-update-toast--required .mj-sw-update-toast__icon {
            background: var(--mj-status-warning-bg);
            color: var(--mj-status-warning-text);
            animation: none;
        }

        .mj-sw-update-toast__content {
            flex: 1 1 auto;
            min-width: 0;
            display: flex;
            flex-direction: column;
            gap: 4px;
        }

        .mj-sw-update-toast__title {
            display: flex;
            align-items: center;
            flex-wrap: wrap;
            gap: 8px;
            color: var(--mj-text-primary);
            font-weight: 600;
            font-size: 14px;
            letter-spacing: -0.005em;
            padding-right: 22px;
        }

        .mj-sw-update-toast__subtitle {
            color: var(--mj-text-secondary);
            font-size: 12.5px;
            line-height: 1.5;
            margin-bottom: 4px;
        }

        .mj-sw-update-toast__actions {
            display: flex;
            gap: 8px;
            margin-top: 8px;
        }

        .mj-sw-update-toast__btn {
            font: inherit;
            font-size: 13px;
            font-weight: 500;
            cursor: pointer;
            padding: 7px 14px;
            border-radius: 8px;
            border: 1px solid transparent;
            line-height: 1.2;
            display: inline-flex;
            align-items: center;
            gap: 6px;
            -webkit-app-region: no-drag;
            transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease, transform 0.08s ease;
        }
        .mj-sw-update-toast__btn:active {
            transform: translateY(1px);
        }
        .mj-sw-update-toast__btn:focus-visible {
            outline: 2px solid var(--mj-border-focus);
            outline-offset: 2px;
        }

        .mj-sw-update-toast__btn--primary {
            background: var(--mj-brand-primary);
            color: var(--mj-text-inverse);
        }
        .mj-sw-update-toast__btn--primary:hover {
            background: var(--mj-brand-primary-hover);
        }
        .mj-sw-update-toast__btn--primary:active {
            background: var(--mj-brand-primary-active);
        }

        .mj-sw-update-toast__btn--secondary {
            background: transparent;
            border-color: var(--mj-border-default);
            color: var(--mj-text-secondary);
        }
        .mj-sw-update-toast__btn--secondary:hover {
            background: var(--mj-bg-surface-hover);
            color: var(--mj-text-primary);
            border-color: var(--mj-border-strong);
        }

        .mj-sw-update-toast__close {
            position: absolute;
            top: 8px;
            right: 8px;
            width: 24px;
            height: 24px;
            border: none;
            background: transparent;
            color: var(--mj-text-muted);
            border-radius: 6px;
            cursor: pointer;
            display: grid;
            place-items: center;
            font-size: 12px;
            -webkit-app-region: no-drag;
            transition: background 0.15s ease, color 0.15s ease;
        }
        .mj-sw-update-toast__close:hover {
            background: var(--mj-bg-surface-hover);
            color: var(--mj-text-primary);
        }
        .mj-sw-update-toast__close:focus-visible {
            outline: 2px solid var(--mj-border-focus);
            outline-offset: 1px;
        }

        @media (prefers-reduced-motion: reduce) {
            .mj-sw-update-toast {
                animation: none;
            }
            .mj-sw-update-toast__icon {
                animation: none;
            }
        }
    `]
})
export class UpdateNotificationComponent {
    public readonly UpdateService = inject(UpdateNotificationService);
    private readonly deepLinkHost = inject(SHELL_DEEP_LINK_HOST_ADAPTER, { optional: true });

    /** @deprecated Use {@link UpdateService}. */
    public get updateService(): UpdateNotificationService {
        return this.UpdateService;
    }

    public OnReload(): void {
        void this.UpdateService.ApplyUpdate();
    }

    /** @deprecated Use {@link OnReload}. */
    public onReload(): void {
        this.OnReload();
    }

    public OnDismiss(): void {
        this.UpdateService.DismissForSession();
    }

    /** @deprecated Use {@link OnDismiss}. */
    public onDismiss(): void {
        this.OnDismiss();
    }

    public OnUpgradeAction(state: UpdateStateSnapshot): void {
        if (state.releaseNotesUrl && this.deepLinkHost) {
            void this.deepLinkHost.OpenExternalUrl(state.releaseNotesUrl);
            return;
        }
        void this.UpdateService.ApplyUpdate();
    }
}

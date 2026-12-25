import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output } from '@angular/core';
import { DesktopBrandLogoComponent } from './desktop-brand-logo.component';
import type { DesktopShellViewState } from './desktop-shell-state.service';

/**
 * Non-dismissible hard-update gate rendered when `GET /client-version-policy` returns
 * `forceUpdate: true` or `ElectronUpdateHostAdapter` enters `'store-upgrade-required'`.
 *
 * Supports triggering `UpdateHostAdapter` download/restart inside Electron or opening the
 * policy's `updateUrl` installer link in the user's browser.
 */
@Component({
  selector: 'mj-desktop-hard-update-modal',
  standalone: true,
  imports: [DesktopBrandLogoComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      class="mj-hu-backdrop"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="mj-hu-title"
      aria-describedby="mj-hu-message"
      data-testid="desktop-hard-update-modal"
    >
      <div class="mj-hu-dialog">
        <div class="mj-hu-header">
          <mj-desktop-brand-logo
            [Logos]="State.EffectiveLogos"
            [Theme]="State.Theme"
            [DisplayName]="State.EffectiveDisplayName"
            [BrandSlug]="State.BrandConfig?.slug ?? null"
            Size="lg"
          ></mj-desktop-brand-logo>
          <span class="mj-hu-eyebrow">{{ State.EffectiveDisplayName }}</span>
          <h2 id="mj-hu-title" class="mj-hu-title">Update Required</h2>
          <p id="mj-hu-message" class="mj-hu-message" data-testid="hard-update-message">
            {{ DisplayMessage }}
          </p>
        </div>

        <div class="mj-hu-versions">
          <div class="mj-hu-version-card">
            <span class="mj-hu-version-label">Current Version</span>
            <strong class="mj-hu-version-value" data-testid="hard-update-current-version">
              v{{ CurrentVersionLabel }}
            </strong>
          </div>
          @if (MinimumVersionLabel) {
            <div class="mj-hu-version-card">
              <span class="mj-hu-version-label">Minimum Required</span>
              <strong class="mj-hu-version-value" data-testid="hard-update-min-version">
                v{{ MinimumVersionLabel }}
              </strong>
            </div>
          }
        </div>

        <div class="mj-hu-actions">
          @if (State.UpdateSnapshot?.status === 'ready-to-apply') {
            <button
              type="button"
              class="mj-hu-btn-primary"
              data-testid="hard-update-restart-btn"
              (click)="ApplyUpdateClicked.emit()"
            >
              <i class="fa-solid fa-rotate" aria-hidden="true"></i>
              <span>Restart &amp; Install Update</span>
            </button>
          } @else if (State.UpdateSnapshot?.status === 'downloading') {
            <button
              type="button"
              class="mj-hu-btn-primary"
              disabled
              data-testid="hard-update-downloading-btn"
            >
              <i class="fa-solid fa-circle-notch fa-spin" aria-hidden="true"></i>
              <span>Downloading Update ({{ DownloadPercent }}%)...</span>
            </button>
          } @else if (State.UpdateSnapshot?.status === 'checking') {
            <button
              type="button"
              class="mj-hu-btn-primary"
              disabled
              data-testid="hard-update-checking-btn"
            >
              <i class="fa-solid fa-circle-notch fa-spin" aria-hidden="true"></i>
              <span>Checking for Updates...</span>
            </button>
          } @else {
            @if (State.UpdateSnapshot?.status === 'store-upgrade-required' && !EffectiveUpdateUrl) {
              <p class="mj-hu-fallback-note" data-testid="hard-update-manual-guidance">
                Automatic update is currently unavailable. Retry checking for updates below or contact your workspace
                administrator for the latest installer.
              </p>
            }
            @if (State.IsElectron && State.UpdateSnapshot?.status !== 'store-upgrade-required') {
              <button
                type="button"
                class="mj-hu-btn-primary"
                data-testid="hard-update-check-btn"
                (click)="CheckAndDownloadClicked.emit()"
              >
                <i class="fa-solid fa-cloud-arrow-down" aria-hidden="true"></i>
                <span>Download &amp; Restart</span>
              </button>
            }
            @if (EffectiveUpdateUrl; as updateUrl) {
              <button
                type="button"
                [class]="
                  State.IsElectron && State.UpdateSnapshot?.status !== 'store-upgrade-required'
                    ? 'mj-hu-btn-secondary'
                    : 'mj-hu-btn-primary'
                "
                data-testid="hard-update-download-url-btn"
                (click)="OpenExternalClicked.emit(updateUrl)"
              >
                <i class="fa-solid fa-arrow-up-right-from-square" aria-hidden="true"></i>
                <span>Download Latest Release</span>
              </button>
            }
            @if (
              (State.IsElectron && State.UpdateSnapshot?.status === 'store-upgrade-required') ||
              (!State.IsElectron && !EffectiveUpdateUrl)
            ) {
              <button
                type="button"
                [class]="EffectiveUpdateUrl ? 'mj-hu-btn-secondary' : 'mj-hu-btn-primary'"
                data-testid="hard-update-check-btn"
                (click)="CheckAndDownloadClicked.emit()"
              >
                <i class="fa-solid fa-arrows-rotate" aria-hidden="true"></i>
                <span>Retry Update Check</span>
              </button>
            }
          }

          @if (EffectiveReleaseNotesUrl; as notesUrl) {
            <button
              type="button"
              class="mj-hu-link-btn"
              data-testid="hard-update-notes-btn"
              (click)="OpenExternalClicked.emit(notesUrl)"
            >
              View Release Notes
            </button>
          }
        </div>
      </div>
    </div>
  `,
  styles: [`
    .mj-hu-backdrop {
      position: fixed;
      inset: 0;
      z-index: 9950;
      background: var(--mj-bg-overlay);
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px;
    }

    .mj-hu-dialog {
      width: 100%;
      max-width: 460px;
      padding: 28px;
      border-radius: 16px;
      background: var(--mj-bg-surface-elevated);
      border: 1px solid var(--mj-border-strong);
      box-shadow: 0 24px 64px rgba(0, 0, 0, 0.4);
      display: flex;
      flex-direction: column;
      gap: 20px;
      color: var(--mj-text-primary);
    }

    .mj-hu-header {
      display: flex;
      flex-direction: column;
      align-items: center;
      text-align: center;
      gap: 8px;
    }

    .mj-hu-eyebrow {
      font-size: 11px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: var(--mj-text-muted);
      margin-top: 4px;
    }

    .mj-hu-title {
      margin: 0;
      font-size: 20px;
      font-weight: 700;
      color: var(--mj-text-primary);
    }

    .mj-hu-message {
      margin: 0;
      font-size: 13px;
      line-height: 1.5;
      color: var(--mj-text-secondary);
    }

    .mj-hu-versions {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
      gap: 10px;
    }

    .mj-hu-version-card {
      padding: 10px 12px;
      border-radius: 10px;
      background: var(--mj-bg-surface-card);
      border: 1px solid var(--mj-border-subtle);
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 3px;
    }

    .mj-hu-version-label {
      font-size: 11px;
      color: var(--mj-text-muted);
    }

    .mj-hu-version-value {
      font-size: 14px;
      font-weight: 600;
      color: var(--mj-text-primary);
    }

    .mj-hu-actions {
      display: flex;
      flex-direction: column;
      gap: 10px;
    }

    .mj-hu-fallback-note {
      margin: 0;
      padding: 10px 12px;
      border-radius: 9px;
      background: var(--mj-bg-surface-card);
      border: 1px solid var(--mj-border-subtle);
      color: var(--mj-text-secondary);
      font-size: 12px;
      line-height: 1.45;
      text-align: center;
    }

    .mj-hu-btn-primary,
    .mj-hu-btn-secondary {
      height: 40px;
      padding: 0 16px;
      border-radius: 9px;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
    }

    .mj-hu-btn-primary {
      border: 1px solid var(--mj-brand-primary);
      background: var(--mj-brand-primary);
      color: var(--mj-brand-on-primary);
    }

    .mj-hu-btn-primary:hover:not(:disabled) {
      background: var(--mj-brand-primary-hover);
      border-color: var(--mj-brand-primary-hover);
    }

    .mj-hu-btn-primary:disabled {
      opacity: 0.7;
      cursor: default;
    }

    .mj-hu-btn-secondary {
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface-card);
      color: var(--mj-text-primary);
    }

    .mj-hu-btn-secondary:hover {
      background: var(--mj-bg-surface-hover);
    }

    .mj-hu-link-btn {
      border: none;
      background: transparent;
      color: var(--mj-text-link);
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      padding: 4px 8px;
      align-self: center;
    }

    .mj-hu-link-btn:hover {
      text-decoration: underline;
    }
  `],
})
export class DesktopHardUpdateModalComponent {
  @Input({ required: true }) public State!: DesktopShellViewState;
  @Output() public ApplyUpdateClicked = new EventEmitter<void>();
  @Output() public CheckAndDownloadClicked = new EventEmitter<void>();
  @Output() public OpenExternalClicked = new EventEmitter<string>();

  public get CurrentVersionLabel(): string {
    return this.State.UpdateSnapshot?.currentVersion?.trim() || '6.3.0';
  }

  public get MinimumVersionLabel(): string | null {
    return (
      this.State.ClientVersionPolicy?.minSupportedVersion ||
      this.State.UpdateSnapshot?.minSupportedClientVersion ||
      null
    );
  }

  public get EffectiveUpdateUrl(): string | null {
    return (
      this.State.ClientVersionPolicy?.updateUrl ||
      this.State.ClientVersionPolicy?.releaseNotesUrl ||
      this.State.UpdateSnapshot?.releaseNotesUrl ||
      null
    );
  }

  public get EffectiveReleaseNotesUrl(): string | null {
    const notes =
      this.State.ClientVersionPolicy?.releaseNotesUrl ||
      this.State.UpdateSnapshot?.releaseNotesUrl ||
      null;
    return notes && notes !== this.EffectiveUpdateUrl ? notes : null;
  }

  public get DownloadPercent(): number {
    return Math.round(this.State.UpdateSnapshot?.downloadProgress ?? 0);
  }

  public get DisplayMessage(): string {
    const custom = this.State.ClientVersionPolicy?.message?.trim();
    if (custom) {
      return custom;
    }
    const min = this.MinimumVersionLabel;
    if (min) {
      return `${this.State.EffectiveDisplayName} v${min} or newer is required to continue using this workspace.`;
    }
    return `A newer version of ${this.State.EffectiveDisplayName} is required to continue.`;
  }
}

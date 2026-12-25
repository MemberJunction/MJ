import { AsyncPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, Input, inject } from '@angular/core';
import { DesktopCompanionBridgeService } from './desktop-companion-bridge.service';

/**
 * Bundled Tier 1 Pinned Desktop Widget surface (`app://mj-shell/widget.html#/widget/:placementId`).
 * Replaces the legacy `widget.html` 404 with a real, context-isolated translucent widget host.
 */
@Component({
  selector: 'mj-desktop-pinned-widget',
  standalone: true,
  imports: [AsyncPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="mj-pw-shell" data-testid="desktop-pinned-widget">
      <div class="mj-pw-card">
        <header class="mj-pw-header mj-desk-drag-region">
          <div class="mj-pw-title-wrap">
            <i class="fa-solid fa-thumbtack mj-pw-pin-icon" aria-hidden="true"></i>
            <span class="mj-pw-title">{{ PlacementId || 'Pinned Widget' }}</span>
          </div>
          <div class="mj-pw-actions mj-desk-no-drag">
            <button
              type="button"
              class="mj-pw-icon-btn"
              title="Open in Main Window"
              (click)="OnOpenMain()"
            >
              <i class="fa-solid fa-arrow-up-right-from-square" aria-hidden="true"></i>
            </button>
            <button
              type="button"
              class="mj-pw-icon-btn"
              title="Unpin Widget"
              (click)="OnUnpin()"
            >
              <i class="fa-solid fa-xmark" aria-hidden="true"></i>
            </button>
          </div>
        </header>
        <div class="mj-pw-body">
          <span class="mj-pw-badge">Desktop Widget</span>
          <p class="mj-pw-hint">
            Pinned to your desktop workspace via {{ (Summary$ | async)?.BrandDisplayName || 'Desktop Workspace' }}.
          </p>
        </div>
      </div>
    </div>
  `,
  styles: [`
    :host {
      display: block;
      width: 100%;
      height: 100%;
      background: transparent;
    }

    .mj-pw-shell {
      width: 100%;
      height: 100%;
      padding: 6px;
      display: flex;
      background: transparent;
    }

    .mj-pw-card {
      width: 100%;
      height: 100%;
      border-radius: 12px;
      background: var(--mj-bg-surface-elevated);
      border: 1px solid var(--mj-border-default);
      box-shadow: 0 10px 28px rgba(0, 0, 0, 0.22);
      display: flex;
      flex-direction: column;
      overflow: hidden;
      color: var(--mj-text-primary);
    }

    .mj-pw-header {
      height: 36px;
      padding: 0 10px 0 12px;
      border-bottom: 1px solid var(--mj-border-subtle);
      background: var(--mj-bg-surface);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }

    .mj-pw-title-wrap {
      display: flex;
      align-items: center;
      gap: 7px;
      min-width: 0;
    }

    .mj-pw-pin-icon {
      font-size: 11px;
      color: var(--mj-brand-primary);
    }

    .mj-pw-title {
      font-size: 12px;
      font-weight: 600;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .mj-pw-actions {
      display: flex;
      align-items: center;
      gap: 4px;
    }

    .mj-pw-icon-btn {
      width: 24px;
      height: 24px;
      border-radius: 5px;
      border: none;
      background: transparent;
      color: var(--mj-text-secondary);
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 11px;
    }

    .mj-pw-icon-btn:hover {
      background: var(--mj-bg-surface-hover);
      color: var(--mj-text-primary);
    }

    .mj-pw-body {
      flex: 1;
      padding: 14px;
      display: flex;
      flex-direction: column;
      justify-content: center;
      gap: 8px;
    }

    .mj-pw-badge {
      align-self: flex-start;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 10px;
      font-weight: 600;
      background: color-mix(in srgb, var(--mj-brand-primary) 12%, var(--mj-bg-surface));
      color: var(--mj-brand-primary);
    }

    .mj-pw-hint {
      margin: 0;
      font-size: 12px;
      color: var(--mj-text-muted);
      line-height: 1.45;
    }
  `],
})
export class DesktopPinnedWidgetComponent {
  private readonly companion = inject(DesktopCompanionBridgeService);
  public readonly Summary$ = this.companion.CompanionSummary$;

  @Input() public PlacementId: string | null = null;

  public OnOpenMain(): void {
    void this.companion.OpenMainWindow();
  }

  public OnUnpin(): void {
    if (this.PlacementId) {
      void this.companion.UnpinDesktopWidget(this.PlacementId);
    }
  }
}

import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output } from '@angular/core';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import { MEETING_SHORTCUT_DEFINITIONS, type MeetingShortcutDefinition } from './meeting-shortcuts';

/**
 * Collapsible/modal L1 presentational keyboard shortcuts overlay (`<mj-livekit-shortcuts-overlay>`).
 * Displays meeting hotkeys (`M`, `V`, hold `Space`, `H`, `S`, `C`, `?`) using semantic `--mj-*` tokens.
 */
@Component({
  selector: 'mj-livekit-shortcuts-overlay',
  standalone: true,
  imports: [MJButtonDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (Open) {
      <div class="lk-shortcuts__backdrop" data-testid="shortcuts-backdrop" (click)="Close.emit()">
        <div
          class="lk-shortcuts__dialog"
          role="dialog"
          aria-modal="true"
          aria-label="Keyboard shortcuts"
          data-testid="shortcuts-overlay"
          (click)="$event.stopPropagation()"
        >
          <header class="lk-shortcuts__head">
            <span class="lk-shortcuts__title">
              <i class="fa-solid fa-keyboard" aria-hidden="true"></i>
              Keyboard Shortcuts
            </span>
            <button
              type="button"
              mjButton
              Variant="icon"
              Size="sm"
              AriaLabel="Close keyboard shortcuts"
              title="Close"
              data-testid="shortcuts-close"
              (click)="Close.emit()"
            >
              <i class="fa-solid fa-xmark" aria-hidden="true"></i>
            </button>
          </header>

          <ul class="lk-shortcuts__list">
            @for (item of Shortcuts; track item.Key) {
              <li class="lk-shortcuts__row">
                <div class="lk-shortcuts__info">
                  <span class="lk-shortcuts__label">{{ item.Label }}</span>
                  <span class="lk-shortcuts__desc">{{ item.Description }}</span>
                </div>
                <kbd class="lk-shortcuts__kbd">{{ item.Key }}</kbd>
              </li>
            }
          </ul>

          <footer class="lk-shortcuts__foot">
            <span>Shortcuts pause automatically while typing in chat or forms.</span>
          </footer>
        </div>
      </div>
    }
  `,
  styles: [
    `
      .lk-shortcuts__backdrop {
        position: absolute;
        inset: 0;
        z-index: 55;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 16px;
        background: var(--mj-bg-overlay);
      }
      .lk-shortcuts__dialog {
        width: min(420px, 100%);
        max-height: 90%;
        overflow-y: auto;
        padding: 16px;
        border: 1px solid var(--mj-border-default);
        border-radius: 12px;
        background: var(--mj-bg-surface-elevated);
        color: var(--mj-text-primary);
        box-shadow: var(--mj-shadow-lg);
      }
      .lk-shortcuts__head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding-bottom: 10px;
        margin-bottom: 10px;
        border-bottom: 1px solid var(--mj-border-subtle);
      }
      .lk-shortcuts__title {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        font-size: 0.95rem;
        font-weight: 600;
        color: var(--mj-text-primary);
      }
      .lk-shortcuts__title i {
        color: var(--mj-brand-primary);
      }
      .lk-shortcuts__list {
        list-style: none;
        margin: 0;
        padding: 0;
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .lk-shortcuts__row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 8px 10px;
        border-radius: 8px;
        background: var(--mj-bg-surface-card);
      }
      .lk-shortcuts__info {
        display: flex;
        flex-direction: column;
        gap: 2px;
      }
      .lk-shortcuts__label {
        font-size: 0.84rem;
        font-weight: 600;
        color: var(--mj-text-primary);
      }
      .lk-shortcuts__desc {
        font-size: 0.75rem;
        color: var(--mj-text-muted);
      }
      .lk-shortcuts__kbd {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        min-width: 32px;
        padding: 4px 8px;
        border: 1px solid var(--mj-border-strong);
        border-radius: 6px;
        background: var(--mj-bg-surface);
        color: var(--mj-text-primary);
        font-family: inherit;
        font-size: 0.75rem;
        font-weight: 600;
        box-shadow: var(--mj-shadow-sm);
      }
      .lk-shortcuts__foot {
        margin-top: 12px;
        padding-top: 8px;
        border-top: 1px solid var(--mj-border-subtle);
        font-size: 0.74rem;
        color: var(--mj-text-muted);
        text-align: center;
      }
    `,
  ],
})
export class LiveKitShortcutsOverlayComponent {
  /** Whether the keyboard shortcuts overlay is visible. */
  @Input() public Open = false;
  /** Shortcut entries displayed in the overlay. */
  @Input() public Shortcuts: readonly MeetingShortcutDefinition[] = MEETING_SHORTCUT_DEFINITIONS;
  /** Emits when the user closes or dismisses the overlay. */
  @Output() public Close = new EventEmitter<void>();
}

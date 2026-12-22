import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output } from '@angular/core';

/**
 * Page-level diagnostic error banner shown when loading or executing an integration
 * operation fails, replacing misleading empty states with Retry and expandable details.
 */
@Component({
  standalone: true,
  selector: 'mj-integration-error-banner',
  imports: [CommonModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (Message) {
      <div class="int-err-banner" role="alert">
        <div class="int-err-banner__main">
          <i class="fa-solid fa-circle-exclamation int-err-banner__icon" aria-hidden="true"></i>
          <div class="int-err-banner__body">
            <div class="int-err-banner__title-row">
              <strong>{{ Title }}</strong>
              @if (ErrorCode) {
                <span class="int-err-banner__code">{{ ErrorCode }}</span>
              }
            </div>
            <div class="int-err-banner__msg">{{ Message }}</div>
            @if (ActionHint) {
              <div class="int-err-banner__hint">{{ ActionHint }}</div>
            }
            @if (Details && ShowDetails) {
              <pre class="int-err-banner__details">{{ Details }}</pre>
            }
          </div>
          <div class="int-err-banner__actions">
            @if (Details) {
              <button type="button" class="int-err-banner__btn" (click)="ShowDetails = !ShowDetails">
                <i class="fa-solid fa-code" aria-hidden="true"></i>
                {{ ShowDetails ? 'Hide Details' : 'Details' }}
              </button>
            }
            @if (ShowRetry) {
              <button type="button" class="int-err-banner__btn int-err-banner__btn--primary" (click)="Retry.emit()">
                <i class="fa-solid fa-rotate-right" aria-hidden="true"></i>
                Retry
              </button>
            }
            @if (Dismissible) {
              <button type="button" class="int-err-banner__btn" (click)="Dismiss.emit()" aria-label="Dismiss error">
                <i class="fa-solid fa-xmark" aria-hidden="true"></i>
              </button>
            }
          </div>
        </div>
      </div>
    }
  `,
  styles: [`
    .int-err-banner {
      background: var(--mj-status-error-bg);
      border: 1px solid color-mix(in srgb, var(--mj-status-error) 35%, var(--mj-border-default));
      border-radius: var(--mj-radius-md, 8px);
      padding: 12px 16px;
      margin-bottom: 14px;
    }
    .int-err-banner__main {
      display: flex;
      align-items: flex-start;
      gap: 12px;
      flex-wrap: wrap;
    }
    .int-err-banner__icon {
      color: var(--mj-status-error-text);
      font-size: 16px;
      margin-top: 2px;
      flex-shrink: 0;
    }
    .int-err-banner__body {
      flex: 1;
      min-width: 220px;
    }
    .int-err-banner__title-row {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
      color: var(--mj-status-error-text);
      font-size: 13.5px;
    }
    .int-err-banner__code {
      font-family: var(--mj-font-family-mono, monospace);
      font-size: 10.5px;
      font-weight: 600;
      padding: 1px 7px;
      border-radius: 999px;
      background: var(--mj-bg-surface);
      border: 1px solid color-mix(in srgb, var(--mj-status-error) 35%, transparent);
    }
    .int-err-banner__msg {
      margin-top: 3px;
      font-size: 12.5px;
      color: var(--mj-text-primary);
      line-height: 1.45;
      word-break: break-word;
    }
    .int-err-banner__hint {
      margin-top: 4px;
      font-size: 12px;
      color: var(--mj-text-secondary);
    }
    .int-err-banner__details {
      margin: 8px 0 0;
      padding: 8px 10px;
      border-radius: 6px;
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface);
      font-family: var(--mj-font-family-mono, monospace);
      font-size: 11px;
      color: var(--mj-text-secondary);
      white-space: pre-wrap;
      max-height: 160px;
      overflow: auto;
    }
    .int-err-banner__actions {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
    }
    .int-err-banner__btn {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 5px 10px;
      border-radius: 6px;
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface);
      color: var(--mj-text-primary);
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
    }
    .int-err-banner__btn:hover {
      background: var(--mj-bg-surface-hover);
    }
    .int-err-banner__btn--primary {
      border-color: var(--mj-status-error);
      color: var(--mj-status-error-text);
      font-weight: 600;
    }
  `]
})
export class IntegrationErrorBannerComponent {
  @Input() Title = 'Unable to load integration data';
  @Input() Message: string | null = null;
  @Input() ErrorCode: string | null = null;
  @Input() Details: string | null = null;
  @Input() ActionHint: string | null = null;
  @Input() ShowRetry = true;
  @Input() Dismissible = false;

  @Output() Retry = new EventEmitter<void>();
  @Output() Dismiss = new EventEmitter<void>();

  public ShowDetails = false;
}

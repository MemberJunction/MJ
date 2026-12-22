import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, ChangeDetectorRef, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { Subscription } from 'rxjs';
import { IntegrationFeedbackService, IntegrationToast } from '../../services/integration-feedback.service';

/**
 * Renders the floating toast stack for the Integrations application.
 * Error toasts stay visible until dismissed and allow expanding technical details.
 */
@Component({
  standalone: true,
  selector: 'mj-integration-toast-host',
  imports: [CommonModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (Toasts.length > 0) {
      <div class="int-toast-stack" role="region" aria-label="Integration notifications" aria-live="polite">
        @for (toast of Toasts; track toast.ID) {
          <div class="int-toast" [class]="'int-toast int-toast--' + toast.Kind" [attr.role]="toast.Kind === 'error' ? 'alert' : 'status'">
            <div class="int-toast__row">
              <i class="int-toast__icon" [class]="GetIcon(toast.Kind)" aria-hidden="true"></i>
              <div class="int-toast__content">
                <div class="int-toast__title-row">
                  <strong class="int-toast__title">{{ toast.Title }}</strong>
                  @if (toast.ErrorCode) {
                    <span class="int-toast__code">{{ toast.ErrorCode }}</span>
                  }
                </div>
                <div class="int-toast__message">{{ toast.Message }}</div>
                @if (toast.ActionHint) {
                  <div class="int-toast__hint">{{ toast.ActionHint }}</div>
                }
                @if (toast.Details) {
                  <div class="int-toast__actions">
                    <button type="button" class="int-toast__btn" (click)="ToggleDetails(toast.ID)">
                      <i class="fa-solid fa-code" aria-hidden="true"></i>
                      {{ IsExpanded(toast.ID) ? 'Hide Details' : 'View Details' }}
                    </button>
                    <button type="button" class="int-toast__btn" (click)="CopyDetails(toast)">
                      <i class="fa-regular fa-copy" aria-hidden="true"></i>
                      {{ CopiedId === toast.ID ? 'Copied' : 'Copy Error' }}
                    </button>
                  </div>
                  @if (IsExpanded(toast.ID)) {
                    <pre class="int-toast__pre">{{ toast.Details }}</pre>
                  }
                }
              </div>
              <button
                type="button"
                class="int-toast__close"
                (click)="Dismiss(toast.ID)"
                aria-label="Dismiss notification">
                <i class="fa-solid fa-xmark" aria-hidden="true"></i>
              </button>
            </div>
          </div>
        }
      </div>
    }
  `,
  styles: [`
    .int-toast-stack {
      position: fixed;
      top: 70px;
      right: 18px;
      width: 420px;
      max-width: calc(100vw - 32px);
      z-index: 1200;
      display: flex;
      flex-direction: column;
      gap: 8px;
      pointer-events: none;
    }
    .int-toast {
      pointer-events: auto;
      background: var(--mj-bg-surface-elevated, var(--mj-bg-surface));
      border: 1px solid var(--mj-border-default);
      border-left: 4px solid var(--mj-brand-primary);
      border-radius: var(--mj-radius-md, 8px);
      box-shadow: var(--mj-shadow-lg, 0 12px 24px rgba(0, 0, 0, 0.16));
      padding: 11px 14px;
      color: var(--mj-text-primary);
    }
    .int-toast--success { border-left-color: var(--mj-status-success); }
    .int-toast--warning { border-left-color: var(--mj-status-warning); }
    .int-toast--error { border-left-color: var(--mj-status-error); }
    .int-toast--info { border-left-color: var(--mj-status-info, var(--mj-brand-primary)); }
    .int-toast__row {
      display: flex;
      align-items: flex-start;
      gap: 10px;
    }
    .int-toast__icon {
      font-size: 15px;
      margin-top: 2px;
      flex-shrink: 0;
    }
    .int-toast--success .int-toast__icon { color: var(--mj-status-success-text, var(--mj-status-success)); }
    .int-toast--warning .int-toast__icon { color: var(--mj-status-warning-text, var(--mj-status-warning)); }
    .int-toast--error .int-toast__icon { color: var(--mj-status-error-text, var(--mj-status-error)); }
    .int-toast--info .int-toast__icon { color: var(--mj-status-info-text, var(--mj-brand-primary)); }
    .int-toast__content {
      flex: 1;
      min-width: 0;
    }
    .int-toast__title-row {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .int-toast__title {
      font-size: 13px;
      font-weight: 700;
    }
    .int-toast__code {
      font-family: var(--mj-font-family-mono, monospace);
      font-size: 10px;
      font-weight: 600;
      padding: 1px 6px;
      border-radius: 999px;
      background: var(--mj-status-error-bg);
      color: var(--mj-status-error-text);
    }
    .int-toast__message {
      font-size: 12.5px;
      color: var(--mj-text-secondary);
      margin-top: 3px;
      line-height: 1.45;
      word-break: break-word;
    }
    .int-toast__hint {
      font-size: 11.5px;
      color: var(--mj-text-muted);
      margin-top: 4px;
    }
    .int-toast__actions {
      display: flex;
      align-items: center;
      gap: 6px;
      margin-top: 8px;
    }
    .int-toast__btn {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 3px 8px;
      font-size: 11.5px;
      font-weight: 500;
      border-radius: 5px;
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface-card, var(--mj-bg-surface));
      color: var(--mj-text-primary);
      cursor: pointer;
    }
    .int-toast__btn:hover {
      background: var(--mj-bg-surface-hover);
    }
    .int-toast__pre {
      margin: 8px 0 0;
      padding: 8px 10px;
      border-radius: 6px;
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface-sunken, var(--mj-bg-surface-card));
      font-family: var(--mj-font-family-mono, monospace);
      font-size: 11px;
      color: var(--mj-text-secondary);
      white-space: pre-wrap;
      word-break: break-word;
      max-height: 180px;
      overflow: auto;
    }
    .int-toast__close {
      border: none;
      background: transparent;
      color: var(--mj-text-muted);
      width: 24px;
      height: 24px;
      border-radius: 5px;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
    }
    .int-toast__close:hover {
      background: var(--mj-bg-surface-hover);
      color: var(--mj-text-primary);
    }
  `]
})
export class IntegrationToastHostComponent implements OnInit, OnDestroy {
  public Toasts: IntegrationToast[] = [];
  public CopiedId: string | null = null;
  private readonly expandedIds = new Set<string>();
  private readonly feedback = inject(IntegrationFeedbackService);
  private readonly cdr = inject(ChangeDetectorRef);
  private sub: Subscription | null = null;

  public ngOnInit(): void {
    this.sub = this.feedback.Toasts$.subscribe(list => {
      this.Toasts = list;
      this.cdr.markForCheck();
    });
  }

  public ngOnDestroy(): void {
    this.sub?.unsubscribe();
  }

  public GetIcon(kind: IntegrationToast['Kind']): string {
    if (kind === 'success') return 'fa-solid fa-circle-check';
    if (kind === 'warning') return 'fa-solid fa-triangle-exclamation';
    if (kind === 'error') return 'fa-solid fa-circle-exclamation';
    return 'fa-solid fa-circle-info';
  }

  public ToggleDetails(id: string): void {
    if (this.expandedIds.has(id)) {
      this.expandedIds.delete(id);
    } else {
      this.expandedIds.add(id);
    }
    this.cdr.markForCheck();
  }

  public IsExpanded(id: string): boolean {
    return this.expandedIds.has(id);
  }

  public async CopyDetails(toast: IntegrationToast): Promise<void> {
    const payload = [toast.Title, toast.ErrorCode ? `Code: ${toast.ErrorCode}` : '', toast.Message, toast.Details ?? '']
      .filter(Boolean)
      .join('\n');
    try {
      await navigator.clipboard?.writeText(payload);
      this.CopiedId = toast.ID;
      this.cdr.markForCheck();
      setTimeout(() => {
        if (this.CopiedId === toast.ID) {
          this.CopiedId = null;
          this.cdr.markForCheck();
        }
      }, 2000);
    } catch {
      // Clipboard unavailable in non-secure contexts
    }
  }

  public Dismiss(id: string): void {
    this.expandedIds.delete(id);
    this.feedback.Dismiss(id);
  }
}

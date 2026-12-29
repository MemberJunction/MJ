import { Injectable } from '@angular/core';
import { BehaviorSubject } from 'rxjs';

export type IntegrationToastKind = 'success' | 'info' | 'warning' | 'error';

/** Structured result returned by integration data and mutation operations. */
export interface IntegrationOperationResult<T = void> {
  Success: boolean;
  Data?: T;
  ErrorMessage?: string;
  ErrorCode?: string;
  Details?: string;
  ActionHint?: string;
}

/** User-visible notification item rendered by the global IntegrationToastHostComponent. */
export interface IntegrationToast {
  ID: string;
  Kind: IntegrationToastKind;
  Title: string;
  Message: string;
  ErrorCode?: string;
  Details?: string;
  ActionHint?: string;
  Sticky: boolean;
  CreatedAt: number;
}

/**
 * Centralized notification and error-feedback service for the Integrations application.
 * Error toasts remain pinned until explicitly dismissed so failures are never missed.
 */
@Injectable({ providedIn: 'root' })
export class IntegrationFeedbackService {
  private readonly toastsSubject = new BehaviorSubject<IntegrationToast[]>([]);
  public readonly Toasts$ = this.toastsSubject.asObservable();

  private seq = 0;
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();

  public get CurrentToasts(): IntegrationToast[] {
    return this.toastsSubject.value;
  }

  public ShowSuccess(title: string, message: string, durationMs = 4500): string {
    return this.push({ Kind: 'success', Title: title, Message: message, Sticky: false }, durationMs);
  }

  public ShowInfo(title: string, message: string, durationMs = 4500): string {
    return this.push({ Kind: 'info', Title: title, Message: message, Sticky: false }, durationMs);
  }

  public ShowWarning(title: string, message: string, details?: string, durationMs = 6500): string {
    return this.push({ Kind: 'warning', Title: title, Message: message, Details: details, Sticky: false }, durationMs);
  }

  public ShowError(
    title: string,
    message: string,
    options?: { ErrorCode?: string; Details?: string; ActionHint?: string }
  ): string {
    return this.push({
      Kind: 'error',
      Title: title,
      Message: message,
      ErrorCode: options?.ErrorCode,
      Details: options?.Details,
      ActionHint: options?.ActionHint,
      Sticky: true,
    });
  }

  public NotifyResult<T>(
    result: IntegrationOperationResult<T>,
    successTitle: string,
    errorTitle: string,
    successMessage?: string
  ): boolean {
    if (result.Success) {
      if (successMessage) {
        this.ShowSuccess(successTitle, successMessage);
      }
      return true;
    }
    this.ShowError(errorTitle, result.ErrorMessage || 'The operation failed without returning a server message.', {
      ErrorCode: result.ErrorCode,
      Details: result.Details,
      ActionHint: result.ActionHint,
    });
    return false;
  }

  public Dismiss(id: string): void {
    const timer = this.timers.get(id);
    if (timer) {
      clearTimeout(timer);
      this.timers.delete(id);
    }
    this.toastsSubject.next(this.toastsSubject.value.filter(t => t.ID !== id));
  }

  public ClearAll(): void {
    for (const timer of this.timers.values()) {
      clearTimeout(timer);
    }
    this.timers.clear();
    this.toastsSubject.next([]);
  }

  private push(
    partial: Omit<IntegrationToast, 'ID' | 'CreatedAt'>,
    autoDismissMs?: number
  ): string {
    const id = `int-toast-${++this.seq}`;
    const toast: IntegrationToast = {
      ...partial,
      ID: id,
      CreatedAt: Date.now(),
    };
    const next = [toast, ...this.toastsSubject.value].slice(0, 6);
    this.toastsSubject.next(next);

    if (!toast.Sticky && autoDismissMs && autoDismissMs > 0) {
      const timer = setTimeout(() => this.Dismiss(id), autoDismissMs);
      this.timers.set(id, timer);
    }
    return id;
  }
}

/** Extracts a concise human-readable error message from unknown thrown values. */
export function ExtractErrorMessage(err: unknown, fallback = 'An unexpected error occurred.'): string {
  if (err instanceof Error && err.message.trim()) return err.message.trim();
  if (typeof err === 'string' && err.trim()) return err.trim();
  if (err && typeof err === 'object') {
    const rec = err as Record<string, unknown>;
    if (typeof rec['CompleteMessage'] === 'string' && rec['CompleteMessage'].trim()) return rec['CompleteMessage'].trim();
    if (typeof rec['ErrorMessage'] === 'string' && rec['ErrorMessage'].trim()) return rec['ErrorMessage'].trim();
    if (typeof rec['Message'] === 'string' && rec['Message'].trim()) return rec['Message'].trim();
    if (typeof rec['message'] === 'string' && rec['message'].trim()) return rec['message'].trim();
  }
  return fallback;
}

/** Detects known multi-instance or HTTP error codes embedded in a server message. */
export function DetectIntegrationErrorCode(message: string): string | undefined {
  if (/LEGACY_SHARED_TABLE_CONFLICT/i.test(message)) return 'LEGACY_SHARED_TABLE_CONFLICT';
  if (/NULL_INSTANCE_CODE_COMPOSITE_PK_CONFLICT/i.test(message)) return 'NULL_INSTANCE_CODE_COMPOSITE_PK_CONFLICT';
  const httpMatch = message.match(/\bHTTP\s*(\d{3})\b/i);
  if (httpMatch) return `HTTP_${httpMatch[1]}`;
  if (/unauthori[sz]ed|forbidden|access denied/i.test(message)) return 'AUTH_DENIED';
  if (/lock|in[- ]flight|already running/i.test(message)) return 'LOCK_CONFLICT';
  return undefined;
}

import { Pipe, PipeTransform, inject } from '@angular/core';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';
import { SanitizeRealtimeCardHtml } from './realtime-card-sanitize';

/**
 * Renders Level 2 agent-authored realtime card HTML safely for use with `[innerHTML]`.
 * Applies {@link SanitizeRealtimeCardHtml} (strict tag/attribute allowlist + `--mj-*`
 * CSS-token-only style guard) and wraps the cleaned string via `bypassSecurityTrustHtml`
 * so Angular preserves the allowlisted `var(--mj-*)` inline styles and `data-mj-action-id`
 * attributes without weakening the sanitizer boundary.
 */
@Pipe({
    name: 'mjSafeRealtimeCardHtml',
    standalone: true,
    pure: true,
})
export class MJSafeRealtimeCardHtmlPipe implements PipeTransform {
    private readonly sanitizer = inject(DomSanitizer);

    public transform(value: string | null | undefined): SafeHtml {
        return this.sanitizer.bypassSecurityTrustHtml(SanitizeRealtimeCardHtml(value));
    }
}

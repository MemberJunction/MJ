import { describe, it, expect, vi } from 'vitest';
import { RenderComponentFixture, Query, Click } from '@memberjunction/ng-test-utils';
import { IntegrationErrorBannerComponent } from './integration-error-banner.component';

describe('IntegrationErrorBannerComponent (DOM)', () => {
  it('renders nothing when Message is null', () => {
    const fixture = RenderComponentFixture(IntegrationErrorBannerComponent, {
      imports: [IntegrationErrorBannerComponent],
    });
    expect(Query(fixture, '.int-err-banner')).toBeNull();
  });

  it('renders title, message, error code, hint, toggles details, and emits Retry and Dismiss', () => {
    const retrySpy = vi.fn();
    const dismissSpy = vi.fn();

    const fixture = RenderComponentFixture(IntegrationErrorBannerComponent, {
      imports: [IntegrationErrorBannerComponent],
      setup: instance => {
        instance.Title = 'Sync load failed';
        instance.Message = 'GraphQL endpoint returned 503';
        instance.ErrorCode = 'UPSTREAM_503';
        instance.ActionHint = 'Check MJAPI health and retry.';
        instance.Details = 'Stack trace line 1';
        instance.ShowRetry = true;
        instance.Dismissible = true;
        instance.Retry.subscribe(retrySpy);
        instance.Dismiss.subscribe(dismissSpy);
      },
    });

    const banner = Query(fixture, '.int-err-banner');
    expect(banner).not.toBeNull();
    expect(banner?.textContent).toContain('Sync load failed');
    expect(banner?.textContent).toContain('GraphQL endpoint returned 503');
    expect(Query(fixture, '.int-err-banner__code')?.textContent?.trim()).toBe('UPSTREAM_503');
    expect(Query(fixture, '.int-err-banner__hint')?.textContent?.trim()).toBe('Check MJAPI health and retry.');

    // Details hidden initially, revealed on toggle click
    expect(Query(fixture, '.int-err-banner__details')).toBeNull();
    const buttons = fixture.nativeElement.querySelectorAll('button');
    (buttons[0] as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(Query(fixture, '.int-err-banner__details')?.textContent).toContain('Stack trace line 1');

    // Retry and Dismiss emit cleanly
    Click(fixture, '.int-err-banner__btn--primary');
    expect(retrySpy).toHaveBeenCalledTimes(1);

    Click(fixture, 'button[aria-label="Dismiss error"]');
    expect(dismissSpy).toHaveBeenCalledTimes(1);
  });
});

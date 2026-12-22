import { describe, it, expect } from 'vitest';
import { RenderComponentFixture, Query, QueryAll, Click } from '@memberjunction/ng-test-utils';
import { IntegrationFeedbackService } from '../../services/integration-feedback.service';
import { IntegrationToastHostComponent } from './integration-toast-host.component';

describe('IntegrationToastHostComponent (DOM)', () => {
  it('renders error toast from IntegrationFeedbackService, toggles details, and dismisses', () => {
    const feedback = new IntegrationFeedbackService();
    const fixture = RenderComponentFixture(IntegrationToastHostComponent, {
      imports: [IntegrationToastHostComponent],
      providers: [{ provide: IntegrationFeedbackService, useValue: feedback }],
    });

    expect(Query(fixture, '.int-toast-stack')).toBeNull();

    feedback.ShowError('Sync Failed', 'Token expired for connector', {
      ErrorCode: 'AUTH_EXPIRED',
      Details: 'HTTP 401 from /oauth/token',
      ActionHint: 'Re-authenticate the credential.',
    });
    fixture.detectChanges();

    expect(QueryAll(fixture, '.int-toast').length).toBe(1);
    expect(Query(fixture, '.int-toast__title')?.textContent?.trim()).toBe('Sync Failed');
    expect(Query(fixture, '.int-toast__code')?.textContent?.trim()).toBe('AUTH_EXPIRED');
    expect(Query(fixture, '.int-toast__message')?.textContent?.trim()).toBe('Token expired for connector');
    expect(Query(fixture, '.int-toast__pre')).toBeNull();

    // Expand details
    Click(fixture, '.int-toast__btn');
    fixture.detectChanges();
    expect(Query(fixture, '.int-toast__pre')?.textContent).toContain('HTTP 401 from /oauth/token');

    // Dismiss removes toast from stack
    Click(fixture, '.int-toast__close');
    fixture.detectChanges();
    expect(Query(fixture, '.int-toast-stack')).toBeNull();
  });
});

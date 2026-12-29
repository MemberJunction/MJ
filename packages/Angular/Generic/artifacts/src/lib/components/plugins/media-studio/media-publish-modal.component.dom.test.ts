import { describe, it, expect, vi } from 'vitest';
import { renderComponentFixture, query, text } from '@memberjunction/ng-test-utils';
import { MediaPublishModalComponent } from './media-publish-modal.component';
import type { MediaStudioPublishMetadata } from './media-studio.types';

function makeMeta(overrides: Partial<MediaStudioPublishMetadata> = {}): MediaStudioPublishMetadata {
  return {
    DefaultTitle: 'ICF Q4 Artisan Export Outlook',
    TargetKind: 'Video',
    Format: 'mp4',
    MimeType: 'video/mp4',
    SourceFileID: '33333333-3333-4333-8333-333333333333',
    Audience: 'ICF Executive Council',
    Sources: ['ICF Q4 Export Report'],
    AsOfDate: '2026-12-28',
    EstimatedCost: 0.42,
    ContainsRestrictedData: false,
    RestrictedDataSummary: 'No restricted entity fields detected.',
    RestrictedFields: [],
    HasUnmappedRestrictedSources: false,
    Width: 1920,
    Height: 1080,
    DurationSeconds: 120,
    SizeBytes: 4096000,
    RecipeKey: 'video-16x9-final',
    RenditionID: '44444444-4444-4444-8444-444444444444',
    ...overrides,
  };
}

describe('MediaPublishModalComponent (DOM)', () => {
  it('renders governance summary, handles target-kind toggle, and emits Confirmed payload', () => {
    const fixture = renderComponentFixture(MediaPublishModalComponent, {
      inputs: {
        Visible: true,
        AllowAudioCutToggle: true,
        GovernanceVerified: true,
        Metadata: makeMeta(),
      },
    });

    const confirmSpy = vi.fn();
    const kindSpy = vi.fn();
    fixture.componentInstance.Confirmed.subscribe(confirmSpy);
    fixture.componentInstance.TargetKindChanged.subscribe(kindSpy);

    expect(query(fixture, '[data-testid="media-publish-modal"]')).not.toBeNull();
    expect(text(fixture, '[data-testid="publish-audience"]')).toContain('ICF Executive Council');
    expect(text(fixture, '[data-testid="publish-estimated-cost"]')).toContain('$0.42 USD');

    const audioBtn = query(fixture, '[data-testid="publish-target-audio"]') as HTMLButtonElement | null;
    expect(audioBtn).not.toBeNull();
    audioBtn!.click();
    expect(kindSpy).toHaveBeenCalledWith('Audio');

    const confirmBtn = query(fixture, '[data-testid="publish-confirm-btn"]') as HTMLButtonElement | null;
    expect(confirmBtn).not.toBeNull();
    expect(confirmBtn!.disabled).toBe(false);
    confirmBtn!.click();
    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect(confirmSpy.mock.calls[0][0]).toEqual({
      Title: 'ICF Q4 Artisan Export Outlook',
      Description: '',
      TargetKind: 'Video',
    });
  });

  it('disables publish and surfaces restricted-data disclosure and retry governance when unverified', () => {
    const fixture = renderComponentFixture(MediaPublishModalComponent, {
      inputs: {
        Visible: true,
        GovernanceVerified: false,
        Metadata: makeMeta({
          ContainsRestrictedData: true,
          RestrictedDataSummary: 'Contains restricted compensation fields.',
        }),
      },
    });

    const retrySpy = vi.fn();
    fixture.componentInstance.RetryGovernance.subscribe(retrySpy);

    expect(query(fixture, '[data-testid="publish-restricted-data-disclosure"]')).not.toBeNull();
    expect(query(fixture, '[data-testid="publish-governance-unverified"]')).not.toBeNull();
    const confirmBtn = query(fixture, '[data-testid="publish-confirm-btn"]') as HTMLButtonElement | null;
    expect(confirmBtn!.disabled).toBe(true);

    const retryBtn = query(fixture, '[data-testid="publish-retry-governance-btn"]') as HTMLButtonElement | null;
    retryBtn!.click();
    expect(retrySpy).toHaveBeenCalledTimes(1);
  });
});

import { describe, it, expect, vi } from 'vitest';
import { EntityInfo, type IMetadataProvider } from '@memberjunction/core';
import { renderComponentFixture, createFakeProvider, query, click, capture } from '@memberjunction/ng-test-utils';
import { EntityViewerModule } from '../../../module';
import { AiFilterBarComponent, type AiFilterPreviewGeneratedEvent } from './ai-filter-bar.component';

function makeEntity(): EntityInfo {
  return new EntityInfo({
    ID: 'E2222222-2222-2222-2222-222222222222',
    Name: 'Deals',
    DisplayName: 'Deals',
  });
}

describe('AiFilterBarComponent (DOM)', () => {
  it('calls ProviderToUse.PreviewSmartFilter on submit and emits PreviewGenerated without saving', async () => {
    const previewSpy = vi.fn().mockResolvedValue({
      Success: true,
      WhereClause: "Stage = 'Closed Won'",
      UserExplanation: 'Filters to closed-won opportunities.',
    });
    const fakeProvider: IMetadataProvider & { PreviewSmartFilter: ReturnType<typeof vi.fn> } = Object.assign(
      createFakeProvider(),
      { PreviewSmartFilter: previewSpy }
    );

    const fixture = renderComponentFixture(AiFilterBarComponent, {
      imports: [EntityViewerModule],
      inputs: {
        Provider: fakeProvider,
        Entity: makeEntity(),
        AlternateBaseView: 'Open Pipeline',
      },
    });
    const component = fixture.componentInstance;

    const emitted = capture<AiFilterPreviewGeneratedEvent>(component.PreviewGenerated);
    component.PromptText = 'closed won deals';
    await component.OnSubmitPrompt();
    fixture.detectChanges();

    expect(previewSpy).toHaveBeenCalledWith({
      EntityName: 'Deals',
      Prompt: 'closed won deals',
      AlternateBaseView: 'Open Pipeline',
    });
    expect(emitted).toEqual([
      {
        Prompt: 'closed won deals',
        WhereClause: "Stage = 'Closed Won'",
        UserExplanation: 'Filters to closed-won opportunities.',
      },
    ]);
  });

  it('displays server error banner cleanly when PreviewSmartFilter returns Success=false', async () => {
    const fakeProvider: IMetadataProvider & { PreviewSmartFilter: ReturnType<typeof vi.fn> } = Object.assign(
      createFakeProvider(),
      {
        PreviewSmartFilter: vi.fn().mockResolvedValue({
          Success: false,
          WhereClause: '',
          UserExplanation: '',
          ErrorMessage: 'Restricted column omitted by field-level security.',
        }),
      }
    );

    const fixture = renderComponentFixture(AiFilterBarComponent, {
      imports: [EntityViewerModule],
      inputs: {
        Provider: fakeProvider,
        Entity: makeEntity(),
      },
    });
    const component = fixture.componentInstance;

    component.PromptText = 'salary > 100000';
    await component.OnSubmitPrompt();
    fixture.detectChanges();

    const errBanner = query(fixture, '[data-ai-filter-error]');
    expect(errBanner?.textContent).toContain('Restricted column omitted by field-level security.');
  });

  it('clears prompt and emits PreviewCleared when Clear button is clicked', () => {
    const fixture = renderComponentFixture(AiFilterBarComponent, {
      imports: [EntityViewerModule],
      inputs: {
        Provider: createFakeProvider(),
        Entity: makeEntity(),
        ActivePrompt: 'closed won deals',
        ActiveExplanation: 'Matches Closed Won deals.',
      },
    });
    const component = fixture.componentInstance;

    expect(query(fixture, '[data-ai-filter-explanation]')?.textContent).toContain('Matches Closed Won deals.');

    const cleared = capture<void>(component.PreviewCleared);
    click(fixture, '[data-ai-filter-clear]');
    fixture.detectChanges();

    expect(component.PromptText).toBe('');
    expect(cleared).toHaveLength(1);
  });
});

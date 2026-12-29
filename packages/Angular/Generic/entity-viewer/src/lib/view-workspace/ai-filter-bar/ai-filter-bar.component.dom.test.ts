import { describe, it, expect, vi } from 'vitest';
import { EntityInfo, type IMetadataProvider } from '@memberjunction/core';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { renderComponentFixture, createFakeProvider, query, queryAll, click, capture } from '@memberjunction/ng-test-utils';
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
      WhereClause: "(Amount > 1000) AND (Stage = 'Closed Won')",
      HasWhereClauseChange: true,
      SmartFilterPrompt: 'Closed won deals over $1,000',
      UserExplanation: 'Refined to closed-won opportunities over $1,000.',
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
        CurrentColumns: ['Name', 'Stage'],
        CurrentOrderBy: 'Name ASC',
        CurrentViewType: 'Grid',
        CurrentWhereClause: 'Amount > 1000',
        CurrentSmartFilterPrompt: 'Deals over $1,000',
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
      CurrentColumns: ['Name', 'Stage'],
      CurrentOrderBy: 'Name ASC',
      CurrentViewType: 'Grid',
      CurrentWhereClause: 'Amount > 1000',
      CurrentSmartFilterPrompt: 'Deals over $1,000',
    });
    expect(emitted).toEqual([
      {
        Prompt: 'closed won deals',
        WhereClause: "(Amount > 1000) AND (Stage = 'Closed Won')",
        HasWhereClauseChange: true,
        SmartFilterPrompt: 'Closed won deals over $1,000',
        UserExplanation: 'Refined to closed-won opportunities over $1,000.',
      },
    ]);
    // Input clears after a successful Just Ask turn for conversational refinement
    expect(component.PromptText).toBe('');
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

  it('emits GeneratingChange + view mutations and persists per-entity prompt history in UserInfoEngine', async () => {
    const settingsStore = new Map<string, string>();
    const getSettingSpy = vi
      .spyOn(UserInfoEngine.Instance, 'GetSetting')
      .mockImplementation((key: string) => settingsStore.get(key));
    const setSettingSpy = vi
      .spyOn(UserInfoEngine.Instance, 'SetSettingDebounced')
      .mockImplementation((key: string, val: string) => {
        settingsStore.set(key, val);
      });

    try {
      const fakeProvider: IMetadataProvider & { PreviewSmartFilter: ReturnType<typeof vi.fn> } = Object.assign(
        createFakeProvider(),
        {
          PreviewSmartFilter: vi.fn().mockResolvedValue({
            Success: true,
            WhereClause: '',
            HasWhereClauseChange: false,
            UserExplanation: 'Added Description, hid ID, and switched view to Kanban grouped by Stage.',
            ViewTypeName: 'Kanban',
            GroupByField: 'Stage',
            ViewTypeConfigJson: '{"groupByField":"Stage","swimlaneField":"Owner","wipLimits":{"Active":3}}',
            OrderBy: 'Amount DESC',
            AddColumns: ['Description'],
            RemoveColumns: ['ID'],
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

      const generatingStates = capture<boolean>(component.GeneratingChange);
      const emitted = capture<AiFilterPreviewGeneratedEvent>(component.PreviewGenerated);

      component.PromptText = 'group as a kanban by Stage';
      await component.OnSubmitPrompt();
      fixture.detectChanges();

      expect(generatingStates).toEqual([true, false]);
      expect(emitted).toHaveLength(1);
      expect(emitted[0].HasWhereClauseChange).toBe(false);
      expect(emitted[0].ViewTypeName).toBe('Kanban');
      expect(emitted[0].GroupByField).toBe('Stage');
      expect(emitted[0].ViewTypeConfigJson).toBe('{"groupByField":"Stage","swimlaneField":"Owner","wipLimits":{"Active":3}}');
      expect(emitted[0].OrderBy).toBe('Amount DESC');
      expect(emitted[0].AddColumns).toEqual(['Description']);
      expect(emitted[0].RemoveColumns).toEqual(['ID']);
      expect(setSettingSpy).toHaveBeenCalledTimes(1);

      // Focus / open history popover and verify persisted prompt appears and can be deleted
      component.PromptText = '';
      component.OnInputFocus();
      fixture.detectChanges();

      expect(query(fixture, '[data-ai-history-popover]')).not.toBeNull();
      const historyItems = queryAll(fixture, '[data-ai-history-item]');
      expect(historyItems).toHaveLength(1);
      expect(historyItems[0].textContent).toContain('group as a kanban by Stage');

      click(fixture, '[data-ai-history-delete]');
      fixture.detectChanges();
      expect(component.PromptHistory).toHaveLength(0);
    } finally {
      getSettingSpy.mockRestore();
      setSettingSpy.mockRestore();
    }
  });

  it('emits PreviewCleared when user empties the Just Ask input while no active filter remains', () => {
    const provider = createFakeProvider();
    const entity = makeEntity();
    const fixture = renderComponentFixture(AiFilterBarComponent, {
      imports: [EntityViewerModule],
      inputs: {
        Provider: provider,
        Entity: entity,
        ActiveExplanation: 'Sorted by newest.',
        CurrentWhereClause: '',
      },
    });
    const component = fixture.componentInstance;
    let clearedCount = 0;
    component.PreviewCleared.subscribe(() => {
      clearedCount++;
    });

    component.PromptText = '';
    component.OnPromptInputChanged();
    expect(clearedCount).toBe(1);
  });
});

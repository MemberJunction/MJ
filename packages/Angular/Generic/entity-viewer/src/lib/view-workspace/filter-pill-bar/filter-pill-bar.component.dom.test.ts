import { describe, it, expect, vi, afterEach } from 'vitest';
import { EntityInfo, type CompositeFilterDescriptor, type RunViewParams } from '@memberjunction/core';
import { renderComponentFixture, createFakeProvider, query, queryAll, click, capture } from '@memberjunction/ng-test-utils';
import type { ExtendedCompositeFilterDescriptor } from '@memberjunction/viewing-core';
import { EntityViewerModule } from '../../../module';
import { FilterPillBarComponent } from './filter-pill-bar.component';

const LIST_ID = '12345678-1111-2222-3333-444455556666';

function makeEntity(): EntityInfo {
  return new EntityInfo({
    ID: 'E1111111-1111-1111-1111-111111111111',
    Name: 'Contacts',
    DisplayName: 'Contacts',
    Fields: [
      { ID: 'f1', Name: 'Status', DisplayName: 'Status', Type: 'nvarchar' },
      { ID: 'f2', Name: 'Country', DisplayName: 'Country', Type: 'nvarchar' },
    ],
  });
}

describe('FilterPillBarComponent (DOM)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders pills for simple + PR #7481 list nodes, resolves list names via RunView, and emits FilterChange when removed', async () => {
    const recordedParams: RunViewParams[] = [];
    const fakeProvider = createFakeProvider({
      runViewResults: (params) => {
        recordedParams.push(params);
        return [{ ID: LIST_ID, Name: 'Enterprise Champions' }];
      },
    });

    const filter: ExtendedCompositeFilterDescriptor = {
      logic: 'and',
      filters: [
        { field: 'Status', operator: 'eq', value: 'Active' },
        { list: { listId: LIST_ID }, quantifier: 'any' },
      ],
    };

    const fixture = renderComponentFixture(FilterPillBarComponent, {
      imports: [EntityViewerModule],
      inputs: {
        Provider: fakeProvider,
        Entity: makeEntity(),
        FilterState: filter,
      },
    });
    const component = fixture.componentInstance;

    await Promise.resolve();
    await Promise.resolve();
    await new Promise<void>((r) => setTimeout(r, 0));
    fixture.detectChanges();

    const pills = queryAll(fixture, '.filter-pill');
    expect(pills).toHaveLength(2);
    expect(pills[0].textContent).toContain('Status');
    expect(pills[1].textContent).toContain('Enterprise Champions');
    expect(recordedParams).toHaveLength(1);

    const changes = capture<CompositeFilterDescriptor | ExtendedCompositeFilterDescriptor | null>(
      component.FilterChange
    );
    const removeButtons = queryAll(fixture, '.filter-pill-remove');
    (removeButtons[0] as HTMLButtonElement).click();
    fixture.detectChanges();

    expect(changes).toHaveLength(1);
    expect(changes[0]?.filters).toHaveLength(1);
  });

  it('gates Save button on HasSavedView && UserCanEdit while exposing Save as New and Discard when dirty', () => {
    const fixture = renderComponentFixture(FilterPillBarComponent, {
      imports: [EntityViewerModule],
      inputs: {
        Provider: createFakeProvider(),
        Entity: makeEntity(),
        FilterState: { logic: 'and', filters: [{ field: 'Status', operator: 'eq', value: 'Active' }] },
        HasDraftChanges: true,
        HasSavedView: true,
        UserCanEdit: false,
      },
    });
    const component = fixture.componentInstance;

    expect(query(fixture, '[data-draft-action="save"]')).toBeNull();
    expect(query(fixture, '[data-draft-action="save-as-new"]')).not.toBeNull();
    expect(query(fixture, '[data-draft-action="discard"]')).not.toBeNull();

    const saveAsNewClicks = capture<void>(component.SaveAsNewView);
    const discardClicks = capture<void>(component.DiscardChanges);
    click(fixture, '[data-draft-action="save-as-new"]');
    click(fixture, '[data-draft-action="discard"]');
    expect(saveAsNewClicks).toHaveLength(1);
    expect(discardClicks).toHaveLength(1);

    fixture.componentRef.setInput('UserCanEdit', true);
    fixture.detectChanges();
    const saveBtn = query(fixture, '[data-draft-action="save"]');
    expect(saveBtn).not.toBeNull();

    const saveClicks = capture<void>(component.SaveView);
    click(fixture, '[data-draft-action="save"]');
    expect(saveClicks).toHaveLength(1);
  });

  it('renders AI Smart Filter and locked Custom SQL chips without a + Filter button, and collapses to 0px when empty', () => {
    const fixture = renderComponentFixture(FilterPillBarComponent, {
      imports: [EntityViewerModule],
      inputs: {
        Provider: createFakeProvider(),
        Entity: makeEntity(),
        SmartFilterEnabled: true,
        SmartFilterPrompt: 'Active accounts in EMEA',
        CustomWhereClause: true,
      },
    });

    expect(query(fixture, '[data-pill-kind="ai-smart-filter"]')?.textContent).toContain('Active accounts in EMEA');
    expect(query(fixture, '[data-pill-kind="custom-sql"]')?.textContent).toContain('Custom SQL');
    // Redundant + Filter / + Filter Rules button is removed
    expect(query(fixture, '[data-filter-action="open-builder"]')).toBeNull();

    // Clearing all filters with no draft changes collapses the bar completely (0px height)
    fixture.componentRef.setInput('SmartFilterEnabled', false);
    fixture.componentRef.setInput('CustomWhereClause', false);
    fixture.componentRef.setInput('HasDraftChanges', false);
    fixture.detectChanges();
    expect(query(fixture, '.filter-pill-bar')).toBeNull();
  });
});

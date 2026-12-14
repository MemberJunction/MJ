import { describe, it, expect, expectTypeOf, vi, afterEach } from 'vitest';
import { Component, Directive, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule, ReactiveFormsModule } from '@angular/forms';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { firstValueFrom, Subject } from 'rxjs';
import type { IMetadataProvider, RunViewParams, RunViewResult } from '@memberjunction/core';
import type { MJAIPromptEntityExtended } from '@memberjunction/ai-core-plus';
import type { MJActionEntity } from '@memberjunction/core-entities';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { Click, CreateFakeProvider, QueryAll, Text, TypeInto, RenderComponentFixture, Query, Capture, StubEmptyStateComponent } from '@memberjunction/ng-test-utils';
import { CreateAgentPanelComponent } from './create-agent-panel.component';
import { CreateAgentDialogComponent } from './create-agent-dialog.component';
import { CreateAgentSlideInComponent } from './create-agent-slidein.component';

const engine = vi.hoisted(() => ({
  Config: vi.fn().mockResolvedValue(undefined),
  AgentTypes: [{ ID: 'type-id', Name: 'Test Type' }]
}));
vi.mock('@memberjunction/ai-engine-base', () => ({
  AIEngineBase: { GetProviderInstance: vi.fn((provider: IMetadataProvider) => ({
    ...engine, ProviderToUse: provider, ContextUser: provider.CurrentUser
  })) }
}));

@Component({ standalone: true, selector: 'mj-accordion-panel', template: '<ng-content></ng-content>' })
class AccordionStub {
  @Input() Size = '';
  @Input() FlushBody = false;
  @Input() Expanded = false;
  @Output() ExpandedChange = new EventEmitter<boolean>();
}
@Directive({ standalone: true, selector: '[mjAccordionTitle]' })
class AccordionTitleStub {}
@Directive({ standalone: true, selector: '[mjAccordionBody]' })
class AccordionBodyStub {}
@Component({ standalone: true, selector: 'mj-alert', template: '<ng-content></ng-content>' })
class AlertStub {
  @Input() Variant = '';
  @Input() Dismissible = false;
  @Input() Icon = '';
  @Output() Dismissed = new EventEmitter<void>();
}

const CHILDREN = [FormsModule, ReactiveFormsModule, AccordionStub, AccordionTitleStub, AccordionBodyStub, AlertStub, StubEmptyStateComponent];
type Choice = CreateAgentPanelComponent<'simple'>['AvailableActions'][number];

function result(rows: Choice[], success = true): RunViewResult<Choice> {
  return { Success: success, Results: rows, RowCount: rows.length, ExecutionTime: 1, ErrorMessage: success ? '' : 'Read denied' };
}

// Use the real loader, forms and templates. Only the provider and engine are test doubles.
function dataSource(prompts = result([]), actions = result([])) {
  const agent = { ID: 'agent-id', NewRecord: vi.fn(), Set: vi.fn(), Save: vi.fn() };
  const promptLink = { NewRecord: vi.fn(), Save: vi.fn() };
  const actionLink = { NewRecord: vi.fn(), Save: vi.fn() };
  const provider = Object.assign(CreateFakeProvider(), {
    RunViews: vi.fn(async (_views: RunViewParams[]) => [prompts, actions]),
    GetEntityObject: vi.fn(async (entityName: string) => {
      switch (entityName) {
        case 'MJ: AI Agents': return agent;
        case 'MJ: AI Agent Prompts': return promptLink;
        case 'MJ: AI Agent Actions': return actionLink;
        default: throw new Error('Unexpected entity ' + entityName);
      }
    })
  });
  return { provider, agent, promptLink, actionLink };
}

function render(provider = dataSource().provider, simple = false) {
  return RenderComponentFixture(CreateAgentPanelComponent, {
    imports: CHILDREN,
    declarations: [CreateAgentPanelComponent],
    providers: [provideNoopAnimations()],
    inputs: { Provider: provider, ...(simple && { PickerResultType: 'simple' }) }
  });
}

// The engine, batched reads, entity creation and ngModel each settle on a microtask.
async function settle(fixture: { detectChanges(): void }): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, 0));
  fixture.detectChanges();
}

afterEach(() => vi.clearAllMocks());

describe('CreateAgentPanelComponent (DOM)', () => {
  it('shows the loading state while data is loading', async () => {
    const f = render();
    expect(Query(f, '.cap-loading')).not.toBeNull();
    await settle(f);
  });

  it('renders the create form once loading completes', async () => {
    const f = render();
    await settle(f);
    expect(Query(f, 'form.cap-form')).not.toBeNull();
    expect(Query(f, 'input[formControlName="name"]')).not.toBeNull();
    expect(Query(f, 'select[formControlName="typeId"]')).not.toBeNull();
  });

  it('shows the required-name validation message when the name is touched and empty', async () => {
    const f = render();
    await settle(f);
    f.componentInstance.Form.get('name')?.markAsTouched();
    f.detectChanges(false);
    expect(Query(f, '.cap-field-error')).not.toBeNull();
  });

  it('wires the advanced-config accordion to ShowAdvancedConfig and updates it on ExpandedChange', async () => {
    const f = render();
    await settle(f);
    f.componentInstance.OnAdvancedConfigExpandedChange(true);
    expect(f.componentInstance.ShowAdvancedConfig).toBe(true);
  });

  it('emits Cancelled when the Cancel button is clicked', async () => {
    const f = render();
    await settle(f);
    const out = Capture(f.componentInstance.Cancelled);
    (Query(f, '.cap-btn-secondary') as HTMLElement).click();
    expect(out.length).toBe(1);
  });
});

describe('Create Agent prompt and action choices', () => {
  const prompt = Object.freeze({ ID: 'A1', Name: 'Review', Description: 'Verify invoice' });
  const action = Object.freeze({ ID: 'B2', Name: 'Send Invoice', Description: null });
  const common = { ExtraFilter: "Status = 'Active'", OrderBy: 'Name ASC', MaxRows: 1000 };

  it.each([CreateAgentDialogComponent, CreateAgentSlideInComponent])(
    'loads only ID, name and description in a single scoped batch for %s',
    async wrapper => {
      const { provider } = dataSource(result([prompt]), result([action]));
      const fixture = RenderComponentFixture<CreateAgentDialogComponent | CreateAgentSlideInComponent>(wrapper, {
        imports: CHILDREN,
        declarations: [wrapper, CreateAgentPanelComponent],
        providers: [provideNoopAnimations()],
        inputs: { Provider: provider }
      });
      await settle(fixture);
      expect(AIEngineBase.GetProviderInstance).toHaveBeenCalledWith(provider, AIEngineBase);
      expect(engine.Config).toHaveBeenCalledWith(false, provider.CurrentUser, provider);
      const projection = { ...common, ResultType: 'simple', Fields: ['ID', 'Name', 'Description'] };
      expect(provider.RunViews).toHaveBeenCalledTimes(1);
      expect(provider.RunViews.mock.calls[0][0]).toEqual([
        { EntityName: 'MJ: AI Prompts', ...projection },
        { EntityName: 'MJ: Actions', ...projection }
      ]);
    }
  );

  it('keeps full entities in the public arrays of a directly embedded panel by default', async () => {
    const fullPrompt = { ...prompt, Save: vi.fn() };
    const fullAction = { ...action, Save: vi.fn() };
    const { provider } = dataSource(result([fullPrompt]), result([fullAction]));
    const fixture = render(provider);
    await settle(fixture);
    expect(provider.RunViews.mock.calls[0][0]).toEqual([
      { EntityName: 'MJ: AI Prompts', ...common, ResultType: 'entity_object' },
      { EntityName: 'MJ: Actions', ...common, ResultType: 'entity_object' }
    ]);
    expectTypeOf<CreateAgentPanelComponent['AvailablePrompts']>().toEqualTypeOf<MJAIPromptEntityExtended[]>();
    expectTypeOf<CreateAgentPanelComponent['LinkedActions']>().toEqualTypeOf<MJActionEntity[]>();
    expectTypeOf<Choice>().toEqualTypeOf<Readonly<Pick<MJActionEntity, 'ID' | 'Name' | 'Description'>>>();
    const panel = fixture.componentInstance;
    expect(panel.AvailablePrompts[0]).toBe(fullPrompt);
    expect(panel.AvailableActions[0]).toBe(fullAction);
    await panel.OnSelectPrompt(panel.AvailablePrompts[0]);
    await panel.OnSelectAction(panel.AvailableActions[0]);
    expect(panel.LinkedPrompts[0]).toBe(fullPrompt);
    expect(panel.LinkedActions[0]).toBe(fullAction);
  });

  it('shows 20 in order, searches all rows locally and excludes linked UUIDs regardless of case', async () => {
    const choices = Array.from({ length: 20 }, (_, i) => ({ ID: String(i), Name: 'Choice ' + i, Description: null }));
    const { provider } = dataSource(result([...choices, prompt, { ...prompt, ID: 'a1' }]));
    const f = render(provider, true);
    await settle(f);
    Click(f, '.cap-btn-small');
    await settle(f);
    expect(QueryAll(f, '.cap-selector-item-name').map(el => el.textContent)).toEqual(choices.map(row => row.Name));
    TypeInto(f, '.cap-selector-search', '  INVOICE ');
    f.detectChanges();
    expect(Text(f, '.cap-selector-item-name')).toBe('Review');
    Click(f, '.cap-selector-item');
    await settle(f);
    expect(Text(f, '.cap-item-description')).toBe('Verify invoice');
    Click(f, '.cap-btn-small');
    await settle(f);
    TypeInto(f, '.cap-selector-search', 'review');
    f.detectChanges();
    expect(QueryAll(f, '.cap-selector-item')).toHaveLength(0);
    expect(provider.RunViews).toHaveBeenCalledTimes(1);
  });

  it('emits the new agent and unsaved link entities for the parent to save, excluding removed choices', async () => {
    const { provider, agent, promptLink, actionLink } = dataSource(result([prompt]), result([action]));
    const f = render(provider, true);
    await settle(f);
    const created = Capture(f.componentInstance.Created);
    TypeInto(f, 'input[formControlName="name"]', 'Invoice assistant');
    for (const button of QueryAll(f, '.cap-btn-small')) {
      (button as HTMLButtonElement).click();
      await settle(f);
      Click(f, '.cap-selector-item');
      await settle(f);
    }
    expect(QueryAll(f, '.cap-item-name').map(el => el.textContent)).toEqual([prompt.Name, action.Name]);
    Click(f, 'button[type="submit"]');
    expect(provider.GetEntityObject.mock.calls).toEqual([
      ['MJ: AI Agents', provider.CurrentUser],
      ['MJ: AI Agent Prompts', provider.CurrentUser],
      ['MJ: AI Agent Actions', provider.CurrentUser]
    ]);
    const [submitted] = created;
    expect(submitted.Agent).toBe(agent);
    expect(agent).toMatchObject({ Name: 'Invoice assistant', TypeID: 'type-id' });
    expect(submitted.AgentPrompts?.[0]).toBe(promptLink);
    expect(promptLink).toMatchObject({ AgentID: agent.ID, PromptID: prompt.ID, ExecutionOrder: 1, Status: 'Active' });
    expect(submitted.AgentActions?.[0]).toBe(actionLink);
    expect(actionLink).toMatchObject({ AgentID: agent.ID, ActionID: action.ID, Status: 'Active' });
    for (const entity of [agent, promptLink, actionLink]) {
      expect(entity.NewRecord).toHaveBeenCalledOnce();
      expect(entity.Save).not.toHaveBeenCalled();
    }
    Click(f, '.cap-item-remove');
    await settle(f);
    Click(f, '.cap-item-remove');
    await settle(f);
    Click(f, 'button[type="submit"]');
    expect(created[1]).toEqual({ Agent: agent, AgentPrompts: undefined, AgentActions: undefined });
    expect(provider.RunViews).toHaveBeenCalledTimes(1);
  });

  it('ignores a denied prompt result and keeps the authorized action selectable without a wider retry', async () => {
    const { provider } = dataSource(result([prompt], false), result([action]));
    const f = render(provider, true);
    await settle(f);
    const panel = f.componentInstance;
    panel.OnOpenPromptSelector();
    expect(panel.FilteredPrompts).toEqual([]);
    panel.OnOpenActionSelector();
    panel.ActionSearchQuery = 'sEnD';
    panel.OnActionSearchChanged();
    expect(panel.FilteredActions).toEqual([action]);
    await panel.OnSelectAction(panel.FilteredActions[0]);
    expect(panel.LinkedActions).toEqual([action]);
    expect(provider.RunViews).toHaveBeenCalledTimes(1);
  });
});

describe('Create Agent provider changes', () => {
  const priorPrompt = { ID: 'a', Name: 'Prior prompt', Description: null };
  const currentAction = { ID: 'b', Name: 'Current action', Description: null };

  it('ignores an earlier provider batch even if it completes last', async () => {
    const prior = dataSource(result([priorPrompt]));
    const current = dataSource(result([]), result([currentAction]));
    const pending = new Subject<RunViewResult<Choice>[]>();
    prior.provider.RunViews.mockReturnValueOnce(firstValueFrom(pending));
    const fixture = render(prior.provider, true);
    await settle(fixture);
    expect(prior.provider.RunViews).toHaveBeenCalledOnce();
    fixture.componentRef.setInput('Provider', current.provider);
    await settle(fixture);
    expect(fixture.componentInstance.AvailableActions).toEqual([currentAction]);
    pending.next([result([priorPrompt]), result([])]);
    await settle(fixture);
    expect(fixture.componentInstance.AvailablePrompts).toEqual([]);
    expect(fixture.componentInstance.AvailableActions).toEqual([currentAction]);
    expect(prior.provider.GetEntityObject).not.toHaveBeenCalled();
    expect(current.provider.GetEntityObject).toHaveBeenCalledOnce();
  });

  it('does not let an obsolete engine denial interrupt the new provider', async () => {
    const pending = new Subject<void>();
    engine.Config.mockReturnValueOnce(firstValueFrom(pending));
    const prior = dataSource();
    const current = dataSource(result([]), result([currentAction]));
    const fixture = render(prior.provider, true);
    fixture.componentRef.setInput('Provider', current.provider);
    await settle(fixture);
    pending.error(new Error('Previous provider denied read access'));
    await settle(fixture);
    expect(fixture.componentInstance.AvailableActions).toEqual([currentAction]);
    expect(fixture.componentInstance.ErrorMessage).toBeNull();
    expect(prior.provider.RunViews).not.toHaveBeenCalled();
  });

  it('discards pending links and submits only the new provider’s agent and action', async () => {
    const prior = dataSource(result([priorPrompt]), result([currentAction]));
    const current = dataSource(result([]), result([currentAction]));
    const fixture = render(prior.provider, true);
    await settle(fixture);
    const panel = fixture.componentInstance;
    const created = Capture(panel.Created);
    await panel.OnSelectAction(panel.AvailableActions[0]);
    const pending = new Subject<typeof prior.promptLink>();
    prior.provider.GetEntityObject.mockReturnValueOnce(firstValueFrom(pending));
    const selecting = panel.OnSelectPrompt(panel.AvailablePrompts[0]);
    fixture.componentRef.setInput('Provider', current.provider);
    await settle(fixture);
    pending.next(prior.promptLink);
    await selecting;
    expect(prior.promptLink.NewRecord).not.toHaveBeenCalled();
    expect(panel.LinkedActions).toEqual([]);
    expect(panel.LinkedPrompts).toEqual([]);
    await panel.OnSelectAction(panel.AvailableActions[0]);
    panel.Form.patchValue({ name: 'New agent' });
    panel.OnSubmit();
    expect(created[0].Agent).toBe(current.agent);
    expect(created[0].AgentPrompts).toBeUndefined();
    expect(created[0].AgentActions?.[0]).toBe(current.actionLink);
  });

  it('keeps a new denial in force when the old provider returns an agent late', async () => {
    const prior = dataSource(result([priorPrompt]));
    const current = dataSource();
    const pending = new Subject<typeof prior.agent>();
    prior.provider.GetEntityObject.mockReturnValueOnce(firstValueFrom(pending));
    const fixture = render(prior.provider, true);
    await settle(fixture);
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      engine.Config.mockRejectedValueOnce(new Error('Read denied'));
      fixture.componentRef.setInput('Provider', current.provider);
      await settle(fixture);
      pending.next(prior.agent);
      await settle(fixture);
      expect(fixture.componentInstance.ErrorMessage).toContain('Failed to load');
      expect(fixture.componentInstance.AvailablePrompts).toEqual([]);
      expect(prior.agent.NewRecord).not.toHaveBeenCalled();
      expect(current.provider.RunViews).not.toHaveBeenCalled();
    } finally {
      error.mockRestore();
    }
  });
});

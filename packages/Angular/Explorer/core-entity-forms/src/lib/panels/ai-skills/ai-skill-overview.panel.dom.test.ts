import { describe, it, expect, vi, afterEach } from 'vitest';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Component, Directive, EventEmitter, Input, Output } from '@angular/core';
import { RunView } from '@memberjunction/core';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { ActionEngineBase } from '@memberjunction/actions-base';
import { renderComponentFixture, query, queryAll, text } from '@memberjunction/ng-test-utils';
import { FormChromeCoordinator } from '@memberjunction/ng-base-forms';
import { NavigationService } from '@memberjunction/ng-shared';
import { AISkillOverviewPanel } from './ai-skill-overview.panel';
import { AI_SKILL_SECTION_KEYS } from './ai-skill-form-helpers';
import type { MJAISkillEntity } from '@memberjunction/core-entities';
import type { BaseFormComponent, FormContext } from '@memberjunction/ng-base-forms';

@Component({
    standalone: true,
    selector: 'mj-collapsible-panel',
    template: '<ng-content></ng-content>',
})
class CollapsiblePanelStub {
    @Input() SectionKey = '';
    @Input() Order = 0;
    @Input() SectionName = '';
    @Input() Icon = '';
    @Input() Form: unknown = null;
    @Input() FormContext: unknown = null;
    @Input() DefaultExpanded = true;
}

@Directive({
    standalone: true,
    selector: '[mjRecordLink]',
})
class RecordLinkStubDirective {
    @Input('mjRecordLink') MjRecordLinkInput: unknown = null;
    @Input() FieldName: string | null = null;
    @Input() EntityName: string | null = null;
    @Input() RecordID: string | null = null;
    @Input() DisplayName: string | null = null;
    @Input() Provider: unknown = null;
    @Input() HandleClick: boolean | 'auto' = 'auto';
    @Output() Navigate = new EventEmitter<unknown>();
}

@Directive({
    standalone: true,
    selector: '[mjButton]',
})
class ButtonStubDirective {
    @Input() variant = '';
    @Input() size = '';
}

function makeRecord(overrides: Partial<MJAISkillEntity> = {}): MJAISkillEntity {
    return {
        ID: 'skill-1',
        IsSaved: false,
        Name: 'Inbox Management',
        Description: 'Prioritizes inbox threads and drafts actionable summaries.',
        Instructions: '## Triage Rules\nIdentify urgent items first.\nDraft concise follow-ups.',
        Status: 'Active',
        ActivationMode: 'Auto',
        ActivationScope: 'Run',
        SearchScopeAccess: 'Assigned',
        Category: 'Productivity',
        IconClass: 'fa-solid fa-inbox',
        IsCanonical: true,
        CreatedByUserID: null,
        ...overrides,
    } as unknown as MJAISkillEntity;
}

describe('AISkillOverviewPanel (DOM)', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });
    it('renders hero identity, semantic pills, KPI chips, and instructions preview in view mode', () => {
        const chrome = { SetActiveGroup: vi.fn(), Spec: null };
        const form = { EditMode: false, ProviderToUse: { EntityByName: vi.fn() }, OnFormNavigate: vi.fn() } as unknown as BaseFormComponent;
        const fixture = renderComponentFixture(AISkillOverviewPanel, {
            imports: [CommonModule, FormsModule, CollapsiblePanelStub, RecordLinkStubDirective, ButtonStubDirective],
            declarations: [AISkillOverviewPanel],
            providers: [
                { provide: FormChromeCoordinator, useValue: chrome },
                { provide: NavigationService, useValue: { OpenEntityRecord: vi.fn() } },
            ],
            inputs: {
                Record: makeRecord(),
                FormComponent: form,
                FormContext: { sectionFilter: '', showEmptyFields: false } as FormContext,
            },
        });

        expect(text(fixture, '.sk-title')).toBe('Inbox Management');
        expect(fixture.nativeElement.textContent).toContain('Active');
        expect(fixture.nativeElement.textContent).toContain('Auto (Agent + User)');
        expect(fixture.nativeElement.textContent).toContain('Canonical');
        expect(queryAll(fixture, '.sk-kpi-card').length).toBe(4);
        expect(text(fixture, '.sk-preview-text')).toContain('Triage Rules');

        // Clicking the Instructions KPI card navigates to the Instructions rail section
        const kpis = queryAll(fixture, '.sk-kpi-card') as HTMLElement[];
        kpis[3].click();
        expect(chrome.SetActiveGroup).toHaveBeenCalledWith(AI_SKILL_SECTION_KEYS.Instructions);
    });

    it('renders inline editable inputs for Name, Status, ActivationMode, and Description in EditMode', () => {
        const form = { EditMode: true, ProviderToUse: { EntityByName: vi.fn() }, OnFormNavigate: vi.fn() } as unknown as BaseFormComponent;
        const fixture = renderComponentFixture(AISkillOverviewPanel, {
            imports: [CommonModule, FormsModule, CollapsiblePanelStub, RecordLinkStubDirective, ButtonStubDirective],
            declarations: [AISkillOverviewPanel],
            inputs: {
                Record: makeRecord(),
                FormComponent: form,
                FormContext: { sectionFilter: '', showEmptyFields: false } as FormContext,
            },
        });

        expect(query(fixture, 'input.sk-name-input')).not.toBeNull();
        expect(queryAll(fixture, 'select.sk-select').length).toBe(2);
        expect(query(fixture, 'textarea.sk-desc-input')).not.toBeNull();
    });

    it('opens bound Actions and Agents via NavigationService when quick-jump rows are clicked', async () => {
        const openEntityRecord = vi.fn();
        vi.spyOn(AIEngineBase, 'GetProviderInstance').mockReturnValue({
            Config: vi.fn().mockResolvedValue(undefined),
            SkillActions: [{ ID: 'la-1', SkillID: 'skill-1', ActionID: 'act-1', Action: 'Send Email' }],
            AgentSkills: [{ ID: 'ba-1', SkillID: 'skill-1', AgentID: 'ag-1', Agent: 'Sage' }],
            SkillSubAgents: [],
            Agents: [{ ID: 'ag-1', Name: 'Sage', Description: null, Status: 'Active', AcceptsSkills: 'All', SkillActivationMode: 'Auto', IconClass: 'fa-solid fa-robot', LogoURL: null, Category: 'Core' }],
        } as unknown as AIEngineBase);
        vi.spyOn(ActionEngineBase, 'GetProviderInstance').mockReturnValue({
            Config: vi.fn().mockResolvedValue(undefined),
            Actions: [{ ID: 'act-1', Name: 'Send Email', Description: null, Status: 'Active', IconClass: 'fa-solid fa-envelope', Category: 'Mail' }],
        } as unknown as ActionEngineBase);
        vi.spyOn(RunView.prototype, 'RunViews').mockResolvedValue([
            { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 1, ErrorMessage: '' },
            { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 1, ErrorMessage: '' },
        ]);

        const form = { EditMode: false, ProviderToUse: { EntityByName: vi.fn() }, OnFormNavigate: vi.fn() } as unknown as BaseFormComponent;
        const fixture = renderComponentFixture(AISkillOverviewPanel, {
            imports: [CommonModule, FormsModule, CollapsiblePanelStub, RecordLinkStubDirective, ButtonStubDirective],
            declarations: [AISkillOverviewPanel],
            providers: [{ provide: NavigationService, useValue: { OpenEntityRecord: openEntityRecord } }],
            inputs: {
                Record: makeRecord({ IsSaved: true }),
                FormComponent: form,
                FormContext: { sectionFilter: '', showEmptyFields: false } as FormContext,
            },
        });

        await new Promise((r) => setTimeout(r, 20));
        fixture.detectChanges();

        const rows = queryAll(fixture, '.sk-quick-row') as HTMLElement[];
        expect(rows.length).toBe(2);
        rows[0].click();
        rows[1].click();

        expect(openEntityRecord).toHaveBeenCalledTimes(2);
        expect(openEntityRecord.mock.calls[0][0]).toBe('MJ: Actions');
        expect(openEntityRecord.mock.calls[1][0]).toBe('MJ: AI Agents');
    });
});

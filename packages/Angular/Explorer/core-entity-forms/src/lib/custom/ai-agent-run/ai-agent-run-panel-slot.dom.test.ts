/**
 * The AI Agent Run form is a custom form, and it is the view a run opens in by default. Panels other packages register
 * for `MJ: AI Agent Runs` (Predictive Studio's decision log, PR 5 D5-67) mount only where a form hosts a
 * `<mj-form-panel-slot>`; before this fix the custom form hosted none, so they showed only on the standard form.
 *
 * The real template renders with the form's own data loads skipped; the slot is a stub that records its inputs, and
 * the other child components render as unknown elements.
 */
import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { Component, Input, NO_ERRORS_SCHEMA } from '@angular/core';
import { CommonModule } from '@angular/common';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { BaseEntity, EntityInfo } from '@memberjunction/core';
import { MJAIAgentRunEntityExtended } from '@memberjunction/ai-core-plus';
import { NavigationService, SharedService } from '@memberjunction/ng-shared';
import { ApplicationManager } from '@memberjunction/ng-base-application';
import { AIAgentRunCostService } from './ai-agent-run-cost.service';
import { MJAIAgentRunFormComponentExtended } from './ai-agent-run.component';

@Component({ standalone: true, selector: 'mj-form-panel-slot', template: '' })
class FormPanelSlotStub {
    @Input() Entity = '';
    @Input() Slot = '';
    @Input() Record: BaseEntity | null = null;
    @Input() FormComponent: object | null = null;
    @Input() FormContext: object | null = null;
}

const AGENT_RUN_ENTITY = new EntityInfo({
    ID: 'agent-run-entity',
    Name: 'MJ: AI Agent Runs',
    Fields: ['ID', 'AgentID', 'Status'].map((Name) => ({
        Name,
        Type: Name === 'Status' ? 'nvarchar' : 'uniqueidentifier',
        IsPrimaryKey: Name === 'ID',
        AllowUpdateAPI: Name !== 'ID',
        AllowsNull: Name !== 'ID',
    })),
});

describe('MJAIAgentRunFormComponentExtended — panel slots (D5-67)', () => {
    beforeEach(() => {
        // The form's own bootstrap loads the run tree and the agent from a live provider; the slot does not need it.
        vi.spyOn(MJAIAgentRunFormComponentExtended.prototype, 'ngOnInit').mockResolvedValue(undefined);
        TestBed.configureTestingModule({
            declarations: [MJAIAgentRunFormComponentExtended],
            imports: [CommonModule, FormPanelSlotStub],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                { provide: NavigationService, useValue: {} },
                { provide: SharedService, useValue: {} },
                { provide: ApplicationManager, useValue: {} },
                { provide: AIAgentRunCostService, useValue: {} },
            ],
        });
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('hosts an after-fields panel slot bound to the run, on the default (custom) form', () => {
        const record = new MJAIAgentRunEntityExtended(AGENT_RUN_ENTITY);
        record.LoadFromData({ ID: '746cb642-8662-4f06-b0ce-15aaa21f4b36', Status: 'Completed' });
        const fixture = TestBed.createComponent(MJAIAgentRunFormComponentExtended);
        fixture.componentInstance.record = record;
        fixture.detectChanges();

        const slots = fixture.debugElement.queryAll(By.directive(FormPanelSlotStub)).map((d) => d.componentInstance as FormPanelSlotStub);
        const afterFields = slots.find((s) => s.Slot === 'after-fields');
        expect(afterFields).toBeDefined();
        expect(afterFields?.Entity).toBe('MJ: AI Agent Runs');
        expect(afterFields?.Record).toBe(record);
        expect(afterFields?.FormComponent).toBe(fixture.componentInstance);
    });
});

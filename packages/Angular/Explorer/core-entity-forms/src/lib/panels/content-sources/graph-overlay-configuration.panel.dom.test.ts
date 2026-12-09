import { describe, it, expect, vi, afterEach } from 'vitest';
import { Component, Input } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { RunView, type RunViewParams, type RunViewResult } from '@memberjunction/core';
import type {
    MJContentSourceEntity,
    MJContentSourceEntity_IContentSourceConfiguration,
} from '@memberjunction/core-entities';
import type { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {
    MJButtonDirective,
    MJDropdownComponent,
    MJNumericInputComponent,
    MJSwitchComponent,
} from '@memberjunction/ng-ui-components';
import { query, queryAll } from '@memberjunction/ng-test-utils';
import { GraphOverlayConfigurationPanel } from './graph-overlay-configuration.panel';

@Component({ standalone: true, selector: 'mj-collapsible-panel', template: '<ng-content></ng-content>' })
class CollapsiblePanelStub {
    @Input() SectionKey = '';
    @Input() SectionName = '';
    @Input() Icon = '';
    @Input() Order: number | null = null;
    @Input() Form: unknown;
    @Input() FormContext: unknown;
}

const GRAPH_A = { ID: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', Name: 'MJ Canon', Status: 'Active' };
const GRAPH_B = { ID: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', Name: 'Product Knowledge', Status: 'Active' };
const TIER_POLICY = { ID: 'dddddddd-dddd-dddd-dddd-dddddddddddd', Name: 'Board Policy', Rank: 90, Status: 'Active' };
const TIER_REF = { ID: 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee', Name: 'Reference', Rank: 20, Status: 'Active' };

const ok = (rows: Array<Record<string, unknown>>): RunViewResult => ({
    Success: true,
    Results: rows,
    RowCount: rows.length,
    TotalRowCount: rows.length,
    ExecutionTime: 1,
    ErrorMessage: '',
});

const failed = (errorMessage: string): RunViewResult => ({
    Success: false,
    Results: [],
    RowCount: 0,
    TotalRowCount: 0,
    ExecutionTime: 1,
    ErrorMessage: errorMessage,
});

interface FakeRecord {
    ID: string;
    Name: string;
    GraphID: string | null;
    ConfigurationObject: MJContentSourceEntity_IContentSourceConfiguration | null;
}

function stubRunViews(outcome: RunViewResult[] | Error): RunViewParams[][] {
    const calls: RunViewParams[][] = [];
    vi.spyOn(RunView.prototype, 'RunViews').mockImplementation(async (params: RunViewParams[]) => {
        calls.push(params);
        if (outcome instanceof Error) throw outcome;
        return outcome;
    });
    return calls;
}

async function render(options: {
    record?: Partial<FakeRecord>;
    editMode?: boolean;
} = {}): Promise<{ fixture: ComponentFixture<GraphOverlayConfigurationPanel>; record: FakeRecord }> {
    const record: FakeRecord = {
        ID: '11111111-1111-1111-1111-111111111111',
        Name: 'Policy Handbook',
        GraphID: null,
        ConfigurationObject: null,
        ...options.record,
    };

    TestBed.configureTestingModule({
        imports: [
            CommonModule,
            FormsModule,
            CollapsiblePanelStub,
            MJButtonDirective,
            MJDropdownComponent,
            MJNumericInputComponent,
            MJSwitchComponent,
        ],
        declarations: [GraphOverlayConfigurationPanel],
    });
    const fixture = TestBed.createComponent(GraphOverlayConfigurationPanel);
    fixture.componentRef.setInput('Record', record as unknown as MJContentSourceEntity);
    fixture.componentRef.setInput('FormComponent', {
        EditMode: options.editMode ?? true,
        ProviderToUse: {},
    } as unknown as BaseFormComponent);

    fixture.detectChanges();
    await new Promise((resolve) => setTimeout(resolve, 0));
    fixture.componentRef.changeDetectorRef.markForCheck();
    fixture.detectChanges();
    return { fixture, record };
}

function assertElement<T extends Element>(
    el: Element | null | undefined,
    ctor: { new (): T; prototype: T },
    description: string,
): T {
    expect(el, `${description} must exist`).toBeInstanceOf(ctor);
    if (!(el instanceof ctor)) {
        throw new Error(`Expected ${description} to be an instance of ${ctor.name}`);
    }
    return el;
}

/** Opens an `mj-dropdown` combobox trigger by `aria-label` and clicks the matching option text in the CDK overlay. */
function selectMjDropdownOption(
    fixture: ComponentFixture<GraphOverlayConfigurationPanel>,
    root: ParentNode,
    ariaLabel: string,
    optionTextSubstring: string,
): void {
    const trigger = assertElement(
        root.querySelector(`[role="combobox"][aria-label="${ariaLabel}"]`),
        HTMLElement,
        `mj-dropdown trigger '${ariaLabel}'`,
    );
    trigger.click();
    fixture.detectChanges();

    const options = Array.from(document.querySelectorAll('.mj-dropdown-option'));
    const match = options.find((el) => el.textContent?.includes(optionTextSubstring));
    const optionEl = assertElement(match, HTMLElement, `dropdown option '${optionTextSubstring}'`);
    optionEl.click();
    fixture.detectChanges();
}

describe('GraphOverlayConfigurationPanel (DOM)', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('loads active MJ: Graphs and MJ: Graph Authority Tiers via RunViews with ResultType simple', async () => {
        const calls = stubRunViews([ok([GRAPH_A, GRAPH_B]), ok([TIER_POLICY, TIER_REF])]);
        await render();

        expect(calls).toHaveLength(1);
        expect(calls[0].map((p) => p.EntityName)).toEqual(['MJ: Graphs', 'MJ: Graph Authority Tiers']);
        expect(calls[0].every((p) => p.ResultType === 'simple')).toBe(true);
    });

    it('renders MJ UI primitives (mj-switch, mj-dropdown, mj-numeric-input, mjButton) with zero native <select> controls (Finding 147)', async () => {
        stubRunViews([ok([GRAPH_A, GRAPH_B]), ok([TIER_POLICY])]);
        const { fixture } = await render({ editMode: true, record: { GraphID: GRAPH_A.ID } });

        expect(queryAll(fixture, 'select')).toHaveLength(0);
        expect(query(fixture, 'mj-switch')).not.toBeNull();
        expect(queryAll(fixture, 'mj-dropdown').length).toBeGreaterThanOrEqual(4);
        expect(queryAll(fixture, 'mj-numeric-input')).toHaveLength(2);
    });

    it('renders off by default and toggles GraphOverlay.Enabled when mj-switch is clicked in EditMode', async () => {
        stubRunViews([ok([GRAPH_A, GRAPH_B]), ok([TIER_POLICY])]);
        const { fixture, record } = await render({ editMode: true });

        const toggle = assertElement(query(fixture, 'mj-switch button[role="switch"]'), HTMLButtonElement, 'mj-switch button');
        expect(toggle.getAttribute('aria-checked')).toBe('false');
        expect(query(fixture, '.go-status-banner')).not.toBeNull();

        toggle.click();
        fixture.detectChanges();

        expect(toggle.getAttribute('aria-checked')).toBe('true');
        expect(query(fixture, '.go-status-banner')).toBeNull();
        expect(record.ConfigurationObject?.GraphOverlay?.Enabled).toBe(true);
    });

    it('adds, reorders, overrides via mj-dropdown, and removes target graphs while keeping Record.GraphID synced', async () => {
        stubRunViews([ok([GRAPH_A, GRAPH_B]), ok([TIER_POLICY, TIER_REF])]);
        const { fixture, record } = await render({ editMode: true });

        const addButton = assertElement(query(fixture, '.go-add-bar button'), HTMLButtonElement, 'add target graph button');
        selectMjDropdownOption(fixture, fixture.nativeElement, 'Select a target graph to add', 'MJ Canon');
        addButton.click();
        fixture.detectChanges();

        expect(record.GraphID).toBe(GRAPH_A.ID);
        expect(queryAll(fixture, '.go-target-card')).toHaveLength(1);
        expect(query(fixture, '.go-target-name')?.textContent?.trim()).toBe('MJ Canon');
        expect(query(fixture, '.go-primary-badge')?.textContent).toContain('Primary');

        selectMjDropdownOption(fixture, fixture.nativeElement, 'Select a target graph to add', 'Product Knowledge');
        addButton.click();
        fixture.detectChanges();

        expect(queryAll(fixture, '.go-target-card')).toHaveLength(2);
        expect(record.GraphID).toBe(GRAPH_A.ID);

        // Move second target up to index 0
        const secondCardMoveUp = assertElement(
            queryAll(fixture, '.go-target-card')[1].querySelector('button[aria-label="Move target up"]'),
            HTMLButtonElement,
            'move second target up button',
        );
        secondCardMoveUp.click();
        fixture.detectChanges();

        expect(record.GraphID).toBe(GRAPH_B.ID);
        expect(queryAll(fixture, '.go-target-name')[0].textContent?.trim()).toBe('Product Knowledge');

        // Apply per-target overrides via mj-dropdown on primary card
        const primaryCard = queryAll(fixture, '.go-target-card')[0];
        selectMjDropdownOption(fixture, primaryCard, 'Authority tier override', 'Board Policy');
        selectMjDropdownOption(fixture, primaryCard, 'Taxonomy mode override', 'Constrained');
        selectMjDropdownOption(fixture, primaryCard, 'Grounding mode override', 'Full Canon');

        expect(record.ConfigurationObject?.GraphOverlay?.TargetGraphs?.[0]).toEqual({
            GraphID: GRAPH_B.ID,
            AuthorityTierID: TIER_POLICY.ID,
            AuthorityTier: TIER_POLICY.Name,
            ConceptTaxonomyMode: 'constrained',
            GroundingMode: 'full-canon',
        });

        // Remove new primary target; Graph A becomes primary again
        const firstCardRemove = assertElement(
            queryAll(fixture, '.go-target-card')[0].querySelector('button[aria-label="Remove target graph"]'),
            HTMLButtonElement,
            'remove primary target button',
        );
        firstCardRemove.click();
        fixture.detectChanges();

        expect(record.GraphID).toBe(GRAPH_A.ID);
        expect(queryAll(fixture, '.go-target-card')).toHaveLength(1);
    });

    it('disables editing controls when EditMode is false', async () => {
        stubRunViews([ok([GRAPH_A]), ok([TIER_POLICY])]);
        const { fixture } = await render({
            editMode: false,
            record: { GraphID: GRAPH_A.ID },
        });

        const toggle = assertElement(query(fixture, 'mj-switch button[role="switch"]'), HTMLButtonElement, 'disabled mj-switch');
        const spendInput = assertElement(query(fixture, '#go-max-cost-usd'), HTMLInputElement, 'disabled spend cap input');
        expect(toggle.disabled).toBe(true);
        expect(query(fixture, '.go-add-bar')).toBeNull();
        expect(query(fixture, '.go-target-actions')).toBeNull();
        expect(spendInput.disabled).toBe(true);
    });

    it('renders an error banner when loading lookups fails', async () => {
        stubRunViews([failed('Permission denied'), ok([TIER_POLICY])]);
        const { fixture } = await render();

        expect(query(fixture, '.go-error-banner')?.textContent).toContain('Permission denied');
    });
});

import { describe, expect, it } from 'vitest';
import type { ComponentFixture } from '@angular/core/testing';
import type { MJAIAgentEntityExtended } from '@memberjunction/ai-core-plus';
import { Capture, Query, QueryAll, RenderComponentFixture } from '@memberjunction/ng-test-utils';
import { NotetakerLiveAgentPickerComponent } from './notetaker-live-agent-picker.component';

const COS_ID = '11111111-1111-4111-8111-111111111111';
const BETTY_ID = '22222222-2222-4222-8222-222222222222';
const FALLBACK_ID = '33333333-3333-4333-8333-333333333333';
const LOGO_ID = '44444444-4444-4444-8444-444444444444';

function makeAgent(overrides: Partial<MJAIAgentEntityExtended>): MJAIAgentEntityExtended {
    return {
        ID: COS_ID,
        Name: 'Chief of Staff',
        Description: 'Executive assistant',
        Status: 'Active',
        Type: 'Loop',
        InstantiationMode: 'None',
        ParentID: null,
        IconClass: 'fa-solid fa-user-tie',
        LogoURL: null,
        ...overrides,
    } as unknown as MJAIAgentEntityExtended;
}

const AGENTS: MJAIAgentEntityExtended[] = [
    makeAgent({ ID: COS_ID, Name: 'Chief of Staff', IconClass: 'fa-solid fa-user-tie', LogoURL: null }),
    makeAgent({ ID: BETTY_ID, Name: 'Betty', IconClass: 'fa-solid fa-book-open', Description: 'Knowledge base assistant' }),
    makeAgent({ ID: FALLBACK_ID, Name: 'Mystery Agent', IconClass: null, LogoURL: null, Description: 'No icon configured' }),
    makeAgent({
        ID: LOGO_ID,
        Name: 'Branded Agent',
        IconClass: null,
        LogoURL: 'https://img.example.test/branded.png',
        Description: 'Has logo URL',
    }),
];

function renderPicker(
    selectedIds: string[] = [COS_ID],
): ComponentFixture<NotetakerLiveAgentPickerComponent> {
    const f = RenderComponentFixture(NotetakerLiveAgentPickerComponent, {
        inputs: {
            Agents: AGENTS,
            SelectedAgentIds: selectedIds,
            DefaultAgentId: COS_ID,
            AutoJoin: false,
            Disabled: false,
        },
    });
    f.detectChanges();
    return f;
}

describe('NotetakerLiveAgentPickerComponent (DOM)', () => {
    it('renders collapsed by default with only selected chips and "+ Add agent", hiding the searchable agent list', () => {
        const f = renderPicker([COS_ID]);

        // Compact header & inline Auto-join toggle visible
        expect(Query(f, '.live-agent-picker__title')?.textContent?.trim()).toBe('Live Call Agent (Silent Cards)');
        expect(Query(f, '.live-agent-picker__toggle')?.textContent?.trim()).toContain('Auto-join on record');

        // Selected chip + Lead badge + "+ Add agent" button visible
        const chips = QueryAll(f, '.live-agent-picker__chip');
        expect(chips).toHaveLength(1);
        expect(chips[0].textContent).toContain('Chief of Staff');
        expect(chips[0].querySelector('.live-agent-picker__role-badge')?.textContent?.trim()).toBe('Lead');
        expect(chips[0].querySelector('.live-agent-picker__chip-remove')).toBeNull();

        const addBtn = Query(f, '.live-agent-picker__add-btn') as HTMLButtonElement | null;
        expect(addBtn).not.toBeNull();
        expect(addBtn?.textContent?.trim()).toContain('Add agent');

        // Agent list & search input are hidden until expanded
        expect(Query(f, '.live-agent-picker__list')).toBeNull();
        expect(Query(f, '.live-agent-picker__search-input')).toBeNull();
    });

    it('expands on "+ Add agent", filters & toggles multiple agents, and closes cleanly on Done and Escape', () => {
        const f = renderPicker([COS_ID]);
        const emitted = Capture(f.componentInstance.SelectedAgentIdsChange);
        f.componentInstance.SelectedAgentIdsChange.subscribe((next) => {
            f.componentRef.setInput('SelectedAgentIds', next);
            f.detectChanges();
        });

        // Open drawer
        (Query(f, '.live-agent-picker__add-btn') as HTMLButtonElement).click();
        f.detectChanges();

        expect(Query(f, '.live-agent-picker__search-input')).not.toBeNull();
        expect(Query(f, '.live-agent-picker__list')).not.toBeNull();
        expect(Query(f, '.live-agent-picker__done-btn')?.textContent?.trim()).toBe('Done');

        // Select Betty as colleague
        const bettyOption = QueryAll(f, '.live-agent-picker__option').find((el) =>
            el.textContent?.includes('Betty'),
        ) as HTMLButtonElement;
        expect(bettyOption).toBeDefined();
        bettyOption.click();
        f.detectChanges();

        expect(emitted[0]).toEqual([COS_ID, BETTY_ID]);
        expect(QueryAll(f, '.live-agent-picker__chip')).toHaveLength(2);

        // Close on Done
        (Query(f, '.live-agent-picker__done-btn') as HTMLButtonElement).click();
        f.detectChanges();
        expect(Query(f, '.live-agent-picker__list')).toBeNull();

        // Re-open and close on Escape
        (Query(f, '.live-agent-picker__add-btn') as HTMLButtonElement).click();
        f.detectChanges();
        expect(Query(f, '.live-agent-picker__list')).not.toBeNull();

        f.debugElement.nativeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        f.detectChanges();
        expect(Query(f, '.live-agent-picker__list')).toBeNull();
    });

    it('promotes a colleague chip to lead on click and removes colleagues via the x button', () => {
        const f = renderPicker([COS_ID, BETTY_ID]);
        const emitted = Capture(f.componentInstance.SelectedAgentIdsChange);
        f.componentInstance.SelectedAgentIdsChange.subscribe((next) => {
            f.componentRef.setInput('SelectedAgentIds', next);
            f.detectChanges();
        });

        // Clicking the colleague chip promotes Betty to lead
        const promoteBtn = Query(f, '.live-agent-picker__chip-promote') as HTMLButtonElement;
        expect(promoteBtn.textContent).toContain('Betty');
        promoteBtn.click();
        f.detectChanges();

        expect(emitted[0]).toEqual([BETTY_ID, COS_ID]);
        const chipsAfterPromote = QueryAll(f, '.live-agent-picker__chip');
        expect(chipsAfterPromote[0].textContent).toContain('Betty');
        expect(chipsAfterPromote[0].querySelector('.live-agent-picker__role-badge')?.textContent?.trim()).toBe('Lead');

        // Clicking x on Chief of Staff removes it cleanly and hides x on the last remaining chip
        const removeButtons = QueryAll(f, '.live-agent-picker__chip-remove') as HTMLButtonElement[];
        expect(removeButtons).toHaveLength(2);
        removeButtons[1].click();
        f.detectChanges();

        expect(emitted[1]).toEqual([BETTY_ID]);
        expect(QueryAll(f, '.live-agent-picker__chip')).toHaveLength(1);
        expect(Query(f, '.live-agent-picker__chip-remove')).toBeNull();
    });

    it('renders a consistent fixed-width icon slot on every chip and row with LogoURL, IconClass, and fa-robot fallback', () => {
        const f = renderPicker([FALLBACK_ID, LOGO_ID]);

        // Chips: both have .live-agent-picker__icon-slot; missing icon uses fa-robot, LogoURL renders <img>
        const chips = QueryAll(f, '.live-agent-picker__chip');
        expect(chips[0].querySelector('.live-agent-picker__icon-slot i.fa-solid.fa-robot')).not.toBeNull();
        const chipLogoImg = chips[1].querySelector('.live-agent-picker__icon-slot img.live-agent-picker__logo');
        expect(chipLogoImg?.getAttribute('src')).toBe('https://img.example.test/branded.png');

        // Broken logo falls back to fa-robot inside the same slot
        chipLogoImg?.dispatchEvent(new Event('error'));
        f.detectChanges();
        expect(chips[1].querySelector('.live-agent-picker__icon-slot img')).toBeNull();
        expect(chips[1].querySelector('.live-agent-picker__icon-slot i.fa-solid.fa-robot')).not.toBeNull();

        // Expand list and verify EVERY row has an .live-agent-picker__icon-slot
        (Query(f, '.live-agent-picker__add-btn') as HTMLButtonElement).click();
        f.detectChanges();

        const options = QueryAll(f, '.live-agent-picker__option');
        expect(options).toHaveLength(AGENTS.length);
        for (const opt of options) {
            expect(opt.querySelector('.live-agent-picker__icon-slot')).not.toBeNull();
        }

        const bettyRow = options.find((el) => el.textContent?.includes('Betty'))!;
        expect(bettyRow.querySelector('.live-agent-picker__icon-slot i.fa-solid.fa-book-open')).not.toBeNull();

        const mysteryRow = options.find((el) => el.textContent?.includes('Mystery Agent'))!;
        expect(mysteryRow.querySelector('.live-agent-picker__icon-slot i.fa-solid.fa-robot')).not.toBeNull();
    });
});

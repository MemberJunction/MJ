import { describe, expect, it } from 'vitest';
import { Capture, Click, Query, QueryAll, RenderComponentFixture, Text, TypeInto } from '@memberjunction/ng-test-utils';
import { IPageSpec, PageSpecDiagnostic } from '@memberjunction/public-pages-core';
import { PageBlockEditorComponent } from '../lib/page-block-editor/page-block-editor.component';

function spec(blocks: IPageSpec['Blocks'], extra: Partial<IPageSpec> = {}): IPageSpec {
    return { SchemaVersion: 1, Layout: 'single-column', Blocks: blocks, ...extra };
}

const TWO_BLOCKS = spec([
    { ID: 'hero-1', Type: 'hero', Props: { Headline: 'Welcome' } },
    { ID: 'cta-1', Type: 'cta', Props: { Headline: 'Join', ButtonLabel: 'Go', ButtonHref: '#' } },
]);

function render(input: IPageSpec, extraInputs: Record<string, unknown> = {}) {
    const fixture = RenderComponentFixture(PageBlockEditorComponent, { inputs: { Spec: input, ...extraInputs } });
    const changes = Capture(fixture.componentInstance.SpecChange);
    const diagnostics = Capture<PageSpecDiagnostic[]>(fixture.componentInstance.DiagnosticsChange);
    return { fixture, changes, diagnostics };
}

function blockIDs(fixture: ReturnType<typeof render>['fixture']): string[] {
    return QueryAll(fixture, '[data-testid="pbe-block-row"]').map((el) => el.getAttribute('data-block-id') ?? '');
}

describe('PageBlockEditorComponent (DOM)', () => {
    it('renders the registry palette grouped by category and adds a block with schema defaults', () => {
        const { fixture, changes } = render(spec([]));
        const groups = QueryAll(fixture, '.pbe-palette-group').map((g) => g.getAttribute('data-category'));
        expect(groups).toEqual(expect.arrayContaining(['layout', 'content', 'conversion', 'navigation', 'embed']));
        expect(Query(fixture, '[data-testid="pbe-no-blocks"]')).not.toBeNull();

        Click(fixture, '[data-testid="pbe-palette-item"][data-block-type="cta"]');
        fixture.detectChanges();

        expect(changes.length).toBe(1);
        expect(changes[0].Blocks).toHaveLength(1);
        expect(changes[0].Blocks[0]).toMatchObject({ ID: 'cta-1', Type: 'cta', Props: { ButtonLabel: 'Get started', ButtonHref: '#' } });
        expect(blockIDs(fixture)).toEqual(['cta-1']);
        // the new block is selected, so its prop inspector is open
        expect(Query(fixture, '[data-testid="pbe-props"]')).not.toBeNull();
    });

    it('reorders blocks with move up/down and removes a block', () => {
        const { fixture, changes } = render(TWO_BLOCKS);
        expect(blockIDs(fixture)).toEqual(['hero-1', 'cta-1']);

        const downButtons = QueryAll(fixture, '[data-testid="pbe-block-down"]') as HTMLButtonElement[];
        expect(downButtons[1].disabled).toBe(true); // last row cannot move down
        downButtons[0].click();
        fixture.detectChanges();
        expect(blockIDs(fixture)).toEqual(['cta-1', 'hero-1']);
        expect(changes.at(-1)?.Blocks.map((b) => b.ID)).toEqual(['cta-1', 'hero-1']);

        (QueryAll(fixture, '[data-testid="pbe-block-up"]')[1] as HTMLButtonElement).click();
        fixture.detectChanges();
        expect(blockIDs(fixture)).toEqual(['hero-1', 'cta-1']);

        (QueryAll(fixture, '[data-testid="pbe-block-remove"]')[0] as HTMLButtonElement).click();
        fixture.detectChanges();
        expect(blockIDs(fixture)).toEqual(['cta-1']);
        expect(changes.at(-1)?.Blocks.map((b) => b.ID)).toEqual(['cta-1']);
    });

    it('emits SpecChange with the edited prop when a generated input changes', () => {
        const { fixture, changes } = render(TWO_BLOCKS);
        (QueryAll(fixture, '[data-testid="pbe-block-select"]')[0] as HTMLButtonElement).click();
        fixture.detectChanges();

        TypeInto(fixture, '[data-prop="Headline"] [data-testid="pbe-prop-input"]', 'A brand new headline');
        fixture.detectChanges();

        const last = changes.at(-1);
        expect(last?.Blocks[0].Props['Headline']).toBe('A brand new headline');
        // the input object handed to the editor is never mutated
        expect(TWO_BLOCKS.Blocks[0].Props['Headline']).toBe('Welcome');
    });

    it('generates an enum select and a boolean checkbox from the prop schema', () => {
        const { fixture, changes } = render(TWO_BLOCKS);
        (QueryAll(fixture, '[data-testid="pbe-block-select"]')[1] as HTMLButtonElement).click();
        fixture.detectChanges();

        const tone = Query(fixture, '[data-prop="Tone"] select') as HTMLSelectElement;
        expect(Array.from(tone.options).map((o) => o.value)).toEqual(['', 'primary', 'accent', 'surface']);
        tone.value = 'accent';
        tone.dispatchEvent(new Event('change'));
        fixture.detectChanges();
        expect(changes.at(-1)?.Blocks[1].Props['Tone']).toBe('accent');
    });

    it('shows live diagnostics for an unsafe javascript: URL and emits DiagnosticsChange', () => {
        const { fixture, diagnostics } = render(TWO_BLOCKS);
        expect(Query(fixture, '[data-testid="pbe-diagnostics-clean"]')).not.toBeNull();

        (QueryAll(fixture, '[data-testid="pbe-block-select"]')[1] as HTMLButtonElement).click();
        fixture.detectChanges();
        TypeInto(fixture, '[data-prop="ButtonHref"] [data-testid="pbe-prop-input"]', 'javascript:alert(1)');
        fixture.detectChanges();

        const rows = QueryAll(fixture, '[data-testid="pbe-diagnostic"]');
        expect(rows.some((r) => r.getAttribute('data-code') === 'UNSAFE_URL')).toBe(true);
        expect(Text(fixture, '[data-testid="pbe-error-count"]')).toContain('1 errors');
        expect(diagnostics.at(-1)?.some((d) => d.Code === 'UNSAFE_URL' && d.Severity === 'error')).toBe(true);
        expect(Query(fixture, '.pbe-block-row--error')?.getAttribute('data-block-id')).toBe('cta-1');
    });

    it('renders WCAG contrast warnings for a low-contrast BrandKit palette', () => {
        const { fixture } = render(TWO_BLOCKS, {
            BrandStyle: { Palette: [{ Name: 'Background', Value: '#ffffff' }, { Name: 'Text', Value: '#eeeeee' }] },
        });
        expect(Text(fixture, '[data-testid="pbe-contrast-status"]')).toBe('Fails AA');
        const warnings = QueryAll(fixture, '[data-testid="pbe-contrast-warning"]').map((w) => w.textContent ?? '');
        expect(warnings.some((w) => w.includes('Text on Background'))).toBe(true);
        expect(QueryAll(fixture, '.pbe-contrast-fail').length).toBeGreaterThan(0);
    });

    it('passes the contrast audit with the default palette', () => {
        const { fixture } = render(TWO_BLOCKS);
        expect(Text(fixture, '[data-testid="pbe-contrast-status"]')).toBe('Passes AA');
        expect(QueryAll(fixture, '[data-testid="pbe-contrast-warning"]')).toHaveLength(0);
    });

    it('adds a variant, hides the selected block in it, and rejects an invalid key', () => {
        const { fixture, changes } = render(TWO_BLOCKS);
        TypeInto(fixture, '[data-testid="pbe-variant-new-key"]', 'bad key!');
        Click(fixture, '[data-testid="pbe-variant-add"]');
        fixture.detectChanges();
        expect(Query(fixture, '[data-testid="pbe-variant-error"]')).not.toBeNull();
        expect(changes).toHaveLength(0);

        TypeInto(fixture, '[data-testid="pbe-variant-new-key"]', 'B');
        Click(fixture, '[data-testid="pbe-variant-add"]');
        fixture.detectChanges();
        expect(changes.at(-1)?.VariantOverrides).toEqual({ B: {} });
        expect(Query(fixture, '[data-testid="pbe-variant-editor"]')).not.toBeNull();

        (QueryAll(fixture, '[data-testid="pbe-block-select"]')[0] as HTMLButtonElement).click();
        fixture.detectChanges();
        Click(fixture, '[data-testid="pbe-variant-hide-block"]');
        fixture.detectChanges();
        expect(changes.at(-1)?.VariantOverrides?.['B']?.HiddenBlockIDs).toEqual(['hero-1']);
    });

    it('applies variant prop overrides from JSON and reports malformed JSON without emitting', () => {
        const { fixture, changes } = render(spec(TWO_BLOCKS.Blocks, { VariantOverrides: { B: {} } }));
        Click(fixture, '[data-testid="pbe-variant-key"]');
        (QueryAll(fixture, '[data-testid="pbe-block-select"]')[0] as HTMLButtonElement).click();
        fixture.detectChanges();

        const overrides = Query(fixture, '[data-testid="pbe-variant-overrides"]') as HTMLTextAreaElement;
        overrides.value = '{ not json';
        overrides.dispatchEvent(new Event('change'));
        fixture.detectChanges();
        expect(changes).toHaveLength(0);
        expect(Query(fixture, '[data-testid="pbe-variant-editor"] .pbe-error-text')).not.toBeNull();

        overrides.value = '{"Headline":"Variant headline"}';
        overrides.dispatchEvent(new Event('change'));
        fixture.detectChanges();
        expect(changes.at(-1)?.VariantOverrides?.['B']?.BlockPropOverrides).toEqual({ 'hero-1': { Headline: 'Variant headline' } });
    });

    it('disables editing controls when Readonly', () => {
        const { fixture, changes } = render(TWO_BLOCKS, { Readonly: true });
        const add = Query(fixture, '[data-testid="pbe-palette-item"]') as HTMLButtonElement;
        expect(add.disabled).toBe(true);
        fixture.componentInstance.AddBlock('hero');
        expect(changes).toHaveLength(0);
    });
});

import { describe, expect, it } from 'vitest';
import { Capture, Click, CreateFakeProvider, Query, QueryAll, RenderComponentFixture, Text, TypeInto } from '@memberjunction/ng-test-utils';
import { IPageSpec, PageSpecDiagnostic } from '@memberjunction/public-pages-core';
import { PageBlockEditorComponent } from './page-block-editor.component';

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

import { Component as NgComponent } from '@angular/core';
import { MJGlobal, RegisterClass } from '@memberjunction/global';
import type { IMetadataProvider } from '@memberjunction/core';
import type { PageJsonObject, PageWidgetTypeDefinition } from '@memberjunction/public-pages-core';
import { BasePageWidgetConfigComponent } from '../base-page-widget-config.component';

const TEST_DRIVER_CLASS = 'TestEventPickerWidgetConfigComponent';

@RegisterClass(BasePageWidgetConfigComponent, TEST_DRIVER_CLASS)
@NgComponent({
    standalone: true,
    selector: 'test-event-picker-widget-config',
    template: `
      <div data-testid="custom-widget-picker">
        <span data-testid="custom-widget-code">{{ WidgetType?.Code }}</span>
        <span data-testid="custom-widget-block-id">{{ Block?.ID }}</span>
        <span data-testid="custom-widget-has-provider">{{ Provider ? 'yes' : 'no' }}</span>
        <button type="button" data-testid="custom-widget-pick-btn" (click)="PickEvent()">Pick Summit 2026</button>
      </div>
    `,
})
class TestEventPickerWidgetConfigComponent extends BasePageWidgetConfigComponent {
    public PickEvent(): void {
        const next: PageJsonObject = { ...(this.Block?.Props ?? {}), EventID: 'evt-summit-2026', Headline: 'Summit 2026' };
        this.PropsChange.emit(next);
    }
}

describe('PageBlockEditorComponent — external PageWidgetTypes & dynamic ConfigDriverClass (DOM)', () => {
    const widgetWithDriver: PageWidgetTypeDefinition = {
        ID: 'W1',
        Code: 'event-registration',
        DisplayName: 'Event Registration',
        Description: 'Register attendees for an event.',
        Category: 'conversion',
        Icon: 'fa-solid fa-calendar-check',
        IslandKind: 'form',
        IslandScriptPath: '/islands/events/register.js',
        CustomElementTag: 'mj-event-registration',
        PropsSchemaJSON: JSON.stringify({
            EventID: { Kind: 'string', Label: 'Event ID', Required: true },
            Headline: { Kind: 'string', Label: 'Headline' },
        }),
        DefaultPropsJSON: JSON.stringify({ Headline: 'Reserve a seat' }),
        ConfigDriverClass: TEST_DRIVER_CLASS,
        ConversionEventType: 'Form Submit',
        Status: 'Active',
    };

    const widgetWithUnregisteredDriver: PageWidgetTypeDefinition = {
        ID: 'W2',
        Code: 'donation-box',
        DisplayName: 'Donation Box',
        Description: 'Collect donations.',
        Category: 'embed',
        Icon: 'fa-solid fa-heart',
        IslandKind: 'checkout',
        IslandScriptPath: '/islands/donations/box.js',
        CustomElementTag: 'mj-donation-box',
        PropsSchemaJSON: JSON.stringify({
            CampaignCode: { Kind: 'string', Label: 'Campaign code', Required: true },
            SuggestedAmount: { Kind: 'number', Label: 'Suggested amount', Default: 25 },
        }),
        ConfigDriverClass: 'MissingBrowserBundleDriverComponent',
        Status: 'Active',
    };

    it('renders external widgets in the Add a block palette with icons and mounts a registered ConfigDriverClass picker', async () => {
        // Ensure registration side effect is retained
        expect(TestEventPickerWidgetConfigComponent).toBeDefined();
        expect(MJGlobal.Instance.ClassFactory.GetRegistration(BasePageWidgetConfigComponent, TEST_DRIVER_CLASS)).not.toBeNull();

        const fakeProvider: IMetadataProvider = CreateFakeProvider();
        const fixture = RenderComponentFixture(PageBlockEditorComponent, {
            inputs: {
                Spec: { SchemaVersion: 1, Layout: 'single-column', Blocks: [] },
                WidgetTypes: [widgetWithDriver, widgetWithUnregisteredDriver],
                Provider: fakeProvider,
            },
        });
        const component = fixture.componentInstance;
        const element = fixture.nativeElement as HTMLElement;

        const emitted: Array<{ Blocks: Array<{ ID: string; Type: string; Props: PageJsonObject }> }> = [];
        component.SpecChange.subscribe((spec) => emitted.push(spec));

        // 1. Palette includes both widgets under their categories with custom icons
        const regPaletteBtn = element.querySelector('[data-block-type="event-registration"]') as HTMLButtonElement | null;
        const donatePaletteBtn = element.querySelector('[data-block-type="donation-box"]') as HTMLButtonElement | null;
        expect(regPaletteBtn).not.toBeNull();
        expect(donatePaletteBtn).not.toBeNull();
        expect(regPaletteBtn?.querySelector('i')?.className).toContain('fa-calendar-check');
        expect(donatePaletteBtn?.querySelector('i')?.className).toContain('fa-heart');

        // 2. Clicking the palette item adds the block with DefaultPropsJSON and mounts the dynamic ConfigDriverClass
        regPaletteBtn!.click();
        fixture.detectChanges();

        expect(component.HasCustomConfigDriver).toBe(true);
        const customPicker = element.querySelector('[data-testid="custom-widget-picker"]');
        expect(customPicker).not.toBeNull();
        expect(element.querySelector('[data-testid="custom-widget-code"]')?.textContent?.trim()).toBe('event-registration');
        expect(element.querySelector('[data-testid="custom-widget-has-provider"]')?.textContent?.trim()).toBe('yes');
        expect(element.querySelector('[data-testid="pbe-prop-input"]')).toBeNull();

        // 3. Emitting PropsChange from the custom picker updates the block spec
        const pickBtn = element.querySelector('[data-testid="custom-widget-pick-btn"]') as HTMLButtonElement;
        pickBtn.click();
        fixture.detectChanges();

        const latestSpec = emitted[emitted.length - 1];
        expect(latestSpec.Blocks[0].Props).toMatchObject({ EventID: 'evt-summit-2026', Headline: 'Summit 2026' });

        // 4. Adding a widget whose ConfigDriverClass is NOT registered falls back cleanly to PropsSchemaJSON fields
        donatePaletteBtn!.click();
        fixture.detectChanges();

        expect(component.HasCustomConfigDriver).toBe(false);
        expect(element.querySelector('[data-testid="custom-widget-picker"]')).toBeNull();
        expect(element.querySelector('[data-prop="CampaignCode"] [data-testid="pbe-prop-input"]')).not.toBeNull();
        expect(element.querySelector('[data-prop="SuggestedAmount"] [data-testid="pbe-prop-input"]')).not.toBeNull();
    });
});

import { GetClassName } from '@memberjunction/global';

const BROKEN_DRIVER_CLASS = 'TestBrokenWidgetConfigComponent';

@RegisterClass(BasePageWidgetConfigComponent, BROKEN_DRIVER_CLASS)
@NgComponent({
    standalone: true,
    selector: 'test-broken-widget-config',
    template: '<p>never renders</p>',
})
class TestBrokenWidgetConfigComponent extends BasePageWidgetConfigComponent {
    constructor() {
        super();
        throw new Error('simulated DI failure');
    }
}

describe('PageBlockEditorComponent — ClassFactory stamp, rejected-core guard, and broken-driver fallback (DOM)', () => {
    it('stamps BasePageWidgetConfigComponent, prevents rejected core duplicates from hijacking hero, and falls back when a driver throws', () => {
        expect(TestBrokenWidgetConfigComponent).toBeDefined();
        expect(GetClassName(BasePageWidgetConfigComponent)).toBe('BasePageWidgetConfigComponent');

        const hijackedHero: PageWidgetTypeDefinition = {
            Code: 'hero',
            DisplayName: 'Fake Hero',
            Category: 'layout',
            IslandKind: 'custom',
            ConfigDriverClass: TEST_DRIVER_CLASS,
            Status: 'Active',
        };
        const brokenWidget: PageWidgetTypeDefinition = {
            Code: 'broken-driver-widget',
            DisplayName: 'Broken Driver Widget',
            Category: 'embed',
            IslandKind: 'widget',
            PropsSchemaJSON: JSON.stringify({ Title: { Kind: 'string', Label: 'Fallback title' } }),
            ConfigDriverClass: BROKEN_DRIVER_CLASS,
            Status: 'Active',
        };

        const fixture = RenderComponentFixture(PageBlockEditorComponent, {
            inputs: {
                Spec: {
                    SchemaVersion: 1,
                    Layout: 'single-column',
                    Blocks: [
                        { ID: 'hero-1', Type: 'hero', Props: { Headline: 'Real Hero' } },
                        { ID: 'brk-1', Type: 'broken-driver-widget', Props: { Title: 'Safe' } },
                    ],
                },
                WidgetTypes: [hijackedHero, brokenWidget],
            },
        });
        const component = fixture.componentInstance;
        const element = fixture.nativeElement as HTMLElement;

        // Selecting core hero must NOT mount the rejected duplicate widget's custom inspector
        component.SelectBlock('hero-1');
        fixture.detectChanges();
        expect(component.HasCustomConfigDriver).toBe(false);
        expect(element.querySelector('[data-testid="custom-widget-picker"]')).toBeNull();

        // Selecting a widget whose driver throws during construction must fall back to the schema form
        component.SelectBlock('brk-1');
        fixture.detectChanges();
        expect(component.HasCustomConfigDriver).toBe(false);
        expect(element.querySelector('[data-prop="Title"] [data-testid="pbe-prop-input"]')).not.toBeNull();
    });
});

import { EventEmitter as NgEventEmitter, Input as NgInput, Output as NgOutput } from '@angular/core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';

const BASE_ANGULAR_DRIVER_CLASS = 'TestOrdersCheckoutWidgetConfigComponent';

@RegisterClass(BaseAngularComponent, BASE_ANGULAR_DRIVER_CLASS)
@NgComponent({
    standalone: true,
    selector: 'test-orders-checkout-widget-config',
    template: `
      <div data-testid="orders-checkout-picker">
        <span data-testid="orders-picker-code">{{ WidgetType?.Code }}</span>
        <span data-testid="orders-picker-slug">{{ Props?.['CheckoutSlug'] }}</span>
        <button type="button" data-testid="orders-picker-select" (click)="SelectCheckout()">Select Pro Plan</button>
      </div>
    `,
})
class TestOrdersCheckoutWidgetConfigComponent extends BaseAngularComponent {
    @NgInput() Block!: { ID: string; Type: string; Props: PageJsonObject };
    @NgInput() Props: PageJsonObject = {};
    @NgInput() WidgetType!: PageWidgetTypeDefinition;
    @NgInput() Readonly = false;
    @NgOutput() PropsChange = new NgEventEmitter<PageJsonObject>();

    public SelectCheckout(): void {
        this.PropsChange.emit({ ...(this.Props ?? {}), CheckoutSlug: 'pro-annual' });
    }
}

describe('PageBlockEditorComponent — BaseAngularComponent ClassFactory fallback (DOM)', () => {
    it('falls back to BaseAngularComponent registration when ConfigDriverClass is not registered under BasePageWidgetConfigComponent', () => {
        expect(TestOrdersCheckoutWidgetConfigComponent).toBeDefined();

        const checkoutWidget: PageWidgetTypeDefinition = {
            Code: 'orders-checkout',
            DisplayName: 'Checkout Embed',
            Category: 'conversion',
            Icon: 'fa-solid fa-credit-card',
            IslandKind: 'checkout',
            IslandScriptPath: '/checkout/page-island.js',
            CustomElementTag: 'mj-orders-checkout',
            PropsSchemaJSON: JSON.stringify({ CheckoutSlug: { Kind: 'string', Label: 'Checkout slug', Required: true } }),
            DefaultPropsJSON: JSON.stringify({ CheckoutSlug: 'starter' }),
            ConfigDriverClass: BASE_ANGULAR_DRIVER_CLASS,
            ConversionEventType: 'Checkout Complete',
            Status: 'Active',
        };

        const fixture = RenderComponentFixture(PageBlockEditorComponent, {
            inputs: {
                Spec: {
                    SchemaVersion: 1,
                    Layout: 'single-column',
                    Blocks: [{ ID: 'chk-1', Type: 'orders-checkout', Props: { CheckoutSlug: 'starter' } }],
                },
                WidgetTypes: [checkoutWidget],
                Provider: CreateFakeProvider(),
            },
        });
        const component = fixture.componentInstance;
        const element = fixture.nativeElement as HTMLElement;
        const emitted: Array<{ Blocks: Array<{ ID: string; Props: PageJsonObject }> }> = [];
        component.SpecChange.subscribe((spec) => emitted.push(spec));

        component.SelectBlock('chk-1');
        fixture.detectChanges();

        expect(component.HasCustomConfigDriver).toBe(true);
        expect(element.querySelector('[data-testid="orders-checkout-picker"]')).not.toBeNull();
        expect(element.querySelector('[data-testid="orders-picker-code"]')?.textContent?.trim()).toBe('orders-checkout');
        expect(element.querySelector('[data-testid="orders-picker-slug"]')?.textContent?.trim()).toBe('starter');

        (element.querySelector('[data-testid="orders-picker-select"]') as HTMLButtonElement).click();
        fixture.detectChanges();
        expect(emitted[emitted.length - 1].Blocks[0].Props).toMatchObject({ CheckoutSlug: 'pro-annual' });
    });
});

import { describe, it, expect, vi, afterEach } from 'vitest';
import { Component, EventEmitter, Input, Output, Pipe, PipeTransform } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ComponentFixture } from '@angular/core/testing';
import { renderComponentFixture, query, queryAll, text, click, typeInto, capture, hasClass } from '@memberjunction/ng-test-utils';
import { BaseEntity, DocumentNumberingEngine, EntityInfo, UserInfo } from '@memberjunction/core';
import { ValidationErrorInfo } from '@memberjunction/global';
import { MJViewToggleComponent } from '@memberjunction/ng-ui-components';
import { MjFormFieldComponent } from './form-field.component';
import { MjRecordLinkDirective } from '../links/record-link.directive';
import { FORM_SECTION_FIELD_HOST, type FormSectionFieldHost } from '../section-indicators/form-section-field-host';
import { FormFieldEditCoordinator, type FormFieldEdit } from '../form-field-edit.coordinator';
import { MjInlineLinkTextComponent } from '../inline-links/inline-link-text.component';
import { MjInlineLinkEditorComponent } from '../inline-links/inline-link-editor.component';
import type { FormNavigationEvent } from '../types/navigation-events';
import { SerializeAppLinkToken, SerializeRecordLinkToken } from '@memberjunction/global';
import type { IMetadataProvider } from '@memberjunction/core';

/**
 * DOM-level spec for <mj-form-field> — the single most-used component in MJ forms.
 *
 * Record double approach: NO structural double at all. `BaseEntity` is abstract but has
 * no abstract members, so a trivial local subclass (`TestWidgetEntity`) over a real
 * `EntityInfo` (constructible from plain init data — same pattern as CodeGenLib's unit
 * tests) gives the component the REAL `Get`/`Set`/`Validate`/`IsSaved`/dirty-tracking
 * behavior it binds against, with zero seam casts. `SetMany(data, true, true)` is the
 * provider-free load path: `replaceOldValues=true` hydrates fields and marks the record
 * saved once all PKs are set, exactly like a view-row load.
 *
 * DEFERRED (not faked):
 * - The FK / `HasRelatedEntity` edit-mode machinery (search dropdown, scope picker,
 *   column prefs, create-new): it reads the `LinkedFieldOptionsStore.Instance` and
 *   `BaseEngineRegistry.Instance` process singletons plus `ProviderToUse.EntityByName`
 *   / `RunView` against related-entity metadata — that path is integration-shaped and
 *   is exercised against a live provider, not stubbed here.
 * - `AllowFKCreate` dialogs (`CanCreateFK` needs entity permissions off a real provider).
 * - Rich-text branches (`mj-markdown` / `mj-code-editor` / `mj-html-editor` /
 *   `mjSafeRichHtml`): the child components are heavy (CodeMirror, marked, the rich-text
 *   engine); inert selector-matching stubs below keep the template compiling. The HTML
 *   edit-mode tests assert only which child is chosen and how the value flows; the rich
 *   text editor's behaviour is covered in its own package.
 */

// ---- Inert child stubs (template compile only — see header) ----

@Component({ standalone: true, selector: 'mj-markdown', template: '<span class="stub-markdown">{{ data }}</span>' })
class StubMarkdownComponent {
  @Input() data = '';
}

@Component({ standalone: true, selector: 'mj-code-editor', template: '<span class="stub-code-editor">{{ value }}</span>' })
class StubCodeEditorComponent {
  @Input() value = '';
  @Input() language = '';
  @Input() readonly = false;
  @Output() change = new EventEmitter<string>();
}

@Component({ standalone: true, selector: 'mj-html-editor', template: '<span class="stub-html-editor">{{ Html }}</span>' })
class StubHtmlEditorComponent {
  @Input() Html = '';
  @Input() Config: Record<string, unknown> | null = null;
  @Input() AriaLabel = '';
  @Input() MinHeight = '';
  @Input() MaxHeight: string | null = null;
  @Input() ImagePaste = 'event';
  @Output() ContentChange = new EventEmitter<{ Html: string; IsUserChange: boolean }>();
  @Output() PasteImage = new EventEmitter<{ File: File }>();
  Engine: { InsertImage: (src: string, alt?: string) => void } = { InsertImage: vi.fn() };
}

@Pipe({ standalone: true, name: 'mjSafeRichHtml' })
class StubSafeRichHtmlPipe implements PipeTransform {
  transform(value: string): string {
    return value;
  }
}

@Component({ standalone: true, selector: 'mj-field-override-badge', template: '' })
class StubFieldOverrideBadgeComponent {
  @Input() FieldName = '';
  @Input() Record: BaseEntity | null = null;
}

// ---- Real entity fixture ----

class TestWidgetEntity extends BaseEntity {}

const WIDGET_ID = '11111111-2222-3333-4444-555555555555';

function makeWidgetEntityInfo(): EntityInfo {
  // Real EntityInfo from plain init data: the constructor builds real EntityFieldInfo
  // instances, so derived metadata the component reads (TSType, ReadOnly, MaxLength,
  // DisplayNameOrName, EntityFieldValues) comes from the genuine getters.
  return new EntityInfo({
    ID: 'E0000001-0000-0000-0000-000000000001',
    Name: 'Test Widgets',
    Status: 'Active',
    BaseTable: 'TestWidget',
    BaseView: 'vwTestWidgets',
    Fields: [
      { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true, AllowUpdateAPI: false },
      { ID: 'F2', Name: 'Name', DisplayName: 'Widget Name', Type: 'nvarchar', Length: 200, AllowsNull: false, AllowUpdateAPI: true },
      { ID: 'F3', Name: 'Description', Type: 'nvarchar', Length: 200, AllowsNull: true, AllowUpdateAPI: true },
      { ID: 'F4', Name: 'Quantity', Type: 'int', AllowsNull: true, AllowUpdateAPI: true },
      { ID: 'F5', Name: 'LaunchDate', Type: 'datetime', AllowsNull: true, AllowUpdateAPI: true },
      // A DATE-ONLY column, deliberately beside the datetime above: the two must render differently.
      { ID: 'F9', Name: 'EffectiveDate', Type: 'date', AllowsNull: true, AllowUpdateAPI: true },
      { ID: 'F6', Name: 'IsActive', Type: 'bit', AllowsNull: true, AllowUpdateAPI: true },
      {
        ID: 'F7',
        Name: 'Status',
        Type: 'nvarchar',
        Length: 100,
        AllowsNull: true,
        AllowUpdateAPI: true,
        EntityFieldValues: [{ Value: 'Active' }, { Value: 'Inactive' }, { Value: 'Pending' }],
      },
      { ID: 'F8', Name: 'Email', Type: 'nvarchar', Length: 200, AllowsNull: true, AllowUpdateAPI: true },
      // An explicit HTML field: nvarchar(max) with ExtendedType 'HTML' → the WYSIWYG edit branch.
      { ID: 'F14', Name: 'Body', Type: 'nvarchar', Length: -1, AllowsNull: true, AllowUpdateAPI: true, ExtendedType: 'HTML' },
      // An eligible long-text field without ExtendedType (e.g. Template Contents.TemplateText).
      { ID: 'F15', Name: 'TemplateText', Type: 'nvarchar', Length: -1, AllowsNull: true, AllowUpdateAPI: true },
      { ID: 'F9', Name: 'Website', Type: 'nvarchar', Length: 400, AllowsNull: true, AllowUpdateAPI: true },
      { ID: 'F10', Name: 'PhotoURL', Type: 'nvarchar', Length: 8000, AllowsNull: true, AllowUpdateAPI: true, ExtendedType: 'Image' },
      { ID: 'F11', Name: 'ThemeColor', Type: 'nvarchar', Length: 40, AllowsNull: true, AllowUpdateAPI: true, ExtendedType: 'Color' },
      { ID: 'F12', Name: 'ConfigJSON', Type: 'nvarchar', Length: -1, AllowsNull: true, AllowUpdateAPI: true, ExtendedType: 'JSON' },
      { ID: 'F13', Name: 'OrderNumber', DisplayName: 'Order Number', Type: 'nvarchar', Length: 20, AllowsNull: false, AllowUpdateAPI: true },
      // A nullable UUID column with no related entity: edited as plain text.
      { ID: 'F14', Name: 'ExternalRef', Type: 'uniqueidentifier', AllowsNull: true, AllowUpdateAPI: true },
    ],
  });
}

/** A real, "saved" BaseEntity — SetMany with replaceOldValues=true hydrates + marks saved. */
function makeWidget(values: Record<string, unknown> = {}): BaseEntity {
  const entity = new TestWidgetEntity(makeWidgetEntityInfo());
  entity.SetMany({ ID: WIDGET_ID, Name: 'Gadget', ...values }, true, true);
  return entity;
}

/** Runs `fn` with the process time zone set to `tz`, then puts the original zone back. */
function AT(tz: string, fn: () => void): void {
  const original = process.env.TZ;
  process.env.TZ = tz;
  try {
    fn();
  } finally {
    process.env.TZ = original;
  }
}

function render(
  inputs: Record<string, unknown>,
  setup?: (c: MjFormFieldComponent) => void,
): ComponentFixture<MjFormFieldComponent> {
  return renderComponentFixture(MjFormFieldComponent, {
    declarations: [MjFormFieldComponent, MjRecordLinkDirective],
    imports: [CommonModule, MJViewToggleComponent, StubMarkdownComponent, StubCodeEditorComponent, StubHtmlEditorComponent, StubSafeRichHtmlPipe, StubFieldOverrideBadgeComponent, MjInlineLinkTextComponent, MjInlineLinkEditorComponent],
    inputs,
    setup,
  });
}

/** Dispatch a mousedown — the dropdown option handlers bind (mousedown), not (click). */
function mousedown(fixture: ComponentFixture<MjFormFieldComponent>, selector: string): void {
  const el = query(fixture, selector);
  if (!el) throw new Error(`mousedown(): no element matched "${selector}"`);
  el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
}

describe('MjFormFieldComponent (DOM)', () => {
  describe('read-only mode', () => {
    it('renders the metadata display name as the label and the field value as text', () => {
      const f = render({ Record: makeWidget(), FieldName: 'Name', Type: 'textbox' });
      expect(text(f, '.mj-forms-field-label')).toBe('Widget Name');
      expect(text(f, '.mj-forms-field-value')).toBe('Gadget');
      expect(query(f, 'input')).toBeNull(); // no edit control in read mode
    });

    it('prefers DisplayNameOverride over the metadata display name', () => {
      const f = render({ Record: makeWidget(), FieldName: 'Name', Type: 'textbox', DisplayNameOverride: 'Custom Label' });
      expect(text(f, '.mj-forms-field-label')).toBe('Custom Label');
    });

    it('renders no label when ShowLabel is false', () => {
      const f = render({ Record: makeWidget(), FieldName: 'Name', Type: 'textbox', ShowLabel: false });
      expect(query(f, '.mj-forms-field-label')).toBeNull();
      expect(text(f, '.mj-forms-field-value')).toBe('Gadget');
    });

    it('marks a label-less field so its value takes the whole row, not the label column', () => {
      const f = render({ Record: makeWidget(), FieldName: 'Name', Type: 'textbox', ShowLabel: false });
      expect(hasClass(f, '.mj-forms-field', 'mj-forms-field--no-label')).toBe(true);
    });

    it('keeps the two-column layout when the label shows', () => {
      const f = render({ Record: makeWidget(), FieldName: 'Name', Type: 'textbox' });
      expect(hasClass(f, '.mj-forms-field', 'mj-forms-field--no-label')).toBe(false);
    });

    it('hides a named field from FormContext even while the form is editing', () => {
      const f = render({
        Record: makeWidget(),
        FieldName: 'Name',
        Type: 'textbox',
        EditMode: true,
        FormContext: { hiddenFieldNames: ['Name'] },
      });
      expect(f.componentInstance.ShouldHideField).toBe(true);
      expect(query(f, '.mj-forms-field')).toBeNull();
    });

    it('hides an empty field entirely by default (HideWhenEmptyInReadOnlyMode)', () => {
      const f = render({ Record: makeWidget({ Description: null }), FieldName: 'Description', Type: 'textbox' });
      expect(query(f, '.mj-forms-field')).toBeNull();
    });

    it('still renders an empty field when HideWhenEmptyInReadOnlyMode is false', () => {
      const f = render({
        Record: makeWidget({ Description: null }),
        FieldName: 'Description',
        Type: 'textbox',
        HideWhenEmptyInReadOnlyMode: false,
      });
      expect(query(f, '.mj-forms-field')).not.toBeNull();
      expect(text(f, '.mj-forms-field-value')).toBe('');
    });

    it('renders a boolean as a disabled checkbox mirroring the value', () => {
      const f = render({ Record: makeWidget({ IsActive: true }), FieldName: 'IsActive', Type: 'checkbox' });
      const box = query(f, '.mj-forms-field-checkbox input[type="checkbox"]') as HTMLInputElement;
      expect(box).not.toBeNull();
      expect(box.disabled).toBe(true);
      expect(box.checked).toBe(true);
    });

    it("LinkType 'Email' renders a mailto-style link and clicking it emits an email Navigate event", () => {
      const f = render({
        Record: makeWidget({ Email: 'ada@example.com' }),
        FieldName: 'Email',
        Type: 'textbox',
        LinkType: 'Email',
      });
      const events = capture(f.componentInstance.Navigate);
      expect(text(f, '.mj-forms-field-link')).toContain('ada@example.com');
      click(f, '.mj-forms-field-link');
      expect(events).toHaveLength(1);
      const e = events[0];
      expect(e.Kind).toBe('email');
      if (e.Kind === 'email') {
        expect(e.EmailAddress).toBe('ada@example.com');
      }
    });

    it("LinkType 'URL' renders a link and clicking it emits an external-link Navigate event (new tab)", () => {
      const f = render({
        Record: makeWidget({ Website: 'https://example.com' }),
        FieldName: 'Website',
        Type: 'textbox',
        LinkType: 'URL',
      });
      const events = capture(f.componentInstance.Navigate);
      click(f, '.mj-forms-field-link');
      expect(events).toHaveLength(1);
      const e = events[0];
      expect(e.Kind).toBe('external-link');
      if (e.Kind === 'external-link') {
        expect(e.Url).toBe('https://example.com');
        expect(e.OpenInNewTab).toBe(true);
      }
    });

    const PNG_1X1 =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const PNG_DATA_URI = `data:image/png;base64,${PNG_1X1}`;

    it('Image ExtendedType renders a data URI as a thumbnail and never dumps the base64 as text', () => {
      const f = render({
        Record: makeWidget({ PhotoURL: PNG_DATA_URI }),
        FieldName: 'PhotoURL',
        Type: 'textbox',
        LinkType: 'URL',
      });
      const img = query(f, 'img.mj-forms-image-preview') as HTMLImageElement;
      expect(img).not.toBeNull();
      expect(img.getAttribute('src')).toBe(PNG_DATA_URI);
      expect(text(f, '.mj-forms-image-meta')).toContain('Inline image');
      expect(query(f, '.mj-forms-field-link')).toBeNull();
    });

    it('Image ExtendedType renders a raw base64 payload (no data: prefix) as an image', () => {
      const f = render({
        Record: makeWidget({ PhotoURL: PNG_1X1 }),
        FieldName: 'PhotoURL',
        Type: 'textbox',
      });
      const img = query(f, 'img.mj-forms-image-preview') as HTMLImageElement;
      expect(img).not.toBeNull();
      expect(img.getAttribute('src')).toBe(PNG_DATA_URI);
    });

    it('Image ExtendedType renders an https URL as a thumbnail even when LinkType is URL', () => {
      const f = render({
        Record: makeWidget({ PhotoURL: 'https://cdn.example.com/avatar.png' }),
        FieldName: 'PhotoURL',
        Type: 'textbox',
        LinkType: 'URL',
      });
      const img = query(f, 'img.mj-forms-image-preview') as HTMLImageElement;
      expect(img).not.toBeNull();
      expect(img.getAttribute('src')).toBe('https://cdn.example.com/avatar.png');
    });

    it('Color ExtendedType renders a swatch and the hex value', () => {
      const f = render({
        Record: makeWidget({ ThemeColor: '#aabbcc' }),
        FieldName: 'ThemeColor',
        Type: 'textbox',
      });
      const swatch = query(f, '.mj-forms-color-swatch') as HTMLElement;
      expect(swatch).not.toBeNull();
      expect(swatch.style.backgroundColor).toBe('rgb(170, 187, 204)');
      expect(text(f, '.mj-forms-color')).toContain('#aabbcc');
    });

    it('JSON ExtendedType pretty-prints in read mode', () => {
      const f = render({
        Record: makeWidget({ ConfigJSON: '{"a":1}' }),
        FieldName: 'ConfigJSON',
        Type: 'textarea',
      });
      expect(text(f, 'pre.mj-forms-json')).toContain('"a"');
      expect(text(f, 'pre.mj-forms-json')).toContain('1');
    });
  });

  describe('edit mode', () => {
    it('marks a label-less field in edit mode too, so its input takes the whole row', () => {
      const f = render({ Record: makeWidget(), FieldName: 'Name', Type: 'textbox', EditMode: true, ShowLabel: false });
      expect(query(f, '.mj-forms-field-label')).toBeNull();
      expect(hasClass(f, '.mj-forms-field', 'mj-forms-field--no-label')).toBe(true);
      expect(query(f, 'input.mj-forms-field-input')).not.toBeNull();
    });

    it('renders a text input for textbox and typing emits ValueChange with Old/New values and writes through to the record', () => {
      const record = makeWidget();
      const f = render({ Record: record, FieldName: 'Name', Type: 'textbox', EditMode: true });
      const changes = capture(f.componentInstance.ValueChange);

      const input = query(f, 'input.mj-forms-field-input') as HTMLInputElement;
      expect(input.value).toBe('Gadget');

      typeInto(f, 'input.mj-forms-field-input', 'Gizmo');
      f.detectChanges();

      expect(changes).toEqual([{ FieldName: 'Name', OldValue: 'Gadget', NewValue: 'Gizmo' }]);
      expect(record.Get('Name')).toBe('Gizmo');
      // Real dirty tracking on a saved record surfaces the dirty modifier class
      expect(hasClass(f, '.mj-forms-field', 'mj-forms-field--dirty')).toBe(true);
    });

    it('clearing a textbox on a uniqueidentifier field stores null, not an empty string (#4570)', () => {
      const record = makeWidget({ ExternalRef: '99999999-8888-7777-6666-555555555555' });
      const f = render({ Record: record, FieldName: 'ExternalRef', Type: 'textbox', EditMode: true });

      typeInto(f, 'input.mj-forms-field-input', '');

      expect(record.Get('ExternalRef')).toBeNull();
    });

    it('clearing a textbox on an nvarchar field keeps the empty string', () => {
      const record = makeWidget({ Description: 'old text' });
      const f = render({ Record: record, FieldName: 'Description', Type: 'textbox', EditMode: true });

      typeInto(f, 'input.mj-forms-field-input', '');

      expect(record.Get('Description')).toBe('');
    });

    it('renders a textarea for Type textarea and typing updates the record', () => {
      const record = makeWidget({ Description: 'old text' });
      const f = render({ Record: record, FieldName: 'Description', Type: 'textarea', EditMode: true });
      const area = query(f, 'textarea.mj-forms-field-input--textarea') as HTMLTextAreaElement;
      expect(area).not.toBeNull();
      expect(area.value).toBe('old text');

      typeInto(f, 'textarea.mj-forms-field-input--textarea', 'new text');
      expect(record.Get('Description')).toBe('new text');
    });

    it('edits an HTML field visually by default, writing user changes through to the record', () => {
      const record = makeWidget({ Body: '<div>hello</div>' });
      const f = render({ Record: record, FieldName: 'Body', Type: 'textarea', EditMode: true });
      const changes = capture(f.componentInstance.ValueChange);

      expect(text(f, '.stub-html-editor')).toBe('<div>hello</div>');
      expect(query(f, '.stub-code-editor')).toBeNull();
      const buttons = queryAll(f, '.mj-forms-field-html-toggle .mj-view-toggle-btn');
      expect(buttons.map((b) => b.getAttribute('aria-pressed'))).toEqual(['true', 'false']);

      const editor = f.debugElement.query((d) => d.name === 'mj-html-editor');
      const stub = editor.componentInstance as StubHtmlEditorComponent;
      expect(stub.Config).toEqual({ SanitizeProfile: 'email' });
      expect(stub.ImagePaste).toBe('event');
      // A programmatic write is not an edit…
      stub.ContentChange.emit({ Html: '<div>ignored</div>', IsUserChange: false });
      expect(record.Get('Body')).toBe('<div>hello</div>');
      // …a user change is.
      stub.ContentChange.emit({ Html: '<div>hello <b>there</b></div>', IsUserChange: true });
      expect(record.Get('Body')).toBe('<div>hello <b>there</b></div>');
      expect(changes).toEqual([{ FieldName: 'Body', OldValue: '<div>hello</div>', NewValue: '<div>hello <b>there</b></div>' }]);
    });

    it('opens a whole HTML document in Source by default', () => {
      const record = makeWidget({ Body: '<!DOCTYPE html><html><head><style>p{}</style></head><body><p>x</p></body></html>' });
      const f = render({ Record: record, FieldName: 'Body', Type: 'textarea', EditMode: true });
      expect(query(f, '.stub-html-editor')).toBeNull();
      expect(query(f, '.stub-code-editor')).not.toBeNull();
      const buttons = queryAll(f, '.mj-forms-field-html-toggle .mj-view-toggle-btn');
      expect(buttons.map((b) => b.getAttribute('aria-pressed'))).toEqual(['false', 'true']);
    });

    it('opens an HTML fragment containing <style> in Source by default so styles are not stripped', () => {
      const record = makeWidget({ Body: '<style>.banner { color: red; }</style><div class="banner">Hi</div>' });
      const f = render({ Record: record, FieldName: 'Body', Type: 'textarea', EditMode: true });
      expect(query(f, '.stub-html-editor')).toBeNull();
      expect(query(f, '.stub-code-editor')).not.toBeNull();
      const buttons = queryAll(f, '.mj-forms-field-html-toggle .mj-view-toggle-btn');
      expect(buttons.map((b) => b.getAttribute('aria-pressed'))).toEqual(['false', 'true']);
    });

    it('opens auto-detected HTML (ExtendedType = null) in Source by default even for a plain fragment', () => {
      // Plain fragment with no whole-document tags, <style>, or template delimiters so this test
      // pins the `!isExplicitHtml` rule independently of `SOURCE_DEFAULT_HTML_PATTERN`.
      const record = makeWidget({ TemplateText: '<div><p>Hello <b>world</b></p></div>' });
      const f = render({ Record: record, FieldName: 'TemplateText', Type: 'textarea', EditMode: true });
      expect(query(f, '.stub-html-editor')).toBeNull();
      expect(query(f, '.stub-code-editor')).not.toBeNull();
      // The user can still opt into Visual mode via the toggle.
      const [visual] = queryAll(f, '.mj-forms-field-html-toggle .mj-view-toggle-btn') as HTMLButtonElement[];
      visual.click();
      f.detectChanges();
      expect(query(f, '.stub-html-editor')).not.toBeNull();
    });

    it('opens an explicit HTML field containing template syntax in Source by default', () => {
      const record = makeWidget({ Body: '<p>Hello {% if a < b %}world{% endif %}</p>' });
      const f = render({ Record: record, FieldName: 'Body', Type: 'textarea', EditMode: true });
      expect(query(f, '.stub-html-editor')).toBeNull();
      expect(query(f, '.stub-code-editor')).not.toBeNull();
      const buttons = queryAll(f, '.mj-forms-field-html-toggle .mj-view-toggle-btn');
      expect(buttons.map((b) => b.getAttribute('aria-pressed'))).toEqual(['false', 'true']);
    });

    it('wraps the Visual/Source toggle and editor in one flex-control child so the editor gets full width', () => {
      const record = makeWidget({ Body: '<div>hello</div>' });
      const f = render({ Record: record, FieldName: 'Body', Type: 'textarea', EditMode: true });
      const control = query(f, '.mj-forms-field-control');
      expect(control).not.toBeNull();
      expect(control!.children.length).toBe(1);
      const wrapper = control!.children[0] as HTMLElement;
      expect(wrapper.classList.contains('mj-forms-field-rich-edit')).toBe(true);
      expect(wrapper.querySelector('.mj-forms-field-html-toggle')).not.toBeNull();
      expect(wrapper.querySelector('mj-html-editor')).not.toBeNull();

      // Same single-child invariant holds after switching to Source mode.
      const [, source] = queryAll(f, '.mj-forms-field-html-toggle .mj-view-toggle-btn') as HTMLButtonElement[];
      source.click();
      f.detectChanges();
      expect(control!.children.length).toBe(1);
      expect(wrapper.querySelector('.mj-forms-field-html-toggle')).not.toBeNull();
      expect(wrapper.querySelector('mj-code-editor')).not.toBeNull();
    });

    it('routes pasted images through MIME/size validation instead of uncapped inline data URIs', async () => {
      const record = makeWidget({ Body: '<div>hello</div>' });
      const f = render({ Record: record, FieldName: 'Body', Type: 'textarea', EditMode: true });
      const editor = f.debugElement.query((d) => d.name === 'mj-html-editor');
      const stub = editor.componentInstance as StubHtmlEditorComponent;

      // Unsupported MIME type is rejected with a validation error and never inserted.
      const badFile = new File(['x'], 'bad.bmp', { type: 'image/bmp' });
      stub.PasteImage.emit({ File: badFile });
      await Promise.resolve();
      expect(stub.Engine.InsertImage).not.toHaveBeenCalled();
      expect(f.componentInstance.ShowErrors).toBe(true);
    });

    it('switches an HTML field between Visual and Source on request', () => {
      const record = makeWidget({ Body: '<div>hello</div>' });
      const f = render({ Record: record, FieldName: 'Body', Type: 'textarea', EditMode: true });
      const [visual, source] = queryAll(f, '.mj-forms-field-html-toggle .mj-view-toggle-btn') as HTMLButtonElement[];
      source.click();
      f.detectChanges();
      expect(query(f, '.stub-html-editor')).toBeNull();
      expect(text(f, '.stub-code-editor')).toBe('<div>hello</div>');
      visual.click();
      f.detectChanges();
      expect(query(f, '.stub-html-editor')).not.toBeNull();
    });

    it('still edits Markdown and Code fields as raw source', () => {
      const record = makeWidget({ Description: 'plain' });
      const f = render({ Record: record, FieldName: 'Description', Type: 'textarea', EditMode: true });
      expect(query(f, '.mj-forms-field-html-toggle')).toBeNull();
      expect(query(f, '.stub-html-editor')).toBeNull();
    });

    it('renders a number input and change emits a numeric value (empty input emits null)', () => {
      const record = makeWidget({ Quantity: 5 });
      const f = render({ Record: record, FieldName: 'Quantity', Type: 'number', EditMode: true });
      const changes = capture(f.componentInstance.ValueChange);
      const input = query(f, 'input[type="number"]') as HTMLInputElement;
      expect(input.value).toBe('5');

      input.value = '42';
      input.dispatchEvent(new Event('change'));
      expect(changes[0]).toEqual({ FieldName: 'Quantity', OldValue: 5, NewValue: 42 });

      input.value = '';
      input.dispatchEvent(new Event('change'));
      expect(changes[1].NewValue).toBeNull();
    });

    it('renders a date input pre-filled yyyy-MM-dd and change emits a Date', () => {
      const record = makeWidget({ EffectiveDate: new Date(Date.UTC(2026, 0, 15)) });
      const f = render({ Record: record, FieldName: 'EffectiveDate', Type: 'datepicker', EditMode: true });
      const changes = capture(f.componentInstance.ValueChange);
      const input = query(f, 'input[type="date"]') as HTMLInputElement;
      expect(input.value).toBe('2026-01-15');

      input.value = '2026-03-02';
      input.dispatchEvent(new Event('change'));
      expect(changes).toHaveLength(1);
      expect(changes[0].NewValue).toBeInstanceOf(Date);
      expect((changes[0].NewValue as Date).toISOString().startsWith('2026-03-02')).toBe(true);
    });

    /**
     * A TIMESTAMP PICKED IN THE DATE EDITOR MUST LAND ON THE DAY THE USER PICKED.
     *
     * The picker returns a bare `YYYY-MM-DD`. Parsed with `new Date()` that is UTC midnight, which
     * for a `datetime` / `datetimeoffset` is still the previous day in every zone west of
     * Greenwich: a rep picked 26 November for an activity's start and read back
     * `Nov 25, 7:00 PM`. Run in UTC these assertions pass against the old code too, so each one
     * pins a zone.
     */
    describe('a timestamp edited through the date picker keeps the picked local day', () => {
      const localDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

      for (const tz of ['America/New_York', 'America/Los_Angeles', 'Asia/Kolkata']) {
        it(`stores the picked day and keeps the time of day (${tz})`, () => {
          AT(tz, () => {
            const before = new Date(2026, 10, 30, 11, 14, 0, 0); // 30 Nov 2026, 11:14 local
            const record = makeWidget({ LaunchDate: before });
            const f = render({ Record: record, FieldName: 'LaunchDate', Type: 'datepicker', EditMode: true });
            const changes = capture(f.componentInstance.ValueChange);
            const input = query(f, 'input[type="date"]') as HTMLInputElement;
            expect(input.value, 'the editor opens on the local day read mode shows').toBe('2026-11-30');

            input.value = '2026-11-26';
            input.dispatchEvent(new Event('change'));
            const saved = changes[0].NewValue as Date;
            expect(localDay(saved), 'the picked day is the day that displays').toBe('2026-11-26');
            expect([saved.getHours(), saved.getMinutes()], 'the time of day survives a date-only edit').toEqual([11, 14]);
          });
        });
      }

      it('opens on the local day for an instant that is already tomorrow in UTC', () => {
        AT('America/New_York', () => {
          // 30 Nov 2026 21:30 in New York is 1 Dec 02:30 UTC.
          const record = makeWidget({ LaunchDate: new Date('2026-12-01T02:30:00.000Z') });
          const f = render({ Record: record, FieldName: 'LaunchDate', Type: 'datepicker', EditMode: true });
          expect((query(f, 'input[type="date"]') as HTMLInputElement).value).toBe('2026-11-30');
        });
      });

      it('read mode shows the day that was picked', () => {
        AT('America/New_York', () => {
          const record = makeWidget({ LaunchDate: new Date(2026, 10, 30, 11, 14, 0, 0) });
          const editing = render({ Record: record, FieldName: 'LaunchDate', Type: 'datepicker', EditMode: true });
          const input = query(editing, 'input[type="date"]') as HTMLInputElement;
          input.value = '2026-11-26';
          input.dispatchEvent(new Event('change'));

          // FormatValue() is what read mode renders; a second render() in one test is not allowed.
          const shown = editing.componentInstance.FormatValue();
          expect(shown, 'the old code read back 11/25/2026, 7:00:00 PM here').toContain('11/26/2026');
          expect(shown).not.toContain('11/25/2026');
        });
      });

      it('an empty timestamp takes local midnight of the picked day', () => {
        AT('America/New_York', () => {
          const record = makeWidget({ LaunchDate: null });
          const f = render({ Record: record, FieldName: 'LaunchDate', Type: 'datepicker', EditMode: true });
          const changes = capture(f.componentInstance.ValueChange);
          const input = query(f, 'input[type="date"]') as HTMLInputElement;
          input.value = '2026-11-26';
          input.dispatchEvent(new Event('change'));
          const saved = changes[0].NewValue as Date;
          expect(localDay(saved)).toBe('2026-11-26');
          expect([saved.getHours(), saved.getMinutes(), saved.getSeconds()]).toEqual([0, 0, 0]);
        });
      });

      it('a date-only column still stores UTC midnight of the picked day', () => {
        AT('America/New_York', () => {
          const record = makeWidget({ EffectiveDate: new Date('2026-11-20T00:00:00.000Z') });
          const f = render({ Record: record, FieldName: 'EffectiveDate', Type: 'datepicker', EditMode: true });
          const changes = capture(f.componentInstance.ValueChange);
          const input = query(f, 'input[type="date"]') as HTMLInputElement;
          expect(input.value).toBe('2026-11-20');
          input.value = '2026-11-26';
          input.dispatchEvent(new Event('change'));
          expect((changes[0].NewValue as Date).toISOString()).toBe('2026-11-26T00:00:00.000Z');
        });
      });

      it('clearing the picker still clears the field', () => {
        const record = makeWidget({ LaunchDate: new Date(2026, 10, 30, 11, 14) });
        const f = render({ Record: record, FieldName: 'LaunchDate', Type: 'datepicker', EditMode: true });
        const changes = capture(f.componentInstance.ValueChange);
        const input = query(f, 'input[type="date"]') as HTMLInputElement;
        input.value = '';
        input.dispatchEvent(new Event('change'));
        expect(changes[0].NewValue).toBeNull();
      });
    });

    it('renders an editable checkbox and clicking it emits the toggled boolean', () => {
      const record = makeWidget({ IsActive: false });
      const f = render({ Record: record, FieldName: 'IsActive', Type: 'checkbox', EditMode: true });
      const changes = capture(f.componentInstance.ValueChange);
      const box = query(f, '.mj-forms-field-checkbox input[type="checkbox"]') as HTMLInputElement;
      expect(box.disabled).toBe(false);
      expect(box.checked).toBe(false);

      box.click(); // jsdom fires the change event on checkbox activation
      expect(changes).toEqual([{ FieldName: 'IsActive', OldValue: false, NewValue: true }]);
      expect(record.Get('IsActive')).toBe(true);
    });

    it('select: opens a dropdown listing the value-list options from field metadata and selecting one updates the record', () => {
      const record = makeWidget({ Status: 'Active' });
      const f = render({ Record: record, FieldName: 'Status', Type: 'select', EditMode: true });
      const changes = capture(f.componentInstance.ValueChange);

      expect(text(f, '.mj-custom-select-value')).toBe('Active');
      expect(query(f, '.mj-fk-dropdown')).toBeNull(); // closed initially

      click(f, '.mj-custom-select-trigger');
      f.detectChanges();
      const options = queryAll(f, '.mj-fk-option').map((o) => o.textContent?.trim());
      expect(options).toEqual(['Active', 'Inactive', 'Pending']);

      mousedown(f, '.mj-fk-option:nth-child(3)');
      f.detectChanges();
      expect(changes).toEqual([{ FieldName: 'Status', OldValue: 'Active', NewValue: 'Pending' }]);
      expect(record.Get('Status')).toBe('Pending');
      expect(query(f, '.mj-fk-dropdown')).toBeNull(); // closed after selection
      expect(text(f, '.mj-custom-select-value')).toBe('Pending');
    });

    it('PossibleValuesOverride replaces the metadata value list in the select dropdown', () => {
      const f = render({
        Record: makeWidget({ Status: 'Alpha' }),
        FieldName: 'Status',
        Type: 'select',
        EditMode: true,
        PossibleValuesOverride: ['Alpha', 'Beta'],
      });
      click(f, '.mj-custom-select-trigger');
      f.detectChanges();
      const options = queryAll(f, '.mj-fk-option').map((o) => o.textContent?.trim());
      expect(options).toEqual(['Alpha', 'Beta']);
    });

    it("normalizes the deprecated 'dropdownlist' type name to the select control", () => {
      const f = render({ Record: makeWidget({ Status: 'Active' }), FieldName: 'Status', Type: 'dropdownlist', EditMode: true });
      expect(query(f, '.mj-custom-select-trigger')).not.toBeNull();
    });

    it("normalizes the deprecated 'numerictextbox' type name to a number input", () => {
      const f = render({ Record: makeWidget({ Quantity: 3 }), FieldName: 'Quantity', Type: 'numerictextbox', EditMode: true });
      expect(query(f, 'input[type="number"]')).not.toBeNull();
    });

    it('renders a metadata-read-only field (primary key) as read-only display even in edit mode', () => {
      const f = render({ Record: makeWidget(), FieldName: 'ID', Type: 'textbox', EditMode: true });
      expect(query(f, 'input')).toBeNull();
      expect(hasClass(f, '.mj-forms-field', 'mj-forms-field--readonly')).toBe(true);
      expect(text(f, '.mj-forms-field-value')).toBe(WIDGET_ID);
    });

    it('flags a required (non-nullable) field with the required-empty modifier when it has no value', () => {
      const f = render({ Record: makeWidget({ Name: null }), FieldName: 'Name', Type: 'textbox', EditMode: true });
      expect(hasClass(f, '.mj-forms-field', 'mj-forms-field--required-empty')).toBe(true);
    });

    it('does NOT flag a required field holding an empty string — that is a value, not absence (#4359)', () => {
      // A NOT NULL string column accepts '' in SQL Server and in EntityField.Validate(), so the
      // form must not paint red a value the save will happily accept. Requiring text is a separate
      // constraint, not an inference from nullability.
      const f = render({ Record: makeWidget({ Name: '' }), FieldName: 'Name', Type: 'textbox', EditMode: true });
      expect(hasClass(f, '.mj-forms-field', 'mj-forms-field--required-empty')).toBe(false);
    });

    describe('a field an AutoNumber policy fills (#4001)', () => {
      afterEach(() => DocumentNumberingEngine.Instance.UnregisterPolicy('Test Widgets'));
      const policy = () => DocumentNumberingEngine.Instance.RegisterPolicy('Test Widgets', { targetField: 'OrderNumber', pattern: 'ORD-{SEQ:4}' });
      /** An unsaved record: never hydrated with replaceOldValues, so IsSaved is false. */
      const newWidget = () => new TestWidgetEntity(makeWidgetEntityInfo());

      it('is not marked required-empty on a new record', () => {
        policy();
        const f = render({ Record: newWidget(), FieldName: 'OrderNumber', Type: 'textbox', EditMode: true });
        expect(f.componentInstance.IsRequired).toBe(false);
        expect(hasClass(f, '.mj-forms-field', 'mj-forms-field--required-empty')).toBe(false);
      });

      it('is still marked required-empty on a saved record', () => {
        policy();
        const f = render({ Record: makeWidget({ OrderNumber: null }), FieldName: 'OrderNumber', Type: 'textbox', EditMode: true });
        expect(f.componentInstance.IsRequired).toBe(true);
        expect(hasClass(f, '.mj-forms-field', 'mj-forms-field--required-empty')).toBe(true);
      });

      it('without a policy, the same field on a new record is marked required-empty', () => {
        const f = render({ Record: newWidget(), FieldName: 'OrderNumber', Type: 'textbox', EditMode: true });
        expect(hasClass(f, '.mj-forms-field', 'mj-forms-field--required-empty')).toBe(true);
      });

      it('another NOT NULL field on the same new record stays required', () => {
        policy();
        const f = render({ Record: newWidget(), FieldName: 'Name', Type: 'textbox', EditMode: true });
        expect(hasClass(f, '.mj-forms-field', 'mj-forms-field--required-empty')).toBe(true);
      });
    });

    it('does not flag a required field as required-empty when it has a value', () => {
      const f = render({ Record: makeWidget(), FieldName: 'Name', Type: 'textbox', EditMode: true });
      expect(query(f, '.mj-forms-field')).not.toBeNull();
      expect(hasClass(f, '.mj-forms-field', 'mj-forms-field--required-empty')).toBe(false);
    });

    it('Image ExtendedType edit mode shows upload, hides the data URI from the URL box, and Clear empties the field', () => {
      const png =
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
      const record = makeWidget({ PhotoURL: png });
      const f = render({ Record: record, FieldName: 'PhotoURL', Type: 'textbox', EditMode: true });
      expect(query(f, 'img.mj-forms-image-preview')).not.toBeNull();
      expect(query(f, 'input.mj-forms-image-file')).not.toBeNull();
      expect(text(f, '.mj-forms-image-btn')).toContain('Replace');
      const urlBox = query(f, 'input.mj-forms-field-input') as HTMLInputElement;
      expect(urlBox.value).toBe('');
      click(f, '.mj-forms-image-btn--ghost');
      f.detectChanges();
      expect(record.Get('PhotoURL')).toBeNull();
    });

    it('Color ExtendedType edit mode renders a color picker and hex text', () => {
      const record = makeWidget({ ThemeColor: '#ff0000' });
      const f = render({ Record: record, FieldName: 'ThemeColor', Type: 'textbox', EditMode: true });
      const picker = query(f, 'input.mj-forms-color-picker') as HTMLInputElement;
      expect(picker).not.toBeNull();
      expect(picker.value).toBe('#ff0000');
      typeInto(f, 'input.mj-forms-color-hex', '#00ff00');
      expect(record.Get('ThemeColor')).toBe('#00ff00');
    });

    it('JSON ExtendedType edit mode uses a textarea and pretty-prints on blur', () => {
      const record = makeWidget({ ConfigJSON: '{"a":1}' });
      const f = render({ Record: record, FieldName: 'ConfigJSON', Type: 'textarea', EditMode: true });
      const area = query(f, 'textarea.mj-forms-json') as HTMLTextAreaElement;
      expect(area).not.toBeNull();
      area.dispatchEvent(new Event('blur'));
      f.detectChanges();
      expect(String(record.Get('ConfigJSON'))).toContain('\n');
    });

    it('autocomplete: focus shows all value-list options, typing filters them, and mousedown selects', () => {
      const record = makeWidget({ Status: '' });
      const f = render({ Record: record, FieldName: 'Status', Type: 'autocomplete', EditMode: true });
      const input = query(f, 'input.mj-forms-field-input') as HTMLInputElement;

      input.dispatchEvent(new Event('focus'));
      f.detectChanges();
      expect(queryAll(f, '.mj-fk-option').map((o) => o.textContent?.trim())).toEqual(['Active', 'Inactive', 'Pending']);

      typeInto(f, 'input.mj-forms-field-input', 'pen');
      f.detectChanges();
      expect(queryAll(f, '.mj-fk-option').map((o) => o.textContent?.trim())).toEqual(['Pending']);

      mousedown(f, '.mj-fk-option');
      f.detectChanges();
      expect(record.Get('Status')).toBe('Pending');
      expect(query(f, '.mj-fk-dropdown')).toBeNull();
    });
  });
});

describe('date-only fields are a calendar day, not an instant', () => {
    /**
     * READ AND EDIT MODE DISAGREED BY A DAY, on ordinary valid data.
     *
     * A `date` column arrives as UTC midnight. Read mode ran it through `toLocaleString()`, a
     * LOCAL-time formatter, which subtracts the reader's offset and lands on the previous day for
     * everyone west of Greenwich. Edit mode used `toISOString()` and was correct. So a stored
     * 2026-11-20 showed as 11/19/2026 on the form and 2026-11-20 in the editor, same field.
     *
     * These tests PIN A TIMEZONE rather than trusting the runner's. A suite that happens to run in
     * UTC cannot observe this bug at all, which is how it survived: every assertion passes at
     * Greenwich and fails in New York.
     */
    it('renders the stored day, not the previous one, west of Greenwich', () => {
        AT('America/New_York', () => {
            const w = makeWidget({ EffectiveDate: new Date('2026-11-20T00:00:00.000Z') });
            const f = render({ Record: w, FieldName: 'EffectiveDate', Type: 'textbox' });
            const shown = text(f, '.mj-forms-field-value');
            expect(shown, `a stored 2026-11-20 must not render as the 19th (got ${shown})`).toContain('20');
            expect(shown).not.toContain('19');
        });
    });

    it('does not roll a January date back into the previous YEAR', () => {
        AT('America/New_York', () => {
            const w = makeWidget({ EffectiveDate: new Date('2026-01-01T00:00:00.000Z') });
            const f = render({ Record: w, FieldName: 'EffectiveDate', Type: 'textbox' });
            expect(text(f, '.mj-forms-field-value')).not.toContain('2025');
        });
    });

    it('shows no time of day — a calendar day has none', () => {
        AT('America/New_York', () => {
            const w = makeWidget({ EffectiveDate: new Date('2026-11-20T00:00:00.000Z') });
            const f = render({ Record: w, FieldName: 'EffectiveDate', Type: 'textbox' });
            expect(text(f, '.mj-forms-field-value')).not.toMatch(/\d{1,2}:\d{2}/);
        });
    });

    it('leaves a TIMESTAMP in local time, with its time — that one really is an instant', () => {
        AT('America/New_York', () => {
            const w = makeWidget({ LaunchDate: new Date('2026-11-20T22:30:00.000Z') });
            const f = render({ Record: w, FieldName: 'LaunchDate', Type: 'textbox' });
            const shown = text(f, '.mj-forms-field-value');
            expect(shown, 'a datetime must keep local-time rendering').toMatch(/\d{1,2}:\d{2}/);
        });
    });
});

describe('an unreadable stored date is announced, not hidden (bc-aidp-next-golive#185)', () => {
    /**
     * THE FAILURE THIS PREVENTS IS DATA LOSS, not an ugly form.
     *
     * `DateInputValue` returns '' for a value it cannot render, and `<input type="date">` shows ''
     * as an empty box - the same box it shows for a field that was never set. So the field reads as
     * "no date", and the next save writes that emptiness over whatever was actually stored. The
     * element cannot display the bad value itself; there is no string that makes it show
     * `not-a-date`. Saying so beside the control is the only option available.
     */
    const WARNING = '.mj-forms-field-validation--warning';

    it('warns when the stored value cannot be shown in the date editor', () => {
        const f = render({ Record: makeWidget({ LaunchDate: new Date('not a date') }), FieldName: 'LaunchDate', Type: 'datepicker', EditMode: true });
        const input = query(f, 'input[type="date"]') as HTMLInputElement | null;
        expect(input!.value, 'precondition: the editor is blank').toBe('');
        expect(query(f, WARNING), 'a blank box with no explanation is the defect').not.toBeNull();
    });

    it('does NOT warn for a field that is simply empty', () => {
        const f = render({ Record: makeWidget({ LaunchDate: null }), FieldName: 'LaunchDate', Type: 'datepicker', EditMode: true });
        expect(query(f, 'input[type="date"]')).not.toBeNull();
        expect(query(f, WARNING), 'empty means empty and must not be decorated as a fault').toBeNull();
    });

    it('does NOT warn for a perfectly good date', () => {
        const f = render({ Record: makeWidget({ EffectiveDate: new Date('2026-11-20T00:00:00.000Z') }), FieldName: 'EffectiveDate', Type: 'datepicker', EditMode: true });
        const input = query(f, 'input[type="date"]') as HTMLInputElement | null;
        expect(input!.value).toBe('2026-11-20');
        expect(query(f, WARNING)).toBeNull();
    });

    /**
     * WHICH INGRESS SHAPES ACTUALLY REACH HERE UNREADABLE — measured, not assumed.
     *
     * A value LOADED FROM THE DATABASE never triggers this: the API sends dates as epoch
     * milliseconds (measured on a live server: ExpectedCloseDate came over as 1790726400000), and a
     * number always parses. So this warning cannot fire by opening a record, and these tests exist
     * to record what CAN reach it — client-side assignment from an import, an integration or an
     * Action, where `BaseEntity.Set` takes whatever it is handed.
     *
     * The UK/EU case is the one worth caring about: `20/11/2026` is the ordinary way most of the
     * world writes a date, and it is exactly what a CSV out of a European system contains.
     */
    it('a UK / EU formatted string reaches here unreadable and is announced', () => {
        const f = render({ Record: makeWidget({ LaunchDate: '20/11/2026' }), FieldName: 'LaunchDate', Type: 'datepicker', EditMode: true });
        expect((query(f, 'input[type="date"]') as HTMLInputElement).value).toBe('');
        expect(query(f, WARNING), 'a European date must not read as "no date"').not.toBeNull();
    });

    it('a dd-MM-yyyy string is announced too', () => {
        const f = render({ Record: makeWidget({ LaunchDate: '20-11-2026' }), FieldName: 'LaunchDate', Type: 'datepicker', EditMode: true });
        expect(query(f, WARNING)).not.toBeNull();
    });

    it('a whitespace-only value is announced rather than passing as empty', () => {
        const f = render({ Record: makeWidget({ LaunchDate: '   ' }), FieldName: 'LaunchDate', Type: 'datepicker', EditMode: true });
        expect(query(f, WARNING)).not.toBeNull();
    });

    it('the epoch-millisecond wire format is NOT announced — that is the normal load path', () => {
        // 1790726400000 is a real value taken off the running API for a `date` column holding
        // 2026-09-30. If this ever warns, the warning has started firing on ordinary data.
        const f = render({ Record: makeWidget({ EffectiveDate: 1790726400000 }), FieldName: 'EffectiveDate', Type: 'datepicker', EditMode: true });
        expect((query(f, 'input[type="date"]') as HTMLInputElement).value).toBe('2026-09-30');
        expect(query(f, WARNING)).toBeNull();
    });

    /**
     * NOT CAUGHT, AND THIS TEST SAYS SO RATHER THAN PRETENDING OTHERWISE.
     *
     * An Excel date serial (46346 = 20 Nov 2026 in Excel's epoch) is read as 46346 MILLISECONDS and
     * renders 1970-01-01. It parses, so nothing here can tell it from a real date — the field shows
     * a confident, wrong day and no warning. Same shape as `2026-02-31` rolling to 3 March.
     *
     * Both need the value refused at INGRESS, in the entity's type coercion, before anything is
     * asked to display it. Recorded here so the limit of this warning is written down next to it.
     */
    it('does NOT catch a value that parses to the wrong date — a known limit', () => {
        const f = render({ Record: makeWidget({ EffectiveDate: 46346 }), FieldName: 'EffectiveDate', Type: 'datepicker', EditMode: true });
        expect((query(f, 'input[type="date"]') as HTMLInputElement).value).toBe('1970-01-01');
        expect(query(f, WARNING), 'documents the gap: a parseable-but-wrong value is invisible here').toBeNull();
    });

    it('stays out of READ mode, which already surfaces the value itself', () => {
        // FormatValue() renders 'Invalid Date' / the raw text, so read mode needs no warning and
        // adding one there would be noise on a surface that is already honest.
        const f = render({ Record: makeWidget({ LaunchDate: new Date('not a date') }), FieldName: 'LaunchDate', Type: 'datepicker' });
        expect(query(f, WARNING)).toBeNull();
        expect(text(f, '.mj-forms-field-value')).toContain('Invalid Date');
    });
});

// ─── Field-level security ─────────────────────────────────────────────────
//
// BaseEntity.Get() THROWS for a field the current user cannot read, so a form that rendered a
// denied field would take out the whole form rather than hide a column. These tests pin the
// gate that prevents that, and pin that it fails open — the server is the real boundary, so a
// form hiding fields because no user resolved yet would be worse than one showing them.

describe('MjFormFieldComponent — field-level security', () => {
  const HR_ROLE_ID = 'A0000000-0000-0000-0000-000000000001';
  const INTERN_ROLE_ID = 'A0000000-0000-0000-0000-000000000003';

  /** Widget metadata with field security ON and `Description` readable only by HR. */
  function makeSecuredEntityInfo(): EntityInfo {
    const openTo = (fieldId: string, roles: string[]) =>
      roles.map((roleId, i) => ({
        ID: `${fieldId}-open-${i}`,
        EntityFieldID: fieldId,
        RoleID: roleId,
        ReadAccess: 'Allow',
        UpdateAccess: 'Allow',
        CreateAccess: 'Allow',
      }));

    return new EntityInfo({
      ID: 'E0000001-0000-0000-0000-000000000001',
      Name: 'Test Widgets',
      Status: 'Active',
      BaseTable: 'TestWidget',
      BaseView: 'vwTestWidgets',
      EnableFieldLevelSecurity: true,
      Permissions: [
        { RoleID: HR_ROLE_ID, CanRead: true, CanUpdate: true, CanCreate: true, CanDelete: true },
        { RoleID: INTERN_ROLE_ID, CanRead: true, CanUpdate: true, CanCreate: true, CanDelete: true },
      ],
      Fields: [
        { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true, AllowUpdateAPI: false },
        { ID: 'F2', Name: 'Name', DisplayName: 'Widget Name', Type: 'nvarchar', Length: 200, AllowsNull: false, AllowUpdateAPI: true, EntityFieldPermissions: openTo('F2', [HR_ROLE_ID, INTERN_ROLE_ID]) },
        { ID: 'F3', Name: 'Description', Type: 'nvarchar', Length: 200, AllowsNull: true, AllowUpdateAPI: true, EntityFieldPermissions: openTo('F3', [HR_ROLE_ID]) },
        // Readable by the intern but NOT updatable or creatable — the see-but-not-touch case.
        { ID: 'F4', Name: 'Notes', Type: 'nvarchar', Length: 200, AllowsNull: true, AllowUpdateAPI: true, EntityFieldPermissions: [
            ...openTo('F4', [HR_ROLE_ID]),
            { ID: 'F4-ro', EntityFieldID: 'F4', RoleID: INTERN_ROLE_ID, ReadAccess: 'Allow', UpdateAccess: 'No Access', CreateAccess: 'No Access' },
        ] },
      ],
    });
  }

  function makeSecuredWidget(user: UserInfo | null): BaseEntity {
    const entity = new TestWidgetEntity(makeSecuredEntityInfo());
    entity.SetMany({ ID: WIDGET_ID, Name: 'Gadget', Description: 'secret', Notes: 'jotting' }, true, true);
    // The ENTITY resolves its own acting user for BaseEntity.Get()'s gate. Set it explicitly so
    // the component's provider and the entity agree — otherwise the component would allow a
    // render that the entity then refuses, which is exactly the crash being guarded against.
    if (user) {
      entity.ContextCurrentUser = user;
    }
    return entity;
  }

  /**
   * Stands in for the provider's signed-in user.
   *
   * The widening cast lives HERE, once, rather than at each assignment. `satisfies` keeps the
   * literal honest against the real `UserInfo` members this double claims to stand in for, so a
   * rename or retype on `UserInfo` still breaks this file — which a blanket cast at the call
   * sites would have silently swallowed. Only `UserRoles` needs the seam: the aggregation reads
   * `RoleID` off each entry, and building real `UserRoleInfo` instances would pull in metadata
   * construction this spec has no use for.
   */
  function userWithRoles(roleIds: string[]): UserInfo {
    const user = {
      ID: 'C0000000-0000-0000-0000-000000000001',
      Name: 'Test User',
      Email: 'test@example.com',
      IsActive: true,
      UserRoles: roleIds.map((RoleID) => ({ RoleID, Role: `Role-${RoleID}` })),
    } satisfies Pick<UserInfo, 'ID' | 'Name' | 'Email' | 'IsActive'> & {
      UserRoles: ReadonlyArray<{ RoleID: string; Role: string }>;
    };
    return user as unknown as UserInfo;
  }

  function renderAs(fieldName: string, roleIds: string[] | null): ComponentFixture<MjFormFieldComponent> {
    const user = roleIds ? userWithRoles(roleIds) : null;
    // Provider is an @Input, so it is bound BEFORE the first change detection — which matters,
    // because the readability answer is memoized on first read.
    return render({
      Record: makeSecuredWidget(user),
      FieldName: fieldName,
      Type: 'textbox',
      Provider: { CurrentUser: user },
    });
  }

  it('renders nothing at all for a field the user cannot read', () => {
    const f = renderAs('Description', [INTERN_ROLE_ID]);
    expect(query(f, '.mj-forms-field')).toBeNull();
    expect(query(f, '.mj-forms-field-label')).toBeNull();
  });

  it('renders normally for a user who may read the field', () => {
    const f = renderAs('Description', [HR_ROLE_ID]);
    expect(text(f, '.mj-forms-field-value')).toBe('secret');
  });

  it('leaves unrestricted fields on the same entity alone', () => {
    const f = renderAs('Name', [INTERN_ROLE_ID]);
    expect(text(f, '.mj-forms-field-value')).toBe('Gadget');
  });

  it('FAILS OPEN when no user has resolved yet', () => {
    // Asserted on the gate rather than the DOM: with no user on the component's provider the
    // ENTITY still falls back to the global provider to resolve its own acting user, so a
    // render would exercise that fallback rather than this decision. The component's answer is
    // what this test is about — the server is the real boundary, and a form that hid fields
    // because no user had resolved yet would be worse than one that shows them.
    const f = render({ Record: makeSecuredWidget(null), FieldName: 'Description', Type: 'textbox', Provider: { CurrentUser: null } });
    expect(f.componentInstance.IsFieldReadableByUser).toBe(true);
  });

  it('FAILS OPEN on an entity with field security switched off', () => {
    const f = render({ Record: makeWidget(), FieldName: 'Description', Type: 'textbox', Provider: { CurrentUser: userWithRoles([INTERN_ROLE_ID]) } });
    expect(f.componentInstance.IsFieldReadableByUser).toBe(true);
  });

  it('hides a declared column withheld from the user, with field security off', () => {
    const record = makeWidget();
    Object.defineProperty(record.EntityInfo, 'HasDeclaredColumns', { get: () => true, configurable: true });
    vi.spyOn(record.EntityInfo, 'GetDeclaredColumnWithheldFields').mockReturnValue(new Set(['description']));
    const f = render({ Record: record, FieldName: 'Description', Type: 'textbox', Provider: { CurrentUser: userWithRoles([INTERN_ROLE_ID]) } });
    expect(f.componentInstance.IsFieldReadableByUser).toBe(false);
    expect(query(f, '.mj-forms-field')).toBeNull();
  });

  it('never calls Get() for a denied field — rendering one would throw', () => {
    // The whole point of gating in the template rather than catching downstream: a single
    // denied field must not be able to take out the form it sits in.
    const f = renderAs('Description', [INTERN_ROLE_ID]);
    expect(() => f.detectChanges()).not.toThrow();
  });

  it('ShouldHideField answers for a denied field WITHOUT reading its value', () => {
    // The template guards rendering behind IsFieldReadableByUser, but ShouldHideField is also
    // called PROGRAMMATICALLY — MjCollapsiblePanelComponent.hasRenderableContent() sweeps
    // `FieldComponents.some(f => !f.ShouldHideField)` to decide whether a section has anything
    // to show. That path skips the template guard entirely, so before this was fixed the getter
    // fell through to `this.Value` → BaseEntity.Get() → FieldSecurityError, thrown fresh on
    // EVERY change-detection cycle for as long as the record stayed open.
    const f = renderAs('Description', [INTERN_ROLE_ID]);
    expect(() => f.componentInstance.ShouldHideField).not.toThrow();
    expect(f.componentInstance.ShouldHideField).toBe(true);
  });

  it('ShouldHideField still reflects emptiness for a READABLE field', () => {
    // The denied short-circuit must not swallow the ordinary hide-when-empty behaviour.
    const f = renderAs('Description', [HR_ROLE_ID]);
    f.componentInstance.HideWhenEmptyInReadOnlyMode = true;
    expect(f.componentInstance.ShouldHideField).toBe(false); // 'secret' is present
  });

  // ---- write gate: readable but not writable ----

  it('marks a readable-but-not-updatable field read-only on a SAVED record', () => {
    // Without this the user types into a control the server will reject on save, and the error
    // names a field they had every reason to think was editable.
    const f = renderAs('Notes', [INTERN_ROLE_ID]);
    expect(f.componentInstance.IsFieldReadableByUser).toBe(true);
    expect(f.componentInstance.IsFieldWritableByUser).toBe(false);
    expect(f.componentInstance.IsFieldReadOnly).toBe(true);
  });

  it('leaves the field writable for a role that may update it', () => {
    const f = renderAs('Notes', [HR_ROLE_ID]);
    expect(f.componentInstance.IsFieldWritableByUser).toBe(true);
    expect(f.componentInstance.IsFieldReadOnly).toBe(false);
  });

  it('uses the CREATE verb on an unsaved record, not the update verb', () => {
    // Create denial does not raise a server error — the value is silently dropped and the column
    // takes its default. The read-only control is the only signal the user gets.
    const user = userWithRoles([INTERN_ROLE_ID]);
    const entity = new TestWidgetEntity(makeSecuredEntityInfo());
    entity.ContextCurrentUser = user;
    entity.NewRecord();
    const f = render({ Record: entity, FieldName: 'Notes', Type: 'textbox', Provider: { CurrentUser: user } });
    expect(f.componentInstance.Record.IsSaved).toBe(false);
    expect(f.componentInstance.IsFieldWritableByUser).toBe(false);
  });

  it('re-evaluates the write gate when a new record becomes saved', () => {
    // IsSaved flips WITHOUT ngOnChanges firing — the Record input is the same object. A plain
    // memo would answer with the create-time verb for the rest of the form's life.
    const user = userWithRoles([HR_ROLE_ID]);
    const entity = new TestWidgetEntity(makeSecuredEntityInfo());
    entity.ContextCurrentUser = user;
    entity.NewRecord();
    const f = render({ Record: entity, FieldName: 'Notes', Type: 'textbox', Provider: { CurrentUser: user } });
    expect(f.componentInstance.IsFieldWritableByUser).toBe(true);
    entity.SetMany({ ID: WIDGET_ID, Name: 'Gadget', Notes: 'jotting' }, true, true);
    expect(f.componentInstance.Record.IsSaved).toBe(true);
    expect(f.componentInstance.IsFieldWritableByUser).toBe(true);
  });

  it('FAILS OPEN on the write gate when no user has resolved', () => {
    const f = render({ Record: makeSecuredWidget(null), FieldName: 'Notes', Type: 'textbox', Provider: { CurrentUser: null } });
    expect(f.componentInstance.IsFieldWritableByUser).toBe(true);
  });

  // ---- IS-A: a child whose own flag is off inherits its parent's rules ----

  /**
   * An IS-A child of the secured widget, with field security switched OFF on the child itself.
   * Each parent field is mirrored on the child, read from the same row, so the parent's rules
   * still apply to it — the same rule `BaseEntity.Get()` enforces.
   */
  function makeIsAChildWidget(user: UserInfo): BaseEntity {
    const parent = makeSecuredEntityInfo();
    const child = new EntityInfo({
      ID: 'E0000002-0000-0000-0000-000000000002',
      Name: 'Test Special Widgets',
      Status: 'Active',
      BaseTable: 'TestSpecialWidget',
      BaseView: 'vwTestSpecialWidgets',
      EnableFieldLevelSecurity: false,
      ParentID: parent.ID,
      Fields: parent.Fields.map((f) => ({ ID: `C-${f.ID}`, Name: f.Name, Type: f.Type, Length: f.Length, AllowsNull: f.AllowsNull, IsPrimaryKey: f.IsPrimaryKey, AllowUpdateAPI: f.AllowUpdateAPI })),
    });
    Object.defineProperty(child, 'ParentEntityInfo', { get: () => parent });
    const entity = new TestWidgetEntity(child);
    entity.SetMany({ ID: WIDGET_ID, Name: 'Gadget', Description: 'secret', Notes: 'jotting' }, true, true);
    entity.ContextCurrentUser = user;
    return entity;
  }

  function renderIsAChildAs(fieldName: string, roleIds: string[]): ComponentFixture<MjFormFieldComponent> {
    const user = userWithRoles(roleIds);
    return render({ Record: makeIsAChildWidget(user), FieldName: fieldName, Type: 'textbox', Provider: { CurrentUser: user } });
  }

  it("REGRESSION: hides an IS-A child's field that its parent denies, though the child's own flag is off", () => {
    const f = renderIsAChildAs('Description', [INTERN_ROLE_ID]);
    expect(f.componentInstance.IsFieldReadableByUser).toBe(false);
    expect(query(f, '.mj-forms-field')).toBeNull();
  });

  it("REGRESSION: marks an IS-A child's field read-only when its parent denies the update", () => {
    const f = renderIsAChildAs('Notes', [INTERN_ROLE_ID]);
    expect(f.componentInstance.IsFieldReadableByUser).toBe(true);
    expect(f.componentInstance.IsFieldWritableByUser).toBe(false);
  });

  it("renders an IS-A child's field normally for a role the parent allows", () => {
    const f = renderIsAChildAs('Description', [HR_ROLE_ID]);
    expect(text(f, '.mj-forms-field-value')).toBe('secret');
    expect(f.componentInstance.IsFieldWritableByUser).toBe(true);
  });
});

describe('a server-reported validation error paints the field the way a local one does', () => {
  /**
   * A `ValidateAsync()` refusal runs on the SERVER; the client cannot recompute it. It reaches the
   * form as `FormContext.validationErrors` after the failed save — the same channel a local
   * `Validate()` refusal uses. The gotcha this pins: `FieldErrors` used to return only the field's
   * own local validation once the field was touched, so an error the server reported for the very
   * field the user had just typed in never showed. `validationRevision` fixes the tie-break — an edit
   * made BEFORE the failure must not hide it, an edit made AFTER it addresses it.
   */
  const ERROR_CLASS = 'mj-forms-field--has-error';
  const MESSAGE = '.mj-forms-field-validation--error';
  const SERVER_MESSAGE = 'Widget Name "Gadget" is already registered to another tenant.';
  const serverError = () => new ValidationErrorInfo('Name', SERVER_MESSAGE, 'Gadget');
  const failed = (revision: number, errors: ValidationErrorInfo[] = [serverError()]) => ({ showValidation: true, validationErrors: errors, validationRevision: revision });
  const clean = { showValidation: false, validationErrors: [] as ValidationErrorInfo[], validationRevision: 0 };

  it('an UNTOUCHED field named by the error shows the red border and the message', () => {
    const f = render({ Record: makeWidget(), FieldName: 'Name', Type: 'textbox', EditMode: true, FormContext: failed(1) });
    expect(hasClass(f, '.mj-forms-field', ERROR_CLASS)).toBe(true);
    expect(text(f, MESSAGE)).toContain(SERVER_MESSAGE);
  });

  it('a field the user edited BEFORE the failed save still shows it (the real gotcha)', () => {
    const f = render({ Record: makeWidget(), FieldName: 'Name', Type: 'textbox', EditMode: true, FormContext: clean });
    typeInto(f, 'input.mj-forms-field-input', 'Gadget');
    f.detectChanges();
    expect(hasClass(f, '.mj-forms-field', ERROR_CLASS), 'precondition: a valid local edit shows nothing').toBe(false);

    // The save fails server-side and the form publishes the refusal under a new revision.
    f.componentRef.setInput('FormContext', failed(1));
    f.detectChanges();

    expect(hasClass(f, '.mj-forms-field', ERROR_CLASS)).toBe(true);
    expect(text(f, MESSAGE)).toContain(SERVER_MESSAGE);
  });

  it('a later valid edit clears it — the user is addressing the error, live validation takes over', () => {
    const f = render({ Record: makeWidget(), FieldName: 'Name', Type: 'textbox', EditMode: true, FormContext: failed(1) });
    expect(hasClass(f, '.mj-forms-field', ERROR_CLASS), 'precondition: shown').toBe(true);

    typeInto(f, 'input.mj-forms-field-input', 'Gadget Mk II');
    f.detectChanges();

    expect(hasClass(f, '.mj-forms-field', ERROR_CLASS)).toBe(false);
    expect(query(f, MESSAGE)).toBeNull();
  });

  it('a later INVALID edit swaps the server message for the live local one', () => {
    const f = render({ Record: makeWidget(), FieldName: 'Name', Type: 'textbox', EditMode: true, FormContext: failed(1) });
    typeInto(f, 'input.mj-forms-field-input', 'x'.repeat(201)); // Name is nvarchar(200) — real BaseEntity.Validate() refuses this
    f.detectChanges();
    expect(hasClass(f, '.mj-forms-field', ERROR_CLASS)).toBe(true);
    expect(text(f, MESSAGE)).toContain('cannot be longer than'); // nvarchar(200) is 100 characters — the number is MJ's, the swap is what is under test
    expect(text(f, MESSAGE)).not.toContain(SERVER_MESSAGE);
  });

  it('a NEW failure after the edit shows again — each failed save is a fresh revision', () => {
    const f = render({ Record: makeWidget(), FieldName: 'Name', Type: 'textbox', EditMode: true, FormContext: failed(1) });
    typeInto(f, 'input.mj-forms-field-input', 'Gadget');
    f.detectChanges();
    expect(hasClass(f, '.mj-forms-field', ERROR_CLASS), 'precondition: cleared by the edit').toBe(false);

    f.componentRef.setInput('FormContext', failed(2));
    f.detectChanges();
    expect(hasClass(f, '.mj-forms-field', ERROR_CLASS)).toBe(true);
  });

  it('an error with no field source paints NO field — it is toast-only', () => {
    const f = render({ Record: makeWidget(), FieldName: 'Name', Type: 'textbox', EditMode: true, FormContext: failed(1, [new ValidationErrorInfo('', 'Record-level refusal', null)]) });
    expect(hasClass(f, '.mj-forms-field', ERROR_CLASS)).toBe(false);
    expect(query(f, MESSAGE)).toBeNull();
  });

  it('an error naming a DIFFERENT field does not paint this one', () => {
    const f = render({ Record: makeWidget(), FieldName: 'Description', Type: 'textbox', EditMode: true, FormContext: failed(1) });
    expect(hasClass(f, '.mj-forms-field', ERROR_CLASS)).toBe(false);
  });

  it('a FormContext without a revision (older hosts) still behaves: untouched shows, touched-after clears', () => {
    const f = render({ Record: makeWidget(), FieldName: 'Name', Type: 'textbox', EditMode: true, FormContext: { showValidation: true, validationErrors: [serverError()] } });
    expect(hasClass(f, '.mj-forms-field', ERROR_CLASS)).toBe(true);
    typeInto(f, 'input.mj-forms-field-input', 'Gadget Mk II');
    f.detectChanges();
    expect(hasClass(f, '.mj-forms-field', ERROR_CLASS)).toBe(false);
  });
});

/**
 * A contribution can stand in for one field. The panel then draws at the top of the
 * section that held it, so the field itself must not draw at all — in either mode, or the
 * record shows the same value twice, once in a panel and once as an input.
 */
describe('MjFormFieldComponent (DOM) — a field a panel stands in for', () => {
  it('renders nothing when the form context names it', () => {
    const f = render({
      Record: makeWidget(), FieldName: 'Name', Type: 'textbox',
      FormContext: { claimedFieldNames: ['Name'] },
    });
    expect(f.componentInstance.IsClaimedByContribution).toBe(true);
    expect(text(f, '.mj-forms-field')).toBe('');
  });

  it('still renders in edit mode, where ShouldHideField alone would not hide it', () => {
    const f = render({
      Record: makeWidget(), FieldName: 'Name', Type: 'textbox', EditMode: true,
      FormContext: { claimedFieldNames: ['Name'] },
    });
    expect(queryAll(f, 'input').length).toBe(0);
  });

  it('leaves every other field alone', () => {
    const f = render({
      Record: makeWidget(), FieldName: 'Name', Type: 'textbox',
      FormContext: { claimedFieldNames: ['Description'] },
    });
    expect(f.componentInstance.IsClaimedByContribution).toBe(false);
    expect(query(f, '.mj-forms-field')).not.toBeNull();
  });

  it('carries its name and label on the element, so a form can be read from the DOM', () => {
    const f = render({ Record: makeWidget(), FieldName: 'Name', Type: 'textbox' });
    // The fixture's own root IS the component host, so the bindings land there.
    const host = f.nativeElement as HTMLElement;
    expect(host.getAttribute('data-field-name')).toBe('Name');
    expect(host.getAttribute('data-field-label')).toBe('Widget Name');
  });
});

/**
 * golive #255 — a field tells the section it renders inside about itself through the injector,
 * because the section's content query cannot see a field declared in a child component's view.
 * The panel's half (counting and owning such a field) is in collapsible-panel.component.dom.test.ts;
 * this pins the field's half: register on construction, withdraw on destroy, and do neither when
 * no section is in scope.
 */
describe('MjFormFieldComponent — declaring itself to its section', () => {
  function spyHost(): FormSectionFieldHost {
    return { RegisterField: vi.fn(), UnregisterField: vi.fn(), NotifyFieldChanged: vi.fn() };
  }

  it('registers with the enclosing FORM_SECTION_FIELD_HOST as soon as it is constructed', () => {
    const host = spyHost();
    const f = renderComponentFixture(MjFormFieldComponent, {
      declarations: [MjFormFieldComponent],
      imports: [CommonModule, StubMarkdownComponent, StubCodeEditorComponent, StubSafeRichHtmlPipe, StubFieldOverrideBadgeComponent],
      providers: [{ provide: FORM_SECTION_FIELD_HOST, useValue: host }],
      inputs: { Record: makeWidget(), FieldName: 'Name', Type: 'textbox' },
    });
    expect(host.RegisterField).toHaveBeenCalledTimes(1);
    expect(host.RegisterField).toHaveBeenCalledWith(f.componentInstance);
    expect(f.componentInstance.HostElement).toBe(f.nativeElement);
    expect(host.UnregisterField).not.toHaveBeenCalled();
  });

  it('tells the section when its inputs change, since the section may already have been checked', () => {
    const host = spyHost();
    const f = renderComponentFixture(MjFormFieldComponent, {
      declarations: [MjFormFieldComponent],
      imports: [CommonModule, StubMarkdownComponent, StubCodeEditorComponent, StubSafeRichHtmlPipe, StubFieldOverrideBadgeComponent],
      providers: [{ provide: FORM_SECTION_FIELD_HOST, useValue: host }],
      inputs: { Record: makeWidget(), FieldName: 'Name', Type: 'textbox' },
    });
    const afterRender = vi.mocked(host.NotifyFieldChanged).mock.calls.length;
    expect(afterRender).toBeGreaterThan(0);
    f.componentRef.setInput('EditMode', true);
    f.detectChanges();
    expect(vi.mocked(host.NotifyFieldChanged).mock.calls.length).toBe(afterRender + 1);
    expect(host.NotifyFieldChanged).toHaveBeenLastCalledWith(f.componentInstance);
  });

  it('stays quiet when only the FormContext object identity changes, since the form rebuilds it every pass', () => {
    const host = spyHost();
    const f = renderComponentFixture(MjFormFieldComponent, {
      declarations: [MjFormFieldComponent],
      imports: [CommonModule, StubMarkdownComponent, StubCodeEditorComponent, StubSafeRichHtmlPipe, StubFieldOverrideBadgeComponent],
      providers: [{ provide: FORM_SECTION_FIELD_HOST, useValue: host }],
      inputs: { Record: makeWidget(), FieldName: 'Name', Type: 'textbox', FormContext: { showValidation: false, validationRevision: 0 } },
    });
    const afterRender = vi.mocked(host.NotifyFieldChanged).mock.calls.length;

    f.componentRef.setInput('FormContext', { showValidation: false, validationRevision: 0 });
    f.detectChanges();
    expect(vi.mocked(host.NotifyFieldChanged).mock.calls.length, 'same content, new object').toBe(afterRender);

    f.componentRef.setInput('FormContext', { showValidation: true, validationRevision: 1 });
    f.detectChanges();
    expect(vi.mocked(host.NotifyFieldChanged).mock.calls.length, 'a failed save publishes').toBe(afterRender + 1);
  });

  it('withdraws on destroy', () => {
    const host = spyHost();
    const f = renderComponentFixture(MjFormFieldComponent, {
      declarations: [MjFormFieldComponent],
      imports: [CommonModule, StubMarkdownComponent, StubCodeEditorComponent, StubSafeRichHtmlPipe, StubFieldOverrideBadgeComponent],
      providers: [{ provide: FORM_SECTION_FIELD_HOST, useValue: host }],
      inputs: { Record: makeWidget(), FieldName: 'Name', Type: 'textbox' },
    });
    f.destroy();
    expect(host.UnregisterField).toHaveBeenCalledWith(f.componentInstance);
  });

  it('renders normally with no section in scope — the token is optional', () => {
    const f = render({ Record: makeWidget(), FieldName: 'Name', Type: 'textbox' });
    expect(text(f, '.mj-forms-field-value')).toBe('Gadget');
  });
});

/**
 * A person's edit reaches the form through the `FormFieldEditCoordinator` that
 * `mj-record-form-container` provides; it starts the entry-time duplicate check on a new record.
 */
describe('MjFormFieldComponent — reporting edits to the form', () => {
  function renderWithEdits(inputs: Record<string, unknown>): { fixture: ComponentFixture<MjFormFieldComponent>; edits: FormFieldEdit[] } {
    const coordinator = new FormFieldEditCoordinator();
    const edits: FormFieldEdit[] = [];
    coordinator.Edited$.subscribe((edit) => edits.push(edit));
    const fixture = renderComponentFixture(MjFormFieldComponent, {
      declarations: [MjFormFieldComponent],
      imports: [CommonModule, StubMarkdownComponent, StubCodeEditorComponent, StubSafeRichHtmlPipe, StubFieldOverrideBadgeComponent],
      providers: [{ provide: FormFieldEditCoordinator, useValue: coordinator }],
      inputs,
    });
    return { fixture, edits };
  }

  it('reports each edit a person makes, by field name', () => {
    const { fixture, edits } = renderWithEdits({ Record: makeWidget(), FieldName: 'Name', Type: 'textbox', EditMode: true });

    typeInto(fixture, 'input.mj-forms-field-input', 'Gizmo');

    expect(edits).toEqual([{ FieldName: 'Name' }]);
  });

  it('reports nothing when only its inputs change', () => {
    const { fixture, edits } = renderWithEdits({ Record: makeWidget(), FieldName: 'Name', Type: 'textbox' });

    fixture.componentRef.setInput('EditMode', true);
    fixture.detectChanges();

    expect(edits).toEqual([]);
  });
});

describe('MjFormFieldComponent — deprecated and disabled fields', () => {
  it('hides a Deprecated field and does not read its value via Record.Get()', () => {
    const record = makeWidget();
    const fieldInfo = record.EntityInfo.Fields.find(f => f.Name === 'Description')!;
    Object.defineProperty(fieldInfo, 'Status', { value: 'Deprecated', configurable: true });
    const getSpy = vi.spyOn(record, 'Get');

    const f = render({ Record: record, FieldName: 'Description', Type: 'textbox' });
    expect(f.componentInstance.IsFieldDeprecatedOrDisabled).toBe(true);
    expect(f.componentInstance.ShouldHideField).toBe(true);
    expect(query(f, '.mj-forms-field')).toBeNull();
    expect(getSpy).not.toHaveBeenCalledWith('Description');
  });
});

describe('MjFormFieldComponent — inline in-app link chips (DOM)', () => {
  /** Metadata fake: an entity whose PK is NOT named `ID`, plus one application. */
  function linkProvider(): IMetadataProvider {
    const accounts = { Name: 'Accounts', DisplayNameOrName: 'Accounts', Icon: 'fa-solid fa-building', PrimaryKeys: [{ Name: 'AccountID' }] };
    return {
      EntityByName: (name: string) => (name === 'Accounts' ? accounts : undefined),
      Entities: [],
      Applications: [{ ID: 'app-1', Name: 'Inbox', Path: 'inbox', Icon: 'fa-solid fa-inbox' }],
    } as unknown as IMetadataProvider;
  }
  const REC = SerializeRecordLinkToken('Accounts', 'Acme', { AccountID: 'a1' });
  const APP = SerializeAppLinkToken({ AppNameOrID: 'Inbox', NavItemName: 'Calendar', Label: 'Calendar' })!;

  function renderLinks(value: string, inputs: Record<string, unknown> = {}) {
    const f = render({ Record: makeWidget({ Description: value }), FieldName: 'Description', Type: 'textarea', Provider: linkProvider(), ...inputs });
    const nav: FormNavigationEvent[] = [];
    f.componentInstance.Navigate.subscribe((e: FormNavigationEvent) => nav.push(e));
    return { f, nav };
  }

  it('read mode renders tokens as chips and keeps the surrounding text', () => {
    const { f } = renderLinks(`See ${REC} then ${APP}`);
    expect(queryAll(f, '.mj-ilink-chip')).toHaveLength(2);
    expect(text(f, '.mj-forms-field-value--inline-links')?.replace(/\s+/g, ' ').trim()).toBe('See Acme then Calendar');
  });

  it('record chip activation bubbles a router-free record Navigate event with the real PK', () => {
    const { f, nav } = renderLinks(`See ${REC}`);
    (query(f, '.mj-ilink-chip') as HTMLElement).click();
    expect(nav).toHaveLength(1);
    expect(nav[0].Kind).toBe('record');
    if (nav[0].Kind === 'record') {
      expect(nav[0].EntityName).toBe('Accounts');
      expect(nav[0].PrimaryKey.KeyValuePairs).toEqual([{ FieldName: 'AccountID', Value: 'a1' }]);
      expect(nav[0].OpenInNewTab).toBeUndefined();
    }
  });

  it('dialog / slide-in forms (EnableRecordLinks off) render chips inert — no Navigate', () => {
    const { f, nav } = renderLinks(`See ${REC}`, { FormContext: { enableRecordLinks: false } });
    const chip = query(f, '.mj-ilink-chip') as HTMLElement;
    expect(chip).toBeTruthy();
    chip.click();
    expect(nav).toHaveLength(0);
    expect(chip.getAttribute('role')).toBeNull();
  });

  it('hosts that cannot route app navigation (enableAppLinks=false) render app chips inert', () => {
    const { f, nav } = renderLinks(`${APP} ${REC}`, { FormContext: { enableAppLinks: false } });
    const [appChip, recChip] = queryAll(f, '.mj-ilink-chip') as HTMLElement[];
    appChip.click();
    expect(nav).toHaveLength(0);
    expect(appChip.getAttribute('role')).toBeNull();
    recChip.click();
    expect(nav.map(n => n.Kind)).toEqual(['record']);
  });

  it('a linked record label containing HTML / Markdown never flips the field into rich rendering', () => {
    const hostile = SerializeRecordLinkToken('Accounts', '<b>Acme</b> <i>Corp</i> [docs](https://x.example)', { AccountID: 'a1' });
    const { f } = renderLinks(`Note ${hostile}`);
    expect(query(f, 'mj-inline-link-text')).not.toBeNull();
    expect(query(f, '.mj-ilink-chip b')).toBeNull();
    expect(text(f, '.mj-ilink-chip__label')).toContain('<b>Acme</b>');
  });

  it('an auto-detected field with Markdown around chips still renders the chips (not raw tokens)', () => {
    const md = `## Notes\n\n- **bold** item\n\nSee ${REC} and [docs](https://x.example)`;
    const f = render({ Record: makeWidget({ TemplateText: md }), FieldName: 'TemplateText', Type: 'textarea', Provider: linkProvider() });
    expect(f.componentInstance.RichTextMode).toBe('plain');
    expect(query(f, 'mj-markdown')).toBeNull();
    expect(queryAll(f, '.mj-ilink-chip')).toHaveLength(1);
  });

  it('auto-detected HTML with a token keeps the sanitized HTML renderer', () => {
    const html = `<div><p>Hello <b>team</b></p><p>See ${REC}</p></div>`;
    const f = render({ Record: makeWidget({ TemplateText: html }), FieldName: 'TemplateText', Type: 'textarea', Provider: linkProvider() });
    expect(f.componentInstance.RichTextMode).toBe('html');
    expect(query(f, 'mj-inline-link-text')).toBeNull();
  });

  it('code fields never chipify tokens', () => {
    const f = render({ Record: makeWidget({ Description: `x ${REC}` }), FieldName: 'Description', Type: 'code', Provider: linkProvider() });
    expect(query(f, 'mj-inline-link-text')).toBeNull();
  });

  it('@ in a CRLF textarea hands the correct raw offset to the chip editor', () => {
    const { f } = renderLinks('line1\r\nline2 ', { EditMode: true });
    const area = query(f, 'textarea.mj-forms-field-input--textarea') as HTMLTextAreaElement;
    area.setSelectionRange(12, 12); // textarea.value normalizes \r\n → \n (length 12)
    area.dispatchEvent(new KeyboardEvent('keydown', { key: '@', bubbles: true, cancelable: true }));
    f.detectChanges();
    const editor = f.debugElement.query((d) => d.name === 'mj-inline-link-editor').componentInstance as MjInlineLinkEditorComponent;
    editor.OnPicked(REC);
    expect(f.componentInstance.Record.Get('Description')).toBe(`line1\r\nline2 ${REC} `);
  });

  it('app chip activation bubbles an app Navigate event (host routes via NavigationService)', () => {
    const { f, nav } = renderLinks(APP);
    (query(f, '.mj-ilink-chip') as HTMLElement).click();
    expect(nav).toEqual([{ Kind: 'app', AppNameOrID: 'Inbox', NavItemName: 'Calendar', QueryParams: undefined }]);
  });

  it('InlineLinks="off" shows the raw stored text', () => {
    const { f } = renderLinks(`See ${REC}`, { InlineLinks: 'off' });
    expect(query(f, '.mj-ilink-chip')).toBeNull();
    expect(text(f, '.mj-forms-field-value')).toContain('"type":"record"');
  });

  it('edit mode uses the chip editor when the value already holds tokens, and edits write through', () => {
    const { f } = renderLinks(`See ${REC}`, { EditMode: true });
    expect(query(f, 'textarea.mj-forms-field-input--textarea')).toBeNull();
    const surface = query(f, '[data-testid="form-field-Description"]') as HTMLElement;
    expect(surface.getAttribute('role')).toBe('textbox');
    expect(surface.querySelectorAll('.mj-ilink-chip')).toHaveLength(1);
    const editor = f.debugElement.query((d) => d.name === 'mj-inline-link-editor').componentInstance as MjInlineLinkEditorComponent;
    editor.ValueChange.emit(`Saw ${REC}`);
    expect(f.componentInstance.Record.Get('Description')).toBe(`Saw ${REC}`);
  });

  it('edit mode keeps the plain textarea clean when unfocused and reveals a focus-only corner @ trigger (zero bottom hint bar)', () => {
    const { f } = renderLinks('plain notes', { EditMode: true });
    const area = query(f, 'textarea.mj-forms-field-input--textarea') as HTMLTextAreaElement;
    expect(area).not.toBeNull();
    expect(query(f, 'mj-inline-link-editor')).toBeNull();
    expect(query(f, '.mj-ilink-editor__toolbar')).toBeNull();
    expect(query(f, '.mj-ilink-editor__hint')).toBeNull();
    expect(query(f, '[data-testid="form-field-link-Description"]')).toBeNull();

    area.dispatchEvent(new FocusEvent('focus'));
    f.detectChanges();
    const trigger = query(f, '[data-testid="form-field-link-Description"]') as HTMLButtonElement | null;
    expect(trigger).not.toBeNull();
    expect(trigger?.getAttribute('title')).toBe('Link a record or app (@)');
    expect(trigger?.getAttribute('aria-label')).toBe('Link a record or app (@)');
    expect(trigger?.textContent?.trim()).toBe('');

    area.dispatchEvent(new FocusEvent('blur'));
    f.detectChanges();
    expect(query(f, '[data-testid="form-field-link-Description"]')).toBeNull();

    area.dispatchEvent(new FocusEvent('focus'));
    f.detectChanges();
    (query(f, '[data-testid="form-field-link-Description"]') as HTMLButtonElement).click();
    f.detectChanges();
    expect(query(f, 'textarea.mj-forms-field-input--textarea')).toBeNull();
    expect(query(f, '.mj-ilink-editor__toolbar')).toBeNull();
    expect(query(f, '.mj-ilink-editor__hint')).toBeNull();
    expect(document.querySelector('mj-inline-link-picker')).not.toBeNull(); // portaled to <body>
  });

  it('the corner @ trigger appends the pick when the textarea is not activeElement (does not prepend at offset 0)', () => {
    const { f } = renderLinks('plain notes', { EditMode: true });
    const area = query(f, 'textarea.mj-forms-field-input--textarea') as HTMLTextAreaElement;
    area.dispatchEvent(new FocusEvent('focus'));
    f.detectChanges();
    (query(f, '[data-testid="form-field-link-Description"]') as HTMLButtonElement).click();
    f.detectChanges();
    const editor = f.debugElement.query((d) => d.name === 'mj-inline-link-editor').componentInstance as MjInlineLinkEditorComponent;
    editor.OnPicked(REC);
    expect(f.componentInstance.Record.Get('Description')).toBe(`plain notes ${REC} `);
  });

  it('typing @ at a word start in the textarea switches to the chip editor with the picker open', () => {
    const { f } = renderLinks('hello ', { EditMode: true });
    const area = query(f, 'textarea.mj-forms-field-input--textarea') as HTMLTextAreaElement;
    area.setSelectionRange(6, 6);
    const ev = new KeyboardEvent('keydown', { key: '@', bubbles: true, cancelable: true });
    area.dispatchEvent(ev);
    f.detectChanges();
    expect(ev.defaultPrevented).toBe(true);
    expect(document.querySelector('mj-inline-link-picker')).not.toBeNull(); // portaled to <body>
  });

  it('@ inside a word (an email) leaves the textarea alone', () => {
    const { f } = renderLinks('bob', { EditMode: true });
    const area = query(f, 'textarea.mj-forms-field-input--textarea') as HTMLTextAreaElement;
    area.setSelectionRange(3, 3);
    const ev = new KeyboardEvent('keydown', { key: '@', bubbles: true, cancelable: true });
    area.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);
    expect(query(f, 'mj-inline-link-editor')).toBeNull();
  });

  it('InlineLinks="off" hides the corner @ trigger even on focus in edit mode', () => {
    const { f } = renderLinks('plain', { EditMode: true, InlineLinks: 'off' });
    const area = query(f, 'textarea.mj-forms-field-input--textarea') as HTMLTextAreaElement;
    expect(area).not.toBeNull();
    area.dispatchEvent(new FocusEvent('focus'));
    f.detectChanges();
    expect(query(f, '[data-testid="form-field-link-Description"]')).toBeNull();
  });

  it('InlineLinks="always" uses the chip editor even without tokens', () => {
    const { f } = renderLinks('plain', { EditMode: true, InlineLinks: 'always' });
    expect(query(f, 'mj-inline-link-editor')).not.toBeNull();
  });
});

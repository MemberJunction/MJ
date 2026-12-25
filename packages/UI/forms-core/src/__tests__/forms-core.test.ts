import { describe, it, expect } from 'vitest';
import {
  ANCHORED_SLOTS,
  BeforeSaveFormEventArgs,
  ClassifySectionByCount,
  CoerceFieldValue,
  ComputeFieldLinkHref,
  ComputeSectionIndicator,
  DIALOG_FORM_CONFIG_SPEC,
  FilterHiddenByKey,
  FilterSectionsBySearch,
  FormatDateInputValue,
  FormatFieldValue,
  IsFieldValueEmpty,
  IsSafeCssColor,
  IsFormSectionVisible,
  MergeFieldValidationResults,
  ResolveChromeLayoutMode,
  ResolveFormCollapsibleSections,
  ResolveFormEnableRecordLinks,
  ResolveFormShowRelatedEntities,
  ResolveFormShowToolbar,
  ResolveFormToolbarConfig,
  ResolveFormWidthMode,
  SLIDEIN_FORM_CONFIG_SPEC,
  SlotDisplayOrder,
  SortFormSections,
  TAB_FORM_CONFIG_SPEC,
  ToFormSectionKey,
  type FormFieldSchema,
  type FormSectionSchema,
} from '../index.js';

function makeField(overrides: Partial<FormFieldSchema> = {}): FormFieldSchema {
  return {
    Name: 'Amount',
    DisplayName: 'Amount',
    EditorKind: 'textbox',
    Required: false,
    AllowsNull: true,
    ReadOnly: false,
    Hidden: false,
    IsPrimaryKey: false,
    IsVirtual: false,
    IsSystem: false,
    ColumnSpan: 1,
    DefaultInView: true,
    Sequence: 1,
    LinkType: null,
    ...overrides,
  };
}

describe('@memberjunction/forms-core', () => {
  describe('field formatting, coercion, and links', () => {
    it('detects empty values accurately', () => {
      expect(IsFieldValueEmpty(null)).toBe(true);
      expect(IsFieldValueEmpty(undefined)).toBe(true);
      expect(IsFieldValueEmpty('   ')).toBe(true);
      expect(IsFieldValueEmpty(0)).toBe(false);
      expect(IsFieldValueEmpty(false)).toBe(false);
      expect(IsFieldValueEmpty('ok')).toBe(false);
    });

    it('formats currency, dropdown, checkbox, and fk values', () => {
      expect(FormatFieldValue(makeField({ EditorKind: 'currency', CurrencySymbol: '$', DecimalPlaces: 2 }), 1250.5)).toContain('$');
      expect(FormatFieldValue(makeField({ EditorKind: 'checkbox' }), true)).toBe('Yes');
      expect(FormatFieldValue(makeField({ EditorKind: 'checkbox' }), false)).toBe('No');
      expect(
        FormatFieldValue(
          makeField({
            EditorKind: 'dropdown',
            Options: [{ Value: 'A', Label: 'Active' }],
          }),
          'A',
        ),
      ).toBe('Active');
      expect(
        FormatFieldValue(makeField({ EditorKind: 'fk-autocomplete' }), 'uuid-1', 'Acme Corp'),
      ).toBe('Acme Corp');
    });

    it('coerces numbers, checkboxes, dates, and nullable blanks', () => {
      expect(CoerceFieldValue(makeField({ EditorKind: 'number' }), '42.5')).toBe(42.5);
      expect(CoerceFieldValue(makeField({ EditorKind: 'currency' }), '$1,234.50')).toBe(1234.5);
      expect(CoerceFieldValue(makeField({ EditorKind: 'number' }), '')).toBeNull();
      expect(CoerceFieldValue(makeField({ EditorKind: 'checkbox' }), 'true')).toBe(true);
      expect(CoerceFieldValue(makeField({ EditorKind: 'checkbox' }), 'false')).toBe(false);
      const coercedDate = CoerceFieldValue(makeField({ EditorKind: 'date' }), '2026-05-10');
      expect(coercedDate instanceof Date).toBe(true);
      expect(FormatDateInputValue(new Date(2026, 4, 10, 9, 5), 'date')).toBe('2026-05-10');
      expect(FormatDateInputValue(new Date(2026, 4, 10, 9, 5), 'datetime')).toBe('2026-05-10T09:05');
    });

    it('computes safe hrefs and rejects javascript: URLs', () => {
      expect(ComputeFieldLinkHref(makeField({ LinkType: 'email' }), 'a@b.com')).toBe('mailto:a@b.com');
      expect(ComputeFieldLinkHref(makeField({ LinkType: 'url' }), 'example.com')).toBe('https://example.com');
      expect(ComputeFieldLinkHref(makeField({ LinkType: 'url' }), 'javascript:alert(1)')).toBeNull();
      expect(ComputeFieldLinkHref(makeField({ LinkType: 'phone' }), '+1 555-0100')).toBe('tel:+1 555-0100');
      expect(ComputeFieldLinkHref(makeField({ LinkType: 'email' }), 'a@b.com?cc=evil@x.com')).toBeNull();
      expect(IsSafeCssColor('#0076b6')).toBe(true);
      expect(IsSafeCssColor('url(https://evil.test/p.gif)')).toBe(false);
    });

    it('preserves calendar date without UTC off-by-one shift and enforces strict numeric & nullable string coercion', () => {
      const dateField = makeField({ EditorKind: 'date' });
      expect(FormatDateInputValue('2026-12-23', 'date')).toBe('2026-12-23');
      const coerced = CoerceFieldValue(dateField, '2026-12-23') as Date;
      expect(coerced.getUTCFullYear()).toBe(2026);
      expect(coerced.getUTCMonth()).toBe(11);
      expect(coerced.getUTCDate()).toBe(23);
      expect(FormatDateInputValue(coerced, 'date')).toBe('2026-12-23');
      expect(CoerceFieldValue(makeField({ EditorKind: 'number' }), '12abc')).toBeNull();
      expect(CoerceFieldValue(makeField({ EditorKind: 'textbox', AllowsNull: true }), '   ')).toBeNull();
      expect(CoerceFieldValue(makeField({ EditorKind: 'textbox', AllowsNull: false }), '   ')).toBe('');
    });
  });

  describe('form config resolution', () => {
    it('resolves preset defaults and overrides', () => {
      expect(ResolveFormShowToolbar(TAB_FORM_CONFIG_SPEC)).toBe(true);
      expect(ResolveFormShowToolbar(DIALOG_FORM_CONFIG_SPEC)).toBe(false);
      expect(ResolveFormShowRelatedEntities(SLIDEIN_FORM_CONFIG_SPEC)).toBe(false);
      expect(ResolveFormWidthMode(SLIDEIN_FORM_CONFIG_SPEC)).toBe('full-width');
      expect(ResolveFormCollapsibleSections({ CollapsibleSections: false })).toBe(false);
      expect(ResolveFormEnableRecordLinks(DIALOG_FORM_CONFIG_SPEC)).toBe(false);
      expect(
        ResolveFormToolbarConfig({ ShowDeleteButton: true, ShowEditButton: true }, { ShowDeleteButton: false }),
      ).toEqual({ ShowDeleteButton: false, ShowEditButton: true });
    });

    it('evaluates section visibility allow-list over deny-list', () => {
      expect(
        IsFormSectionVisible('orders', true, { ShowRelatedEntities: false }),
      ).toBe(false);
      expect(
        IsFormSectionVisible('details', false, {
          VisibleSectionKeys: ['details'],
          HiddenSectionKeys: ['details'],
        }),
      ).toBe(true);
      expect(
        IsFormSectionVisible('billing', false, {
          HiddenSectionKeys: ['billing'],
        }),
      ).toBe(false);
    });
  });

  describe('placement, chrome, validation merge, and events', () => {
    it('orders slots deterministically and supports higher sortKey first', () => {
      expect(SlotDisplayOrder('header')).toBeLessThan(SlotDisplayOrder('before-fields'));
      expect(SlotDisplayOrder('after-fields', 10)).toBeLessThan(SlotDisplayOrder('after-fields', 0));
      expect(ANCHORED_SLOTS.has('after-fields')).toBe(true);
      expect(ANCHORED_SLOTS.has('header')).toBe(false);
    });

    it('merges panel validation preserving base errors first', () => {
      const merged = MergeFieldValidationResults(
        { Success: false, Errors: [{ Source: 'Name', Message: 'Required', Type: 'Failure' }] },
        [{ Success: false, Errors: [{ Source: 'PanelA', Message: 'Bad total', Type: 'Failure' }] }],
      );
      expect(merged.Success).toBe(false);
      expect(merged.Errors.map((e) => e.Source)).toEqual(['Name', 'PanelA']);
    });

    it('filters hidden items and computes section indicators', () => {
      const items = [{ Id: 'a' }, { Id: 'b' }];
      expect(FilterHiddenByKey(items, ['a'], (i) => i.Id)).toEqual([{ Id: 'b' }]);
      expect(FilterHiddenByKey(items, [], (i) => i.Id)).toBe(items);

      const indicator = ComputeSectionIndicator({
        SectionKey: 'details',
        FieldNames: ['Name', 'Email'],
        DirtyFieldNames: new Set(['Name']),
        RequiredEmptyFieldNames: new Set(['Email']),
        FilledFieldNames: new Set(['Name']),
        Errors: [{ Source: 'Email', Message: 'Missing', Type: 'Failure' }],
      });
      expect(indicator.DirtyCount).toBe(1);
      expect(indicator.ErrorCount).toBe(1);
      expect(indicator.RequiredEmptyCount).toBe(1);
    });

    it('resolves chrome layout, search filtering, sorting, and cancellable events', () => {
      expect(ResolveChromeLayoutMode({ SectionCount: 6 })).toBe('left-nav');
      expect(ResolveChromeLayoutMode({ SectionCount: 6, IsNarrowViewport: true })).toBe('accordion');
      expect(ClassifySectionByCount(0, 'more')).toBe('more');
      expect(ClassifySectionByCount(3, 'hide')).toBe('visible');
      expect(ToFormSectionKey('Contact Information & Links')).toBe('contactInformationLinks');

      const sections: FormSectionSchema[] = [
        {
          Key: 'b',
          Name: 'Billing',
          Order: 2,
          DefaultExpanded: true,
          Variant: 'fields',
          Fields: [makeField({ Name: 'Total', DisplayName: 'Invoice Total' })],
        },
        {
          Key: 'a',
          Name: 'General',
          Order: 1,
          DefaultExpanded: true,
          Variant: 'fields',
          Fields: [makeField({ Name: 'Name', DisplayName: 'Full Name' })],
        },
      ];
      expect(SortFormSections(sections).map((s) => s.Key)).toEqual(['a', 'b']);
      expect(FilterSectionsBySearch(sections, 'invoice').map((s) => s.Key)).toEqual(['b']);

      const ev = new BeforeSaveFormEventArgs(true);
      expect(ev.Cancel).toBe(false);
      ev.Cancel = true;
      expect(ev.Cancel).toBe(true);
    });
  });
});

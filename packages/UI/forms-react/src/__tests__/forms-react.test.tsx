import { StrictMode } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import {
  BaseEntity,
  EntityFieldInfo,
  EntityFieldTSType,
  EntityInfo,
  EntityPermissionType,
  RunView,
  type IMetadataProvider,
} from '@memberjunction/core';
import { ValidationResult, ValidationErrorInfo, ValidationErrorType } from '@memberjunction/global';
import type { DeclarativeFormContribution } from '@memberjunction/forms-core';
import { EntityForm } from '../index.js';

function makeMockField(overrides: Partial<EntityFieldInfo>): EntityFieldInfo {
  return {
    Name: 'Name',
    DisplayName: 'Name',
    DisplayNameOrName: overrides.DisplayName ?? overrides.Name ?? 'Name',
    Description: null,
    Category: 'Overview',
    Type: 'nvarchar',
    Length: 100,
    MaxLength: 100,
    Scale: 0,
    AllowsNull: true,
    IsPrimaryKey: false,
    IsNameField: false,
    IsVirtual: false,
    IsSpecialDateField: false,
    IsSpecialUserAuditField: false,
    AllowUpdateAPI: true,
    ReadOnly: false,
    DefaultInView: true,
    Sequence: 1,
    TSType: EntityFieldTSType.String,
    ExtendedType: null,
    CodeType: null,
    RelatedEntity: null,
    RelatedEntityFieldName: null,
    RelatedEntityNameFieldMap: null,
    RelatedEntityFilter: null,
    RelatedEntityOrderBy: null,
    EntityFieldValues: [],
    HasFieldPermissions: false,
    GetUserFieldPermissions: () => ({ CanRead: true, CanUpdate: true, CanCreate: true }),
    ...overrides,
  } as unknown as EntityFieldInfo;
}

function buildTestFixtures() {
  const pk = makeMockField({ Name: 'CheeseKey', DisplayName: 'Cheese Key', IsPrimaryKey: true, AllowUpdateAPI: false, ReadOnly: true, Sequence: 1 });
  const name = makeMockField({ Name: 'Name', DisplayName: 'Cheese Name', IsNameField: true, AllowsNull: false, Sequence: 2 });
  const price = makeMockField({ Name: 'Price', DisplayName: 'Unit Price', Category: 'Pricing', Type: 'money', TSType: EntityFieldTSType.Number, Scale: 2, Sequence: 3 });
  const origin = makeMockField({ Name: 'RegionID', DisplayName: 'Region', RelatedEntity: 'Regions', RelatedEntityFieldName: 'RegionKey', RelatedEntityNameFieldMap: 'RegionName', Sequence: 4 });

  const regionEntity = {
    ID: 'dddddddd-dddd-dddd-dddd-dddddddddddd',
    Name: 'Regions',
    DisplayNameOrName: 'Regions',
    FirstPrimaryKey: makeMockField({ Name: 'RegionKey', IsPrimaryKey: true }),
    NameField: makeMockField({ Name: 'Name', IsNameField: true, DefaultInView: true }),
    Fields: [
      makeMockField({ Name: 'RegionKey', IsPrimaryKey: true }),
      makeMockField({ Name: 'Name', IsNameField: true, DefaultInView: true }),
    ],
  } as unknown as EntityInfo;

  const entityInfo = {
    ID: 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee',
    Name: 'Cheeses',
    DisplayNameOrName: 'Cheeses',
    EnableFieldLevelSecurity: false,
    AllowCreateAPI: true,
    AllowUpdateAPI: true,
    AllowDeleteAPI: true,
    Fields: [pk, name, price, origin],
    PrimaryKeys: [pk],
    FirstPrimaryKey: pk,
    NameField: name,
    RelatedEntities: [],
  } as unknown as EntityInfo;

  const values: Record<string, unknown> = {
    CheeseKey: 'ch-1',
    Name: 'Brie de Meaux',
    Price: 24.5,
    RegionID: 'reg-1',
    RegionName: 'Ile-de-France',
  };
  const original: Record<string, unknown> = { ...values };

  const record = {
    EntityInfo: entityInfo,
    IsSaved: true,
    get Dirty() {
      return Object.keys(values).some((k) => !Object.is(values[k], original[k]));
    },
    get Fields() {
      return entityInfo.Fields.map((f) => ({
        Name: f.Name,
        Dirty: !Object.is(values[f.Name], original[f.Name]),
        Value: values[f.Name],
      }));
    },
    Get: (k: string) => values[k],
    Set: (k: string, v: unknown) => {
      values[k] = v;
    },
    CheckPermissions: (_t: EntityPermissionType) => true,
    Validate: () => {
      const res = new ValidationResult();
      if (!values['Name'] || String(values['Name']).trim().length === 0) {
        res.Success = false;
        res.Errors.push(new ValidationErrorInfo('Name', 'Cheese Name is required', values['Name'], ValidationErrorType.Failure));
      } else {
        res.Success = true;
      }
      return res;
    },
    Save: async () => {
      for (const k of Object.keys(values)) original[k] = values[k];
      return true;
    },
    Revert: () => {
      for (const k of Object.keys(values)) values[k] = original[k];
    },
    Delete: async () => true,
  } as unknown as BaseEntity;

  const provider = {
    CurrentUser: null,
    EntityByName: (n: string) => (n === 'Regions' ? regionEntity : entityInfo),
  } as unknown as IMetadataProvider;

  return { entityInfo, record, provider };
}

describe('@memberjunction/forms-react', () => {
  it('renders metadata-driven EntityForm, KPI contribution, edit/save lifecycle, and X-Ray layer attributes', async () => {
    const { record, provider } = buildTestFixtures();
    const onSaved = vi.fn();
    const onNavigate = vi.fn();

    const contributions: DeclarativeFormContribution[] = [
      {
        Kind: 'kpi-strip',
        Key: 'cheese-kpis',
        Title: 'Cheese Highlights',
        Slot: 'top-area',
        Items: [{ Key: 'price', Label: 'Unit Price', FieldName: 'Price', Tone: 'brand' }],
      },
    ];

    const { container } = render(
      <EntityForm
        Record={record}
        Provider={provider}
        Contributions={contributions}
        OnSaved={onSaved}
        OnNavigate={onNavigate}
      />,
    );

    // Layer X-Ray annotations present
    expect(container.querySelector('[data-mj-ui-layer="L2R"][data-mj-ui-name="EntityForm"]')).not.toBeNull();
    expect(container.querySelector('[data-mj-ui-layer="L1R"][data-mj-ui-name="FormSection"]')).not.toBeNull();
    expect(container.querySelector('[data-mj-ui-layer="L1R"][data-mj-ui-name="FormField"]')).not.toBeNull();

    // KPI strip rendered
    expect(screen.getByRole('region', { name: 'Cheese Highlights' })).toBeTruthy();

    // Clicking FK pill emits OnNavigate
    fireEvent.click(screen.getByTestId('fk-link-RegionID'));
    expect(onNavigate).toHaveBeenCalledWith('Regions', 'reg-1');

    // Enter edit mode, modify field, verify dirty badge, and save
    fireEvent.click(screen.getByTestId('mj-form-edit-btn'));
    const nameInput = screen.getByLabelText(/Cheese Name/i) as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: 'Triple Creme Brie' } });
    expect(screen.getByTestId('mj-form-dirty-badge')).toBeTruthy();

    fireEvent.click(screen.getByTestId('mj-form-save-btn'));
    await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
    expect(record.Get('Name')).toBe('Triple Creme Brie');
  });

  it('surfaces validation banner when required field is cleared and supports FK autocomplete search', async () => {
    const { record, provider } = buildTestFixtures();
    const runViewSpy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn().mockResolvedValue({
        Success: true,
        Results: [{ RegionKey: 'reg-2', Name: 'Normandy' }],
      }),
    } as unknown as RunView);

    render(<EntityForm Record={record} Provider={provider} Mode="edit" />);

    const nameInput = screen.getByLabelText(/Cheese Name/i) as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: '' } });
    fireEvent.click(screen.getByTestId('mj-form-save-btn'));

    await waitFor(() => expect(screen.getByTestId('mj-form-validation-banner')).toBeTruthy());

    // FK autocomplete focus triggers lookup and selection updates record
    const fkInput = screen.getByRole('combobox');
    fireEvent.focus(fkInput);
    const optionBtn = await screen.findByRole('option', { name: 'Normandy' });
    fireEvent.mouseDown(optionBtn);
    expect(record.Get('RegionID')).toBe('reg-2');

    runViewSpy.mockRestore();
  });

  it('operates cleanly inside React 19 StrictMode and renders ReplacesFieldNames field-group contributions', async () => {
    const { record, provider } = buildTestFixtures();
    const onSaved = vi.fn();
    const contributions: DeclarativeFormContribution[] = [
      {
        Kind: 'field-group',
        Key: 'pricing-override',
        Title: 'Custom Pricing Card',
        Slot: 'top-area',
        FieldNames: ['Price'],
        ReplacesFieldNames: ['Price'],
      },
    ];

    render(
      <StrictMode>
        <EntityForm
          Record={record}
          Provider={provider}
          Contributions={contributions}
          OnSaved={onSaved}
        />
      </StrictMode>,
    );

    // Claimed field renders inside custom field-group contribution, not duplicated
    const priceFields = screen.getAllByText('Unit Price');
    expect(priceFields).toHaveLength(1);

    // Edit and save under StrictMode double-effect lifecycle
    fireEvent.click(screen.getByTestId('mj-form-edit-btn'));
    const nameInput = screen.getByLabelText(/Cheese Name/i) as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: 'StrictMode Brie' } });
    fireEvent.click(screen.getByTestId('mj-form-save-btn'));
    await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
    expect(record.Get('Name')).toBe('StrictMode Brie');
  });
});

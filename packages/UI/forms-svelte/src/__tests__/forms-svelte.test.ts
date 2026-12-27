import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { compile } from 'svelte/compiler';
import {
  BaseEntity,
  EntityFieldInfo,
  EntityFieldTSType,
  EntityInfo,
  EntityPermissionType,
  type IMetadataProvider,
} from '@memberjunction/core';
import { ValidationResult } from '@memberjunction/global';
import {
  CreateMJFieldState,
  CreateMJFormChromeState,
  CreateMJFormState,
} from '../index.js';

const PACKAGE_ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..');

function makeEntityAndRecord(): { entityInfo: EntityInfo; record: BaseEntity; provider: IMetadataProvider } {
  const pkField = {
    Name: 'ItemKey',
    DisplayNameOrName: 'Item Key',
    Category: 'Details',
    Type: 'uniqueidentifier',
    Length: 16,
    MaxLength: 16,
    Scale: 0,
    AllowsNull: false,
    IsPrimaryKey: true,
    IsVirtual: false,
    IsSpecialDateField: false,
    IsSpecialUserAuditField: false,
    AllowUpdateAPI: false,
    ReadOnly: true,
    DefaultInView: true,
    Sequence: 1,
    TSType: EntityFieldTSType.String,
    EntityFieldValues: [],
    HasFieldPermissions: false,
    GetUserFieldPermissions: () => ({ CanRead: true, CanUpdate: false, CanCreate: false }),
  } as unknown as EntityFieldInfo;

  const titleField = {
    Name: 'Title',
    DisplayNameOrName: 'Title',
    Category: 'Details',
    Type: 'nvarchar',
    Length: 100,
    MaxLength: 100,
    Scale: 0,
    AllowsNull: false,
    IsPrimaryKey: false,
    IsNameField: true,
    IsVirtual: false,
    IsSpecialDateField: false,
    IsSpecialUserAuditField: false,
    AllowUpdateAPI: true,
    ReadOnly: false,
    DefaultInView: true,
    Sequence: 2,
    TSType: EntityFieldTSType.String,
    EntityFieldValues: [],
    HasFieldPermissions: false,
    GetUserFieldPermissions: () => ({ CanRead: true, CanUpdate: true, CanCreate: true }),
  } as unknown as EntityFieldInfo;

  const entityInfo = {
    ID: 'cccccccc-cccc-cccc-cccc-cccccccccccc',
    Name: 'Items',
    DisplayNameOrName: 'Items',
    EnableFieldLevelSecurity: false,
    AllowCreateAPI: true,
    AllowUpdateAPI: true,
    AllowDeleteAPI: true,
    Fields: [pkField, titleField],
    PrimaryKeys: [pkField],
    FirstPrimaryKey: pkField,
    NameField: titleField,
    RelatedEntities: [],
  } as unknown as EntityInfo;

  const values: Record<string, unknown> = { ItemKey: 'item-1', Title: 'Cheddar Wheel' };
  const original: Record<string, unknown> = { ...values };
  const record = {
    EntityInfo: entityInfo,
    IsSaved: true,
    get Dirty() {
      return values['Title'] !== original['Title'];
    },
    get Fields() {
      return [
        { Name: 'ItemKey', Dirty: false, Value: values['ItemKey'] },
        { Name: 'Title', Dirty: values['Title'] !== original['Title'], Value: values['Title'] },
      ];
    },
    Get: (k: string) => values[k],
    Set: (k: string, v: unknown) => {
      values[k] = v;
    },
    CheckPermissions: (_t: EntityPermissionType) => true,
    Validate: () => {
      const r = new ValidationResult();
      r.Success = true;
      return r;
    },
    Save: async () => {
      original['Title'] = values['Title'];
      return true;
    },
    Revert: () => {
      values['Title'] = original['Title'];
    },
  } as unknown as BaseEntity;

  const provider = {
    CurrentUser: null,
    EntityByName: () => entityInfo,
  } as unknown as IMetadataProvider;

  return { entityInfo, record, provider };
}

describe('@memberjunction/forms-svelte', () => {
  it('compiles all Svelte 5 runes components cleanly with svelte/compiler', () => {
    const components = [
      'src/components/FormSection.svelte',
      'src/components/FormField.svelte',
      'src/components/DeclarativeFormContributionHost.svelte',
      'src/components/EntityForm.svelte',
    ];

    for (const relPath of components) {
      const source = readFileSync(join(PACKAGE_ROOT, relPath), 'utf8');
      const compiled = compile(source, {
        filename: relPath,
        runes: true,
        generate: 'client',
      });
      expect(compiled.js.code.length).toBeGreaterThan(0);
      expect(source).toContain('data-mj-ui-layer');
    }
    const pkg = JSON.parse(readFileSync(join(PACKAGE_ROOT, 'package.json'), 'utf8')) as { exports: Record<string, unknown> };
    expect(pkg.exports['./EntityForm.svelte']).toBe('./dist/components/EntityForm.svelte');
  });

  it('drives reactive form, field, and chrome Svelte store subscriptions', async () => {
    const { record, provider } = makeEntityAndRecord();
    const formState = CreateMJFormState({ Record: record, Provider: provider, Mode: 'read' });
    const fieldState = CreateMJFieldState(formState.Controller, 'Title');
    const chromeState = CreateMJFormChromeState(formState.Controller, { PersistPreferences: false });

    const observedTitles: string[] = [];
    const unsubField = fieldState.subscribe((s) => {
      if (s.Descriptor) {
        observedTitles.push(s.Descriptor.FormattedValue);
      }
    });

    expect(formState.Snapshot.EditMode).toBe(false);
    expect(chromeState.Snapshot.VisibleFieldSections).toHaveLength(1);

    formState.Controller.SetEditMode(true);
    fieldState.FieldController.SetValue('Aged Gouda');

    expect(formState.Snapshot.IsDirty).toBe(true);
    expect(observedTitles[observedTitles.length - 1]).toBe('Aged Gouda');

    const saveRes = await formState.Controller.Save();
    expect(saveRes.Success).toBe(true);
    expect(formState.Snapshot.IsDirty).toBe(false);

    unsubField();
    chromeState.Destroy();
    fieldState.Destroy();
    formState.Destroy();
  });
});

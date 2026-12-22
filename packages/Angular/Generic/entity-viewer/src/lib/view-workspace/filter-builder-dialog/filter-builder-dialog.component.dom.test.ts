import { describe, expect, it, vi } from 'vitest';
import { EntityInfo, UserInfo, type IMetadataProvider } from '@memberjunction/core';
import { capture, click, query, renderComponentFixture } from '@memberjunction/ng-test-utils';
import { EntityViewerModule } from '../../../module';
import { FilterBuilderDialogComponent } from './filter-builder-dialog.component';

function makeAccountsEntity(kind: 'field-security' | 'record-name-template'): EntityInfo {
  const entity = new EntityInfo({
    ID: 'E-FBD-01',
    Name: 'Accounts',
    EnableFieldLevelSecurity: kind === 'field-security',
    Fields: [
      { ID: 'A1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
      { ID: 'A2', Name: 'AccountName', Type: 'nvarchar', Length: 200, AllowsNull: false, Sequence: 1 },
      { ID: 'A3', Name: 'RecordName', Type: 'nvarchar', Length: 400, AllowsNull: true, Sequence: 2 },
    ],
  });
  if (kind === 'field-security') {
    vi.spyOn(entity, 'GetDeniedReadFields').mockReturnValue(new Set(['recordname']));
  } else {
    Object.defineProperty(entity, 'HasRecordNameWithheldFieldsSurface', { get: () => true, configurable: true });
    vi.spyOn(entity, 'GetRecordNameWithheldFields').mockReturnValue(new Set(['recordname']));
  }
  return entity;
}

describe('FilterBuilderDialogComponent (DOM)', () => {
  it.each<'field-security' | 'record-name-template'>(['field-security', 'record-name-template'])(
    'offers no filter on a %s-withheld column',
    (kind) => {
      const provider: Partial<IMetadataProvider> = {
        CurrentUser: new UserInfo(undefined, { ID: 'user-fbd-1', Name: 'Filter Reader' }),
      };
      const fixture = renderComponentFixture(FilterBuilderDialogComponent, {
        imports: [EntityViewerModule],
        setup: (_c, ref) => {
          ref.setInput('Provider', provider as IMetadataProvider);
          ref.setInput('Entity', makeAccountsEntity(kind));
        },
      });

      expect(fixture.componentInstance.ResolvedFields.map((f) => f.name)).toEqual(['ID', 'AccountName']);
    },
  );

  it('mounts modal dialog and emits Apply and Close actions cleanly', () => {
    const fixture = renderComponentFixture(FilterBuilderDialogComponent, {
      imports: [EntityViewerModule],
      setup: (c) => {
        c.Visible = false;
        c.Title = 'Custom Filters';
      },
    });
    const applied = capture(fixture.componentInstance.Apply);
    const closed = capture(fixture.componentInstance.Close);

    fixture.componentInstance.OnApply();
    fixture.componentInstance.OnCancel();
    fixture.detectChanges();

    expect(applied.length).toBe(1);
    expect(closed.length).toBe(1);
  });

  it('displays active AI filter banner with Clear AI Filter button when SmartFilterEnabled is true', () => {
    const fixture = renderComponentFixture(FilterBuilderDialogComponent, {
      imports: [EntityViewerModule],
      inputs: {
        Visible: true,
        SmartFilterEnabled: true,
        SmartFilterPrompt: 'Active AI models created in 2026',
      },
    });
    const cleared = capture(fixture.componentInstance.ClearSmartFilter);

    const banner = query(fixture, '[data-filter-dialog-ai-banner]');
    expect(banner).not.toBeNull();
    expect(banner?.textContent).toContain('Active AI Filter: "Active AI models created in 2026"');
    expect(banner?.textContent).toContain('Visual rules built here will replace the AI filter when applied.');

    click(fixture, '[data-filter-dialog-action="clear-ai-filter"]');
    fixture.detectChanges();
    expect(cleared).toHaveLength(1);
  });
});

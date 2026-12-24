import { ChangeDetectorRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { EntityPermissionType, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import type { MJQueryEntityExtended, MJQueryFieldEntity } from '@memberjunction/core-entities';
import type { IDisplayConfiguration } from '@memberjunction/display-core';
import type { FormChromeContext, FormChromeSpec } from '@memberjunction/ng-base-forms';
import { describe, expect, it, vi } from 'vitest';
import { MJQueryFormComponentExtended, MJQueryFormPolicy } from '../../custom/Queries/query-form.component';
import { ExtractQueryCompositionReferences, QUERY_SECTION_KEYS } from './query-form-section-keys';
import { QueryHeroHeaderPanel } from './query-hero-header.panel';
import { QueryPreviewStudioPanel } from './query-preview-studio.panel';
import { QuerySqlStudioPanel } from './query-sql-studio.panel';

function makeFormHost(opts: {
  userId?: string;
  ownerUserId?: string;
  canCreate?: boolean;
  canUpdate?: boolean;
  exemptFromRls?: boolean;
  canApprove?: boolean;
  status?: MJQueryEntityExtended['Status'];
  editMode?: boolean;
} = {}) {
  const userId = opts.userId ?? 'u-1';
  const user = { ID: userId, Type: opts.canApprove ? 'Owner' : 'User', UserRoles: [] } as unknown as UserInfo;
  const queriesEntity = {
    ID: 'ent-queries',
    Name: 'MJ: Queries',
    GetUserPermisions: () => ({
      CanRead: true,
      CanCreate: opts.canCreate ?? false,
      CanUpdate: opts.canUpdate ?? false,
      CanDelete: false,
    }),
    UserExemptFromRowLevelSecurity: (_u: UserInfo, perm: EntityPermissionType) =>
      perm === EntityPermissionType.Update ? (opts.exemptFromRls ?? false) : true,
  };
  const freshSaveSpy = vi.fn().mockResolvedValue(true);
  const freshEntity = {
    ID: 'q-100',
    ViewTypeID: 'Chart',
    DisplayState: null as string | null,
    Load: vi.fn().mockResolvedValue(true),
    CheckPermissions: () => opts.canUpdate ?? false,
    Save: freshSaveSpy,
    GetAll: () => ({ ID: 'q-100', ViewTypeID: freshEntity.ViewTypeID, DisplayState: freshEntity.DisplayState }),
  };
  const provider = {
    CurrentUser: user,
    Entities: [],
    EntityByName: (name: string) => (name === 'MJ: Queries' ? queriesEntity : undefined),
    Authorizations: [{ Name: 'Queries: Approve', UserCanExecute: () => Boolean(opts.canApprove) }],
    GetEntityObject: vi.fn().mockResolvedValue(freshEntity),
  } as unknown as IMetadataProvider;

  const saveSpy = vi.fn().mockResolvedValue(true);
  const loadFromDataSpy = vi.fn().mockResolvedValue(true);
  const record = {
    ID: 'q-100',
    Name: 'Event Registration Rollup',
    Status: opts.status ?? 'Pending',
    OwnerUserID: opts.ownerUserId ?? userId,
    IsSaved: true,
    ViewTypeID: 'Chart',
    DisplayState: JSON.stringify({ viewTypeConfigs: [{ viewTypeId: 'Chart', config: { chartType: 'bar' } }] }),
    QueryFields: [{ Name: 'SecretSalary' } as MJQueryFieldEntity],
    QueryFieldsVisibleTo: () => [],
    CheckPermissions: () => opts.canUpdate ?? false,
    Save: saveSpy,
    LoadFromData: loadFromDataSpy,
  } as unknown as MJQueryEntityExtended;

  const host = Object.create(MJQueryFormComponentExtended.prototype) as MJQueryFormComponentExtended;
  Object.defineProperty(host, 'record', { value: record, writable: true });
  Object.defineProperty(host, 'EditMode', { value: opts.editMode ?? false, writable: true });
  Object.defineProperty(host, 'QueryFields', { value: [], writable: true });
  Object.defineProperty(host, 'QueryParameters', { value: [], writable: true });
  Object.defineProperty(host, 'ProviderToUse', { get: () => provider });
  Object.defineProperty(host, 'StudioStateChanged$', { value: { next: vi.fn(), pipe: () => ({ subscribe: () => undefined }) } });
  Object.defineProperty(host, 'RunPreviewRequested$', { value: { next: vi.fn(), pipe: () => ({ subscribe: () => undefined }) } });
  Object.defineProperty(host, 'OpenDisplayStudioRequested$', { value: { next: vi.fn(), pipe: () => ({ subscribe: () => undefined }) } });

  return { host, record, provider, saveSpy, freshEntity, freshSaveSpy };
}

describe('MJ: Queries Modern Left-Nav Form Architecture', () => {
  it('MJQueryFormPolicy enforces left-nav chrome layout', () => {
    const policy = new MJQueryFormPolicy();
    const spec: FormChromeSpec = {
      Layout: 'accordion',
      Groups: [],
      RelatedRoles: new Map(),
      MoreSectionKeys: [],
      TitleBySectionKey: new Map(),
    };
    const result = policy.DecorateChrome(spec, {} as FormChromeContext);
    expect(result.Layout).toBe('left-nav');
  });

  it('extracts unique {{query:"..."}} composition references in order', () => {
    const sql = `
      SELECT * FROM {{query:"Events/Event Summary"}} e
      JOIN {{query:"Finance/Ticket Revenue"(Year=2026)}} r ON r.EventID = e.ID
      LEFT JOIN {{query:"Events/Event Summary"}} dup ON dup.ID = e.ID
    `;
    const refs = ExtractQueryCompositionReferences(sql);
    expect(refs).toEqual([
      { FullPath: 'Events/Event Summary', QueryName: 'Event Summary', CategoryPath: 'Events' },
      { FullPath: 'Finance/Ticket Revenue', QueryName: 'Ticket Revenue', CategoryPath: 'Finance' },
    ]);
  });

  it('strictly gates CanEditQueryRecord, CanCreateQuery, Approved status option, and save-time approval', async () => {
    const readOnly = makeFormHost({ canCreate: false, canUpdate: false, canApprove: false, status: 'Pending' });
    expect(readOnly.host.CanCreateQuery).toBe(false);
    expect(readOnly.host.CanEditQueryRecord).toBe(false);
    expect(readOnly.host.CanApproveQueries).toBe(false);
    expect(readOnly.host.AllowedStatusOptions).not.toContain('Approved');

    const nonOwnerRls = makeFormHost({ userId: 'u-1', ownerUserId: 'u-2', canUpdate: true, exemptFromRls: false });
    expect(nonOwnerRls.host.CanEditQueryRecord).toBe(false);

    // Save-time approval guard rejects Approved transition when user lacks Queries: Approve
    const nonApprover = makeFormHost({ canUpdate: true, exemptFromRls: true, canApprove: false, status: 'Approved' });
    expect(await nonApprover.host['InternalSaveRecord']()).toBe(false);
    expect(nonApprover.saveSpy).not.toHaveBeenCalled();

    const admin = makeFormHost({ userId: 'u-admin', ownerUserId: 'u-2', canCreate: true, canUpdate: true, exemptFromRls: true, canApprove: true });
    expect(admin.host.CanCreateQuery).toBe(true);
    expect(admin.host.CanEditQueryRecord).toBe(true);
    expect(admin.host.AllowedStatusOptions).toContain('Approved');
  });

  it('QueryPreviewStudioPanel syncs to Record in EditMode, stays non-dirtying in View mode, and saves only display fields on SaveDisplayToQuery', async () => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [{ provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn(), detectChanges: vi.fn() } }],
    });

    // View mode: tweaking display does NOT dirty this.record until SaveDisplayToQuery
    const viewCase = makeFormHost({ canUpdate: true, exemptFromRls: true, editMode: false });
    const viewPanel = TestBed.runInInjectionContext(() => new QueryPreviewStudioPanel());
    viewPanel.Record = viewCase.record;
    viewPanel.FormComponent = viewCase.host;
    viewPanel.ngOnInit();

    const nextConfig: IDisplayConfiguration = {
      universalSettings: { searchText: 'transient-should-strip' },
      viewTypeConfigs: [{ viewTypeId: 'Pivot', config: { cellVisualization: 'heatmap', colorScale: 'traffic-light' } }],
    };
    viewPanel.OnSelectModality('Pivot');
    viewPanel.OnStudioDisplayConfigChange(nextConfig);

    expect(viewPanel.HasPendingDisplayEdits).toBe(true);
    expect(viewCase.record.ViewTypeID).toBe('Chart'); // Not mutated while merely viewing!

    await viewPanel.SaveDisplayToQuery();
    expect(viewCase.freshSaveSpy).toHaveBeenCalledTimes(1);
    expect(viewCase.freshEntity.ViewTypeID).toBe('Pivot');
    expect(viewCase.freshEntity.DisplayState).toContain('"cellVisualization":"heatmap"');
    expect(viewCase.freshEntity.DisplayState).not.toContain('transient-should-strip');
    expect(viewPanel.HasPendingDisplayEdits).toBe(false);

    // Edit mode: syncs straight onto this.record for atomic form save
    const editCase = makeFormHost({ canUpdate: true, exemptFromRls: true, editMode: true });
    const editPanel = TestBed.runInInjectionContext(() => new QueryPreviewStudioPanel());
    editPanel.Record = editCase.record;
    editPanel.FormComponent = editCase.host;
    editPanel.ngOnInit();

    editPanel.OnSelectModality('Pivot');
    editPanel.OnStudioDisplayConfigChange(nextConfig);
    expect(editCase.record.ViewTypeID).toBe('Pivot');
    expect(editCase.record.DisplayState).toContain('"cellVisualization":"heatmap"');
  });

  it('QuerySqlStudioPanel never falls back to unfiltered Query.QueryFields when FLS hides all rows', () => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [{ provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn(), detectChanges: vi.fn() } }],
    });
    const { host, record } = makeFormHost();
    host.QueryFields = []; // FLS filtered out SecretSalary
    const sqlPanel = TestBed.runInInjectionContext(() => new QuerySqlStudioPanel());
    sqlPanel.Record = record;
    sqlPanel.FormComponent = host;

    expect(sqlPanel.Fields).toEqual([]);
  });

  it('QueryHeroHeaderPanel gates Duplicate on CanCreateQuery', () => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [{ provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn(), detectChanges: vi.fn() } }],
    });
    const { host, record } = makeFormHost({ canCreate: false, canUpdate: false });
    const panel = TestBed.runInInjectionContext(() => new QueryHeroHeaderPanel());
    panel.Record = record;
    panel.FormComponent = host;

    expect(panel.CanDuplicate).toBe(false);
    expect(QUERY_SECTION_KEYS.PreviewStudio).toBe('queries:previewStudio');
  });
});

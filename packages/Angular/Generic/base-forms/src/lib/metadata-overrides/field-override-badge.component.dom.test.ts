import { describe, it, expect, vi } from 'vitest';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Directive, Input } from '@angular/core';
import { renderComponentFixture, query } from '@memberjunction/ng-test-utils';
import {
  AuthorizationInfo,
  AuthorizationRoleInfo,
  BaseEntity,
  CompositeKey,
  EntityFieldInfo,
  EntityInfo,
  type IMetadataProvider,
  RunView,
  type RunViewResult,
  UserInfo,
} from '@memberjunction/core';
import {
  MANAGE_METADATA_OVERRIDES_AUTHORIZATION,
  MJMetadataOverrideEntity,
} from '@memberjunction/core-entities';
import { MjFieldOverrideBadgeComponent } from './field-override-badge.component';
import {
  BuildFieldMetadataOverrideSummaries,
  CanUserReadMetadataOverrides,
  FormRecordMetadataOverridesCoordinatorService,
} from './form-record-metadata-overrides-coordinator.service';

@Directive({ standalone: true, selector: '[mjButton]' })
class ButtonStub {
  @Input() variant = '';
  @Input() size = '';
}

const AGENT_ENTITY_ID = 'E0000000-0000-0000-0000-000000000001';
const OVR_ENTITY_ID = 'E0000000-0000-0000-0000-000000000099';
const ADMIN_ROLE_ID = 'R0000000-0000-0000-0000-000000000001';
const UI_ROLE_ID = 'R0000000-0000-0000-0000-000000000002';
const REC_ID = '11111111-1111-1111-1111-111111111111';
const OVR_APP_ID = 'A0000000-0000-0000-0000-000000000001';
const OVR_APP_ROW = '00000000-0000-0000-0000-000000000101';
const OVR_INSTALL_ROW = '00000000-0000-0000-0000-000000000102';
const OVR_CONFLICT_A = '00000000-0000-0000-0000-000000000201';
const OVR_CONFLICT_B = '00000000-0000-0000-0000-000000000202';

function makeField(Name: string, Type = 'nvarchar', IsPrimaryKey = false): EntityFieldInfo {
  return new EntityFieldInfo({
    ID: `F-${Name}`,
    Name,
    DisplayName: Name,
    Type,
    AllowsNull: !IsPrimaryKey,
    IsPrimaryKey,
    AllowUpdateAPI: !IsPrimaryKey,
  });
}

function makeOverrideEntityInfo(canRead: boolean, canWrite: boolean): EntityInfo {
  const info = new EntityInfo({
    ID: OVR_ENTITY_ID,
    Name: 'MJ: Metadata Overrides',
    Fields: [
      makeField('ID', 'uniqueidentifier', true),
      makeField('ParentID', 'uniqueidentifier'),
      makeField('ApplicationID', 'uniqueidentifier'),
      makeField('Application'),
      makeField('EntityID', 'uniqueidentifier'),
      makeField('EntityName'),
      makeField('RecordID'),
      makeField('FieldName'),
      makeField('OverrideValue'),
      makeField('StoredCoreValue'),
      makeField('Status'),
      makeField('Reason'),
      makeField('ValidationErrorMessage'),
      makeField('__mj_CreatedByUser'),
      makeField('__mj_UpdatedByUser'),
      makeField('__mj_CreatedAt', 'datetimeoffset'),
      makeField('__mj_UpdatedAt', 'datetimeoffset'),
    ],
  });
  vi.spyOn(info, 'GetUserPermisions').mockReturnValue({
    ID: OVR_ENTITY_ID,
    Entity: info,
    User: new UserInfo(undefined, { ID: 'U0000000-0000-0000-0000-000000000001', Name: 'Admin', Email: 'admin@mj.local' }),
    CanRead: canRead,
    CanCreate: canWrite,
    CanUpdate: canWrite,
    CanDelete: canWrite,
  });
  return info;
}

function makeAgentEntityInfo(allowMetadataOverrides = true): EntityInfo {
  return new EntityInfo({
    ID: AGENT_ENTITY_ID,
    Name: 'MJ: AI Agents',
    AllowMetadataOverrides: allowMetadataOverrides,
    Fields: [
      makeField('ID', 'uniqueidentifier', true),
      makeField('Description'),
      makeField('InstantiationMode'),
    ],
  });
}

function makeProvider(options: { canRead: boolean; canManage: boolean; overrides: MJMetadataOverrideEntity[] }): {
  provider: IMetadataProvider;
  runViewSpy: ReturnType<typeof vi.fn>;
} {
  const agentInfo = makeAgentEntityInfo(true);
  const ovrInfo = makeOverrideEntityInfo(options.canRead, options.canManage);
  const roleId = options.canManage ? ADMIN_ROLE_ID : UI_ROLE_ID;
  const user = new UserInfo(undefined, {
    ID: 'U0000000-0000-0000-0000-000000000001',
    Name: 'Admin User',
    Email: 'admin@mj.local',
    Type: 'User',
    UserRoles: [{ RoleID: roleId, UserID: 'U0000000-0000-0000-0000-000000000001', Role: roleId }],
  });

  const runViewSpy = vi.fn(async (): Promise<RunViewResult<MJMetadataOverrideEntity>> => ({
    Success: true,
    Results: options.overrides,
    RowCount: options.overrides.length,
    TotalRowCount: options.overrides.length,
    ExecutionTime: 1,
    ErrorMessage: '',
  }));

  const providerObj = {
    CurrentUser: user,
    Entities: [agentInfo, ovrInfo],
    Authorizations: [] as AuthorizationInfo[],
    AuthorizationRoles: [
      new AuthorizationRoleInfo({ ID: 'AR-1', AuthorizationID: 'AUTH-MO', RoleID: ADMIN_ROLE_ID, Type: 'Allow' }),
    ],
    EntityByName: (name: string) => {
      if (name === 'MJ: Metadata Overrides') return ovrInfo;
      if (name === 'MJ: AI Agents') return agentInfo;
      return undefined;
    },
    RunView: runViewSpy,
    GetEntityObject: vi.fn(async () => new MJMetadataOverrideEntity(ovrInfo)),
  } as Partial<IMetadataProvider> as IMetadataProvider;

  providerObj.Authorizations.push(
    new AuthorizationInfo(
      { ID: 'AUTH-MO', Name: MANAGE_METADATA_OVERRIDES_AUTHORIZATION, IsActive: true, ParentID: null },
      providerObj,
    ),
  );

  return { provider: providerObj, runViewSpy };
}

async function makeOverrideRow(
  ovrInfo: EntityInfo,
  data: Record<string, unknown>,
): Promise<MJMetadataOverrideEntity> {
  const row = new MJMetadataOverrideEntity(ovrInfo);
  await row.LoadFromData(data, true);
  vi.spyOn(row, 'Save').mockResolvedValue(true);
  vi.spyOn(row, 'Delete').mockResolvedValue(true);
  return row;
}

function makeTargetRecord(agentInfo: EntityInfo, values: Record<string, unknown>, dirtyFields: string[] = []): BaseEntity {
  const dirtySet = new Set(dirtyFields);
  const fields = agentInfo.Fields.map((f) => ({
    Name: f.Name,
    Value: values[f.Name] ?? null,
    Dirty: dirtySet.has(f.Name),
  }));
  const pk = new CompositeKey([{ FieldName: 'ID', Value: REC_ID }]);
  return {
    IsSaved: true,
    EntityInfo: agentInfo,
    PrimaryKey: pk,
    Fields: fields,
    Get: (name: string) => values[name] ?? null,
    Set: vi.fn((name: string, val: unknown) => {
      values[name] = val;
    }),
    Save: vi.fn(async () => true),
  } as unknown as BaseEntity;
}

describe('MjFieldOverrideBadgeComponent & FormRecordMetadataOverridesCoordinatorService (Slice 6)', () => {
  it('issues ZERO RunView queries and renders no badge when user lacks CanRead on MJ: Metadata Overrides', async () => {
    const agentInfo = makeAgentEntityInfo(true);
    const { provider, runViewSpy } = makeProvider({ canRead: false, canManage: false, overrides: [] });
    const rvFromSpy = vi.spyOn(RunView, 'FromMetadataProvider');

    expect(CanUserReadMetadataOverrides(provider)).toBe(false);

    const coordinator = new FormRecordMetadataOverridesCoordinatorService();
    const record = makeTargetRecord(agentInfo, { ID: REC_ID, Description: 'Hello' });
    await coordinator.LoadForRecord(record, provider);

    expect(rvFromSpy).not.toHaveBeenCalled();
    expect(runViewSpy).not.toHaveBeenCalled();

    const fixture = renderComponentFixture(MjFieldOverrideBadgeComponent, {
      imports: [CommonModule, FormsModule, ButtonStub],
      declarations: [MjFieldOverrideBadgeComponent],
      providers: [{ provide: FormRecordMetadataOverridesCoordinatorService, useValue: coordinator }],
      inputs: { FieldName: 'Description', Record: record, Provider: provider },
    });
    fixture.detectChanges();

    expect(query(fixture, '[data-testid="field-override-badge"]')).toBeNull();
    rvFromSpy.mockRestore();
  });

  it('renders layered chain (Core -> Open App -> Install), CoreChanged actions, and invokes Accept New Core / Revert to Core', async () => {
    const agentInfo = makeAgentEntityInfo(true);
    const ovrInfo = makeOverrideEntityInfo(true, true);

    const appOverride = await makeOverrideRow(ovrInfo, {
      ID: OVR_APP_ROW,
      ParentID: null,
      ApplicationID: OVR_APP_ID,
      Application: 'CRM Suite',
      EntityID: AGENT_ENTITY_ID,
      EntityName: 'MJ: AI Agents',
      RecordID: `ID|${REC_ID}`,
      FieldName: 'Description',
      StoredCoreValue: 'Core Desc',
      OverrideValue: 'CRM Desc',
      Status: 'Active',
      Reason: 'CRM app customization',
      __mj_CreatedByUser: 'Alice Admin',
      __mj_UpdatedByUser: 'Alice Admin',
    });
    const installOverride = await makeOverrideRow(ovrInfo, {
      ID: OVR_INSTALL_ROW,
      ParentID: OVR_APP_ROW,
      ApplicationID: null,
      Application: null,
      EntityID: AGENT_ENTITY_ID,
      EntityName: 'MJ: AI Agents',
      RecordID: `ID|${REC_ID}`,
      FieldName: 'Description',
      StoredCoreValue: 'CRM Desc v2',
      OverrideValue: 'Install Desc',
      Status: 'CoreChanged',
      Reason: 'Local org wording',
      __mj_CreatedByUser: 'Bob Admin',
      __mj_UpdatedByUser: 'Bob Admin',
    });

    const { provider } = makeProvider({
      canRead: true,
      canManage: true,
      overrides: [appOverride, installOverride],
    });
    const rvFromSpy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn(async () => ({
        Success: true,
        Results: [appOverride, installOverride],
        RowCount: 2,
        TotalRowCount: 2,
        ExecutionTime: 1,
        ErrorMessage: '',
      })),
    } as unknown as RunView);

    const coordinator = new FormRecordMetadataOverridesCoordinatorService();
    const recordValues: Record<string, unknown> = { ID: REC_ID, Description: 'Install Desc' };
    const record = makeTargetRecord(agentInfo, recordValues);
    await coordinator.LoadForRecord(record, provider);

    const fixture = renderComponentFixture(MjFieldOverrideBadgeComponent, {
      imports: [CommonModule, FormsModule, ButtonStub],
      declarations: [MjFieldOverrideBadgeComponent],
      providers: [{ provide: FormRecordMetadataOverridesCoordinatorService, useValue: coordinator }],
      inputs: { FieldName: 'Description', Record: record, Provider: provider },
    });
    fixture.detectChanges();

    const badge = query(fixture, '[data-testid="field-override-badge"]') as HTMLButtonElement | null;
    expect(badge).not.toBeNull();
    expect(badge!.textContent).toContain('Core Changed');

    // Open popover -> portals to document.body and consumes Escape in capture phase without leaking to document.
    badge!.click();
    fixture.detectChanges();
    await Promise.resolve();

    const portaledPopover = document.body.querySelector('[data-testid="field-override-popover"]');
    expect(portaledPopover).not.toBeNull();
    expect(portaledPopover?.parentElement).toBe(document.body);

    const chain = portaledPopover!.querySelector('[data-testid="field-override-chain"]');
    expect(chain?.textContent).toContain('Core');
    expect(chain?.textContent).toContain('Open App: CRM Suite');
    expect(chain?.textContent).toContain('Install');
    expect(portaledPopover!.querySelector('[data-testid="field-override-core-value"]')?.textContent).toContain('Core Desc');
    expect(portaledPopover!.querySelector('[data-testid="field-override-live-value"]')?.textContent).toContain('Install Desc');

    // Escape closes popover and stops propagation so parent modal document listeners do NOT fire.
    let parentModalEscapeHeard = false;
    const onDocKeydown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') parentModalEscapeHeard = true;
    };
    document.addEventListener('keydown', onDocKeydown);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    fixture.detectChanges();
    document.removeEventListener('keydown', onDocKeydown);
    expect(parentModalEscapeHeard).toBe(false);
    expect(document.body.querySelector('[data-testid="field-override-popover"]')).toBeNull();

    // Re-open popover and click Accept New Core -> aligns OverrideValue to StoredCoreValue and sets Status = Active.
    badge!.click();
    fixture.detectChanges();
    await Promise.resolve();
    const acceptBtn = document.body.querySelector('[data-testid="field-override-accept-core-btn"]') as HTMLButtonElement | null;
    expect(acceptBtn).not.toBeNull();
    acceptBtn!.click();
    await fixture.whenStable();
    expect(installOverride.OverrideValue).toBe('CRM Desc v2');
    expect(installOverride.Status).toBe('Active');
    expect(record.Save).toHaveBeenCalled();

    // Verify RevertToCore deletes/disables overrides BEFORE mutating & saving the target record.
    const callOrder: string[] = [];
    vi.spyOn(installOverride, 'Delete').mockImplementation(async () => {
      callOrder.push('delete-install');
      return true;
    });
    vi.spyOn(appOverride, 'Save').mockImplementation(async () => {
      callOrder.push('disable-app');
      return true;
    });
    vi.spyOn(record, 'Save').mockImplementation(async () => {
      callOrder.push('save-record');
      return true;
    });
    const summaryBeforeRevert = coordinator.GetFieldSummary('Description')!;
    const revertRes = await coordinator.RevertToCore(summaryBeforeRevert, record);
    expect(revertRes.Success).toBe(true);
    expect(callOrder).toEqual(['delete-install', 'disable-app', 'save-record']);

    fixture.destroy();
    rvFromSpy.mockRestore();
  });

  it('enforces Decision 3 direct-edit detection with anti-loop guard and handles update-override / remove-override', async () => {
    const agentInfo = makeAgentEntityInfo(true);
    const ovrInfo = makeOverrideEntityInfo(true, true);
    const activeInstall = await makeOverrideRow(ovrInfo, {
      ID: OVR_INSTALL_ROW,
      ParentID: null,
      ApplicationID: null,
      EntityID: AGENT_ENTITY_ID,
      EntityName: 'MJ: AI Agents',
      RecordID: `ID|${REC_ID}`,
      FieldName: 'Description',
      StoredCoreValue: 'Core Desc',
      OverrideValue: 'Old Override',
      Status: 'Active',
      Reason: 'Local tweak',
    });

    const { provider } = makeProvider({ canRead: true, canManage: true, overrides: [activeInstall] });
    const rvFromSpy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn(async () => ({
        Success: true,
        Results: [activeInstall],
        RowCount: 1,
        TotalRowCount: 1,
        ExecutionTime: 1,
        ErrorMessage: '',
      })),
    } as unknown as RunView);

    const coordinator = new FormRecordMetadataOverridesCoordinatorService();
    const dirtyRecord = makeTargetRecord(
      agentInfo,
      { ID: REC_ID, Description: 'Edited By Admin Directly' },
      ['Description'],
    );
    await coordinator.LoadForRecord(dirtyRecord, provider);

    // 1. Detects dirty overridden field on standard form edit.
    const dirty = coordinator.FindDirtyOverriddenFields(dirtyRecord);
    expect(dirty).toHaveLength(1);
    expect(dirty[0].FieldName).toBe('Description');
    expect(dirty[0].SerializedNewValue).toBe('Edited By Admin Directly');

    // 2. Anti-loop guard suppresses direct-edit prompt while programmatic apply save is in progress.
    await coordinator.RunInsideOverrideApplyGuard(async () => {
      expect(coordinator.IsApplyingOverrideSave).toBe(true);
      expect(coordinator.FindDirtyOverriddenFields(dirtyRecord)).toHaveLength(0);
    });
    expect(coordinator.IsApplyingOverrideSave).toBe(false);

    // 3. 'update-override' updates the override's OverrideValue to the edited value.
    const updateRes = await coordinator.ApplyDirectEditResolution(dirtyRecord, dirty, 'update-override');
    expect(updateRes.Success).toBe(true);
    expect(activeInstall.OverrideValue).toBe('Edited By Admin Directly');

    // 4. 'remove-override' deletes the install override.
    const removeRes = await coordinator.ApplyDirectEditResolution(dirtyRecord, dirty, 'remove-override');
    expect(removeRes.Success).toBe(true);
    expect(activeInstall.Delete).toHaveBeenCalledTimes(1);

    rvFromSpy.mockRestore();
  });

  it('ranks competing Conflict sibling leaves deterministically in BuildFieldMetadataOverrideSummaries', async () => {
    const ovrInfo = makeOverrideEntityInfo(true, true);
    const older = await makeOverrideRow(ovrInfo, {
      ID: OVR_CONFLICT_A,
      ParentID: null,
      ApplicationID: OVR_APP_ID,
      Application: 'App A',
      EntityID: AGENT_ENTITY_ID,
      EntityName: 'MJ: AI Agents',
      RecordID: `ID|${REC_ID}`,
      FieldName: 'InstantiationMode',
      StoredCoreValue: 'None',
      OverrideValue: 'Optional',
      Status: 'Conflict',
      __mj_UpdatedAt: new Date('2026-12-01T00:00:00Z'),
    });
    const newer = await makeOverrideRow(ovrInfo, {
      ID: OVR_CONFLICT_B,
      ParentID: null,
      ApplicationID: 'A0000000-0000-0000-0000-000000000002',
      Application: 'App B',
      EntityID: AGENT_ENTITY_ID,
      EntityName: 'MJ: AI Agents',
      RecordID: `ID|${REC_ID}`,
      FieldName: 'InstantiationMode',
      StoredCoreValue: 'None',
      OverrideValue: 'Required',
      Status: 'Conflict',
      __mj_UpdatedAt: new Date('2026-12-07T00:00:00Z'),
    });

    const map = BuildFieldMetadataOverrideSummaries([older, newer]);
    const summary = map.get('instantiationmode');
    expect(summary).toBeDefined();
    expect(summary!.Status).toBe('Conflict');
    expect(summary!.CompetingLeaves).toHaveLength(2);
    expect(summary!.WinningOverride.ID).toBe(OVR_CONFLICT_B);
  });
});

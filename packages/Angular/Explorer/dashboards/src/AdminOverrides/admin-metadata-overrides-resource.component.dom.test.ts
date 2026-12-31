import '@angular/compiler';
import { CommonModule } from '@angular/common';
import { Component, Directive, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { EMPTY } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import {
  AuthorizationInfo,
  AuthorizationRoleInfo,
  BaseEntity,
  EntityFieldInfo,
  EntityInfo,
  type IMetadataProvider,
  RunView,
  UserInfo,
} from '@memberjunction/core';
import {
  MANAGE_METADATA_OVERRIDES_AUTHORIZATION,
  MJMetadataOverrideEntity,
  UserInfoEngine,
} from '@memberjunction/core-entities';
import { NavigationService } from '@memberjunction/ng-shared';
import { query, queryAll, renderComponentFixture } from '@memberjunction/ng-test-utils';
import { AdminMetadataOverridesResourceComponent } from './admin-metadata-overrides-resource.component';
import { BuildOverrideValueDiff } from './metadata-override-diff';

@Component({ standalone: true, selector: 'mj-page-layout', template: '<ng-content></ng-content>' })
class PageLayoutStub {}

@Component({
  standalone: true,
  selector: 'mj-page-header',
  template: '<ng-content select="[meta]"></ng-content><ng-content select="[actions]"></ng-content><ng-content select="[toolbar]"></ng-content>',
})
class PageHeaderStub {
  @Input() Title = '';
  @Input() Icon = '';
  @Input() Subtitle = '';
}

@Component({ standalone: true, selector: 'mj-page-body', template: '<ng-content></ng-content>' })
class PageBodyStub {}

@Component({ standalone: true, selector: 'mj-stat-badge', template: '<span>{{ Count }}/{{ Total }} {{ Label }}</span>' })
class StatBadgeStub {
  @Input() Count = 0;
  @Input() Total = 0;
  @Input() Label = '';
}

@Component({ standalone: true, selector: 'mj-refresh-button', template: '<button type="button" (click)="Clicked.emit()">Refresh</button>' })
class RefreshButtonStub {
  @Input() Loading = false;
  @Output() Clicked = new EventEmitter<void>();
}

@Component({ standalone: true, selector: 'mj-page-search', template: '<input [value]="Value" (input)="ValueChange.emit($any($event.target).value)" />' })
class PageSearchStub {
  @Input() Value = '';
  @Input() Placeholder = '';
  @Output() ValueChange = new EventEmitter<string>();
}

@Directive({ standalone: true, selector: '[mjButton]' })
class ButtonStub {
  @Input() variant = '';
  @Input() size = '';
}

const ADMIN_ROLE = 'R0000000-0000-0000-0000-000000000001';
const AGENT_ENTITY_ID = 'E0000000-0000-0000-0000-000000000001';
const OVR_ENTITY_ID = 'E0000000-0000-0000-0000-000000000099';
const REC_1 = '11111111-1111-1111-1111-111111111111';
const REC_2 = '22222222-2222-2222-2222-222222222222';
const OVR_CORE_CHANGED = '00000000-0000-0000-0000-000000000301';
const OVR_CONFLICT_1 = '00000000-0000-0000-0000-000000000302';
const OVR_CONFLICT_2 = '00000000-0000-0000-0000-000000000303';
const OVR_ACTIVE = '00000000-0000-0000-0000-000000000304';

function makeField(Name: string, Type = 'nvarchar', JSONType: string | null = null): EntityFieldInfo {
  return new EntityFieldInfo({
    ID: `F-${Name}`,
    Name,
    Type,
    JSONType,
    AllowsNull: true,
    IsPrimaryKey: Name === 'ID',
    AllowUpdateAPI: Name !== 'ID',
  });
}

describe('AdminMetadataOverridesResourceComponent DOM & Logic (Slice 6)', () => {
  it('computes pretty-printed JSON diff rows for JSONType columns', () => {
    const diff = BuildOverrideValueDiff(
      '{"temperature":0.2,"mode":"default"}',
      '{"temperature":0.8,"mode":"default","extra":true}',
      true,
    );
    expect(diff.IsJsonFormatted).toBe(true);
    expect(diff.HasDifferences).toBe(true);
    expect(diff.Rows.some((r) => r.Kind === 'changed')).toBe(true);
  });

  it('renders Needs Attention badge count, Conflict triage controls, Apply Now GraphQL mutation, and read-only agent tools', async () => {
    const agentInfo = new EntityInfo({
      ID: AGENT_ENTITY_ID,
      Name: 'MJ: AI Agents',
      AllowMetadataOverrides: true,
      Fields: [
        makeField('ID', 'uniqueidentifier'),
        makeField('Configuration', 'nvarchar', 'IAIAgentConfiguration'),
        makeField('InstantiationMode', 'nvarchar'),
      ],
    });
    const ovrInfo = new EntityInfo({
      ID: OVR_ENTITY_ID,
      Name: 'MJ: Metadata Overrides',
      Fields: [
        makeField('ID', 'uniqueidentifier'),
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
        makeField('__mj_UpdatedAt', 'datetimeoffset'),
      ],
    });
    vi.spyOn(ovrInfo, 'GetUserPermisions').mockReturnValue({
      ID: OVR_ENTITY_ID,
      Entity: ovrInfo,
      User: new UserInfo(undefined, { ID: 'U0000000-0000-0000-0000-000000000001', Name: 'Admin', Email: 'admin@mj.local' }),
      CanRead: true,
      CanCreate: true,
      CanUpdate: true,
      CanDelete: true,
    });

    const makeRow = async (data: Record<string, unknown>) => {
      const r = new MJMetadataOverrideEntity(ovrInfo);
      await r.LoadFromData(data, true);
      vi.spyOn(r, 'Save').mockResolvedValue(true);
      vi.spyOn(r, 'Delete').mockResolvedValue(true);
      return r;
    };

    const coreChangedRow = await makeRow({
      ID: OVR_CORE_CHANGED,
      ParentID: null,
      ApplicationID: null,
      EntityID: AGENT_ENTITY_ID,
      EntityName: 'MJ: AI Agents',
      RecordID: `ID|${REC_1}`,
      FieldName: 'Configuration',
      StoredCoreValue: '{"temperature":0.3}',
      OverrideValue: '{"temperature":0.9}',
      Status: 'CoreChanged',
      Reason: 'Higher creativity',
      __mj_CreatedByUser: 'Alice',
      __mj_UpdatedByUser: 'Alice',
    });
    const conflict1 = await makeRow({
      ID: OVR_CONFLICT_1,
      ParentID: null,
      ApplicationID: 'A0000000-0000-0000-0000-000000000001',
      Application: 'App One',
      EntityID: AGENT_ENTITY_ID,
      EntityName: 'MJ: AI Agents',
      RecordID: `ID|${REC_2}`,
      FieldName: 'InstantiationMode',
      StoredCoreValue: 'None',
      OverrideValue: 'Optional',
      Status: 'Conflict',
      ValidationErrorMessage: 'Competing sibling overrides detected.',
      __mj_UpdatedAt: new Date('2026-12-01T00:00:00Z'),
    });
    const conflict2 = await makeRow({
      ID: OVR_CONFLICT_2,
      ParentID: null,
      ApplicationID: 'A0000000-0000-0000-0000-000000000002',
      Application: 'App Two',
      EntityID: AGENT_ENTITY_ID,
      EntityName: 'MJ: AI Agents',
      RecordID: `ID|${REC_2}`,
      FieldName: 'InstantiationMode',
      StoredCoreValue: 'None',
      OverrideValue: 'Required',
      Status: 'Conflict',
      ValidationErrorMessage: 'Competing sibling overrides detected.',
      __mj_UpdatedAt: new Date('2026-12-07T00:00:00Z'),
    });
    const activeRow = await makeRow({
      ID: OVR_ACTIVE,
      ParentID: null,
      ApplicationID: null,
      EntityID: AGENT_ENTITY_ID,
      EntityName: 'MJ: AI Agents',
      RecordID: `ID|${REC_1}`,
      FieldName: 'InstantiationMode',
      StoredCoreValue: 'None',
      OverrideValue: 'Optional',
      Status: 'Active',
    });

    const user = new UserInfo(undefined, {
      ID: 'U0000000-0000-0000-0000-000000000001',
      Name: 'Admin',
      Email: 'admin@mj.local',
      Type: 'User',
      UserRoles: [{ RoleID: ADMIN_ROLE, UserID: 'U0000000-0000-0000-0000-000000000001', Role: ADMIN_ROLE }],
    });

    interface ApplyMetadataOverridesGqlResponse {
      ApplyMetadataOverrides: {
        Success: boolean;
        AppliedCount: number;
        ActiveCount: number;
        CoreChangedCount: number;
        ConflictCount: number;
        InvalidCount: number;
        OrphanedCount: number;
        DisabledCount: number;
        NotifiedCount: number;
        MutatedEntityNames: string[];
        Summary: string;
        ErrorMessage?: string;
      };
    }

    const executeGqlSpy = vi.fn(async (): Promise<ApplyMetadataOverridesGqlResponse> => ({
      ApplyMetadataOverrides: {
        Success: true,
        AppliedCount: 2,
        ActiveCount: 2,
        CoreChangedCount: 1,
        ConflictCount: 2,
        InvalidCount: 0,
        OrphanedCount: 0,
        DisabledCount: 0,
        NotifiedCount: 0,
        MutatedEntityNames: ['MJ: AI Agents'],
        Summary: '[MetadataOverrides] Applied 2 active; 1 CoreChanged, 2 Conflict require admin review',
      },
    }));

    const providerObj = {
      CurrentUser: user,
      Entities: [agentInfo, ovrInfo],
      Authorizations: [] as AuthorizationInfo[],
      AuthorizationRoles: [
        new AuthorizationRoleInfo({ ID: 'AR-1', AuthorizationID: 'AUTH-MO', RoleID: ADMIN_ROLE, Type: 'Allow' }),
      ],
      EntityByName: (name: string) => {
        if (name === 'MJ: Metadata Overrides') return ovrInfo;
        if (name === 'MJ: AI Agents') return agentInfo;
        return undefined;
      },
      ExecuteGQL: executeGqlSpy,
      GetEntityObject: vi.fn(async (entityName: string) => {
        if (entityName === 'MJ: Metadata Overrides') {
          const created = new MJMetadataOverrideEntity(ovrInfo);
          vi.spyOn(created, 'Save').mockResolvedValue(true);
          return created;
        }
        return {
          InnerLoad: vi.fn(async () => true),
          Set: vi.fn(),
          Save: vi.fn(async () => true),
        } as unknown as BaseEntity;
      }),
    } as Partial<IMetadataProvider> as IMetadataProvider;

    providerObj.Authorizations.push(
      new AuthorizationInfo(
        { ID: 'AUTH-MO', Name: MANAGE_METADATA_OVERRIDES_AUTHORIZATION, IsActive: true, ParentID: null },
        providerObj,
      ),
    );

    const rvSpy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn(async () => ({
        Success: true,
        Results: [coreChangedRow, conflict1, conflict2, activeRow],
        RowCount: 4,
        TotalRowCount: 4,
        ExecutionTime: 1,
        ErrorMessage: '',
      })),
    } as unknown as RunView);

    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
    vi.spyOn(UserInfoEngine.Instance, 'SetSetting').mockResolvedValue(true);

    let registeredToolNames: string[] = [];
    const navStub = {
      QueryParamChanged$: EMPTY,
      ResourceReattached$: EMPTY,
      IsTabShowingResource: () => true,
      ObserveTabQueryParams: () => EMPTY,
      UpdateActiveTabQueryParams: vi.fn(),
      GetActiveTabQueryParams: () => ({}),
      SetAgentContext: vi.fn(),
      SetAgentClientTools: vi.fn((_owner: unknown, tools: Array<{ Name: string }>) => {
        registeredToolNames = tools.map((t) => t.Name);
      }),
      OpenEntityRecord: vi.fn(),
    };

    const fixture = renderComponentFixture(AdminMetadataOverridesResourceComponent, {
      imports: [
        CommonModule,
        FormsModule,
        PageLayoutStub,
        PageHeaderStub,
        PageBodyStub,
        StatBadgeStub,
        RefreshButtonStub,
        PageSearchStub,
        ButtonStub,
      ],
      declarations: [AdminMetadataOverridesResourceComponent],
      providers: [{ provide: NavigationService, useValue: navStub }],
      inputs: { Provider: providerObj },
    });

    fixture.detectChanges();
    await fixture.componentInstance.LoadOverrides();
    fixture.detectChanges();

    // 1. Needs Attention tab defaults to showing 3 items (1 CoreChanged + 2 Conflict), NOT Active.
    expect(query(fixture, '[data-testid="tab-needs-attention-count"]')?.textContent?.trim()).toBe('3');
    expect(queryAll(fixture, '[data-testid="override-list-row"]')).toHaveLength(3);

    // 2. Selected CoreChanged row shows formatted JSON Diff badge.
    expect(query(fixture, '[data-testid="diff-json-badge"]')).not.toBeNull();

    // 3. Apply Now calls the Slice 4 ApplyMetadataOverrides GraphQL mutation.
    const applyBtn = query(fixture, '[data-testid="overrides-apply-now-btn"]') as HTMLButtonElement | null;
    expect(applyBtn).not.toBeNull();
    applyBtn!.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(executeGqlSpy).toHaveBeenCalledTimes(1);
    expect(query(fixture, '[data-testid="overrides-action-banner"]')?.textContent).toContain('Applied 2 active');

    // 4. Selecting a Conflict row surfaces competing siblings & Set Precedence / Disable Competitor / Layered Install.
    fixture.componentInstance.SelectOverride(conflict1);
    fixture.detectChanges();
    expect(query(fixture, '[data-testid="override-conflict-panel"]')).not.toBeNull();
    expect(query(fixture, '[data-testid="conflict-create-layered-install-btn"]')).not.toBeNull();
    expect(queryAll(fixture, '[data-testid="conflict-set-precedence-btn"]').length).toBeGreaterThan(0);
    expect(queryAll(fixture, '[data-testid="conflict-disable-competitor-btn"]').length).toBe(2);

    // 5. Set Precedence chains conflict1 over conflict2 cleanly; invalid App-over-Install is rejected.
    await fixture.componentInstance.OnSetPrecedence(conflict1, conflict2);
    expect(conflict1.ParentID).toBe(conflict2.ID);
    expect(conflict1.Status).toBe('Active');
    expect(conflict2.Status).toBe('Active');

    expect(fixture.componentInstance.CanLayerOver(conflict1, activeRow)).toBe(false);
    expect(fixture.componentInstance.CanLayerOver(activeRow, conflict1)).toBe(true);

    // 5b. Failed ApplyMetadataOverrides GQL mutation surfaces an error banner instead of false success.
    executeGqlSpy.mockResolvedValueOnce({
      ApplyMetadataOverrides: {
        Success: false,
        AppliedCount: 0,
        ActiveCount: 0,
        CoreChangedCount: 0,
        ConflictCount: 0,
        InvalidCount: 0,
        OrphanedCount: 0,
        DisabledCount: 0,
        NotifiedCount: 0,
        MutatedEntityNames: [],
        Summary: 'Apply failed',
        ErrorMessage: 'Lock busy',
      },
    });
    await fixture.componentInstance.OnKeepOverride(coreChangedRow);
    expect(fixture.componentInstance.ActionBanner?.Type).toBe('error');
    expect(fixture.componentInstance.ActionBanner?.Message).toContain('Lock busy');

    // 6. Safety boundary: registered agent tools are strictly read-only/navigational (no Apply/Keep/Revert/Disable).
    expect(registeredToolNames).toEqual(
      expect.arrayContaining(['SwitchOverridesTab', 'FilterOverridesByEntity', 'SearchOverrides', 'SelectOverride', 'ClearOverrideFilters', 'RefreshOverrides']),
    );
    expect(registeredToolNames.some((n) => /Apply|Revert|Disable|Delete|Keep|Accept|Precedence/i.test(n))).toBe(false);

    rvSpy.mockRestore();
  });
});

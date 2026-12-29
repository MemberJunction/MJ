// @vitest-environment jsdom
import { Component, ViewChild, ViewContainerRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CompositeKey,
  EntityFieldInfo,
  EntityInfo,
  type BaseEntity,
  type IMetadataProvider,
  type UserInfo,
} from '@memberjunction/core';
import { InteractiveFormsEngine } from '@memberjunction/core-entities';
import { MJGlobal, RegisterClassEx } from '@memberjunction/global';
import {
  BaseFormDetailContributionDriver,
  FORM_DETAIL_CONTRIBUTION_DRIVER_KEY,
  type FormDetailNavigationEvent,
} from '@memberjunction/viewing-core';
import { BaseFormsModule } from '../../module';
import { BaseFormPanel } from '../panel-slot/base-form-panel';
import {
  AngularFormDetailContributionDriver,
  LoadAngularFormDetailContributionDriver,
} from './angular-form-detail-contribution.driver';
import { EmbeddedFormPanelHostAdapter } from './embedded-form-panel-host-adapter';

@RegisterClassEx(BaseFormPanel, {
  key: 'test-detail-contrib:person-memberships',
  metadata: {
    entity: 'TestDetailPersons',
    slot: 'after-fields',
    sortKey: 100,
    contributionKey: 'person-memberships',
    relatedEntity: 'TestMemberships',
    title: 'Person Memberships',
  },
})
@Component({
  standalone: true,
  imports: [BaseFormsModule],
  selector: 'mj-test-detail-memberships-panel',
  template: `
    <mj-collapsible-panel
      SectionKey="person-memberships"
      SectionName="Person Memberships"
      [Form]="FormComponent"
      [FormContext]="FormContext">
      <div data-testid="embedded-panel-body">Memberships for {{ Record?.ID }}</div>
    </mj-collapsible-panel>
  `,
})
class TestDetailMembershipsPanel extends BaseFormPanel {
  public EmitCount(n: number): void {
    this.FormComponent.SetSectionRowCount('person-memberships', n);
  }
  public EmitNav(): void {
    this.FormComponent.OnFormNavigate({
      Kind: 'record',
      EntityName: 'TestMemberships',
      PrimaryKey: CompositeKey.FromID('mem-99'),
    });
  }
}

@RegisterClassEx(BaseFormPanel, {
  key: 'test-detail-contrib:ineligible-extended',
  metadata: {
    entity: 'TestDetailPersons',
    slot: 'before-fields',
    sortKey: 200,
    contributionKey: 'ineligible-extended-panel',
    detailEligible: false,
  },
})
@Component({
  standalone: true,
  selector: 'mj-test-ineligible-panel',
  template: `<div>Should never mount in detail row</div>`,
})
class TestIneligibleExtendedPanel extends BaseFormPanel {}

@RegisterClassEx(BaseFormPanel, {
  key: 'test-detail-contrib:global-wildcard',
  metadata: {
    entity: '*',
    slot: 'after-everything',
    sortKey: 10,
    contributionKey: 'test-global-prediction-widget',
    title: 'Global Prediction Widget',
  },
})
@Component({
  standalone: true,
  selector: 'mj-test-global-wildcard-panel',
  template: `<div data-testid="wildcard-body">Wildcard</div>`,
})
class TestGlobalWildcardPanel extends BaseFormPanel {}

@Component({
  standalone: true,
  template: `<ng-container #anchor></ng-container>`,
})
class TestMountHostComponent {
  @ViewChild('anchor', { read: ViewContainerRef, static: true })
  public Anchor!: ViewContainerRef;
}

function makeTestPersonEntity(): EntityInfo {
  return new EntityInfo({
    ID: 'ent-test-person',
    Name: 'TestDetailPersons',
    DisplayName: 'Test Detail Persons',
    EntityFields: [
      { ID: 'f1', Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' } as Partial<EntityFieldInfo>,
      { ID: 'f2', Name: 'Name', Type: 'nvarchar' } as Partial<EntityFieldInfo>,
    ],
  });
}

describe('AngularFormDetailContributionDriver & EmbeddedFormPanelHostAdapter', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  it('registers on ClassFactory under BaseFormDetailContributionDriver / FORM_DETAIL_CONTRIBUTION_DRIVER_KEY', () => {
    LoadAngularFormDetailContributionDriver();
    const instance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseFormDetailContributionDriver>(
      BaseFormDetailContributionDriver,
      FORM_DETAIL_CONTRIBUTION_DRIVER_KEY,
    );
    expect(instance).toBeInstanceOf(AngularFormDetailContributionDriver);
  });

  it('lists eligible entity + wildcard contributions while excluding detailEligible: false panels', async () => {
    vi.spyOn(InteractiveFormsEngine, 'Instance', 'get').mockReturnValue({
      Loaded: true,
      IsPermissionConstrained: true,
      GetApplicableContributions: () => [],
    } as unknown as InteractiveFormsEngine);

    const personEntity = makeTestPersonEntity();
    const provider = {
      Entities: [personEntity],
      CurrentUser: { ID: 'u-1', Name: 'Alice' } as UserInfo,
      EntityByName: (n: string) => (n === 'TestDetailPersons' ? personEntity : undefined),
    } as unknown as IMetadataProvider;

    const driver = new AngularFormDetailContributionDriver();
    const list = await driver.ListContributionsForEntity('TestDetailPersons', provider);

    expect(list.some((c) => c.ContributionKey === 'person-memberships' && c.CategoryBadge === 'BizApps Panel')).toBe(true);
    expect(list.some((c) => c.ContributionKey === 'test-global-prediction-widget' && c.IsWildcard && c.CategoryBadge === 'Global Wildcard')).toBe(true);
    expect(list.some((c) => c.ContributionKey === 'ineligible-extended-panel')).toBe(false);
  });

  it('hydrates BaseEntity with per-row ref-counted caching, mounts frameless EmbeddedInDetailRow panel, forwards count & nav, and cleans up on Destroy', async () => {
    vi.spyOn(InteractiveFormsEngine, 'Instance', 'get').mockReturnValue({
      Loaded: true,
      IsPermissionConstrained: true,
      GetApplicableContributions: () => [],
    } as unknown as InteractiveFormsEngine);

    const personEntity = makeTestPersonEntity();
    const innerLoadSpy = vi.fn().mockResolvedValue(true);
    const loadFromDataSpy = vi.fn().mockResolvedValue(true);
    const getEntityObjectSpy = vi.fn().mockImplementation(async () => ({
      ID: 'p-101',
      EntityInfo: personEntity,
      InnerLoad: innerLoadSpy,
      LoadFromData: loadFromDataSpy,
    }) as unknown as BaseEntity);

    const provider = {
      Entities: [personEntity],
      CurrentUser: { ID: 'u-1', Name: 'Alice' } as UserInfo,
      EntityByName: (n: string) => (n === 'TestDetailPersons' ? personEntity : undefined),
      GetEntityObject: getEntityObjectSpy,
    } as unknown as IMetadataProvider;

    TestBed.configureTestingModule({
      imports: [TestMountHostComponent, TestDetailMembershipsPanel, TestGlobalWildcardPanel, BaseFormsModule],
    });
    const hostFixture = TestBed.createComponent(TestMountHostComponent);
    hostFixture.detectChanges();

    const driver = new AngularFormDetailContributionDriver();
    const navEvents: FormDetailNavigationEvent[] = [];
    const counts: number[] = [];

    const handle1 = await driver.MountContribution(hostFixture.componentInstance.Anchor, {
      EntityName: 'TestDetailPersons',
      RowKey: 'p-101',
      RawRecord: { ID: 'p-101', Name: 'Ada Lovelace' },
      Provider: provider,
      PanelConfig: {
        id: 'fc-memberships',
        type: 'form-contribution',
        contributionKey: 'person-memberships',
        source: 'class',
        showChrome: false,
      },
      OnNavigate: (e) => navEvents.push(e),
      OnRowCountChange: (c) => counts.push(c),
    });

    // Frameless MjCollapsiblePanelComponent: header omitted, embedded-detail class present, body rendered!
    const el = hostFixture.nativeElement as HTMLElement;
    expect(el.querySelector('[data-testid="embedded-panel-body"]')?.textContent).toContain('Memberships for p-101');
    expect(el.querySelector('.mj-forms-panel--embedded-detail')).not.toBeNull();
    expect(el.querySelector('.mj-forms-panel-header')).toBeNull();

    // Mounting a second contribution via a DIFFERENT driver instance on the SAME row shares DetailHydratedEntityStore (H5)!
    const secondDriver = new AngularFormDetailContributionDriver();
    const handle2 = await secondDriver.MountContribution(hostFixture.componentInstance.Anchor, {
      EntityName: 'TestDetailPersons',
      RowKey: 'p-101',
      RawRecord: { ID: 'p-101', Name: 'Ada Lovelace' },
      Provider: provider,
      PanelConfig: {
        id: 'fc-wildcard',
        type: 'form-contribution',
        contributionKey: 'test-global-prediction-widget',
        source: 'class',
      },
    });
    expect(getEntityObjectSpy).toHaveBeenCalledTimes(1);
    expect(innerLoadSpy).toHaveBeenCalledTimes(1);

    // Same-row UpdateRecord re-hydrates via InnerLoad and broadcasts to all mounted panels on that row (H4 + M-5)
    await handle1.UpdateRecord({ ID: 'p-101', Name: 'Ada Refreshed' }, 'p-101');
    expect(innerLoadSpy).toHaveBeenCalledTimes(2);

    // EmbeddedFormPanelHostAdapter satisfies full BaseFormComponent contract (C2), aggregates multi-section counts (M9), and forwards PrimaryKeyField (M4)
    const adapter = new EmbeddedFormPanelHostAdapter({
      Record: { ID: 'p-101', EntityInfo: personEntity } as unknown as BaseEntity,
      Provider: provider,
      FormContext: { EmbeddedInDetailRow: true },
      OnNavigate: (e) => navEvents.push(e),
      OnRowCountChange: (c) => counts.push(c),
    });
    expect(adapter.EditMode).toBe(false);
    expect(adapter.OwnsEntireFormBody).toBe(false);
    expect(adapter.formContext.EmbeddedInDetailRow).toBe(true);
    expect(adapter.IsSectionExpanded('any-section', false)).toBe(true);
    // Toolbar no-ops & relationship param builder do not throw
    expect(() => {
      adapter.RegisterToolbarItem({ Key: 'custom:btn', Label: 'Test' });
      adapter.HideToolbarItem('save');
      adapter.UnregisterToolbarItem('custom:btn');
      adapter.BuildRelationshipViewParamsByEntityName('TestMemberships');
      adapter.NewRecordValues('TestMemberships');
    }).not.toThrow();
    adapter.SetSectionRowCount('person-memberships', 3);
    adapter.SetSectionRowCount('person-orders', 4);
    adapter.OnFormNavigate({
      Kind: 'record',
      EntityName: 'TestMemberships',
      PrimaryKey: new CompositeKey([{ FieldName: 'MembershipCode', Value: 'MEM-99' }]),
    });
    expect(counts).toEqual([3, 7]);
    expect(navEvents).toHaveLength(1);
    expect(navEvents[0]).toMatchObject({
      EntityName: 'TestMemberships',
      RecordKey: 'MEM-99',
      PrimaryKeyField: 'MembershipCode',
    });
    adapter.Dispose();

    // Teardown both handles -> refcount hits 0 and cache entry is evicted
    handle1.Destroy();
    handle2.Destroy();
    expect(el.querySelector('[data-testid="embedded-panel-body"]')).toBeNull();
  });

  it('rejects mounting a panel tagged detailEligible: false', async () => {
    vi.spyOn(InteractiveFormsEngine, 'Instance', 'get').mockReturnValue({
      Loaded: true,
      IsPermissionConstrained: true,
      GetApplicableContributions: () => [],
    } as unknown as InteractiveFormsEngine);

    const personEntity = makeTestPersonEntity();
    const provider = {
      Entities: [personEntity],
      EntityByName: (n: string) => (n === 'TestDetailPersons' ? personEntity : undefined),
    } as unknown as IMetadataProvider;

    TestBed.configureTestingModule({ imports: [TestMountHostComponent, TestIneligibleExtendedPanel] });
    const hostFixture = TestBed.createComponent(TestMountHostComponent);
    hostFixture.detectChanges();

    const driver = new AngularFormDetailContributionDriver();
    await expect(
      driver.MountContribution(hostFixture.componentInstance.Anchor, {
        EntityName: 'TestDetailPersons',
        RowKey: 'p-1',
        RawRecord: { ID: 'p-1' },
        Provider: provider,
        PanelConfig: {
          id: 'fc-bad',
          type: 'form-contribution',
          contributionKey: 'ineligible-extended-panel',
        },
      }),
    ).rejects.toThrow(/not eligible/);
  });
});

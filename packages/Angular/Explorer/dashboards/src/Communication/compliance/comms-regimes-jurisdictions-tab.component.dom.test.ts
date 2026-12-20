import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AllCommunityModule, ModuleRegistry } from 'ag-grid-community';
import { BaseEntityResult, type IMetadataProvider, type IRemoteOperationProvider } from '@memberjunction/core';
import type {
  MJCommunicationComplianceRegimeEntity,
  MJCommunicationComplianceRegimeJurisdictionEntity,
  MJCommunicationComplianceRegimeRuleEntity,
  MJJurisdictionEntity,
  MJJurisdictionMemberEntity,
} from '@memberjunction/core-entities';
import { CreateFakeProvider, RenderComponentFixture } from '@memberjunction/ng-test-utils';
import { CommsRegimesJurisdictionsTabComponent } from './comms-regimes-jurisdictions-tab.component';
import type { CommsAdminLoadedMetadata } from './communications-admin.types';

function makeJurisdiction(overrides: Partial<MJJurisdictionEntity>): MJJurisdictionEntity {
  return {
    ID: 'jur-1',
    Code: 'US',
    Name: 'United States',
    Description: null,
    Type: 'Country',
    Status: 'Active',
    ...overrides,
  } as Partial<MJJurisdictionEntity> as MJJurisdictionEntity;
}

function makeMemberEdge(
  id: string,
  groupId: string,
  memberId: string,
  deleteOk = true,
): MJJurisdictionMemberEntity {
  return {
    ID: id,
    GroupJurisdictionID: groupId,
    MemberJurisdictionID: memberId,
    LatestResult: new BaseEntityResult(true, ''),
    Delete: vi.fn(async () => deleteOk),
    Save: vi.fn(async () => true),
  } as Partial<MJJurisdictionMemberEntity> as MJJurisdictionMemberEntity;
}

function makeMetadata(
  jurisdictions: MJJurisdictionEntity[],
  members: MJJurisdictionMemberEntity[],
): CommsAdminLoadedMetadata {
  const regimes: Partial<MJCommunicationComplianceRegimeEntity>[] = [
    { ID: 'reg-ccpa', Name: 'CCPA', Status: 'Disabled', AppliesBy: 'Recipient' },
    { ID: 'reg-canspam', Name: 'CAN-SPAM', Status: 'Active', AppliesBy: 'Recipient or Sender' },
  ];
  const regimeJurisdictions: Partial<MJCommunicationComplianceRegimeJurisdictionEntity>[] = [
    { ID: 'rj-1', CommunicationComplianceRegimeID: 'reg-ccpa', JurisdictionID: 'jur-ca' },
    { ID: 'rj-2', CommunicationComplianceRegimeID: 'reg-canspam', JurisdictionID: 'jur-us' },
  ];
  const regimeRules: Partial<MJCommunicationComplianceRegimeRuleEntity>[] = [
    { ID: 'rr-1', CommunicationComplianceRegimeID: 'reg-canspam', Status: 'Active' },
  ];

  return {
    Senders: [],
    SenderPermissions: [],
    Preferences: [],
    Principals: [],
    BaseMessageTypes: [],
    Regimes: regimes as MJCommunicationComplianceRegimeEntity[],
    RegimeJurisdictions: regimeJurisdictions as MJCommunicationComplianceRegimeJurisdictionEntity[],
    RegimeRules: regimeRules as MJCommunicationComplianceRegimeRuleEntity[],
    RuleTypes: [],
    Jurisdictions: jurisdictions,
    JurisdictionMembers: members,
    SuppressionPolicies: [],
    SendingDomains: [],
    EntityCommMessageTypes: [],
    Credentials: [],
  };
}

describe('CommsRegimesJurisdictionsTabComponent Hybrid Jurisdictions DOM', () => {
  beforeAll(() => {
    ModuleRegistry.registerModules([AllCommunityModule]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function buildProvider() {
    const savedMembers: Array<{ GroupJurisdictionID: string; MemberJurisdictionID: string }> = [];
    const fake = CreateFakeProvider({
      currentUser: { ID: 'admin-1', Name: 'Admin', Type: 'Owner' },
    }) as IMetadataProvider &
      Partial<IRemoteOperationProvider> & {
        GetEntityObject: (name: string) => Promise<Record<string, unknown>>;
      };

    fake.GetEntityObject = vi.fn(async () => {
      const rec: Record<string, unknown> = {
        ID: 'jm-new-1',
        GroupJurisdictionID: '',
        MemberJurisdictionID: '',
        LatestResult: new BaseEntityResult(true, ''),
        Delete: vi.fn(async () => true),
      };
      rec['Save'] = vi.fn(async () => {
        savedMembers.push({
          GroupJurisdictionID: String(rec['GroupJurisdictionID']),
          MemberJurisdictionID: String(rec['MemberJurisdictionID']),
        });
        return true;
      });
      return rec;
    });

    const routeSpy = vi.fn(async () => ({
      Success: true,
      Output: {
        Success: true,
        JurisdictionID: 'jur-ca',
        Code: 'US-CA',
        Name: 'California',
        Timezones: ['America/Los_Angeles'],
        EffectiveRegimes: [
          {
            RegimeID: 'reg-ccpa',
            RegimeName: 'CCPA',
            Status: 'Disabled',
            AppliesBy: 'Recipient',
            IsDirect: true,
            MatchedJurisdictionID: 'jur-ca',
            MatchedJurisdictionCode: 'US-CA',
            MatchedJurisdictionName: 'California',
            ActiveRuleCount: 0,
          },
          {
            RegimeID: 'reg-canspam',
            RegimeName: 'CAN-SPAM',
            Status: 'Active',
            AppliesBy: 'Recipient or Sender',
            IsDirect: false,
            MatchedJurisdictionID: 'jur-us',
            MatchedJurisdictionCode: 'US',
            MatchedJurisdictionName: 'United States',
            ActiveRuleCount: 1,
          },
        ],
      },
    }));
    fake.RouteOperation = routeSpy as unknown as IRemoteOperationProvider['RouteOperation'];
    return { provider: fake, routeSpy, savedMembers };
  }

  it('inspects selected jurisdiction, displays direct + inherited regimes and timezones, and emits Gate Simulator handoff', async () => {
    const us = makeJurisdiction({ ID: 'jur-us', Code: 'US', Name: 'United States', Type: 'Country' });
    const ca = makeJurisdiction({ ID: 'jur-ca', Code: 'US-CA', Name: 'California', Type: 'Subdivision' });
    const na = makeJurisdiction({ ID: 'jur-na', Code: 'NA', Name: 'North America', Type: 'Group' });
    const edge = makeMemberEdge('jm-1', 'jur-us', 'jur-ca');
    const { provider, routeSpy } = buildProvider();

    const fixture = await RenderComponentFixture(CommsRegimesJurisdictionsTabComponent, {
      inputs: {
        Provider: provider,
        Metadata: makeMetadata([us, ca, na], [edge]),
      },
    });
    const comp = fixture.componentInstance;
    const simSpy = vi.fn();
    comp.TestInSimulatorRequested.subscribe(simSpy);

    comp.SelectJurisdiction(ca);
    await fixture.whenStable();
    fixture.detectChanges();

    expect(routeSpy).toHaveBeenCalledWith('Communications.InspectJurisdiction', { JurisdictionID: 'jur-ca' }, expect.anything());
    const text = fixture.nativeElement.textContent ?? '';
    expect(text).toContain('California');
    expect(text).toContain('United States (US)');
    expect(text).toContain('CCPA');
    expect(text).toContain('Inherited via US');
    expect(text).toContain('America/Los_Angeles');

    // Proactive cycle exclusion: US cannot pick its descendant US-CA as a parent
    comp.SelectJurisdiction(us);
    expect(comp.AvailableParentJurisdictions.map((j) => j.ID)).toEqual(['jur-na']);

    // Gate simulator handoff emits selected jurisdiction ID
    comp.TestSelectedInGateSimulator();
    expect(simSpy).toHaveBeenCalledWith('jur-us');
  });

  it('attaches a parent group and removes a jurisdiction membership edge cleanly', async () => {
    const us = makeJurisdiction({ ID: 'jur-us', Code: 'US', Name: 'United States', Type: 'Country' });
    const na = makeJurisdiction({ ID: 'jur-na', Code: 'NA', Name: 'North America', Type: 'Group' });
    const existingEdge = makeMemberEdge('jm-1', 'jur-na', 'jur-us');
    const { provider, savedMembers } = buildProvider();

    const fixture = await RenderComponentFixture(CommsRegimesJurisdictionsTabComponent, {
      inputs: {
        Provider: provider,
        Metadata: makeMetadata([us, na], []),
      },
    });
    const comp = fixture.componentInstance;
    comp.SelectJurisdiction(us);
    comp.SelectedParentToAttachId = 'jur-na';

    await comp.AttachParentJurisdiction();
    fixture.detectChanges();
    expect(savedMembers).toEqual([{ GroupJurisdictionID: 'jur-na', MemberJurisdictionID: 'jur-us' }]);
    expect(comp.SelectedParentMemberships).toHaveLength(1);

    await comp.RemoveJurisdictionMembership(existingEdge);
    expect(existingEdge.Delete).toHaveBeenCalledTimes(1);
  });

  it('shows an error state with Retry, and no locally computed regimes, when InspectJurisdiction fails', async () => {
    const us = makeJurisdiction({ ID: 'jur-us', Code: 'US', Name: 'United States', Type: 'Country' });
    const ca = makeJurisdiction({ ID: 'jur-ca', Code: 'US-CA', Name: 'California', Type: 'Subdivision' });
    const edge = makeMemberEdge('jm-1', 'jur-us', 'jur-ca');
    const { provider, routeSpy } = buildProvider();
    routeSpy.mockImplementationOnce(async () => ({
      Success: false,
      ResultCode: 'ERROR',
      ErrorMessage: 'Jurisdiction graph could not be resolved',
    }) as unknown as Awaited<ReturnType<typeof routeSpy>>);

    const fixture = await RenderComponentFixture(CommsRegimesJurisdictionsTabComponent, {
      inputs: { Provider: provider, Metadata: makeMetadata([us, ca], [edge]) },
    });
    const comp = fixture.componentInstance;

    comp.SelectJurisdiction(ca);
    await fixture.whenStable();
    fixture.detectChanges();

    // The metadata holds everything the removed client-side fallback used (CCPA mapped to US-CA,
    // CAN-SPAM inherited from US); none of it may be shown when the server inspection failed.
    expect(comp.InspectionErrorMessage).toContain('Jurisdiction graph could not be resolved');
    expect(comp.CurrentInspection).toBeNull();
    expect(comp.EffectiveRegimes).toEqual([]);
    expect(comp.ResolvedTimezones).toEqual([]);
    const alert = fixture.nativeElement.querySelector('mj-alert[Variant="error"], mj-alert');
    const text = fixture.nativeElement.textContent ?? '';
    expect(alert).toBeTruthy();
    expect(text).toContain('Effective regimes and timezones are unavailable');
    expect(text).toContain('Jurisdiction graph could not be resolved');
    expect(text).not.toContain('Inherited via US');

    // Retry asks the server again and renders its answer.
    const retry = Array.from(fixture.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>).find((b) =>
      b.textContent?.includes('Retry'),
    );
    expect(retry).toBeTruthy();
    retry!.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(routeSpy).toHaveBeenCalledTimes(2);
    expect(comp.InspectionErrorMessage).toBe('');
    expect(comp.EffectiveRegimes.map((r) => r.RegimeName)).toEqual(['CCPA', 'CAN-SPAM']);
    expect(fixture.nativeElement.textContent).toContain('Inherited via US');
    expect(fixture.nativeElement.textContent).toContain('America/Los_Angeles');
  });
});

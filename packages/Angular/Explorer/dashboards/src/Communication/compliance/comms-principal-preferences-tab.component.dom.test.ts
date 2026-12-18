import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, IRemoteOperationProvider, RunViewParams } from '@memberjunction/core';
import type {
  CommsTransitionPrincipalPreferenceOutput,
  MJCommunicationConsentAuditLogEntity,
  MJCommunicationPreferenceEntity,
  MJCommunicationPrincipalPreferenceEntity,
} from '@memberjunction/core-entities';
import { CreateFakeProvider, QueryAll, RenderComponentFixture } from '@memberjunction/ng-test-utils';
import { CommsPrincipalPreferencesTabComponent } from './comms-principal-preferences-tab.component';
import type { CommsAdminLoadedMetadata } from './communications-admin.types';

function makeEmptyMetadata(preferences: Partial<MJCommunicationPreferenceEntity>[] = []): CommsAdminLoadedMetadata {
  return {
    Senders: [],
    SenderPermissions: [],
    Preferences: preferences as MJCommunicationPreferenceEntity[],
    Principals: [],
    BaseMessageTypes: [],
    Regimes: [],
    RegimeJurisdictions: [],
    RegimeRules: [],
    RuleTypes: [],
    Jurisdictions: [],
    JurisdictionMembers: [],
    SuppressionPolicies: [],
    SendingDomains: [],
    EntityCommMessageTypes: [],
    Credentials: [],
  };
}

function makePrincipalPref(
  overrides: Partial<MJCommunicationPrincipalPreferenceEntity>,
  saveResult = true,
): MJCommunicationPrincipalPreferenceEntity {
  const row = {
    ID: 'pp-1',
    EntityID: 'ent-contacts',
    Entity: 'Contacts',
    RecordID: 'rec-101',
    CommunicationPreferenceID: 'pref-news',
    CommunicationPreference: 'Product Updates',
    CommunicationSenderID: 'sender-1',
    CommunicationSender: 'Marketing Campaigns',
    State: 'Pending' as MJCommunicationPrincipalPreferenceEntity['State'],
    OptInMethod: 'Double' as MJCommunicationPrincipalPreferenceEntity['OptInMethod'],
    ConsentSource: 'Signup Form' as MJCommunicationPrincipalPreferenceEntity['ConsentSource'],
    ConfirmedAt: null as Date | null,
    ExpiresAt: null as Date | null,
    ChangedByUserID: null as string | null,
    LatestResult: { CompleteMessage: saveResult ? '' : 'Save failed' },
    Save: vi.fn(async () => saveResult),
    ...overrides,
  };
  return row as Partial<MJCommunicationPrincipalPreferenceEntity> as MJCommunicationPrincipalPreferenceEntity;
}

describe('CommsPrincipalPreferencesTabComponent DOM', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function buildProvider(
    prefs: MJCommunicationPrincipalPreferenceEntity[],
    auditRows: Partial<MJCommunicationConsentAuditLogEntity>[] = [],
    transitionOutput?: CommsTransitionPrincipalPreferenceOutput,
  ) {
    const fakeProvider = CreateFakeProvider({
      currentUser: { ID: 'admin-1', Name: 'Admin', Type: 'Owner' },
      runViewResults: (params: RunViewParams) => {
        if (params.EntityName === 'MJ: Communication Principal Preferences') {
          return prefs;
        }
        if (params.EntityName === 'MJ: Communication Consent Audit Logs') {
          return auditRows;
        }
        return [];
      },
    }) as IMetadataProvider & Partial<IRemoteOperationProvider>;

    const routeSpy = vi.fn(async () => ({
      Success: true,
      Output: transitionOutput ?? {
        Success: true,
        PrincipalPreferenceID: prefs[0]?.ID ?? 'pp-1',
        State: 'Opted In' as const,
        ConfirmedAt: '2026-12-18T12:00:00.000Z',
        ConsentSource: 'Admin',
        ChangedByUserID: 'admin-1',
        ConsentAuditLogID: 'audit-1',
      },
    }));
    fakeProvider.RouteOperation = routeSpy as unknown as IRemoteOperationProvider['RouteOperation'];
    return { provider: fakeProvider, routeSpy };
  }

  it('renders consent summary counts and principal preference rows from RunView', async () => {
    const prefs = [
      makePrincipalPref({ ID: 'pp-1', RecordID: 'contact-1', State: 'Opted In' }),
      makePrincipalPref({ ID: 'pp-2', RecordID: 'contact-2', State: 'Pending' }),
      makePrincipalPref({ ID: 'pp-3', RecordID: 'contact-3', State: 'Opted Out' }),
    ];
    const { provider } = buildProvider(prefs);

    const fixture = await RenderComponentFixture(CommsPrincipalPreferencesTabComponent, {
      inputs: {
        Provider: provider,
        Metadata: makeEmptyMetadata([{ ID: 'pref-news', Name: 'Product Updates' }]),
      },
    });
    await fixture.whenStable();
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent ?? '';
    expect(text).toContain('Opted In: 1');
    expect(text).toContain('Pending Confirmation: 1');
    expect(text).toContain('Opted Out: 1');
    expect(QueryAll(fixture, 'tbody tr')).toHaveLength(3);
  });

  it('filters visible rows by StateFilter and SearchText', async () => {
    const prefs = [
      makePrincipalPref({ ID: 'pp-1', RecordID: 'maya-lin', State: 'Opted In' }),
      makePrincipalPref({ ID: 'pp-2', RecordID: 'jordan-patel', State: 'Pending' }),
    ];
    const { provider } = buildProvider(prefs);

    const fixture = await RenderComponentFixture(CommsPrincipalPreferencesTabComponent, {
      inputs: { Provider: provider, Metadata: makeEmptyMetadata() },
    });
    await fixture.whenStable();
    fixture.detectChanges();

    const stateSelect = fixture.nativeElement.querySelector('select[aria-label="Filter by consent state"]') as HTMLSelectElement;
    expect(stateSelect).toBeTruthy();
    stateSelect.value = 'Pending';
    stateSelect.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(QueryAll(fixture, 'tbody tr')).toHaveLength(1);
    expect(fixture.nativeElement.textContent).toContain('jordan-patel');

    stateSelect.value = '';
    stateSelect.dispatchEvent(new Event('change'));
    const searchInput = fixture.nativeElement.querySelector('input[type="text"]') as HTMLInputElement;
    expect(searchInput).toBeTruthy();
    searchInput.value = 'maya';
    searchInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(QueryAll(fixture, 'tbody tr')).toHaveLength(1);
    expect(fixture.nativeElement.textContent).toContain('maya-lin');
  });

  it('confirms a Pending preference via transactional remote operation and updates the DOM pill', async () => {
    const pendingRow = makePrincipalPref({ ID: 'pp-pending', RecordID: 'lead-7', State: 'Pending' });
    const { provider, routeSpy } = buildProvider([pendingRow]);

    const fixture = await RenderComponentFixture(CommsPrincipalPreferencesTabComponent, {
      inputs: { Provider: provider, Metadata: makeEmptyMetadata() },
    });
    await fixture.whenStable();
    fixture.detectChanges();

    const confirmBtn = QueryAll<HTMLButtonElement>(fixture, 'tbody button').find((b) =>
      b.textContent?.includes('Confirm'),
    );
    expect(confirmBtn).toBeTruthy();
    confirmBtn!.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(routeSpy).toHaveBeenCalledWith('Communications.TransitionPrincipalPreference', {
      PrincipalPreferenceID: 'pp-pending',
      Action: 'Confirm',
    });
    expect(pendingRow.State).toBe('Opted In');
    expect(pendingRow.ConfirmedAt).toBeInstanceOf(Date);
    expect(fixture.nativeElement.textContent).toContain('Opted In: 1');
    expect(fixture.nativeElement.textContent).toContain('Pending Confirmation: 0');
  });

  it('shows empty state message when no rows match', async () => {
    const { provider } = buildProvider([]);

    const fixture = await RenderComponentFixture(CommsPrincipalPreferencesTabComponent, {
      inputs: { Provider: provider, Metadata: makeEmptyMetadata() },
    });
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain('No principal preferences match the current filters.');
  });

  it('opens the append-only audit log panel for a selected preference row', async () => {
    const row = makePrincipalPref({ ID: 'pp-audit', RecordID: 'rec-audit', State: 'Opted In' });
    const { provider } = buildProvider([row], [
      {
        ID: 'audit-1',
        Action: 'Confirmed',
        Source: 'Admin',
        NewValue: '{"State":"Opted In"}',
        __mj_CreatedAt: new Date('2026-12-17T10:00:00Z'),
      },
    ]);

    const fixture = await RenderComponentFixture(CommsPrincipalPreferencesTabComponent, {
      inputs: { Provider: provider, Metadata: makeEmptyMetadata() },
    });
    await fixture.whenStable();
    fixture.detectChanges();

    const auditBtn = QueryAll<HTMLButtonElement>(fixture, 'tbody button').find((b) =>
      b.textContent?.includes('Audit'),
    );
    expect(auditBtn).toBeTruthy();
    auditBtn!.click();
    await fixture.whenStable();
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent ?? '';
    expect(text).toContain('Confirmed');
    expect(text).toContain('Admin');
  });
});

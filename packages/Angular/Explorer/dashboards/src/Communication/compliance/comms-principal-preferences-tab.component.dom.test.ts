import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, IRemoteOperationProvider, IRunViewProvider, RunViewParams } from '@memberjunction/core';
import type {
  CommsTransitionPrincipalPreferenceOutput,
  MJCommunicationConsentAuditLogEntity,
  MJCommunicationPreferenceEntity,
} from '@memberjunction/core-entities';
import { CreateFakeProvider, QueryAll, RenderComponentFixture } from '@memberjunction/ng-test-utils';
import { CommsPrincipalPreferencesTabComponent, type PrincipalPreferenceRow } from './comms-principal-preferences-tab.component';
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

type PreferenceState = PrincipalPreferenceRow['State'];

function makePrincipalPref(overrides: Partial<PrincipalPreferenceRow>): PrincipalPreferenceRow {
  return {
    ID: 'pp-1',
    EntityID: 'ent-contacts',
    Entity: 'Contacts',
    RecordID: 'rec-101',
    CommunicationPreferenceID: 'pref-news',
    CommunicationPreference: 'Product Updates',
    CommunicationSender: 'Marketing Campaigns',
    State: 'Pending',
    OptInMethod: 'Double',
    ConsentSource: 'Signup Form',
    ExpiresAt: null,
    ...overrides,
  };
}

/**
 * Stands in for the server: applies the `ExtraFilter` the component sends (state + search), pages
 * with `StartRow` / `MaxRows`, and reports the full matching total — the parts of RunView the
 * paging and filtering fixes depend on.
 */
function runPreferenceQuery(table: PrincipalPreferenceRow[], params: RunViewParams) {
  const filter = typeof params.ExtraFilter === 'string' ? params.ExtraFilter : '';
  const state = /State = '([^']+)'/.exec(filter)?.[1];
  const pattern = /LOWER\(RecordID\) LIKE @pattern ESCAPE '!'/.test(filter) ? params.Parameters?.['pattern'] : undefined;
  const search = typeof pattern === 'string' ? pattern.slice(1, -1) : undefined;
  const matching = table.filter(
    (row) => (!state || row.State === state) && (!search || row.RecordID.toLowerCase().includes(search)),
  );
  const startRow = params.StartRow ?? 0;
  const page = params.ResultType === 'count_only' ? [] : matching.slice(startRow, startRow + (params.MaxRows ?? matching.length));
  return { Success: true, Results: page, RowCount: page.length, TotalRowCount: matching.length };
}

describe('CommsPrincipalPreferencesTabComponent DOM', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** `table` is the server's stored rows; tests mutate it to model what a transition persisted. */
  function buildProvider(
    table: PrincipalPreferenceRow[],
    auditRows: Partial<MJCommunicationConsentAuditLogEntity>[] = [],
    transitionOutput?: CommsTransitionPrincipalPreferenceOutput,
  ) {
    const fakeProvider = CreateFakeProvider({
      currentUser: { ID: 'admin-1', Name: 'Admin', Type: 'Owner' },
      runViewResults: () => auditRows,
    }) as IMetadataProvider & Partial<IRemoteOperationProvider> & Partial<IRunViewProvider>;

    const runViewsSpy = vi.fn(async (paramsList: RunViewParams[]) => paramsList.map((p) => runPreferenceQuery(table, p)));
    fakeProvider.RunViews = runViewsSpy as unknown as IRunViewProvider['RunViews'];

    const routeSpy = vi.fn(async () => ({
      Success: true,
      Output: transitionOutput ?? {
        Success: true,
        PrincipalPreferenceID: table[0]?.ID ?? 'pp-1',
        State: 'Opted In' as const,
        ConfirmedAt: '2026-12-18T12:00:00.000Z',
        ConsentSource: 'Admin',
        ChangedByUserID: 'admin-1',
        ConsentAuditLogID: 'audit-1',
      },
    }));
    fakeProvider.RouteOperation = routeSpy as unknown as IRemoteOperationProvider['RouteOperation'];
    return { provider: fakeProvider, routeSpy, runViewsSpy };
  }

  async function render(provider: IMetadataProvider, metadata = makeEmptyMetadata()) {
    const fixture = await RenderComponentFixture(CommsPrincipalPreferencesTabComponent, {
      inputs: { Provider: provider, Metadata: metadata },
    });
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture;
  }

  function manyRows(count: number, state: PreferenceState): PrincipalPreferenceRow[] {
    return Array.from({ length: count }, (_, i) => makePrincipalPref({ ID: `pp-${state}-${i}`, RecordID: `rec-${i}`, State: state }));
  }

  it('renders consent summary counts and principal preference rows from RunView', async () => {
    const { provider, runViewsSpy } = buildProvider([
      makePrincipalPref({ ID: 'pp-1', RecordID: 'contact-1', State: 'Opted In' }),
      makePrincipalPref({ ID: 'pp-2', RecordID: 'contact-2', State: 'Pending' }),
      makePrincipalPref({ ID: 'pp-3', RecordID: 'contact-3', State: 'Opted Out' }),
    ]);

    const fixture = await render(provider, makeEmptyMetadata([{ ID: 'pref-news', Name: 'Product Updates' }]));

    const text = fixture.nativeElement.textContent ?? '';
    expect(text).toContain('Opted In: 1');
    expect(text).toContain('Pending Confirmation: 1');
    expect(text).toContain('Opted Out: 1');
    expect(QueryAll(fixture, 'tbody tr')).toHaveLength(3);

    // One batch: the page as read-only rows, plus one count per state.
    expect(runViewsSpy).toHaveBeenCalledTimes(1);
    const batch = runViewsSpy.mock.calls[0][0];
    expect(batch.map((p) => p.ResultType)).toEqual(['simple', 'count_only', 'count_only', 'count_only']);
    expect(batch[0].Fields).toContain('State');
  });

  it('sends the state filter and search text to the server instead of filtering the loaded page', async () => {
    const { provider, runViewsSpy } = buildProvider([
      makePrincipalPref({ ID: 'pp-1', RecordID: 'maya-lin', State: 'Opted In' }),
      makePrincipalPref({ ID: 'pp-2', RecordID: 'jordan-patel', State: 'Pending' }),
    ]);
    const fixture = await render(provider);
    const comp = fixture.componentInstance;

    comp.StateFilter = 'Pending';
    await comp.ApplyFilters();
    fixture.detectChanges();
    expect(runViewsSpy.mock.calls.at(-1)?.[0][0].ExtraFilter).toBe("State = 'Pending'");
    expect(QueryAll(fixture, 'tbody tr')).toHaveLength(1);
    expect(fixture.nativeElement.textContent).toContain('jordan-patel');
    // The state pills describe every state under the other filters, not just the filtered one.
    expect(fixture.nativeElement.textContent).toContain('Opted In: 1');

    comp.StateFilter = '';
    comp.SearchText = 'maya';
    await comp.ApplyFilters();
    fixture.detectChanges();
    expect(runViewsSpy.mock.calls.at(-1)?.[0][0].ExtraFilter).toContain("LOWER(RecordID) LIKE @pattern ESCAPE '!'");
    expect(runViewsSpy.mock.calls.at(-1)?.[0][0].Parameters).toEqual({ pattern: '%maya%' });
    expect(QueryAll(fixture, 'tbody tr')).toHaveLength(1);
    expect(fixture.nativeElement.textContent).toContain('maya-lin');
    expect(fixture.nativeElement.textContent).toContain('Pending Confirmation: 0');
  });

  it('finds a matching row that is beyond the first page', async () => {
    // 250 opted-in rows fill the first page of 200; the only Pending row sorts last.
    const table = [...manyRows(250, 'Opted In'), makePrincipalPref({ ID: 'pp-late', RecordID: 'late-pending', State: 'Pending' })];
    const { provider } = buildProvider(table);
    const fixture = await render(provider);
    const comp = fixture.componentInstance;

    expect(comp.Preferences).toHaveLength(200);
    expect(comp.PendingCount).toBe(1);
    expect(comp.Preferences.some((row) => row.ID === 'pp-late')).toBe(false);

    comp.StateFilter = 'Pending';
    await comp.ApplyFilters();
    expect(comp.Preferences.map((row) => row.ID)).toEqual(['pp-late']);
    expect(comp.HasMore).toBe(false);
  });

  it('pages with Load more using StartRow and never repeats a row', async () => {
    const { provider, runViewsSpy } = buildProvider(manyRows(250, 'Opted In'));
    const fixture = await render(provider);
    const comp = fixture.componentInstance;

    expect(comp.Preferences).toHaveLength(200);
    expect(comp.TotalMatchingCount).toBe(250);
    expect(comp.HasMore).toBe(true);
    expect(fixture.nativeElement.textContent).toContain('Showing 200 of 250');

    const loadMore = QueryAll(fixture, '.comms-load-more button')[0] as HTMLButtonElement | undefined;
    expect(loadMore).toBeTruthy();
    loadMore!.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(runViewsSpy.mock.calls.at(-1)?.[0][0].StartRow).toBe(200);
    expect(comp.Preferences).toHaveLength(250);
    expect(new Set(comp.Preferences.map((row) => row.ID)).size).toBe(250);
    expect(comp.HasMore).toBe(false);
    expect(QueryAll(fixture, '.comms-load-more button')).toHaveLength(0);
  });

  it('confirms a Pending preference via the remote operation and reloads the stored state', async () => {
    const table = [makePrincipalPref({ ID: 'pp-pending', RecordID: 'lead-7', State: 'Pending' })];
    const { provider, routeSpy, runViewsSpy } = buildProvider(table);
    routeSpy.mockImplementationOnce(async () => {
      table[0] = { ...table[0], State: 'Opted In' };
      return { Success: true, Output: { Success: true, PrincipalPreferenceID: 'pp-pending', State: 'Opted In' as const, ConfirmedAt: '', ConsentSource: 'Admin', ChangedByUserID: 'admin-1', ConsentAuditLogID: 'audit-1' } };
    });
    const fixture = await render(provider);

    const confirmBtn = QueryAll(fixture, 'tbody button').find((b) => b.textContent?.includes('Confirm')) as HTMLButtonElement | undefined;
    expect(confirmBtn).toBeTruthy();
    confirmBtn!.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(routeSpy).toHaveBeenCalledWith(
      'Communications.TransitionPrincipalPreference',
      { PrincipalPreferenceID: 'pp-pending', Action: 'Confirm' },
      expect.anything(),
    );
    expect(runViewsSpy).toHaveBeenCalledTimes(2);
    expect(fixture.nativeElement.textContent).toContain('Opted In: 1');
    expect(fixture.nativeElement.textContent).toContain('Pending Confirmation: 0');
    expect(fixture.nativeElement.textContent).toContain('Confirmed double opt-in consent.');
  });

  it('shows the server error and reloads the row when a transition is rejected', async () => {
    // The loaded row is stale: another admin already opted this principal out.
    const table = [makePrincipalPref({ ID: 'pp-stale', RecordID: 'lead-9', State: 'Pending' })];
    const { provider, runViewsSpy } = buildProvider(table, [], {
      Success: false,
      ErrorMessage: 'Cannot confirm: preference is Opted Out, not Pending.',
    } as CommsTransitionPrincipalPreferenceOutput);
    const fixture = await render(provider);
    table[0] = { ...table[0], State: 'Opted Out' };

    await fixture.componentInstance.ConfirmPreference(fixture.componentInstance.Preferences[0]);
    fixture.detectChanges();

    expect(runViewsSpy).toHaveBeenCalledTimes(2);
    const alert = fixture.nativeElement.querySelector('mj-alert');
    expect(alert?.textContent).toContain('Cannot confirm: preference is Opted Out, not Pending.');
    expect(fixture.componentInstance.StatusMessage).toBe('');
    expect(fixture.componentInstance.Preferences[0].State).toBe('Opted Out');
    expect(fixture.nativeElement.textContent).toContain('Opted Out: 1');
    expect(QueryAll(fixture, 'tbody button').some((b) => b.textContent?.includes('Confirm'))).toBe(false);
  });

  it('shows empty state message when no rows match', async () => {
    const { provider } = buildProvider([]);
    const fixture = await render(provider);
    expect(fixture.nativeElement.textContent).toContain('No principal preferences match the current filters.');
  });

  it('opens the append-only audit log panel for a selected preference row', async () => {
    const { provider } = buildProvider([makePrincipalPref({ ID: 'pp-audit', RecordID: 'rec-audit', State: 'Opted In' })], [
      {
        ID: 'audit-1',
        Action: 'Confirmed',
        Source: 'Admin',
        NewValue: '{"State":"Opted In"}',
        __mj_CreatedAt: new Date('2026-12-17T10:00:00Z'),
      },
    ]);
    const fixture = await render(provider);

    const auditBtn = QueryAll(fixture, 'tbody button').find((b) => b.textContent?.includes('Audit')) as HTMLButtonElement | undefined;
    expect(auditBtn).toBeTruthy();
    auditBtn!.click();
    await fixture.whenStable();
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent ?? '';
    expect(text).toContain('Confirmed');
    expect(text).toContain('Admin');
  });
});

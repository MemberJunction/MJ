import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UserInfo, WellKnownUserSource, type EntityInfo, type IMetadataProvider } from '@memberjunction/core';
import type { InboxSaveCalendarAvailabilityAccountInput } from '@memberjunction/core-entities';
import { InboxSaveCalendarAvailabilityAccountServerOperation } from '../scheduling/scheduling-remote-operations.js';

/**
 * `Inbox.SaveCalendarAvailabilityAccount` is the supported way for an ordinary user to create or
 * edit their own calendar availability account: the entity itself grants the UI role no direct
 * permissions. These tests pin that a user with no entity permission can save their own account,
 * and that the ownership check still stops a user from editing someone else's account.
 */

const OWNER_ID = 'a1000000-0000-4000-8000-000000000001';
const OTHER_ID = 'a1000000-0000-4000-8000-000000000002';
const ADMIN_ID = 'a1000000-0000-4000-8000-000000000003';
const ACCOUNT_ID = 'b1000000-0000-4000-8000-000000000001';
const NEW_ACCOUNT_ID = 'b1000000-0000-4000-8000-000000000002';
const OWNER_UCA_ID = 'c1000000-0000-4000-8000-000000000001';
const OTHER_UCA_ID = 'c1000000-0000-4000-8000-000000000002';
const ADMIN_UCA_ID = 'c1000000-0000-4000-8000-000000000003';

interface FakeAccountRow {
  ID: string;
  OwnerUserID: string;
  UserConnectedAccountID?: string | null;
}

interface FakeConnectedAccountRow {
  ID: string;
  UserID: string;
  Status: string;
  ExternalEmail: string;
  Type: string;
  Label?: string;
}

/** Minimal stand-in for the calendar availability account entity the operation reads and writes. */
class FakeAccount {
  public ID: string | null = null;
  public OwnerUserID: string | null = null;
  public UserConnectedAccountID: string | null = null;
  public ProviderKey = '';
  public AccountIdentifier = '';
  public CalendarID = '';
  public DisplayName = '';
  public IncludeInFreeBusy = false;
  public AvailabilityScope = '';
  public ConflictCheckOnly = false;
  public IsDefaultWriteTarget = false;
  public BlockTentative = true;
  public ShadowSyncConfigJSON: string | null = null;
  public LatestResult: { CompleteMessage: string } | null = null;

  constructor(private readonly rows: FakeAccountRow[], private readonly saves: FakeAccount[]) {}

  public async Load(id: string): Promise<boolean> {
    const row = this.rows.find((r) => r.ID === id);
    if (!row) return false;
    this.ID = row.ID;
    this.OwnerUserID = row.OwnerUserID;
    this.UserConnectedAccountID = row.UserConnectedAccountID ?? null;
    return true;
  }

  public async Save(): Promise<boolean> {
    if (!this.ID) this.ID = NEW_ACCOUNT_ID;
    this.saves.push(this);
    return true;
  }
}

/** An entity whose permission check refuses everything, matching the UI role's metadata. */
function noAccessEntity(): EntityInfo {
  const entity = {
    GetUserPermisions: () => ({ CanRead: false, CanCreate: false, CanUpdate: false, CanDelete: false }),
  };
  return entity as unknown as EntityInfo;
}

function makeProvider(
  rows: FakeAccountRow[],
  saves: FakeAccount[],
  connectedAccounts: FakeConnectedAccountRow[] = [],
): IMetadataProvider {
  const provider = {
    EntityByName: () => noAccessEntity(),
    GetEntityObject: async () => new FakeAccount(rows, saves),
    RunView: async (params: { EntityName: string; ExtraFilter?: string }) => {
      if (params.EntityName === 'MJ: User Connected Accounts') {
        const filter = params.ExtraFilter ?? '';
        const idMatch = /\bID='([^']+)'/i.exec(filter);
        const userMatch = /\bUserID='([^']+)'/i.exec(filter);
        const filtered = connectedAccounts.filter((uca) => {
          if (idMatch && uca.ID.toLowerCase() !== idMatch[1].toLowerCase()) return false;
          if (userMatch && uca.UserID.toLowerCase() !== userMatch[1].toLowerCase()) return false;
          return uca.Status === 'Connected';
        });
        return { Success: true, Results: filtered };
      }
      return { Success: true, Results: [] };
    },
  };
  return provider as unknown as IMetadataProvider;
}

function uiUser(id: string, email: string): UserInfo {
  return new UserInfo(null, { ID: id, Name: email, Email: email, Type: 'User', IsActive: true });
}

function ownerAdminUser(id: string, email: string): UserInfo {
  return new UserInfo(null, { ID: id, Name: email, Email: email, Type: 'Owner', IsActive: true });
}

function makeInput(id?: string): InboxSaveCalendarAvailabilityAccountInput {
  return {
    ID: id,
    ProviderKey: 'Google',
    AccountIdentifier: 'calendar@example.com',
    DisplayName: 'Work calendar',
    IncludeInFreeBusy: true,
    AvailabilityScope: 'Both',
  };
}

describe('Inbox.SaveCalendarAvailabilityAccount access', () => {
  let rows: FakeAccountRow[];
  let saves: FakeAccount[];
  let provider: IMetadataProvider;

  beforeEach(() => {
    rows = [{ ID: ACCOUNT_ID, OwnerUserID: OWNER_ID, UserConnectedAccountID: OWNER_UCA_ID }];
    saves = [];
    provider = makeProvider(rows, saves, [
      {
        ID: OWNER_UCA_ID,
        UserID: OWNER_ID,
        Status: 'Connected',
        ExternalEmail: 'calendar@example.com',
        Type: 'Google',
      },
      {
        ID: OTHER_UCA_ID,
        UserID: OTHER_ID,
        Status: 'Connected',
        ExternalEmail: 'ceo@example.com',
        Type: 'MSGraph',
      },
      {
        ID: ADMIN_UCA_ID,
        UserID: ADMIN_ID,
        Status: 'Connected',
        ExternalEmail: 'admin-cal@example.com',
        Type: 'MSGraph',
      },
    ]);
    vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(null);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('lets a user with no entity permission create their own account when backed by a verified UserConnectedAccount', async () => {
    const user = uiUser(OWNER_ID, 'owner@example.com');
    const op = new InboxSaveCalendarAvailabilityAccountServerOperation();
    const result = await op.ExecuteServer(makeInput(), { provider, user, emitProgress: () => undefined });

    expect(result.Success).toBe(true);
    expect(result.Output?.Success).toBe(true);
    expect(result.Output?.AccountID).toBe(NEW_ACCOUNT_ID);
    expect(saves).toHaveLength(1);
    expect(saves[0].OwnerUserID).toBe(OWNER_ID);
    expect(saves[0].UserConnectedAccountID).toBe(OWNER_UCA_ID);
    expect(saves[0].AccountIdentifier).toBe('calendar@example.com');
  });

  it('lets a user with no entity permission update an account they own', async () => {
    const user = uiUser(OWNER_ID, 'owner@example.com');
    const op = new InboxSaveCalendarAvailabilityAccountServerOperation();
    const result = await op.ExecuteServer(makeInput(ACCOUNT_ID), { provider, user, emitProgress: () => undefined });

    expect(result.Success).toBe(true);
    expect(result.Output?.Success).toBe(true);
    expect(result.Output?.AccountID).toBe(ACCOUNT_ID);
    expect(saves).toHaveLength(1);
  });

  it('F-04: rejects arbitrary client-supplied AccountIdentifier (e.g. ceo@example.com) and cross-user UserConnectedAccountID', async () => {
    const user = uiUser(OWNER_ID, 'owner@example.com');
    const op = new InboxSaveCalendarAvailabilityAccountServerOperation();

    // Attack 1: arbitrary executive email without owning a connected account for it
    const spoofedRes = await op.ExecuteServer(
      {
        ProviderKey: 'MSGraph',
        AccountIdentifier: 'ceo@example.com',
        DisplayName: 'CEO Calendar',
        IncludeInFreeBusy: true,
        AvailabilityScope: 'Both',
      },
      { provider, user, emitProgress: () => undefined },
    );
    expect(spoofedRes.Output?.Success).toBe(false);
    expect(saves).toHaveLength(0);

    // Attack 2: linking to own connected account while overriding AccountIdentifier to ceo@example.com
    const overrideRes = await op.ExecuteServer(
      {
        ProviderKey: 'Google',
        AccountIdentifier: 'ceo@example.com',
        DisplayName: 'Spoofed Override',
        IncludeInFreeBusy: true,
        AvailabilityScope: 'Both',
        UserConnectedAccountID: OWNER_UCA_ID,
      } as InboxSaveCalendarAvailabilityAccountInput,
      { provider, user, emitProgress: () => undefined },
    );
    expect(overrideRes.Output?.Success).toBe(false);
    expect(overrideRes.Output?.ErrorMessage).toMatch(/must match the verified connected account email/i);
    expect(saves).toHaveLength(0);

    // Attack 3: linking directly to another user's UserConnectedAccountID
    const crossUserRes = await op.ExecuteServer(
      {
        ProviderKey: 'MSGraph',
        AccountIdentifier: 'ceo@example.com',
        DisplayName: 'Victim UCA',
        IncludeInFreeBusy: true,
        AvailabilityScope: 'Both',
        UserConnectedAccountID: OTHER_UCA_ID,
      } as InboxSaveCalendarAvailabilityAccountInput,
      { provider, user, emitProgress: () => undefined },
    );
    expect(crossUserRes.Output?.Success).toBe(false);
    expect(saves).toHaveLength(0);
  });

  it("refuses to update another user's account", async () => {
    const user = uiUser(OTHER_ID, 'other@example.com');
    const op = new InboxSaveCalendarAvailabilityAccountServerOperation();
    const result = await op.ExecuteServer(makeInput(ACCOUNT_ID), { provider, user, emitProgress: () => undefined });

    expect(result.Output?.Success).toBe(false);
    expect(result.Output?.ErrorMessage).toMatch(/does not exist or you do not have access/);
    expect(saves).toHaveLength(0);
  });

  it('refuses an inactive user', async () => {
    const user = new UserInfo(null, { ID: OWNER_ID, Name: 'x', Email: 'owner@example.com', Type: 'User', IsActive: false });
    const op = new InboxSaveCalendarAvailabilityAccountServerOperation();
    const result = await op.ExecuteServer(makeInput(), { provider, user, emitProgress: () => undefined });

    expect(result.Success).toBe(false);
    expect(result.ResultCode).toBe('FORBIDDEN');
    expect(saves).toHaveLength(0);
  });

  it('requires a verified UserConnectedAccountID for Owner/Admin external calendars and resolves AccountIdentifier from it', async () => {
    const admin = ownerAdminUser(ADMIN_ID, 'admin@example.com');
    const op = new InboxSaveCalendarAvailabilityAccountServerOperation();

    // 1. Owner/Admin creating external MSGraph calendar without a matching UserConnectedAccount is rejected
    const unlinkedRes = await op.ExecuteServer(
      {
        ProviderKey: 'MSGraph',
        AccountIdentifier: 'unlinked@example.com',
        DisplayName: 'Unlinked External Calendar',
        IncludeInFreeBusy: true,
        AvailabilityScope: 'Both',
      },
      { provider, user: admin, emitProgress: () => undefined },
    );
    expect(unlinkedRes.Output?.Success).toBe(false);
    expect(unlinkedRes.Output?.ErrorMessage).toMatch(/UserConnectedAccount/i);
    expect(saves).toHaveLength(0);

    // 2. Owner/Admin explicitly passing UserConnectedAccountID: null is rejected even when a UCA exists
    const explicitNullRes = await op.ExecuteServer(
      {
        ProviderKey: 'MSGraph',
        AccountIdentifier: 'admin-cal@example.com',
        DisplayName: 'Explicit Null UCA',
        IncludeInFreeBusy: true,
        AvailabilityScope: 'Both',
        UserConnectedAccountID: null,
      } as InboxSaveCalendarAvailabilityAccountInput,
      { provider, user: admin, emitProgress: () => undefined },
    );
    expect(explicitNullRes.Output?.Success).toBe(false);
    expect(explicitNullRes.Output?.ErrorMessage).toMatch(/UserConnectedAccountID/i);
    expect(saves).toHaveLength(0);

    // 3. Owner/Admin linking to another user's UserConnectedAccountID is rejected
    const crossUserRes = await op.ExecuteServer(
      {
        ProviderKey: 'MSGraph',
        AccountIdentifier: 'ceo@example.com',
        DisplayName: 'Other User UCA',
        IncludeInFreeBusy: true,
        AvailabilityScope: 'Both',
        UserConnectedAccountID: OTHER_UCA_ID,
      } as InboxSaveCalendarAvailabilityAccountInput,
      { provider, user: admin, emitProgress: () => undefined },
    );
    expect(crossUserRes.Output?.Success).toBe(false);
    expect(saves).toHaveLength(0);

    // 4. Owner/Admin saving with a verified UserConnectedAccountID succeeds and derives AccountIdentifier from it
    const verifiedRes = await op.ExecuteServer(
      {
        ProviderKey: 'MSGraph',
        AccountIdentifier: '',
        DisplayName: 'Admin M365 Calendar',
        IncludeInFreeBusy: true,
        AvailabilityScope: 'Both',
        UserConnectedAccountID: ADMIN_UCA_ID,
      } as InboxSaveCalendarAvailabilityAccountInput,
      { provider, user: admin, emitProgress: () => undefined },
    );
    expect(verifiedRes.Success).toBe(true);
    expect(verifiedRes.Output?.Success).toBe(true);
    expect(verifiedRes.Output?.AccountID).toBe(NEW_ACCOUNT_ID);
    expect(saves).toHaveLength(1);
    expect(saves[0].OwnerUserID).toBe(ADMIN_ID);
    expect(saves[0].UserConnectedAccountID).toBe(ADMIN_UCA_ID);
    expect(saves[0].AccountIdentifier).toBe('admin-cal@example.com');

    // 5. Owner/Admin LocalJson calendar still works without UserConnectedAccountID
    const localRes = await op.ExecuteServer(
      {
        ProviderKey: 'LocalJson',
        AccountIdentifier: 'local-fixture@example.com',
        DisplayName: 'Local Test Fixture',
        IncludeInFreeBusy: true,
        AvailabilityScope: 'Both',
      },
      { provider, user: admin, emitProgress: () => undefined },
    );
    expect(localRes.Success).toBe(true);
    expect(localRes.Output?.Success).toBe(true);
    expect(saves).toHaveLength(2);
    expect(saves[1].ProviderKey).toBe('LocalJson');
    expect(saves[1].UserConnectedAccountID).toBeNull();
    expect(saves[1].AccountIdentifier).toBe('local-fixture@example.com');
  });
});

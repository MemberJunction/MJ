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
const ACCOUNT_ID = 'b1000000-0000-4000-8000-000000000001';
const NEW_ACCOUNT_ID = 'b1000000-0000-4000-8000-000000000002';

interface FakeAccountRow {
  ID: string;
  OwnerUserID: string;
}

/** Minimal stand-in for the calendar availability account entity the operation reads and writes. */
class FakeAccount {
  public ID: string | null = null;
  public OwnerUserID: string | null = null;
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

function makeProvider(rows: FakeAccountRow[], saves: FakeAccount[]): IMetadataProvider {
  const provider = {
    EntityByName: () => noAccessEntity(),
    GetEntityObject: async () => new FakeAccount(rows, saves),
  };
  return provider as unknown as IMetadataProvider;
}

function uiUser(id: string, email: string): UserInfo {
  return new UserInfo(null, { ID: id, Name: email, Email: email, Type: 'User', IsActive: true });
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
    rows = [{ ID: ACCOUNT_ID, OwnerUserID: OWNER_ID }];
    saves = [];
    provider = makeProvider(rows, saves);
    vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(null);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('lets a user with no entity permission create their own account', async () => {
    const user = uiUser(OWNER_ID, 'owner@example.com');
    const op = new InboxSaveCalendarAvailabilityAccountServerOperation();
    const result = await op.ExecuteServer(makeInput(), { provider, user, emitProgress: () => undefined });

    expect(result.Success).toBe(true);
    expect(result.Output?.Success).toBe(true);
    expect(result.Output?.AccountID).toBe(NEW_ACCOUNT_ID);
    expect(saves).toHaveLength(1);
    expect(saves[0].OwnerUserID).toBe(OWNER_ID);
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
});

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  HandoffOfferRegistry,
  HANDOFF_OFFER_RETENTION_MS,
  HANDOFF_OFFER_TIMEOUT_MS,
  MAX_PENDING_OFFERS_PER_USER,
  OFFER_UNAVAILABLE,
  ToOfferView,
  type CreateOfferInput,
} from '../room-handoff/handoff-offer-registry';
import { EntityInfo, type BaseEntity, type DatabaseProviderBase, type IMetadataProvider, type RunViewResult, type UserInfo } from '@memberjunction/core';
import type { MJInteractionOfferEntity } from '@memberjunction/core-entities';
import { DatabaseProviderStub } from '@memberjunction/unit-testing';

const USER_A = '11111111-1111-1111-1111-111111111111';
const USER_B = '22222222-2222-2222-2222-222222222222';

type OfferRow = Pick<
  MJInteractionOfferEntity,
  'ID' | 'InteractionID' | 'TargetUserID' | 'Status' | 'ExpiresAt' | 'OfferedAt' | 'RespondedAt' | 'RoomName' | 'Mode'
>;

/** An offer entity with the members the registry uses: `Load` copies the stored row in, `Save` hands the changed row to `save`. */
function offerEntity(rows: OfferRow[], save: (changed: OfferRow) => Promise<boolean>): MJInteractionOfferEntity {
  const values = { ...rows[0], ID: '' };
  const entity = Object.assign({ ...values }, {
    LatestResult: { CompleteMessage: 'the database refused the save' },
    Load: async (id: string): Promise<boolean> => {
      const row = rows.find((r) => r.ID === id);
      Object.assign(entity, row);
      return row !== undefined;
    },
    Save: (): Promise<boolean> => save(entity),
  });
  return entity as unknown as MJInteractionOfferEntity;
}

/** One stored offer, and the lock on its row that every connection to the database shares. */
class OfferTable {
  /** Every save that reached the row, in order. */
  public readonly Saves: Array<{ Status: OfferRow['Status']; SavedBy: string | undefined; HeldRowLock: boolean }> = [];
  private locked = false;
  private readonly waiting: Array<() => void> = [];

  constructor(public readonly Row: OfferRow) {}

  /** Takes the row's lock, after the connection that holds it has released it. */
  public async Lock(): Promise<void> {
    while (this.locked) {
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    }
    this.locked = true;
  }

  public Unlock(): void {
    this.locked = false;
    this.waiting.shift()?.();
  }
}

/** One database connection to an {@link OfferTable}. The only SQL it accepts is the statement that locks the offer's row. */
class OfferConnection extends DatabaseProviderStub {
  /** Runs right after a view returned its rows. */
  public AfterRunView?: () => void;
  private holdsRowLock = false;

  constructor(private readonly table: OfferTable) {
    super();
  }

  public override async CreateIndependentInstance(): Promise<DatabaseProviderBase> { return new OfferConnection(this.table); }
  public override async CommitTransaction(): Promise<void> { await super.CommitTransaction(); this.releaseRowLock(); }
  public override async RollbackTransaction(): Promise<void> { await super.RollbackTransaction(); this.releaseRowLock(); }
  public override EntityByName(name: string): EntityInfo | undefined {
    return name === 'MJ: Interaction Offers'
      ? new EntityInfo({ ID: 'ENT-IO', Name: name, SchemaName: '__mj', BaseTable: 'InteractionOffer', Fields: [] })
      : undefined;
  }

  public override async GetEntityObject<T extends BaseEntity>(_entityName: string, user?: object): Promise<T> {
    const entity = offerEntity([this.table.Row], async (changed) => {
      // Lets another connection run while the save is under way
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      this.table.Saves.push({ Status: changed.Status, SavedBy: (user as UserInfo | undefined)?.ID, HeldRowLock: this.holdsRowLock });
      Object.assign(this.table.Row, { Status: changed.Status, RespondedAt: changed.RespondedAt });
      return true;
    });
    return entity as unknown as T;
  }

  public override async RunView<T>(): Promise<RunViewResult<T>> {
    const listed = this.table.Row.Status === 'Pending' ? [Object.assign(offerEntity([this.table.Row], async () => false), this.table.Row)] : [];
    this.AfterRunView?.();
    return { Success: true, Results: listed as unknown as T[], RowCount: listed.length, TotalRowCount: listed.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
  }

  public override async ExecuteSQL<T>(query: string): Promise<Array<T>> {
    if (!/^SELECT \[ID\] FROM \[__mj\]\.\[InteractionOffer\] WITH \(UPDLOCK, ROWLOCK\)/.test(query) || this.Depth === 0) {
      throw new Error(`Unexpected SQL: ${query}`);
    }
    await this.table.Lock();
    this.holdsRowLock = true;
    return [];
  }

  private releaseRowLock(): void {
    if (this.holdsRowLock) {
      this.holdsRowLock = false;
      this.table.Unlock();
    }
  }
}

function input(overrides: Partial<CreateOfferInput> = {}): CreateOfferInput {
  return { RoomName: 'call-1', TargetUserID: USER_A, Mode: 'warm', Summary: 'Wants a refund', CallerLabel: 'Phone caller ****1234', AgentName: 'Sage', ...overrides };
}

describe('HandoffOfferRegistry', () => {
  let now = 1_000_000;
  let registry: HandoffOfferRegistry;

  beforeEach(() => {
    registry = HandoffOfferRegistry.Instance;
    registry.Clear();
    now = 1_000_000;
    registry.SetClock(() => now);
  });

  it('is a process-wide singleton', () => {
    expect(HandoffOfferRegistry.Instance).toBe(HandoffOfferRegistry.Instance);
  });

  it('creates a pending offer that expires after the offer timeout', async () => {
    const offer = (await registry.Create(input()))!;
    expect(offer.Status).toBe('Pending');
    expect(offer.ExpiresAtMs - offer.CreatedAtMs).toBe(HANDOFF_OFFER_TIMEOUT_MS);
  });

  it('lists only the person\'s own pending offers, soonest to expire first', async () => {
    const first = (await registry.Create(input({ RoomName: 'a' })))!;
    now += 1000;
    const second = (await registry.Create(input({ RoomName: 'b' })))!;
    await registry.Create(input({ RoomName: 'c', TargetUserID: USER_B }));
    expect((await registry.PendingForUser(USER_A)).map((o) => o.OfferID)).toEqual([first.OfferID, second.OfferID]);
  });

  it('compares user ids case-insensitively (SQL Server and PostgreSQL disagree on case)', async () => {
    await registry.Create(input({ TargetUserID: USER_A.toUpperCase() }));
    expect(await registry.PendingForUser(USER_A.toLowerCase())).toHaveLength(1);
  });

  it('refuses more pending offers than the per-person cap', async () => {
    for (let i = 0; i < MAX_PENDING_OFFERS_PER_USER; i++) {
      expect(await registry.Create(input({ RoomName: `r${i}` }))).toBeDefined();
    }
    expect(await registry.Create(input({ RoomName: 'one-too-many' }))).toBeUndefined();
  });

  it('lets the target accept a pending offer exactly once', async () => {
    const offer = (await registry.Create(input()))!;
    const accepted = await registry.ResolveForUser(offer.OfferID, USER_A, 'Accepted');
    expect(accepted.Ok).toBe(true);
    expect((await registry.Get(offer.OfferID))?.Status).toBe('Accepted');
    expect((await registry.ResolveForUser(offer.OfferID, USER_A, 'Accepted')).Ok).toBe(false);
  });

  it('answers a stranger exactly as it answers a missing offer, so existence is not leaked', async () => {
    const offer = (await registry.Create(input()))!;
    const stranger = await registry.ResolveForUser(offer.OfferID, USER_B, 'Accepted');
    const missing = await registry.ResolveForUser('does-not-exist', USER_A, 'Accepted');
    expect(stranger).toEqual(missing);
    expect((await registry.Get(offer.OfferID))?.Status).toBe('Pending');
  });

  it('refuses to resolve an offer past its expiry', async () => {
    const offer = (await registry.Create(input()))!;
    now += HANDOFF_OFFER_TIMEOUT_MS + 1;
    expect((await registry.ResolveForUser(offer.OfferID, USER_A, 'Accepted')).Ok).toBe(false);
    expect(await registry.PendingForUser(USER_A)).toHaveLength(0);
  });

  it('closes a pending offer as expired or cancelled, and not twice', async () => {
    const offer = (await registry.Create(input()))!;
    expect((await registry.Close(offer.OfferID, 'Expired'))?.Status).toBe('Expired');
    expect(await registry.Close(offer.OfferID, 'Cancelled')).toBeUndefined();
  });

  it('keeps resolved offers listed for the retention window, then drops them', async () => {
    const offer = (await registry.Create(input()))!;
    await registry.ResolveForUser(offer.OfferID, USER_A, 'Declined');
    expect(await registry.ListForUser(USER_A)).toHaveLength(1);
    now += HANDOFF_OFFER_RETENTION_MS + 1;
    expect(await registry.ListForUser(USER_A)).toHaveLength(0);
  });

  it('finds the offers made from a room regardless of case and padding', async () => {
    await registry.Create(input({ RoomName: 'Call-XYZ' }));
    expect(await registry.ForRoom('  call-xyz ')).toHaveLength(1);
  });

  it('never puts the target user or any server-only field in the console view', async () => {
    const offer = (await registry.Create(input()))!;
    const view = ToOfferView(offer);
    expect(view).not.toHaveProperty('TargetUserID');
    expect(Object.keys(view).sort()).toEqual(
      ['AgentName', 'CallerLabel', 'CreatedAt', 'ExpiresAt', 'InteractionID', 'Mode', 'OfferID', 'RoomName', 'Status', 'Summary'].sort(),
    );
    expect(view.InteractionID).toBeNull();
    const offerWithInteraction = (await registry.Create(input({ InteractionID: 'int-456' })))!;
    expect(ToOfferView(offerWithInteraction).InteractionID).toBe('int-456');
    expect(new Date(view.ExpiresAt).getTime()).toBe(offer.ExpiresAtMs);
  });

  it('sweeps expired pending offers', async () => {
    const offer = (await registry.Create(input()))!;
    now += HANDOFF_OFFER_TIMEOUT_MS + 10;
    await registry.Sweep();
    expect((await registry.Get(offer.OfferID))?.Status).toBe('Expired');
  });

  it('handles two connections racing to accept an offer atomically: winning connection succeeds, losing connection receives OFFER_UNAVAILABLE', async () => {
    interface DbRow {
      ID: string;
      InteractionID: string;
      TargetUserID: string;
      Status: 'Pending' | 'Accepted' | 'Declined';
      ExpiresAt: Date;
      OfferedAt: Date;
      RoomName: string;
      Mode: 'warm' | 'cold';
    }

    const dbState = {
      acceptedCount: 0,
      rows: new Map<string, DbRow>([
        [
          'offer-race-1',
          {
            ID: 'offer-race-1',
            InteractionID: 'interaction-race-1',
            TargetUserID: USER_A,
            Status: 'Pending',
            ExpiresAt: new Date(Date.now() + 60000),
            OfferedAt: new Date(),
            RoomName: 'call-race',
            Mode: 'warm',
          },
        ],
      ]),
    };

    class MockOfferEntity {
      public ID = '';
      public InteractionID = '';
      public TargetUserID = '';
      public Status: 'Pending' | 'Accepted' | 'Declined' = 'Pending';
      public ExpiresAt: Date = new Date();
      public OfferedAt: Date = new Date();
      public RoomName = '';
      public Mode: 'warm' | 'cold' = 'warm';
      public OfferedByAgentID = '';
      public OfferedByAgent = 'Agent';
      public Summary = '';
      public CallerLabel = '';
      public RespondedAt?: Date;

      async Load(id: string): Promise<boolean> {
        const row = dbState.rows.get(id);
        if (!row) return false;
        this.ID = row.ID;
        this.InteractionID = row.InteractionID;
        this.TargetUserID = row.TargetUserID;
        this.Status = row.Status;
        this.ExpiresAt = row.ExpiresAt;
        this.OfferedAt = row.OfferedAt;
        this.RoomName = row.RoomName;
        this.Mode = row.Mode;
        return true;
      }

      async Save(): Promise<boolean> {
        // Enforce UX_InteractionOffer_OneAccepted: only one row per InteractionID can have Status = 'Accepted'
        if (this.Status === 'Accepted') {
          if (dbState.acceptedCount > 0) {
            // Unique filtered index violation in database
            throw new Error("Violation of UNIQUE KEY constraint 'UX_InteractionOffer_OneAccepted'. Cannot insert duplicate key in object 'admin.InteractionOffer'.");
          }
          dbState.acceptedCount++;
        }
        const row = dbState.rows.get(this.ID);
        if (row) {
          row.Status = this.Status;
        }
        return true;
      }
    }

    const mockProvider = {
      GetEntityObject: async <T>(_entityName: string): Promise<T> => {
        return new MockOfferEntity() as T;
      },
    } as IMetadataProvider;

    const testUser = { ID: USER_A, Name: 'User A', Email: 'usera@example.com' } as UserInfo;

    // Both connections race concurrently to accept the offer
    const [res1, res2] = await Promise.all([
      registry.ResolveForUser('offer-race-1', USER_A, 'Accepted', testUser, mockProvider),
      registry.ResolveForUser('offer-race-1', USER_A, 'Accepted', testUser, mockProvider),
    ]);

    const successes = [res1, res2].filter((r) => r.Ok);
    const failures = [res1, res2].filter((r) => !r.Ok);

    expect(successes).toHaveLength(1);
    expect(successes[0].Offer?.Status).toBe('Accepted');

    expect(failures).toHaveLength(1);
    expect(failures[0].Reason).toBe(OFFER_UNAVAILABLE);
  });

  it('prevents concurrent Close from overwriting an Accepted offer on a shared provider', async () => {
    interface DbRow {
      ID: string;
      InteractionID: string;
      TargetUserID: string;
      Status: 'Pending' | 'Accepted' | 'Declined' | 'Expired' | 'Cancelled';
      ExpiresAt: Date;
      OfferedAt: Date;
      RoomName: string;
      Mode: 'Warm' | 'Blind';
      RespondedAt?: Date;
    }

    const row: DbRow = {
      ID: 'offer-close-race-1',
      InteractionID: 'interaction-close-1',
      TargetUserID: USER_A,
      Status: 'Pending',
      ExpiresAt: new Date(now + 60_000),
      OfferedAt: new Date(now),
      RoomName: 'call-close-race',
      Mode: 'Warm',
    };

    let loadsSeen = 0;
    let releaseLoads!: () => void;
    const bothLoaded = new Promise<void>((r) => {
      releaseLoads = r;
    });

    class MockOfferEntity {
      public ID = '';
      public InteractionID = '';
      public TargetUserID = '';
      public Status: DbRow['Status'] = 'Pending';
      public ExpiresAt: Date = new Date();
      public OfferedAt: Date = new Date();
      public RoomName = '';
      public Mode: 'Warm' | 'Blind' = 'Warm';
      public OfferedByAgentID: string | null = null;
      public OfferedByAgent = 'Agent';
      public Summary = '';
      public CallerLabel = '';
      public RespondedAt?: Date;

      async Load(id: string): Promise<boolean> {
        if (id !== row.ID) return false;
        this.ID = row.ID;
        this.InteractionID = row.InteractionID;
        this.TargetUserID = row.TargetUserID;
        this.Status = row.Status;
        this.ExpiresAt = row.ExpiresAt;
        this.OfferedAt = row.OfferedAt;
        this.RoomName = row.RoomName;
        this.Mode = row.Mode;
        this.RespondedAt = row.RespondedAt;
        loadsSeen++;
        // On a serialized shared provider, only 1 Load runs before its Save completes;
        // on an unserialized provider, both Loads arrive concurrently and wait on each other.
        if (loadsSeen === 1) {
          await Promise.race([bothLoaded, new Promise<void>((r) => setTimeout(r, 25))]);
        } else {
          releaseLoads();
        }
        return true;
      }

      async Save(): Promise<boolean> {
        // Yield slightly when saving Cancelled so Accepted commits first (reproducing TLA trace)
        if (this.Status === 'Cancelled') {
          await new Promise<void>((r) => setTimeout(r, 10));
        }
        row.Status = this.Status;
        row.RespondedAt = this.RespondedAt;
        return true;
      }
    }

    const sharedProvider = {
      GetEntityObject: async <T>(): Promise<T> => new MockOfferEntity() as T,
    } as IMetadataProvider;
    const testUser = { ID: USER_A, Name: 'User A', Email: 'usera@example.com' } as UserInfo;

    const [resolveRes, closeRes] = await Promise.all([
      registry.ResolveForUser(row.ID, USER_A, 'Accepted', testUser, sharedProvider),
      registry.Close(row.ID, 'Cancelled', testUser, sharedProvider),
    ]);

    expect(resolveRes.Ok).toBe(true);
    expect(closeRes).toBeUndefined();
    expect(row.Status).toBe('Accepted');
  });

  describe('an offer in the database', () => {
    const SERVER = { ID: '33333333-3333-3333-3333-333333333333', Name: 'System', Email: 'system@example.com' } as UserInfo;
    const CALLER = { ID: USER_A, Name: 'User A', Email: 'usera@example.com' } as UserInfo;
    const pendingRow = (overrides: Partial<OfferRow> = {}): OfferRow => ({
      ID: 'offer-1',
      InteractionID: 'interaction-1',
      TargetUserID: USER_A,
      Status: 'Pending',
      ExpiresAt: new Date(now + 60_000),
      OfferedAt: new Date(now),
      RespondedAt: null,
      RoomName: 'call-1',
      Mode: 'Warm',
      ...overrides,
    });

    beforeEach(() => registry.Configure({ ContextUser: SERVER }));
    afterEach(() => {
      registry.Configure({ ContextUser: undefined });
      vi.restoreAllMocks();
    });

    it('is accepted for its target by the server identity, under the lock on its row', async () => {
      const table = new OfferTable(pendingRow());
      const accepted = await registry.ResolveForUser('offer-1', USER_A, 'Accepted', CALLER, new OfferConnection(table));
      expect(table.Saves).toEqual([{ Status: 'Accepted', SavedBy: SERVER.ID, HeldRowLock: true }]);
      expect(accepted.Ok).toBe(true);
    });

    it('stays Accepted when another connection cancels it at the same time', async () => {
      const table = new OfferTable(pendingRow());
      const [accepted, cancelled] = await Promise.all([
        registry.ResolveForUser('offer-1', USER_A, 'Accepted', CALLER, new OfferConnection(table)),
        registry.Close('offer-1', 'Cancelled', CALLER, new OfferConnection(table)),
      ]);
      expect(accepted.Ok).toBe(true);
      expect(cancelled).toBeUndefined();
      expect(table.Row.Status).toBe('Accepted');
    });

    it('stays Accepted when a sweep listed it as overdue just before', async () => {
      const table = new OfferTable(pendingRow({ ExpiresAt: new Date(now - 1) }));
      const connection = new OfferConnection(table);
      connection.AfterRunView = () => { table.Row.Status = 'Accepted'; };
      expect(await registry.Sweep(CALLER, connection)).toBe(0);
      expect(table.Row.Status).toBe('Accepted');
    });

    it('is expired by a sweep even when the save of another overdue offer fails', async () => {
      const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const rows = ['offer-1', 'offer-2'].map((ID) => pendingRow({ ID, ExpiresAt: new Date(now - 1) }));
      const save = async (changed: OfferRow): Promise<boolean> => {
        if (changed.ID === 'offer-1') {
          return false;
        }
        rows[1].Status = changed.Status;
        return true;
      };
      const provider = {
        GetEntityObject: async () => offerEntity(rows, save),
        RunView: async () => ({ Success: true, Results: rows.map((row) => Object.assign(offerEntity(rows, save), row)) }),
      } as unknown as IMetadataProvider;

      expect(await registry.Sweep(CALLER, provider)).toBe(1);
      expect(rows.map((row) => row.Status)).toEqual(['Pending', 'Expired']);
      expect(logged.mock.calls.flat().join(' ')).toContain('the database refused the save');
    });
  });
});


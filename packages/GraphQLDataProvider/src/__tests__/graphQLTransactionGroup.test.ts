import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock dependencies
vi.mock('graphql-request', () => ({
  gql: vi.fn((strings: TemplateStringsArray) => strings.join('')),
}));

vi.mock('@memberjunction/global', () => ({
  RegisterClass: vi.fn(() => (target: Function) => target),
  SafeJSONParse: vi.fn((str: string) => {
    try { return JSON.parse(str); } catch { return null; }
  }),
}));

vi.mock('@memberjunction/core', () => {
  class MockTransactionGroupBase {
    PendingTransactions: Array<{
      BaseEntity: { EntityInfo: { Name: string }; GetDataObjectJSON: () => Promise<string> };
      OperationType: string;
    }> = [];
    Variables: Array<{
      Name: string;
      FieldName: string;
      Type: string;
    }> = [];
    MapVariableEntityObjectToPosition(variable: Record<string, unknown>): number {
      return 0;
    }
  }

  return {
    TransactionGroupBase: MockTransactionGroupBase,
    // Stands in for core's wire-shape check: an object comes through, anything else is null.
    ReadConstraintViolation: (value: unknown) => (typeof value === 'object' && value !== null ? value : null),
    BaseEntityResult: class {
      Success = false;
      Type = '';
      Message: string | null = null;
      Error: unknown = null;
      Errors: unknown[] = [];
      StartedAt: Date | null = null;
      EndedAt: Date | null = null;
    },
    TransactionResult: class {
      Item: unknown;
      Result: unknown;
      Success: boolean;
      constructor(item: unknown, result: unknown, success: boolean) {
        this.Item = item;
        this.Result = result;
        this.Success = success;
      }
    },
  };
});

vi.mock('../graphQLDataProvider', () => ({
  GraphQLDataProvider: vi.fn(),
}));

import { GraphQLTransactionGroup } from '../graphQLTransactionGroup';
import { SafeJSONParse } from '@memberjunction/global';

describe('GraphQLTransactionGroup', () => {
  let mockProvider: {
    ExecuteGQL: ReturnType<typeof vi.fn>;
    IsFieldDirtyOnChain: ReturnType<typeof vi.fn>;
    ClearISAParentPreSaveSnapshots: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockProvider = {
      ExecuteGQL: vi.fn(),
      IsFieldDirtyOnChain: vi.fn((_entity: unknown, field: { Dirty: boolean }) => field.Dirty),
      ClearISAParentPreSaveSnapshots: vi.fn(),
    };
  });

  it('should create an instance with a provider', () => {
    const group = new GraphQLTransactionGroup(mockProvider as never);
    expect(group).toBeInstanceOf(GraphQLTransactionGroup);
  });

  it('should throw when ExecuteTransactionGroup fails', async () => {
    mockProvider.ExecuteGQL.mockResolvedValue(null);

    const group = new GraphQLTransactionGroup(mockProvider as never);
    // Access the protected method through type assertion
    const handleSubmit = (group as Record<string, Function>)['HandleSubmit'].bind(group);

    await expect(handleSubmit()).rejects.toThrow('Failed to execute transaction group');
  });

  it('should process transaction results when server responds', async () => {
    const mockResults = {
      ExecuteTransactionGroup: {
        Success: true,
        ErrorMessages: [],
        ResultsJSON: [
          JSON.stringify({ ID: '123', Name: 'Created Entity' }),
          JSON.stringify({ ID: '456', Name: 'Updated Entity' }),
        ],
      },
    };

    mockProvider.ExecuteGQL.mockResolvedValue(mockResults);

    const group = new GraphQLTransactionGroup(mockProvider as never);

    // Set up pending transactions
    group.PendingTransactions = [
      {
        BaseEntity: {
          EntityInfo: { Name: 'MJTestEntity' },
          GetDataObjectJSON: vi.fn().mockResolvedValue('{}'),
          RegisterResultHistoryEntry: vi.fn(),
        },
        OperationType: 'Create',
      },
      {
        BaseEntity: {
          EntityInfo: { Name: 'MJTestEntity' },
          GetDataObjectJSON: vi.fn().mockResolvedValue('{}'),
          RegisterResultHistoryEntry: vi.fn(),
        },
        OperationType: 'Update',
      },
    ];

    const handleSubmit = (group as Record<string, Function>)['HandleSubmit'].bind(group);
    const results = await handleSubmit();

    expect(results).toHaveLength(2);
    expect(mockProvider.ExecuteGQL).toHaveBeenCalledOnce();
  });

  it('should build correct variables for ExecuteGQL', async () => {
    const mockResults = {
      ExecuteTransactionGroup: {
        Success: true,
        ErrorMessages: [],
        ResultsJSON: [JSON.stringify({ ID: '123' })],
      },
    };

    mockProvider.ExecuteGQL.mockResolvedValue(mockResults);

    const group = new GraphQLTransactionGroup(mockProvider as never);
    group.PendingTransactions = [
      {
        BaseEntity: {
          EntityInfo: { Name: 'Users' },
          GetDataObjectJSON: vi.fn().mockResolvedValue('{"Name":"Test User"}'),
        },
        OperationType: 'Create',
      },
    ];

    const handleSubmit = (group as Record<string, Function>)['HandleSubmit'].bind(group);
    await handleSubmit();

    const callArgs = mockProvider.ExecuteGQL.mock.calls[0];
    const vars = callArgs[1];

    expect(vars.group).toBeDefined();
    expect(vars.group.Items).toHaveLength(1);
    expect(vars.group.Items[0].EntityName).toBe('Users');
    expect(vars.group.Items[0].OperationType).toBe('Create');
  });

  it('should mark every item failed when the server reports Success=false (rollback)', async () => {
    // On a server-side rollback, PrepareReturnValue still serializes each entity's in-memory
    // state into ResultsJSON — non-null payloads. Per-item success must therefore be gated on
    // the transaction-level Success flag, not on payload presence.
    const mockResults = {
      ExecuteTransactionGroup: {
        Success: false,
        ErrorMessages: ['{"Success":false}', '{"Success":false}'],
        ResultsJSON: [
          JSON.stringify({ ID: '123', Name: 'Would-be Created (rolled back)' }),
          JSON.stringify({ ID: '456', Name: 'Would-be Updated (rolled back)' }),
        ],
      },
    };

    mockProvider.ExecuteGQL.mockResolvedValue(mockResults);

    const group = new GraphQLTransactionGroup(mockProvider as never);
    group.PendingTransactions = [
      {
        BaseEntity: {
          EntityInfo: { Name: 'MJTestEntity' },
          GetDataObjectJSON: vi.fn().mockResolvedValue('{}'),
          RegisterResultHistoryEntry: vi.fn(),
        },
        OperationType: 'Create',
      },
      {
        BaseEntity: {
          EntityInfo: { Name: 'MJTestEntity' },
          GetDataObjectJSON: vi.fn().mockResolvedValue('{}'),
          RegisterResultHistoryEntry: vi.fn(),
        },
        OperationType: 'Update',
      },
    ];

    const handleSubmit = (group as Record<string, Function>)['HandleSubmit'].bind(group);
    const results = (await handleSubmit()) as Array<{ Success: boolean }>;

    expect(results).toHaveLength(2);
    for (const r of results) {
      expect(r.Success).toBe(false);
    }
  });

  /**
   * #4309: the server already returns WHY each row was refused — PrepareReturnValue maps
   * `ErrorMessages` from every entity's `LatestResult` — and the client threw it away, so a UI
   * could only report the generic "all changes have been rolled back". `TransactionResult`'s own
   * docstring points consumers at `BaseEntity.LatestResult`, so that is where the reason belongs.
   */
  it("registers the server's per-item refusal reason on the entity's result history", async () => {
    const mockResults = {
      ExecuteTransactionGroup: {
        Success: false,
        ErrorMessages: [
          JSON.stringify({
            Success: false,
            Type: 'create',
            Message: 'You may only assign a role that you hold yourself',
            Errors: [{ Source: 'RoleID', Message: 'You may only assign a role that you hold yourself' }],
          }),
        ],
        ResultsJSON: [JSON.stringify({ ID: '123', RoleID: null })],
      },
    };
    mockProvider.ExecuteGQL.mockResolvedValue(mockResults);

    const registered: Array<{ Message: string | null; Success: boolean }> = [];
    const group = new GraphQLTransactionGroup(mockProvider as never);
    group.PendingTransactions = [
      {
        BaseEntity: {
          EntityInfo: { Name: 'MJ: User Roles' },
          GetDataObjectJSON: vi.fn().mockResolvedValue('{}'),
          RegisterResultHistoryEntry: (r: { Message: string | null; Success: boolean }) => registered.push(r),
        },
        OperationType: 'Create',
      },
    ];

    const handleSubmit = (group as Record<string, Function>)['HandleSubmit'].bind(group);
    await handleSubmit();

    expect(registered).toHaveLength(1);
    expect(registered[0].Success).toBe(false);
    expect(registered[0].Message).toContain('You may only assign a role that you hold yourself');
  });

  it('sends an item\'s OldValues when the queued update carries them, and omits the key otherwise', async () => {
    mockProvider.ExecuteGQL.mockResolvedValue({
      ExecuteTransactionGroup: { Success: true, ErrorMessages: [], ResultsJSON: ['{"ID":"1"}', '{"ID":"2"}'] },
    });
    const group = new GraphQLTransactionGroup(mockProvider as never);
    const oldValues = [{ Key: 'ID', Value: '1' }, { Key: 'Name', Value: 'Old Name' }];
    group.PendingTransactions = [
      {
        BaseEntity: { EntityInfo: { Name: 'Users' }, GetDataObjectJSON: vi.fn().mockResolvedValue('{"ID":"1","Name":"New"}') },
        OperationType: 'Update',
        ExtraData: { ignoreDirtyState: true, oldValues },
      },
      {
        BaseEntity: { EntityInfo: { Name: 'Users' }, GetDataObjectJSON: vi.fn().mockResolvedValue('{"Name":"Created"}') },
        OperationType: 'Create',
      },
    ] as never;

    const handleSubmit = (group as Record<string, Function>)['HandleSubmit'].bind(group);
    await handleSubmit();

    const items = mockProvider.ExecuteGQL.mock.calls[0][1].group.Items;
    expect(items[0].OldValues).toEqual(oldValues);
    expect(Object.prototype.hasOwnProperty.call(items[1], 'OldValues')).toBe(false);
  });

  it("keeps the server's concurrency conflict details on the refused item's result", async () => {
    mockProvider.ExecuteGQL.mockResolvedValue({
      ExecuteTransactionGroup: {
        Success: false,
        ErrorMessages: [
          JSON.stringify({
            Success: false,
            Type: 'update',
            Message: 'Concurrent modification conflict on Users for field(s): Name.',
            ConcurrencyConflict: { ConflictingFields: ['Name'] },
          }),
        ],
        ResultsJSON: ['{"ID":"1"}'],
      },
    });
    const registered: Array<{ ConcurrencyConflict?: { ConflictingFields: string[] } }> = [];
    const group = new GraphQLTransactionGroup(mockProvider as never);
    group.PendingTransactions = [
      {
        BaseEntity: {
          EntityInfo: { Name: 'Users' },
          IsSaved: true,
          GetDataObjectJSON: vi.fn().mockResolvedValue('{}'),
          RegisterResultHistoryEntry: (r: { ConcurrencyConflict?: { ConflictingFields: string[] } }) => registered.push(r),
        },
        OperationType: 'Update',
        ExtraData: { ignoreDirtyState: true },
      },
    ] as never;

    const handleSubmit = (group as Record<string, Function>)['HandleSubmit'].bind(group);
    await handleSubmit();

    expect(registered).toHaveLength(1);
    expect(registered[0].ConcurrencyConflict).toEqual({ ConflictingFields: ['Name'] });
  });

  it("keeps the server's typed constraint violation on the refused item's result", async () => {
    const violation = { Kind: 'unique', EntityName: 'Users', FieldNames: ['Email'], RelatedEntityName: null };
    mockProvider.ExecuteGQL.mockResolvedValue({
      ExecuteTransactionGroup: {
        Success: false,
        ErrorMessages: [JSON.stringify({ Success: false, Type: 'create', Message: 'A User with this Email already exists.', ConstraintViolation: violation })],
        ResultsJSON: ['{"ID":"1"}'],
      },
    });
    const registered: Array<{ ConstraintViolation?: unknown }> = [];
    const group = new GraphQLTransactionGroup(mockProvider as never);
    group.PendingTransactions = [
      {
        BaseEntity: {
          EntityInfo: { Name: 'Users' },
          IsSaved: false,
          GetDataObjectJSON: vi.fn().mockResolvedValue('{}'),
          RegisterResultHistoryEntry: (r: { ConstraintViolation?: unknown }) => registered.push(r),
        },
        OperationType: 'Create',
      },
    ] as never;

    const handleSubmit = (group as Record<string, Function>)['HandleSubmit'].bind(group);
    await handleSubmit();

    expect(registered).toHaveLength(1);
    expect(registered[0].ConstraintViolation).toEqual(violation);
  });

  it('registers nothing for an item the server did NOT refuse, so no phantom failure is invented', async () => {
    // A partially-refused group: item 0 was ACCEPTED, item 1 was refused. Only the refusal has a
    // reason to report.
    //
    // Item 0's wire shape is taken from a live capture, not guessed, and it is the whole point of
    // this test: an accepted row still serializes as `Success: false` with an EMPTY message,
    // because `DatabaseProviderBase` registers its result before enrolling the row and only flips
    // it to true in the transaction callback — which never runs when the group is abandoned. So
    // `Success === false` cannot be the predicate; carrying an actual reason has to be. Keying on
    // the flag would overwrite `BaseEntity`'s own "Transaction group failed" with a blank message,
    // making the report WORSE for every non-refused row in a failed group.
    const mockResults = {
      ExecuteTransactionGroup: {
        Success: false,
        ErrorMessages: [
          JSON.stringify({ Success: false, Type: 'create', Message: '', Errors: [] }),
          JSON.stringify({ Success: false, Type: 'create', Message: 'Name cannot be null' }),
        ],
        ResultsJSON: [JSON.stringify({ ID: '123' }), JSON.stringify({ ID: '456' })],
      },
    };
    mockProvider.ExecuteGQL.mockResolvedValue(mockResults);

    const registeredPerItem: Array<Array<{ Message: string | null }>> = [[], []];
    const group = new GraphQLTransactionGroup(mockProvider as never);
    group.PendingTransactions = [0, 1].map((i) => ({
      BaseEntity: {
        EntityInfo: { Name: 'MJ: Lists' },
        GetDataObjectJSON: vi.fn().mockResolvedValue('{}'),
        RegisterResultHistoryEntry: (r: { Message: string | null }) => registeredPerItem[i].push(r),
      },
      OperationType: 'Create',
    }));

    const handleSubmit = (group as Record<string, Function>)['HandleSubmit'].bind(group);
    await handleSubmit();

    expect(registeredPerItem[0]).toHaveLength(0);
    expect(registeredPerItem[1]).toHaveLength(1);
    expect(registeredPerItem[1][0].Message).toContain('Name cannot be null');
  });

  it('registers nothing when the transaction SUCCEEDED', async () => {
    const mockResults = {
      ExecuteTransactionGroup: {
        Success: true,
        ErrorMessages: ['null'],
        ResultsJSON: [JSON.stringify({ ID: '123', Name: 'Created' })],
      },
    };
    mockProvider.ExecuteGQL.mockResolvedValue(mockResults);

    const registered: unknown[] = [];
    const group = new GraphQLTransactionGroup(mockProvider as never);
    group.PendingTransactions = [
      {
        BaseEntity: {
          EntityInfo: { Name: 'MJ: Lists' },
          GetDataObjectJSON: vi.fn().mockResolvedValue('{}'),
          RegisterResultHistoryEntry: (r: unknown) => registered.push(r),
        },
        OperationType: 'Create',
      },
    ];

    const handleSubmit = (group as Record<string, Function>)['HandleSubmit'].bind(group);
    await handleSubmit();

    expect(registered).toHaveLength(0);
  });

  it('should handle empty pending transactions', async () => {
    const mockResults = {
      ExecuteTransactionGroup: {
        Success: true,
        ErrorMessages: [],
        ResultsJSON: [],
      },
    };

    mockProvider.ExecuteGQL.mockResolvedValue(mockResults);

    const group = new GraphQLTransactionGroup(mockProvider as never);
    group.PendingTransactions = [];

    const handleSubmit = (group as Record<string, Function>)['HandleSubmit'].bind(group);
    const results = await handleSubmit();

    expect(results).toHaveLength(0);
  });

  it('should pass variables through correctly', async () => {
    const mockResults = {
      ExecuteTransactionGroup: {
        Success: true,
        ErrorMessages: [],
        ResultsJSON: [JSON.stringify({ ID: '123' })],
      },
    };

    mockProvider.ExecuteGQL.mockResolvedValue(mockResults);

    const group = new GraphQLTransactionGroup(mockProvider as never);
    group.PendingTransactions = [
      {
        BaseEntity: {
          EntityInfo: { Name: 'MJTestEntity' },
          GetDataObjectJSON: vi.fn().mockResolvedValue('{}'),
          RegisterResultHistoryEntry: vi.fn(),
        },
        OperationType: 'Create',
      },
    ];

    group.Variables = [
      { Name: 'testVar', FieldName: 'TargetID', Type: 'output' },
    ];

    const handleSubmit = (group as Record<string, Function>)['HandleSubmit'].bind(group);
    await handleSubmit();

    const callArgs = mockProvider.ExecuteGQL.mock.calls[0];
    const vars = callArgs[1];

    expect(vars.group.Variables).toHaveLength(1);
    expect(vars.group.Variables[0].Name).toBe('testVar');
    expect(vars.group.Variables[0].FieldName).toBe('TargetID');
    expect(vars.group.Variables[0].Type).toBe('output');
  });

  it('excludes clean, read-only, and NotLoaded non-PK fields from EntityObjectJSON on Update', async () => {
    const mockResults = {
      ExecuteTransactionGroup: {
        Success: true,
        ErrorMessages: [],
        ResultsJSON: [JSON.stringify({ ID: 'act-1', Name: 'Action 1', Description: 'Updated' })],
      },
    };
    mockProvider.ExecuteGQL.mockResolvedValue(mockResults);

    const getDataObjectJSON = vi.fn().mockImplementation(async (params?: { excludeFields?: string[] }) => {
      const full: Record<string, unknown> = {
        ID: 'act-1',
        Name: 'Action 1',
        Description: 'Updated',
        DriverClass: 'MyDriver',
        __mj_UpdatedAt: '2026-04-20T00:00:00Z',
      };
      for (const excluded of params?.excludeFields ?? []) {
        delete full[excluded];
      }
      return JSON.stringify(full);
    });

    const group = new GraphQLTransactionGroup(mockProvider as never);
    group.PendingTransactions = [
      {
        BaseEntity: {
          EntityInfo: { Name: 'MJ: Actions' },
          Fields: [
            { Name: 'ID', IsPrimaryKey: true, ReadOnly: true, NotLoaded: false, Dirty: false },
            { Name: 'Name', IsPrimaryKey: false, ReadOnly: false, NotLoaded: false, Dirty: false },
            { Name: 'Description', IsPrimaryKey: false, ReadOnly: false, NotLoaded: false, Dirty: true },
            { Name: 'DriverClass', IsPrimaryKey: false, ReadOnly: false, NotLoaded: false, Dirty: false },
            { Name: '__mj_UpdatedAt', IsPrimaryKey: false, ReadOnly: true, NotLoaded: false, Dirty: false },
          ],
          GetDataObjectJSON: getDataObjectJSON,
          RegisterResultHistoryEntry: vi.fn(),
        },
        OperationType: 'Update',
      },
    ] as unknown as typeof group.PendingTransactions;

    const handleSubmit = (group as Record<string, Function>)['HandleSubmit'].bind(group);
    await handleSubmit();

    expect(getDataObjectJSON).toHaveBeenCalledWith(
      expect.objectContaining({
        excludeFields: ['Name', 'DriverClass', '__mj_UpdatedAt'],
      })
    );
    const callArgs = mockProvider.ExecuteGQL.mock.calls[0];
    const sentItem = callArgs[1].group.Items[0];
    expect(JSON.parse(sentItem.EntityObjectJSON)).toEqual({
      ID: 'act-1',
      Description: 'Updated',
    });
  });

  it('sends all loaded fields on Update when ExtraData.ignoreDirtyState is true', async () => {
    const mockResults = {
      ExecuteTransactionGroup: {
        Success: true,
        ErrorMessages: [],
        ResultsJSON: [JSON.stringify({ ID: 'act-1', Name: 'Action 1', Description: 'Updated' })],
      },
    };
    mockProvider.ExecuteGQL.mockResolvedValue(mockResults);

    const getDataObjectJSON = vi.fn().mockResolvedValue(
      JSON.stringify({ ID: 'act-1', Name: 'Action 1', Description: 'Updated' })
    );

    const group = new GraphQLTransactionGroup(mockProvider as never);
    group.PendingTransactions = [
      {
        BaseEntity: {
          EntityInfo: { Name: 'MJ: Actions' },
          Fields: [
            { Name: 'ID', IsPrimaryKey: true, ReadOnly: true, NotLoaded: false, Dirty: false },
            { Name: 'Name', IsPrimaryKey: false, ReadOnly: false, NotLoaded: false, Dirty: false },
            { Name: 'Description', IsPrimaryKey: false, ReadOnly: false, NotLoaded: false, Dirty: true },
          ],
          GetDataObjectJSON: getDataObjectJSON,
          RegisterResultHistoryEntry: vi.fn(),
        },
        OperationType: 'Update',
        ExtraData: { ignoreDirtyState: true },
      },
    ] as unknown as typeof group.PendingTransactions;

    const handleSubmit = (group as Record<string, Function>)['HandleSubmit'].bind(group);
    await handleSubmit();

    expect(getDataObjectJSON).toHaveBeenCalledWith();
  });
});


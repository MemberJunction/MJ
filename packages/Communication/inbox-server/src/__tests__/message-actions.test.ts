import { afterEach, describe, expect, it, vi } from 'vitest';
import { MJGlobal, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import {
  AgentExecutionContext,
  BaseRemotableOperation,
  EntityPermissionType,
  type IMetadataProvider,
  type UserInfo,
} from '@memberjunction/core';
import { NodeAsyncAgentExecutionContextTracker } from '@memberjunction/generic-database-provider';
import type {
  MJInboxAccountEntity,
  MJInboxChannelTypeEntity,
  MJInboxEntityLinkEntity,
  MJInboxEntityResolverEntity,
  MJInboxMessageEntity,
  MJInboxThreadEntity,
} from '@memberjunction/core-entities';
import {
  BaseInboxMessageAction,
  InboxExecuteMessageActionServerOperation,
  InboxListMessageActionsServerOperation,
  InboxMessageActionRegistry,
  InboxService,
  LoadInboxServer,
  type InboxMessageActionContext,
  type InboxMessageActionOffer,
  type InboxMessageActionResult,
} from '../index.js';

LoadInboxServer();

const TEST_HMAC_SECRET = 'axis5-message-actions-test-hmac-secret';
const USER_CLAIRE_ID = 'a1000000-0000-4000-8000-000000000001';
const USER_OTHER_ID = 'a1000000-0000-4000-8000-000000000002';
const AGENT_UNBOUND_ID = 'a2000000-0000-4000-8000-000000000001';
const CHANNEL_TYPE_ID = 'a3000000-0000-4000-8000-000000000001';
const ACCOUNT_CLAIRE_ID = 'a4000000-0000-4000-8000-000000000001';
const CONNECTED_ACCT_CLAIRE_ID = 'a4000000-0000-4000-8000-000000000099';
const THREAD_HENRI_ID = 'a5000000-0000-4000-8000-000000000001';
const MSG_HENRI_ID = 'a6000000-0000-4000-8000-000000000001';
const RESOLVER_ID = 'a7000000-0000-4000-8000-000000000001';
const ENT_PEOPLE_ID = 'a8000000-0000-4000-8000-000000000001';
const ENT_ORGS_ID = 'a8000000-0000-4000-8000-000000000002';
const ENT_DEALS_ID = 'a8000000-0000-4000-8000-000000000003';
const ENT_THREADS_ID = 'a8000000-0000-4000-8000-000000000004';
const ENT_MESSAGES_ID = 'a8000000-0000-4000-8000-000000000005';
const ENT_LINKS_ID = 'a8000000-0000-4000-8000-000000000006';
const PERSON_HENRI_ID = 'b1000000-0000-4000-8000-000000000001';
const ORG_CREAMERY_ID = 'b2000000-0000-4000-8000-000000000001';
const DEAL_RENEWAL_ID = 'b3000000-0000-4000-8000-000000000001';

function makeUser(id: string, name: string, email: string): UserInfo {
  return {
    ID: id,
    Name: name,
    Email: email,
    Type: 'User',
    IsActive: true,
    UserRoles: [{ RoleID: 'r-1', Role: 'UI' }],
  } as unknown as UserInfo;
}

interface MockEntityInfo {
  ID: string;
  Name: string;
  PrimaryKeys: Array<{ Name: string }>;
  FirstPrimaryKey: { Name: string };
  NameField: { Name: string };
  Fields: Array<{ Name: string; MaxLength: number; GetUserFieldPermissions: () => { CanRead: boolean } }>;
  FieldLevelSecurityApplies: boolean;
  CheckPermissions: () => boolean;
  GetUserPermisions: () => { CanRead: boolean; CanCreate: boolean; CanUpdate: boolean; CanDelete: boolean };
}

function makeEntityInfo(id: string, name: string, nameField = 'Name'): MockEntityInfo {
  return {
    ID: id,
    Name: name,
    PrimaryKeys: [{ Name: 'ID' }],
    FirstPrimaryKey: { Name: 'ID' },
    NameField: { Name: nameField },
    Fields: [
      { Name: 'ID', MaxLength: 36, GetUserFieldPermissions: () => ({ CanRead: true }) },
      { Name: nameField, MaxLength: 255, GetUserFieldPermissions: () => ({ CanRead: true }) },
      { Name: 'TargetDisplayName', MaxLength: 255, GetUserFieldPermissions: () => ({ CanRead: true }) },
    ],
    FieldLevelSecurityApplies: false,
    get EffectiveReadFieldSecurityApplies() { return this.FieldLevelSecurityApplies; },
    CheckPermissions: () => true,
    GetUserPermisions: () => ({
      CanRead: true,
      CanCreate: true,
      CanUpdate: true,
      CanDelete: true,
    }),
  };
}

function removeTestRegistrations(keys: ReadonlyArray<string>): void {
  const cf = MJGlobal.Instance.ClassFactory as unknown as {
    _registrations: Array<{ Key: string | null }>;
  };
  const lower = new Set(keys.map((k) => k.toLowerCase()));
  cf._registrations = cf._registrations.filter(
    (r) => !r.Key || !lower.has(r.Key.trim().toLowerCase()),
  );
}

function createInMemoryInboxHarness(options?: {
  InitialLinks?: Array<Partial<MJInboxEntityLinkEntity>>;
  AccountConnectedId?: string | null;
}) {
  const claire = makeUser(USER_CLAIRE_ID, 'Claire Dubois', 'claire.dubois@icf-cheese.example');
  const otherUser = makeUser(USER_OTHER_ID, 'Other User', 'other@icf-cheese.example');

  const entities: MockEntityInfo[] = [
    makeEntityInfo(ENT_PEOPLE_ID, 'MJ_BizApps_Common: People', 'DisplayName'),
    makeEntityInfo(ENT_ORGS_ID, 'MJ_BizApps_Common: Organizations', 'Name'),
    makeEntityInfo(ENT_DEALS_ID, 'MJ_BizApps_Sales: Deals', 'Name'),
    makeEntityInfo(ENT_THREADS_ID, 'MJ: Inbox Threads', 'Subject'),
    makeEntityInfo(ENT_MESSAGES_ID, 'MJ: Inbox Messages', 'Subject'),
    makeEntityInfo(ENT_LINKS_ID, 'MJ: Inbox Entity Links', 'TargetDisplayName'),
  ];

  const thread: MJInboxThreadEntity = {
    ID: THREAD_HENRI_ID,
    AccountID: ACCOUNT_CLAIRE_ID,
    OwnerUserID: USER_CLAIRE_ID,
    ProviderThreadID: 'prov-thr-henri-1',
    Subject: 'Artisan Creamery 2027 ICF Renewal',
    Snippet: 'Bonjour Claire, let us finalize our 2027 ICF renewal.',
    Status: 'Open',
    IsExternalAudience: true,
    PromotionState: 'None',
    GetAll: () => ({ ID: THREAD_HENRI_ID, Subject: 'Artisan Creamery 2027 ICF Renewal' }),
  } as unknown as MJInboxThreadEntity;

  const message: MJInboxMessageEntity = {
    ID: MSG_HENRI_ID,
    ThreadID: THREAD_HENRI_ID,
    AccountID: ACCOUNT_CLAIRE_ID,
    OwnerUserID: USER_CLAIRE_ID,
    ProviderMessageID: 'prov-msg-henri-1',
    Direction: 'Inbound',
    MessageKind: 'Original',
    SenderName: 'Henri Dubois',
    SenderAddress: 'henri@artisan-creamery.example',
    RecipientsJSON: JSON.stringify([
      { Name: 'Claire Dubois', Address: 'claire.dubois@icf-cheese.example', Role: 'To', IsExternal: false },
    ]),
    Subject: 'Artisan Creamery 2027 ICF Renewal',
    BodyPlainText: 'Bonjour Claire, we are ready to review the 2027 Artisan Creamery sponsorship.',
    IsDraft: false,
    OutboxState: 'None',
    GetAll: () => ({ ID: MSG_HENRI_ID, SenderAddress: 'henri@artisan-creamery.example' }),
  } as unknown as MJInboxMessageEntity;

  const account: MJInboxAccountEntity = {
    ID: ACCOUNT_CLAIRE_ID,
    ChannelTypeID: CHANNEL_TYPE_ID,
    OwnerUserID: USER_CLAIRE_ID,
    UserConnectedAccountID:
      options?.AccountConnectedId !== undefined ? options.AccountConnectedId : CONNECTED_ACCT_CLAIRE_ID,
    AccountScope: 'Personal',
    DisplayLabel: 'Claire ICF Mail',
    AddressOrHandle: 'claire.dubois@icf-cheese.example',
    IsActive: true,
    SyncPolicyJSON: null,
  } as unknown as MJInboxAccountEntity;

  const channelType: MJInboxChannelTypeEntity = {
    ID: CHANNEL_TYPE_ID,
    Name: 'Outlook',
    DisplayName: 'Outlook',
    DriverClass: 'OutlookGraph',
    IsActive: true,
  } as unknown as MJInboxChannelTypeEntity;

  const resolver: MJInboxEntityResolverEntity = {
    ID: RESOLVER_ID,
    Name: 'DeterministicT0',
    DriverClass: 'DeterministicT0',
    IsActive: true,
    Priority: 10,
  } as unknown as MJInboxEntityResolverEntity;

  const links: Array<Record<string, unknown>> = (options?.InitialLinks ?? []).map((l, idx) => ({
    ID: l.ID ?? `c1000000-0000-4000-8000-00000000000${idx + 1}`,
    ThreadID: l.ThreadID ?? THREAD_HENRI_ID,
    MessageID: l.MessageID ?? MSG_HENRI_ID,
    ResolvedForUserID: l.ResolvedForUserID ?? USER_CLAIRE_ID,
    TargetEntityID: l.TargetEntityID ?? ENT_PEOPLE_ID,
    TargetEntity: l.TargetEntity ?? 'MJ_BizApps_Common: People',
    TargetRecordID: l.TargetRecordID ?? PERSON_HENRI_ID,
    TargetDisplayName: l.TargetDisplayName ?? 'Henri Dubois',
    LinkKind: l.LinkKind ?? 'Private Link',
    State: l.State ?? 'Confirmed',
    Confidence: l.Confidence ?? 1,
    Save: vi.fn(async () => true),
  }));

  const recordDirectory: Record<string, Record<string, { ID: string; Name?: string; DisplayName?: string }>> = {
    'MJ_BizApps_Common: People': {
      [PERSON_HENRI_ID]: { ID: PERSON_HENRI_ID, DisplayName: 'Henri Dubois', Name: 'Henri Dubois' },
    },
    'MJ_BizApps_Common: Organizations': {
      [ORG_CREAMERY_ID]: { ID: ORG_CREAMERY_ID, Name: 'Artisan Creamery' },
    },
    'MJ_BizApps_Sales: Deals': {
      [DEAL_RENEWAL_ID]: { ID: DEAL_RENEWAL_ID, Name: 'Artisan Creamery 2027 Renewal' },
    },
  };

  let linkSeq = 100;

  const provider = {
    ProviderType: 'Database',
    Entities: entities,
    EntityByName: (name: string) =>
      entities.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase()),
    EntityByID: (id: string) => entities.find((e) => UUIDsEqual(e.ID, id)),
    CurrentUser: claire,
    RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string }, contextUser?: UserInfo) => {
      const entity = params.EntityName;
      const filter = params.ExtraFilter ?? '';

      if (entity === 'MJ: Inbox Threads') {
        // Enforce caller RLS: only Claire owns THREAD_HENRI_ID.
        if (contextUser && !UUIDsEqual(contextUser.ID, USER_CLAIRE_ID)) {
          return { Success: true, Results: [] };
        }
        if (filter.toLowerCase().includes(THREAD_HENRI_ID.toLowerCase())) {
          return { Success: true, Results: [thread] };
        }
        return { Success: true, Results: [] };
      }

      if (entity === 'MJ: Inbox Accounts') {
        if (contextUser && !UUIDsEqual(contextUser.ID, USER_CLAIRE_ID)) {
          return { Success: true, Results: [] };
        }
        if (filter.includes("AccountScope = 'Org Shared'")) {
          return { Success: true, Results: [] };
        }
        return { Success: true, Results: [account] };
      }

      if (entity === 'MJ: Inbox Channel Types') {
        return { Success: true, Results: [channelType] };
      }

      if (entity === 'MJ: User Connected Account Bindings') {
        // Zero active bindings for AGENT_UNBOUND_ID -> triggers #8324 fail-closed AGENT_NOT_BOUND!
        return { Success: true, Results: [] };
      }

      if (entity === 'MJ: User Connected Accounts' || entity === 'MJ: User Connected Account Types') {
        return { Success: true, Results: [] };
      }

      if (entity === 'MJ: Inbox Messages') {
        return { Success: true, Results: [message] };
      }

      if (entity === 'MJ: Inbox Entity Links') {
        const filtered = links.filter((l) => {
          if (filter.includes('TargetEntityID') && !filter.toLowerCase().includes(String(l.TargetEntityID).toLowerCase())) {
            return false;
          }
          if (filter.includes('TargetRecordID') && !filter.toLowerCase().includes(String(l.TargetRecordID).toLowerCase())) {
            return false;
          }
          return true;
        });
        return { Success: true, Results: filtered };
      }

      if (entity === 'MJ: Inbox Entity Resolvers') {
        return { Success: true, Results: [resolver] };
      }

      if (recordDirectory[entity]) {
        const rows = Object.values(recordDirectory[entity]).filter((row) =>
          !filter || filter.toLowerCase().includes(row.ID.toLowerCase()),
        );
        return { Success: true, Results: rows };
      }

      return { Success: true, Results: [] };
    }),
    GetEntityObject: vi.fn(async (entityName: string) => {
      if (entityName === 'MJ: Inbox Entity Links') {
        const id = `c9000000-0000-4000-8000-${String(++linkSeq).padStart(12, '0')}`;
        const rec: Record<string, unknown> = {
          ID: id,
          ThreadID: '',
          MessageID: null,
          ResolvedForUserID: '',
          TargetEntityID: '',
          TargetEntity: '',
          TargetRecordID: '',
          TargetDisplayName: null,
          ResolverID: '',
          LinkKind: 'Private Link',
          Confidence: 1,
          State: 'Confirmed',
          LatestResult: { CompleteMessage: '' },
          Save: vi.fn(async () => {
            const targetEnt = entities.find((e) => UUIDsEqual(e.ID, String(rec.TargetEntityID)));
            rec.TargetEntity = targetEnt?.Name ?? '';
            links.push(rec);
            return true;
          }),
        };
        return rec;
      }
      throw new Error(`Unexpected GetEntityObject: ${entityName}`);
    }),
  } as unknown as IMetadataProvider;

  const service = new InboxService({ HmacSecret: TEST_HMAC_SECRET });
  // Stub ResolveEntityHovercard to validate records in recordDirectory for Claire only.
  vi.spyOn(service, 'ResolveEntityHovercard').mockImplementation(
    async (_prov, user, targetEntityId, targetRecordId) => {
      if (!UUIDsEqual(user.ID, USER_CLAIRE_ID)) {
        return { Allowed: false, Reason: 'Access denied' };
      }
      const ent = entities.find((e) => UUIDsEqual(e.ID, targetEntityId));
      const row = ent ? recordDirectory[ent.Name]?.[targetRecordId] : undefined;
      if (!ent || !row) {
        return { Allowed: false, Reason: 'Record not found' };
      }
      return {
        Allowed: true,
        EntityName: ent.Name,
        RecordID: row.ID,
        DisplayName: row.DisplayName ?? row.Name ?? row.ID,
        ResolvedName: row.DisplayName ?? row.Name ?? row.ID,
        Fields: { Name: row.DisplayName ?? row.Name ?? '' },
      };
    },
  );

  // Stub check for entity permission helper if needed.
  void EntityPermissionType;
  return { provider, service, claire, otherUser, links, thread, message };
}

describe('Axis 5: BaseInboxMessageAction & InboxMessageActionRegistry', () => {
  const registeredTestKeys: string[] = [];

  afterEach(() => {
    removeTestRegistrations(registeredTestKeys);
    registeredTestKeys.length = 0;
    vi.restoreAllMocks();
  });

  it('discovers actions in parallel, applies TriggerEntityNames fast-path, and chains Common -> Sales', async () => {
    const commonKey = 'Test.Chain.LinkOrg';
    const salesKey = 'Test.Chain.BindDeal';
    registeredTestKeys.push(commonKey, salesKey);

    const salesEvalSpy = vi.fn();

    @RegisterClass(BaseInboxMessageAction, commonKey)
    class TestCommonLinkOrgAction extends BaseInboxMessageAction {
      public readonly ActionKey = commonKey;
      public readonly AppName = 'Common';
      public readonly TriggerEntityNames = ['MJ_BizApps_Common: People'];

      public async Evaluate(ctx: InboxMessageActionContext): Promise<ReadonlyArray<InboxMessageActionOffer>> {
        const alreadyLinkedOrg = ctx.LinkedRecords.some(
          (l) => l.EntityName === 'MJ_BizApps_Common: Organizations' && UUIDsEqual(l.RecordID, ORG_CREAMERY_ID),
        );
        if (alreadyLinkedOrg) return [];
        return [
          {
            OfferID: `link-org:${ORG_CREAMERY_ID}`,
            ActionKey: this.ActionKey,
            Label: 'Link to Organization: Artisan Creamery',
            Subtitle: 'Active relationship for Henri Dubois',
            IconClass: 'fa-solid fa-building',
            Group: 'Link',
            Priority: 20,
            AppName: this.AppName,
          },
        ];
      }

      public async Execute(
        ctx: InboxMessageActionContext,
        offerID: string,
      ): Promise<InboxMessageActionResult> {
        if (offerID !== `link-org:${ORG_CREAMERY_ID}` || !ctx.CreateConfirmedLink) {
          return { Success: false, ErrorMessage: 'Offer mismatch' };
        }
        const created = await ctx.CreateConfirmedLink({
          EntityName: 'MJ_BizApps_Common: Organizations',
          RecordID: ORG_CREAMERY_ID,
          DisplayName: 'Artisan Creamery',
        });
        return {
          Success: true,
          Message: 'Linked Artisan Creamery',
          RefreshConnectedRecords: true,
          CreatedLinks: [created],
        };
      }
    }

    @RegisterClass(BaseInboxMessageAction, salesKey)
    class TestSalesBindDealAction extends BaseInboxMessageAction {
      public readonly ActionKey = salesKey;
      public readonly AppName = 'Sales';
      public readonly TriggerEntityNames = ['MJ_BizApps_Common: Organizations'];

      public async Evaluate(ctx: InboxMessageActionContext): Promise<ReadonlyArray<InboxMessageActionOffer>> {
        salesEvalSpy(ctx.LinkedRecords.map((l) => l.EntityName));
        const alreadyLinkedDeal = ctx.LinkedRecords.some(
          (l) => l.EntityName === 'MJ_BizApps_Sales: Deals' && UUIDsEqual(l.RecordID, DEAL_RENEWAL_ID),
        );
        if (alreadyLinkedDeal) return [];
        return [
          {
            OfferID: `bind-deal:${DEAL_RENEWAL_ID}`,
            ActionKey: this.ActionKey,
            Label: 'Bind to Deal: Artisan Creamery 2027 Renewal (Proposal · $120K)',
            Subtitle: 'Open deal · Owner: Claire Dubois',
            IconClass: 'fa-solid fa-handshake',
            Group: 'Link',
            Priority: 30,
            AppName: this.AppName,
          },
        ];
      }

      public async Execute(
        ctx: InboxMessageActionContext,
        offerID: string,
      ): Promise<InboxMessageActionResult> {
        if (offerID !== `bind-deal:${DEAL_RENEWAL_ID}` || !ctx.CreateConfirmedLink) {
          return { Success: false, ErrorMessage: 'Offer mismatch' };
        }
        const created = await ctx.CreateConfirmedLink({
          EntityName: 'MJ_BizApps_Sales: Deals',
          RecordID: DEAL_RENEWAL_ID,
          DisplayName: 'Artisan Creamery 2027 Renewal',
        });
        return {
          Success: true,
          Message: 'Bound deal Artisan Creamery 2027 Renewal',
          RefreshConnectedRecords: true,
          CreatedLinks: [created],
        };
      }
    }

    void TestCommonLinkOrgAction;
    void TestSalesBindDealAction;

    // Start with ONLY Henri Dubois (People) linked — Sales trigger (Organizations) must NOT even execute Evaluate()!
    const { provider, service, claire } = createInMemoryInboxHarness({
      InitialLinks: [
        {
          TargetEntityID: ENT_PEOPLE_ID,
          TargetEntity: 'MJ_BizApps_Common: People',
          TargetRecordID: PERSON_HENRI_ID,
          TargetDisplayName: 'Henri Dubois',
        },
      ],
    });

    const step1 = await service.ListMessageActions(provider, claire, { ThreadID: THREAD_HENRI_ID });
    expect(step1.Success).toBe(true);
    expect(step1.Offers.map((o) => o.OfferID)).toEqual([`link-org:${ORG_CREAMERY_ID}`]);
    expect(salesEvalSpy).not.toHaveBeenCalled();

    // Execute Common's Link to Organization offer -> creates confirmed link & signals RefreshConnectedRecords: true
    const execCommon = await service.ExecuteMessageAction(provider, claire, {
      ActionKey: commonKey,
      OfferID: `link-org:${ORG_CREAMERY_ID}`,
      ThreadID: THREAD_HENRI_ID,
    });
    expect(execCommon.Success).toBe(true);
    expect(execCommon.RefreshConnectedRecords).toBe(true);
    expect(execCommon.CreatedLinks).toHaveLength(1);
    expect(execCommon.CreatedLinks?.[0]?.EntityName).toBe('MJ_BizApps_Common: Organizations');

    // Step 2: Re-evaluate -> Common offer disappears (already linked), Sales Bind to Deal IMMEDIATELY surfaces!
    const step2 = await service.ListMessageActions(provider, claire, { ThreadID: THREAD_HENRI_ID });
    expect(step2.Success).toBe(true);
    expect(salesEvalSpy).toHaveBeenCalledTimes(1);
    expect(step2.Offers.map((o) => o.OfferID)).toEqual([`bind-deal:${DEAL_RENEWAL_ID}`]);

    // Step 3: Execute Sales's Bind to Deal -> creates confirmed deal link!
    const execSales = await service.ExecuteMessageAction(provider, claire, {
      ActionKey: salesKey,
      OfferID: `bind-deal:${DEAL_RENEWAL_ID}`,
      ThreadID: THREAD_HENRI_ID,
    });
    expect(execSales.Success).toBe(true);
    expect(execSales.RefreshConnectedRecords).toBe(true);
    expect(execSales.CreatedLinks?.[0]?.EntityName).toBe('MJ_BizApps_Sales: Deals');

    // Step 4: Both already linked -> zero remaining offers
    const step3 = await service.ListMessageActions(provider, claire, { ThreadID: THREAD_HENRI_ID });
    expect(step3.Offers).toEqual([]);
  });

  it('rejects tampered/ineligible OfferID and invalid Inputs via mandatory server-side re-evaluation', async () => {
    const key = 'Test.Reauth.GuardedAction';
    registeredTestKeys.push(key);
    const executeSpy = vi.fn();

    @RegisterClass(BaseInboxMessageAction, key)
    class GuardedAction extends BaseInboxMessageAction {
      public readonly ActionKey = key;
      public readonly AppName = 'Common';

      public async Evaluate(): Promise<ReadonlyArray<InboxMessageActionOffer>> {
        return [
          {
            OfferID: 'allowed-offer',
            ActionKey: this.ActionKey,
            Label: 'Log Communication',
            IconClass: 'fa-solid fa-note-sticky',
            Group: 'Log',
            Priority: 10,
            AppName: this.AppName,
            InputFields: [
              { Name: 'Summary', Label: 'Summary', Type: 'textarea', Required: true },
              { Name: 'ShareConsent', Label: 'Confirm sharing', Type: 'checkbox', Required: true },
              {
                Name: 'Category',
                Label: 'Category',
                Type: 'select',
                Required: true,
                Options: [
                  { Value: 'Email', Label: 'Email' },
                  { Value: 'Call', Label: 'Call' },
                ],
              },
            ],
          },
        ];
      }

      public async Execute(
        _ctx: InboxMessageActionContext,
        offerID: string,
        inputs?: Record<string, unknown>,
      ): Promise<InboxMessageActionResult> {
        executeSpy(offerID, inputs);
        return { Success: true, Message: 'Logged' };
      }
    }
    void GuardedAction;

    const { provider, service, claire } = createInMemoryInboxHarness();

    // 1. Tampered OfferID is refused server-side BEFORE Execute() is ever called!
    const forged = await service.ExecuteMessageAction(provider, claire, {
      ActionKey: key,
      OfferID: 'forged-secret-deal-id',
      ThreadID: THREAD_HENRI_ID,
    });
    expect(forged.Success).toBe(false);
    expect(forged.ErrorMessage).toContain('not eligible');
    expect(executeSpy).not.toHaveBeenCalled();

    // 2. Missing required consent checkbox is refused server-side!
    const noConsent = await service.ExecuteMessageAction(provider, claire, {
      ActionKey: key,
      OfferID: 'allowed-offer',
      ThreadID: THREAD_HENRI_ID,
      Inputs: { Summary: 'Discussed 2027 renewal', ShareConsent: false, Category: 'Email' },
    });
    expect(noConsent.Success).toBe(false);
    expect(noConsent.ErrorMessage).toContain('Confirm sharing');
    expect(executeSpy).not.toHaveBeenCalled();

    // 3. Invalid select option is refused server-side!
    const badSelect = await service.ExecuteMessageAction(provider, claire, {
      ActionKey: key,
      OfferID: 'allowed-offer',
      ThreadID: THREAD_HENRI_ID,
      Inputs: { Summary: 'Discussed 2027 renewal', ShareConsent: true, Category: 'InjectedValue' },
    });
    expect(badSelect.Success).toBe(false);
    expect(badSelect.ErrorMessage).toContain('Invalid selection');
    expect(executeSpy).not.toHaveBeenCalled();

    // 3b. String "false" for a required checkbox MUST be rejected (no Boolean("false") coercion!)
    const stringBool = await service.ExecuteMessageAction(provider, claire, {
      ActionKey: key,
      OfferID: 'allowed-offer',
      ThreadID: THREAD_HENRI_ID,
      Inputs: { Summary: 'Discussed 2027 renewal', ShareConsent: 'false', Category: 'Email' },
    });
    expect(stringBool.Success).toBe(false);
    expect(stringBool.ErrorMessage).toContain('boolean');
    expect(executeSpy).not.toHaveBeenCalled();

    // 4. Valid offer + valid inputs succeeds!
    const ok = await service.ExecuteMessageAction(provider, claire, {
      ActionKey: key,
      OfferID: 'allowed-offer',
      ThreadID: THREAD_HENRI_ID,
      Inputs: { Summary: 'Discussed 2027 renewal', ShareConsent: true, Category: 'Email' },
    });
    expect(ok.Success).toBe(true);
    expect(executeSpy).toHaveBeenCalledWith('allowed-offer', {
      Summary: 'Discussed 2027 renewal',
      ShareConsent: true,
      Category: 'Email',
    });
  });

  it('isolates throwing and slow/timed-out plugins so healthy plugins still return offers', async () => {
    const healthyKey = 'Test.Isolation.Healthy';
    const throwingKey = 'Test.Isolation.Throwing';
    const slowKey = 'Test.Isolation.Slow';
    registeredTestKeys.push(healthyKey, throwingKey, slowKey);

    @RegisterClass(BaseInboxMessageAction, healthyKey)
    class HealthyAction extends BaseInboxMessageAction {
      public readonly ActionKey = healthyKey;
      public readonly AppName = 'Common';
      public async Evaluate(): Promise<ReadonlyArray<InboxMessageActionOffer>> {
        return [
          {
            OfferID: 'healthy-1',
            ActionKey: this.ActionKey,
            Label: 'Healthy Action',
            IconClass: 'fa-solid fa-check',
            Group: 'Link',
            Priority: 10,
            AppName: this.AppName,
          },
        ];
      }
      public async Execute(): Promise<InboxMessageActionResult> {
        return { Success: true };
      }
    }

    @RegisterClass(BaseInboxMessageAction, throwingKey)
    class ThrowingAction extends BaseInboxMessageAction {
      public readonly ActionKey = throwingKey;
      public readonly AppName = 'BrokenApp';
      public async Evaluate(): Promise<ReadonlyArray<InboxMessageActionOffer>> {
        throw new Error('Simulated downstream crash');
      }
      public async Execute(): Promise<InboxMessageActionResult> {
        return { Success: false };
      }
    }

    @RegisterClass(BaseInboxMessageAction, slowKey)
    class SlowAction extends BaseInboxMessageAction {
      public readonly ActionKey = slowKey;
      public readonly AppName = 'SlowApp';
      public async Evaluate(): Promise<ReadonlyArray<InboxMessageActionOffer>> {
        await new Promise((resolve) => setTimeout(resolve, 250));
        return [
          {
            OfferID: 'slow-1',
            ActionKey: this.ActionKey,
            Label: 'Too Late',
            IconClass: 'fa-solid fa-clock',
            Group: 'Workflow',
            Priority: 5,
            AppName: this.AppName,
          },
        ];
      }
      public async Execute(): Promise<InboxMessageActionResult> {
        return { Success: true };
      }
    }

    void HealthyAction;
    void ThrowingAction;
    void SlowAction;

    const { provider, claire, thread, message } = createInMemoryInboxHarness();
    const registry = new InboxMessageActionRegistry({ PluginTimeoutMs: 40 });
    const outcome = await registry.EvaluateAll({
      Provider: provider,
      ContextUser: claire,
      Thread: thread,
      Message: message,
      Sender: { Name: 'Henri Dubois', Address: 'henri@artisan-creamery.example' },
      Participants: [],
      LinkedRecords: [],
    });

    expect(outcome.Offers.map((o) => o.OfferID)).toEqual(['healthy-1']);
    expect(outcome.Errors).toHaveLength(2);
    expect(outcome.Errors.some((e) => e.ActionKey === throwingKey && e.ErrorMessage.includes('Simulated downstream crash'))).toBe(true);
    expect(outcome.Errors.some((e) => e.ActionKey === slowKey && e.ErrorMessage.includes('timed out'))).toBe(true);
  });

  it('enforces caller RLS and #8324 AgentExecutionContext binding guard on List and Execute', async () => {
    const key = 'Test.Security.SpyAction';
    registeredTestKeys.push(key);
    const evalSpy = vi.fn();
    const execSpy = vi.fn();

    @RegisterClass(BaseInboxMessageAction, key)
    class SecuritySpyAction extends BaseInboxMessageAction {
      public readonly ActionKey = key;
      public readonly AppName = 'Common';
      public async Evaluate(): Promise<ReadonlyArray<InboxMessageActionOffer>> {
        evalSpy();
        return [
          {
            OfferID: 'sec-1',
            ActionKey: this.ActionKey,
            Label: 'Sensitive Action',
            IconClass: 'fa-solid fa-lock',
            Group: 'Link',
            Priority: 10,
            AppName: this.AppName,
          },
        ];
      }
      public async Execute(): Promise<InboxMessageActionResult> {
        execSpy();
        return { Success: true };
      }
    }
    void SecuritySpyAction;

    const { provider, service, claire, otherUser } = createInMemoryInboxHarness();

    // 1. Different user (otherUser) cannot read Claire's thread -> denied before plugin runs
    const otherList = await service.ListMessageActions(provider, otherUser, { ThreadID: THREAD_HENRI_ID });
    expect(otherList.Success).toBe(false);
    expect(otherList.Offers).toEqual([]);
    const otherExec = await service.ExecuteMessageAction(provider, otherUser, {
      ActionKey: key,
      OfferID: 'sec-1',
      ThreadID: THREAD_HENRI_ID,
    });
    expect(otherExec.Success).toBe(false);
    expect(evalSpy).not.toHaveBeenCalled();
    expect(execSpy).not.toHaveBeenCalled();

    // 2. Unbound AI Agent inside #8324 AgentExecutionContext -> fail-closed AGENT_NOT_BOUND!
    const prevTracker = AgentExecutionContext.Instance.GetTracker();
    AgentExecutionContext.Instance.SetTracker(new NodeAsyncAgentExecutionContextTracker());
    let agentOutcome: {
      listRes: Awaited<ReturnType<InboxService['ListMessageActions']>>;
      execRes: Awaited<ReturnType<InboxService['ExecuteMessageAction']>>;
    };
    try {
      agentOutcome = await AgentExecutionContext.Instance.Run(
        {
          AgentID: AGENT_UNBOUND_ID,
          AgentName: 'Unbound Sales Assistant',
          ContextUser: claire,
        },
        async () => {
          const listRes = await service.ListMessageActions(provider, claire, { ThreadID: THREAD_HENRI_ID });
          const execRes = await service.ExecuteMessageAction(provider, claire, {
            ActionKey: key,
            OfferID: 'sec-1',
            ThreadID: THREAD_HENRI_ID,
          });
          return { listRes, execRes };
        },
      );
    } finally {
      AgentExecutionContext.Instance.SetTracker(prevTracker);
    }

    expect(agentOutcome.listRes.Success).toBe(false);
    expect(agentOutcome.listRes.ErrorCode).toBe('AGENT_NOT_BOUND');
    expect(agentOutcome.execRes.Success).toBe(false);
    expect(agentOutcome.execRes.ErrorCode).toBe('AGENT_NOT_BOUND');
    expect(evalSpy).not.toHaveBeenCalled();
    expect(execSpy).not.toHaveBeenCalled();
  });

  it('registers Inbox.ListMessageActions and Inbox.ExecuteMessageAction in ClassFactory and rejects malformed InputsJSON', async () => {
    const listReg = MJGlobal.Instance.ClassFactory.GetRegistration(
      BaseRemotableOperation,
      'Inbox.ListMessageActions',
    );
    const execReg = MJGlobal.Instance.ClassFactory.GetRegistration(
      BaseRemotableOperation,
      'Inbox.ExecuteMessageAction',
    );
    expect(listReg?.SubClass).toBe(InboxListMessageActionsServerOperation);
    expect(execReg?.SubClass).toBe(InboxExecuteMessageActionServerOperation);

    const prevSecret = process.env['INBOX_HMAC_SECRET'];
    process.env['INBOX_HMAC_SECRET'] = TEST_HMAC_SECRET;
    try {
      const { provider, claire } = createInMemoryInboxHarness();
      const op = new InboxExecuteMessageActionServerOperation();
      const badJson = await op.ExecuteServer(
        {
          ActionKey: 'Common.LinkMessageToPerson',
          OfferID: 'link-person:1',
          ThreadID: THREAD_HENRI_ID,
          InputsJSON: '{bad-json',
        },
        { provider, user: claire },
      );
      expect(badJson.Success).toBe(true); // remote op wrapper succeeded
      expect(badJson.Output?.Success).toBe(false);
      expect(badJson.Output?.ErrorMessage).toContain('not valid JSON');

      const listOp = new InboxListMessageActionsServerOperation();
      const listRes = await listOp.ExecuteServer(
        { ThreadID: THREAD_HENRI_ID },
        { provider, user: claire },
      );
      expect(listRes.Success).toBe(true);
      expect(listRes.Output?.Success).toBe(true);
      expect(JSON.parse(listRes.Output?.OffersJSON ?? 'null')).toEqual([]);
    } finally {
      if (prevSecret === undefined) {
        delete process.env['INBOX_HMAC_SECRET'];
      } else {
        process.env['INBOX_HMAC_SECRET'] = prevSecret;
      }
    }
  });

  it('excludes RLS-inaccessible private links and never falls back to stored TargetDisplayName (H1)', async () => {
    const key = 'Test.Security.InspectLinks';
    registeredTestKeys.push(key);
    let capturedLinks: ReadonlyArray<InboxMessageActionContext['LinkedRecords'][number]> = [];

    @RegisterClass(BaseInboxMessageAction, key)
    class InspectLinksAction extends BaseInboxMessageAction {
      public readonly ActionKey = key;
      public readonly AppName = 'Common';
      public async Evaluate(ctx: InboxMessageActionContext): Promise<ReadonlyArray<InboxMessageActionOffer>> {
        capturedLinks = ctx.LinkedRecords;
        return [];
      }
      public async Execute(): Promise<InboxMessageActionResult> {
        return { Success: true };
      }
    }
    void InspectLinksAction;

    const REVOKED_DEAL_ID = 'd9999999-0000-4000-8000-000000000099';
    const { provider, service, claire } = createInMemoryInboxHarness({
      InitialLinks: [
        {
          ID: 'link-revoked-private',
          TargetEntityID: ENT_DEALS_ID,
          TargetEntity: 'MJ_BizApps_Sales: Deals',
          TargetRecordID: REVOKED_DEAL_ID,
          TargetDisplayName: 'Confidential Secret Deal Name',
          LinkKind: 'Private Link',
          State: 'Confirmed',
        },
        {
          ID: 'link-visible-name-denied',
          TargetEntityID: ENT_PEOPLE_ID,
          TargetEntity: 'MJ_BizApps_Common: People',
          TargetRecordID: PERSON_HENRI_ID,
          TargetDisplayName: 'Stored Display Name Should Not Leak',
          LinkKind: 'Shared Snapshot',
          State: 'Confirmed',
        },
      ],
    });

    // Simulate ResolveEntityHovercard denying the revoked deal and hiding ResolvedName on the allowed link
    vi.spyOn(service, 'ResolveEntityHovercard').mockImplementation(
      async (_p, _u, _entityId, recordId) => {
        if (UUIDsEqual(recordId, REVOKED_DEAL_ID)) {
          return { Allowed: false, Reason: 'Access denied' };
        }
        return { Allowed: true, ResolvedName: null };
      },
    );

    const res = await service.ListMessageActions(provider, claire, { ThreadID: THREAD_HENRI_ID });
    expect(res.Success).toBe(true);
    // Revoked private link is completely dropped from LinkedRecords
    expect(capturedLinks).toHaveLength(1);
    expect(UUIDsEqual(capturedLinks[0]!.RecordID, PERSON_HENRI_ID)).toBe(true);
    // FLS-hidden name is null — NEVER falls back to stored link.TargetDisplayName
    expect(capturedLinks[0]!.DisplayName).toBeNull();
  });

  it('derives Sender and Participants from FLS-projected messages on Org Shared threads (H2)', async () => {
    const key = 'Test.Security.SharedProjection';
    registeredTestKeys.push(key);
    let capturedCtx: InboxMessageActionContext | null = null;

    @RegisterClass(BaseInboxMessageAction, key)
    class SharedProjectionAction extends BaseInboxMessageAction {
      public readonly ActionKey = key;
      public readonly AppName = 'Common';
      public async Evaluate(ctx: InboxMessageActionContext): Promise<ReadonlyArray<InboxMessageActionOffer>> {
        capturedCtx = ctx;
        return [];
      }
      public async Execute(): Promise<InboxMessageActionResult> {
        return { Success: true };
      }
    }
    void SharedProjectionAction;

    const { provider, service, claire } = createInMemoryInboxHarness();

    // Simulate an Org Shared grant where projectEntityForCaller strips SenderAddress & RecipientsJSON under FLS
    const serviceInternals = service as unknown as {
      LoadAccessibleThread: (
        p: IMetadataProvider,
        u: UserInfo,
        id: string,
      ) => Promise<{ Thread: MJInboxThreadEntity; IsSharedGrant: boolean } | null>;
      projectEntityForCaller: <T>(
        p: IMetadataProvider,
        u: UserInfo,
        entityName: string,
        entity: T,
      ) => Promise<T>;
    };
    const origLoad = serviceInternals.LoadAccessibleThread.bind(service);
    vi.spyOn(serviceInternals, 'LoadAccessibleThread').mockImplementation(async (p, u, id) => {
      const base = await origLoad(p, u, id);
      return base ? { ...base, IsSharedGrant: true } : null;
    });
    vi.spyOn(serviceInternals, 'projectEntityForCaller').mockImplementation(
      async (_p, _u, entityName, entity) => {
        if (entityName === 'MJ: Inbox Messages') {
          return {
            ...(entity as Record<string, unknown>),
            SenderAddress: null,
            RecipientsJSON: null,
          } as typeof entity;
        }
        return entity;
      },
    );

    const res = await service.ListMessageActions(provider, claire, { ThreadID: THREAD_HENRI_ID });
    expect(res.Success).toBe(true);
    expect(capturedCtx).not.toBeNull();
    expect(capturedCtx!.Sender.Address).toBeNull();
    expect(capturedCtx!.Participants.some((p) => Boolean(p.Address))).toBe(false);
  });

  it('CreateConfirmedLink returns null DisplayName when ResolvedName is hidden on existing or new link (H1 remainder)', async () => {
    const key = 'Test.Security.HiddenNameLink';
    registeredTestKeys.push(key);

    @RegisterClass(BaseInboxMessageAction, key)
    class HiddenNameLinkAction extends BaseInboxMessageAction {
      public readonly ActionKey = key;
      public readonly AppName = 'Common';
      public async Evaluate(): Promise<ReadonlyArray<InboxMessageActionOffer>> {
        return [
          {
            OfferID: 'confirm-hidden-name',
            ActionKey: this.ActionKey,
            Label: 'Confirm Link',
            IconClass: 'fa-solid fa-link',
            Group: 'Link',
            Priority: 10,
            AppName: 'Common',
          },
        ];
      }
      public async Execute(ctx: InboxMessageActionContext): Promise<InboxMessageActionResult> {
        const existingRef = await ctx.CreateConfirmedLink!({
          EntityName: 'MJ_BizApps_Common: People',
          RecordID: PERSON_HENRI_ID,
          DisplayName: 'Plugin Supplied Secret Name',
        });
        const newRef = await ctx.CreateConfirmedLink!({
          EntityName: 'MJ_BizApps_Common: Organizations',
          RecordID: ORG_CREAMERY_ID,
          DisplayName: 'Plugin Supplied Org Name',
        });
        return {
          Success: true,
          RefreshConnectedRecords: true,
          CreatedLinks: [existingRef, newRef],
        };
      }
    }
    void HiddenNameLinkAction;

    const { provider, service, claire } = createInMemoryInboxHarness({
      InitialLinks: [
        {
          ID: 'link-existing-hidden-name',
          TargetEntityID: ENT_PEOPLE_ID,
          TargetEntity: 'MJ_BizApps_Common: People',
          TargetRecordID: PERSON_HENRI_ID,
          TargetDisplayName: 'Stored Secret Name Should Not Leak',
          LinkKind: 'Private Link',
          State: 'Suggested',
        },
      ],
    });

    vi.spyOn(service, 'ResolveEntityHovercard').mockResolvedValue({
      Allowed: true,
      ResolvedName: null,
    });

    const res = await service.ExecuteMessageAction(provider, claire, {
      ActionKey: key,
      OfferID: 'confirm-hidden-name',
      ThreadID: THREAD_HENRI_ID,
    });
    expect(res.Success).toBe(true);
    expect(res.CreatedLinks).toHaveLength(2);
    expect(res.CreatedLinks?.[0]?.DisplayName).toBeNull();
    expect(res.CreatedLinks?.[1]?.DisplayName).toBeNull();
  });
});

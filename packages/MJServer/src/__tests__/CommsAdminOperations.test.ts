import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AuthorizationInfo, AuthorizationRoleInfo, RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { CommunicationEngine } from '@memberjunction/communication-engine';
import { TemplateEngineServer } from '@memberjunction/templates';
import {
  CommsBlockEndpointServerOperation,
  CommsCreateSendingDomainServerOperation,
  CommsGetLogAggregatesServerOperation,
  CommsInspectJurisdictionServerOperation,
  CommsRevokeSuppressionServerOperation,
  CommsSendTestMessageServerOperation,
  CommsTransitionPrincipalPreferenceServerOperation,
  CommsVerifySendingDomainServerOperation,
  VerifyDnsRecordsLive,
} from '../operations/CommsAdminOperations.js';

function makeUser(overrides: Partial<{ ID: string; Type: string; UserRoles: Array<{ RoleName: string; RoleID: string }> }> = {}): UserInfo {
  return {
    ID: overrides.ID ?? 'user-1',
    Type: overrides.Type ?? 'User   ',
    UserRoles: overrides.UserRoles ?? [],
  } as unknown as UserInfo;
}

function makeProvider(authorizations: Array<{ Name: string; Roles?: Array<{ RoleID: string; Type: 'Allow' | 'Deny' }> }> = []): IMetadataProvider {
  return {
    Authorizations: authorizations.map((a) => {
      const info = new AuthorizationInfo({
        ID: 'auth-comms-1',
        Name: a.Name,
        IsActive: true,
        UseParent: false,
        ParentID: null,
      });
      const roles = (a.Roles ?? []).map(
        (r) => new AuthorizationRoleInfo({ AuthorizationID: 'auth-comms-1', RoleID: r.RoleID, Type: r.Type }),
      );
      Object.defineProperty(info, 'Roles', { get: () => roles });
      return info;
    }),
    GetEntityObject: vi.fn(),
  } as unknown as IMetadataProvider;
}

describe('CommsAdminOperations', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(CommunicationEngine.Instance, 'Config').mockResolvedValue();
  });

  it('authorizes Owner (with nchar trailing spaces) and Communications: Admin role, and rejects ordinary users', async () => {
    const op = new CommsBlockEndpointServerOperation();
    const provider = makeProvider([
      { Name: 'Communications: Admin', Roles: [{ RoleID: 'role-dev', Type: 'Allow' }] },
    ]);
    const owner = makeUser({ Type: 'Owner     ' });
    const dev = makeUser({ Type: 'User ', UserRoles: [{ RoleID: 'role-dev', RoleName: 'Developer' }] });
    const ordinary = makeUser({ Type: 'User ', UserRoles: [{ RoleID: 'role-ui', RoleName: 'UI' }] });

    const run = async (u: UserInfo) =>
      op.ExecuteServer({ EndpointID: 'ep-missing' }, { provider, user: u, emitProgress: vi.fn() });

    // Owner and Developer pass Authorize() (and hit Entity load returning Found: false / not found)
    vi.spyOn(provider, 'GetEntityObject').mockResolvedValue({
      Load: vi.fn().mockResolvedValue(false),
    } as never);

    const ownerRes = await run(owner);
    expect(ownerRes.Success).toBe(true);
    expect(ownerRes.Output?.Success).toBe(false);

    const devRes = await run(dev);
    expect(devRes.Success).toBe(true);
    expect(devRes.Output?.Success).toBe(false);

    const ordRes = await run(ordinary);
    expect(ordRes.Success).toBe(false);
    expect(ordRes.ErrorMessage).toContain('Communications: Admin');
  });

  it('CommsVerifySendingDomain merges DNS validation without wiping existing Host/Value', async () => {
    const op = new CommsVerifySendingDomainServerOperation();
    const existingRecords = [
      { Type: 'CNAME', Host: 'em123.example.com', Value: 'u123.wl.sendgrid.net', Purpose: 'SPF', Validated: false },
      { Type: 'CNAME', Host: 's1._domainkey.example.com', Value: 's1.domainkey.u123.wl.sendgrid.net', Purpose: 'DKIM', Validated: false },
    ];
    const domainEntity = {
      ID: 'dom-1',
      Domain: 'example.com',
      CommunicationProviderID: 'prov-sg',
      ProviderDomainID: 'sg-dom-1',
      CredentialID: null,
      Status: 'Pending',
      DNSRecords: JSON.stringify(existingRecords),
      LastVerifiedAt: null as Date | null,
      VerifiedAt: null as Date | null,
      Save: vi.fn().mockResolvedValue(true),
    };
    const provider = makeProvider();
    vi.spyOn(RunView.prototype, 'RunView').mockResolvedValueOnce({
      Success: true,
      Results: [domainEntity],
    } as never);
    Object.defineProperty(CommunicationEngine.Instance, 'Providers', {
      configurable: true,
      get: () => [{ ID: 'prov-sg', Name: 'SendGrid' }],
    });
    vi.spyOn(CommunicationEngine.Instance, 'GetProvider').mockReturnValue({
      VerifyDomainAuthentication: vi.fn().mockResolvedValue({
        Success: true,
        Verified: true,
        // Reverse order, a host in other case, and a blank record that must not blank anything.
        DNSRecords: [
          { Type: 'CNAME', Host: 's1._domainkey.example.com', Value: 's1.domainkey.u123.wl.sendgrid.net', Purpose: 'DKIM', Validated: true },
          { Type: 'CNAME', Host: 'EM123.example.com', Value: 'u123.wl.sendgrid.net', Purpose: 'SPF', Validated: true },
          { Type: 'CNAME', Host: '', Value: '', Purpose: 'DKIM', Validated: false },
        ],
      }),
    } as never);

    const res = await op.ExecuteServer(
      { DomainID: 'dom-1' },
      { provider, user: makeUser({ Type: 'Owner' }), emitProgress: vi.fn() },
    );
    expect(res.Success).toBe(true);
    expect(res.Output?.Success).toBe(true);
    expect(res.Output?.Verified).toBe(true);
    const merged = JSON.parse(res.Output?.DNSRecordsJSON ?? '[]') as Array<{ Host: string; Value: string; Validated: boolean }>;
    expect(merged[0]).toMatchObject({ Host: 'em123.example.com', Value: 'u123.wl.sendgrid.net', Validated: true });
    expect(merged[1]).toMatchObject({ Host: 's1._domainkey.example.com', Value: 's1.domainkey.u123.wl.sendgrid.net', Validated: true });
    expect(merged).toHaveLength(2);
  });

  it('CommsBlockEndpoint creates Admin Block suppression and append-only consent audit log server-side', async () => {
    const op = new CommsBlockEndpointServerOperation();
    const savedEntities: Array<{ entity: string; record: Record<string, unknown> }> = [];
    const provider = makeProvider();
    vi.spyOn(RunView.prototype, 'RunView').mockResolvedValueOnce({ Success: true, Results: [] } as never);

    vi.spyOn(provider, 'GetEntityObject').mockImplementation(async (name: string) => {
      if (name === 'MJ: Communication Endpoints') {
        return {
          ID: 'ep-1',
          BaseMessageTypeID: 'chan-email',
          Load: vi.fn().mockResolvedValue(true),
        } as never;
      }
      const rec: Record<string, unknown> = { ID: `${name}-id-1` };
      rec.Save = vi.fn().mockImplementation(async () => {
        savedEntities.push({ entity: name, record: { ...rec } });
        return true;
      });
      return rec as never;
    });

    const res = await op.ExecuteServer(
      { EndpointID: 'ep-1' },
      { provider, user: makeUser({ ID: 'admin-42', Type: 'Owner' }), emitProgress: vi.fn() },
    );

    expect(res.Success).toBe(true);
    expect(res.Output?.Success).toBe(true);
    expect(savedEntities).toHaveLength(2);
    expect(savedEntities[0].entity).toBe('MJ: Communication Suppressions');
    expect(savedEntities[0].record).toMatchObject({
      CommunicationEndpointID: 'ep-1',
      BaseMessageTypeID: 'chan-email',
      Reason: 'Admin Block',
      Source: 'Admin',
      Status: 'Active',
    });
    expect(savedEntities[1].entity).toBe('MJ: Communication Consent Audit Logs');
    expect(savedEntities[1].record).toMatchObject({
      Action: 'Created',
      Source: 'Admin',
      ChangedByUserID: 'admin-42',
    });
  });

  it('CommsRevokeSuppression revokes suppression, writes audit log, and restores endpoint', async () => {
    const op = new CommsRevokeSuppressionServerOperation();
    const suppEntity = {
      ID: 'supp-1',
      CommunicationEndpointID: 'ep-1',
      CommunicationSenderID: null,
      Reason: 'Admin Block',
      Status: 'Active',
      RevokedAt: null as Date | null,
      Load: vi.fn().mockResolvedValue(true),
      Save: vi.fn().mockResolvedValue(true),
    };
    const endpointEntity = {
      ID: 'ep-1',
      NormalizedValue: 'user@example.com',
      Status: 'Complained',
      SoftBounceCount: 2,
      Load: vi.fn().mockResolvedValue(true),
      Save: vi.fn().mockResolvedValue(true),
    };
    const auditEntity = {
      CommunicationSuppressionID: null as string | null,
      Action: '',
      PreviousValue: null as string | null,
      NewValue: null as string | null,
      Source: '',
      ChangedByUserID: null as string | null,
      Save: vi.fn().mockResolvedValue(true),
    };

    const provider = makeProvider();
    vi.spyOn(provider, 'GetEntityObject').mockImplementation(async (name: string) => {
      if (name === 'MJ: Communication Suppressions') return suppEntity as never;
      if (name === 'MJ: Communication Endpoints') return endpointEntity as never;
      return auditEntity as never;
    });
    vi.spyOn(RunView.prototype, 'RunView').mockResolvedValue({ Success: true, Results: [] } as never);

    const res = await op.ExecuteServer(
      { SuppressionID: 'supp-1' },
      { provider, user: makeUser({ ID: 'admin-42', Type: 'Owner' }), emitProgress: vi.fn() },
    );

    expect(res.Success).toBe(true);
    expect(res.Output?.Success).toBe(true);
    expect(suppEntity.Status).toBe('Revoked');
    expect(auditEntity.Action).toBe('Revoked');
    expect(endpointEntity.Status).toBe('Active');
    expect(endpointEntity.SoftBounceCount).toBe(0);
  });

  it('CommsCreateSendingDomain forwards provisioning options and preserves existing DMARC record', async () => {
    const op = new CommsCreateSendingDomainServerOperation();
    const existingDmarc = {
      Type: 'TXT',
      Purpose: 'DMARC',
      Host: '_dmarc.example.com',
      Value: 'v=DMARC1; p=quarantine;',
      Validated: false,
    };
    const domainEntity = {
      ID: 'dom-opt-1',
      Domain: 'example.com',
      CommunicationProviderID: 'prov-sg',
      ProviderDomainID: null as string | null,
      CredentialID: null,
      Status: 'Pending',
      DNSRecords: JSON.stringify([existingDmarc]),
      Save: vi.fn().mockResolvedValue(true),
    };
    const provider = makeProvider();
    vi.spyOn(RunView.prototype, 'RunView').mockResolvedValueOnce({
      Success: true,
      Results: [domainEntity],
    } as never);
    Object.defineProperty(CommunicationEngine.Instance, 'Providers', {
      configurable: true,
      get: () => [{ ID: 'prov-sg', Name: 'SendGrid' }],
    });
    const createDomainAuth = vi.fn().mockResolvedValue({
      Success: true,
      ProviderDomainID: 'sg-99',
      DNSRecords: [
        { Type: 'CNAME', Purpose: 'DKIM', Host: 'mj1._domainkey.example.com', Value: 'mj1.wl.sendgrid.net', Validated: false },
      ],
    });
    vi.spyOn(CommunicationEngine.Instance, 'GetProvider').mockReturnValue({
      CreateDomainAuthentication: createDomainAuth,
    } as never);

    const res = await op.ExecuteServer(
      {
        DomainID: 'dom-opt-1',
        Subdomain: 'em42',
        AutomaticSecurity: false,
        CustomDkimSelector: 'mj1',
        CustomSpf: true,
        Default: true,
      },
      { provider, user: makeUser({ Type: 'Owner' }), emitProgress: vi.fn() },
    );

    expect(res.Success).toBe(true);
    expect(res.Output?.Success).toBe(true);
    expect(createDomainAuth).toHaveBeenCalledWith(
      {
        Domain: 'example.com',
        Subdomain: 'em42',
        AutomaticSecurity: false,
        CustomDkimSelector: 'mj1',
        CustomSpf: true,
        Default: true,
      },
      undefined,
    );
    const saved = JSON.parse(domainEntity.DNSRecords) as Array<{ Purpose: string; Host: string }>;
    expect(saved.map((r) => r.Purpose)).toEqual(['DKIM', 'DMARC']);
  });

  it('VerifyDnsRecordsLive validates TXT, CNAME, MX, and reports clear LastError on mismatch', async () => {
    const adapter = {
      resolveTxt: vi.fn(async (host: string) => {
        if (host === '_dmarc.example.com') return [['v=DMARC1; p=reject;']];
        throw new Error('queryTxt ENOTFOUND ' + host);
      }),
      resolveCname: vi.fn(async () => ['s1.domainkey.u123.wl.sendgrid.net.']),
      resolveMx: vi.fn(async () => [{ exchange: 'mx.sendgrid.net.', priority: 10 }]),
    };

    const checked = await VerifyDnsRecordsLive(
      [
        { Type: 'TXT', Purpose: 'DMARC', Host: '_dmarc.example.com', Value: 'v=DMARC1; p=none;', Validated: false },
        { Type: 'CNAME', Purpose: 'DKIM', Host: 's1._domainkey.example.com', Value: 's1.domainkey.u123.wl.sendgrid.net', Validated: false },
        { Type: 'MX', Purpose: 'ReturnPath', Host: 'em1.example.com', Value: '10 mx.sendgrid.net', Validated: false },
        { Type: 'TXT', Purpose: 'SPF', Host: 'missing.example.com', Value: 'v=spf1 ~all', Validated: false },
      ],
      adapter,
    );

    expect(checked[0]).toMatchObject({ Purpose: 'DMARC', Validated: true });
    expect(checked[1]).toMatchObject({ Purpose: 'DKIM', Validated: true });
    expect(checked[2]).toMatchObject({ Purpose: 'ReturnPath', Validated: true });
    expect(checked[3]).toMatchObject({ Purpose: 'SPF', Validated: false });
    expect(checked[3].LastError).toContain('ENOTFOUND');

    // Out-of-domain and invalid hostnames must be rejected without invoking DNS lookups
    const ssrfAdapter = {
      resolveTxt: vi.fn(async () => [['secret']]),
      resolveCname: vi.fn(async () => ['internal.local']),
      resolveMx: vi.fn(async () => [{ exchange: 'internal.local', priority: 10 }]),
    };
    const rejected = await VerifyDnsRecordsLive(
      [
        { Type: 'TXT', Purpose: 'DMARC', Host: 'secrets.internal.corp', Value: '', Validated: false },
        { Type: 'CNAME', Purpose: 'DKIM', Host: 'bad host!name', Value: 'x.example.com', Validated: false },
      ],
      ssrfAdapter,
      'example.com',
    );
    expect(rejected[0]).toMatchObject({ Validated: false });
    expect(rejected[0].LastError).toContain('outside sending domain');
    expect(rejected[1]).toMatchObject({ Validated: false });
    expect(rejected[1].LastError).toContain('Invalid DNS host name');
    expect(ssrfAdapter.resolveTxt).not.toHaveBeenCalled();
    expect(ssrfAdapter.resolveCname).not.toHaveBeenCalled();
    expect(ssrfAdapter.resolveMx).not.toHaveBeenCalled();

    // Overflow records beyond MAX_LIVE_DNS_RECORDS (25) are preserved as unvalidated rather than silently dropped
    const manyRecords = Array.from({ length: 27 }, (_, idx) => ({
      Type: 'TXT' as const,
      Purpose: 'SPF' as const,
      Host: `r${idx}.example.com`,
      Value: 'v=spf1 ~all',
      Validated: false,
    }));
    const overflowAdapter = {
      resolveTxt: vi.fn(async () => [['v=spf1 ~all']]),
      resolveCname: vi.fn(async () => []),
      resolveMx: vi.fn(async () => []),
    };
    const overflowChecked = await VerifyDnsRecordsLive(manyRecords, overflowAdapter, 'example.com');
    expect(overflowChecked).toHaveLength(27);
    expect(overflowAdapter.resolveTxt).toHaveBeenCalledTimes(25);
    expect(overflowChecked[24].Validated).toBe(true);
    expect(overflowChecked[25]).toMatchObject({ Host: 'r25.example.com', Validated: false });
    expect(overflowChecked[25].LastError).toContain('exceeded maximum');
    expect(overflowChecked[26]).toMatchObject({ Host: 'r26.example.com', Validated: false });
  });

  it('CommsSendTestMessage rejects unauthorized users, invalid JSON, and supports Preview, DryRun, and Send', async () => {
    const op = new CommsSendTestMessageServerOperation();
    const provider = makeProvider([
      { Name: 'Communications: Admin', Roles: [{ RoleID: 'role-dev', Type: 'Allow' }] },
    ]);
    const owner = makeUser({ ID: 'owner-1', Type: 'Owner' });
    const ordinary = makeUser({ ID: 'user-2', Type: 'User', UserRoles: [{ RoleID: 'role-ui', RoleName: 'UI' }] });

    // 1. Unauthorized user rejected
    const unauth = await op.ExecuteServer(
      { Mode: 'Preview', ToAddress: 'a@example.com', Subject: 'Hi', Body: 'Hello' },
      { provider, user: ordinary, emitProgress: vi.fn() },
    );
    expect(unauth.Success).toBe(false);
    expect(unauth.ErrorMessage).toContain('Communications: Admin');

    // 2. Invalid TemplateDataJSON rejected
    const badJson = await op.ExecuteServer(
      { Mode: 'Preview', ToAddress: 'a@example.com', Subject: 'Hi', Body: 'Hello', TemplateDataJSON: '{not-json' },
      { provider, user: owner, emitProgress: vi.fn() },
    );
    expect(badJson.Success).toBe(true);
    expect(badJson.Output?.Success).toBe(false);
    expect(badJson.Output?.ErrorMessage).toContain('Invalid TemplateDataJSON');

    // 2b. Header newline injection rejected
    const badHeader = await op.ExecuteServer(
      { Mode: 'Preview', ToAddress: 'a@example.com', Subject: 'Hi\r\nBcc: evil@example.com', Body: 'Hello' },
      { provider, user: owner, emitProgress: vi.fn() },
    );
    expect(badHeader.Success).toBe(true);
    expect(badHeader.Output?.Success).toBe(false);
    expect(badHeader.Output?.ErrorMessage).toContain('newline');

    // 3. Preview with HTML-only template
    const mockMessageType = { ID: 'mt-email', Name: 'Email', Status: 'Active', CommunicationBaseMessageTypeID: 'chan-email' };
    Object.defineProperty(CommunicationEngine.Instance, 'Providers', {
      configurable: true,
      get: () => [{
        ID: 'prov-sg',
        Name: 'SendGrid',
        Status: 'Active',
        SupportsSending: true,
        DefaultCredentialID: null,
        MessageTypes: [mockMessageType],
      }],
    });
    vi.spyOn(TemplateEngineServer.Instance, 'Config').mockResolvedValue();
    Object.defineProperty(TemplateEngineServer.Instance, 'Templates', {
      configurable: true,
      get: () => [{
        ID: 'tpl-1',
        Name: 'Welcome Email',
        GetHighestPriorityContent: (type: string) => (type === 'HTML' ? { TemplateText: '<p>Hi {{FirstName}}</p>' } : undefined),
      }],
    });
    const sendSingleSpy = vi.spyOn(CommunicationEngine.Instance, 'SendSingleMessage').mockResolvedValue({
      Success: true,
      Error: '',
      DryRun: false,
      ProviderMessageID: 'sg-msg-101',
      CommunicationLogID: 'log-101',
      Message: {
        ProcessedSubject: 'Welcome Email',
        ProcessedBody: '',
        ProcessedHTMLBody: '<p>Hi Ada</p>',
      } as never,
    });

    const previewRes = await op.ExecuteServer(
      {
        Mode: 'Preview',
        ToAddress: 'ada@example.com',
        FromAddress: 'noreply@example.com',
        ProviderID: 'prov-sg',
        TemplateID: 'tpl-1',
        TemplateDataJSON: '{"FirstName":"Ada"}',
      },
      { provider, user: owner, emitProgress: vi.fn() },
    );
    expect(previewRes.Success).toBe(true);
    expect(previewRes.Output).toMatchObject({
      Success: true,
      Mode: 'Preview',
      ProviderName: 'SendGrid',
      RenderedSubject: 'Welcome Email',
      RenderedHTMLBody: '<p>Hi Ada</p>',
    });
    // previewOnly argument (index 4) must be true
    expect(sendSingleSpy.mock.calls[0][4]).toBe(true);

    // 4. DryRun mode sets message.DryRun = true and returns CommunicationLogID
    const dryRes = await op.ExecuteServer(
      {
        Mode: 'DryRun',
        ToAddress: 'ada@example.com',
        FromAddress: 'noreply@example.com',
        ProviderID: 'prov-sg',
        Subject: 'Dry Run Test',
        Body: 'Testing dry run',
      },
      { provider, user: owner, emitProgress: vi.fn() },
    );
    expect(dryRes.Output).toMatchObject({
      Success: true,
      Mode: 'DryRun',
      DryRun: true,
      CommunicationLogID: 'log-101',
    });
    expect(sendSingleSpy.mock.calls[1][2].DryRun).toBe(true);
    expect(sendSingleSpy.mock.calls[1][4]).toBe(false);

    // 5. Compliance block surfaced cleanly when CheckComplianceGate=true and engine sets ComplianceBlocked
    sendSingleSpy.mockResolvedValueOnce({
      Success: false,
      Error: 'Recipient is suppressed (User Unsubscribe)',
      CommunicationLogID: 'log-blocked-1',
      ComplianceBlocked: true,
      Message: { ProcessedSubject: 'Promo', ProcessedBody: 'Hi', ProcessedHTMLBody: '' } as never,
    });
    const blockedRes = await op.ExecuteServer(
      {
        Mode: 'Send',
        ToAddress: 'unsub@example.com',
        FromAddress: 'noreply@example.com',
        ProviderID: 'prov-sg',
        Subject: 'Promo',
        Body: 'Hi',
        CheckComplianceGate: true,
      },
      { provider, user: owner, emitProgress: vi.fn() },
    );
    expect(blockedRes.Output).toMatchObject({
      Success: false,
      ComplianceBlocked: true,
      ComplianceReason: 'Recipient is suppressed (User Unsubscribe)',
      CommunicationLogID: 'log-blocked-1',
    });

    // 6. Provider error with CheckComplianceGate=true must NOT be misattributed as ComplianceBlocked
    sendSingleSpy.mockResolvedValueOnce({
      Success: false,
      Error: 'SendGrid 401 Unauthorized',
      CommunicationLogID: 'log-err-1',
      Message: { ProcessedSubject: 'Promo', ProcessedBody: 'Hi', ProcessedHTMLBody: '' } as never,
    });
    const providerErrRes = await op.ExecuteServer(
      {
        Mode: 'Send',
        ToAddress: 'ok@example.com',
        FromAddress: 'noreply@example.com',
        ProviderID: 'prov-sg',
        Subject: 'Promo',
        Body: 'Hi',
        CheckComplianceGate: true,
      },
      { provider, user: owner, emitProgress: vi.fn() },
    );
    expect(providerErrRes.Output?.Success).toBe(false);
    expect(providerErrRes.Output?.ComplianceBlocked).toBeUndefined();
    expect(providerErrRes.Output?.ErrorMessage).toBe('SendGrid 401 Unauthorized');
  });

  it('CommsInspectJurisdiction expands transitive parents, effective regimes, active rule counts, and timezones', async () => {
    const op = new CommsInspectJurisdictionServerOperation();
    const provider = makeProvider([
      { Name: 'Communications: Admin', Roles: [{ RoleID: 'role-dev', Type: 'Allow' }] },
    ]);
    const owner = makeUser({ ID: 'owner-1', Type: 'Owner' });
    const ordinary = makeUser({ ID: 'user-2', Type: 'User', UserRoles: [{ RoleID: 'role-ui', RoleName: 'UI' }] });

    const denied = await op.ExecuteServer(
      { JurisdictionID: 'US-CA' },
      { provider, user: ordinary, emitProgress: vi.fn() },
    );
    expect(denied.Success).toBe(false);

    vi.spyOn(RunView.prototype, 'RunViews').mockResolvedValueOnce([
      {
        Success: true,
        Results: [
          { ID: 'jur-us', Code: 'US', Name: 'United States', Type: 'Country', Status: 'Active' },
          { ID: 'jur-ca', Code: 'US-CA', Name: 'California', Type: 'Subdivision', Status: 'Active' },
        ],
      },
      {
        Success: true,
        Results: [{ ID: 'jm-1', GroupJurisdictionID: 'jur-us', MemberJurisdictionID: 'jur-ca' }],
      },
      {
        Success: true,
        Results: [
          { ID: 'reg-ccpa', Name: 'CCPA', Status: 'Disabled', AppliesBy: 'Recipient' },
          { ID: 'reg-canspam', Name: 'CAN-SPAM', Status: 'Active', AppliesBy: 'Recipient or Sender' },
        ],
      },
      {
        Success: true,
        Results: [
          { ID: 'rj-1', CommunicationComplianceRegimeID: 'reg-ccpa', JurisdictionID: 'jur-ca' },
          { ID: 'rj-2', CommunicationComplianceRegimeID: 'reg-canspam', JurisdictionID: 'jur-us' },
        ],
      },
      {
        Success: true,
        Results: [
          { ID: 'rr-1', CommunicationComplianceRegimeID: 'reg-canspam', Status: 'Active' },
          { ID: 'rr-2', CommunicationComplianceRegimeID: 'reg-canspam', Status: 'Active' },
          { ID: 'rr-3', CommunicationComplianceRegimeID: 'reg-canspam', Status: 'Disabled' },
        ],
      },
    ] as never);

    const res = await op.ExecuteServer(
      { JurisdictionID: 'US-CA' },
      { provider, user: owner, emitProgress: vi.fn() },
    );

    expect(res.Success).toBe(true);
    expect(res.Output).toMatchObject({
      Success: true,
      JurisdictionID: 'jur-ca',
      Code: 'US-CA',
      Name: 'California',
      ExpandedJurisdictionIDs: ['jur-ca', 'jur-us'],
      ExpandedJurisdictionCodes: ['US-CA', 'US'],
      Timezones: ['America/Los_Angeles'],
    });
    expect(res.Output?.EffectiveRegimes).toEqual([
      expect.objectContaining({
        RegimeID: 'reg-ccpa',
        RegimeName: 'CCPA',
        IsDirect: true,
        MatchedJurisdictionCode: 'US-CA',
        ActiveRuleCount: 0,
      }),
      expect.objectContaining({
        RegimeID: 'reg-canspam',
        RegimeName: 'CAN-SPAM',
        IsDirect: false,
        MatchedJurisdictionCode: 'US',
        ActiveRuleCount: 2,
      }),
    ]);
  });

  it('CommsTransitionPrincipalPreference updates state and writes audit log in one transaction, rolling back on audit failure', async () => {
    const op = new CommsTransitionPrincipalPreferenceServerOperation();
    const prefUuid = '11111111-1111-4111-8111-111111111111';
    const owner = makeUser({ ID: 'owner-1', Type: 'Owner' });
    const ordinary = makeUser({ ID: 'user-2', Type: 'User', UserRoles: [{ RoleID: 'role-ui', RoleName: 'UI' }] });
    const commitSpy = vi.fn(async () => undefined);
    const rollbackSpy = vi.fn(async () => undefined);
    const savedAudits: Record<string, unknown>[] = [];
    let failAuditSave = false;

    const pref: Record<string, unknown> = {
      ID: prefUuid,
      State: 'Pending',
      OptInMethod: 'Double',
      ConsentSource: 'Signup Form',
      ConfirmedAt: null as Date | null,
      ChangedByUserID: null as string | null,
      LatestResult: { CompleteMessage: '' },
      Load: vi.fn(async (id: string) => id === prefUuid),
      Save: vi.fn(async () => true),
    };

    const provider = {
      ...makeProvider([{ Name: 'Communications: Admin', Roles: [{ RoleID: 'role-dev', Type: 'Allow' }] }]),
      SupportsEntityTransactions: true,
      BeginEntityTransaction: vi.fn(async () => ({
        Commit: commitSpy,
        Rollback: rollbackSpy,
      })),
      GetEntityObject: vi.fn(async (name: string) => {
        if (name === 'MJ: Communication Principal Preferences') {
          return pref;
        }
        const audit: Record<string, unknown> = {
          ID: 'audit-1',
          LatestResult: { CompleteMessage: failAuditSave ? 'Audit write failed' : '' },
          Save: vi.fn(async () => {
            if (failAuditSave) return false;
            savedAudits.push({ ...audit });
            return true;
          }),
        };
        return audit;
      }),
    } as unknown as IMetadataProvider;

    const denied = await op.ExecuteServer(
      { PrincipalPreferenceID: prefUuid, Action: 'Confirm' },
      { provider, user: ordinary, emitProgress: vi.fn() },
    );
    expect(denied.Success).toBe(false);

    // Non-UUID PrincipalPreferenceID is rejected before touching the DB
    const badIdRes = await op.ExecuteServer(
      { PrincipalPreferenceID: 'not-a-uuid', Action: 'Confirm' },
      { provider, user: owner, emitProgress: vi.fn() },
    );
    expect(badIdRes.Success).toBe(true);
    expect(badIdRes.Output).toEqual({
      Success: false,
      ErrorMessage: 'Invalid PrincipalPreferenceID',
    });
    expect(pref.Load).not.toHaveBeenCalled();

    // Success path commits both preference and audit row
    const okRes = await op.ExecuteServer(
      { PrincipalPreferenceID: prefUuid, Action: 'Confirm' },
      { provider, user: owner, emitProgress: vi.fn() },
    );
    expect(okRes.Success).toBe(true);
    expect(okRes.Output).toMatchObject({
      Success: true,
      PrincipalPreferenceID: prefUuid,
      State: 'Opted In',
      ConsentSource: 'Admin',
      ChangedByUserID: 'owner-1',
      ConsentAuditLogID: 'audit-1',
    });
    expect(okRes.Output?.ConfirmedAt).toBeTruthy();
    expect(commitSpy).toHaveBeenCalledTimes(1);
    expect(rollbackSpy).not.toHaveBeenCalled();
    expect(savedAudits).toHaveLength(1);
    expect(savedAudits[0]).toMatchObject({
      CommunicationPrincipalPreferenceID: prefUuid,
      Action: 'Confirmed',
      Source: 'Admin',
      ChangedByUserID: 'owner-1',
    });

    // Audit failure triggers rollback and returns Success: false
    failAuditSave = true;
    const failRes = await op.ExecuteServer(
      { PrincipalPreferenceID: prefUuid, Action: 'Revoke' },
      { provider, user: owner, emitProgress: vi.fn() },
    );
    expect(failRes.Success).toBe(true);
    expect(failRes.Output).toMatchObject({
      Success: false,
      ErrorMessage: 'Audit write failed',
    });
    expect(rollbackSpy).toHaveBeenCalledTimes(1);
  });

  it('CommsGetLogAggregates runs count_only queries, validates UUIDs, uses UTC buckets, and surfaces RunViews errors', async () => {
    const op = new CommsGetLogAggregatesServerOperation();
    const provider = makeProvider();
    const user = makeUser({ ID: 'user-1', Type: 'User' });
    const runUuid = '22222222-2222-4222-8222-222222222222';
    const providerUuid = '33333333-3333-4333-8333-333333333333';

    const runViewsSpy = vi.spyOn(RunView.prototype, 'RunViews');

    // Runs scope — invalid non-UUIDs are filtered out instead of causing SQL cast errors
    runViewsSpy.mockResolvedValueOnce([
      { Success: true, Results: [], TotalRowCount: 10 },
      { Success: true, Results: [], TotalRowCount: 7 },
      { Success: true, Results: [], TotalRowCount: 2 },
      { Success: true, Results: [], TotalRowCount: 1 },
    ] as never);

    const runsRes = await op.ExecuteServer(
      { Scope: 'Runs', RunIDs: [runUuid, 'not-a-uuid'] },
      { provider, user, emitProgress: vi.fn() },
    );
    expect(runsRes.Success).toBe(true);
    expect(runsRes.Output?.RunAggregates).toEqual([
      { RunID: runUuid, Total: 10, Complete: 7, Failed: 2, Pending: 1 },
    ]);
    const runsQueries = runViewsSpy.mock.calls[0][0];
    expect(runsQueries).toHaveLength(4);
    expect(runsQueries.every((q) => q.ResultType === 'count_only')).toBe(true);

    // Providers scope
    runViewsSpy.mockResolvedValueOnce([
      { Success: true, Results: [], TotalRowCount: 40 },
      { Success: true, Results: [], TotalRowCount: 3 },
      { Success: true, Results: [], TotalRowCount: 12 },
    ] as never);

    const provRes = await op.ExecuteServer(
      { Scope: 'Providers', WindowHours: 24, ProviderIDs: [providerUuid, 'bad-id'] },
      { provider, user, emitProgress: vi.fn() },
    );
    expect(provRes.Success).toBe(true);
    expect(provRes.Output?.ProviderAggregates).toEqual([
      { ProviderID: providerUuid, SentCount: 40, FailedCount: 3, EventCount: 12 },
    ]);
    const provQueries = runViewsSpy.mock.calls[1][0];
    expect(provQueries).toHaveLength(3);
    expect(provQueries.every((q) => q.ResultType === 'count_only')).toBe(true);

    // Monitor scope — UTC hourly buckets with exact 1-hour spacing
    runViewsSpy.mockImplementationOnce(async (queries) =>
      queries.map((_, idx) => ({
        Success: true,
        Results: [],
        TotalRowCount: idx === 0 ? 50 : idx === 1 ? 45 : idx === 2 ? 5 : idx === 3 ? 5 : idx === 4 ? 2 : idx === 5 ? 6 : idx === 6 ? 2 : idx === 7 ? 10 : idx === 8 ? 5 : idx === 9 ? 30 : idx === 10 ? 4 : idx === 11 ? 25 : idx === 12 ? 12 : idx === 13 ? 3 : 1,
      })) as never,
    );

    const monRes = await op.ExecuteServer(
      { Scope: 'Monitor', WindowHours: 24, IncludeDryRun: false, ProviderIDs: [providerUuid] },
      { provider, user, emitProgress: vi.fn() },
    );
    expect(monRes.Success).toBe(true);
    expect(monRes.Output?.MonitorMetrics).toMatchObject({
      OutboundCount: 45,
      OutboundFailedCount: 5,
      InboundCount: 5,
      ComplianceBlockedCount: 2,
      ProviderFailedCount: 4,
      TotalActivityCount: 30,
      MachineEventCount: 4,
      DeliveredCount: 25,
      OpenedCount: 12,
      ClickedCount: 3,
    });
    expect(monRes.Output?.ChannelVolume).toEqual({
      EmailCount: 35,
      SmsCount: 10,
      PushCount: 5,
      TotalCount: 50,
    });
    const buckets = monRes.Output?.TrendBuckets ?? [];
    expect(buckets.length).toBeGreaterThanOrEqual(24);
    for (let i = 0; i < buckets.length; i++) {
      const dt = new Date(buckets[i].TimestampISO);
      expect(dt.getUTCMinutes()).toBe(0);
      expect(dt.getUTCSeconds()).toBe(0);
      if (i > 0) {
        const prev = new Date(buckets[i - 1].TimestampISO);
        expect(dt.getTime() - prev.getTime()).toBe(60 * 60 * 1000);
      }
    }
    const monQueries = runViewsSpy.mock.calls[2][0];
    expect(monQueries.every((q) => q.ResultType === 'count_only')).toBe(true);

    // Partial RunViews failure propagates instead of silently returning zeroes
    runViewsSpy.mockImplementationOnce(async (queries) =>
      queries.map((_, idx) =>
        idx === 10
          ? { Success: false, Results: [], ErrorMessage: 'Permission denied on MJ: Communication Activities' }
          : { Success: true, Results: [], TotalRowCount: 0 },
      ) as never,
    );
    const monFail = await op.ExecuteServer(
      { Scope: 'Monitor', WindowHours: 24, ProviderIDs: [providerUuid] },
      { provider, user, emitProgress: vi.fn() },
    );
    expect(monFail.Success).toBe(true);
    expect(monFail.Output).toEqual({
      Success: false,
      Scope: 'Monitor',
      ErrorMessage: 'Permission denied on MJ: Communication Activities',
    });

    runViewsSpy.mockResolvedValueOnce([
      { Success: true, Results: [], TotalRowCount: 1 },
      { Success: false, Results: [], ErrorMessage: 'DB timeout' },
      { Success: true, Results: [], TotalRowCount: 0 },
    ] as never);
    const provFail = await op.ExecuteServer(
      { Scope: 'Providers', WindowHours: 24, ProviderIDs: [providerUuid] },
      { provider, user, emitProgress: vi.fn() },
    );
    expect(provFail.Output).toEqual({
      Success: false,
      Scope: 'Providers',
      ErrorMessage: 'DB timeout',
    });

    runViewsSpy.mockResolvedValueOnce([
      { Success: true, Results: [], TotalRowCount: 5 },
      { Success: true, Results: [], TotalRowCount: 5 },
      { Success: false, Results: [], ErrorMessage: 'Run query failed' },
      { Success: true, Results: [], TotalRowCount: 0 },
    ] as never);
    const runFail = await op.ExecuteServer(
      { Scope: 'Runs', RunIDs: [runUuid] },
      { provider, user, emitProgress: vi.fn() },
    );
    expect(runFail.Output).toEqual({
      Success: false,
      Scope: 'Runs',
      ErrorMessage: 'Run query failed',
    });
  });
});

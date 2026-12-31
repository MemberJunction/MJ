import { promises as dns } from 'node:dns';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AuthorizationInfo, AuthorizationRoleInfo, RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { CommunicationEngine } from '@memberjunction/communication-engine';
import { CommunicationEngineBase, type DomainDNSRecord } from '@memberjunction/communication-types';
import { CredentialEngine } from '@memberjunction/credentials';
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
  DescribeLiveDnsVerificationGap,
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
    vi.spyOn(CommunicationEngine.Instance, 'Providers', 'get').mockReturnValue([{ ID: 'prov-sg', Name: 'SendGrid' }] as never);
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

  describe('CommsRevokeSuppression downstream credentials', () => {
    function setUp(defaultCredentialID: string | null) {
      const suppEntity = {
        ID: 'supp-1', CommunicationEndpointID: 'ep-1', CommunicationSenderID: null, Reason: 'Hard Bounce',
        Status: 'Active', RevokedAt: null as Date | null,
        Load: vi.fn().mockResolvedValue(true), Save: vi.fn().mockResolvedValue(true),
      };
      const endpointEntity = {
        ID: 'ep-1', NormalizedValue: 'user@example.com', Status: 'Bounced', SoftBounceCount: 2,
        Load: vi.fn().mockResolvedValue(true), Save: vi.fn().mockResolvedValue(true),
      };
      const provider = makeProvider();
      vi.spyOn(provider, 'GetEntityObject').mockImplementation(async (name: string) => {
        if (name === 'MJ: Communication Suppressions') return suppEntity as never;
        if (name === 'MJ: Communication Endpoints') return endpointEntity as never;
        return { Save: vi.fn().mockResolvedValue(true) } as never;
      });
      vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params: { EntityName?: string }) =>
        ({
          Success: true,
          Results: params.EntityName === 'MJ: Communication Providers'
            ? [{ ID: 'prov-sg', Name: 'SendGrid', DefaultCredentialID: defaultCredentialID }]
            : [],
        }) as never,
      );
      const removeSuppression = vi.fn().mockResolvedValue({ Success: true });
      vi.spyOn(CommunicationEngine.Instance, 'GetProvider').mockReturnValue({ RemoveSuppression: removeSuppression } as never);
      vi.spyOn(CredentialEngine.Instance, 'Config').mockResolvedValue();
      const run = () =>
        new CommsRevokeSuppressionServerOperation().ExecuteServer(
          { SuppressionID: 'supp-1' },
          { provider, user: makeUser({ ID: 'admin-42', Type: 'Owner' }), emitProgress: vi.fn() },
        );
      return { run, removeSuppression, suppEntity, endpointEntity };
    }

    it("clears downstream with the provider's default credential when the suppression has no sender", async () => {
      const { run, removeSuppression } = setUp('cred-sg');
      vi.spyOn(CredentialEngine.Instance, 'GetCredentialById').mockReturnValue({ ID: 'cred-sg', Name: 'SendGrid Main' } as never);
      vi.spyOn(CredentialEngine.Instance, 'GetCredential').mockResolvedValue({ values: { apiKey: 'sg-key' } } as never);

      const res = await run();
      expect(res.Output).toMatchObject({ Success: true });
      expect(res.Output?.WarningMessage).toBeUndefined();
      expect(removeSuppression).toHaveBeenCalledWith('user@example.com', 'bounces', { apiKey: 'sg-key' });
    });

    it('reports an unresolvable credential as a warning and still restores the endpoint', async () => {
      const { run, removeSuppression, suppEntity, endpointEntity } = setUp('cred-gone');
      vi.spyOn(CredentialEngine.Instance, 'GetCredentialById').mockReturnValue(undefined as never);

      const res = await run();
      expect(res.Output?.Success).toBe(true);
      expect(res.Output?.WarningMessage).toContain("SendGrid: Credential 'cred-gone' was not found");
      expect(removeSuppression).not.toHaveBeenCalled();
      expect(suppEntity.Status).toBe('Revoked');
      expect(endpointEntity.Status).toBe('Active');
    });
  });

  it('CommsInspectJurisdiction fails rather than answer from an engine cache that did not load', async () => {
    vi.spyOn(CommunicationEngineBase.Instance, 'Loaded', 'get').mockReturnValue(false);
    const res = await new CommsInspectJurisdictionServerOperation().ExecuteServer(
      { JurisdictionID: 'US-CA' },
      { provider: makeProvider(), user: makeUser({ ID: 'owner-1', Type: 'Owner' }), emitProgress: vi.fn() },
    );
    expect(res.Output).toMatchObject({ Success: false, ErrorMessage: 'Failed loading jurisdiction metadata' });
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
    vi.spyOn(CommunicationEngine.Instance, 'Providers', 'get').mockReturnValue([{ ID: 'prov-sg', Name: 'SendGrid' }] as never);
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
    vi.spyOn(CommunicationEngine.Instance, 'Providers', 'get').mockReturnValue([{
        ID: 'prov-sg',
        Name: 'SendGrid',
        Status: 'Active',
        SupportsSending: true,
        DefaultCredentialID: null,
        MessageTypes: [mockMessageType],
      }] as never);
    vi.spyOn(TemplateEngineServer.Instance, 'Config').mockResolvedValue();
    vi.spyOn(TemplateEngineServer.Instance, 'Templates', 'get').mockReturnValue([{
        ID: 'tpl-1',
        Name: 'Welcome Email',
        GetHighestPriorityContent: (type: string) => (type === 'HTML' ? { TemplateText: '<p>Hi {{FirstName}}</p>' } : undefined),
      }] as never);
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

    // The compliance reference data comes from the Communications engine cache, not per-call views.
    const runViewsSpy = vi.spyOn(RunView.prototype, 'RunViews');
    const cached: Record<string, object[]> = {
      Jurisdictions: [
        { ID: 'jur-us', Code: 'US', Name: 'United States', Type: 'Country', Status: 'Active' },
        { ID: 'jur-ca', Code: 'US-CA', Name: 'California', Type: 'Subdivision', Status: 'Active' },
      ],
      JurisdictionMembers: [{ ID: 'jm-1', GroupJurisdictionID: 'jur-us', MemberJurisdictionID: 'jur-ca' }],
      ComplianceRuleTypes: [],
      ComplianceRegimes: [
        { ID: 'reg-ccpa', Name: 'CCPA', Status: 'Disabled', AppliesBy: 'Recipient' },
        { ID: 'reg-canspam', Name: 'CAN-SPAM', Status: 'Active', AppliesBy: 'Recipient or Sender' },
      ],
      ComplianceRegimeJurisdictions: [
        { ID: 'rj-1', CommunicationComplianceRegimeID: 'reg-ccpa', JurisdictionID: 'jur-ca' },
        { ID: 'rj-2', CommunicationComplianceRegimeID: 'reg-canspam', JurisdictionID: 'jur-us' },
      ],
      ComplianceRegimeRules: [
        { ID: 'rr-1', CommunicationComplianceRegimeID: 'reg-canspam', Status: 'Active' },
        { ID: 'rr-2', CommunicationComplianceRegimeID: 'reg-canspam', Status: 'Active' },
        { ID: 'rr-3', CommunicationComplianceRegimeID: 'reg-canspam', Status: 'Disabled' },
      ],
    };
    for (const [property, rows] of Object.entries(cached)) {
      vi.spyOn(CommunicationEngineBase.Instance, property as 'Jurisdictions', 'get').mockReturnValue(rows as never);
    }
    // The operation refuses to answer from an engine cache that did not load.
    vi.spyOn(CommunicationEngineBase.Instance, 'Loaded', 'get').mockReturnValue(true);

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
    expect(CommunicationEngine.Instance.Config).toHaveBeenCalledWith(false, owner, provider);
    expect(runViewsSpy).not.toHaveBeenCalled();

    const unknown = await op.ExecuteServer(
      { JurisdictionID: 'ZZ' },
      { provider, user: owner, emitProgress: vi.fn() },
    );
    expect(unknown.Output).toEqual({ Success: false, ErrorMessage: "Jurisdiction 'ZZ' not found" });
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

  it('CommsGetLogAggregates refuses a signed-in user who is not a Communications admin, without querying', async () => {
    const op = new CommsGetLogAggregatesServerOperation();
    const provider = makeProvider([
      { Name: 'Communications: Admin', Roles: [{ RoleID: 'role-dev', Type: 'Allow' }] },
    ]);
    const runViewsSpy = vi.spyOn(RunView.prototype, 'RunViews');
    const ordinary = makeUser({ ID: 'user-2', Type: 'User', UserRoles: [{ RoleID: 'role-ui', RoleName: 'UI' }] });
    const admin = makeUser({ ID: 'user-3', Type: 'User', UserRoles: [{ RoleID: 'role-dev', RoleName: 'Developer' }] });

    for (const Scope of ['Monitor', 'Providers', 'Runs'] as const) {
      const denied = await op.ExecuteServer({ Scope }, { provider, user: ordinary, emitProgress: vi.fn() });
      expect(denied.Success).toBe(false);
      expect(denied.ErrorMessage).toContain('Communications: Admin');
    }
    expect(runViewsSpy).not.toHaveBeenCalled();

    const allowed = await op.ExecuteServer({ Scope: 'Runs', RunIDs: [] }, { provider, user: admin, emitProgress: vi.fn() });
    expect(allowed.Success).toBe(true);
    expect(allowed.Output).toEqual({ Success: true, Scope: 'Runs', RunAggregates: [] });
  });

  it('CommsGetLogAggregates runs count_only queries, validates UUIDs, uses UTC buckets, and surfaces RunViews errors', async () => {
    const op = new CommsGetLogAggregatesServerOperation();
    const provider = makeProvider();
    const user = makeUser({ ID: 'user-1', Type: 'Owner' });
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

    // Monitor scope — the scalar KPIs are two aggregate views (logs, activities); the per-provider
    // and per-bucket counts stay count_only. Aggregate values arrive as numbers (SQL Server),
    // numeric strings (PostgreSQL bigint) or null (SUM over no rows).
    const logKpis: Record<string, number | string | null> = {
      Outbound: 45, OutboundFailed: 5, Inbound: '5', ComplianceBlocked: 2, Failed: 6, FailedComplianceBlocked: 2, Sms: '10', Push: 5,
    };
    const activityKpis: Record<string, number | string | null> = {
      MachineEvent: 4, Delivered: 25, Opened: 12, Clicked: 3, Unsubscribed: null, SoftBounce: 1, HardBounce: 1, SpamComplaint: 1,
    };
    const answerMonitor = (kpiSets: Array<Record<string, number | string | null>>) =>
      async (queries: Array<{ Aggregates?: Array<{ expression: string; alias?: string }> }>) =>
        queries.map((q, idx) => ({
          Success: true,
          Results: [],
          TotalRowCount: idx === 0 ? 50 : idx === 1 ? 30 : 1,
          AggregateResults: q.Aggregates?.map((agg) => ({
            expression: agg.expression,
            alias: agg.alias ?? agg.expression,
            value: kpiSets[idx][agg.alias ?? ''],
          })),
        })) as never;
    runViewsSpy.mockImplementationOnce(answerMonitor([logKpis, activityKpis]));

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
      UnsubscribedCount: 0,
      SoftBounceCount: 1,
      HardBounceCount: 1,
      SpamComplaintCount: 1,
    });
    expect(monRes.Output?.ProviderAggregates).toEqual([
      { ProviderID: providerUuid, SentCount: 1, FailedCount: 1, EventCount: 0 },
    ]);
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
    // 2 KPI views + 2 per provider + 2 per bucket; only the KPI views carry aggregates.
    expect(monQueries).toHaveLength(2 + 2 + buckets.length * 2);
    expect(monQueries.map((q) => q.Aggregates?.length ?? 0).slice(0, 3)).toEqual([8, 8, 0]);
    expect(monQueries.slice(2).every((q) => q.Aggregates === undefined)).toBe(true);
    expect(monQueries[0]).toMatchObject({ EntityName: 'MJ: Communication Logs' });
    expect(monQueries[0].ExtraFilter).toContain('IsDryRun = 0');
    expect(monQueries[1]).toMatchObject({ EntityName: 'MJ: Communication Activities' });
    const expressions = [...(monQueries[0].Aggregates ?? []), ...(monQueries[1].Aggregates ?? [])].map((agg) => agg.expression);
    expect(expressions.every((e) => /^SUM\(CASE WHEN .+ THEN 1 ELSE 0 END\)$/.test(e))).toBe(true);
    expect(expressions.some((e) => /GROUP BY/i.test(e))).toBe(false);

    // A KPI aggregate the provider refused fails the request instead of reporting zero
    runViewsSpy.mockImplementationOnce(async (queries) =>
      queries.map((q, idx) => ({
        Success: true,
        Results: [],
        TotalRowCount: 0,
        AggregateResults: q.Aggregates?.map((agg) => ({
          expression: agg.expression,
          alias: agg.alias ?? agg.expression,
          value: idx === 1 && agg.alias === 'Opened' ? null : 0,
          error: idx === 1 && agg.alias === 'Opened' ? 'Invalid aggregate expression: refused' : undefined,
        })),
      })) as never,
    );
    const monRefused = await op.ExecuteServer(
      { Scope: 'Monitor', WindowHours: 24 },
      { provider, user, emitProgress: vi.fn() },
    );
    expect(monRefused.Output).toEqual({
      Success: false,
      Scope: 'Monitor',
      ErrorMessage: 'Failed to compute monitor log aggregates: Invalid aggregate expression: refused',
    });

    // A KPI view that comes back without aggregate results fails too
    runViewsSpy.mockImplementationOnce(async (queries) =>
      queries.map(() => ({ Success: true, Results: [], TotalRowCount: 0 })) as never,
    );
    const monMissing = await op.ExecuteServer(
      { Scope: 'Monitor', WindowHours: 24 },
      { provider, user, emitProgress: vi.fn() },
    );
    expect(monMissing.Output?.Success).toBe(false);
    expect(monMissing.Output?.ErrorMessage).toContain("Aggregate 'Outbound' was not computed");

    // Partial RunViews failure propagates instead of silently returning zeroes
    runViewsSpy.mockImplementationOnce(async (queries) =>
      queries.map((_, idx) =>
        idx === 1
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

  describe('CommsTransitionPrincipalPreference state validation', () => {
    const prefUuid = '11111111-1111-4111-8111-111111111111';
    type State = 'Pending' | 'Opted In' | 'Opted Out';

    function setUp(state: State, confirmedAt: Date | null = null, optInMethod: 'Double' | 'Single' = 'Double') {
      const pref = {
        ID: prefUuid,
        State: state as State,
        OptInMethod: optInMethod,
        ConsentSource: 'Signup Form',
        ConfirmationToken: 'tok-outstanding' as string | null,
        ConfirmedAt: confirmedAt,
        ChangedByUserID: null as string | null,
        LatestResult: { CompleteMessage: '' },
        Load: vi.fn(async () => true),
        Save: vi.fn(async () => true),
      };
      const audits: Array<Record<string, unknown>> = [];
      const provider = {
        ...makeProvider(),
        GetEntityObject: vi.fn(async (name: string) => {
          if (name === 'MJ: Communication Principal Preferences') return pref;
          const audit: Record<string, unknown> = { ID: 'audit-1', LatestResult: { CompleteMessage: '' } };
          audit.Save = vi.fn(async () => {
            audits.push({ ...audit });
            return true;
          });
          return audit;
        }),
      } as unknown as IMetadataProvider;
      const run = (Action: 'Confirm' | 'Revoke' | 'OptIn') =>
        new CommsTransitionPrincipalPreferenceServerOperation().ExecuteServer(
          { PrincipalPreferenceID: prefUuid, Action },
          { provider, user: makeUser({ ID: 'owner-1', Type: 'Owner' }), emitProgress: vi.fn() },
        );
      return { pref, audits, run };
    }

    it.each([
      ['Confirm', 'Pending', 'Opted In'],
      ['Revoke', 'Pending', 'Opted Out'],
      ['Revoke', 'Opted In', 'Opted Out'],
      ['OptIn', 'Opted Out', 'Opted In'],
    ] as const)('allows %s from %s and moves to %s', async (action, from, to) => {
      const { pref, audits, run } = setUp(from);
      const res = await run(action);
      expect(res.Output).toMatchObject({ Success: true, State: to });
      expect(pref.State).toBe(to);
      expect(pref.Save).toHaveBeenCalledTimes(1);
      expect(audits).toHaveLength(1);
      expect(JSON.parse(String(audits[0].PreviousValue))).toMatchObject({ State: from });
    });

    it.each([
      ['Confirm', 'Opted In'],
      ['Confirm', 'Opted Out'],
      ['Revoke', 'Opted Out'],
      ['OptIn', 'Pending'],
      ['OptIn', 'Opted In'],
    ] as const)('refuses %s from %s and writes nothing', async (action, from) => {
      const { pref, audits, run } = setUp(from);
      const res = await run(action);
      expect(res.Success).toBe(true);
      expect(res.Output?.Success).toBe(false);
      expect(res.Output?.ErrorMessage).toContain(`Cannot ${action} a principal preference in state '${from}'`);
      expect(pref.State).toBe(from);
      expect(pref.ConsentSource).toBe('Signup Form');
      expect(pref.Save).not.toHaveBeenCalled();
      expect(audits).toHaveLength(0);
    });

    it('a pending double opt-in cannot be opted in without confirmation', async () => {
      const { pref, run } = setUp('Pending');
      expect((await run('OptIn')).Output?.Success).toBe(false);
      expect(pref.ConfirmedAt).toBeNull();
      expect(pref.State).toBe('Pending');
    });

    it('Revoke clears ConfirmedAt and keeps the previous timestamp in the audit row', async () => {
      const confirmed = new Date('2026-01-02T03:04:05.000Z');
      const { pref, audits, run } = setUp('Opted In', confirmed);

      const revoked = await run('Revoke');
      expect(revoked.Output).toMatchObject({ Success: true, State: 'Opted Out', ConfirmedAt: null });
      expect(pref.ConfirmedAt).toBeNull();
      expect(JSON.parse(String(audits[0].PreviousValue))).toMatchObject({ ConfirmedAt: confirmed.toISOString() });
      expect(JSON.parse(String(audits[0].NewValue))).toMatchObject({ State: 'Opted Out', ConfirmedAt: null });
    });

    it('OptIn on a double-opt-in row stamps ConfirmedAt, so Opted In never lacks a confirmation time', async () => {
      const { pref, run } = setUp('Opted Out', null, 'Double');
      const optedIn = await run('OptIn');
      expect(optedIn.Output).toMatchObject({ Success: true, State: 'Opted In' });
      expect(optedIn.Output?.ConfirmedAt).toEqual(expect.any(String));
      expect(pref.ConfirmedAt).toBeInstanceOf(Date);
    });

    it('OptIn on a single-opt-in row leaves ConfirmedAt alone', async () => {
      const { run } = setUp('Opted Out', null, 'Single');
      expect((await run('OptIn')).Output).toMatchObject({ Success: true, State: 'Opted In', ConfirmedAt: null });
    });

    it.each(['Confirm', 'Revoke'] as const)('%s retires an outstanding confirmation token', async (action) => {
      const { pref, run } = setUp('Pending');
      expect((await run(action)).Output?.Success).toBe(true);
      expect(pref.ConfirmationToken).toBeNull();
    });
  });

  describe('sending-domain verification against live DNS', () => {
    const rec = (Purpose: DomainDNSRecord['Purpose'], Validated: boolean): DomainDNSRecord => ({
      Type: 'TXT',
      Purpose,
      Host: `${Purpose.toLowerCase()}.example.com`,
      Value: 'v',
      Validated,
    });

    it('DescribeLiveDnsVerificationGap requires validated DKIM plus SPF or a return-path record, and every record valid', () => {
      expect(DescribeLiveDnsVerificationGap([rec('SPF', true), rec('DKIM', true)])).toBeUndefined();
      expect(DescribeLiveDnsVerificationGap([rec('SPF', true), rec('DKIM', true), rec('DMARC', true)])).toBeUndefined();
      // CNAME delegation (what providers issue under automatic security): return-path + DKIM, no SPF record.
      expect(DescribeLiveDnsVerificationGap([rec('ReturnPath', true), rec('DKIM', true)])).toBeUndefined();
      expect(DescribeLiveDnsVerificationGap([rec('DMARC', true)])).toContain('SPF or return-path and DKIM');
      expect(DescribeLiveDnsVerificationGap([rec('DMARC', true), rec('ReturnPath', true)])).toContain('validated DKIM record');
      expect(DescribeLiveDnsVerificationGap([rec('SPF', true), rec('DMARC', true)])).toContain('validated DKIM record');
      expect(DescribeLiveDnsVerificationGap([rec('DKIM', true)])).toContain('validated SPF or return-path record');
      // Present but not validated does not count
      expect(DescribeLiveDnsVerificationGap([rec('SPF', false), rec('DKIM', true)])).toContain('validated SPF or return-path record');
      expect(DescribeLiveDnsVerificationGap([rec('ReturnPath', false), rec('DKIM', true)])).toContain('validated SPF or return-path record');
      expect(DescribeLiveDnsVerificationGap([rec('SPF', true), rec('DKIM', true), rec('DMARC', false)])).toContain('1 DNS record(s) did not validate');
      expect(DescribeLiveDnsVerificationGap([])).toContain('SPF or return-path and DKIM');
    });

    /** Binds the domain's provider to one that does, or does not, issue its own domain-authentication records. */
    function mockDomainProvider(issuesDnsRecords: boolean) {
      vi.spyOn(CommunicationEngine.Instance, 'Providers', 'get').mockReturnValue([{ ID: 'prov-sg', Name: 'SendGrid' }] as never);
      const providerApi = {
        SupportsOperation: vi.fn((operation: string) => issuesDnsRecords && operation === 'CreateDomainAuthentication'),
        CreateDomainAuthentication: vi.fn(),
        VerifyDomainAuthentication: vi.fn(),
      };
      vi.spyOn(CommunicationEngine.Instance, 'GetProvider').mockReturnValue(providerApi as never);
      return providerApi;
    }

    async function verifyLive(
      records: DomainDNSRecord[],
      options: { Status?: string; ProviderIssuesDnsRecords?: boolean; ProviderDomainID?: string } = {},
    ) {
      const providerApi = mockDomainProvider(options.ProviderIssuesDnsRecords === true);
      const domainEntity = {
        ID: 'dom-live',
        Domain: 'example.com',
        CommunicationProviderID: 'prov-sg',
        ProviderDomainID: (options.ProviderDomainID ?? null) as string | null,
        CredentialID: null,
        Status: options.Status ?? 'Pending',
        DNSRecords: JSON.stringify(records),
        LastVerifiedAt: null as Date | null,
        VerifiedAt: null as Date | null,
        Save: vi.fn().mockResolvedValue(true),
      };
      vi.spyOn(RunView.prototype, 'RunView').mockResolvedValueOnce({ Success: true, Results: [domainEntity] } as never);
      // Every TXT lookup answers with whatever value the record expects, so each record validates.
      vi.spyOn(dns, 'resolveTxt').mockImplementation(async (host: string) => {
        const match = records.find((r) => r.Host === host);
        return match ? [[match.Value]] : [];
      });
      const res = await new CommsVerifySendingDomainServerOperation().ExecuteServer(
        { DomainID: 'dom-live' },
        { provider: makeProvider(), user: makeUser({ Type: 'Owner' }), emitProgress: vi.fn() },
      );
      return { res, domainEntity, providerApi };
    }

    const PUBLISHED_SPF_AND_DKIM: DomainDNSRecord[] = [
      { Type: 'TXT', Purpose: 'SPF', Host: 'example.com', Value: 'v=spf1 include:other-mail.example ~all', Validated: false },
      { Type: 'TXT', Purpose: 'DKIM', Host: 's1._domainkey.example.com', Value: 'k=rsa; p=MIGf', Validated: false },
    ];

    it('refuses to verify a revoked domain against live DNS, even when every record is published', async () => {
      const { res, domainEntity } = await verifyLive(PUBLISHED_SPF_AND_DKIM, { Status: 'Revoked' });
      expect(res.Output).toMatchObject({ Success: false, Status: 'Revoked' });
      expect(res.Output?.ErrorMessage).toContain('revoked');
      expect(domainEntity.Status).toBe('Revoked');
      expect(domainEntity.Save).not.toHaveBeenCalled();
    });

    it('refuses to verify a revoked provider-managed domain and does not call the provider', async () => {
      const { res, domainEntity, providerApi } = await verifyLive(PUBLISHED_SPF_AND_DKIM, {
        Status: 'Revoked',
        ProviderDomainID: 'sg-dom-1',
      });
      expect(res.Output).toMatchObject({ Success: false, Status: 'Revoked' });
      expect(providerApi.VerifyDomainAuthentication).not.toHaveBeenCalled();
      expect(domainEntity.Save).not.toHaveBeenCalled();
    });

    it('refuses to generate provider DNS records for a revoked domain', async () => {
      const providerApi = mockDomainProvider(true);
      const domainEntity = {
        ID: 'dom-revoked', Domain: 'example.com', CommunicationProviderID: 'prov-sg', ProviderDomainID: null,
        CredentialID: null, Status: 'Revoked', DNSRecords: '[]', Save: vi.fn().mockResolvedValue(true),
      };
      vi.spyOn(RunView.prototype, 'RunView').mockResolvedValueOnce({ Success: true, Results: [domainEntity] } as never);

      const res = await new CommsCreateSendingDomainServerOperation().ExecuteServer(
        { DomainID: 'dom-revoked' },
        { provider: makeProvider(), user: makeUser({ Type: 'Owner' }), emitProgress: vi.fn() },
      );

      expect(res.Output).toMatchObject({ Success: false, Status: 'Revoked' });
      expect(res.Output?.ErrorMessage).toContain('revoked');
      expect(providerApi.CreateDomainAuthentication).not.toHaveBeenCalled();
      expect(domainEntity.Status).toBe('Revoked');
      expect(domainEntity.Save).not.toHaveBeenCalled();
    });

    it('does not accept hand-entered records for a provider that issues its own: published SPF and DKIM prove nothing about it', async () => {
      const { res, domainEntity } = await verifyLive(PUBLISHED_SPF_AND_DKIM, { ProviderIssuesDnsRecords: true });
      expect(res.Output).toMatchObject({ Success: false, Status: 'Pending' });
      expect(res.Output?.Verified).not.toBe(true);
      expect(res.Output?.ErrorMessage).toContain('SendGrid issues the DNS records');
      expect(domainEntity.Status).toBe('Pending');
      expect(domainEntity.VerifiedAt).toBeNull();
      expect(domainEntity.Save).not.toHaveBeenCalled();
    });

    it('does not verify a domain whose only validated record is DMARC', async () => {
      const { res, domainEntity } = await verifyLive([
        { Type: 'TXT', Purpose: 'DMARC', Host: '_dmarc.example.com', Value: 'v=DMARC1; p=none;', Validated: false },
      ]);
      expect(res.Output).toMatchObject({ Success: true, Verified: false, Status: 'Pending' });
      expect(res.Output?.ErrorMessage).toContain('SPF or return-path and DKIM');
      expect(domainEntity.Status).toBe('Pending');
      expect(domainEntity.VerifiedAt).toBeNull();
      // The lookup result itself is still stored
      expect(JSON.parse(domainEntity.DNSRecords)[0]).toMatchObject({ Purpose: 'DMARC', Validated: true });
    });

    it('does not verify a domain with SPF but no DKIM', async () => {
      const { res, domainEntity } = await verifyLive([
        { Type: 'TXT', Purpose: 'SPF', Host: 'example.com', Value: 'v=spf1 include:sendgrid.net ~all', Validated: false },
        { Type: 'TXT', Purpose: 'DMARC', Host: '_dmarc.example.com', Value: 'v=DMARC1; p=none;', Validated: false },
      ]);
      expect(res.Output).toMatchObject({ Success: true, Verified: false, Status: 'Pending' });
      expect(res.Output?.ErrorMessage).toContain('validated DKIM record');
      expect(domainEntity.VerifiedAt).toBeNull();
    });

    it('verifies a domain whose SPF and DKIM records both validate', async () => {
      const { res, domainEntity } = await verifyLive([
        { Type: 'TXT', Purpose: 'SPF', Host: 'example.com', Value: 'v=spf1 include:sendgrid.net ~all', Validated: false },
        { Type: 'TXT', Purpose: 'DKIM', Host: 's1._domainkey.example.com', Value: 'k=rsa; p=MIGf', Validated: false },
      ]);
      expect(res.Output).toMatchObject({ Success: true, Verified: true, Status: 'Verified' });
      expect(res.Output?.ErrorMessage).toBeUndefined();
      expect(domainEntity.VerifiedAt).toBeInstanceOf(Date);
    });
  });

  describe('CommsSendTestMessage credential binding', () => {
    const credentials = [
      { ID: 'cred-sg-default', Name: 'SendGrid Main', CredentialTypeID: 'type-sendgrid' },
      { ID: 'cred-sg-sub', Name: 'SendGrid Subaccount', CredentialTypeID: 'type-sendgrid' },
      { ID: 'cred-openai', Name: 'OpenAI Key', CredentialTypeID: 'type-openai' },
    ];

    function setUp(defaultCredentialID: string | null) {
      vi.spyOn(CommunicationEngine.Instance, 'Providers', 'get').mockReturnValue([{
          ID: 'prov-sg',
          Name: 'SendGrid',
          Status: 'Active',
          SupportsSending: true,
          DefaultCredentialID: defaultCredentialID,
          MessageTypes: [{ ID: 'mt-email', Name: 'Email', Status: 'Active' }],
        }] as never);
      vi.spyOn(CredentialEngine.Instance, 'Config').mockResolvedValue();
      vi.spyOn(CredentialEngine.Instance, 'GetCredentialById').mockImplementation(
        (id: string) => credentials.find((c) => c.ID === id) as never,
      );
      const getCredential = vi.spyOn(CredentialEngine.Instance, 'GetCredential').mockImplementation(
        async (name: string) => ({ values: { apiKey: `key-for-${name}` } }) as never,
      );
      const send = vi.spyOn(CommunicationEngine.Instance, 'SendSingleMessage').mockResolvedValue({ Success: true, Error: '' } as never);
      const run = (CredentialID?: string, sender?: { CommunicationProviderID: string | null; CredentialID: string | null }) => {
        const provider = makeProvider();
        if (sender) {
          vi.spyOn(provider, 'GetEntityObject').mockResolvedValue(
            { ID: 'sender-1', Name: 'Newsletter', FromEmail: null, FromName: null, Load: vi.fn().mockResolvedValue(true), ...sender } as never,
          );
        }
        return new CommsSendTestMessageServerOperation().ExecuteServer(
          {
            Mode: 'Send', ToAddress: 'a@example.com', FromAddress: 'noreply@example.com', ProviderID: 'prov-sg',
            Subject: 'Hi', Body: 'Hello', CredentialID, SenderID: sender ? 'sender-1' : undefined,
          },
          { provider, user: makeUser({ Type: 'Owner' }), emitProgress: vi.fn() },
        );
      };
      return { run, send, getCredential };
    }

    it('refuses a sender that belongs to a different provider', async () => {
      const { run, send, getCredential } = setUp('cred-sg-default');
      const res = await run(undefined, { CommunicationProviderID: 'prov-other', CredentialID: 'cred-openai' });
      expect(res.Output?.Success).toBe(false);
      expect(res.Output?.ErrorMessage).toContain("Sender 'Newsletter' belongs to a different communication provider than 'SendGrid'");
      expect(getCredential).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
    });

    it("does not use the credential of a sender tied to no provider: the provider's default is used", async () => {
      const { run, send } = setUp('cred-sg-default');
      const sender = { CommunicationProviderID: null, CredentialID: 'cred-openai' };
      expect((await run(undefined, sender)).Output?.Success).toBe(true);
      expect(send.mock.calls[0][5]).toEqual({ apiKey: 'key-for-SendGrid Main' });
      // Naming that sender's credential explicitly is refused too.
      const named = await run('cred-openai', sender);
      expect(named.Output?.ErrorMessage).toContain("is not bound to provider 'SendGrid'");
    });

    it("refuses a credential that is not the provider's bound credential, without resolving or sending", async () => {
      const { run, send, getCredential } = setUp('cred-sg-default');
      const res = await run('cred-openai');
      expect(res.Output).toMatchObject({ Success: false, Mode: 'Send', ProviderName: 'SendGrid', ToAddress: 'a@example.com' });
      expect(res.Output?.ErrorMessage).toContain("Credential 'OpenAI Key' is not bound to provider 'SendGrid'");
      expect(getCredential).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
    });

    it("accepts the provider's own bound credential", async () => {
      const { run, send } = setUp('cred-sg-default');
      expect((await run('cred-sg-default')).Output?.Success).toBe(true);
      expect(send.mock.calls.map((c) => c[5])).toEqual([{ apiKey: 'key-for-SendGrid Main' }]);
    });

    it('refuses another credential of the same type: unrelated vendors share the generic API Key type', async () => {
      const { run, send, getCredential } = setUp('cred-sg-default');
      const res = await run('cred-sg-sub');
      expect(res.Output?.Success).toBe(false);
      expect(res.Output?.ErrorMessage).toContain("is not bound to provider 'SendGrid'");
      expect(getCredential).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
    });

    it('refuses any caller-named credential when neither the provider nor the sender has one bound', async () => {
      const { run, send, getCredential } = setUp(null);
      const res = await run('cred-sg-sub');
      expect(res.Output?.Success).toBe(false);
      expect(res.Output?.ErrorMessage).toContain('have no bound credential');
      expect(getCredential).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
    });

    it('reports an unknown credential as not found', async () => {
      const { run, send } = setUp('cred-sg-default');
      const res = await run('cred-nope');
      expect(res.Output?.ErrorMessage).toBe("Credential 'cred-nope' was not found");
      expect(send).not.toHaveBeenCalled();
    });

    it("falls back to the provider's default credential when none is named, with no binding check needed", async () => {
      const { run, send } = setUp('cred-sg-default');
      expect((await run()).Output?.Success).toBe(true);
      expect(send.mock.calls[0][5]).toEqual({ apiKey: 'key-for-SendGrid Main' });
    });
  });

  describe('CommsSendTestMessage sandboxed preview links and Preview as Person', () => {
    const SENDER_UUID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const CONTACTS_ENTITY_ID = '11111111-2222-4333-8444-555555555555';
    const CONTACT_RECORD_ID = '99999999-8888-4777-8666-555555555555';

    function setUpPreview() {
      vi.spyOn(CommunicationEngine.Instance, 'BaseTrackingURL', 'get').mockReturnValue('https://api.example.com/comms');
      vi.spyOn(CommunicationEngine.Instance, 'Providers', 'get').mockReturnValue([{
        ID: 'prov-sg',
        Name: 'SendGrid',
        Status: 'Active',
        SupportsSending: true,
        DefaultCredentialID: null,
        MessageTypes: [{ ID: 'mt-email', Name: 'Email', Status: 'Active' }],
      }] as never);
      const send = vi.spyOn(CommunicationEngine.Instance, 'SendSingleMessage').mockResolvedValue({
        Success: true,
        Error: '',
      } as never);
      return { send };
    }

    it('injects sandboxed preview UnsubscribeUrl and PreferenceCenterUrl into ContextData and output by default', async () => {
      const { send } = setUpPreview();
      const provider = makeProvider();
      vi.spyOn(provider, 'GetEntityObject').mockResolvedValue({
        ID: SENDER_UUID,
        Name: 'Newsletter',
        FromEmail: 'news@example.com',
        FromName: 'Acme News',
        CommunicationProviderID: 'prov-sg',
        CredentialID: null,
        PreferenceCenterURL: 'https://prefs.example.com/manage',
        PostalAddress: '123 Main St',
        TemplateContext: JSON.stringify({ BrandName: 'Acme Brand' }),
        Load: vi.fn().mockResolvedValue(true),
      } as never);

      const res = await new CommsSendTestMessageServerOperation().ExecuteServer(
        {
          Mode: 'Preview',
          ToAddress: 'tester@example.com',
          FromAddress: 'news@example.com',
          SenderID: SENDER_UUID,
          ProviderID: 'prov-sg',
          MessageClass: 'Marketing',
          Subject: 'Preview check',
          Body: 'Body text',
        },
        { provider, user: makeUser({ Type: 'Owner' }), emitProgress: vi.fn() },
      );

      expect(res.Output?.Success).toBe(true);
      expect(res.Output?.UnsubscribeUrl).toContain(`/comms/unsubscribe/preview-${SENDER_UUID}`);
      expect(res.Output?.PreferenceCenterUrl).toContain(`/comms/preferences/preview-${SENDER_UUID}`);
      const sentMsg = send.mock.calls[0][2] as { ContextData: Record<string, unknown>; CorrelationData: Record<string, unknown> };
      expect(sentMsg.ContextData['UnsubscribeUrl']).toBe(res.Output?.UnsubscribeUrl);
      expect(sentMsg.ContextData['PreferenceCenterUrl']).toBe(res.Output?.PreferenceCenterUrl);
      expect((sentMsg.ContextData['Sender'] as Record<string, unknown>)['BrandName']).toBe('Acme Brand');
      expect((sentMsg.ContextData['Comms'] as { Obligations: Record<string, unknown> }).Obligations['UnsubscribeURL']).toBe(
        res.Output?.UnsubscribeUrl,
      );
      expect(sentMsg.CorrelationData).toMatchObject({ TestSend: true, Mode: 'Preview' });
    });

    it('loads an optional Preview Person as the caller, hydrates Recipient/top-level merge fields, and still delivers to ToAddress', async () => {
      const { send } = setUpPreview();
      const contactsEntity = {
        ID: CONTACTS_ENTITY_ID,
        Name: 'Contacts',
        FirstPrimaryKey: { Name: 'ID', Type: 'uniqueidentifier' },
        PrimaryKeys: [{ Name: 'ID', Type: 'uniqueidentifier' }],
        NameField: { Name: 'FullName' },
        FieldLevelSecurityApplies: false,
        Fields: [],
      };
      const provider = makeProvider();
      (provider as unknown as { Entities: unknown[] }).Entities = [contactsEntity];
      const innerLoad = vi.fn().mockResolvedValue(true);
      const getEntityObject = vi.spyOn(provider, 'GetEntityObject').mockResolvedValue({
        InnerLoad: innerLoad,
        GetAll: () => ({
          ID: CONTACT_RECORD_ID,
          FullName: 'Ada Lovelace',
          FirstName: 'Ada',
          Email: 'ada@customer.example',
        }),
      } as never);

      const caller = makeUser({ Type: 'Owner' });
      const res = await new CommsSendTestMessageServerOperation().ExecuteServer(
        {
          Mode: 'Preview',
          ToAddress: 'tester@internal.example',
          FromAddress: 'news@example.com',
          ProviderID: 'prov-sg',
          Subject: 'Hi',
          Body: 'Hello',
          PreviewEntityID: CONTACTS_ENTITY_ID,
          PreviewRecordID: CONTACT_RECORD_ID,
          TemplateDataJSON: JSON.stringify({ CustomTag: 'VIP' }),
        },
        { provider, user: caller, emitProgress: vi.fn() },
      );

      expect(res.Output?.Success).toBe(true);
      expect(res.Output?.ToAddress).toBe('tester@internal.example');
      expect(res.Output?.PreviewRecordSummary).toBe('Ada Lovelace (Contacts)');
      expect(getEntityObject).toHaveBeenCalledWith('Contacts', caller);
      expect(innerLoad).toHaveBeenCalledTimes(1);

      const sentMsg = send.mock.calls[0][2] as { To: string; ContextData: Record<string, unknown> };
      expect(sentMsg.To).toBe('tester@internal.example');
      expect(sentMsg.ContextData['FirstName']).toBe('Ada');
      expect(sentMsg.ContextData['CustomTag']).toBe('VIP');
      expect((sentMsg.ContextData['Recipient'] as Record<string, unknown>)['FirstName']).toBe('Ada');
      expect(sentMsg.ContextData['UnsubscribeUrl']).toContain('/comms/unsubscribe/preview');
    });

    it('keeps a field the caller may not read out of the template data and the summary', async () => {
      const { send } = setUpPreview();
      // Field-level security denies this caller the Email field; the record itself holds it.
      const contactsEntity = {
        ID: CONTACTS_ENTITY_ID,
        Name: 'Contacts',
        FirstPrimaryKey: { Name: 'ID', Type: 'uniqueidentifier' },
        PrimaryKeys: [{ Name: 'ID', Type: 'uniqueidentifier' }],
        FieldLevelSecurityApplies: true,
        EffectiveReadFieldSecurityApplies: true,
        GetDeniedReadFields: () => new Set(['email']),
        GetEffectiveDeniedReadFields: () => new Set(['email']),
        Fields: [],
      };
      const provider = makeProvider();
      (provider as unknown as { Entities: unknown[] }).Entities = [contactsEntity];
      vi.spyOn(provider, 'GetEntityObject').mockResolvedValue({
        InnerLoad: vi.fn().mockResolvedValue(true),
        GetAll: () => ({ ID: CONTACT_RECORD_ID, FirstName: 'Ada', Email: 'ada@customer.example' }),
      } as never);

      const res = await new CommsSendTestMessageServerOperation().ExecuteServer(
        {
          Mode: 'Preview',
          ToAddress: 'tester@internal.example',
          FromAddress: 'news@example.com',
          ProviderID: 'prov-sg',
          Subject: 'Hi',
          Body: 'Hello',
          PreviewEntityID: CONTACTS_ENTITY_ID,
          PreviewRecordID: CONTACT_RECORD_ID,
        },
        { provider, user: makeUser({ Type: 'Owner' }), emitProgress: vi.fn() },
      );

      expect(res.Output?.Success).toBe(true);
      const sentMsg = send.mock.calls[0][2] as { ContextData: Record<string, unknown> };
      expect(sentMsg.ContextData['FirstName']).toBe('Ada');
      expect(sentMsg.ContextData).not.toHaveProperty('Email');
      expect(sentMsg.ContextData['Recipient']).not.toHaveProperty('Email');
      expect(JSON.stringify(sentMsg.ContextData)).not.toContain('ada@customer.example');
      // With no readable name or email, the summary falls back to the record ID.
      expect(res.Output?.PreviewRecordSummary).not.toContain('ada@customer.example');
    });

    it('refuses mismatched PreviewEntityID/PreviewRecordID or invalid PreviewEntityID', async () => {
      const { send } = setUpPreview();
      const provider = makeProvider();
      const op = new CommsSendTestMessageServerOperation();

      const onlyEntity = await op.ExecuteServer(
        {
          Mode: 'Preview',
          ToAddress: 'tester@example.com',
          FromAddress: 'news@example.com',
          ProviderID: 'prov-sg',
          Subject: 'Hi',
          Body: 'Hello',
          PreviewEntityID: CONTACTS_ENTITY_ID,
        },
        { provider, user: makeUser({ Type: 'Owner' }), emitProgress: vi.fn() },
      );
      expect(onlyEntity.Output?.Success).toBe(false);
      expect(onlyEntity.Output?.ErrorMessage).toContain('PreviewEntityID and PreviewRecordID must both be provided together');

      const badUuid = await op.ExecuteServer(
        {
          Mode: 'Preview',
          ToAddress: 'tester@example.com',
          FromAddress: 'news@example.com',
          ProviderID: 'prov-sg',
          Subject: 'Hi',
          Body: 'Hello',
          PreviewEntityID: 'not-a-uuid',
          PreviewRecordID: CONTACT_RECORD_ID,
        },
        { provider, user: makeUser({ Type: 'Owner' }), emitProgress: vi.fn() },
      );
      expect(badUuid.Output?.Success).toBe(false);
      expect(badUuid.Output?.ErrorMessage).toContain('Invalid PreviewEntityID');
      expect(send).not.toHaveBeenCalled();
    });
  });
});

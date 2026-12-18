/**
 * @fileoverview Server implementations of Communications admin Remote Operations.
 *
 * Replaces `CommsAdminResolver` GraphQL queries/mutations with `BaseRemotableOperation`
 * subclasses invoked from the browser via `RouteOperation` / generated operation classes:
 *   - `Communications.SimulateComplianceGate`
 *   - `Communications.CreateSendingDomain`
 *   - `Communications.VerifySendingDomain`
 *   - `Communications.DeleteSendingDomain`
 *   - `Communications.RevokeSuppression`
 *   - `Communications.BlockEndpoint`
 *   - `Communications.EraseEndpointPII`
 *   - `Communications.SendTestMessage`
 *   - `Communications.InspectJurisdiction`
 */
import { promises as dns } from 'node:dns';
import {
  AuthorizationEvaluator,
  BaseRemotableOperation,
  type IEntityDataProvider,
  type IMetadataProvider,
  LogError,
  RemoteOperationError,
  type RemoteOpServerContext,
  RunInEntityTransaction,
  RunView,
  type RunViewParams,
  type UserInfo,
} from '@memberjunction/core';
import {
  type CommsAdminMutationOutput,
  type CommsBlockEndpointInput,
  type CommsBlockEndpointOutput,
  type CommsEraseEndpointPIIInput,
  type CommsEraseEndpointPIIOutput,
  type CommsInspectJurisdictionInput,
  type CommsInspectJurisdictionOutput,
  type CommsJurisdictionEffectiveRegime,
  type CommsRevokeSuppressionInput,
  type CommsSendingDomainAuthOutput,
  type CommsSendingDomainInput,
  type CommsSendTestMessageInput,
  type CommsSendTestMessageOutput,
  type CommsSimulateComplianceGateInput,
  type CommsSimulateComplianceGateOutput,
  CommunicationsBlockEndpointOperation,
  CommunicationsCreateSendingDomainOperation,
  CommunicationsDeleteSendingDomainOperation,
  CommunicationsEraseEndpointPIIOperation,
  CommunicationsInspectJurisdictionOperation,
  CommunicationsRevokeSuppressionOperation,
  CommunicationsSendTestMessageOperation,
  CommunicationsSimulateComplianceGateOperation,
  CommunicationsVerifySendingDomainOperation,
  MJCommunicationComplianceRegimeEntity,
  MJCommunicationComplianceRegimeJurisdictionEntity,
  MJCommunicationComplianceRegimeRuleEntity,
  MJCommunicationComplianceRuleTypeEntity,
  MJCommunicationConsentAuditLogEntity,
  MJCommunicationEndpointEntity,
  MJCommunicationPreferenceEntity,
  MJCommunicationPrincipalEntity,
  MJCommunicationPrincipalPreferenceEntity,
  MJCommunicationProviderEntity,
  MJCommunicationProviderMessageTypeEntity,
  MJCommunicationSenderEntity,
  MJCommunicationSendingDomainEntity,
  MJCommunicationSuppressionEntity,
  MJJurisdictionEntity,
  MJJurisdictionMemberEntity,
} from '@memberjunction/core-entities';
import { CommsActivityWorker, CommunicationEngine, ComplianceGate, JurisdictionResolver } from '@memberjunction/communication-engine';
import {
  Message,
  type BaseMessageResult,
  type DomainDNSRecord,
  type MessageClass,
  type ProviderCredentialsBase,
} from '@memberjunction/communication-types';
import { CredentialEngine } from '@memberjunction/credentials';
import { EscapeSQLString, GroupByUUID, IndexByUUID, RegisterClass, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import { IsOwner } from '@memberjunction/actions-base';
import { TemplateEngineServer } from '@memberjunction/templates';

/** Operation key for simulating the Communications compliance gate. */
export const COMMS_SIMULATE_GATE_KEY = 'Communications.SimulateComplianceGate';
/** Operation key for registering a sending domain with its provider. */
export const COMMS_CREATE_SENDING_DOMAIN_KEY = 'Communications.CreateSendingDomain';
/** Operation key for verifying DNS authentication on a sending domain. */
export const COMMS_VERIFY_SENDING_DOMAIN_KEY = 'Communications.VerifySendingDomain';
/** Operation key for deleting a sending domain from its provider and database. */
export const COMMS_DELETE_SENDING_DOMAIN_KEY = 'Communications.DeleteSendingDomain';
/** Operation key for revoking an active communication suppression. */
export const COMMS_REVOKE_SUPPRESSION_KEY = 'Communications.RevokeSuppression';
/** Operation key for blocking a communication endpoint with an Admin Block suppression. */
export const COMMS_BLOCK_ENDPOINT_KEY = 'Communications.BlockEndpoint';
/** Operation key for previewing or executing GDPR PII erasure on a communication endpoint. */
export const COMMS_ERASE_ENDPOINT_PII_KEY = 'Communications.EraseEndpointPII';
/** Operation key for previewing, dry-running, or sending a single-recipient test message. */
export const COMMS_SEND_TEST_MESSAGE_KEY = 'Communications.SendTestMessage';
/** Operation key for inspecting a jurisdiction's transitive rollup, effective regimes, and timezones. */
export const COMMS_INSPECT_JURISDICTION_KEY = 'Communications.InspectJurisdiction';

// The comms admin input/output types are defined in @memberjunction/core-entities; import them from there.

/** Deepest sender-parent chain the simulator walks; deeper chains are refused as a likely cycle. */
const SIMULATION_MAX_SENDER_DEPTH = 16;
/** Most of one recipient's active suppressions the simulator reads. */
const SIMULATION_MAX_SUPPRESSIONS = 500;
/** Maximum DNS records verified in a single live lookup call to prevent server worker stalls. */
const MAX_LIVE_DNS_RECORDS = 25;
/** Per-record live DNS lookup timeout in milliseconds to prevent hung resolvers from blocking workers. */
const LIVE_DNS_LOOKUP_TIMEOUT_MS = 5_000;

/**
 * An admin write that failed in a way the caller should be told about. Thrown inside a
 * transaction so the writes before it roll back, then turned into `Success: false` outside it.
 */
class AdminWriteFailedError extends Error {}

interface SuppressionRemovableProvider {
  RemoveSuppression(
    email: string,
    suppressionType?: string,
    credentials?: ProviderCredentialsBase,
  ): Promise<BaseMessageResult>;
}

function hasRemoveSuppression(provider: object): provider is SuppressionRemovableProvider {
  return (
    'RemoveSuppression' in provider &&
    typeof (provider as { RemoveSuppression?: unknown }).RemoveSuppression === 'function'
  );
}

function assertCommsAdmin(user: UserInfo | undefined, provider: IMetadataProvider | undefined): void {
  if (!user) {
    throw new RemoteOperationError('UNAUTHORIZED', 'Authentication required');
  }
  if (IsOwner(user)) {
    return;
  }
  const authorizations = provider?.Authorizations ?? [];
  const commsAuth = authorizations.find(
    (a) => a.Name?.trim().toLowerCase() === 'communications: admin',
  );
  if (commsAuth && new AuthorizationEvaluator().UserCanExecuteWithAncestors(commsAuth, user, authorizations)) {
    return;
  }
  throw new RemoteOperationError(
    'FORBIDDEN',
    'Owner privileges or "Communications: Admin" authorization required for Communications Admin operations',
  );
}

/**
 * Applies a provider's validation result to the DNS records stored on a sending domain.
 *
 * Records are paired by host (case-insensitive) and type, never by position: two DKIM records share
 * a purpose and type, so pairing by those would apply dkim2's result to dkim1 whenever the provider
 * lists them in a different order. A stored record with no counterpart is kept as it was; a
 * validated record with no stored counterpart is added. A validated record with an empty host or
 * value is ignored, so a provider can never blank out what was stored.
 */
export function MergeDnsValidationRecords(
  existingJson: string | null | undefined,
  validated: DomainDNSRecord[],
): DomainDNSRecord[] {
  const usable = validated.filter((v) => Boolean(v.Host?.trim()) && (Boolean(v.Value?.trim()) || v.Purpose === 'DMARC'));
  const existing = parseStoredDnsRecords(existingJson);
  if (existing.length === 0) {
    return usable;
  }

  const sameRecord = (a: DomainDNSRecord, b: DomainDNSRecord): boolean =>
    a.Host.trim().toLowerCase() === b.Host.trim().toLowerCase() && a.Type === b.Type;
  const remaining = [...usable];
  const merged = existing.map((rec) => {
    const idx = remaining.findIndex((v) => sameRecord(v, rec));
    if (idx === -1) {
      return rec;
    }
    const [match] = remaining.splice(idx, 1);
    const { LastError: _previousError, ...stored } = rec;
    return {
      ...stored,
      Value: match.Value || rec.Value,
      Validated: match.Validated,
      ...(match.LastError ? { LastError: match.LastError } : {}),
    };
  });
  return [...merged, ...remaining];
}

function parseStoredDnsRecords(existingJson: string | null | undefined): DomainDNSRecord[] {
  if (!existingJson) return [];
  try {
    const parsed = JSON.parse(existingJson) as DomainDNSRecord[] | object;
    return Array.isArray(parsed) ? parsed.filter((r) => typeof r?.Host === 'string') : [];
  } catch {
    return [];
  }
}

/** Injectable DNS lookup primitives used by {@link VerifyDnsRecordsLive}. */
export interface DnsLookupAdapter {
  // case-violation-ok-legacy-back-compat: mirrors node:dns promises API
  resolveTxt: (hostname: string) => Promise<string[][]>;
  // case-violation-ok-legacy-back-compat: mirrors node:dns promises API
  resolveCname: (hostname: string) => Promise<string[]>;
  // case-violation-ok-legacy-back-compat: mirrors node:dns promises API
  resolveMx: (hostname: string) => Promise<Array<{ exchange: string; priority: number }>>;
}

function normalizeDnsName(name: string): string {
  return name.trim().replace(/\.$/, '').toLowerCase();
}

/** Validates RFC-compliant DNS hostname syntax (allows leading underscore labels for DKIM/DMARC). */
function isValidDnsHostname(host: string): boolean {
  const norm = normalizeDnsName(host);
  if (!norm || norm.length > 253) return false;
  const labels = norm.split('.');
  if (labels.length < 2) return false;
  return labels.every((label) => label.length >= 1 && label.length <= 63 && /^[a-z0-9_-]+$/.test(label) && !label.startsWith('-') && !label.endsWith('-'));
}

/** Ensures a DNS record host is scoped to the sending domain itself or one of its subdomains. */
function isHostWithinDomain(host: string, allowedDomain: string): boolean {
  const normHost = normalizeDnsName(host);
  const normDomain = normalizeDnsName(allowedDomain);
  if (!normHost || !normDomain) return false;
  return normHost === normDomain || normHost.endsWith(`.${normDomain}`);
}

/** Rejects CR/LF characters in email header fields to prevent header injection. */
function containsHeaderNewline(value: string | undefined): boolean {
  return typeof value === 'string' && /[\r\n]/.test(value);
}

/** Races a DNS lookup promise against a bounded timeout, clearing the timer on settlement. */
async function withDnsTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`DNS lookup timed out after ${timeoutMs}ms`)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

function normalizeMxExpectedExchange(value: string): string {
  const trimmed = value.trim();
  const parts = trimmed.split(/\s+/);
  const host = parts.length >= 2 && /^\d+$/.test(parts[0]) ? parts.slice(1).join(' ') : trimmed;
  return normalizeDnsName(host);
}

/**
 * Verifies a list of `DomainDNSRecord` entries directly against live DNS (TXT, CNAME, MX).
 * Used when verifying manual/custom DNS records or providers without a native domain-auth API.
 * When `allowedDomain` is supplied, every record's `Host` must be that domain or a subdomain of it.
 */
export async function VerifyDnsRecordsLive(
  records: DomainDNSRecord[],
  adapter: DnsLookupAdapter = dns,
  allowedDomain?: string,
): Promise<DomainDNSRecord[]> {
  const boundedRecords = records.slice(0, MAX_LIVE_DNS_RECORDS);
  const results: DomainDNSRecord[] = [];
  for (const rec of boundedRecords) {
    const host = rec.Host?.trim();
    const expected = rec.Value?.trim() ?? '';
    if (!host) {
      results.push({ ...rec, Validated: false, LastError: 'Missing DNS host name' });
      continue;
    }
    if (!isValidDnsHostname(host)) {
      results.push({
        Type: rec.Type,
        Purpose: rec.Purpose,
        Host: host,
        Value: expected,
        Validated: false,
        LastError: `Invalid DNS host name '${host}'`,
      });
      continue;
    }
    if (allowedDomain && !isHostWithinDomain(host, allowedDomain)) {
      results.push({
        Type: rec.Type,
        Purpose: rec.Purpose,
        Host: host,
        Value: expected,
        Validated: false,
        LastError: `DNS host '${host}' is outside sending domain '${allowedDomain}'`,
      });
      continue;
    }

    try {
      if (rec.Type === 'CNAME') {
        const cnames = await withDnsTimeout(adapter.resolveCname(host), LIVE_DNS_LOOKUP_TIMEOUT_MS);
        const expectedNorm = normalizeDnsName(expected);
        const matched = expectedNorm.length > 0 && cnames.some((c) => normalizeDnsName(c) === expectedNorm);
        results.push(
          matched
            ? { Type: rec.Type, Purpose: rec.Purpose, Host: host, Value: expected, Validated: true }
            : {
                Type: rec.Type,
                Purpose: rec.Purpose,
                Host: host,
                Value: expected,
                Validated: false,
                LastError: cnames.length > 0
                  ? `CNAME resolves to '${cnames.join(', ')}' instead of '${expected}'`
                  : `No CNAME record found for '${host}'`,
              },
        );
      } else if (rec.Type === 'MX') {
        const mxRecords = await withDnsTimeout(adapter.resolveMx(host), LIVE_DNS_LOOKUP_TIMEOUT_MS);
        const expectedExchange = normalizeMxExpectedExchange(expected);
        const matched =
          expectedExchange.length > 0 &&
          mxRecords.some((m) => normalizeDnsName(m.exchange) === expectedExchange);
        results.push(
          matched
            ? { Type: rec.Type, Purpose: rec.Purpose, Host: host, Value: expected, Validated: true }
            : {
                Type: rec.Type,
                Purpose: rec.Purpose,
                Host: host,
                Value: expected,
                Validated: false,
                LastError: mxRecords.length > 0
                  ? `MX resolves to '${mxRecords.map((m) => m.exchange).join(', ')}' instead of '${expected}'`
                  : `No MX record found for '${host}'`,
              },
        );
      } else {
        const txtChunks = await withDnsTimeout(adapter.resolveTxt(host), LIVE_DNS_LOOKUP_TIMEOUT_MS);
        const flattened = txtChunks.map((chunks) => chunks.join('').trim());
        const expectedLower = expected.toLowerCase();
        const matchedValue =
          rec.Purpose === 'DMARC' && !expectedLower
            ? flattened.find((val) => val.toLowerCase().startsWith('v=dmarc1'))
            : flattened.find((val) => {
                const lower = val.toLowerCase();
                if (lower === expectedLower) return true;
                if (rec.Purpose === 'DMARC' && lower.startsWith('v=dmarc1') && expectedLower.startsWith('v=dmarc1')) {
                  return true;
                }
                return false;
              });
        results.push(
          matchedValue
            ? { Type: rec.Type, Purpose: rec.Purpose, Host: host, Value: expected || matchedValue, Validated: true }
            : {
                Type: rec.Type,
                Purpose: rec.Purpose,
                Host: host,
                Value: expected,
                Validated: false,
                LastError: flattened.length > 0
                  ? `TXT record(s) found on '${host}' do not match expected value`
                  : `No TXT record found for '${host}'`,
              },
        );
      }
    } catch (ex) {
      const msg = ex instanceof Error ? ex.message : String(ex);
      results.push({
        Type: rec.Type,
        Purpose: rec.Purpose,
        Host: host,
        Value: expected,
        Validated: false,
        LastError: msg,
      });
    }
  }
  return results;
}

function mapReasonToSuppressionType(reason: MJCommunicationSuppressionEntity['Reason']): string | undefined {
  switch (reason) {
    case 'Hard Bounce':
      return 'bounces';
    case 'Spam Complaint':
      return 'spam_reports';
    case 'Invalid Address':
      return 'invalid_emails';
    case 'User Unsubscribe':
      return 'unsubscribes';
    default:
      return undefined;
  }
}

async function resolveCredentialById(
  credentialId: string | null | undefined,
  user: UserInfo,
  subsystem = 'CommsAdmin',
): Promise<ProviderCredentialsBase | undefined> {
  if (!credentialId) {
    return undefined;
  }
  await CredentialEngine.Instance.Config(false, user);
  const cred = CredentialEngine.Instance.getCredentialById(credentialId);
  if (!cred) {
    throw new Error(`Credential '${credentialId}' was not found`);
  }
  const resolved = await CredentialEngine.Instance.GetCredential<{ apiKey?: string; APIKey?: string }>(
    cred.Name,
    { contextUser: user, subsystem },
  );
  const apiKey = resolved.values.apiKey ?? resolved.values.APIKey;
  return apiKey
    ? ({ apiKey } as ProviderCredentialsBase)
    : (resolved.values as ProviderCredentialsBase);
}

async function resolveDomainCredentials(
  domain: MJCommunicationSendingDomainEntity,
  user: UserInfo,
): Promise<ProviderCredentialsBase | undefined> {
  return resolveCredentialById(domain.CredentialID, user, 'CommsAdmin');
}

async function loadSendingDomain(
  mdProvider: IMetadataProvider,
  domainId: string,
  user: UserInfo,
): Promise<MJCommunicationSendingDomainEntity | undefined> {
  const rv = RunView.FromMetadataProvider(mdProvider);
  const res = await rv.RunView<MJCommunicationSendingDomainEntity>(
    {
      EntityName: 'MJ: Communication Sending Domains',
      ExtraFilter: `ID='${EscapeSQLString(domainId)}'`,
      ResultType: 'entity_object',
    },
    user,
  );
  if (!res.Success) {
    throw new Error(res.ErrorMessage || `Failed loading sending domain '${domainId}'`);
  }
  return res.Results.length > 0 ? res.Results[0] : undefined;
}

async function restoreEndpointIfNoActiveSuppressions(
  mdProvider: IMetadataProvider,
  endpointID: string | null,
  user: UserInfo,
): Promise<void> {
  if (!endpointID) return;
  const rv = RunView.FromMetadataProvider(mdProvider);
  const activeRes = await rv.RunView<{ ID: string }>(
    {
      EntityName: 'MJ: Communication Suppressions',
      ExtraFilter: `CommunicationEndpointID='${EscapeSQLString(endpointID)}' AND Status='Active'`,
      Fields: ['ID'],
      MaxRows: 1,
      ResultType: 'simple',
    },
    user,
  );
  if (!activeRes.Success || activeRes.Results.length > 0) {
    return;
  }

  const endpoint = await mdProvider.GetEntityObject<MJCommunicationEndpointEntity>(
    'MJ: Communication Endpoints',
    user,
  );
  if (
    (await endpoint.Load(endpointID)) &&
    endpoint.Status !== 'Active' &&
    endpoint.Status !== 'Erased'
  ) {
    endpoint.Status = 'Active';
    endpoint.SoftBounceCount = 0;
    if (!(await endpoint.Save())) {
      LogError(`restoreEndpointIfNoActiveSuppressions: failed to restore endpoint ${endpointID}: ${endpoint.LatestResult?.CompleteMessage ?? 'unknown error'}`);
    }
  }
}

async function resolveProvidersForSuppression(
  mdProvider: IMetadataProvider,
  supp: MJCommunicationSuppressionEntity,
  user: UserInfo,
): Promise<{ providers: MJCommunicationProviderEntity[]; senderCredentialId?: string | null }> {
  if (supp.CommunicationSenderID) {
    const sender = await mdProvider.GetEntityObject<MJCommunicationSenderEntity>(
      'MJ: Communication Senders',
      user,
    );
    if (await sender.Load(supp.CommunicationSenderID)) {
      const matched = CommunicationEngine.Instance.Providers.find((p) =>
        UUIDsEqual(p.ID, sender.CommunicationProviderID),
      );
      if (matched) return { providers: [matched], senderCredentialId: sender.CredentialID };
    }
  }

  const rv = RunView.FromMetadataProvider(mdProvider);
  const res = await rv.RunView<MJCommunicationProviderEntity>(
    {
      EntityName: 'MJ: Communication Providers',
      ExtraFilter: `Status='Active'`,
      ResultType: 'entity_object',
    },
    user,
  );
  return { providers: res.Success ? res.Results : [] };
}

async function clearDownstreamSuppression(
  mdProvider: IMetadataProvider,
  supp: MJCommunicationSuppressionEntity,
  user: UserInfo,
): Promise<string | undefined> {
  if (!supp.CommunicationEndpointID) return undefined;

  const endpoint = await mdProvider.GetEntityObject<MJCommunicationEndpointEntity>(
    'MJ: Communication Endpoints',
    user,
  );
  if (!(await endpoint.Load(supp.CommunicationEndpointID)) || !endpoint.NormalizedValue) {
    return undefined;
  }

  const { providers: providerEntities, senderCredentialId } = await resolveProvidersForSuppression(mdProvider, supp, user);
  const suppressionType = mapReasonToSuppressionType(supp.Reason);
  if (!suppressionType) {
    return undefined;
  }
  const credentials = await resolveCredentialById(senderCredentialId, user, 'CommsAdmin');
  const warnings: string[] = [];

  for (const pe of providerEntities) {
    try {
      const instance = CommunicationEngine.Instance.GetProvider(pe.Name);
      if (hasRemoveSuppression(instance)) {
        const res = await instance.RemoveSuppression(endpoint.NormalizedValue, suppressionType, credentials);
        if (!res.Success && res.ErrorMessage) {
          warnings.push(`${pe.Name}: ${res.ErrorMessage}`);
        }
      }
    } catch (ex) {
      const msg = ex instanceof Error ? ex.message : String(ex);
      LogError(`[CommsAdminOperations] Failed clearing downstream suppression on ${pe.Name}: ${msg}`);
      warnings.push(`${pe.Name}: ${msg}`);
    }
  }

  return warnings.length > 0 ? warnings.join('; ') : undefined;
}

/**
 * Walks a sender's parent chain, nearest first, over the (ID, ParentSenderID) pairs of every
 * sender. Returns an error message instead when the chain is deeper than
 * {@link SIMULATION_MAX_SENDER_DEPTH}: a simulation that cannot see every ancestor's suppressions
 * must not report a decision.
 */
function resolveSenderAncestors(
  sender: MJCommunicationSenderEntity,
  links: Array<{ ID: string; ParentSenderID: string | null }>,
): string[] | string {
  const parentOf = IndexByUUID(links, (l) => l.ID);
  const ancestors: string[] = [];
  const seen = new Set<string>([sender.ID.toLowerCase()]);
  let parentID = sender.ParentSenderID;
  while (parentID && !seen.has(parentID.toLowerCase())) {
    if (ancestors.length >= SIMULATION_MAX_SENDER_DEPTH) {
      return `Sender '${sender.ID}' has more than ${SIMULATION_MAX_SENDER_DEPTH} ancestors`;
    }
    seen.add(parentID.toLowerCase());
    const parent = parentOf.Get(parentID);
    if (!parent) break;
    ancestors.push(parent.ID);
    parentID = parent.ParentSenderID;
  }
  return ancestors;
}

/** Server implementation of `Communications.SimulateComplianceGate`. */
@RegisterClass(BaseRemotableOperation, COMMS_SIMULATE_GATE_KEY)
export class CommsSimulateComplianceGateServerOperation extends CommunicationsSimulateComplianceGateOperation {
  protected override async Authorize(
    _input: CommsSimulateComplianceGateInput,
    user: UserInfo,
    context?: RemoteOpServerContext,
  ): Promise<boolean> {
    assertCommsAdmin(user, context?.provider);
    return true;
  }

  protected override async InternalExecute(
    input: CommsSimulateComplianceGateInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<CommsSimulateComplianceGateOutput> {
    await CommunicationEngine.Instance.Config(false, user, provider);

    const rv = RunView.FromMetadataProvider(provider);
    // Only the rows this simulation names are read as entities: the sender, the preference and the
    // principal by ID. The sender chain comes from (ID, ParentSenderID) pairs. The compliance tables
    // are small reference data and are read whole, which the resolver needs.
    const fixedViews: RunViewParams[] = [
      { EntityName: 'MJ: Communication Senders', ExtraFilter: `ID='${EscapeSQLString(input.SenderID)}'`, MaxRows: 1, ResultType: 'entity_object' },
      { EntityName: 'MJ: Communication Senders', Fields: ['ID', 'ParentSenderID'], ResultType: 'simple' },
      { EntityName: 'MJ: Jurisdictions', ResultType: 'entity_object' },
      { EntityName: 'MJ: Jurisdiction Members', ResultType: 'entity_object' },
      { EntityName: 'MJ: Communication Compliance Rule Types', ResultType: 'entity_object' },
      { EntityName: 'MJ: Communication Compliance Regimes', ResultType: 'entity_object' },
      { EntityName: 'MJ: Communication Compliance Regime Jurisdictions', ResultType: 'entity_object' },
      { EntityName: 'MJ: Communication Compliance Regime Rules', ResultType: 'entity_object' },
    ];
    const optionalViews: RunViewParams[] = [
      ...(input.PreferenceID
        ? [{ EntityName: 'MJ: Communication Preferences', ExtraFilter: `ID='${EscapeSQLString(input.PreferenceID)}'`, MaxRows: 1, ResultType: 'entity_object' as const }]
        : []),
      ...(input.PrincipalID
        ? [{ EntityName: 'MJ: Communication Principals', ExtraFilter: `ID='${EscapeSQLString(input.PrincipalID)}'`, MaxRows: 1, ResultType: 'entity_object' as const }]
        : []),
    ];
    const results = await rv.RunViews([...fixedViews, ...optionalViews], user);
    const failedMeta = results.find((r) => !r.Success);
    if (failedMeta) {
      return { Success: false, ErrorMessage: failedMeta.ErrorMessage || 'Failed loading compliance simulation metadata' };
    }
    const [sendersRes, senderLinksRes, jurRes, jmRes, rtRes, regRes, rjRes, rrRes] = results;
    let next = fixedViews.length;
    const prefsRes = input.PreferenceID ? results[next++] : undefined;
    const principalsRes = input.PrincipalID ? results[next++] : undefined;

    const sender = (sendersRes.Results as MJCommunicationSenderEntity[]).find((s) => UUIDsEqual(s.ID, input.SenderID));
    if (!sender) {
      return { Success: false, ErrorMessage: `Sender '${input.SenderID}' not found` };
    }

    const ancestors = resolveSenderAncestors(sender, senderLinksRes.Results as Array<{ ID: string; ParentSenderID: string | null }>);
    if (typeof ancestors === 'string') {
      return { Success: false, ErrorMessage: ancestors };
    }
    const senderAncestors = ancestors;

    const preference = prefsRes
      ? (prefsRes.Results as MJCommunicationPreferenceEntity[]).find((p) => UUIDsEqual(p.ID, input.PreferenceID))
      : undefined;

    const principal = principalsRes
      ? (principalsRes.Results as MJCommunicationPrincipalEntity[]).find((p) => UUIDsEqual(p.ID, input.PrincipalID))
      : undefined;

    const jurisdictions = jurRes.Results as MJJurisdictionEntity[];
    const recipientJurisdictionCode = input.RecipientJurisdictionID
      ? jurisdictions.find((j) => UUIDsEqual(j.ID, input.RecipientJurisdictionID))?.Code ?? null
      : null;

    let suppressions: MJCommunicationSuppressionEntity[] = [];
    let principalPref: MJCommunicationPrincipalPreferenceEntity | undefined;
    if (principal && input.RecordID?.trim()) {
      const safeEntityId = EscapeSQLString(principal.EntityID);
      const safeRecordId = EscapeSQLString(input.RecordID.trim());
      const [suppRes, ppRes] = await rv.RunViews([
        {
          EntityName: 'MJ: Communication Suppressions',
          ExtraFilter: `EntityID='${safeEntityId}' AND RecordID='${safeRecordId}' AND Status='Active'`,
          MaxRows: SIMULATION_MAX_SUPPRESSIONS,
          ResultType: 'entity_object',
        },
        ...(preference
          ? [{
              EntityName: 'MJ: Communication Principal Preferences',
              ExtraFilter: `EntityID='${safeEntityId}' AND RecordID='${safeRecordId}' AND CommunicationPreferenceID='${EscapeSQLString(preference.ID)}'`,
              MaxRows: 1,
              ResultType: 'entity_object' as const,
            }]
          : []),
      ], user);
      if (!suppRes.Success) {
        return { Success: false, ErrorMessage: suppRes.ErrorMessage || 'Failed loading recipient suppressions' };
      }
      suppressions = suppRes.Results as MJCommunicationSuppressionEntity[];
      if (ppRes && !ppRes.Success) {
        return { Success: false, ErrorMessage: ppRes.ErrorMessage || 'Failed loading recipient principal preferences' };
      }
      if (ppRes && ppRes.Results.length > 0) {
        principalPref = ppRes.Results[0] as MJCommunicationPrincipalPreferenceEntity;
      }
    }

    const emailChannel = CommunicationEngine.Instance.BaseMessageTypes.find(
      (b) => b.Type.toLowerCase() === 'email',
    );
    const channelId = emailChannel?.ID ?? sender.CommunicationProviderID;

    const resolver = new JurisdictionResolver({
      Jurisdictions: jurisdictions,
      JurisdictionMembers: jmRes.Results as MJJurisdictionMemberEntity[],
      ComplianceRuleTypes: rtRes.Results as MJCommunicationComplianceRuleTypeEntity[],
      ComplianceRegimes: regRes.Results as MJCommunicationComplianceRegimeEntity[],
      ComplianceRegimeJurisdictions: rjRes.Results as MJCommunicationComplianceRegimeJurisdictionEntity[],
      ComplianceRegimeRules: rrRes.Results as MJCommunicationComplianceRegimeRuleEntity[],
    });

    const gate = new ComplianceGate(resolver);
    const messageClass: MessageClass =
      input.MessageClass === 'Operational' || input.MessageClass === 'Transactional'
        ? input.MessageClass
        : 'Marketing';

    const mockEndpoint = {
      ID: '00000000-0000-0000-0000-000000000000',
      BaseMessageTypeID: channelId,
      NormalizedValue: 'simulator@example.com',
      Status: 'Active',
    } as MJCommunicationEndpointEntity;

    const gateResult = gate.Evaluate(
      {
        Sender: sender,
        SenderAncestors: senderAncestors,
        Principal: principal && input.RecordID?.trim()
          ? { EntityID: principal.EntityID, RecordID: input.RecordID.trim() }
          : undefined,
        Endpoint: mockEndpoint,
        Preference: preference,
        PrincipalPreference: principalPref,
        MessageClass: messageClass,
        ChannelID: channelId,
        Now: new Date(),
      },
      {
        Suppressions: suppressions,
        RecipientJurisdiction: recipientJurisdictionCode,
      },
    );

    return {
      Success: true,
      Decision: gateResult.Decision,
      Reason: gateResult.Reason,
      Detail: gateResult.Detail,
      ResultJSON: JSON.stringify(gateResult, null, 2),
    };
  }
}

/** Server implementation of `Communications.CreateSendingDomain`. */
@RegisterClass(BaseRemotableOperation, COMMS_CREATE_SENDING_DOMAIN_KEY)
export class CommsCreateSendingDomainServerOperation extends CommunicationsCreateSendingDomainOperation {
  protected override async Authorize(
    _input: CommsSendingDomainInput,
    user: UserInfo,
    context?: RemoteOpServerContext,
  ): Promise<boolean> {
    assertCommsAdmin(user, context?.provider);
    return true;
  }

  protected override async InternalExecute(
    input: CommsSendingDomainInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<CommsSendingDomainAuthOutput> {
    await CommunicationEngine.Instance.Config(false, user, provider);

    let domain: MJCommunicationSendingDomainEntity | undefined;
    try {
      domain = await loadSendingDomain(provider, input.DomainID, user);
    } catch (err) {
      return { Success: false, ErrorMessage: err instanceof Error ? err.message : String(err) };
    }
    if (!domain) {
      return { Success: false, ErrorMessage: `Sending domain '${input.DomainID}' not found` };
    }

    const providerEntity = CommunicationEngine.Instance.Providers.find((p) =>
      UUIDsEqual(p.ID, domain.CommunicationProviderID),
    );
    if (!providerEntity) {
      return { Success: false, ErrorMessage: 'Communication provider not found for sending domain' };
    }

    const commProvider = CommunicationEngine.Instance.GetProvider(providerEntity.Name);
    const credentials = await resolveDomainCredentials(domain, user);
    const result = await commProvider.CreateDomainAuthentication(
      {
        Domain: domain.Domain,
        Subdomain: input.Subdomain?.trim() || undefined,
        AutomaticSecurity: input.AutomaticSecurity,
        CustomDkimSelector: input.CustomDkimSelector?.trim() || undefined,
        CustomSpf: input.CustomSpf,
        Default: input.Default,
      },
      credentials,
    );
    if (!result.Success) {
      return {
        Success: false,
        Status: domain.Status,
        ProviderDomainID: domain.ProviderDomainID ?? undefined,
        DNSRecordsJSON: domain.DNSRecords ?? '[]',
        ErrorMessage: result.ErrorMessage ?? 'Provider failed to create domain authentication',
      };
    }

    const existingCustomDmarc = parseStoredDnsRecords(domain.DNSRecords).filter(
      (r) => r.Purpose === 'DMARC' && !result.DNSRecords.some((n) => n.Purpose === 'DMARC'),
    );
    domain.ProviderDomainID = result.ProviderDomainID ?? domain.ProviderDomainID;
    domain.DNSRecords = JSON.stringify([...result.DNSRecords, ...existingCustomDmarc]);
    domain.Status = 'Pending';
    if (!(await domain.Save())) {
      return {
        Success: false,
        ErrorMessage: domain.LatestResult?.CompleteMessage || 'Failed to save sending domain records',
      };
    }

    return {
      Success: true,
      Status: domain.Status,
      ProviderDomainID: domain.ProviderDomainID ?? undefined,
      DNSRecordsJSON: domain.DNSRecords ?? '[]',
    };
  }
}

/** Server implementation of `Communications.VerifySendingDomain`. */
@RegisterClass(BaseRemotableOperation, COMMS_VERIFY_SENDING_DOMAIN_KEY)
export class CommsVerifySendingDomainServerOperation extends CommunicationsVerifySendingDomainOperation {
  protected override async Authorize(
    _input: CommsSendingDomainInput,
    user: UserInfo,
    context?: RemoteOpServerContext,
  ): Promise<boolean> {
    assertCommsAdmin(user, context?.provider);
    return true;
  }

  protected override async InternalExecute(
    input: CommsSendingDomainInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<CommsSendingDomainAuthOutput> {
    await CommunicationEngine.Instance.Config(false, user, provider);

    let domain: MJCommunicationSendingDomainEntity | undefined;
    try {
      domain = await loadSendingDomain(provider, input.DomainID, user);
    } catch (err) {
      return { Success: false, ErrorMessage: err instanceof Error ? err.message : String(err) };
    }
    if (!domain) {
      return { Success: false, ErrorMessage: `Sending domain '${input.DomainID}' not found` };
    }

    if (!domain.ProviderDomainID) {
      const storedRecords = parseStoredDnsRecords(domain.DNSRecords);
      if (storedRecords.length === 0) {
        return {
          Success: false,
          Status: domain.Status,
          ErrorMessage: 'Domain authentication has not been created with the provider yet. Run Generate SPF/DKIM or add DNS records first.',
        };
      }

      const checked = await VerifyDnsRecordsLive(storedRecords, dns, domain.Domain);
      const allValid = checked.length > 0 && checked.every((r) => r.Validated);
      const now = new Date();
      domain.LastVerifiedAt = now;
      domain.DNSRecords = JSON.stringify(checked);
      domain.Status = allValid ? 'Verified' : 'Pending';
      if (allValid) {
        domain.VerifiedAt = domain.VerifiedAt ?? now;
      }
      if (!(await domain.Save())) {
        return {
          Success: false,
          ErrorMessage: domain.LatestResult?.CompleteMessage || 'Failed to save verification result',
        };
      }
      return {
        Success: true,
        Verified: allValid,
        Status: domain.Status,
        ProviderDomainID: domain.ProviderDomainID ?? undefined,
        DNSRecordsJSON: domain.DNSRecords ?? '[]',
      };
    }

    const providerEntity = CommunicationEngine.Instance.Providers.find((p) =>
      UUIDsEqual(p.ID, domain.CommunicationProviderID),
    );
    if (!providerEntity) {
      return { Success: false, ErrorMessage: 'Communication provider not found for sending domain' };
    }

    const commProvider = CommunicationEngine.Instance.GetProvider(providerEntity.Name);
    const credentials = await resolveDomainCredentials(domain, user);
    const result = await commProvider.VerifyDomainAuthentication(
      {
        ProviderDomainID: domain.ProviderDomainID,
        Domain: domain.Domain,
      },
      credentials,
    );

    const now = new Date();
    domain.LastVerifiedAt = now;
    if (result.DNSRecords && result.DNSRecords.length > 0) {
      domain.DNSRecords = JSON.stringify(MergeDnsValidationRecords(domain.DNSRecords, result.DNSRecords));
    }
    if (result.Verified) {
      domain.Status = 'Verified';
      domain.VerifiedAt = domain.VerifiedAt ?? now;
    } else if (!result.Success) {
      domain.Status = 'Failed';
    } else {
      domain.Status = 'Pending';
    }

    if (!(await domain.Save())) {
      return {
        Success: false,
        ErrorMessage: domain.LatestResult?.CompleteMessage || 'Failed to save verification result',
      };
    }

    return {
      Success: result.Success,
      Verified: result.Verified,
      Status: domain.Status,
      ProviderDomainID: domain.ProviderDomainID ?? undefined,
      DNSRecordsJSON: domain.DNSRecords ?? '[]',
      ErrorMessage: result.ErrorMessage,
    };
  }
}

/** Server implementation of `Communications.DeleteSendingDomain`. */
@RegisterClass(BaseRemotableOperation, COMMS_DELETE_SENDING_DOMAIN_KEY)
export class CommsDeleteSendingDomainServerOperation extends CommunicationsDeleteSendingDomainOperation {
  protected override async Authorize(
    _input: CommsSendingDomainInput,
    user: UserInfo,
    context?: RemoteOpServerContext,
  ): Promise<boolean> {
    assertCommsAdmin(user, context?.provider);
    return true;
  }

  protected override async InternalExecute(
    input: CommsSendingDomainInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<CommsAdminMutationOutput> {
    await CommunicationEngine.Instance.Config(false, user, provider);

    let domain: MJCommunicationSendingDomainEntity | undefined;
    try {
      domain = await loadSendingDomain(provider, input.DomainID, user);
    } catch (err) {
      return { Success: false, ErrorMessage: err instanceof Error ? err.message : String(err) };
    }
    if (!domain) {
      return { Success: false, ErrorMessage: `Sending domain '${input.DomainID}' not found` };
    }

    if (domain.ProviderDomainID) {
      const providerEntity = CommunicationEngine.Instance.Providers.find((p) =>
        UUIDsEqual(p.ID, domain.CommunicationProviderID),
      );
      if (providerEntity) {
        const commProvider = CommunicationEngine.Instance.GetProvider(providerEntity.Name);
        const credentials = await resolveDomainCredentials(domain, user);
        const delRes = await commProvider.DeleteDomainAuthentication(
          { ProviderDomainID: domain.ProviderDomainID },
          credentials,
        );
        if (!delRes.Success) {
          return { Success: false, ErrorMessage: delRes.ErrorMessage ?? 'Provider failed to delete domain' };
        }
      }
    }

    domain.Status = 'Revoked';
    if (!(await domain.Save())) {
      return {
        Success: false,
        ErrorMessage: domain.LatestResult?.CompleteMessage || 'Failed to update sending domain status',
      };
    }
    return { Success: true };
  }
}

/** Server implementation of `Communications.RevokeSuppression`. */
@RegisterClass(BaseRemotableOperation, COMMS_REVOKE_SUPPRESSION_KEY)
export class CommsRevokeSuppressionServerOperation extends CommunicationsRevokeSuppressionOperation {
  protected override async Authorize(
    _input: CommsRevokeSuppressionInput,
    user: UserInfo,
    context?: RemoteOpServerContext,
  ): Promise<boolean> {
    assertCommsAdmin(user, context?.provider);
    return true;
  }

  protected override async InternalExecute(
    input: CommsRevokeSuppressionInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<CommsAdminMutationOutput> {
    await CommunicationEngine.Instance.Config(false, user, provider);

    const supp = await provider.GetEntityObject<MJCommunicationSuppressionEntity>(
      'MJ: Communication Suppressions',
      user,
    );
    if (!(await supp.Load(input.SuppressionID))) {
      return { Success: false, ErrorMessage: `Suppression '${input.SuppressionID}' not found` };
    }

    const prevStatus = supp.Status;
    try {
      // The revocation and its consent-audit row commit together, or neither does.
      await RunInEntityTransaction(asTransactionalProvider(provider), async () => {
        supp.Status = 'Revoked';
        supp.RevokedAt = new Date();
        if (!(await supp.Save())) {
          throw new AdminWriteFailedError(supp.LatestResult?.CompleteMessage || 'Failed to revoke suppression');
        }
        await saveSuppressionAudit(provider, user, supp.ID, 'Revoked', { Status: prevStatus }, { Status: 'Revoked' });
      });
    } catch (ex) {
      if (ex instanceof AdminWriteFailedError) {
        return { Success: false, ErrorMessage: ex.message };
      }
      throw ex;
    }

    const warning = await clearDownstreamSuppression(provider, supp, user);
    await restoreEndpointIfNoActiveSuppressions(provider, supp.CommunicationEndpointID, user);
    return { Success: true, WarningMessage: warning };
  }
}

/** Server implementation of `Communications.BlockEndpoint`. */
@RegisterClass(BaseRemotableOperation, COMMS_BLOCK_ENDPOINT_KEY)
export class CommsBlockEndpointServerOperation extends CommunicationsBlockEndpointOperation {
  protected override async Authorize(
    _input: CommsBlockEndpointInput,
    user: UserInfo,
    context?: RemoteOpServerContext,
  ): Promise<boolean> {
    assertCommsAdmin(user, context?.provider);
    return true;
  }

  protected override async InternalExecute(
    input: CommsBlockEndpointInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<CommsBlockEndpointOutput> {
    const endpoint = await provider.GetEntityObject<MJCommunicationEndpointEntity>(
      'MJ: Communication Endpoints',
      user,
    );
    if (!(await endpoint.Load(input.EndpointID))) {
      return { Success: false, ErrorMessage: `Endpoint '${input.EndpointID}' not found` };
    }

    try {
      // The re-check, the suppression and its audit row run in one transaction, so no block
      // exists without its audit row. Two concurrent blocks of one address cannot both be saved:
      // UX_CommunicationSuppression_ActiveAdminBlock allows one active Admin Block per endpoint.
      const suppressionID = await RunInEntityTransaction(asTransactionalProvider(provider), () => createAdminBlock(provider, user, endpoint));
      return { Success: true, SuppressionID: suppressionID };
    } catch (ex) {
      if (!(ex instanceof AdminWriteFailedError)) throw ex;
      // The transaction rolled back. If a concurrent request blocked the address first, the
      // address is blocked, which is what was asked: report that block.
      const winner = await findActiveAdminBlock(provider, user, endpoint.ID);
      if (winner.Success && winner.SuppressionID) {
        return { Success: true, SuppressionID: winner.SuppressionID };
      }
      return { Success: false, ErrorMessage: ex.message };
    }
  }
}

/**
 * The request's provider as one that can open entity transactions, when it is one. The transaction
 * members live on `IEntityDataProvider`, not `IMetadataProvider`; every server database provider
 * implements both. Without them `RunInEntityTransaction` runs the work unguarded.
 */
function asTransactionalProvider(
  provider: IMetadataProvider,
): Pick<IEntityDataProvider, 'SupportsEntityTransactions' | 'BeginEntityTransaction'> | undefined {
  return isTransactionalProvider(provider) ? provider : undefined;
}

function isTransactionalProvider(
  provider: object,
): provider is Pick<IEntityDataProvider, 'SupportsEntityTransactions' | 'BeginEntityTransaction'> {
  return 'BeginEntityTransaction' in provider && typeof provider.BeginEntityTransaction === 'function';
}

/** Reads the endpoint's active Admin Block, if it has one. */
async function findActiveAdminBlock(
  provider: IMetadataProvider,
  user: UserInfo,
  endpointID: string,
): Promise<{ Success: boolean; SuppressionID?: string; ErrorMessage?: string }> {
  const rv = RunView.FromMetadataProvider(provider);
  const res = await rv.RunView<{ ID: string }>(
    {
      EntityName: 'MJ: Communication Suppressions',
      ExtraFilter: `CommunicationEndpointID='${EscapeSQLString(endpointID)}' AND Reason='Admin Block' AND Status='Active'`,
      Fields: ['ID'],
      MaxRows: 1,
      ResultType: 'simple',
      BypassCache: true,
    },
    user,
  );
  if (!res.Success) {
    return { Success: false, ErrorMessage: res.ErrorMessage || 'Failed checking existing Admin Block suppressions' };
  }
  return { Success: true, SuppressionID: res.Results[0]?.ID };
}

/** Returns the endpoint's existing active Admin Block, or creates and audits one. */
async function createAdminBlock(
  provider: IMetadataProvider,
  user: UserInfo,
  endpoint: MJCommunicationEndpointEntity,
): Promise<string> {
  const existing = await findActiveAdminBlock(provider, user, endpoint.ID);
  if (!existing.Success) {
    throw new AdminWriteFailedError(existing.ErrorMessage ?? 'Failed checking existing Admin Block suppressions');
  }
  if (existing.SuppressionID) {
    return existing.SuppressionID;
  }

  const supp = await provider.GetEntityObject<MJCommunicationSuppressionEntity>('MJ: Communication Suppressions', user);
  supp.CommunicationEndpointID = endpoint.ID;
  supp.BaseMessageTypeID = endpoint.BaseMessageTypeID;
  supp.Reason = 'Admin Block';
  supp.Source = 'Admin';
  supp.Status = 'Active';
  supp.EffectiveAt = new Date();
  if (!(await supp.Save())) {
    throw new AdminWriteFailedError(supp.LatestResult?.CompleteMessage || 'Failed to create Admin Block suppression');
  }
  await saveSuppressionAudit(provider, user, supp.ID, 'Created', null, { Reason: 'Admin Block', Status: 'Active' });
  return supp.ID;
}

/** Writes the consent-audit row for an admin change to a suppression; throws when it cannot. */
async function saveSuppressionAudit(
  provider: IMetadataProvider,
  user: UserInfo,
  suppressionID: string,
  action: MJCommunicationConsentAuditLogEntity['Action'],
  previous: object | null,
  next: object,
): Promise<void> {
  const audit = await provider.GetEntityObject<MJCommunicationConsentAuditLogEntity>('MJ: Communication Consent Audit Logs', user);
  audit.CommunicationSuppressionID = suppressionID;
  audit.Action = action;
  audit.PreviousValue = previous ? JSON.stringify(previous) : null;
  audit.NewValue = JSON.stringify(next);
  audit.Source = 'Admin';
  audit.ChangedByUserID = user.ID;
  if (!(await audit.Save())) {
    throw new AdminWriteFailedError(`Failed to save consent audit log: ${audit.LatestResult?.CompleteMessage ?? 'unknown error'}`);
  }
}

/** Server implementation of `Communications.EraseEndpointPII`. */
@RegisterClass(BaseRemotableOperation, COMMS_ERASE_ENDPOINT_PII_KEY)
export class CommsEraseEndpointPIIServerOperation extends CommunicationsEraseEndpointPIIOperation {

  protected override async Authorize(
    _input: CommsEraseEndpointPIIInput,
    user: UserInfo,
    context?: RemoteOpServerContext,
  ): Promise<boolean> {
    assertCommsAdmin(user, context?.provider);
    return true;
  }

  protected override async InternalExecute(
    input: CommsEraseEndpointPIIInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<CommsEraseEndpointPIIOutput> {
    const endpointId = input.EndpointID?.trim();
    if (!endpointId) {
      return { Success: false, ErrorMessage: 'EndpointID is required' };
    }

    await CommunicationEngine.Instance.Config(false, user, provider);

    const endpoint = await provider.GetEntityObject<MJCommunicationEndpointEntity>(
      'MJ: Communication Endpoints',
      user,
    );
    if (!(await endpoint.Load(endpointId))) {
      return {
        Success: true,
        Found: false,
        DryRun: Boolean(input.DryRun),
        ScrubbedLogs: 0,
        ScrubbedActivities: 0,
        ScrubbedAuditLogs: 0,
      };
    }

    if (input.DryRun) {
      return this.previewErasureImpact(endpoint.ID, provider, user);
    }

    try {
      const worker = new CommsActivityWorker();
      const result = await worker.EraseEndpointPII(endpoint.ID, endpoint.BaseMessageTypeID, user);
      return {
        Success: true,
        Found: result.Found,
        DryRun: false,
        CommunicationEndpointID: result.CommunicationEndpointID,
        ScrubbedLogs: result.ScrubbedLogs,
        ScrubbedActivities: result.ScrubbedActivities,
        ScrubbedAuditLogs: result.ScrubbedAuditLogs,
      };
    } catch (ex) {
      const message = ex instanceof Error ? ex.message : String(ex);
      LogError(`[CommsAdminOperations] EraseEndpointPII failed for endpoint ${endpoint.ID}: ${message}`);
      return { Success: false, ErrorMessage: message };
    }
  }

  private async previewErasureImpact(
    endpointId: string,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<CommsEraseEndpointPIIOutput> {
    const safeId = EscapeSQLString(endpointId);
    const rv = RunView.FromMetadataProvider(provider);
    const [logsRes, actsRes] = await rv.RunViews(
      [
        {
          EntityName: 'MJ: Communication Logs',
          ExtraFilter: `CommunicationEndpointID='${safeId}'`,
          Fields: ['ID', 'RecipientAddress', 'CorrelationData', 'DeferredPayload'],
          ResultType: 'simple',
        },
        {
          EntityName: 'MJ: Communication Activities',
          ExtraFilter: `CommunicationEndpointID='${safeId}'`,
          Fields: ['ID', 'IPAddress', 'UserAgent', 'RawPayload', 'CorrelationData'],
          ResultType: 'simple',
        },
      ],
      user,
    );

    if (!logsRes.Success) {
      return { Success: false, ErrorMessage: logsRes.ErrorMessage || 'Failed counting communication logs for erasure preview' };
    }
    if (!actsRes.Success) {
      return { Success: false, ErrorMessage: actsRes.ErrorMessage || 'Failed counting communication activities for erasure preview' };
    }

    const logRows = logsRes.Results as Array<{
      RecipientAddress: string | null;
      CorrelationData: string | null;
      DeferredPayload: string | null;
    }>;
    const actRows = actsRes.Results as Array<{
      IPAddress: string | null;
      UserAgent: string | null;
      RawPayload: string | null;
      CorrelationData: string | null;
    }>;

    const scrubbedLogs = logRows.filter(
      (r) => r.RecipientAddress != null || r.CorrelationData != null || r.DeferredPayload != null,
    ).length;
    const scrubbedActivities = actRows.filter(
      (r) => r.IPAddress != null || r.UserAgent != null || r.RawPayload != null || r.CorrelationData != null,
    ).length;

    return {
      Success: true,
      Found: true,
      DryRun: true,
      CommunicationEndpointID: endpointId,
      ScrubbedLogs: scrubbedLogs,
      ScrubbedActivities: scrubbedActivities,
      ScrubbedAuditLogs: 0,
    };
  }
}

/** Server implementation of `Communications.SendTestMessage`. */
@RegisterClass(BaseRemotableOperation, COMMS_SEND_TEST_MESSAGE_KEY)
export class CommsSendTestMessageServerOperation extends CommunicationsSendTestMessageOperation {
  protected override async Authorize(
    _input: CommsSendTestMessageInput,
    user: UserInfo,
    context?: RemoteOpServerContext,
  ): Promise<boolean> {
    assertCommsAdmin(user, context?.provider);
    return true;
  }

  protected override async InternalExecute(
    input: CommsSendTestMessageInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<CommsSendTestMessageOutput> {
    const mode: CommsSendTestMessageInput['Mode'] =
      input.Mode === 'Preview' || input.Mode === 'DryRun' || input.Mode === 'Send'
        ? input.Mode
        : 'Preview';
    const toAddress = input.ToAddress?.trim() ?? '';
    if (!toAddress) {
      return { Success: false, Mode: mode, ErrorMessage: 'ToAddress is required' };
    }
    if (
      containsHeaderNewline(toAddress) ||
      containsHeaderNewline(input.FromAddress) ||
      containsHeaderNewline(input.FromName) ||
      containsHeaderNewline(input.Subject)
    ) {
      return {
        Success: false,
        Mode: mode,
        ErrorMessage: 'Header fields (ToAddress, FromAddress, FromName, Subject) must not contain newline characters',
      };
    }

    const parsedTemplateData = this.parseTemplateData(input.TemplateDataJSON);
    if (parsedTemplateData.Success === false) {
      return { Success: false, Mode: mode, ErrorMessage: parsedTemplateData.ErrorMessage };
    }

    await CommunicationEngine.Instance.Config(false, user, provider);

    let sender: MJCommunicationSenderEntity | undefined;
    if (input.SenderID?.trim()) {
      const senderEntity = await provider.GetEntityObject<MJCommunicationSenderEntity>(
        'MJ: Communication Senders',
        user,
      );
      if (!(await senderEntity.Load(input.SenderID.trim()))) {
        return { Success: false, Mode: mode, ErrorMessage: `Sender '${input.SenderID}' not found` };
      }
      sender = senderEntity;
    }

    const providerId = input.ProviderID?.trim() || sender?.CommunicationProviderID || '';
    const providerEntity = providerId
      ? CommunicationEngine.Instance.Providers.find((p) => UUIDsEqual(p.ID, providerId))
      : CommunicationEngine.Instance.Providers.find(
          (p) =>
            p.Status === 'Active' &&
            p.SupportsSending &&
            p.MessageTypes.some((mt) => (!mt.Status || mt.Status === 'Active') && mt.Name.trim().toLowerCase() === 'email'),
        ) ??
        CommunicationEngine.Instance.Providers.find(
          (p) =>
            p.Status === 'Active' &&
            p.SupportsSending &&
            p.MessageTypes.some((mt) => !mt.Status || mt.Status === 'Active'),
        ) ??
        CommunicationEngine.Instance.Providers.find((p) => p.Status === 'Active' && p.SupportsSending);
    if (!providerEntity) {
      return {
        Success: false,
        Mode: mode,
        ErrorMessage: providerId
          ? `Communication provider '${providerId}' not found`
          : 'No active sending-capable communication provider found',
      };
    }

    const providerMessageType = this.resolveProviderMessageType(
      providerEntity.MessageTypes,
      input.ProviderMessageTypeID,
    );
    if (!providerMessageType) {
      return {
        Success: false,
        Mode: mode,
        ProviderName: providerEntity.Name,
        ErrorMessage: `No active message type found for provider '${providerEntity.Name}'`,
      };
    }

    const fromAddress = input.FromAddress?.trim() || sender?.FromEmail?.trim() || user.Email?.trim() || '';
    const fromName = input.FromName?.trim() || sender?.FromName?.trim() || user.Name?.trim() || undefined;
    if (!fromAddress) {
      return {
        Success: false,
        Mode: mode,
        ProviderName: providerEntity.Name,
        MessageTypeName: providerMessageType.Name,
        ErrorMessage: 'FromAddress is required (or select a Sender with a configured FromEmail)',
      };
    }

    const credentialId = input.CredentialID?.trim() || sender?.CredentialID || providerEntity.DefaultCredentialID || null;
    let credentials: ProviderCredentialsBase | undefined;
    if (credentialId) {
      try {
        credentials = await resolveCredentialById(credentialId, user, 'CommsAdmin');
      } catch (err) {
        return {
          Success: false,
          Mode: mode,
          ProviderName: providerEntity.Name,
          MessageTypeName: providerMessageType.Name,
          FromAddress: fromAddress,
          ToAddress: toAddress,
          ErrorMessage: err instanceof Error ? err.message : String(err),
        };
      }
    }

    const msg = new Message();
    msg.To = toAddress;
    msg.From = fromAddress;
    msg.FromName = fromName;
    msg.MessageType = providerMessageType;
    msg.MessageClass =
      input.MessageClass === 'Marketing' || input.MessageClass === 'Operational' || input.MessageClass === 'Transactional'
        ? input.MessageClass
        : 'Transactional';
    msg.CheckComplianceGate = Boolean(input.CheckComplianceGate);
    msg.DryRun = mode === 'DryRun';
    msg.ContextData = {
      ...parsedTemplateData.Data,
      ...(sender ? { SenderID: sender.ID, CommunicationSenderID: sender.ID } : {}),
    };
    msg.CorrelationData = {
      TestSend: true,
      Mode: mode,
      RequestedByUserID: user.ID,
    };

    if (input.TemplateID?.trim()) {
      await TemplateEngineServer.Instance.Config(false, user);
      const tpl = TemplateEngineServer.Instance.Templates.find((t) => UUIDsEqual(t.ID, input.TemplateID));
      if (!tpl) {
        return {
          Success: false,
          Mode: mode,
          ProviderName: providerEntity.Name,
          MessageTypeName: providerMessageType.Name,
          FromAddress: fromAddress,
          ToAddress: toAddress,
          ErrorMessage: `Template '${input.TemplateID}' not found`,
        };
      }
      const hasText = Boolean(tpl.GetHighestPriorityContent('Text'));
      const hasHtml = Boolean(tpl.GetHighestPriorityContent('HTML'));
      if (hasText) {
        msg.BodyTemplate = tpl;
      } else if (hasHtml) {
        msg.HTMLBodyTemplate = tpl;
        msg.Body = input.Body ?? '';
      } else {
        return {
          Success: false,
          Mode: mode,
          ProviderName: providerEntity.Name,
          MessageTypeName: providerMessageType.Name,
          FromAddress: fromAddress,
          ToAddress: toAddress,
          ErrorMessage: `Template '${tpl.Name}' has no Text or HTML content`,
        };
      }
      msg.Subject = input.Subject?.trim() || tpl.Name;
    } else {
      const subject = input.Subject?.trim() ?? '';
      const body = input.Body ?? '';
      const htmlBody = input.HTMLBody ?? '';
      if (!subject && !body.trim() && !htmlBody.trim()) {
        return {
          Success: false,
          Mode: mode,
          ProviderName: providerEntity.Name,
          MessageTypeName: providerMessageType.Name,
          FromAddress: fromAddress,
          ToAddress: toAddress,
          ErrorMessage: 'Provide a TemplateID or at least a Subject, Body, or HTMLBody',
        };
      }
      msg.Subject = subject;
      msg.Body = body;
      msg.HTMLBody = htmlBody;
    }

    try {
      const sendResult = await CommunicationEngine.Instance.SendSingleMessage(
        providerEntity.Name,
        providerMessageType.Name,
        msg,
        undefined,
        mode === 'Preview',
        credentials,
        user,
      );
      const complianceBlocked = sendResult.ComplianceBlocked === true;

      return {
        Success: sendResult.Success,
        Mode: mode,
        DryRun: mode === 'DryRun' ? true : sendResult.DryRun,
        ProviderName: providerEntity.Name,
        MessageTypeName: providerMessageType.Name,
        FromAddress: fromAddress,
        ToAddress: toAddress,
        RenderedSubject: sendResult.Message?.ProcessedSubject ?? msg.Subject,
        RenderedBody: sendResult.Message?.ProcessedBody ?? msg.Body,
        RenderedHTMLBody: sendResult.Message?.ProcessedHTMLBody ?? msg.HTMLBody,
        ProviderMessageID: sendResult.ProviderMessageID,
        CommunicationLogID: sendResult.CommunicationLogID,
        ComplianceBlocked: complianceBlocked || undefined,
        ComplianceReason: complianceBlocked ? sendResult.Error : undefined,
        ErrorMessage: sendResult.Success ? undefined : sendResult.Error || 'Failed to send test message',
      };
    } catch (ex) {
      const errorMessage = ex instanceof Error ? ex.message : String(ex);
      LogError(`[CommsAdminOperations] SendTestMessage failed: ${errorMessage}`);
      return {
        Success: false,
        Mode: mode,
        DryRun: mode === 'DryRun' ? true : undefined,
        ProviderName: providerEntity.Name,
        MessageTypeName: providerMessageType.Name,
        FromAddress: fromAddress,
        ToAddress: toAddress,
        ErrorMessage: errorMessage,
      };
    }
  }

  private parseTemplateData(
    raw: string | undefined,
  ): { Success: true; Data: Record<string, unknown> } | { Success: false; ErrorMessage: string } {
    if (!raw?.trim()) {
      return { Success: true, Data: {} };
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { Success: false, ErrorMessage: 'TemplateDataJSON must be a JSON object (e.g. {"FirstName":"Ada"})' };
      }
      return { Success: true, Data: parsed as Record<string, unknown> };
    } catch (ex) {
      return {
        Success: false,
        ErrorMessage: `Invalid TemplateDataJSON: ${ex instanceof Error ? ex.message : String(ex)}`,
      };
    }
  }

  private resolveProviderMessageType(
    messageTypes: MJCommunicationProviderMessageTypeEntity[],
    requestedId: string | undefined,
  ): MJCommunicationProviderMessageTypeEntity | undefined {
    if (requestedId?.trim()) {
      return messageTypes.find((mt) => UUIDsEqual(mt.ID, requestedId));
    }
    const active = messageTypes.filter((mt) => !mt.Status || mt.Status === 'Active');
    const pool = active.length > 0 ? active : messageTypes;
    return pool.find((mt) => mt.Name.trim().toLowerCase() === 'email') ?? pool[0];
  }
}

/** Server implementation of `Communications.InspectJurisdiction`. */
@RegisterClass(BaseRemotableOperation, COMMS_INSPECT_JURISDICTION_KEY)
export class CommsInspectJurisdictionServerOperation extends CommunicationsInspectJurisdictionOperation {
  protected override async Authorize(
    _input: CommsInspectJurisdictionInput,
    user: UserInfo,
    context?: RemoteOpServerContext,
  ): Promise<boolean> {
    assertCommsAdmin(user, context?.provider);
    return true;
  }

  protected override async InternalExecute(
    input: CommsInspectJurisdictionInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<CommsInspectJurisdictionOutput> {
    const query = input.JurisdictionID?.trim() ?? '';
    if (!query) {
      return { Success: false, ErrorMessage: 'JurisdictionID is required' };
    }

    const rv = RunView.FromMetadataProvider(provider);
    const results = await rv.RunViews(
      [
        { EntityName: 'MJ: Jurisdictions', ResultType: 'entity_object' },
        { EntityName: 'MJ: Jurisdiction Members', ResultType: 'entity_object' },
        { EntityName: 'MJ: Communication Compliance Regimes', ResultType: 'entity_object' },
        { EntityName: 'MJ: Communication Compliance Regime Jurisdictions', ResultType: 'entity_object' },
        { EntityName: 'MJ: Communication Compliance Regime Rules', ResultType: 'entity_object' },
      ],
      user,
    );
    const failed = results.find((r) => !r.Success);
    if (failed) {
      return { Success: false, ErrorMessage: failed.ErrorMessage || 'Failed loading jurisdiction metadata' };
    }

    const jurisdictions = results[0].Results as MJJurisdictionEntity[];
    const members = results[1].Results as MJJurisdictionMemberEntity[];
    const regimes = results[2].Results as MJCommunicationComplianceRegimeEntity[];
    const regimeJurisdictions = results[3].Results as MJCommunicationComplianceRegimeJurisdictionEntity[];
    const regimeRules = results[4].Results as MJCommunicationComplianceRegimeRuleEntity[];

    const resolver = new JurisdictionResolver({
      Jurisdictions: jurisdictions,
      JurisdictionMembers: members,
      ComplianceRuleTypes: [],
      ComplianceRegimes: regimes,
      ComplianceRegimeJurisdictions: regimeJurisdictions,
      ComplianceRegimeRules: regimeRules,
    });

    const targetId = resolver.ResolveJurisdictionID(query);
    const jurisdictionsById = IndexByUUID(jurisdictions, (j) => j.ID);
    const target = targetId ? jurisdictionsById.Get(targetId) : undefined;
    if (!target) {
      return { Success: false, ErrorMessage: `Jurisdiction '${query}' not found` };
    }

    const expandedIds = resolver.ExpandJurisdiction(target.ID);
    const expandedCodes = resolver.GetJurisdictionCodes(expandedIds);
    const timezones = resolver.GetJurisdictionTimezones(target.ID);

    const mappingsByRegime = GroupByUUID(regimeJurisdictions, (rj) => rj.CommunicationComplianceRegimeID);
    const rulesByRegime = GroupByUUID(regimeRules, (rr) => rr.CommunicationComplianceRegimeID);
    const expandedRank = new UUIDMap<number>();
    expandedIds.forEach((id, idx) => expandedRank.Set(id, idx));

    const effectiveRegimes: CommsJurisdictionEffectiveRegime[] = [];
    for (const regime of regimes) {
      const mappings = mappingsByRegime.Get(regime.ID) ?? [];
      let bestMatchId: string | null = null;
      let bestRank = Number.POSITIVE_INFINITY;
      for (const mapping of mappings) {
        const rank = expandedRank.Get(mapping.JurisdictionID);
        if (rank !== undefined && rank < bestRank) {
          bestRank = rank;
          bestMatchId = mapping.JurisdictionID;
        }
      }
      if (!bestMatchId) continue;

      const matched = jurisdictionsById.Get(bestMatchId);
      const activeRuleCount = (rulesByRegime.Get(regime.ID) ?? []).filter((r) => r.Status === 'Active').length;
      effectiveRegimes.push({
        RegimeID: regime.ID,
        RegimeName: regime.Name,
        Status: regime.Status,
        AppliesBy: regime.AppliesBy,
        IsDirect: UUIDsEqual(bestMatchId, target.ID),
        MatchedJurisdictionID: bestMatchId,
        MatchedJurisdictionCode: matched?.Code ?? '',
        MatchedJurisdictionName: matched?.Name ?? bestMatchId,
        ActiveRuleCount: activeRuleCount,
      });
    }

    effectiveRegimes.sort((a, b) => {
      if (a.IsDirect !== b.IsDirect) return a.IsDirect ? -1 : 1;
      return a.RegimeName.localeCompare(b.RegimeName);
    });

    return {
      Success: true,
      JurisdictionID: target.ID,
      Code: target.Code,
      Name: target.Name,
      Type: target.Type,
      Status: target.Status,
      ExpandedJurisdictionIDs: expandedIds,
      ExpandedJurisdictionCodes: expandedCodes,
      Timezones: timezones,
      EffectiveRegimes: effectiveRegimes,
    };
  }
}

export function LoadCommsAdminOperations(): void {
  // Ensures bundler retains @RegisterClass side effects for all Communications Admin operations.
}

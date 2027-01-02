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
 *   - `Communications.GetLogAggregates`
 *   - `Communications.TransitionPrincipalPreference`
 */
import { promises as dns } from 'node:dns';
import {
  type AggregateExpression,
  AuthorizationEvaluator,
  BaseRemotableOperation,
  CompositeKey,
  type EntityInfo,
  type IEntityDataProvider,
  type IMetadataProvider,
  LogError,
  ProjectEntityValuesForUser,
  RemoteOperationError,
  type RemoteOpServerContext,
  RunInEntityTransaction,
  RunView,
  type RunViewParams,
  type RunViewResult,
  type UserInfo,
} from '@memberjunction/core';
import {
  type CommsAdminMutationOutput,
  type CommsBlockEndpointInput,
  type CommsBlockEndpointOutput,
  type CommsEraseEndpointPIIInput,
  type CommsEraseEndpointPIIOutput,
  type CommsGetLogAggregatesInput,
  type CommsGetLogAggregatesOutput,
  type CommsInspectJurisdictionInput,
  type CommsInspectJurisdictionOutput,
  type CommsJurisdictionEffectiveRegime,
  type CommsProviderLogAggregate,
  type CommsRevokeSuppressionInput,
  type CommsRunLogAggregate,
  type CommsSendingDomainAuthOutput,
  type CommsSendingDomainInput,
  type CommsSendTestMessageInput,
  type CommsSendTestMessageOutput,
  type CommsSimulateComplianceGateInput,
  type CommsSimulateComplianceGateOutput,
  type CommsTransitionPrincipalPreferenceInput,
  type CommsTransitionPrincipalPreferenceOutput,
  CommunicationsBlockEndpointOperation,
  CommunicationsCreateSendingDomainOperation,
  CommunicationsDeleteSendingDomainOperation,
  CommunicationsReinstateSendingDomainOperation,
  CommunicationsEraseEndpointPIIOperation,
  CommunicationsGetLogAggregatesOperation,
  CommunicationsInspectJurisdictionOperation,
  CommunicationsRevokeSuppressionOperation,
  CommunicationsSendTestMessageOperation,
  CommunicationsSimulateComplianceGateOperation,
  CommunicationsTransitionPrincipalPreferenceOperation,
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
import {
  BuildErasableActivityFilter,
  BuildErasableLogFilter,
  ResolveErasureLogUser,
  RunWithTrustedSendingDomainTransition,
  CommsActivityWorker,
  CommunicationEngine,
  ComplianceGate,
  EvaluatePrincipalEligibilityBatch,
  FormatPrincipalEligibilityErrorDetail,
  JurisdictionResolver,
  PrincipalRecordKey,
  type ComplianceMetadataSource,
} from '@memberjunction/communication-engine';
import {
  CommunicationEngineBase,
  Message,
  type BaseMessageResult,
  type MJCommunicationProviderEntityExtended,
  type DomainDNSRecord,
  type MessageClass,
  type ProviderCredentialsBase,
} from '@memberjunction/communication-types';
import { CredentialEngine } from '@memberjunction/credentials';
import { EscapeSQLString, GroupByUUID, IndexByUUID, IsValidUUID, RegisterClass, SafeJSONParse, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { IsOwner } from '@memberjunction/actions-base';
import { TemplateEngineServer } from '@memberjunction/templates';
import { BuildCommsPreviewUrls } from '../rest/CommsWebhookHandler.js';

/** Operation key for simulating the Communications compliance gate. */
export const COMMS_SIMULATE_GATE_KEY = 'Communications.SimulateComplianceGate';
/** Operation key for registering a sending domain with its provider. */
export const COMMS_CREATE_SENDING_DOMAIN_KEY = 'Communications.CreateSendingDomain';
/** Operation key for verifying DNS authentication on a sending domain. */
export const COMMS_VERIFY_SENDING_DOMAIN_KEY = 'Communications.VerifySendingDomain';
/** Operation key for deleting a sending domain from its provider and database. */
export const COMMS_DELETE_SENDING_DOMAIN_KEY = 'Communications.DeleteSendingDomain';
/** Operation key for bringing a revoked sending domain back to `Pending`. */
export const COMMS_REINSTATE_SENDING_DOMAIN_KEY = 'Communications.ReinstateSendingDomain';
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
/** Operation key for computing server-side count_only log, activity, provider, and run aggregations. */
export const COMMS_GET_LOG_AGGREGATES_KEY = 'Communications.GetLogAggregates';
/** Operation key for atomically transitioning a principal preference state and writing its audit log. */
export const COMMS_TRANSITION_PRINCIPAL_PREFERENCE_KEY = 'Communications.TransitionPrincipalPreference';

// The comms admin input/output types are defined in @memberjunction/core-entities; import them from there.

/** Deepest sender-parent chain the simulator walks; deeper chains are refused as a likely cycle. */
const SIMULATION_MAX_SENDER_DEPTH = 16;
/** Most of one recipient's active suppressions the simulator reads. */
const SIMULATION_MAX_SUPPRESSIONS = 500;
/** Maximum DNS records verified in a single live lookup call to prevent server worker stalls. */
const MAX_LIVE_DNS_RECORDS = 25;
/** Per-record live DNS lookup timeout in milliseconds to prevent hung resolvers from blocking workers. */
const LIVE_DNS_LOOKUP_TIMEOUT_MS = 5_000;
/** Default lookback window in hours for Communications log aggregates when WindowHours is omitted. */
const DEFAULT_LOG_AGGREGATE_WINDOW_HOURS = 24;
/** Maximum lookback window in hours (30 days) for Communications log aggregates to bound bucket counts. */
const MAX_LOG_AGGREGATE_WINDOW_HOURS = 720;
/** Maximum ProviderIDs accepted per log-aggregate request to bound batched count_only queries. */
const MAX_AGGREGATE_PROVIDER_IDS = 100;
/** Maximum RunIDs accepted per log-aggregate request to bound batched count_only queries. */
const MAX_AGGREGATE_RUN_IDS = 100;
/** Milliseconds per hour used for hourly trend bucket boundaries. */
const AGGREGATE_MS_PER_HOUR = 60 * 60 * 1000;
/** Milliseconds per day used for daily trend bucket boundaries. */
const AGGREGATE_MS_PER_DAY = 24 * AGGREGATE_MS_PER_HOUR;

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
  const parsed = SafeJSONParse<DomainDNSRecord[] | object>(existingJson);
  return Array.isArray(parsed) ? parsed.filter((r) => typeof r?.Host === 'string') : [];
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

/** What one live DNS lookup found: the value to store when it matched, or why it did not. */
type LiveDnsOutcome = { MatchedValue: string } | { LastError: string };

/** The stored record with its host and value trimmed and the outcome of its live lookup applied. */
function applyLiveDnsOutcome(rec: DomainDNSRecord, host: string, expected: string, outcome: LiveDnsOutcome): DomainDNSRecord {
  const base = { Type: rec.Type, Purpose: rec.Purpose, Host: host };
  return 'MatchedValue' in outcome
    ? { ...base, Value: outcome.MatchedValue, Validated: true }
    : { ...base, Value: expected, Validated: false, LastError: outcome.LastError };
}

/** Why a host must not be looked up (bad syntax, or outside the sending domain), if it must not. */
function liveDnsHostRefusal(host: string, allowedDomain: string | undefined): string | undefined {
  if (!isValidDnsHostname(host)) {
    return `Invalid DNS host name '${host}'`;
  }
  if (allowedDomain && !isHostWithinDomain(host, allowedDomain)) {
    return `DNS host '${host}' is outside sending domain '${allowedDomain}'`;
  }
  return undefined;
}

async function checkLiveCname(adapter: DnsLookupAdapter, host: string, expected: string): Promise<LiveDnsOutcome> {
  const cnames = await withDnsTimeout(adapter.resolveCname(host), LIVE_DNS_LOOKUP_TIMEOUT_MS);
  const expectedNorm = normalizeDnsName(expected);
  if (expectedNorm.length > 0 && cnames.some((c) => normalizeDnsName(c) === expectedNorm)) {
    return { MatchedValue: expected };
  }
  return {
    LastError: cnames.length > 0
      ? `CNAME resolves to '${cnames.join(', ')}' instead of '${expected}'`
      : `No CNAME record found for '${host}'`,
  };
}

async function checkLiveMx(adapter: DnsLookupAdapter, host: string, expected: string): Promise<LiveDnsOutcome> {
  const mxRecords = await withDnsTimeout(adapter.resolveMx(host), LIVE_DNS_LOOKUP_TIMEOUT_MS);
  const expectedExchange = normalizeMxExpectedExchange(expected);
  if (expectedExchange.length > 0 && mxRecords.some((m) => normalizeDnsName(m.exchange) === expectedExchange)) {
    return { MatchedValue: expected };
  }
  return {
    LastError: mxRecords.length > 0
      ? `MX resolves to '${mxRecords.map((m) => m.exchange).join(', ')}' instead of '${expected}'`
      : `No MX record found for '${host}'`,
  };
}

/** Whether one published TXT value satisfies the expected one. Any DMARC policy satisfies a DMARC record. */
function txtValueMatches(published: string, expectedLower: string, isDmarc: boolean): boolean {
  const lower = published.toLowerCase();
  if (isDmarc && !expectedLower) return lower.startsWith('v=dmarc1');
  if (lower === expectedLower) return true;
  return isDmarc && lower.startsWith('v=dmarc1') && expectedLower.startsWith('v=dmarc1');
}

async function checkLiveTxt(adapter: DnsLookupAdapter, rec: DomainDNSRecord, host: string, expected: string): Promise<LiveDnsOutcome> {
  const txtChunks = await withDnsTimeout(adapter.resolveTxt(host), LIVE_DNS_LOOKUP_TIMEOUT_MS);
  const flattened = txtChunks.map((chunks) => chunks.join('').trim());
  const expectedLower = expected.toLowerCase();
  const matchedValue = flattened.find((val) => txtValueMatches(val, expectedLower, rec.Purpose === 'DMARC'));
  if (matchedValue) {
    return { MatchedValue: expected || matchedValue };
  }
  return {
    LastError: flattened.length > 0
      ? `TXT record(s) found on '${host}' do not match expected value`
      : `No TXT record found for '${host}'`,
  };
}

/** Looks one stored record up in live DNS and returns it with the result applied. Never throws. */
async function verifyDnsRecordLive(
  rec: DomainDNSRecord,
  adapter: DnsLookupAdapter,
  allowedDomain: string | undefined,
): Promise<DomainDNSRecord> {
  const host = rec.Host?.trim();
  const expected = rec.Value?.trim() ?? '';
  if (!host) {
    return { ...rec, Validated: false, LastError: 'Missing DNS host name' };
  }
  const refusal = liveDnsHostRefusal(host, allowedDomain);
  if (refusal) {
    return applyLiveDnsOutcome(rec, host, expected, { LastError: refusal });
  }
  try {
    const outcome =
      rec.Type === 'CNAME'
        ? await checkLiveCname(adapter, host, expected)
        : rec.Type === 'MX'
          ? await checkLiveMx(adapter, host, expected)
          : await checkLiveTxt(adapter, rec, host, expected);
    return applyLiveDnsOutcome(rec, host, expected, outcome);
  } catch (ex) {
    return applyLiveDnsOutcome(rec, host, expected, { LastError: ex instanceof Error ? ex.message : String(ex) });
  }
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
  const results: DomainDNSRecord[] = [];
  // Sequential on purpose: one verification never fans out more than one lookup at a time.
  for (const rec of records.slice(0, MAX_LIVE_DNS_RECORDS)) {
    results.push(await verifyDnsRecordLive(rec, adapter, allowedDomain));
  }
  for (const overflow of records.slice(MAX_LIVE_DNS_RECORDS)) {
    results.push({
      ...overflow,
      Validated: false,
      LastError: `Skipped live lookup: exceeded maximum of ${MAX_LIVE_DNS_RECORDS} DNS records per verification`,
    });
  }
  return results;
}

/**
 * Why live-DNS results do not prove a sending domain, or `undefined` when they do. A domain is
 * verified only when every record validates AND the list proves both halves of authentication:
 * DKIM, and SPF either as its own record or through a return-path record (CNAME delegation, which
 * is what providers issue under automatic security). A list holding only a DMARC record
 * authenticates nothing.
 */
export function DescribeLiveDnsVerificationGap(checked: DomainDNSRecord[]): string | undefined {
  const hasValidated = (...purposes: Array<DomainDNSRecord['Purpose']>): boolean =>
    checked.some((r) => r.Validated && purposes.includes(r.Purpose));
  const missing: string[] = [];
  if (!hasValidated('SPF', 'ReturnPath')) missing.push('SPF or return-path');
  if (!hasValidated('DKIM')) missing.push('DKIM');
  if (missing.length > 0) {
    return `Domain cannot be verified without a validated ${missing.join(' and ')} record. Add the missing record(s) and publish them in DNS.`;
  }
  const failing = checked.filter((r) => !r.Validated).length;
  return failing > 0 ? `${failing} DNS record(s) did not validate against live DNS.` : undefined;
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
  provider?: IMetadataProvider,
): Promise<ProviderCredentialsBase | undefined> {
  if (!credentialId) {
    return undefined;
  }
  await CredentialEngine.Instance.Config(false, user, provider);
  const cred = CredentialEngine.Instance.GetCredentialById(credentialId);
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
  provider?: IMetadataProvider,
): Promise<ProviderCredentialsBase | undefined> {
  const credentials = await resolveCredentialById(domain.CredentialID, user, 'CommsAdmin', provider);
  if (!credentials) {
    return undefined;
  }
  // A domain linked to a credential must only ever be managed in that credential's provider
  // account. Without this, a credential missing a value (e.g. Postmark `accountToken`) would
  // silently fall back to the deployment-wide environment token and create or delete the domain
  // in a different account.
  return { ...credentials, disableEnvironmentFallback: true };
}

/**
 * The refusal for an operation that would bring a `Revoked` sending domain back into use, or
 * `undefined` when the domain is not revoked. Revoking is how an admin stops sends from a domain;
 * its DNS records usually stay published, so re-verifying must not quietly undo that decision.
 */
function describeRevokedDomainRefusal(domain: MJCommunicationSendingDomainEntity): CommsSendingDomainAuthOutput | undefined {
  if (domain.Status !== 'Revoked') {
    return undefined;
  }
  return {
    Success: false,
    Status: domain.Status,
    ProviderDomainID: domain.ProviderDomainID ?? undefined,
    DNSRecordsJSON: domain.DNSRecords ?? '[]',
    ErrorMessage: `Sending domain '${domain.Domain}' is revoked. A revoked domain cannot be verified or given new DNS records. Reinstate it first.`,
  };
}

/**
 * The name of the domain's provider when that provider issues its own domain-authentication
 * records (it supports `CreateDomainAuthentication`), otherwise `undefined`. For such a provider,
 * records an admin typed in prove only that they are published, not that they authorize it.
 */
function findProviderIssuingDnsRecords(domain: MJCommunicationSendingDomainEntity): string | undefined {
  const providerEntity = CommunicationEngine.Instance.Providers.find((p) =>
    UUIDsEqual(p.ID, domain.CommunicationProviderID),
  );
  if (!providerEntity) {
    return undefined;
  }
  const commProvider = CommunicationEngine.Instance.GetProvider(providerEntity.Name);
  return commProvider.SupportsOperation('CreateDomainAuthentication') ? providerEntity.Name : undefined;
}

/**
 * Saves the outcome of a verification. The sending-domain entity accepts `Verified` only from a
 * save made in this scope, so no other write can put a domain into use.
 */
function saveVerificationResult(domain: MJCommunicationSendingDomainEntity): Promise<boolean> {
  return RunWithTrustedSendingDomainTransition(domain, 'Verify', () => domain.Save());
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
  const warnings: string[] = [];
  for (const pe of providerEntities) {
    // The revocation is already committed: a missing or expired credential must not fail the
    // operation or skip the endpoint restore that follows, so every failure here is a warning.
    try {
      const instance = CommunicationEngine.Instance.GetProvider(pe.Name);
      if (hasRemoveSuppression(instance)) {
        // The sender's credential when the suppression is sender-scoped and the sender has one,
        // otherwise this provider's own default. With neither, the provider uses its environment.
        const credentials = await resolveCredentialById(
          senderCredentialId || pe.DefaultCredentialID,
          user,
          'CommsAdmin',
          mdProvider,
        );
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

    if (principal && input.RecordID?.trim()) {
      const principalRef = { EntityID: principal.EntityID, RecordID: input.RecordID.trim() };
      const eligibility = await EvaluatePrincipalEligibilityBatch(
        [principalRef],
        {
          ChannelID: channelId,
          SenderID: sender.ID,
          PreferenceID: preference?.ID,
          MessageClass: messageClass,
        },
        user,
        provider,
      );
      const entityErr = eligibility.EntityErrors.get(principal.EntityID.toLowerCase());
      if (entityErr) {
        return {
          Success: false,
          ErrorMessage: FormatPrincipalEligibilityErrorDetail(entityErr),
        };
      }
      const decision = eligibility.Decisions.get(PrincipalRecordKey(principalRef, provider));
      if (decision && !decision.Eligible) {
        const detail = decision.Detail ?? decision.ReasonCode ?? 'Principal is not eligible to receive communications';
        const simResult = {
          Decision: 'Blocked' as const,
          Reason: 'PrincipalIneligible',
          ReasonCode: decision.ReasonCode,
          Detail: detail,
        };
        return {
          Success: true,
          Decision: simResult.Decision,
          Reason: simResult.Reason,
          Detail: simResult.Detail,
          ResultJSON: JSON.stringify(simResult, null, 2),
        };
      }
    }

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
    const revoked = describeRevokedDomainRefusal(domain);
    if (revoked) {
      return revoked;
    }

    const providerEntity = CommunicationEngine.Instance.Providers.find((p) =>
      UUIDsEqual(p.ID, domain.CommunicationProviderID),
    );
    if (!providerEntity) {
      return { Success: false, ErrorMessage: 'Communication provider not found for sending domain' };
    }

    const commProvider = CommunicationEngine.Instance.GetProvider(providerEntity.Name);
    const credentials = await resolveDomainCredentials(domain, user, provider);
    const result = await commProvider.CreateDomainAuthentication(
      {
        Domain: domain.Domain,
        ExistingProviderDomainID: domain.ProviderDomainID ?? undefined,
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

    const revoked = describeRevokedDomainRefusal(domain);
    if (revoked) {
      return revoked;
    }

    if (!domain.ProviderDomainID) {
      return this.describeProviderIssuedRecordsRequired(domain) ?? this.verifyAgainstLiveDns(domain);
    }
    return this.verifyWithProvider(domain, provider, user);
  }

  /**
   * The refusal for verifying hand-entered records against live DNS when the domain's provider
   * issues its own, or `undefined` when live DNS is the right check. Without this, copying a
   * domain's existing public SPF and another service's DKIM record into the row would mark it
   * `Verified` although the provider was never authorized to send for it.
   */
  private describeProviderIssuedRecordsRequired(
    domain: MJCommunicationSendingDomainEntity,
  ): CommsSendingDomainAuthOutput | undefined {
    const providerName = findProviderIssuingDnsRecords(domain);
    if (!providerName) {
      return undefined;
    }
    return {
      Success: false,
      Status: domain.Status,
      DNSRecordsJSON: domain.DNSRecords ?? '[]',
      ErrorMessage:
        `${providerName} issues the DNS records that authorize it to send for a domain, so records entered by hand cannot verify '${domain.Domain}'. ` +
        `Run Generate Provider DNS, or enter the Provider Domain ID of a domain already authenticated with ${providerName}, then verify again.`,
    };
  }

  /**
   * Verifies a domain against live DNS by looking its stored records up. Only for a provider with
   * no domain-authentication API: here `Verified` means the records are published.
   */
  private async verifyAgainstLiveDns(domain: MJCommunicationSendingDomainEntity): Promise<CommsSendingDomainAuthOutput> {
    const storedRecords = parseStoredDnsRecords(domain.DNSRecords);
    if (storedRecords.length === 0) {
      return {
        Success: false,
        Status: domain.Status,
        ErrorMessage: 'Domain authentication has not been created with the provider yet. Run Generate SPF/DKIM or add DNS records first.',
      };
    }

    const checked = await VerifyDnsRecordsLive(storedRecords, dns, domain.Domain);
    const gap = DescribeLiveDnsVerificationGap(checked);
    const allValid = gap === undefined;
    const now = new Date();
    domain.LastVerifiedAt = now;
    domain.DNSRecords = JSON.stringify(checked);
    domain.Status = allValid ? 'Verified' : 'Pending';
    if (allValid) {
      domain.VerifiedAt = domain.VerifiedAt ?? now;
    }
    if (!(await saveVerificationResult(domain))) {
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
      ErrorMessage: gap,
    };
  }

  /** Verifies a provider-managed domain through the provider's domain-authentication API. */
  private async verifyWithProvider(
    domain: MJCommunicationSendingDomainEntity,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<CommsSendingDomainAuthOutput> {
    const providerEntity = CommunicationEngine.Instance.Providers.find((p) =>
      UUIDsEqual(p.ID, domain.CommunicationProviderID),
    );
    if (!providerEntity) {
      return { Success: false, ErrorMessage: 'Communication provider not found for sending domain' };
    }

    const commProvider = CommunicationEngine.Instance.GetProvider(providerEntity.Name);
    const credentials = await resolveDomainCredentials(domain, user, provider);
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

    if (!(await saveVerificationResult(domain))) {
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
    // Already revoked: its provider registration is gone and the row cannot be changed.
    if (domain.Status === 'Revoked') {
      return { Success: true };
    }

    if (domain.ProviderDomainID) {
      const providerEntity = CommunicationEngine.Instance.Providers.find((p) =>
        UUIDsEqual(p.ID, domain.CommunicationProviderID),
      );
      if (providerEntity) {
        const commProvider = CommunicationEngine.Instance.GetProvider(providerEntity.Name);
        const credentials = await resolveDomainCredentials(domain, user, provider);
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

/**
 * Server implementation of `Communications.ReinstateSendingDomain`: the one way a `Revoked`
 * sending domain comes back into use.
 *
 * It moves the row to `Pending` and clears what the old verification left behind: `VerifiedAt`,
 * the validation flag on each stored DNS record, and the provider domain ID (revoking deleted that
 * registration at the provider). It does not contact the provider. The admin then registers the
 * domain again where the provider needs it, and verifies it; only that makes it `Verified`.
 */
@RegisterClass(BaseRemotableOperation, COMMS_REINSTATE_SENDING_DOMAIN_KEY)
export class CommsReinstateSendingDomainServerOperation extends CommunicationsReinstateSendingDomainOperation {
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
    let domain: MJCommunicationSendingDomainEntity | undefined;
    try {
      domain = await loadSendingDomain(provider, input.DomainID, user);
    } catch (err) {
      return { Success: false, ErrorMessage: err instanceof Error ? err.message : String(err) };
    }
    if (!domain) {
      return { Success: false, ErrorMessage: `Sending domain '${input.DomainID}' not found` };
    }
    if (domain.Status !== 'Revoked') {
      return {
        Success: false,
        Status: domain.Status,
        ErrorMessage: `Sending domain '${domain.Domain}' is not revoked, so there is nothing to reinstate.`,
      };
    }

    const reinstated = domain;
    reinstated.Status = 'Pending';
    reinstated.VerifiedAt = null;
    reinstated.ProviderDomainID = null;
    if (reinstated.DNSRecords) {
      reinstated.DNSRecords = JSON.stringify(parseStoredDnsRecords(reinstated.DNSRecords).map((record) => ({ ...record, Validated: false })));
    }
    const saved = await RunWithTrustedSendingDomainTransition(reinstated, 'Reinstate', () => reinstated.Save());
    if (!saved) {
      return {
        Success: false,
        Status: 'Revoked',
        ErrorMessage: reinstated.LatestResult?.CompleteMessage || 'Failed to reinstate sending domain',
      };
    }
    return {
      Success: true,
      Verified: false,
      Status: reinstated.Status,
      DNSRecordsJSON: reinstated.DNSRecords ?? '[]',
    };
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
      // Same address the worker matches on: the endpoint's normalized value, lower-cased.
      const address = endpoint.NormalizedValue?.trim().toLowerCase() || undefined;
      return this.previewErasureImpact(endpoint.ID, address, provider, user);
    }

    try {
      const worker = new CommsActivityWorker(provider);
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
    address: string | undefined,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<CommsEraseEndpointPIIOutput> {
    const rv = RunView.FromMetadataProvider(provider);
    // Two calls, not one RunViews batch: logs are counted as the user the worker scrubs them as,
    // so the preview counts the logs the real run will scrub.
    const logUser = await ResolveErasureLogUser(provider, user);
    const [logsRes, actsRes] = await Promise.all([
      rv.RunView(
        {
          EntityName: 'MJ: Communication Logs',
          ExtraFilter: BuildErasableLogFilter(endpointId, address),
          ResultType: 'count_only',
          BypassCache: true,
        },
        logUser,
      ),
      rv.RunView(
        {
          EntityName: 'MJ: Communication Activities',
          ExtraFilter: BuildErasableActivityFilter(endpointId),
          ResultType: 'count_only',
          BypassCache: true,
        },
        user,
      ),
    ]);

    if (!logsRes.Success) {
      return { Success: false, ErrorMessage: logsRes.ErrorMessage || 'Failed counting communication logs for erasure preview' };
    }
    if (!actsRes.Success) {
      return { Success: false, ErrorMessage: actsRes.ErrorMessage || 'Failed counting communication activities for erasure preview' };
    }

    return {
      Success: true,
      Found: true,
      DryRun: true,
      CommunicationEndpointID: endpointId,
      ScrubbedLogs: logsRes.TotalRowCount ?? logsRes.Results.length,
      ScrubbedActivities: actsRes.TotalRowCount ?? actsRes.Results.length,
      ScrubbedAuditLogs: 0,
    };
  }
}

type SendTestMode = CommsSendTestMessageInput['Mode'];
type CommsMessageTypeLike = Pick<MJCommunicationProviderMessageTypeEntity, 'Name' | 'Status'>;
/** The already-resolved parts of a test send that a failure echoes back to the caller. */
type SendTestEcho = Pick<CommsSendTestMessageOutput, 'DryRun' | 'ProviderName' | 'MessageTypeName' | 'FromAddress' | 'ToAddress'>;

/** A test send refused before reaching the provider; becomes a `Success: false` output. */
class SendTestRefusedError extends Error {
  constructor(message: string, public readonly Echo: SendTestEcho = {}) {
    super(message);
  }
}

/** The one shape every failed test send returns. */
function failSendTest(mode: SendTestMode, errorMessage: string, echo: SendTestEcho = {}): CommsSendTestMessageOutput {
  return { Success: false, Mode: mode, ...echo, ErrorMessage: errorMessage };
}

function isActiveMessageType(messageType: CommsMessageTypeLike): boolean {
  return !messageType.Status || messageType.Status === 'Active';
}

/** The "default to Email" rule: when nothing names a message type, an Email one is preferred. */
function isEmailMessageType(messageType: CommsMessageTypeLike): boolean {
  return messageType.Name.trim().toLowerCase() === 'email';
}

/** The provider a test send uses when none is named: active, sending-capable, Email preferred. */
function findDefaultSendingProvider(
  providers: MJCommunicationProviderEntityExtended[],
): MJCommunicationProviderEntityExtended | undefined {
  const sendable = providers.filter((p) => p.Status === 'Active' && p.SupportsSending);
  return (
    sendable.find((p) => p.MessageTypes.some((mt) => isActiveMessageType(mt) && isEmailMessageType(mt))) ??
    sendable.find((p) => p.MessageTypes.some(isActiveMessageType)) ??
    sendable[0]
  );
}

/** The message type a test send uses: the requested one, else an active Email one, else the first. */
function resolveProviderMessageType(
  messageTypes: MJCommunicationProviderMessageTypeEntity[],
  requestedId: string | undefined,
): MJCommunicationProviderMessageTypeEntity | undefined {
  if (requestedId?.trim()) {
    return messageTypes.find((mt) => UUIDsEqual(mt.ID, requestedId));
  }
  const active = messageTypes.filter(isActiveMessageType);
  const pool = active.length > 0 ? active : messageTypes;
  return pool.find(isEmailMessageType) ?? pool[0];
}

function parseSendTestTemplateData(raw: string | undefined): Record<string, unknown> {
  if (!raw?.trim()) {
    return {};
  }
  // SafeJSONParse returns null both for unparseable text and for a literal JSON `null`; neither is
  // a usable template-data object, so both are refused with the same message.
  const parsed = SafeJSONParse<Record<string, unknown> | unknown[] | string | number | boolean>(raw);
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new SendTestRefusedError('Invalid TemplateDataJSON: must be a valid JSON object (e.g. {"FirstName":"Ada"})');
  }
  return parsed;
}

/** Returns the trimmed recipient, refusing a missing one or any header field carrying a newline. */
function validateSendTestHeaders(input: CommsSendTestMessageInput): string {
  const toAddress = input.ToAddress?.trim() ?? '';
  if (!toAddress) {
    throw new SendTestRefusedError('ToAddress is required');
  }
  const headers = [toAddress, input.FromAddress, input.FromName, input.Subject];
  if (headers.some(containsHeaderNewline)) {
    throw new SendTestRefusedError('Header fields (ToAddress, FromAddress, FromName, Subject) must not contain newline characters');
  }
  return toAddress;
}

/**
 * Why a caller-named credential may not be used for this provider/sender, or `undefined` when it
 * may. A credential is accepted only when it is the one bound to the sender (`CredentialID`) or to
 * the provider (`DefaultCredentialID`). A matching credential type is not enough: unrelated
 * vendors share the generic "API Key" type. With none bound, a caller-named credential is refused
 * rather than letting an unrelated secret be handed to this provider's API.
 * Expects `CredentialEngine` to be configured.
 */
function describeCredentialMismatch(
  requestedId: string,
  sender: MJCommunicationSenderEntity | undefined,
  providerEntity: MJCommunicationProviderEntityExtended,
): string | undefined {
  const boundIds = [sender?.CredentialID, providerEntity.DefaultCredentialID].filter((id): id is string => Boolean(id));
  if (boundIds.some((id) => UUIDsEqual(id, requestedId))) {
    return undefined;
  }
  const requested = CredentialEngine.Instance.GetCredentialById(requestedId);
  if (!requested) {
    return `Credential '${requestedId}' was not found`;
  }
  // No credential-type fallback: unrelated vendors share the generic "API Key" type, so a type
  // match would let another system's secret be sent to this provider.
  return boundIds.length === 0
    ? `Credential '${requested.Name}' cannot be used: provider '${providerEntity.Name}' and the selected sender have no bound credential. Set the provider's DefaultCredentialID first.`
    : `Credential '${requested.Name}' is not bound to provider '${providerEntity.Name}' or the selected sender.`;
}

/** Everything a test send needs once its input has been validated and resolved. */
interface SendTestPlan {
  Mode: SendTestMode;
  ToAddress: string;
  FromAddress: string;
  FromName: string | undefined;
  Sender: MJCommunicationSenderEntity | undefined;
  Provider: MJCommunicationProviderEntityExtended;
  MessageType: MJCommunicationProviderMessageTypeEntity;
  TemplateData: Record<string, unknown>;
  PreviewRecordData: Record<string, unknown>;
  PreviewRecordSummary: string | undefined;
  PreviewUrls: { UnsubscribeUrl: string; PreferenceCenterUrl: string };
  Credentials: ProviderCredentialsBase | undefined;
}

function parseSenderTemplateContext(sender: MJCommunicationSenderEntity | undefined): Record<string, unknown> {
  if (!sender) {
    return {};
  }
  const parsed = sender.TemplateContext?.trim()
    ? SafeJSONParse<Record<string, unknown> | unknown[] | string | number | boolean>(sender.TemplateContext)
    : null;
  const base = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  return {
    ...base,
    ID: sender.ID,
    Name: sender.Name,
    FromEmail: sender.FromEmail ?? undefined,
    FromName: sender.FromName ?? undefined,
    PreferenceCenterURL: sender.PreferenceCenterURL ?? undefined,
  };
}

function formatPreviewRecordSummary(
  entityInfo: EntityInfo,
  data: Record<string, unknown>,
  recordId: string,
): string {
  const nameFieldName = entityInfo.NameField?.Name;
  const candidates: unknown[] = [
    nameFieldName ? data[nameFieldName] : undefined,
    data['Name'],
    [data['FirstName'], data['LastName']].filter((v) => typeof v === 'string' && v.trim()).join(' '),
    data['Email'],
  ];
  const label = candidates.find((v): v is string => typeof v === 'string' && v.trim().length > 0)?.trim() || recordId;
  return `${label} (${entityInfo.Name})`;
}

function buildSendTestContextData(
  plan: SendTestPlan,
  messageClass: NonNullable<CommsSendTestMessageInput['MessageClass']>,
): Record<string, unknown> {
  const effectiveUnsubUrl =
    typeof plan.TemplateData['UnsubscribeUrl'] === 'string' && plan.TemplateData['UnsubscribeUrl'].trim()
      ? plan.TemplateData['UnsubscribeUrl']
      : plan.PreviewUrls.UnsubscribeUrl;
  const effectivePrefUrl =
    typeof plan.TemplateData['PreferenceCenterUrl'] === 'string' && plan.TemplateData['PreferenceCenterUrl'].trim()
      ? plan.TemplateData['PreferenceCenterUrl']
      : plan.PreviewUrls.PreferenceCenterUrl;
  const obligations = {
    UnsubscribeURL: effectiveUnsubUrl,
    PreferenceCenterURL: effectivePrefUrl,
    RequireFooterUnsubscribe: messageClass === 'Marketing',
    RequireOneClickHeader: messageClass === 'Marketing',
    SenderPostalAddress: plan.Sender?.PostalAddress ?? undefined,
  };
  return {
    ...plan.PreviewRecordData,
    ...plan.TemplateData,
    UnsubscribeUrl: effectiveUnsubUrl,
    PreferenceCenterUrl: effectivePrefUrl,
    Sender: parseSenderTemplateContext(plan.Sender),
    Recipient: {
      ...plan.PreviewRecordData,
      ...plan.TemplateData,
      Endpoint: {
        Address: plan.ToAddress,
      },
    },
    Comms: { Obligations: obligations },
    ...(plan.Sender ? { SenderID: plan.Sender.ID, CommunicationSenderID: plan.Sender.ID } : {}),
  };
}

function sendTestEcho(plan: SendTestPlan): SendTestEcho {
  return {
    ProviderName: plan.Provider.Name,
    MessageTypeName: plan.MessageType.Name,
    FromAddress: plan.FromAddress,
    ToAddress: plan.ToAddress,
  };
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
    const mode: SendTestMode =
      input.Mode === 'Preview' || input.Mode === 'DryRun' || input.Mode === 'Send' ? input.Mode : 'Preview';
    let plan: SendTestPlan;
    let msg: Message;
    try {
      plan = await this.buildPlan(mode, input, provider, user);
      msg = this.buildMessage(plan, input, user);
      await this.applyContent(msg, plan, input, provider, user);
    } catch (ex) {
      if (ex instanceof SendTestRefusedError) {
        return failSendTest(mode, ex.message, ex.Echo);
      }
      throw ex;
    }
    return this.send(plan, msg, user);
  }

  private async buildPlan(
    mode: SendTestMode,
    input: CommsSendTestMessageInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<SendTestPlan> {
    const toAddress = validateSendTestHeaders(input);
    const templateData = parseSendTestTemplateData(input.TemplateDataJSON);
    await CommunicationEngine.Instance.Config(false, user, provider);

    const sender = await this.loadSender(input.SenderID, provider, user);
    const providerEntity = this.resolveProvider(input.ProviderID?.trim() || sender?.CommunicationProviderID || '');
    // A sender tied to one provider must not have its address or credential used with another.
    if (sender?.CommunicationProviderID && !UUIDsEqual(sender.CommunicationProviderID, providerEntity.ID)) {
      throw new SendTestRefusedError(
        `Sender '${sender.Name}' belongs to a different communication provider than '${providerEntity.Name}'`,
        { ProviderName: providerEntity.Name },
      );
    }
    const messageType = resolveProviderMessageType(providerEntity.MessageTypes, input.ProviderMessageTypeID);
    if (!messageType) {
      throw new SendTestRefusedError(`No active message type found for provider '${providerEntity.Name}'`, {
        ProviderName: providerEntity.Name,
      });
    }

    const route: SendTestEcho = { ProviderName: providerEntity.Name, MessageTypeName: messageType.Name };
    const fromAddress = input.FromAddress?.trim() || sender?.FromEmail?.trim() || user.Email?.trim() || '';
    if (!fromAddress) {
      throw new SendTestRefusedError('FromAddress is required (or select a Sender with a configured FromEmail)', route);
    }
    const echo: SendTestEcho = { ...route, FromAddress: fromAddress, ToAddress: toAddress };
    const previewRecord = await this.loadPreviewRecord(input, provider, user, echo);
    const commsBaseUrl = CommunicationEngine.Instance.BaseTrackingURL?.trim() || '/comms';
    const previewUrls = BuildCommsPreviewUrls(commsBaseUrl, sender?.ID);
    return {
      Mode: mode,
      ToAddress: toAddress,
      FromAddress: fromAddress,
      FromName: input.FromName?.trim() || sender?.FromName?.trim() || user.Name?.trim() || undefined,
      Sender: sender,
      Provider: providerEntity,
      MessageType: messageType,
      TemplateData: templateData,
      PreviewRecordData: previewRecord.Data,
      PreviewRecordSummary: previewRecord.Summary,
      PreviewUrls: previewUrls,
      // A sender tied to no provider says nothing about which provider its credential is for,
      // so its credential is only used when the sender belongs to the provider being sent through.
      Credentials: await this.resolveCredentials(
        input.CredentialID,
        sender?.CommunicationProviderID ? sender : undefined,
        providerEntity,
        echo,
        provider,
        user,
      ),
    };
  }

  /**
   * Loads an optional person/principal record strictly as the caller (`user`) and projects its
   * readable fields through field-level security so personalization can be previewed safely without
   * ever redirecting delivery or binding live unsubscribe tokens to that person.
   */
  private async loadPreviewRecord(
    input: CommsSendTestMessageInput,
    provider: IMetadataProvider,
    user: UserInfo,
    echo: SendTestEcho,
  ): Promise<{ Data: Record<string, unknown>; Summary: string | undefined }> {
    const entityId = input.PreviewEntityID?.trim() ?? '';
    const recordId = input.PreviewRecordID?.trim() ?? '';
    if (!entityId && !recordId) {
      return { Data: {}, Summary: undefined };
    }
    if (!entityId || !recordId) {
      throw new SendTestRefusedError('PreviewEntityID and PreviewRecordID must both be provided together', echo);
    }
    if (!IsValidUUID(entityId)) {
      throw new SendTestRefusedError('Invalid PreviewEntityID', echo);
    }
    const entityInfo = provider.Entities.find((e) => UUIDsEqual(e.ID, entityId));
    if (!entityInfo) {
      throw new SendTestRefusedError(`Preview entity '${entityId}' was not found`, echo);
    }
    const record = await provider.GetEntityObject(entityInfo.Name, user);
    const compositeKey = CompositeKey.FromURLSegment(entityInfo, recordId);
    if (!(await record.InnerLoad(compositeKey))) {
      throw new SendTestRefusedError(`Preview record '${recordId}' was not found or is not accessible in '${entityInfo.Name}'`, echo);
    }
    // fls-guard: loaded as the caller and projected via ProjectEntityValuesForUser before entering template context
    const rawValues = record.GetAll();
    const projected = (ProjectEntityValuesForUser(provider, entityInfo, rawValues, user) ?? {}) as Record<string, unknown>;
    return {
      Data: projected,
      Summary: formatPreviewRecordSummary(entityInfo, projected, recordId),
    };
  }

  private async loadSender(
    senderId: string | undefined,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<MJCommunicationSenderEntity | undefined> {
    if (!senderId?.trim()) {
      return undefined;
    }
    const sender = await provider.GetEntityObject<MJCommunicationSenderEntity>('MJ: Communication Senders', user);
    if (!(await sender.Load(senderId.trim()))) {
      throw new SendTestRefusedError(`Sender '${senderId}' not found`);
    }
    return sender;
  }

  private resolveProvider(providerId: string): MJCommunicationProviderEntityExtended {
    const providers = CommunicationEngine.Instance.Providers;
    const providerEntity = providerId
      ? providers.find((p) => UUIDsEqual(p.ID, providerId))
      : findDefaultSendingProvider(providers);
    if (!providerEntity) {
      throw new SendTestRefusedError(
        providerId
          ? `Communication provider '${providerId}' not found`
          : 'No active sending-capable communication provider found',
      );
    }
    return providerEntity;
  }

  /**
   * Resolves the credential for the send: the caller's when named (and allowed for this
   * provider/sender), else the sender's, else the provider's default.
   */
  private async resolveCredentials(
    requestedCredentialId: string | undefined,
    sender: MJCommunicationSenderEntity | undefined,
    providerEntity: MJCommunicationProviderEntityExtended,
    echo: SendTestEcho,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<ProviderCredentialsBase | undefined> {
    const requestedId = requestedCredentialId?.trim();
    const credentialId = requestedId || sender?.CredentialID || providerEntity.DefaultCredentialID || null;
    if (!credentialId) {
      return undefined;
    }
    try {
      if (requestedId) {
        await CredentialEngine.Instance.Config(false, user, provider);
        const mismatch = describeCredentialMismatch(requestedId, sender, providerEntity);
        if (mismatch) {
          throw new Error(mismatch);
        }
      }
      return await resolveCredentialById(credentialId, user, 'CommsAdmin', provider);
    } catch (err) {
      throw new SendTestRefusedError(err instanceof Error ? err.message : String(err), echo);
    }
  }

  private buildMessage(plan: SendTestPlan, input: CommsSendTestMessageInput, user: UserInfo): Message {
    const msg = new Message();
    msg.To = plan.ToAddress;
    msg.From = plan.FromAddress;
    msg.FromName = plan.FromName;
    msg.MessageType = plan.MessageType;
    msg.MessageClass =
      input.MessageClass === 'Marketing' || input.MessageClass === 'Operational' || input.MessageClass === 'Transactional'
        ? input.MessageClass
        : 'Transactional';
    msg.CheckComplianceGate = Boolean(input.CheckComplianceGate);
    msg.DryRun = plan.Mode === 'DryRun';
    msg.ContextData = buildSendTestContextData(plan, msg.MessageClass);
    msg.CorrelationData = {
      TestSend: true,
      Mode: plan.Mode,
      RequestedByUserID: user.ID,
    };
    return msg;
  }

  /** Sets the subject and body from the named template, or from the literal input when none is named. */
  private async applyContent(
    msg: Message,
    plan: SendTestPlan,
    input: CommsSendTestMessageInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<void> {
    if (input.TemplateID?.trim()) {
      await this.applyTemplate(msg, plan, input, provider, user);
      return;
    }
    const subject = input.Subject?.trim() ?? '';
    const body = input.Body ?? '';
    const htmlBody = input.HTMLBody ?? '';
    if (!subject && !body.trim() && !htmlBody.trim()) {
      throw new SendTestRefusedError('Provide a TemplateID or at least a Subject, Body, or HTMLBody', sendTestEcho(plan));
    }
    msg.Subject = subject;
    msg.Body = body;
    msg.HTMLBody = htmlBody;
  }

  private async applyTemplate(
    msg: Message,
    plan: SendTestPlan,
    input: CommsSendTestMessageInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<void> {
    await TemplateEngineServer.Instance.Config(false, user, provider);
    const tpl = TemplateEngineServer.Instance.Templates.find((t) => UUIDsEqual(t.ID, input.TemplateID));
    if (!tpl) {
      throw new SendTestRefusedError(`Template '${input.TemplateID}' not found`, sendTestEcho(plan));
    }
    if (tpl.GetHighestPriorityContent('Text')) {
      msg.BodyTemplate = tpl;
    } else if (tpl.GetHighestPriorityContent('HTML')) {
      msg.HTMLBodyTemplate = tpl;
      msg.Body = input.Body ?? '';
    } else {
      throw new SendTestRefusedError(`Template '${tpl.Name}' has no Text or HTML content`, sendTestEcho(plan));
    }
    msg.Subject = input.Subject?.trim() || tpl.Name;
  }

  private async send(plan: SendTestPlan, msg: Message, user: UserInfo): Promise<CommsSendTestMessageOutput> {
    const isDryRun = plan.Mode === 'DryRun';
    try {
      const sendResult = await CommunicationEngine.Instance.SendSingleMessage(
        plan.Provider.Name,
        plan.MessageType.Name,
        msg,
        undefined,
        plan.Mode === 'Preview',
        plan.Credentials,
        user,
      );
      const complianceBlocked = sendResult.ComplianceBlocked === true;
      const effectiveUnsubUrl =
        typeof msg.ContextData?.['UnsubscribeUrl'] === 'string'
          ? msg.ContextData['UnsubscribeUrl']
          : plan.PreviewUrls.UnsubscribeUrl;
      const effectivePrefUrl =
        typeof msg.ContextData?.['PreferenceCenterUrl'] === 'string'
          ? msg.ContextData['PreferenceCenterUrl']
          : plan.PreviewUrls.PreferenceCenterUrl;
      return {
        Success: sendResult.Success,
        Mode: plan.Mode,
        DryRun: isDryRun ? true : sendResult.DryRun,
        ...sendTestEcho(plan),
        RenderedSubject: sendResult.Message?.ProcessedSubject ?? msg.Subject,
        RenderedBody: sendResult.Message?.ProcessedBody ?? msg.Body,
        RenderedHTMLBody: sendResult.Message?.ProcessedHTMLBody ?? msg.HTMLBody,
        ProviderMessageID: sendResult.ProviderMessageID,
        CommunicationLogID: sendResult.CommunicationLogID,
        ComplianceBlocked: complianceBlocked || undefined,
        ComplianceReason: complianceBlocked ? sendResult.Error : undefined,
        UnsubscribeUrl: effectiveUnsubUrl,
        PreferenceCenterUrl: effectivePrefUrl,
        PreviewRecordSummary: plan.PreviewRecordSummary,
        ErrorMessage: sendResult.Success ? undefined : sendResult.Error || 'Failed to send test message',
      };
    } catch (ex) {
      const errorMessage = ex instanceof Error ? ex.message : String(ex);
      LogError(`[CommsAdminOperations] SendTestMessage failed: ${errorMessage}`);
      return failSendTest(plan.Mode, errorMessage, { DryRun: isDryRun ? true : undefined, ...sendTestEcho(plan) });
    }
  }
}

/**
 * The one mapped jurisdiction through which a regime reaches the inspected jurisdiction: the mapping
 * nearest to it in its expansion (itself first, then each containing group).
 */
function findNearestRegimeJurisdiction(
  mappings: MJCommunicationComplianceRegimeJurisdictionEntity[],
  expandedRank: UUIDMap<number>,
): string | null {
  let bestMatchId: string | null = null;
  let bestRank = Number.POSITIVE_INFINITY;
  for (const mapping of mappings) {
    const rank = expandedRank.Get(mapping.JurisdictionID);
    if (rank !== undefined && rank < bestRank) {
      bestRank = rank;
      bestMatchId = mapping.JurisdictionID;
    }
  }
  return bestMatchId;
}

/**
 * Every regime attached to the jurisdiction or to a group containing it, direct matches first and
 * then by name. Unlike `JurisdictionResolver.CollectActiveRegimes`, which answers "which regimes
 * gate this send", this is an admin inspection view: it lists disabled regimes too, ignores
 * `AppliesBy`, and reports which jurisdiction each regime matched through.
 */
function collectEffectiveRegimes(
  source: ComplianceMetadataSource,
  target: MJJurisdictionEntity,
  expandedIds: string[],
): CommsJurisdictionEffectiveRegime[] {
  const jurisdictionsById = IndexByUUID(source.Jurisdictions, (j) => j.ID);
  const mappingsByRegime = GroupByUUID(source.ComplianceRegimeJurisdictions, (rj) => rj.CommunicationComplianceRegimeID);
  const rulesByRegime = GroupByUUID(source.ComplianceRegimeRules, (rr) => rr.CommunicationComplianceRegimeID);
  const expandedRank = new UUIDMap<number>();
  expandedIds.forEach((id, idx) => expandedRank.Set(id, idx));

  const effectiveRegimes: CommsJurisdictionEffectiveRegime[] = [];
  for (const regime of source.ComplianceRegimes) {
    const bestMatchId = findNearestRegimeJurisdiction(mappingsByRegime.Get(regime.ID) ?? [], expandedRank);
    if (!bestMatchId) continue;
    const matched = jurisdictionsById.Get(bestMatchId);
    effectiveRegimes.push({
      RegimeID: regime.ID,
      RegimeName: regime.Name,
      Status: regime.Status,
      AppliesBy: regime.AppliesBy,
      IsDirect: UUIDsEqual(bestMatchId, target.ID),
      MatchedJurisdictionID: bestMatchId,
      MatchedJurisdictionCode: matched?.Code ?? '',
      MatchedJurisdictionName: matched?.Name ?? bestMatchId,
      ActiveRuleCount: (rulesByRegime.Get(regime.ID) ?? []).filter((r) => r.Status === 'Active').length,
    });
  }
  return effectiveRegimes.sort((x, y) => {
    if (x.IsDirect !== y.IsDirect) return x.IsDirect ? -1 : 1;
    return x.RegimeName.localeCompare(y.RegimeName);
  });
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

    // Jurisdictions, memberships, regimes and their rules are small reference data the
    // Communications engine already caches; read them from there instead of reloading per call.
    let source: ComplianceMetadataSource;
    let resolver: JurisdictionResolver;
    try {
      await CommunicationEngine.Instance.Config(false, user, provider);
      // Config() logs a load failure rather than throwing; an unloaded cache would read as
      // "jurisdiction not found".
      if (!CommunicationEngineBase.Instance.Loaded) {
        return { Success: false, ErrorMessage: 'Failed loading jurisdiction metadata' };
      }
      source = CommunicationEngineBase.Instance;
      resolver = new JurisdictionResolver(source);
    } catch (ex) {
      return { Success: false, ErrorMessage: ex instanceof Error ? ex.message : 'Failed loading jurisdiction metadata' };
    }

    const targetId = resolver.ResolveJurisdictionID(query);
    const target = targetId ? source.Jurisdictions.find((j) => UUIDsEqual(j.ID, targetId)) : undefined;
    if (!target) {
      return { Success: false, ErrorMessage: `Jurisdiction '${query}' not found` };
    }

    const expandedIds = resolver.ExpandJurisdiction(target.ID);
    return {
      Success: true,
      JurisdictionID: target.ID,
      Code: target.Code,
      Name: target.Name,
      Type: target.Type,
      Status: target.Status,
      ExpandedJurisdictionIDs: expandedIds,
      ExpandedJurisdictionCodes: resolver.GetJurisdictionCodes(expandedIds),
      Timezones: resolver.GetJurisdictionTimezones(target.ID),
      EffectiveRegimes: collectEffectiveRegimes(source, target, expandedIds),
    };
  }
}

type PrincipalPreferenceState = MJCommunicationPrincipalPreferenceEntity['State'];

type PrincipalPreferenceTransitionSpec = {
  /** The states this action may be applied from. Anything else is refused without a write. */
  AllowedFrom: ReadonlyArray<PrincipalPreferenceState>;
  NextState: PrincipalPreferenceState;
  AuditAction: MJCommunicationConsentAuditLogEntity['Action'];
  /**
   * What the transition does to `ConfirmedAt`: stamp it, clear it, or stamp it only on a
   * double-opt-in row (where `Opted In` must always carry a confirmation time).
   */
  ConfirmedAt: 'Set' | 'Clear' | 'SetWhenDouble';
};

/**
 * The admin consent transitions, mirroring the buttons the Principal Preferences tab shows per
 * state: Confirm and Revoke on Pending, Revoke on Opted In, Opt In on Opted Out.
 */
function resolvePrincipalPreferenceTransition(
  action: CommsTransitionPrincipalPreferenceInput['Action'] | string | undefined,
): PrincipalPreferenceTransitionSpec | null {
  switch (action) {
    case 'Confirm':
      return { AllowedFrom: ['Pending'], NextState: 'Opted In', AuditAction: 'Confirmed', ConfirmedAt: 'Set' };
    case 'Revoke':
      return { AllowedFrom: ['Opted In', 'Pending'], NextState: 'Opted Out', AuditAction: 'Revoked', ConfirmedAt: 'Clear' };
    case 'OptIn':
      return { AllowedFrom: ['Opted Out'], NextState: 'Opted In', AuditAction: 'Updated', ConfirmedAt: 'SetWhenDouble' };
    default:
      return null;
  }
}

function serializePrincipalPreferenceSnapshot(pref: MJCommunicationPrincipalPreferenceEntity): string {
  return JSON.stringify({
    State: pref.State,
    OptInMethod: pref.OptInMethod,
    ConfirmedAt: pref.ConfirmedAt instanceof Date ? pref.ConfirmedAt.toISOString() : pref.ConfirmedAt,
    ConsentSource: pref.ConsentSource,
  });
}

/** The validated parts of a transition request, or the message to refuse it with. */
function parsePrincipalPreferenceTransition(
  input: CommsTransitionPrincipalPreferenceInput,
): { PreferenceID: string; Spec: PrincipalPreferenceTransitionSpec } | { ErrorMessage: string } {
  const prefId = (input.PrincipalPreferenceID ?? '').trim();
  if (!prefId) {
    return { ErrorMessage: 'PrincipalPreferenceID is required' };
  }
  if (!IsValidUUID(prefId)) {
    return { ErrorMessage: 'Invalid PrincipalPreferenceID' };
  }
  const spec = resolvePrincipalPreferenceTransition(input.Action);
  if (!spec) {
    return { ErrorMessage: `Unsupported Action '${String(input.Action)}'. Expected 'Confirm', 'Revoke', or 'OptIn'.` };
  }
  return { PreferenceID: prefId, Spec: spec };
}

/** Applies the transition to the loaded preference in memory; the caller saves it. */
function applyPrincipalPreferenceTransition(
  pref: MJCommunicationPrincipalPreferenceEntity,
  spec: PrincipalPreferenceTransitionSpec,
  user: UserInfo,
  now: Date,
): void {
  pref.State = spec.NextState;
  pref.ConsentSource = 'Admin';
  pref.ChangedByUserID = user.ID;
  // Every admin transition retires an outstanding confirmation link: it must not be able to flip
  // the state back after the admin has decided.
  pref.ConfirmationToken = null;
  if (spec.ConfirmedAt === 'Set' || (spec.ConfirmedAt === 'SetWhenDouble' && pref.OptInMethod === 'Double')) {
    // An admin opt-in on a double-opt-in row is the admin's attestation, the same as Confirm.
    pref.ConfirmedAt = now;
  } else if (spec.ConfirmedAt === 'Clear') {
    // A revoked consent is no longer confirmed; the audit row keeps the previous timestamp.
    pref.ConfirmedAt = null;
  }
}

/** Saves the transitioned preference and its consent-audit row; throws when either cannot be saved. */
async function savePrincipalPreferenceTransition(
  provider: IMetadataProvider,
  user: UserInfo,
  pref: MJCommunicationPrincipalPreferenceEntity,
  spec: PrincipalPreferenceTransitionSpec,
): Promise<string> {
  const now = new Date();
  const previousSnapshot = serializePrincipalPreferenceSnapshot(pref);
  applyPrincipalPreferenceTransition(pref, spec, user, now);
  if (!(await pref.Save())) {
    throw new AdminWriteFailedError(pref.LatestResult?.CompleteMessage || 'Failed to save principal preference');
  }

  const audit = await provider.GetEntityObject<MJCommunicationConsentAuditLogEntity>('MJ: Communication Consent Audit Logs', user);
  audit.CommunicationSuppressionID = null;
  audit.CommunicationPrincipalPreferenceID = pref.ID;
  audit.Action = spec.AuditAction;
  audit.Source = 'Admin';
  audit.PreviousValue = previousSnapshot;
  audit.NewValue = serializePrincipalPreferenceSnapshot(pref);
  audit.ChangedByUserID = user.ID;
  audit.ChangedAt = now;
  if (!(await audit.Save())) {
    throw new AdminWriteFailedError(audit.LatestResult?.CompleteMessage || 'Failed to write consent audit log');
  }
  return audit.ID;
}

/** Server implementation of `Communications.TransitionPrincipalPreference`. */
@RegisterClass(BaseRemotableOperation, COMMS_TRANSITION_PRINCIPAL_PREFERENCE_KEY)
export class CommsTransitionPrincipalPreferenceServerOperation extends CommunicationsTransitionPrincipalPreferenceOperation {
  protected override async Authorize(
    _input: CommsTransitionPrincipalPreferenceInput,
    user: UserInfo,
    context?: RemoteOpServerContext,
  ): Promise<boolean> {
    assertCommsAdmin(user, context?.provider);
    return true;
  }

  protected override async InternalExecute(
    input: CommsTransitionPrincipalPreferenceInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<CommsTransitionPrincipalPreferenceOutput> {
    const request = parsePrincipalPreferenceTransition(input);
    if ('ErrorMessage' in request) {
      return { Success: false, ErrorMessage: request.ErrorMessage };
    }
    const { PreferenceID: prefId, Spec: spec } = request;

    try {
      // The row is read and checked inside the transaction that writes it, so the state the
      // check saw is the state being changed. The state mutation and the append-only consent
      // audit log commit together, or both roll back.
      const { pref, auditId } = await RunInEntityTransaction(asTransactionalProvider(provider), async () => {
        const loaded = await provider.GetEntityObject<MJCommunicationPrincipalPreferenceEntity>(
          'MJ: Communication Principal Preferences',
          user,
        );
        if (!(await loaded.Load(prefId))) {
          throw new AdminWriteFailedError(`Principal preference '${prefId}' not found`);
        }
        // The client only offers the buttons valid for the state it last saw; the server decides.
        if (!spec.AllowedFrom.includes(loaded.State)) {
          throw new AdminWriteFailedError(
            `Cannot ${String(input.Action)} a principal preference in state '${loaded.State}'. Allowed from: ${spec.AllowedFrom.join(', ')}.`,
          );
        }
        return { pref: loaded, auditId: await savePrincipalPreferenceTransition(provider, user, loaded, spec) };
      });
      return {
        Success: true,
        PrincipalPreferenceID: pref.ID,
        State: pref.State,
        ConfirmedAt: pref.ConfirmedAt instanceof Date ? pref.ConfirmedAt.toISOString() : null,
        ConsentSource: pref.ConsentSource,
        ChangedByUserID: pref.ChangedByUserID,
        ConsentAuditLogID: auditId,
      };
    } catch (ex) {
      if (ex instanceof AdminWriteFailedError) {
        return { Success: false, ErrorMessage: ex.message };
      }
      throw ex;
    }
  }
}

const COMPLIANCE_BLOCKED_SQL_PREDICATE =
  "(ComplianceDecision IS NOT NULL AND (LOWER(ComplianceDecision) = 'blocked' OR LOWER(ComplianceDecision) LIKE '%\"decision\":\"blocked\"%' OR LOWER(ComplianceDecision) LIKE '%\"decision\": \"blocked\"%'))";

function clampAggregateWindowHours(raw: number | undefined): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
    return DEFAULT_LOG_AGGREGATE_WINDOW_HOURS;
  }
  return Math.min(MAX_LOG_AGGREGATE_WINDOW_HOURS, Math.max(1, Math.round(raw)));
}

function normalizeUniqueIds(raw: string[] | undefined, maxCount: number): string[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    return [];
  }
  const seen = new UUIDSet();
  const out: string[] = [];
  for (const id of raw) {
    const trimmed = typeof id === 'string' ? id.trim() : '';
    if (!trimmed || !IsValidUUID(trimmed)) continue;
    if (seen.Has(trimmed)) continue;
    seen.Add(trimmed);
    out.push(trimmed);
    if (out.length >= maxCount) break;
  }
  return out;
}

function buildTrendBucketRanges(
  windowStart: Date,
  now: Date,
  windowHours: number,
): Array<{ Start: Date; End: Date }> {
  const ranges: Array<{ Start: Date; End: Date }> = [];
  const hourly = windowHours <= DEFAULT_LOG_AGGREGATE_WINDOW_HOURS;
  const current = new Date(windowStart);
  if (hourly) {
    current.setUTCMinutes(0, 0, 0);
  } else {
    current.setUTCHours(0, 0, 0, 0);
  }
  const stepMs = hourly ? AGGREGATE_MS_PER_HOUR : AGGREGATE_MS_PER_DAY;
  while (current <= now) {
    const start = new Date(current);
    const end = new Date(start.getTime() + stepMs);
    ranges.push({ Start: start, End: end });
    if (hourly) {
      current.setUTCHours(current.getUTCHours() + 1);
    } else {
      current.setUTCDate(current.getUTCDate() + 1);
    }
  }
  return ranges;
}

function countQuery(entityName: string, extraFilter: string): RunViewParams {
  return {
    EntityName: entityName,
    ExtraFilter: extraFilter,
    ResultType: 'count_only',
  };
}

function readCount(results: ReadonlyArray<{ Success: boolean; TotalRowCount?: number }>, index: number): number {
  const res = results[index];
  return res?.Success ? (res.TotalRowCount ?? 0) : 0;
}

function findFailedRunView(
  results: ReadonlyArray<{ Success: boolean; ErrorMessage?: string }>,
): { ErrorMessage?: string } | undefined {
  return results.find((r) => !r.Success);
}

/** A KPI aggregate the database provider refused or did not return. */
class KpiAggregateUnavailableError extends Error {}

/** One conditional count: how many of the view's filtered rows satisfy `predicate`. */
function countWhen(alias: string, predicate: string): AggregateExpression {
  return { expression: `SUM(CASE WHEN ${predicate} THEN 1 ELSE 0 END)`, alias };
}

/**
 * The Monitor log KPIs that share the window filter, computed in one pass over the logs through
 * `RunViewParams.Aggregates`. The total is the view's own row count.
 */
const MONITOR_LOG_KPI_AGGREGATES: AggregateExpression[] = [
  countWhen('Outbound', "Direction = 'Sending'"),
  countWhen('OutboundFailed', "Direction = 'Sending' AND Status = 'Failed'"),
  countWhen('Inbound', "Direction = 'Receiving'"),
  countWhen('ComplianceBlocked', COMPLIANCE_BLOCKED_SQL_PREDICATE),
  countWhen('Failed', "Status = 'Failed'"),
  countWhen('FailedComplianceBlocked', `Status = 'Failed' AND ${COMPLIANCE_BLOCKED_SQL_PREDICATE}`),
  countWhen('Sms', "LOWER(CommunicationProviderMessageType) LIKE '%sms%'"),
  countWhen('Push', "(LOWER(CommunicationProviderMessageType) LIKE '%push%' OR LOWER(CommunicationProviderMessageType) LIKE '%expo%')"),
];

/**
 * The Monitor engagement-funnel KPIs, computed in one pass over the activities. `IsMachineEvent` is
 * cast to INT because the provider rewrites `bit = 1` for PostgreSQL booleans only in a view's
 * filter, not inside an aggregate expression; the cast compares the same way on both databases.
 */
const MONITOR_ACTIVITY_KPI_AGGREGATES: AggregateExpression[] = [
  countWhen('MachineEvent', 'CAST(IsMachineEvent AS INT) = 1'),
  countWhen('Delivered', "EventType = 'Delivered'"),
  countWhen('Opened', "EventType = 'Opened' AND CAST(IsMachineEvent AS INT) = 0"),
  countWhen('Clicked', "EventType = 'Clicked' AND CAST(IsMachineEvent AS INT) = 0"),
  countWhen('Unsubscribed', "EventType = 'Unsubscribed'"),
  countWhen('SoftBounce', "EventType = 'Soft Bounce'"),
  countWhen('HardBounce', "EventType = 'Hard Bounce'"),
  countWhen('SpamComplaint', "EventType = 'Spam Complaint'"),
];

/** Index of the log KPI view in the Monitor batch. */
const MONITOR_LOG_KPI_INDEX = 0;
/** Index of the activity KPI view in the Monitor batch. */
const MONITOR_ACTIVITY_KPI_INDEX = 1;
/** Number of fixed KPI views that precede the per-provider and per-bucket counts in the Monitor batch. */
const MONITOR_KPI_VIEW_COUNT = 2;

/**
 * Reads a KPI view's conditional counts by alias. Throws when an aggregate is missing or was
 * refused, so a KPI is never reported as zero because its expression did not run.
 */
function readKpiAggregates(result: RunViewResult<unknown>, expected: AggregateExpression[]): Map<string, number> {
  const byAlias = new Map<string, number>();
  for (const aggregate of expected) {
    const found = result.AggregateResults?.find((r) => r.expression === aggregate.expression);
    if (!found || found.error) {
      throw new KpiAggregateUnavailableError(found?.error || `Aggregate '${aggregate.alias}' was not computed`);
    }
    // SUM over no rows is NULL, and PostgreSQL returns a bigint SUM as a string.
    byAlias.set(aggregate.alias ?? aggregate.expression, Number(found.value ?? 0) || 0);
  }
  return byAlias;
}

/** The time window, filters and groupings one Monitor aggregate request covers. */
interface MonitorAggregateScope {
  WindowStart: Date;
  LogFilter: string;
  ActivityFilter: string;
  DryRunClause: string;
  ProviderIDs: string[];
  BucketRanges: Array<{ Start: Date; End: Date }>;
}

function buildMonitorAggregateScope(input: CommsGetLogAggregatesInput): MonitorAggregateScope {
  const windowHours = clampAggregateWindowHours(input.WindowHours);
  const now = new Date();
  const windowStart = new Date(now.getTime() - windowHours * AGGREGATE_MS_PER_HOUR);
  const windowStartIso = EscapeSQLString(windowStart.toISOString());
  const dryRunClause = input.IncludeDryRun ? '' : ' AND IsDryRun = 0';
  return {
    WindowStart: windowStart,
    LogFilter: `MessageDate >= '${windowStartIso}'${dryRunClause}`,
    ActivityFilter: `OccurredAt >= '${windowStartIso}'`,
    DryRunClause: dryRunClause,
    ProviderIDs: normalizeUniqueIds(input.ProviderIDs, MAX_AGGREGATE_PROVIDER_IDS),
    BucketRanges: buildTrendBucketRanges(windowStart, now, windowHours),
  };
}

/**
 * The Monitor batch: the two KPI views, then a (total, failed) count pair per provider, then a
 * (total, failed) count pair per trend bucket. `RunViewParams.Aggregates` has no GROUP BY, so the
 * per-provider and per-bucket numbers stay as `count_only` views.
 */
function buildMonitorAggregateQueries(scope: MonitorAggregateScope): RunViewParams[] {
  const queries: RunViewParams[] = [
    { ...countQuery('MJ: Communication Logs', scope.LogFilter), Aggregates: MONITOR_LOG_KPI_AGGREGATES },
    { ...countQuery('MJ: Communication Activities', scope.ActivityFilter), Aggregates: MONITOR_ACTIVITY_KPI_AGGREGATES },
  ];
  for (const providerId of scope.ProviderIDs) {
    const providerFilter = `${scope.LogFilter} AND CommunicationProviderID = '${EscapeSQLString(providerId)}'`;
    queries.push(
      countQuery('MJ: Communication Logs', providerFilter),
      countQuery('MJ: Communication Logs', `${providerFilter} AND Status = 'Failed'`),
    );
  }
  for (const range of scope.BucketRanges) {
    const startIso = EscapeSQLString(range.Start.toISOString());
    const endIso = EscapeSQLString(range.End.toISOString());
    const rangeFilter = `MessageDate >= '${startIso}' AND MessageDate < '${endIso}'${scope.DryRunClause}`;
    queries.push(
      countQuery('MJ: Communication Logs', rangeFilter),
      countQuery('MJ: Communication Logs', `${rangeFilter} AND Status = 'Failed'`),
    );
  }
  return queries;
}

function mapMonitorKpis(
  results: RunViewResult<unknown>[],
): Pick<CommsGetLogAggregatesOutput, 'MonitorMetrics' | 'ChannelVolume'> {
  const totalLogs = readCount(results, MONITOR_LOG_KPI_INDEX);
  const logs = readKpiAggregates(results[MONITOR_LOG_KPI_INDEX], MONITOR_LOG_KPI_AGGREGATES);
  const activities = readKpiAggregates(results[MONITOR_ACTIVITY_KPI_INDEX], MONITOR_ACTIVITY_KPI_AGGREGATES);
  const kpi = (source: Map<string, number>, alias: string): number => source.get(alias) ?? 0;
  const smsCount = kpi(logs, 'Sms');
  const pushCount = kpi(logs, 'Push');
  return {
    MonitorMetrics: {
      OutboundCount: kpi(logs, 'Outbound'),
      OutboundFailedCount: kpi(logs, 'OutboundFailed'),
      InboundCount: kpi(logs, 'Inbound'),
      ComplianceBlockedCount: kpi(logs, 'ComplianceBlocked'),
      ProviderFailedCount: Math.max(0, kpi(logs, 'Failed') - kpi(logs, 'FailedComplianceBlocked')),
      TotalActivityCount: readCount(results, MONITOR_ACTIVITY_KPI_INDEX),
      MachineEventCount: kpi(activities, 'MachineEvent'),
      DeliveredCount: kpi(activities, 'Delivered'),
      OpenedCount: kpi(activities, 'Opened'),
      ClickedCount: kpi(activities, 'Clicked'),
      UnsubscribedCount: kpi(activities, 'Unsubscribed'),
      SoftBounceCount: kpi(activities, 'SoftBounce'),
      HardBounceCount: kpi(activities, 'HardBounce'),
      SpamComplaintCount: kpi(activities, 'SpamComplaint'),
    },
    ChannelVolume: {
      EmailCount: Math.max(0, totalLogs - smsCount - pushCount),
      SmsCount: smsCount,
      PushCount: pushCount,
      TotalCount: totalLogs,
    },
  };
}

async function executeMonitorLogAggregates(
  input: CommsGetLogAggregatesInput,
  provider: IMetadataProvider,
  user: UserInfo,
): Promise<CommsGetLogAggregatesOutput> {
  const scope = buildMonitorAggregateScope(input);
  const rv = RunView.FromMetadataProvider(provider);
  const results = await rv.RunViews(buildMonitorAggregateQueries(scope), user);
  const failed = findFailedRunView(results);
  if (failed) {
    return {
      Success: false,
      Scope: 'Monitor',
      ErrorMessage: failed.ErrorMessage || 'Failed to compute monitor log aggregates',
    };
  }

  let kpis: ReturnType<typeof mapMonitorKpis>;
  try {
    kpis = mapMonitorKpis(results);
  } catch (ex) {
    if (!(ex instanceof KpiAggregateUnavailableError)) throw ex;
    return { Success: false, Scope: 'Monitor', ErrorMessage: `Failed to compute monitor log aggregates: ${ex.message}` };
  }

  const bucketOffset = MONITOR_KPI_VIEW_COUNT + scope.ProviderIDs.length * 2;
  return {
    Success: true,
    Scope: 'Monitor',
    WindowStartISO: scope.WindowStart.toISOString(),
    ...kpis,
    TrendBuckets: scope.BucketRanges.map((range, i) => ({
      TimestampISO: range.Start.toISOString(),
      TotalCount: readCount(results, bucketOffset + i * 2),
      FailedCount: readCount(results, bucketOffset + i * 2 + 1),
    })),
    ProviderAggregates: scope.ProviderIDs.map((providerId, i) => ({
      ProviderID: providerId,
      SentCount: readCount(results, MONITOR_KPI_VIEW_COUNT + i * 2),
      FailedCount: readCount(results, MONITOR_KPI_VIEW_COUNT + i * 2 + 1),
      EventCount: 0,
    })),
  };
}

async function executeProviderLogAggregates(
  input: CommsGetLogAggregatesInput,
  provider: IMetadataProvider,
  user: UserInfo,
): Promise<CommsGetLogAggregatesOutput> {
  const windowHours = clampAggregateWindowHours(input.WindowHours);
  const windowStart = new Date(Date.now() - windowHours * AGGREGATE_MS_PER_HOUR);
  const windowStartIso = EscapeSQLString(windowStart.toISOString());
  const providerIds = normalizeUniqueIds(input.ProviderIDs, MAX_AGGREGATE_PROVIDER_IDS);

  if (providerIds.length === 0) {
    return {
      Success: true,
      Scope: 'Providers',
      WindowStartISO: windowStart.toISOString(),
      ProviderAggregates: [],
    };
  }

  const queries: RunViewParams[] = [];
  for (const providerId of providerIds) {
    const escaped = EscapeSQLString(providerId);
    queries.push(
      countQuery('MJ: Communication Logs', `MessageDate >= '${windowStartIso}' AND CommunicationProviderID = '${escaped}'`),
      countQuery(
        'MJ: Communication Logs',
        `MessageDate >= '${windowStartIso}' AND CommunicationProviderID = '${escaped}' AND Status = 'Failed'`,
      ),
      countQuery(
        'MJ: Communication Provider Events',
        `ReceivedAt >= '${windowStartIso}' AND CommunicationProviderID = '${escaped}'`,
      ),
    );
  }

  const rv = RunView.FromMetadataProvider(provider);
  const results = await rv.RunViews(queries, user);
  const failed = findFailedRunView(results);
  if (failed) {
    return {
      Success: false,
      Scope: 'Providers',
      ErrorMessage: failed.ErrorMessage || 'Failed to compute provider log aggregates',
    };
  }
  const providerAggregates: CommsProviderLogAggregate[] = providerIds.map((providerId, i) => ({
    ProviderID: providerId,
    SentCount: readCount(results, i * 3),
    FailedCount: readCount(results, i * 3 + 1),
    EventCount: readCount(results, i * 3 + 2),
  }));

  return {
    Success: true,
    Scope: 'Providers',
    WindowStartISO: windowStart.toISOString(),
    ProviderAggregates: providerAggregates,
  };
}

async function executeRunLogAggregates(
  input: CommsGetLogAggregatesInput,
  provider: IMetadataProvider,
  user: UserInfo,
): Promise<CommsGetLogAggregatesOutput> {
  const runIds = normalizeUniqueIds(input.RunIDs, MAX_AGGREGATE_RUN_IDS);
  if (runIds.length === 0) {
    return {
      Success: true,
      Scope: 'Runs',
      RunAggregates: [],
    };
  }

  const queries: RunViewParams[] = [];
  for (const runId of runIds) {
    const escaped = EscapeSQLString(runId);
    queries.push(
      countQuery('MJ: Communication Logs', `CommunicationRunID = '${escaped}'`),
      countQuery('MJ: Communication Logs', `CommunicationRunID = '${escaped}' AND Status = 'Complete'`),
      countQuery('MJ: Communication Logs', `CommunicationRunID = '${escaped}' AND Status = 'Failed'`),
      countQuery('MJ: Communication Logs', `CommunicationRunID = '${escaped}' AND Status IN ('Pending', 'In-Progress')`),
    );
  }

  const rv = RunView.FromMetadataProvider(provider);
  const results = await rv.RunViews(queries, user);
  const failed = findFailedRunView(results);
  if (failed) {
    return {
      Success: false,
      Scope: 'Runs',
      ErrorMessage: failed.ErrorMessage || 'Failed to compute run log aggregates',
    };
  }
  const runAggregates: CommsRunLogAggregate[] = runIds.map((runId, i) => ({
    RunID: runId,
    Total: readCount(results, i * 4),
    Complete: readCount(results, i * 4 + 1),
    Failed: readCount(results, i * 4 + 2),
    Pending: readCount(results, i * 4 + 3),
  }));

  return {
    Success: true,
    Scope: 'Runs',
    RunAggregates: runAggregates,
  };
}

/** Server implementation of `Communications.GetLogAggregates`. */
@RegisterClass(BaseRemotableOperation, COMMS_GET_LOG_AGGREGATES_KEY)
export class CommsGetLogAggregatesServerOperation extends CommunicationsGetLogAggregatesOperation {
  protected override async Authorize(
    _input: CommsGetLogAggregatesInput,
    user: UserInfo,
    context?: RemoteOpServerContext,
  ): Promise<boolean> {
    assertCommsAdmin(user, context?.provider);
    return true;
  }

  protected override async InternalExecute(
    input: CommsGetLogAggregatesInput,
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<CommsGetLogAggregatesOutput> {
    switch (input.Scope) {
      case 'Monitor':
        return executeMonitorLogAggregates(input, provider, user);
      case 'Providers':
        return executeProviderLogAggregates(input, provider, user);
      case 'Runs':
        return executeRunLogAggregates(input, provider, user);
      default:
        return {
          Success: false,
          Scope: 'Monitor',
          ErrorMessage: `Unsupported Scope '${String(input.Scope)}'. Expected 'Monitor', 'Providers', or 'Runs'.`,
        };
    }
  }
}

export function LoadCommsAdminOperations(): void {
  // Ensures bundler retains @RegisterClass side effects for all Communications Admin operations.
}

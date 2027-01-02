import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  BaseCommunicationPrincipal,
  BaseCommunicationProvider,
  BaseCommunicationSender,
  BlockedRecipient,
  CommunicationEngineBase,
  CommunicationJsonObject,
  ComplianceGateResult,
  ComplianceObligations,
  DelegatedSenderTokenResolver,
  DeliveryGuarantee,
  EnforcementMode,
  EvaluateEligibilityParams,
  EvaluateEligibilityResult,
  ExternalConsentBridgeDecision,
  ExternalConsentEvalContext,
  Message,
  MessageClass,
  MessagePayload,
  PrincipalAttributes,
  PrincipalEligibilityContext,
  PrincipalEligibilityDecision,
  PrincipalEligibilityErrorKind,
  PrincipalMessageContext,
  PrincipalRecordRef,
  ProviderCredentialsBase,
  RecipientSendTarget,
  ResolvedEndpoint,
  SendableRecipient,
  SendingEnvelope,
  RunChunkPosition,
  SendToPrincipalsParams,
  SendRecipientOutcome,
  StructuredAgentPayload,
  CommunicationSendResult,
} from '@memberjunction/communication-types';
import { AuthorizationEvaluator, EntityInfo, EntityPermissionType, HasRegisteredVisibilityRule, IMetadataProvider, LogError, Metadata, ProjectEntityValuesForUser, ResolveVisibility, RunView, UserInfo, WellKnownUserSource } from '@memberjunction/core';
import type {
  MJCommunicationEndpointEntity,
  MJCommunicationEndpointEntity_ICommunicationAgentEndpointMetadata,
  MJCommunicationLogEntity,
  MJCommunicationPreferenceEntity,
  MJCommunicationPrincipalEntity,
  MJCommunicationPrincipalPreferenceEntity,
  MJCommunicationRunChunkEntity,
  MJCommunicationRunEntity,
  MJCommunicationSenderEntity,
  MJCommunicationSenderPermissionEntity,
  MJCommunicationSenderTypeEntity,
  MJCommunicationSendingDomainEntity,
  MJCommunicationSuppressionEntity,
} from '@memberjunction/core-entities';
import {
  BrandKitEngine,
  type IBrandEditorialVoice,
  type IBrandKitAssetSnapshotItem,
  type IBrandKitConfiguration,
  type IBrandVersionStyle,
  type IBrandWebTokens,
  type MJBrandEntity,
  type MJBrandKitAssetEntity,
  type MJBrandKitEntity,
  type MJBrandKitVersionEntity,
  type ResolvedBrandKit,
} from '@memberjunction/core-entities';
import { EscapeSQLString, IndexByUUID, IsValidUUID, MJGlobal, NormalizeUUID, UUIDSet, UUIDsEqual, UserScopedCacheKey } from '@memberjunction/global';
import { CredentialEngine } from '@memberjunction/credentials';
import { ProcessedMessageServer } from './BaseProvider';
import { RenderPayloadTemplate, TEMPLATE_RENDER_FAILED_REASON } from './PayloadTemplateRenderer';
import {
  AssertNoFatalPrincipalEligibilityError,
  EvaluatePrincipalEligibilityBatch,
  FormatPrincipalEligibilityErrorDetail,
  PRINCIPAL_ELIGIBILITY_ERROR_DETAIL,
  type PrincipalEligibilityEntityError,
} from './PrincipalEligibility';
import { CreatePrincipalDriver, PrincipalDriverClass } from './PrincipalDriver';
import { ComplianceGate } from './compliance/ComplianceGate';
import {
  ConsentBridgeDiscoveryCache,
  EvaluateConsentBridges,
  EvaluateConsentBridgesBatch,
} from './ConsentService';
import { JurisdictionResolver } from './compliance/JurisdictionResolver';
import {
  BuildPrincipalRecordIdSqlFilter,
  BuildPrincipalRecordIdSqlInList,
  ComputeEndpointHash,
  NormalizeEndpointAddress,
  NormalizePrincipalRecordID,
  PrincipalRecordKey,
} from './DefaultCommunicationPrincipal';

/**
 * Settings for the compliance-gated send pipeline, applied with
 * `CommunicationEngine.Instance.ConfigureDispatch()`. MJServer sets `BaseTrackingURL`,
 * `TrackingHMACSecret` and `EnqueueWork` at startup.
 */
export interface CommunicationDispatchConfig {
  /** Recipients per `comms.dispatch` work item. Defaults to 50. */
  ChunkSize?: number;
  /**
   * A send with more recipients than this is handed to the work queue when `EnqueueWork` is set.
   * Defaults to 100.
   */
  AsyncThreshold?: number;
  /**
   * Public base URL of the `/comms` routes, used to build unsubscribe, open-pixel and
   * click-tracking links. May or may not end in `/comms`. When unset, links are relative
   * (`/comms/...`) and will not work in an email.
   */
  BaseTrackingURL?: string;
  /**
   * Secret that signs click-tracking links. Falls back to the `MJ_COMMS_HMAC_SECRET` environment
   * variable. When neither is set, links are not rewritten.
   */
  TrackingHMACSecret?: string;
  /** Enforcement mode for senders that have none of their own. Defaults to `'Enforce'`. */
  InstanceEnforcementMode?: EnforcementMode;
  /** Publishes a work item. When unset, every send runs inline in the calling process. */
  EnqueueWork?: (
    taskType: 'comms.dispatch' | 'comms.send',
    payload: Record<string, unknown>,
  ) => Promise<void>;
  /**
   * Resolves per-user delegated OAuth tokens for envelopes carrying `Envelope.DelegatedSender`.
   * When unset, any send specifying `DelegatedSender` fails closed rather than falling back to
   * organization credentials.
   */
  ResolveDelegatedToken?: DelegatedSenderTokenResolver;
  /**
   * Per-bridge timeout in milliseconds for `BaseCommunicationConsentBridge.EvaluateExternalConsent`.
   * Defaults to `DEFAULT_BRIDGE_EVAL_TIMEOUT_MS` (5,000 ms); timed-out bridges fail closed (`Opted Out`).
   */
  BridgeEvalTimeoutMs?: number;
}

/** Reserved `ComplianceDecision` key marking logs created by a delegated send so they can never be re-claimed or replayed. */
const DELEGATED_SENDER_DECISION_KEY = 'DelegatedSender';

/** Per-send delegated mailbox state resolved once before dispatching recipients. */
interface ResolvedDelegatedSendContext {
  FromEmail: string;
  FromName?: string;
  UserID: string;
  ConnectedAccountID: string;
  SaveToSentItems: boolean;
}

/** Delegated OAuth credential shape accepted by providers supporting per-user delegated sends (MS Graph, Gmail). */
interface DelegatedProviderCredentials extends ProviderCredentialsBase {
  delegatedAccessToken: string;
  allowDelegatedSend: boolean;
  disableEnvironmentFallback: true;
}

/**
 * The parts of a message that principal hooks must not change. Frozen before the hooks run and
 * hashed before and after.
 */
export interface ProtectedComplianceSnapshot {
  /** Sender address: the sender's `FromEmail`, else `FromPhone`. */
  From: string;
  /** Recipient address (the endpoint's normalized value). */
  To: string;
  /** `List-Unsubscribe` header value, when the one-click header is required. */
  ListUnsubscribe?: string;
  /** `List-Unsubscribe-Post` header value, when the one-click header is required. */
  ListUnsubscribePost?: string;
  /** HTML compliance footer, when a footer link or postal address is required. */
  FooterHTML?: string;
  /** Plain-text compliance footer. */
  FooterText?: string;
  /** `MJ: Communication Logs` ID of the message. */
  LogID: string;
}

const DEFAULT_CHUNK_SIZE = 50; // recipients per queued comms.dispatch chunk when CommunicationDispatchConfig.ChunkSize is unset
const DEFAULT_ASYNC_THRESHOLD = 100; // recipient count above which a send is queued in chunks, when CommunicationDispatchConfig.AsyncThreshold is unset

/**
 * Returns the hex HMAC-SHA256 of `trackingToken + ':' + targetUrl`. This is the `sig` parameter of
 * a click-tracking link.
 */
export function ComputeTrackingSignature(
  trackingToken: string,
  targetUrl: string,
  secret: string,
): string {
  return createHmac('sha256', secret)
    .update(`${trackingToken}:${targetUrl}`, 'utf8')
    .digest('hex');
}

/** Checks a click-tracking signature in constant time. */
export function VerifyTrackingSignature(
  trackingToken: string,
  targetUrl: string,
  signature: string,
  secret: string,
): boolean {
  const expected = ComputeTrackingSignature(trackingToken, targetUrl, secret);
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(signature, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * What an open-pixel signature signs in place of a click target. It is not an `http(s)` URL, so an
 * open signature can never pass as a click signature for the same tracking token.
 */
const OPEN_PIXEL_SIGNATURE_SCOPE = 'open';

/**
 * Returns the `sig` parameter of an open-pixel URL: the hex HMAC-SHA256 of
 * `trackingToken + ':open'`. With it the `/comms/open` route can tell a pixel this system issued
 * from a guessed token without reading the database.
 */
export function ComputeOpenPixelSignature(trackingToken: string, secret: string): string {
  return ComputeTrackingSignature(trackingToken, OPEN_PIXEL_SIGNATURE_SCOPE, secret);
}

/** Checks an open-pixel signature in constant time. */
export function VerifyOpenPixelSignature(
  trackingToken: string,
  signature: string,
  secret: string,
): boolean {
  return VerifyTrackingSignature(trackingToken, OPEN_PIXEL_SIGNATURE_SCOPE, signature, secret);
}

function buildCommsRouteUrl(baseUrl: string, subpath: string): string {
  let end = baseUrl.length;
  while (end > 0 && baseUrl.charCodeAt(end - 1) === 47) {
    end--;
  }
  const cleanBase = baseUrl.slice(0, end);
  if (!cleanBase) {
    return `/comms${subpath}`;
  }
  return cleanBase.endsWith('/comms')
    ? `${cleanBase}${subpath}`
    : `${cleanBase}/comms${subpath}`;
}

/**
 * Longest tracked link `RewriteLinksForTracking` will produce. The target travels inside the
 * tracked link, so the tracked link is always the longer of the two. Past this length links fail
 * in practice: some mail clients cap links near 2,000 characters, proxies reject long request
 * lines, and `MJ: Communication Activities.TargetURL` holds 2,000 characters.
 */
export const MAX_TRACKED_LINK_LENGTH = 2000;

/**
 * Rewrites every absolute `http(s)` link in `<a href>` tags to
 * `<baseUrl>/comms/click/<trackingToken>?u=<target>&sig=<signature>`. Links listed in
 * `excludedUrls` (the unsubscribe and preference-center links) are left as they are, and so is a
 * link whose tracked form would be longer than `MAX_TRACKED_LINK_LENGTH`: it still works for the
 * recipient, but its clicks are not recorded.
 */
export function RewriteLinksForTracking(
  html: string,
  trackingToken: string,
  secret: string,
  baseUrl: string = '',
  excludedUrls: ReadonlyArray<string> = [],
): string {
  const excluded = new Set(excludedUrls.filter(Boolean));
  const lower = html.toLowerCase();
  const out: string[] = [];
  let pos = 0;

  while (pos < html.length) {
    const idx = lower.indexOf('<a', pos);
    if (idx === -1) {
      out.push(html.slice(pos));
      break;
    }

    const afterTag = lower[idx + 2];
    if (afterTag !== undefined && !/\s|>/.test(afterTag)) {
      out.push(html.slice(pos, idx + 2));
      pos = idx + 2;
      continue;
    }

    const closeIdx = html.indexOf('>', idx + 2);
    if (closeIdx === -1) {
      out.push(html.slice(pos));
      break;
    }

    out.push(html.slice(pos, idx));
    const attrs = html.slice(idx + 2, closeIdx);
    const updatedAttrs = attrs.replace(
      /\bhref\s*=\s*(["'])(https?:\/\/[^"']+)\1/i,
      (hrefMatch: string, quote: string, url: string) => {
        const decodedUrl = url.replace(/&amp;/gi, '&');
        if (excluded.has(decodedUrl) || excluded.has(url)) {
          return hrefMatch;
        }
        const sig = ComputeTrackingSignature(trackingToken, decodedUrl, secret);
        const tracked = `${buildCommsRouteUrl(baseUrl, `/click/${trackingToken}`)}?u=${encodeURIComponent(decodedUrl)}&sig=${sig}`;
        if (tracked.length > MAX_TRACKED_LINK_LENGTH) {
          return hrefMatch;
        }
        return `href=${quote}${tracked}${quote}`;
      },
    );
    out.push(`<a${updatedAttrs}>`);
    pos = closeIdx + 1;
  }

  return out.join('');
}

/**
 * Adds the 1x1 open-tracking image (`<baseUrl>/comms/open/<trackingToken>.gif?sig=<signature>`)
 * before `</body>`, or at the end when there is no body tag. The signature is left off when no
 * `secret` is given; the route then has to look the token up before it records the open.
 */
export function InjectOpenPixel(
  html: string,
  trackingToken: string,
  baseUrl: string = '',
  secret: string = '',
): string {
  const signature = secret ? `?sig=${ComputeOpenPixelSignature(trackingToken, secret)}` : '';
  const pixel = `<img src="${buildCommsRouteUrl(baseUrl, `/open/${trackingToken}.gif`)}${signature}" width="1" height="1" alt="" style="display:none;" />`;
  if (/<\/body>/i.test(html)) {
    return html.replace(/<\/body>/i, () => `${pixel}</body>`);
  }
  return `${html}${pixel}`;
}

/**
 * Returns the SHA-256 hex digest of a snapshot's canonical JSON, used to detect a change to the
 * protected elements.
 */
export function ComputeProtectedElementsHash(snapshot: ProtectedComplianceSnapshot): string {
  const canonical = JSON.stringify({
    From: snapshot.From,
    To: snapshot.To,
    ListUnsubscribe: snapshot.ListUnsubscribe ?? null,
    ListUnsubscribePost: snapshot.ListUnsubscribePost ?? null,
    FooterHTML: snapshot.FooterHTML ?? null,
    FooterText: snapshot.FooterText ?? null,
    LogID: snapshot.LogID,
  });
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

/** How long senders, sender ancestry, sender template context and preferences are cached, in milliseconds. */
const CACHE_TTL_MS = 60_000;

/**
 * How far forward `ProcessDueScheduledLogs` moves `ScheduledAt` when re-deferring an Agent-owner
 * message whose owner principal driver is not registered on this server, so stuck rows do not
 * starve later due logs on every sweep.
 */
const UNREGISTERED_OWNER_DRIVER_REDEFER_DELAY_MS = 5 * CACHE_TTL_MS;

/**
 * `CommunicationSendResult.ErrorMessage` when a send names no usable sender: the envelope's
 * `SenderID` does not resolve to an active sender, or it is omitted and no active default exists.
 */
export const SENDER_NOT_FOUND_ERROR = 'Sender not found';

interface CachedSenderTemplateContext {
  value: Record<string, unknown>;
  senderIds: string[];
  linkedVersionIds: string[];
  linkedBrandIds: string[];
  linkedAssetIdsByKit: Array<{ brandKitId: string; assetIds: string[] }>;
  expiresAt: number;
}

interface ProviderScopedSenderCaches {
  senderCache: Map<string, { value: MJCommunicationSenderEntity; expiresAt: number }>;
  senderAncestryCache: Map<string, { value: MJCommunicationSenderEntity[]; expiresAt: number }>;
  senderTemplateCtxCache: Map<string, CachedSenderTemplateContext>;
  preferenceCache: Map<string, { value: MJCommunicationPreferenceEntity; expiresAt: number }>;
}

function createEmptySenderCaches(): ProviderScopedSenderCaches {
  return {
    senderCache: new Map(),
    senderAncestryCache: new Map(),
    senderTemplateCtxCache: new Map(),
    preferenceCache: new Map(),
  };
}

/** The columns of a principal that decide which driver handles its messages. */
type PrincipalDriverRow = Pick<MJCommunicationPrincipalEntity, 'ID' | 'EntityID' | 'Status' | 'DriverClass'>;

/**
 * The compliance-gated send pipeline behind `CommunicationEngine.Send()`, `EvaluateEligibility()` and
 * `ResolveEndpoints()`: resolves endpoints, runs the compliance gate, writes the log, adds the
 * protected compliance elements and tracking, and dispatches inline or through the work queue. Use
 * it through `CommunicationEngine.Instance`; the engine owns the configured instance.
 */
export class CommunicationSendService {
  private config: CommunicationDispatchConfig = {};
  private providerCaches = new WeakMap<IMetadataProvider, ProviderScopedSenderCaches>();
  private defaultCaches: ProviderScopedSenderCaches = createEmptySenderCaches();
  /** Entities already logged as having no principal driver here, so the sweep does not repeat it every minute. */
  private readonly missingPrincipalDriverLogged = new UUIDSet();

  private getProviderCaches(provider: IMetadataProvider | undefined = this.getMetadataProvider()): ProviderScopedSenderCaches {
    if (!provider) {
      return this.defaultCaches;
    }
    let caches = this.providerCaches.get(provider);
    if (!caches) {
      caches = createEmptySenderCaches();
      this.providerCaches.set(provider, caches);
    }
    return caches;
  }

  private getMetadataProvider(): IMetadataProvider | undefined {
    return CommunicationEngineBase.Instance.ProviderToUse ?? Metadata.Provider ?? undefined;
  }

  /** Merges settings into the current configuration and clears the sender and preference caches. */
  public Configure(config: CommunicationDispatchConfig): void {
    this.config = { ...this.config, ...config };
    this.ClearCache();
  }

  /** The configured public `/comms` base URL used for tracking, unsubscribe, and preview links. */
  public get BaseTrackingURL(): string | undefined {
    return this.config.BaseTrackingURL;
  }

  /**
   * Drops the 60-second caches of senders, sender ancestry, sender template context and
   * preferences. Call it after changing those rows when the change must apply at once.
   */
  public ClearCache(): void {
    this.providerCaches = new WeakMap<IMetadataProvider, ProviderScopedSenderCaches>();
    this.defaultCaches.senderCache.clear();
    this.defaultCaches.senderAncestryCache.clear();
    this.defaultCaches.senderTemplateCtxCache.clear();
    this.defaultCaches.preferenceCache.clear();
  }

  /**
   * Batch-checks principal eligibility via {@link EvaluatePrincipalEligibilityBatch}.
   * Returns both matched decisions and per-entity errors (never crashing unrelated entity groups).
   */
  private async checkPrincipalEligibility(
    records: PrincipalRecordRef[],
    context: PrincipalEligibilityContext,
    contextUser: UserInfo,
    metadataProvider: IMetadataProvider,
  ): Promise<{
    Decisions: Map<string, PrincipalEligibilityDecision>;
    EntityErrors: Map<string, PrincipalEligibilityEntityError>;
  }> {
    return EvaluatePrincipalEligibilityBatch(records, context, contextUser, metadataProvider, {
      EnsureEngineLoaded: false,
    });
  }

  /**
   * Resolves endpoints for principal records by calling each entity's principal driver. Returns a
   * map keyed by `<EntityID lower-cased>:<RecordID>`.
   */
  public async ResolveEndpoints(
    records: PrincipalRecordRef[],
    channelID: string,
    contextUser: UserInfo,
  ): Promise<Map<string, ResolvedEndpoint[]>> {
    const out = new Map<string, ResolvedEndpoint[]>();
    if (records.length === 0) return out;

    const byEntity = new Map<string, PrincipalRecordRef[]>();
    for (const ref of records) {
      const key = ref.EntityID.toLowerCase();
      const list = byEntity.get(key) ?? [];
      list.push(ref);
      byEntity.set(key, list);
    }

    for (const group of byEntity.values()) {
      const driver = CreatePrincipalDriver(group[0].EntityID);
      if (!driver) continue;
      const resolved = await driver.ResolveEndpoints(group, channelID, contextUser);
      for (const [k, v] of resolved.entries()) {
        out.set(k, v);
      }
    }

    return out;
  }

  /**
   * Runs the compliance gate for each recipient without sending or writing a log. Endpoint rows may
   * be created as a side effect of endpoint resolution.
   */
  public async EvaluateEligibility(
    params: EvaluateEligibilityParams,
    contextUser: UserInfo,
  ): Promise<EvaluateEligibilityResult> {
    const metadataProvider = this.getMetadataProvider();
    const capturedSenderTypes = this.captureSenderTypesForProvider(metadataProvider);
    const sender = await this.resolveSender(params.Envelope.SenderID, contextUser, metadataProvider);
    if (!sender) {
      return {
        Sendable: [],
        Blocked: params.Recipients.map((r) => ({
          Principal: r.Principal,
          Reason: 'SenderNotFound',
          Detail: 'No active sender found for envelope',
        })),
      };
    }

    const senderChain = await this.loadSenderAncestry(sender, contextUser, metadataProvider);
    const senderTemplateContext = await this.resolveSenderTemplateContext(
      senderChain,
      contextUser,
      metadataProvider,
      capturedSenderTypes,
    );
    const preference = params.Envelope.PreferenceID
      ? await this.loadPreference(params.Envelope.PreferenceID, contextUser, metadataProvider)
      : undefined;

    const principalRefs = params.Recipients.map((r) => r.Principal).filter(
      (p): p is PrincipalRecordRef => Boolean(p),
    );
    const eligibilityContext: PrincipalEligibilityContext = {
      ChannelID: params.Envelope.ChannelID,
      SenderID: sender.ID,
      PreferenceID: params.Envelope.PreferenceID,
      MessageClass: params.Envelope.MessageClass,
    };

    // Check principal eligibility BEFORE endpoint resolution, attribute/jurisdiction loading,
    // consent bridges, and compliance gate evaluation so ineligible principals create zero
    // endpoints, trigger zero bridge reads, and hard-block across Enforce/Shadow/Off modes.
    const eligibilityResult = await this.checkPrincipalEligibility(
      principalRefs,
      eligibilityContext,
      contextUser,
      metadataProvider,
    );
    const eligibilityMap = eligibilityResult.Decisions;
    const eligibilityEntityErrors = eligibilityResult.EntityErrors;
    const blockedEligibilityByIndex = new Map<
      number,
      { Reason: string; Detail: string; EligibilityErrorKind?: PrincipalEligibilityErrorKind }
    >();
    const eligibleRecipients: EvaluateEligibilityParams['Recipients'] = [];
    const eligiblePrincipalRefs: PrincipalRecordRef[] = [];
    for (let i = 0; i < params.Recipients.length; i++) {
      const rec = params.Recipients[i];
      if (rec.Principal) {
        const entityErr = eligibilityEntityErrors.get(rec.Principal.EntityID.toLowerCase());
        if (entityErr) {
          blockedEligibilityByIndex.set(i, {
            Reason: 'PrincipalEligibilityError',
            Detail: FormatPrincipalEligibilityErrorDetail(entityErr),
            EligibilityErrorKind: entityErr.Kind,
          });
          continue;
        }
        const dec = eligibilityMap.get(PrincipalRecordKey(rec.Principal, metadataProvider));
        if (dec && !dec.Eligible) {
          blockedEligibilityByIndex.set(i, {
            Reason: 'PrincipalIneligible',
            Detail: dec.Detail ?? dec.ReasonCode ?? 'Principal is not eligible to receive communications',
          });
          continue;
        }
        eligiblePrincipalRefs.push(rec.Principal);
      }
      eligibleRecipients.push(rec);
    }

    const resolvedMap = await this.ResolveEndpoints(eligiblePrincipalRefs, params.Envelope.ChannelID, contextUser);
    const attrMap = await this.resolveAllAttributes(eligiblePrincipalRefs, contextUser);
    const jurMap = await this.resolveAllJurisdictions(eligiblePrincipalRefs, contextUser);

    const endpointIds = this.collectEndpointIds(resolvedMap, eligibleRecipients);
    const endpointIdSet = new UUIDSet(endpointIds);
    const loadedEndpointIdSet = new UUIDSet();
    const allEndpointEntities: MJCommunicationEndpointEntity[] = [];
    for (const list of resolvedMap.values()) {
      for (const ep of list) {
        if (ep.EndpointEntity && !loadedEndpointIdSet.Has(ep.EndpointEntity.ID)) {
          loadedEndpointIdSet.Add(ep.EndpointEntity.ID);
          allEndpointEntities.push(ep.EndpointEntity);
        }
      }
    }
    const missingResolvedEndpointIds = endpointIds.filter((id) => !loadedEndpointIdSet.Has(id));
    const adHocEndpointMap = await this.batchLoadAdHocEndpoints(
      eligibleRecipients,
      params.Envelope.ChannelID,
      contextUser,
      missingResolvedEndpointIds,
    );
    for (const ep of adHocEndpointMap.values()) {
      if (!loadedEndpointIdSet.Has(ep.ID)) {
        loadedEndpointIdSet.Add(ep.ID);
        allEndpointEntities.push(ep);
      }
      if (!endpointIdSet.Has(ep.ID)) {
        endpointIdSet.Add(ep.ID);
        endpointIds.push(ep.ID);
      }
    }
    for (const list of resolvedMap.values()) {
      for (const ep of list) {
        if (!ep.EndpointEntity) {
          const loaded = adHocEndpointMap.get(ep.CommunicationEndpointID.toLowerCase());
          if (loaded) {
            ep.EndpointEntity = loaded;
          }
        }
      }
    }

    // Collect owning principals of Agent endpoints so owner opt-outs, suppressions, and eligibility
    // are inherited. Check any newly discovered owner principals before consent-bridge evaluation.
    const compliancePrincipals = collectPrincipalsWithAgentOwners(eligiblePrincipalRefs, allEndpointEntities, metadataProvider);
    const checkedPrincipalKeys = new Set<string>(principalRefs.map((p) => PrincipalRecordKey(p, metadataProvider)));
    const uncheckedOwners = compliancePrincipals.filter(
      (p) => !checkedPrincipalKeys.has(PrincipalRecordKey(p, metadataProvider)),
    );
    if (uncheckedOwners.length > 0) {
      const ownerEligibility = await this.checkPrincipalEligibility(
        uncheckedOwners,
        eligibilityContext,
        contextUser,
        metadataProvider,
      );
      for (const [k, v] of ownerEligibility.Decisions.entries()) {
        eligibilityMap.set(k, v);
      }
      for (const [k, v] of ownerEligibility.EntityErrors.entries()) {
        eligibilityEntityErrors.set(k, v);
      }
      for (const owner of uncheckedOwners) {
        checkedPrincipalKeys.add(PrincipalRecordKey(owner, metadataProvider));
      }
    }
    const eligibleCompliancePrincipals = compliancePrincipals.filter((p) => {
      if (eligibilityEntityErrors.has(p.EntityID.toLowerCase())) return false;
      const dec = eligibilityMap.get(PrincipalRecordKey(p, metadataProvider));
      return !(dec && !dec.Eligible);
    });
    const preloadedPrincipalKeys = new Set<string>(eligibleCompliancePrincipals.map((p) => PrincipalRecordKey(p, metadataProvider)));
    const suppressions = await this.loadSuppressions(endpointIds, eligibleCompliancePrincipals, contextUser);
    const loadedSuppressionIds = new UUIDSet(suppressions.map((s) => s.ID));
    const prefMap = preference
      ? await this.loadPrincipalPreferences(eligibleCompliancePrincipals, preference.ID, senderChain, contextUser)
      : new Map<string, MJCommunicationPrincipalPreferenceEntity>();

    const gate = new ComplianceGate(new JurisdictionResolver());
    const sendable: SendableRecipient[] = [];
    const blocked: BlockedRecipient[] = [];
    const now = new Date();

    // Discover registered consent bridges once per EvaluateEligibility/Send call (cached by entity)
    // and evaluate all known eligible recipients/owners concurrently with bounded concurrency.
    const bridgeDiscoveryCache = new ConsentBridgeDiscoveryCache();
    const bridgeEvalContexts: ExternalConsentEvalContext[] = eligibleCompliancePrincipals.map((ref) => ({
      Principal: ref,
      ChannelID: params.Envelope.ChannelID,
      PreferenceID: params.Envelope.PreferenceID,
      SenderID: sender.ID,
      MessageClass: params.Envelope.MessageClass,
      Now: now,
      Provider: metadataProvider,
    }));
    const preEvaluatedBridgeDecisions = await EvaluateConsentBridgesBatch(
      bridgeEvalContexts,
      contextUser,
      {
        DiscoveryCache: bridgeDiscoveryCache,
        TimeoutMs: this.config.BridgeEvalTimeoutMs,
      },
    );

    for (let i = 0; i < params.Recipients.length; i++) {
      const rec = params.Recipients[i];
      const blockedPre = blockedEligibilityByIndex.get(i);
      if (blockedPre) {
        blocked.push({
          Principal: rec.Principal,
          Reason: blockedPre.Reason,
          Detail: blockedPre.Detail,
          ...(blockedPre.EligibilityErrorKind ? { EligibilityErrorKind: blockedPre.EligibilityErrorKind } : {}),
        });
        continue;
      }

      const endpoint = await this.pickEndpointForRecipient(
        rec,
        params.Envelope.ChannelID,
        resolvedMap,
        contextUser,
        adHocEndpointMap,
      );
      if (!endpoint) {
        blocked.push({
          Principal: rec.Principal,
          Reason: 'NoEndpoint',
          Detail: 'No communication endpoint resolved for recipient',
        });
        continue;
      }

      const key = rec.Principal ? PrincipalRecordKey(rec.Principal, metadataProvider) : undefined;
      const attrs = key ? attrMap.get(key) : undefined;
      const jur = key ? jurMap.get(key) : null;
      const pp = key ? prefMap.get(key) : undefined;

      const endpointEntity =
        endpoint.EndpointEntity ??
        adHocEndpointMap.get(endpoint.CommunicationEndpointID.toLowerCase()) ??
        (await this.loadEndpointEntity(endpoint.CommunicationEndpointID, contextUser));
      if (!endpointEntity) {
        blocked.push({ Principal: rec.Principal, Endpoint: endpoint, Reason: 'EndpointNotFound' });
        continue;
      }

      const resolvedEndpoint: ResolvedEndpoint = endpoint.EndpointEntity
        ? endpoint
        : { ...endpoint, EndpointEntity: endpointEntity };

      const ownerPrincipal: PrincipalRecordRef | undefined =
        endpointEntity.EndpointKind === 'Agent' &&
        endpointEntity.OwnerPrincipalEntityID &&
        endpointEntity.OwnerPrincipalRecordID
          ? {
              EntityID: endpointEntity.OwnerPrincipalEntityID,
              RecordID: endpointEntity.OwnerPrincipalRecordID,
            }
          : undefined;
      if (ownerPrincipal) {
        const ownerKey = PrincipalRecordKey(ownerPrincipal, metadataProvider);
        if (!checkedPrincipalKeys.has(ownerKey)) {
          checkedPrincipalKeys.add(ownerKey);
          const ownerEligibility = await this.checkPrincipalEligibility(
            [ownerPrincipal],
            eligibilityContext,
            contextUser,
            metadataProvider,
          );
          for (const [k, v] of ownerEligibility.Decisions.entries()) {
            eligibilityMap.set(k, v);
          }
          for (const [k, v] of ownerEligibility.EntityErrors.entries()) {
            eligibilityEntityErrors.set(k, v);
          }
        }
        const ownerEntityErr = eligibilityEntityErrors.get(ownerPrincipal.EntityID.toLowerCase());
        if (ownerEntityErr) {
          blocked.push({
            Principal: rec.Principal,
            Endpoint: resolvedEndpoint,
            Reason: 'PrincipalEligibilityError',
            Detail: FormatPrincipalEligibilityErrorDetail(ownerEntityErr),
            EligibilityErrorKind: ownerEntityErr.Kind,
          });
          continue;
        }
        const ownerDecision = eligibilityMap.get(ownerKey);
        if (ownerDecision && !ownerDecision.Eligible) {
          blocked.push({
            Principal: rec.Principal,
            Endpoint: resolvedEndpoint,
            Reason: 'PrincipalIneligible',
            Detail: ownerDecision.Detail ?? ownerDecision.ReasonCode ?? 'Owner principal is not eligible to receive communications',
          });
          continue;
        }
        if (!preloadedPrincipalKeys.has(ownerKey)) {
          preloadedPrincipalKeys.add(ownerKey);
          const ownerSuppressions = await this.loadSuppressions([], [ownerPrincipal], contextUser);
          for (const sup of ownerSuppressions) {
            if (!loadedSuppressionIds.Has(sup.ID)) {
              loadedSuppressionIds.Add(sup.ID);
              suppressions.push(sup);
            }
          }
          if (preference) {
            const ownerPrefs = await this.loadPrincipalPreferences([ownerPrincipal], preference.ID, senderChain, contextUser);
            for (const [k, v] of ownerPrefs) {
              prefMap.set(k, v);
            }
          }
        }
      }
      const ownerPref = ownerPrincipal ? prefMap.get(PrincipalRecordKey(ownerPrincipal, metadataProvider)) : undefined;

      const bridgeDecisions = await this.evaluateBridgesForRecipient(
        rec.Principal,
        ownerPrincipal,
        params.Envelope,
        sender.ID,
        now,
        metadataProvider,
        contextUser,
        preEvaluatedBridgeDecisions,
        bridgeDiscoveryCache,
      );

      const gateResult = gate.Evaluate(
        {
          Sender: sender,
          SenderAncestors: senderChain.slice(1).map((s) => s.ID),
          Principal: rec.Principal,
          Endpoint: endpointEntity,
          Preference: preference,
          MessageClass: params.Envelope.MessageClass,
          ChannelID: params.Envelope.ChannelID,
          PrincipalPreference: pp,
          OwnerPrincipal: ownerPrincipal,
          OwnerPrincipalPreference: ownerPref,
          PrincipalAttributes: attrs,
          Now: now,
        },
        {
          Suppressions: suppressions,
          RecipientJurisdiction: jur,
          SenderJurisdiction: sender.JurisdictionID,
          InstanceEnforcementMode: this.config.InstanceEnforcementMode,
          ExternalBridgeDecisions: bridgeDecisions.PrincipalDecisions,
          OwnerExternalBridgeDecisions: bridgeDecisions.OwnerDecisions,
        },
      );

      if (gateResult.Decision === 'Blocked') {
        blocked.push({
          Principal: rec.Principal,
          Endpoint: resolvedEndpoint,
          Reason: gateResult.Reason ?? 'Blocked',
          Detail: gateResult.Detail,
        });
      } else {
        sendable.push({
          Principal: rec.Principal,
          Endpoint: resolvedEndpoint,
          Decision: gateResult.Decision,
          DeferUntil: gateResult.DeferUntil,
          Obligations: gateResult.Obligations,
          AuditSnapshot: gateResult.AuditSnapshot,
          SenderTemplateContext: senderTemplateContext,
          PrincipalAttributes: attrs,
        });
      }
    }

    return { Sendable: sendable, Blocked: blocked };
  }

  /**
   * Sends to the recipients. Checks the sender, the caller's sender permission, the provider and
   * (when the provider requires it) the verified sending domain; then either publishes
   * `comms.dispatch` chunks or evaluates and dispatches inline.
   *
   * @param getProvider - Returns the provider instance for a provider name.
   */
  public async Send(
    params: SendToPrincipalsParams,
    contextUser: UserInfo,
    getProvider: (name: string) => BaseCommunicationProvider,
  ): Promise<CommunicationSendResult> {
    let result: CommunicationSendResult | undefined;
    let thrown: unknown;
    try {
      result = await this.sendUnrecorded(params, contextUser, getProvider);
      return result;
    } catch (err) {
      thrown = err;
      throw err;
    } finally {
      // Every exit of a positioned chunk counts toward its run: early pre-send refusals and thrown
      // errors included, or one refused chunk would hold the run open forever. Recorded here and
      // only here; a redelivered chunk updates its existing row instead of adding one.
      if (params.CommunicationRunID && params.RunChunk) {
        await this.RecordRunChunkDone(
          params.CommunicationRunID,
          params.RunChunk,
          DescribeChunkOutcome(params.Recipients.length, result, thrown),
          CommunicationEngineBase.Instance.ContextUser ?? contextUser,
        );
      }
    }
  }

  private async sendUnrecorded(
    params: SendToPrincipalsParams,
    contextUser: UserInfo,
    getProvider: (name: string) => BaseCommunicationProvider,
  ): Promise<CommunicationSendResult> {
    if (params.Envelope.DelegatedSender) {
      const delegatedCheck = this.validateDelegatedSenderEnvelope(params.Envelope, contextUser);
      if (!delegatedCheck.Allowed) {
        return {
          Success: false,
          IsAsyncRun: false,
          TotalCount: params.Recipients.length,
          QueuedCount: 0,
          BlockedCount: params.Recipients.length,
          DeferredCount: 0,
          ErrorMessage: delegatedCheck.ErrorMessage,
        };
      }
    }

    const metadataProvider = this.getMetadataProvider();
    let sender: MJCommunicationSenderEntity | undefined;
    try {
      sender = await this.resolveSender(params.Envelope.SenderID, contextUser, metadataProvider);
    } catch (err) {
      return {
        Success: false,
        IsAsyncRun: false,
        TotalCount: params.Recipients.length,
        QueuedCount: 0,
        BlockedCount: params.Recipients.length,
        DeferredCount: 0,
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }
    if (!sender) {
      return {
        Success: false,
        IsAsyncRun: false,
        TotalCount: params.Recipients.length,
        QueuedCount: 0,
        BlockedCount: params.Recipients.length,
        DeferredCount: 0,
        ErrorMessage: SENDER_NOT_FOUND_ERROR,
      };
    }

    let senderPermCheck: { Allowed: boolean; ErrorMessage?: string };
    try {
      senderPermCheck = await this.checkSenderPermission(sender, contextUser, metadataProvider);
    } catch (err) {
      return {
        Success: false,
        IsAsyncRun: false,
        TotalCount: params.Recipients.length,
        QueuedCount: 0,
        BlockedCount: params.Recipients.length,
        DeferredCount: 0,
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }
    if (!senderPermCheck.Allowed) {
      return {
        Success: false,
        IsAsyncRun: false,
        TotalCount: params.Recipients.length,
        QueuedCount: 0,
        BlockedCount: params.Recipients.length,
        DeferredCount: 0,
        ErrorMessage: senderPermCheck.ErrorMessage,
      };
    }

    if (params.Envelope.MessageClass === 'Transactional') {
      const authCheck = this.checkTransactionalAuthorization(contextUser);
      if (!authCheck.Allowed) {
        return {
          Success: false,
          IsAsyncRun: false,
          TotalCount: params.Recipients.length,
          QueuedCount: 0,
          BlockedCount: params.Recipients.length,
          DeferredCount: 0,
          ErrorMessage: authCheck.ErrorMessage,
        };
      }
    }

    const providerPick = this.selectProvider(params.Envelope, sender);
    if (!providerPick.Provider) {
      return {
        Success: false,
        IsAsyncRun: false,
        TotalCount: params.Recipients.length,
        QueuedCount: 0,
        BlockedCount: params.Recipients.length,
        DeferredCount: 0,
        ErrorMessage: providerPick.ErrorMessage,
      };
    }
    const providerEntity = providerPick.Provider;

    if (providerEntity.RequireVerifiedDomain) {
      const verified = await this.verifySendingDomain(
        providerEntity.ID,
        sender.SendingDomain,
        sender.CredentialID,
        contextUser,
      );
      if (!verified) {
        return {
          Success: false,
          IsAsyncRun: false,
          TotalCount: params.Recipients.length,
          QueuedCount: 0,
          BlockedCount: params.Recipients.length,
          DeferredCount: 0,
          ErrorMessage: `Verified sending domain required for '${sender.SendingDomain ?? 'unknown'}'`,
        };
      }
    }

    let run: MJCommunicationRunEntity | undefined;
    if (params.CommunicationRunID) {
      const rv = this.getRunView();
      const existingRun = await rv.RunView<MJCommunicationRunEntity>(
        {
          EntityName: 'MJ: Communication Runs',
          ExtraFilter: `ID='${EscapeSQLString(params.CommunicationRunID)}'`,
          MaxRows: 1,
          ResultType: 'entity_object',
        },
        contextUser,
      );
      if (!existingRun.Success) {
        return {
          Success: false,
          IsAsyncRun: false,
          TotalCount: params.Recipients.length,
          QueuedCount: 0,
          BlockedCount: 0,
          DeferredCount: 0,
          ErrorMessage: `Failed loading communication run '${params.CommunicationRunID}': ${existingRun.ErrorMessage ?? 'RunView failed'}`,
        };
      }
      if (existingRun.Results.length === 0) {
        return {
          Success: false,
          IsAsyncRun: false,
          TotalCount: params.Recipients.length,
          QueuedCount: 0,
          BlockedCount: 0,
          DeferredCount: 0,
          ErrorMessage: `Communication run '${params.CommunicationRunID}' was not found`,
        };
      }
      run = existingRun.Results[0];
    } else {
      run = await CommunicationEngineBase.Instance.StartRun();
    }
    if (!run) {
      return {
        Success: false,
        IsAsyncRun: false,
        TotalCount: params.Recipients.length,
        QueuedCount: 0,
        BlockedCount: 0,
        DeferredCount: 0,
        ErrorMessage: 'Failed to create communication run',
      };
    }

    const asyncThreshold = this.config.AsyncThreshold ?? DEFAULT_ASYNC_THRESHOLD;
    const chunkSize = this.config.ChunkSize ?? DEFAULT_CHUNK_SIZE;
    if (!params.CommunicationRunID && this.config.EnqueueWork && params.Recipients.length > asyncThreshold) {
      if (params.Envelope.DelegatedSender) {
        if (!(await CommunicationEngineBase.Instance.EndRun(run))) {
          LogError(`CommunicationSendService: failed to finalize CommunicationRun ${run.ID}`);
        }
        return {
          Success: false,
          CommunicationRunID: run.ID,
          IsAsyncRun: false,
          TotalCount: params.Recipients.length,
          QueuedCount: 0,
          BlockedCount: params.Recipients.length,
          DeferredCount: 0,
          ErrorMessage:
            `Asynchronous work-queue dispatch is not supported with DelegatedSender (${params.Recipients.length} recipients exceeds AsyncThreshold ${asyncThreshold})`,
        };
      }
      const chunkCount = Math.ceil(params.Recipients.length / chunkSize);
      const prepared = await this.prepareChunkedRun(run, chunkCount, params.Envelope.DeliveryGuarantee);
      if (!prepared.Success) {
        return {
          Success: false,
          CommunicationRunID: run.ID,
          IsAsyncRun: false,
          TotalCount: params.Recipients.length,
          QueuedCount: 0,
          BlockedCount: 0,
          DeferredCount: 0,
          ErrorMessage: prepared.ErrorMessage,
        };
      }
      for (let i = 0; i < params.Recipients.length; i += chunkSize) {
        const chunk = params.Recipients.slice(i, i + chunkSize);
        // ActingUserID makes the worker run the chunk as the caller, not as its own system user,
        // so principal lookups and permission checks keep the caller's row-level security.
        await this.config.EnqueueWork('comms.dispatch', {
          CommunicationRunID: run.ID,
          Envelope: params.Envelope,
          Payload: params.Payload,
          Recipients: chunk,
          ActingUserID: contextUser.ID,
          RunChunk: { Index: i / chunkSize, Count: chunkCount },
        });
      }
      return {
        Success: true,
        CommunicationRunID: run.ID,
        IsAsyncRun: true,
        TotalCount: params.Recipients.length,
        QueuedCount: params.Recipients.length,
        BlockedCount: 0,
        DeferredCount: 0,
      };
    }

    return this.executeInlineSend(params, sender, providerEntity, run, contextUser, getProvider);
  }

  /**
   * Picks the provider for a send: the envelope's, else the sender's. With neither named, only an
   * unambiguous choice is accepted: exactly one active, sending provider that supports the channel.
   * Picking one of several would route mail through an account nobody chose.
   */
  private selectProvider(
    envelope: SendToPrincipalsParams['Envelope'],
    sender: MJCommunicationSenderEntity,
  ): { Provider?: CommunicationEngineBase['Providers'][number]; ErrorMessage?: string } {
    const providers = CommunicationEngineBase.Instance.Providers;
    const providerId = envelope.ProviderID ?? sender.CommunicationProviderID;
    if (providerId) {
      const named = providers.find((p) => UUIDsEqual(p.ID, providerId));
      return named ? { Provider: named } : { ErrorMessage: 'Communication provider not found' };
    }
    const channelKey = NormalizeUUID(envelope.ChannelID);
    const candidates = providers.filter(
      (p) =>
        p.Status === 'Active' &&
        p.SupportsSending &&
        p.MessageTypes.some((m) => NormalizeUUID(m.CommunicationBaseMessageTypeID) === channelKey),
    );
    if (candidates.length === 1) {
      return { Provider: candidates[0] };
    }
    return {
      ErrorMessage:
        candidates.length === 0
          ? 'Communication provider not found: no active sending provider supports this channel'
          : `Ambiguous communication provider: ${candidates.length} active providers support this channel; set Envelope.ProviderID or the sender's CommunicationProviderID`,
    };
  }

  private async executeInlineSend(
    params: SendToPrincipalsParams,
    sender: MJCommunicationSenderEntity,
    providerEntity: CommunicationEngineBase['Providers'][number],
    run: MJCommunicationRunEntity,
    contextUser: UserInfo,
    getProvider: (name: string) => BaseCommunicationProvider,
  ): Promise<CommunicationSendResult> {
    const eligibility = await this.EvaluateEligibility(
      { Envelope: params.Envelope, Recipients: params.Recipients },
      contextUser,
    );

    // Transient eligibility driver failures, malformed returns, and direct-principal unregistered
    // drivers throw PrincipalEligibilityCheckError out of Send() just like ResolveEndpoints
    // failures so work-queue chunks retry instead of silently dropping messages. An Agent endpoint
    // whose OwnerPrincipal driver is unregistered stays Blocked fail-closed without crashing
    // unrelated recipients in the batch.
    AssertNoFatalPrincipalEligibilityError(eligibility.Blocked);

    const outcomes: SendRecipientOutcome[] = eligibility.Blocked.map((b) => ({
      Principal: b.Principal,
      Endpoint: b.Endpoint,
      Status: 'Blocked',
      Reason: b.Reason,
      Detail: b.Detail,
    }));

    let queuedCount = 0;
    let deferredCount = 0;
    let dryRunCount = 0;
    let extraBlockedCount = 0;
    const provider = getProvider(providerEntity.Name);

    let senderCredentials: ProviderCredentialsBase | undefined;
    let delegatedContext: ResolvedDelegatedSendContext | undefined;
    if (params.Envelope.DelegatedSender) {
      const delegated = params.Envelope.DelegatedSender;
      const resolvedDelegated = await this.resolveDelegatedSenderCredentials(
        providerEntity.Name,
        delegated,
        contextUser,
      );
      if (resolvedDelegated.Success === false) {
        if (!params.CommunicationRunID && !(await CommunicationEngineBase.Instance.EndRun(run))) {
          LogError(`CommunicationSendService: failed to finalize CommunicationRun ${run.ID}`);
        }
        return {
          Success: false,
          CommunicationRunID: run.ID,
          IsAsyncRun: false,
          TotalCount: params.Recipients.length,
          QueuedCount: 0,
          BlockedCount: params.Recipients.length,
          DeferredCount: 0,
          ErrorMessage: resolvedDelegated.ErrorMessage,
        };
      }
      senderCredentials = resolvedDelegated.Credentials;
      delegatedContext = resolvedDelegated.Context;
    } else {
      senderCredentials = await this.resolveSenderCredentials(
        sender,
        CommunicationEngineBase.Instance.ContextUser ?? contextUser,
      );
    }

    const pmt = providerEntity.MessageTypes.find((m) =>
      UUIDsEqual(m.CommunicationBaseMessageTypeID, params.Envelope.ChannelID),
    ) ?? providerEntity.MessageTypes[0];

    const scheduledAt = params.Envelope.ScheduledAt;
    const scheduledInFuture = scheduledAt != null && scheduledAt.getTime() > Date.now();
    // Only this chunk's endpoints: a run can hold every log of a 100k-recipient send.
    const existingLogsByEndpoint = params.CommunicationRunID
      ? await this.batchLoadRunLogs(
          run.ID,
          eligibility.Sendable.map((s) => s.Endpoint.CommunicationEndpointID),
          CommunicationEngineBase.Instance.ContextUser ?? contextUser,
        )
      : undefined;

    const deferredSaves: Array<{
      target: SendableRecipient;
      deferUntil: Date | undefined;
      deferredPayload: MessagePayload;
      correlationData?: RecipientSendTarget['CorrelationData'];
    }> = [];

    const matchedIndices = new Set<number>();
    const channelType = this.resolveChannelType(params.Envelope.ChannelID);
    for (let i = 0; i < eligibility.Sendable.length; i++) {
      const target = eligibility.Sendable[i];
      const rawRecipient = findMatchingRecipient(params.Recipients, target, matchedIndices, channelType);

      if (target.Decision === 'Deferred' || scheduledInFuture) {
        if (delegatedContext) {
          // Never create a Pending deferred log for a delegated send: ProcessDueScheduledLogs runs
          // without the delegated token context and must never replay under organization credentials.
          extraBlockedCount++;
          outcomes.push({
            Principal: target.Principal,
            Endpoint: target.Endpoint,
            Status: 'Blocked',
            Reason: 'DelegatedDeferralUnsupported',
            Detail: 'Deferred delivery (such as quiet hours) is not supported with DelegatedSender',
          });
          continue;
        }
        const deferUntil =
          target.DeferUntil && scheduledAt && scheduledInFuture
            ? (target.DeferUntil.getTime() > scheduledAt.getTime() ? target.DeferUntil : scheduledAt)
            : (target.DeferUntil ?? (scheduledInFuture ? scheduledAt : undefined));
        target.DeferUntil = deferUntil;
        const deferredPayload = mergeMessagePayload(params.Payload, rawRecipient?.PayloadOverride);
        deferredSaves.push({
          target,
          deferUntil,
          deferredPayload,
          correlationData: rawRecipient?.CorrelationData,
        });
        continue;
      }

      const outcome = await this.dispatchSingleRecipient(
        params,
        sender,
        providerEntity.ID,
        pmt,
        run.ID,
        target,
        rawRecipient?.PayloadOverride,
        provider,
        contextUser,
        senderCredentials,
        existingLogsByEndpoint,
        undefined,
        delegatedContext,
        rawRecipient?.CorrelationData,
      );
      if (outcome.Status === 'Sent' || outcome.Status === 'Queued') {
        queuedCount++;
      } else if (outcome.Status === 'DryRun') {
        dryRunCount++;
      }
      outcomes.push(outcome);
    }

    const LOG_BATCH_SIZE = 20;
    for (let i = 0; i < deferredSaves.length; i += LOG_BATCH_SIZE) {
      const batch = deferredSaves.slice(i, i + LOG_BATCH_SIZE);
      const claims = await Promise.all(
        batch.map((item) => {
          const claimArgs: Parameters<CommunicationSendService['claimOrCreateCommunicationLog']> = [
            params,
            sender,
            providerEntity.ID,
            pmt?.ID,
            run.ID,
            item.target,
            'Pending',
            contextUser,
            item.deferredPayload,
            existingLogsByEndpoint,
          ];
          if (item.correlationData) {
            claimArgs.push(undefined, item.correlationData);
          }
          return this.claimOrCreateCommunicationLog(...claimArgs);
        }),
      );
      for (let j = 0; j < batch.length; j++) {
        const claim = claims[j];
        if (!claim.Log) {
          outcomes.push({
            Principal: batch[j].target.Principal,
            Endpoint: batch[j].target.Endpoint,
            Status: 'Failed',
            Reason: claim.FailureReason ?? 'LogCreationFailed',
            Detail: claim.FailureDetail,
          });
          continue;
        }
        deferredCount++;
        outcomes.push({
          Principal: batch[j].target.Principal,
          Endpoint: batch[j].target.Endpoint,
          CommunicationLogID: claim.Log.ID,
          Status: 'Deferred',
          DeferUntil: batch[j].deferUntil,
        });
      }
    }

    // A run passed in belongs to the caller (a comms.dispatch chunk, a templated batch); ending it
    // here would mark it finished while other chunks are still queued or sending. A positioned
    // chunk is recorded by Send()'s finally, and the last one to finish ends the run.
    if (!params.CommunicationRunID && !(await CommunicationEngineBase.Instance.EndRun(run))) {
      LogError(`CommunicationSendService: failed to finalize CommunicationRun ${run.ID}`);
    }
    return {
      Success: true,
      CommunicationRunID: run.ID,
      IsAsyncRun: false,
      TotalCount: params.Recipients.length,
      QueuedCount: queuedCount,
      BlockedCount: eligibility.Blocked.length + extraBlockedCount,
      DeferredCount: deferredCount,
      DryRunCount: dryRunCount,
      Outcomes: outcomes,
    };
  }

  private async dispatchSingleRecipient(
    params: SendToPrincipalsParams,
    sender: MJCommunicationSenderEntity,
    providerID: string,
    pmt: CommunicationEngineBase['Providers'][number]['MessageTypes'][number] | undefined,
    runID: string,
    target: SendableRecipient,
    override: Partial<MessagePayload> | undefined,
    provider: BaseCommunicationProvider,
    contextUser: UserInfo,
    senderCredentials?: ProviderCredentialsBase,
    existingLogsByEndpoint?: Map<string, MJCommunicationLogEntity>,
    preclaimedLog?: MJCommunicationLogEntity,
    delegatedContext?: ResolvedDelegatedSendContext,
    recipientCorrelationData?: RecipientSendTarget['CorrelationData'],
  ): Promise<SendRecipientOutcome> {
    const claim = preclaimedLog
      ? { Log: preclaimedLog }
      : await this.claimOrCreateCommunicationLog(
          params,
          sender,
          providerID,
          pmt?.ID,
          runID,
          target,
          'In-Progress',
          contextUser,
          undefined,
          existingLogsByEndpoint,
          delegatedContext,
          recipientCorrelationData,
        );
    if (claim.AlreadySent) {
      return {
        Principal: target.Principal,
        Endpoint: target.Endpoint,
        CommunicationLogID: claim.Log?.ID,
        Status: 'Sent',
      };
    }
    if (!claim.Log) {
      return {
        Principal: target.Principal,
        Endpoint: target.Endpoint,
        Status: 'Failed',
        Reason: claim.FailureReason ?? 'LogCreationFailed',
        Detail: claim.FailureDetail,
      };
    }
    const log = claim.Log;

    const mergedPayload = mergeMessagePayload(params.Payload, override);

    const trackingToken = log.TrackingToken ?? randomUUID();
    const unsubscribeToken = log.UnsubscribeToken ?? randomUUID();
    const baseUrl = this.config.BaseTrackingURL ?? '';
    const hmacSecret = this.config.TrackingHMACSecret ?? process.env.MJ_COMMS_HMAC_SECRET ?? '';

    const obligations = this.enrichObligations(target.Obligations, baseUrl, unsubscribeToken);
    const snapshot: ProtectedComplianceSnapshot = Object.freeze({
      From: delegatedContext ? delegatedContext.FromEmail : (sender.FromEmail ?? sender.FromPhone ?? ''),
      To: target.Endpoint.NormalizedValue,
      ListUnsubscribe: obligations.RequireOneClickHeader && obligations.UnsubscribeURL
        ? `<${obligations.UnsubscribeURL}>`
        : undefined,
      ListUnsubscribePost: obligations.RequireOneClickHeader
        ? 'List-Unsubscribe=One-Click'
        : undefined,
      FooterHTML: this.buildComplianceFooterHTML(obligations),
      FooterText: this.buildComplianceFooterText(obligations),
      LogID: log.ID,
    });
    const expectedHash = ComputeProtectedElementsHash(snapshot);

    // A payload that names a template is rendered here, per recipient, once the obligations
    // (and so the live unsubscribe link) are known. Template source text is never dispatched.
    let payload: MessagePayload;
    try {
      payload = await RenderPayloadTemplate(
        mergedPayload,
        { Recipient: target, Obligations: obligations },
        contextUser,
        this.getMetadataProvider(),
      );
    } catch (err) {
      return this.failLogForTemplateRender(log, target, err);
    }

    const driver = target.Principal ? CreatePrincipalDriver(target.Principal.EntityID) : undefined;
    const hookState = this.createMessageContext(params.Envelope, target, payload);

    try {
      if (driver && target.Principal) {
        await driver.PreProcess([hookState.Context], contextUser);
        await driver.PostProcess([hookState.Context], contextUser);
      }

      // Assert protected compliance elements were not tampered with by hooks
      if (ComputeProtectedElementsHash(snapshot) !== expectedHash) {
        throw new Error('Protected compliance elements failed SHA-256 integrity assertion after PostProcess');
      }

      if (hookState.CorrelationDataMutations) {
        const currentCorrelation = parseCorrelationData(log.CorrelationData);
        const mergedWithHook = mergeCorrelationData(currentCorrelation, hookState.CorrelationDataMutations);
        log.CorrelationData = mergedWithHook ? JSON.stringify(mergedWithHook) : log.CorrelationData;
      }

      const finalPayload = this.finalizePayload(
        payload,
        hookState,
        snapshot,
        obligations,
        params.Envelope,
        trackingToken,
        hmacSecret,
        baseUrl,
      );

      const agentFormatResult = applyAgentEndpointDualFormat(
        finalPayload,
        target.Endpoint.EndpointEntity,
        payload.AgentPayload,
        { Obligations: obligations, FooterText: snapshot.FooterText },
      );
      const dispatchPayload = agentFormatResult.Payload;

      const enforcementMode =
        sender.EnforcementMode ?? this.config.InstanceEnforcementMode ?? 'Enforce';
      if (enforcementMode === 'Enforce') {
        const obligationError = this.validateBodyObligations(dispatchPayload, obligations);
        if (obligationError) {
          log.Status = 'Failed';
          log.ErrorMessage = obligationError;
          if (!(await log.Save())) {
            LogError(`CommunicationSendService: failed to save failed CommunicationLog ${log.ID}: ${log.LatestResult?.CompleteMessage ?? 'unknown error'}`);
          }
          return {
            Principal: target.Principal,
            Endpoint: target.Endpoint,
            CommunicationLogID: log.ID,
            Status: 'Blocked',
            Reason: 'ObligationValidationFailed',
            Detail: obligationError,
          };
        }
      }

      this.assertProtectedElementsIntact(dispatchPayload, snapshot);

      const msg = new Message();
      msg.MessageType = pmt as NonNullable<typeof pmt>;
      msg.From = snapshot.From;
      msg.FromName = delegatedContext?.FromName ?? sender.FromName ?? sender.Name;
      msg.To = snapshot.To;
      msg.Subject = dispatchPayload.Subject;
      msg.Body = dispatchPayload.Body;
      msg.HTMLBody = dispatchPayload.HTMLBody;
      msg.Headers = dispatchPayload.Headers;
      msg.DryRun = params.Envelope.DryRun;
      msg.CorrelationLogID = log.ID;
      msg.DisableProviderTracking = true;
      if (delegatedContext) {
        msg.ContextData = {
          ...(msg.ContextData ?? {}),
          saveToSentItems: delegatedContext.SaveToSentItems,
        };
      }
      if (agentFormatResult.AgentContext) {
        msg.ContextData = {
          ...(msg.ContextData ?? {}),
          ...agentFormatResult.AgentContext,
        };
      }

      const processed = new ProcessedMessageServer(msg);
      processed.ProcessedSubject = dispatchPayload.Subject ?? '';
      processed.ProcessedBody = dispatchPayload.Body ?? '';
      processed.ProcessedHTMLBody = dispatchPayload.HTMLBody ?? '';

      const sendRes = await provider.SendSingleMessage(processed, senderCredentials);
      const isDryRun = Boolean(params.Envelope.DryRun) && sendRes.Success;
      log.Status = sendRes.Success ? 'Complete' : 'Failed';
      log.ProviderMessageID = sendRes.ProviderMessageID ?? log.ProviderMessageID;
      log.ErrorMessage = sendRes.Error || null;
      log.IsDryRun = isDryRun;
      const saveErr = await this.saveLogAfterSend(log);
      if (saveErr) {
        // The provider has the message; the log does not say so. The log stays In-Progress, and a
        // retry reports it OutcomeUnknown instead of sending again (at most once).
        return {
          Principal: target.Principal,
          Endpoint: target.Endpoint,
          CommunicationLogID: log.ID,
          Status: 'Failed',
          Reason: 'PostSendLogSaveFailed',
          Detail: saveErr,
        };
      }

      return {
        Principal: target.Principal,
        Endpoint: target.Endpoint,
        CommunicationLogID: log.ID,
        Status: isDryRun ? 'DryRun' : sendRes.Success ? 'Sent' : 'Failed',
        Detail: sendRes.Error || undefined,
      };
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      log.Status = 'Failed';
      log.ErrorMessage = detail;
      if (!(await log.Save())) {
        LogError(`CommunicationSendService: failed to save Failed CommunicationLog ${log.ID}: ${log.LatestResult?.CompleteMessage ?? 'unknown error'}`);
      }
      return {
        Principal: target.Principal,
        Endpoint: target.Endpoint,
        CommunicationLogID: log.ID,
        Status: 'Failed',
        Reason: 'DispatchException',
        Detail: detail,
      };
    }
  }

  /** Marks the claimed log `Failed` for a template that could not be rendered and reports the outcome. */
  private async failLogForTemplateRender(
    log: MJCommunicationLogEntity,
    target: SendableRecipient,
    err: unknown,
  ): Promise<SendRecipientOutcome> {
    const detail = err instanceof Error ? err.message : String(err);
    log.Status = 'Failed';
    log.ErrorMessage = detail;
    if (!(await log.Save())) {
      LogError(`CommunicationSendService: failed to save Failed CommunicationLog ${log.ID}: ${log.LatestResult?.CompleteMessage ?? 'unknown error'}`);
    }
    return {
      Principal: target.Principal,
      Endpoint: target.Endpoint,
      CommunicationLogID: log.ID,
      Status: 'Failed',
      Reason: TEMPLATE_RENDER_FAILED_REASON,
      Detail: detail,
    };
  }

  /**
   * Saves a log after the provider call, retrying a bounded number of times: the message has
   * already left, so losing this write is what turns a retry into a duplicate. Returns the last
   * error, or `undefined` on success.
   */
  private async saveLogAfterSend(log: MJCommunicationLogEntity): Promise<string | undefined> {
    let lastError = 'unknown error';
    for (let attempt = 1; attempt <= MAX_POST_SEND_SAVE_ATTEMPTS; attempt++) {
      if (await log.Save()) {
        return undefined;
      }
      lastError = log.LatestResult?.CompleteMessage ?? 'unknown error';
      LogError(
        `CommunicationSendService: failed to update CommunicationLog ${log.ID} after send (attempt ${attempt}/${MAX_POST_SEND_SAVE_ATTEMPTS}): ${lastError}`,
      );
    }
    return lastError;
  }

  private finalizePayload(
    payload: MessagePayload,
    hookState: ReturnType<CommunicationSendService['createMessageContext']>,
    snapshot: ProtectedComplianceSnapshot,
    obligations: ComplianceObligations,
    envelope: SendingEnvelope,
    trackingToken: string,
    hmacSecret: string,
    baseUrl: string,
  ): MessagePayload {
    let html = `${hookState.HeaderHTML}${payload.HTMLBody ?? ''}${hookState.FooterHTML}`;
    let text = `${hookState.HeaderText}${payload.Body ?? ''}${hookState.FooterText}`;
    const hasHtml = html.trim().length > 0;

    if (hasHtml && obligations.AllowClickTracking && envelope.TrackClicks !== false && hmacSecret) {
      const excluded = [obligations.UnsubscribeURL, obligations.PreferenceCenterURL].filter(
        (u): u is string => Boolean(u),
      );
      html = RewriteLinksForTracking(html, trackingToken, hmacSecret, baseUrl, excluded);
    }

    if (hasHtml && snapshot.FooterHTML) {
      html = `${html}${snapshot.FooterHTML}`;
    }
    if (snapshot.FooterText) {
      text = `${text}${snapshot.FooterText}`;
    }

    if (hasHtml && obligations.AllowOpenPixel && envelope.TrackOpens !== false) {
      html = InjectOpenPixel(html, trackingToken, baseUrl, hmacSecret);
    }

    const headers: Record<string, string> = {
      ...(payload.Headers ?? {}),
      ...hookState.CustomHeaders,
    };
    if (snapshot.ListUnsubscribe) {
      headers['List-Unsubscribe'] = snapshot.ListUnsubscribe;
    }
    if (snapshot.ListUnsubscribePost) {
      headers['List-Unsubscribe-Post'] = snapshot.ListUnsubscribePost;
    }

    return {
      Subject: hookState.SubjectOverride ?? payload.Subject,
      PreviewText: hookState.PreviewTextOverride ?? payload.PreviewText,
      Body: text,
      HTMLBody: hasHtml ? html : undefined,
      Headers: headers,
    };
  }

  private createMessageContext(
    envelope: SendingEnvelope,
    target: SendableRecipient,
    payload: MessagePayload,
  ): {
    Context: PrincipalMessageContext;
    HeaderHTML: string;
    FooterHTML: string;
    HeaderText: string;
    FooterText: string;
    CustomHeaders: Record<string, string>;
    SubjectOverride?: string;
    PreviewTextOverride?: string;
    CorrelationDataMutations?: RecipientSendTarget['CorrelationData'];
  } {
    const state = {
      HeaderHTML: '',
      FooterHTML: '',
      HeaderText: '',
      FooterText: '',
      CustomHeaders: {} as Record<string, string>,
      SubjectOverride: undefined as string | undefined,
      PreviewTextOverride: undefined as string | undefined,
      CorrelationDataMutations: undefined as RecipientSendTarget['CorrelationData'],
      Context: {} as PrincipalMessageContext,
    };

    const protectedHeaderNames = new Set([
      'list-unsubscribe',
      'list-unsubscribe-post',
      'from',
      'to',
    ]);

    state.Context = {
      Envelope: envelope,
      Principal: target.Principal ?? { EntityID: '', RecordID: '' },
      Endpoint: target.Endpoint,
      Payload: payload,
      AddContent(location, content) {
        if (location === 'header') {
          if (content.html) state.HeaderHTML += content.html;
          if (content.text) state.HeaderText += content.text;
        } else {
          if (content.html) state.FooterHTML += content.html;
          if (content.text) state.FooterText += content.text;
        }
      },
      SetHeader(name, value) {
        if (!protectedHeaderNames.has(name.trim().toLowerCase())) {
          state.CustomHeaders[name] = value;
        }
      },
      RequestMutation(mutation) {
        if (mutation.Subject !== undefined) state.SubjectOverride = mutation.Subject;
        if (mutation.PreviewText !== undefined) state.PreviewTextOverride = mutation.PreviewText;
        if (mutation.CorrelationData !== undefined) {
          state.CorrelationDataMutations = mergeCorrelationData(
            state.CorrelationDataMutations,
            mutation.CorrelationData,
          );
        }
      },
    };

    return state;
  }

  private enrichObligations(
    obligations: ComplianceObligations,
    baseUrl: string,
    unsubscribeToken: string,
  ): ComplianceObligations {
    const unsubUrl =
      obligations.UnsubscribeURL ?? buildCommsRouteUrl(baseUrl, `/unsubscribe/${unsubscribeToken}`);
    return {
      ...obligations,
      UnsubscribeURL: unsubUrl,
    };
  }

  private buildComplianceFooterHTML(obligations: ComplianceObligations): string | undefined {
    const parts: string[] = [];
    if (obligations.RequireSenderPostalAddress && obligations.SenderPostalAddress) {
      parts.push(`<span>${obligations.SenderPostalAddress}</span>`);
    }
    if (obligations.RequireFooterUnsubscribe && obligations.UnsubscribeURL) {
      parts.push(`<a href="${obligations.UnsubscribeURL}">Unsubscribe</a>`);
    }
    if (parts.length === 0) return undefined;
    return `<div data-mj-compliance-footer="true">${parts.join(' | ')}</div>`;
  }

  private buildComplianceFooterText(obligations: ComplianceObligations): string | undefined {
    const parts: string[] = [];
    if (obligations.RequireSenderPostalAddress && obligations.SenderPostalAddress) {
      parts.push(obligations.SenderPostalAddress);
    }
    if (obligations.RequireFooterUnsubscribe && obligations.UnsubscribeURL) {
      parts.push(`Unsubscribe: ${obligations.UnsubscribeURL}`);
    }
    if (parts.length === 0) return undefined;
    return `\n\n---\n${parts.join(' | ')}`;
  }

  private async resolveSender(
    senderID: string | undefined,
    contextUser: UserInfo,
    providerOverride?: IMetadataProvider,
  ): Promise<MJCommunicationSenderEntity | undefined> {
    const provider = providerOverride ?? this.getMetadataProvider();
    if (!canCallerReadEntity(provider, 'MJ: Communication Senders', contextUser)) {
      return undefined;
    }
    const caches = this.getProviderCaches(provider);
    const rawKey = senderID ? senderID.toLowerCase() : '__default__';
    const senderFlsTag = buildSingleEntityFieldSecurityTag(provider, 'MJ: Communication Senders', contextUser);
    const cacheKey = UserScopedCacheKey(contextUser?.ID, rawKey, senderFlsTag);
    if (cacheKey) {
      const cached = caches.senderCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        if (
          !doesRowVisibilityApply(provider, 'MJ: Communication Senders', contextUser) ||
          (await isRecordVisibleToCaller(provider, 'MJ: Communication Senders', cached.value.ID, contextUser, false))
        ) {
          return cached.value;
        }
        caches.senderCache.delete(cacheKey);
      }
    }

    const rv = this.getRunView(provider);
    const filter = senderID
      ? `ID='${EscapeSQLString(senderID)}' AND Status='Active'`
      : `IsDefault=1 AND Status='Active'`;
    const res = await rv.RunView<MJCommunicationSenderEntity>(
      {
        EntityName: 'MJ: Communication Senders',
        ExtraFilter: filter,
        ResultType: 'entity_object',
      },
      contextUser,
    );
    if (!res.Success) {
      throw new Error(
        `Failed loading communication sender '${senderID ?? 'default'}': ${res.ErrorMessage ?? 'RunView failed'}`,
      );
    }
    const found = res.Results.length > 0 ? res.Results[0] : undefined;
    if (found && cacheKey) {
      const expiresAt = Date.now() + CACHE_TTL_MS;
      caches.senderCache.set(cacheKey, { value: found, expiresAt });
      const foundKey = UserScopedCacheKey(contextUser?.ID, found.ID.toLowerCase(), senderFlsTag);
      if (foundKey) {
        caches.senderCache.set(foundKey, { value: found, expiresAt });
      }
    }
    return found;
  }

  private async loadSenderAncestry(
    sender: MJCommunicationSenderEntity,
    contextUser: UserInfo,
    providerOverride?: IMetadataProvider,
  ): Promise<MJCommunicationSenderEntity[]> {
    const provider = providerOverride ?? this.getMetadataProvider();
    if (!canCallerReadEntity(provider, 'MJ: Communication Senders', contextUser)) {
      return [];
    }
    const caches = this.getProviderCaches(provider);
    const senderFlsTag = buildSingleEntityFieldSecurityTag(provider, 'MJ: Communication Senders', contextUser);
    const cacheKey = UserScopedCacheKey(contextUser?.ID, sender.ID.toLowerCase(), senderFlsTag);
    if (cacheKey) {
      const cached = caches.senderAncestryCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        if (!doesRowVisibilityApply(provider, 'MJ: Communication Senders', contextUser)) {
          return [...cached.value];
        }
        const visibilityChecks = await Promise.all(
          cached.value.map((s) =>
            isRecordVisibleToCaller(provider, 'MJ: Communication Senders', s.ID, contextUser, false),
          ),
        );
        if (visibilityChecks.every(Boolean)) {
          return [...cached.value];
        }
        caches.senderAncestryCache.delete(cacheKey);
      }
    }

    const sendersEntity = typeof provider?.EntityByName === 'function' ? provider.EntityByName('MJ: Communication Senders') : undefined;
    const chain: MJCommunicationSenderEntity[] = [sender];
    const visited = new Set<string>([sender.ID.toLowerCase()]);
    let parentId = readReadableScalarField(sendersEntity, sender, 'ParentSenderID', contextUser, () => sender.ParentSenderID);

    while (parentId && !visited.has(parentId.toLowerCase())) {
      visited.add(parentId.toLowerCase());
      const parent = await this.resolveSender(parentId, contextUser, provider);
      if (!parent) break;
      chain.push(parent);
      parentId = readReadableScalarField(sendersEntity, parent, 'ParentSenderID', contextUser, () => parent.ParentSenderID);
    }
    if (cacheKey) {
      caches.senderAncestryCache.set(cacheKey, { value: chain, expiresAt: Date.now() + CACHE_TTL_MS });
    }
    return [...chain];
  }

  /**
   * Resolves the merged template context for `senderID` (walking parent senders, linked
   * `BrandKitID` snapshots, `TemplateContext` JSON, and sender-type driver extensions).
   */
  private captureSenderTypesForProvider(
    provider: IMetadataProvider | undefined,
  ): ReadonlyArray<MJCommunicationSenderTypeEntity> | undefined {
    if (provider && CommunicationEngineBase.Instance.ProviderToUse === provider) {
      return [...CommunicationEngineBase.Instance.SenderTypes];
    }
    return undefined;
  }

  private async resolveSenderTypeForProvider(
    senderTypeId: string,
    capturedSenderTypes: ReadonlyArray<MJCommunicationSenderTypeEntity> | undefined,
    provider: IMetadataProvider | undefined,
    contextUser: UserInfo,
  ): Promise<MJCommunicationSenderTypeEntity | undefined> {
    if (capturedSenderTypes !== undefined) {
      return capturedSenderTypes.find((st) => UUIDsEqual(st.ID, senderTypeId));
    }
    if (!provider || !hasRunViewCapability(provider) || !canCallerReadEntity(provider, 'MJ: Communication Sender Types', contextUser)) {
      return undefined;
    }
    try {
      const res = await RunView.FromMetadataProvider(provider).RunView<MJCommunicationSenderTypeEntity>(
        {
          EntityName: 'MJ: Communication Sender Types',
          ExtraFilter: `ID='${EscapeSQLString(senderTypeId)}'`,
          MaxRows: 1,
          ResultType: 'entity_object',
        },
        contextUser,
      );
      if (res.Success && res.Results.length > 0) {
        return res.Results[0];
      }
    } catch (err) {
      LogError(
        `CommunicationSendService: failed loading MJ: Communication Sender Types '${senderTypeId}': ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    return undefined;
  }

  public async ResolveSenderTemplateContext(
    senderID: string | undefined,
    contextUser: UserInfo,
  ): Promise<Record<string, unknown>> {
    const provider = this.getMetadataProvider();
    const capturedSenderTypes = this.captureSenderTypesForProvider(provider);
    const sender = await this.resolveSender(senderID, contextUser, provider);
    if (!sender) {
      return {};
    }
    const chain = await this.loadSenderAncestry(sender, contextUser, provider);
    if (chain.length === 0) {
      return {};
    }
    return this.resolveSenderTemplateContext(chain, contextUser, provider, capturedSenderTypes);
  }

  private async resolveSenderTemplateContext(
    chain: MJCommunicationSenderEntity[],
    contextUser: UserInfo,
    providerOverride?: IMetadataProvider,
    capturedSenderTypes?: ReadonlyArray<MJCommunicationSenderTypeEntity>,
  ): Promise<Record<string, unknown>> {
    const provider = providerOverride ?? this.getMetadataProvider();
    const caches = this.getProviderCaches(provider);
    const sendersEntity = typeof provider?.EntityByName === 'function' ? provider.EntityByName('MJ: Communication Senders') : undefined;
    const brandKitsEntity = typeof provider?.EntityByName === 'function' ? provider.EntityByName('MJ: Brand Kits') : undefined;

    const senderBrandKitIds = chain.map((s) =>
      readReadableScalarField(sendersEntity, s, 'BrandKitID', contextUser, () => s.BrandKitID) ?? null,
    );
    const linkedBrandKitIds = senderBrandKitIds.filter((id): id is string => Boolean(id));
    const uniqueBrandKitIds = Array.from(new UUIDSet(linkedBrandKitIds));
    const hasLinkedBrandKit = uniqueBrandKitIds.length > 0;
    const canReadBrandKits = hasLinkedBrandKit && canCallerReadEntity(provider, 'MJ: Brand Kits', contextUser);

    const providerLoad = canReadBrandKits
      ? await this.loadProviderBrandKits(uniqueBrandKitIds, provider, contextUser)
      : { kitsById: new Map<string, MJBrandKitEntity>(), hiddenIds: new UUIDSet(), failed: false };
    const brandKitsRlsApplies = canReadBrandKits && doesRowVisibilityApply(provider, 'MJ: Brand Kits', contextUser);
    const allowSingletonFallback =
      canReadBrandKits &&
      !providerLoad.failed &&
      !brandKitsRlsApplies &&
      !BrandKitEngine.Instance.ProviderToUse;

    let versionTags = 'no-bk';
    if (canReadBrandKits) {
      const singletonKitsById = allowSingletonFallback ? IndexByUUID(BrandKitEngine.Instance.BrandKits) : null;
      versionTags = linkedBrandKitIds
        .map((brandKitId) => {
          if (providerLoad.hiddenIds.Has(brandKitId)) {
            return `${brandKitId.toLowerCase()}:denied`;
          }
          const providerKit = providerLoad.kitsById.get(brandKitId.toLowerCase());
          if (providerKit) {
            return getBrandKitVersionCacheTag(brandKitId, brandKitsEntity, providerKit, contextUser);
          }
          if (providerLoad.failed || brandKitsRlsApplies || !singletonKitsById) {
            return `${brandKitId.toLowerCase()}:unavailable`;
          }
          const singletonKit = singletonKitsById.Get(brandKitId);
          return singletonKit
            ? getBrandKitVersionCacheTag(brandKitId, brandKitsEntity, singletonKit, contextUser)
            : `${brandKitId.toLowerCase()}:live`;
        })
        .join('|');
    } else if (hasLinkedBrandKit) {
      versionTags = 'bk-denied';
    }

    const fieldSecurityTag = buildBrandKitContextFieldSecurityTag(provider, contextUser);
    const cacheKey = UserScopedCacheKey(contextUser?.ID, chain[0].ID.toLowerCase(), versionTags, fieldSecurityTag);
    if (cacheKey) {
      const cached = caches.senderTemplateCtxCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        if (await isCachedSenderTemplateContextValid(cached, provider, contextUser)) {
          return clonePlainJsonRecord(cached.value);
        }
        caches.senderTemplateCtxCache.delete(cacheKey);
      }
    }

    let resolvedAllLinkedBrandKits = !providerLoad.failed;
    const trackedVersionIds = new UUIDSet();
    const trackedBrandIds = new UUIDSet();
    const trackedAssetIdsByKit: Array<{ brandKitId: string; assetIds: string[] }> = [];
    const merged: Record<string, unknown> = {};
    for (let i = chain.length - 1; i >= 0; i--) {
      const s = chain[i];
      const senderBrandKitId = senderBrandKitIds[i];
      if (senderBrandKitId && canReadBrandKits && !providerLoad.hiddenIds.Has(senderBrandKitId)) {
        const providerKit = providerLoad.kitsById.get(senderBrandKitId.toLowerCase());
        if (providerKit) {
          const outcome = await this.resolveAndProjectBrandKitFromProvider(providerKit, provider, contextUser);
          if (!outcome.Cacheable) {
            resolvedAllLinkedBrandKits = false;
          }
          if (outcome.LinkedVersionID) {
            trackedVersionIds.Add(outcome.LinkedVersionID);
          }
          if (outcome.LinkedBrandID) {
            trackedBrandIds.Add(outcome.LinkedBrandID);
          }
          if (outcome.TrackedAssetsForKit) {
            trackedAssetIdsByKit.push(outcome.TrackedAssetsForKit);
          }
          if (outcome.Projected) {
            mergeBrandKitIntoSenderContext(merged, outcome.Projected);
          }
        } else if (allowSingletonFallback) {
          const resolved = await BrandKitEngine.Instance.ResolveBrandKit({ brandKitId: senderBrandKitId });
          if (resolved) {
            const visible = await this.filterResolvedBrandKitVisibility(resolved, provider, contextUser);
            if (resolved.BrandKitVersion?.ID) {
              trackedVersionIds.Add(resolved.BrandKitVersion.ID);
            }
            if (resolved.Brand?.ID) {
              trackedBrandIds.Add(resolved.Brand.ID);
            }
            if (visible && canCallerReadEntity(provider, 'MJ: Brand Kit Assets', contextUser) && Array.isArray(visible.AssetSnapshot)) {
              trackedAssetIdsByKit.push({
                brandKitId: resolved.BrandKit.ID,
                assetIds: visible.AssetSnapshot
                  .map((item) => item.AssetID)
                  .filter((id): id is string => typeof id === 'string' && id.trim().length > 0),
              });
            }
            const projected = visible ? projectResolvedBrandKitForUser(visible, provider, contextUser) : null;
            if (projected) {
              mergeBrandKitIntoSenderContext(merged, projected);
            }
          } else {
            resolvedAllLinkedBrandKits = false;
          }
        }
      }
      const rawTemplateContext = readReadableScalarField(
        sendersEntity,
        s,
        'TemplateContext',
        contextUser,
        () => s.TemplateContext,
      );
      if (rawTemplateContext) {
        try {
          Object.assign(merged, JSON.parse(rawTemplateContext) as Record<string, unknown>);
        } catch {
          // ignore malformed JSON
        }
      }
    }

    const senderTypeId = readReadableScalarField(
      sendersEntity,
      chain[0],
      'CommunicationSenderTypeID',
      contextUser,
      () => chain[0].CommunicationSenderTypeID,
    );
    const senderType = senderTypeId
      ? await this.resolveSenderTypeForProvider(senderTypeId, capturedSenderTypes, provider, contextUser)
      : undefined;
    const senderTypesEntity = typeof provider?.EntityByName === 'function' ? provider.EntityByName('MJ: Communication Sender Types') : undefined;
    const driverClass = senderType
      ? readReadableScalarField(senderTypesEntity, senderType, 'DriverClass', contextUser, () => senderType.DriverClass)
      : undefined;
    if (driverClass) {
      const driver = MJGlobal.Instance.ClassFactory.CreateInstance<BaseCommunicationSender>(
        BaseCommunicationSender,
        driverClass,
      );
      if (driver) {
        const extra = await driver.ResolveTemplateContext(chain[0], chain.slice(1), contextUser);
        Object.assign(merged, extra);
      }
    }
    const isolated = clonePlainJsonRecord(merged);
    if (cacheKey && resolvedAllLinkedBrandKits) {
      caches.senderTemplateCtxCache.set(cacheKey, {
        value: clonePlainJsonRecord(isolated),
        senderIds: chain.map((s) => s.ID),
        linkedVersionIds: Array.from(trackedVersionIds),
        linkedBrandIds: Array.from(trackedBrandIds),
        linkedAssetIdsByKit: trackedAssetIdsByKit,
        expiresAt: Date.now() + CACHE_TTL_MS,
      });
    }
    return isolated;
  }

  private async loadProviderBrandKits(
    brandKitIds: readonly string[],
    provider: IMetadataProvider | undefined,
    contextUser: UserInfo,
  ): Promise<{ kitsById: Map<string, MJBrandKitEntity>; hiddenIds: UUIDSet; failed: boolean }> {
    const kitsById = new Map<string, MJBrandKitEntity>();
    const hiddenIds = new UUIDSet();
    if (!provider || brandKitIds.length === 0 || !hasRunViewCapability(provider)) {
      return { kitsById, hiddenIds, failed: false };
    }
    try {
      const rv = RunView.FromMetadataProvider(provider);
      const queries = brandKitIds.map((id) => ({
        EntityName: 'MJ: Brand Kits',
        ExtraFilter: `ID='${EscapeSQLString(id)}'`,
        MaxRows: 1,
        ResultType: 'entity_object' as const,
      }));
      const results = await rv.RunViews<MJBrandKitEntity>(queries, contextUser);
      let failed = false;
      for (let i = 0; i < brandKitIds.length; i++) {
        const res = results[i];
        if (!res || !res.Success) {
          failed = true;
          continue;
        }
        const kit = res.Results?.[0];
        if (kit) {
          const visible = await isRecordVisibleToCaller(provider, 'MJ: Brand Kits', kit.ID, contextUser, true);
          if (visible) {
            kitsById.set(kit.ID.toLowerCase(), kit);
          } else {
            hiddenIds.Add(kit.ID);
          }
        }
      }
      return { kitsById, hiddenIds, failed };
    } catch (err) {
      LogError(
        `CommunicationSendService: failed querying MJ: Brand Kits for sender template context: ${err instanceof Error ? err.message : String(err)}`,
      );
      return { kitsById, hiddenIds, failed: true };
    }
  }

  private async resolveAndProjectBrandKitFromProvider(
    kit: MJBrandKitEntity,
    provider: IMetadataProvider | undefined,
    contextUser: UserInfo,
  ): Promise<{
    Projected: ProjectedResolvedBrandKit | null;
    Cacheable: boolean;
    LinkedVersionID?: string;
    LinkedBrandID?: string;
    TrackedAssetsForKit?: { brandKitId: string; assetIds: string[] };
  }> {
    if (!provider || !hasRunViewCapability(provider)) {
      return { Projected: null, Cacheable: false };
    }
    const hasEntityLookup = typeof provider.EntityByName === 'function';
    const brandKitsEntity = hasEntityLookup ? provider.EntityByName('MJ: Brand Kits') : undefined;
    const brandsEntity = hasEntityLookup ? provider.EntityByName('MJ: Brands') : undefined;
    const versionsEntity = hasEntityLookup ? provider.EntityByName('MJ: Brand Kit Versions') : undefined;
    const assetsEntity = hasEntityLookup ? provider.EntityByName('MJ: Brand Kit Assets') : undefined;

    const canReadPublishedVersionPtr = isEntityFieldReadable(
      brandKitsEntity,
      kit,
      'CurrentPublishedVersionID',
      contextUser,
    );
    if (!canReadPublishedVersionPtr) {
      return {
        Projected: null,
        Cacheable: Boolean(brandKitsEntity?.EffectiveReadFieldSecurityApplies),
      };
    }

    const kitId = readReadableScalarField(brandKitsEntity, kit, 'ID', contextUser, () => kit.ID) ?? '';
    const kitName = readReadableScalarField(brandKitsEntity, kit, 'Name', contextUser, () => kit.Name);
    const kitBrandId = readReadableScalarField(brandKitsEntity, kit, 'BrandID', contextUser, () => kit.BrandID) ?? null;
    const kitCurrentPublishedVersionId =
      readReadableScalarField(
        brandKitsEntity,
        kit,
        'CurrentPublishedVersionID',
        contextUser,
        () => kit.CurrentPublishedVersionID,
      ) ?? null;

    const rawKitCols: Record<string, unknown> = {};
    if (isEntityFieldReadable(brandKitsEntity, kit, 'ID', contextUser)) {
      rawKitCols['ID'] = kitId;
    }
    if (isEntityFieldReadable(brandKitsEntity, kit, 'Name', contextUser)) {
      rawKitCols['Name'] = kitName;
    }
    if (isEntityFieldReadable(brandKitsEntity, kit, 'BrandID', contextUser)) {
      rawKitCols['BrandID'] = kitBrandId;
    }
    rawKitCols['CurrentPublishedVersionID'] = kitCurrentPublishedVersionId;
    const styleCol = readReadableRawOrObjectColumn(brandKitsEntity, kit, 'Style', contextUser, () => kit.Style, () => kit.StyleObject);
    if (styleCol.readable) rawKitCols['Style'] = styleCol.value;
    const voiceCol = readReadableRawOrObjectColumn(brandKitsEntity, kit, 'Voice', contextUser, () => kit.Voice, () => kit.VoiceObject);
    if (voiceCol.readable) rawKitCols['Voice'] = voiceCol.value;
    const configCol = readReadableRawOrObjectColumn(brandKitsEntity, kit, 'Configuration', contextUser, () => kit.Configuration, () => kit.ConfigurationObject);
    if (configCol.readable) rawKitCols['Configuration'] = configCol.value;
    const policyCol = readReadableRawOrObjectColumn(brandKitsEntity, kit, 'GenerationPolicy', contextUser, () => kit.GenerationPolicy, () => kit.GenerationPolicyObject);
    if (policyCol.readable) rawKitCols['GenerationPolicy'] = policyCol.value;
    const neverInventCol = readReadableRawOrObjectColumn(brandKitsEntity, kit, 'NeverInvent', contextUser, () => kit.NeverInvent, () => kit.NeverInventObject);
    if (neverInventCol.readable) rawKitCols['NeverInvent'] = neverInventCol.value;

    const projectedKit = projectEntityShape(provider, brandKitsEntity, rawKitCols, contextUser);
    if (!('CurrentPublishedVersionID' in projectedKit)) {
      return {
        Projected: null,
        Cacheable: Boolean(brandKitsEntity?.EffectiveReadFieldSecurityApplies),
      };
    }
    const rv = RunView.FromMetadataProvider(provider);

    let brandId: string | null = 'BrandID' in projectedKit ? ((projectedKit['BrandID'] as string | null) ?? null) : null;
    let brandName: string | null = null;
    let linkedBrandId: string | undefined;
    if (kitBrandId && canCallerReadEntity(provider, 'MJ: Brands', contextUser)) {
      try {
        const brandRes = await rv.RunView<MJBrandEntity>(
          {
            EntityName: 'MJ: Brands',
            ExtraFilter: `ID='${EscapeSQLString(kitBrandId)}'`,
            MaxRows: 1,
            ResultType: 'entity_object',
          },
          contextUser,
        );
        if (brandRes.Success && brandRes.Results.length > 0) {
          const brand = brandRes.Results[0];
          const loadedBrandId = readReadableScalarField(brandsEntity, brand, 'ID', contextUser, () => brand.ID) ?? kitBrandId;
          linkedBrandId = loadedBrandId;
          const brandVisible = await isRecordVisibleToCaller(provider, 'MJ: Brands', loadedBrandId, contextUser, true);
          if (brandVisible) {
            const rawBrandCols: Record<string, unknown> = {};
            if (isEntityFieldReadable(brandsEntity, brand, 'ID', contextUser)) {
              rawBrandCols['ID'] = loadedBrandId;
            }
            if (isEntityFieldReadable(brandsEntity, brand, 'Name', contextUser)) {
              rawBrandCols['Name'] = brand.Name;
            }
            const projectedBrand = projectEntityShape(provider, brandsEntity, rawBrandCols, contextUser);
            if ('ID' in projectedBrand && typeof projectedBrand['ID'] === 'string') {
              brandId = projectedBrand['ID'];
            }
            if ('Name' in projectedBrand && typeof projectedBrand['Name'] === 'string') {
              brandName = projectedBrand['Name'];
            }
          }
        }
      } catch (err) {
        LogError(
          `CommunicationSendService: failed loading MJ: Brands '${kitBrandId}': ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    const canReadAssets = canCallerReadEntity(provider, 'MJ: Brand Kit Assets', contextUser);
    const currentPublishedId = kitCurrentPublishedVersionId?.trim() ?? '';

    if (currentPublishedId.length > 0) {
      if (!canCallerReadEntity(provider, 'MJ: Brand Kit Versions', contextUser)) {
        return { Projected: null, Cacheable: true, LinkedVersionID: currentPublishedId, LinkedBrandID: linkedBrandId };
      }
      let version: MJBrandKitVersionEntity | undefined;
      try {
        const verRes = await rv.RunView<MJBrandKitVersionEntity>(
          {
            EntityName: 'MJ: Brand Kit Versions',
            ExtraFilter: `ID='${EscapeSQLString(currentPublishedId)}'`,
            MaxRows: 1,
            ResultType: 'entity_object',
          },
          contextUser,
        );
        if (!verRes.Success) {
          return { Projected: null, Cacheable: false };
        }
        version = verRes.Results[0];
      } catch (err) {
        LogError(
          `CommunicationSendService: failed loading MJ: Brand Kit Versions '${currentPublishedId}': ${err instanceof Error ? err.message : String(err)}`,
        );
        return { Projected: null, Cacheable: false };
      }
      if (!version) {
        return { Projected: null, Cacheable: true, LinkedVersionID: currentPublishedId, LinkedBrandID: linkedBrandId };
      }
      const verId = readReadableScalarField(versionsEntity, version, 'ID', contextUser, () => version.ID) ?? currentPublishedId;
      const verKitId = readReadableScalarField(versionsEntity, version, 'BrandKitID', contextUser, () => version.BrandKitID);
      const verStatus = readReadableScalarField(versionsEntity, version, 'Status', contextUser, () => version.Status);
      if (
        !verKitId ||
        !UUIDsEqual(verKitId, kitId) ||
        verStatus !== 'Published' ||
        !(await isRecordVisibleToCaller(provider, 'MJ: Brand Kit Versions', verId, contextUser, true))
      ) {
        return { Projected: null, Cacheable: true, LinkedVersionID: verId, LinkedBrandID: linkedBrandId };
      }

      const rawVersionCols: Record<string, unknown> = {};
      if (isEntityFieldReadable(versionsEntity, version, 'ID', contextUser)) {
        rawVersionCols['ID'] = verId;
      }
      if (isEntityFieldReadable(versionsEntity, version, 'BrandKitID', contextUser)) {
        rawVersionCols['BrandKitID'] = verKitId;
      }
      if (isEntityFieldReadable(versionsEntity, version, 'VersionNumber', contextUser)) {
        rawVersionCols['VersionNumber'] = version.VersionNumber ?? null;
      }
      if (isEntityFieldReadable(versionsEntity, version, 'Status', contextUser)) {
        rawVersionCols['Status'] = verStatus;
      }
      const verConfigCol = readReadableRawOrObjectColumn(
        versionsEntity,
        version,
        'Configuration',
        contextUser,
        () => version.Configuration,
        () => version.ConfigurationObject,
      );
      if (verConfigCol.readable) rawVersionCols['Configuration'] = verConfigCol.value;
      const verAssetsCol = readReadableRawOrObjectColumn(
        versionsEntity,
        version,
        'AssetSnapshot',
        contextUser,
        () => version.AssetSnapshot,
        () => version.AssetSnapshotObject,
      );
      if (verAssetsCol.readable) rawVersionCols['AssetSnapshot'] = verAssetsCol.value;

      const projectedVersion = projectEntityShape(provider, versionsEntity, rawVersionCols, contextUser);

      const versionId =
        'CurrentPublishedVersionID' in projectedKit && typeof projectedVersion['ID'] === 'string'
          ? projectedVersion['ID']
          : null;
      const versionNumber = typeof projectedVersion['VersionNumber'] === 'number' ? projectedVersion['VersionNumber'] : null;

      let parsedConfig: IBrandKitConfiguration | undefined;
      if ('Configuration' in projectedVersion) {
        parsedConfig = parseJsonPlainObject<IBrandKitConfiguration>(projectedVersion['Configuration']);
      }

      const derivedFromVersion = projectEntityShape(
        provider,
        versionsEntity,
        {
          WebTokens: isPlainObjectRecord(parsedConfig?.WebTokens)
            ? clonePlainJsonValue(parsedConfig.WebTokens)
            : undefined,
          EditorialVoice: isPlainObjectRecord(parsedConfig?.EditorialVoice)
            ? clonePlainJsonValue(parsedConfig.EditorialVoice)
            : undefined,
          Style: isPlainObjectRecord(parsedConfig?.Style) ? clonePlainJsonValue(parsedConfig.Style) : null,
          NeverInvent: Array.isArray(parsedConfig?.NeverInvent)
            ? parsedConfig.NeverInvent.filter((item): item is string => typeof item === 'string')
            : undefined,
        },
        contextUser,
      );

      let projectedAssets: IBrandKitAssetSnapshotItem[] | undefined;
      let trackedAssetsForKit: { brandKitId: string; assetIds: string[] } | undefined;
      if (canReadAssets && 'AssetSnapshot' in projectedVersion) {
        const parsedAssets = parseJsonArray<IBrandKitAssetSnapshotItem>(projectedVersion['AssetSnapshot']);
        if (parsedAssets) {
          const visibleAssetIds = await loadVisibleBrandKitAssetIds(kitId, provider, contextUser);
          trackedAssetsForKit = {
            brandKitId: kitId,
            assetIds:
              visibleAssetIds !== null
                ? Array.from(visibleAssetIds)
                : parsedAssets
                    .map((item) => item.AssetID)
                    .filter((id): id is string => typeof id === 'string' && id.trim().length > 0),
          };
          const filteredAssets =
            visibleAssetIds !== null
              ? parsedAssets.filter((item) => item.AssetID && visibleAssetIds.Has(item.AssetID))
              : parsedAssets;
          projectedAssets = filteredAssets.map((item) => projectAssetSnapshotItemForUser(item, provider, assetsEntity, contextUser));
        }
      }

      return {
        Projected: {
          BrandKitID: typeof projectedKit['ID'] === 'string' ? projectedKit['ID'] : kitId,
          BrandKitName: typeof projectedKit['Name'] === 'string' ? projectedKit['Name'] : undefined,
          BrandID: brandId,
          BrandName: brandName,
          VersionID: versionId,
          VersionNumber: versionNumber,
          WebTokens: isPlainObjectRecord(derivedFromVersion.WebTokens) ? derivedFromVersion.WebTokens : undefined,
          AssetSnapshot: projectedAssets,
          EditorialVoice: isPlainObjectRecord(derivedFromVersion.EditorialVoice)
            ? derivedFromVersion.EditorialVoice
            : undefined,
          Style: isPlainObjectRecord(derivedFromVersion.Style)
            ? derivedFromVersion.Style
            : 'Style' in derivedFromVersion
              ? null
              : undefined,
          NeverInvent: Array.isArray(derivedFromVersion.NeverInvent) ? derivedFromVersion.NeverInvent : undefined,
        },
        Cacheable: true,
        LinkedVersionID: verId,
        LinkedBrandID: linkedBrandId,
        TrackedAssetsForKit: trackedAssetsForKit,
      };
    }

    // Live BrandKit resolution (no CurrentPublishedVersionID) — project actual source columns BEFORE deriving fields
    const liveExtraConfig =
      'Configuration' in projectedKit ? parseJsonPlainObject<Record<string, unknown>>(projectedKit['Configuration']) : undefined;
    const liveStyle =
      'Style' in projectedKit ? parseJsonPlainObject<IBrandVersionStyle>(projectedKit['Style']) ?? null : undefined;
    const liveNeverInvent =
      'NeverInvent' in projectedKit
        ? parseJsonArray<unknown>(projectedKit['NeverInvent'])?.filter((item): item is string => typeof item === 'string')
        : undefined;

    const derivedFromLive = projectEntityShape(
      provider,
      brandKitsEntity,
      {
        WebTokens: isPlainObjectRecord(liveExtraConfig?.['WebTokens'])
          ? clonePlainJsonValue(liveExtraConfig['WebTokens'] as IBrandWebTokens)
          : undefined,
        EditorialVoice: isPlainObjectRecord(liveExtraConfig?.['EditorialVoice'])
          ? clonePlainJsonValue(liveExtraConfig['EditorialVoice'] as IBrandEditorialVoice)
          : undefined,
        Style: liveStyle,
        NeverInvent: liveNeverInvent,
      },
      contextUser,
    );

    let projectedAssets: IBrandKitAssetSnapshotItem[] | undefined;
    let trackedAssetsForKit: { brandKitId: string; assetIds: string[] } | undefined;
    if (canReadAssets) {
      try {
        const assetRes = await rv.RunView<MJBrandKitAssetEntity>(
          {
            EntityName: 'MJ: Brand Kit Assets',
            ExtraFilter: `BrandKitID='${EscapeSQLString(kitId)}'`,
            ResultType: 'entity_object',
          },
          contextUser,
        );
        if (assetRes.Success) {
          const sortedAssets = [...assetRes.Results].sort((a, b) => {
            const aSeq = readReadableScalarField(assetsEntity, a, 'Sequence', contextUser, () => a.Sequence) ?? 0;
            const bSeq = readReadableScalarField(assetsEntity, b, 'Sequence', contextUser, () => b.Sequence) ?? 0;
            const seqDiff = aSeq - bSeq;
            if (seqDiff !== 0) return seqDiff;
            const aName = readReadableScalarField(assetsEntity, a, 'Name', contextUser, () => a.Name) ?? '';
            const bName = readReadableScalarField(assetsEntity, b, 'Name', contextUser, () => b.Name) ?? '';
            return aName.localeCompare(bName);
          });
          const visibleAssets = await filterVisibleRecords(provider, 'MJ: Brand Kit Assets', sortedAssets, (a) => a.ID, contextUser, true);
          trackedAssetsForKit = { brandKitId: kitId, assetIds: visibleAssets.map((a) => a.ID) };
          projectedAssets = visibleAssets.map((asset) => projectLiveAssetForUser(asset, provider, assetsEntity, contextUser));
        }
      } catch (err) {
        LogError(
          `CommunicationSendService: failed loading MJ: Brand Kit Assets for BrandKit '${kitId}': ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    return {
      Projected: {
        BrandKitID: typeof projectedKit['ID'] === 'string' ? projectedKit['ID'] : kitId,
        BrandKitName: typeof projectedKit['Name'] === 'string' ? projectedKit['Name'] : undefined,
        BrandID: brandId,
        BrandName: brandName,
        VersionID: null,
        VersionNumber: null,
        WebTokens: 'Configuration' in projectedKit && isPlainObjectRecord(derivedFromLive.WebTokens) ? derivedFromLive.WebTokens : undefined,
        AssetSnapshot: projectedAssets,
        EditorialVoice:
          'Configuration' in projectedKit && isPlainObjectRecord(derivedFromLive.EditorialVoice)
            ? derivedFromLive.EditorialVoice
            : undefined,
        Style:
          'Style' in projectedKit
            ? isPlainObjectRecord(derivedFromLive.Style)
              ? derivedFromLive.Style
              : 'Style' in derivedFromLive
                ? null
                : undefined
            : undefined,
        NeverInvent: 'NeverInvent' in projectedKit && Array.isArray(derivedFromLive.NeverInvent) ? derivedFromLive.NeverInvent : undefined,
      },
      Cacheable: true,
      LinkedBrandID: linkedBrandId,
      TrackedAssetsForKit: trackedAssetsForKit,
    };
  }

  private async filterResolvedBrandKitVisibility(
    resolved: ResolvedBrandKit,
    provider: IMetadataProvider | undefined,
    contextUser: UserInfo,
  ): Promise<ResolvedBrandKit | null> {
    if (!(await isRecordVisibleToCaller(provider, 'MJ: Brand Kits', resolved.BrandKit.ID, contextUser, false))) {
      return null;
    }
    if (
      resolved.BrandKitVersion &&
      !(await isRecordVisibleToCaller(provider, 'MJ: Brand Kit Versions', resolved.BrandKitVersion.ID, contextUser, false))
    ) {
      return null;
    }
    let visibleBrand = resolved.Brand;
    if (visibleBrand && !(await isRecordVisibleToCaller(provider, 'MJ: Brands', visibleBrand.ID, contextUser, false))) {
      visibleBrand = null;
    }
    let visibleAssets = resolved.AssetSnapshot;
    if (Array.isArray(visibleAssets) && visibleAssets.length > 0 && provider && hasRunViewCapability(provider)) {
      const visibleAssetIds = await loadVisibleBrandKitAssetIds(resolved.BrandKit.ID, provider, contextUser);
      if (visibleAssetIds !== null) {
        visibleAssets = visibleAssets.filter((item) => item.AssetID && visibleAssetIds.Has(item.AssetID));
      }
    }
    return {
      ...resolved,
      Brand: visibleBrand,
      AssetSnapshot: visibleAssets,
    };
  }

  private async loadPreference(
    preferenceID: string,
    contextUser: UserInfo,
    providerOverride?: IMetadataProvider,
  ): Promise<MJCommunicationPreferenceEntity> {
    const provider = providerOverride ?? this.getMetadataProvider();
    const caches = this.getProviderCaches(provider);
    const cacheKey = UserScopedCacheKey(contextUser?.ID, preferenceID.toLowerCase());
    if (cacheKey) {
      const cached = caches.preferenceCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        return cached.value;
      }
    }

    const rv = this.getRunView(provider);
    const res = await rv.RunView<MJCommunicationPreferenceEntity>(
      {
        EntityName: 'MJ: Communication Preferences',
        ExtraFilter: `ID='${EscapeSQLString(preferenceID)}'`,
        ResultType: 'entity_object',
      },
      contextUser,
    );
    if (!res.Success) {
      throw new Error(`Failed loading communication preference '${preferenceID}': ${res.ErrorMessage ?? 'RunView failed'}`);
    }
    if (res.Results.length === 0) {
      throw new Error(`Communication preference '${preferenceID}' was not found`);
    }
    if (cacheKey) {
      caches.preferenceCache.set(cacheKey, { value: res.Results[0], expiresAt: Date.now() + CACHE_TTL_MS });
    }
    return res.Results[0];
  }

  private async evaluateBridgesForRecipient(
    principal: PrincipalRecordRef | undefined,
    ownerPrincipal: PrincipalRecordRef | undefined,
    envelope: SendingEnvelope,
    senderID: string,
    now: Date,
    provider: IMetadataProvider | undefined,
    contextUser: UserInfo,
    preEvaluated: Map<string, ExternalConsentBridgeDecision[]>,
    discoveryCache: ConsentBridgeDiscoveryCache,
  ): Promise<{
    PrincipalDecisions: ExternalConsentBridgeDecision[];
    OwnerDecisions: ExternalConsentBridgeDecision[];
  }> {
    const evaluateRef = async (ref: PrincipalRecordRef): Promise<ExternalConsentBridgeDecision[]> => {
      const key = PrincipalRecordKey(ref, provider);
      let res = preEvaluated.get(key);
      if (!res) {
        res = await EvaluateConsentBridges(
          {
            Principal: ref,
            ChannelID: envelope.ChannelID,
            PreferenceID: envelope.PreferenceID,
            SenderID: senderID,
            MessageClass: envelope.MessageClass,
            Now: now,
            Provider: provider,
          },
          contextUser,
          discoveryCache,
          this.config.BridgeEvalTimeoutMs,
        );
        preEvaluated.set(key, res);
      }
      return res;
    };

    const principalDecisions = principal ? await evaluateRef(principal) : [];
    const hasDistinctOwner = Boolean(
      ownerPrincipal &&
        (!principal || PrincipalRecordKey(ownerPrincipal, provider) !== PrincipalRecordKey(principal, provider)),
    );
    const ownerDecisions = hasDistinctOwner && ownerPrincipal ? await evaluateRef(ownerPrincipal) : [];

    return {
      PrincipalDecisions: principalDecisions,
      OwnerDecisions: ownerDecisions,
    };
  }

  private async resolveAllAttributes(
    records: PrincipalRecordRef[],
    contextUser: UserInfo,
  ): Promise<Map<string, PrincipalAttributes>> {
    const out = new Map<string, PrincipalAttributes>();
    if (records.length === 0) return out;
    const driver = CreatePrincipalDriver(records[0].EntityID);
    if (!driver) return out;
    return driver.ResolveAttributes(records, contextUser);
  }

  private async resolveAllJurisdictions(
    records: PrincipalRecordRef[],
    contextUser: UserInfo,
  ): Promise<Map<string, string | null>> {
    const out = new Map<string, string | null>();
    if (records.length === 0) return out;
    const driver = CreatePrincipalDriver(records[0].EntityID);
    if (!driver) return out;
    return driver.ResolveJurisdiction(records, contextUser);
  }

  private collectEndpointIds(
    resolvedMap: Map<string, ResolvedEndpoint[]>,
    recipients: EvaluateEligibilityParams['Recipients'],
  ): string[] {
    const ids = new Set<string>();
    for (const list of resolvedMap.values()) {
      for (const ep of list) ids.add(ep.CommunicationEndpointID);
    }
    for (const r of recipients) {
      if (r.Endpoint?.CommunicationEndpointID) {
        ids.add(r.Endpoint.CommunicationEndpointID);
      }
    }
    return Array.from(ids);
  }

  private resolveChannelType(channelID: string): string | undefined {
    return CommunicationEngineBase.Instance.BaseMessageTypes.find((t) => UUIDsEqual(t.ID, channelID))?.Type;
  }

  private async batchLoadAdHocEndpoints(
    recipients: EvaluateEligibilityParams['Recipients'],
    channelID: string,
    contextUser: UserInfo,
    additionalEndpointIds: ReadonlyArray<string> = [],
  ): Promise<Map<string, MJCommunicationEndpointEntity>> {
    const out = new Map<string, MJCommunicationEndpointEntity>();
    const ids = new UUIDSet(additionalEndpointIds);
    const hashes = new Set<string>();
    const channelType = this.resolveChannelType(channelID);

    for (const rec of recipients) {
      if (rec.Endpoint?.CommunicationEndpointID) {
        ids.Add(rec.Endpoint.CommunicationEndpointID);
      }
      if (rec.Endpoint?.Address) {
        const norm = NormalizeEndpointAddress(rec.Endpoint.Address, channelType);
        if (norm) {
          hashes.add(norm.ValueHash);
        }
      }
    }

    if (ids.Size === 0 && hashes.size === 0) {
      return out;
    }

    const clauses: string[] = [];
    if (ids.Size > 0) {
      const idList = Array.from(ids).map((id) => `'${EscapeSQLString(id)}'`).join(',');
      clauses.push(`ID IN (${idList})`);
    }
    if (hashes.size > 0) {
      const hashList = Array.from(hashes).map((h) => `'${EscapeSQLString(h)}'`).join(',');
      clauses.push(`(BaseMessageTypeID='${EscapeSQLString(channelID)}' AND ValueHash IN (${hashList}))`);
    }

    const rv = this.getRunView();
    const res = await rv.RunView<MJCommunicationEndpointEntity>(
      {
        EntityName: 'MJ: Communication Endpoints',
        ExtraFilter: clauses.join(' OR '),
        ResultType: 'entity_object',
      },
      contextUser,
    );
    if (res.Success) {
      for (const ep of res.Results) {
        out.set(ep.ID.toLowerCase(), ep);
        if (ep.ValueHash) {
          out.set(`hash:${ep.ValueHash}`, ep);
        }
      }
    }
    return out;
  }

  private async pickEndpointForRecipient(
    rec: EvaluateEligibilityParams['Recipients'][number],
    channelID: string,
    resolvedMap: Map<string, ResolvedEndpoint[]>,
    contextUser: UserInfo,
    adHocEndpointMap?: Map<string, MJCommunicationEndpointEntity>,
  ): Promise<ResolvedEndpoint | undefined> {
    if (rec.Endpoint?.CommunicationEndpointID) {
      const entity =
        adHocEndpointMap?.get(rec.Endpoint.CommunicationEndpointID.toLowerCase()) ??
        (await this.loadEndpointEntity(rec.Endpoint.CommunicationEndpointID, contextUser));
      if (entity) {
        return {
          CommunicationEndpointID: entity.ID,
          ChannelID: entity.BaseMessageTypeID,
          NormalizedValue: entity.NormalizedValue ?? '',
          ValueHash: entity.ValueHash,
          RawValue: entity.NormalizedValue ?? '',
          Domain: entity.Domain ?? undefined,
          EndpointEntity: entity,
        };
      }
      if (!rec.Endpoint.Address) {
        return undefined;
      }
    }

    if (rec.Endpoint?.Address) {
      const channelType = this.resolveChannelType(channelID);
      const norm = NormalizeEndpointAddress(rec.Endpoint.Address, channelType);
      if (!norm) return undefined;
      const hash = norm.ValueHash;
      const cachedEp = adHocEndpointMap?.get(`hash:${hash}`);
      if (cachedEp) {
        return {
          CommunicationEndpointID: cachedEp.ID,
          ChannelID: cachedEp.BaseMessageTypeID,
          NormalizedValue: norm.NormalizedValue,
          ValueHash: hash,
          RawValue: norm.RawValue,
          Domain: norm.Domain,
          EndpointEntity: cachedEp,
        };
      }
      const rv = this.getRunView();
      const res = await rv.RunView<MJCommunicationEndpointEntity>(
        {
          EntityName: 'MJ: Communication Endpoints',
          ExtraFilter: `BaseMessageTypeID='${EscapeSQLString(channelID)}' AND ValueHash='${EscapeSQLString(hash)}'`,
          ResultType: 'entity_object',
        },
        contextUser,
      );
      if (res.Success && res.Results.length > 0) {
        const ep = res.Results[0];
        return {
          CommunicationEndpointID: ep.ID,
          ChannelID: ep.BaseMessageTypeID,
          NormalizedValue: norm.NormalizedValue,
          ValueHash: hash,
          RawValue: norm.RawValue,
          Domain: norm.Domain,
          EndpointEntity: ep,
        };
      }
    }

    if (rec.Principal) {
      return resolvedMap.get(PrincipalRecordKey(rec.Principal, this.getMetadataProvider()))?.[0];
    }

    return undefined;
  }

  private async loadEndpointEntity(
    endpointID: string,
    contextUser: UserInfo,
  ): Promise<MJCommunicationEndpointEntity | undefined> {
    const rv = this.getRunView();
    const res = await rv.RunView<MJCommunicationEndpointEntity>(
      {
        EntityName: 'MJ: Communication Endpoints',
        ExtraFilter: `ID='${EscapeSQLString(endpointID)}'`,
        ResultType: 'entity_object',
      },
      contextUser,
    );
    return res.Success && res.Results.length > 0 ? res.Results[0] : undefined;
  }

  private async loadSuppressions(
    endpointIds: string[],
    principals: PrincipalRecordRef[],
    contextUser: UserInfo,
  ): Promise<MJCommunicationSuppressionEntity[]> {
    const clauses: string[] = [];
    if (endpointIds.length > 0) {
      const quoted = endpointIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
      clauses.push(`CommunicationEndpointID IN (${quoted})`);
    }
    if (principals.length > 0) {
      const quoted = BuildPrincipalRecordIdSqlInList(principals, this.getMetadataProvider());
      clauses.push(`RecordID IN (${quoted})`);
    }
    if (clauses.length === 0) return [];

    const rv = this.getRunView();
    const res = await rv.RunView<MJCommunicationSuppressionEntity>(
      {
        EntityName: 'MJ: Communication Suppressions',
        ExtraFilter: `Status='Active' AND (${clauses.join(' OR ')})`,
        ResultType: 'entity_object',
      },
      contextUser,
    );
    if (!res.Success) {
      throw new Error(`Failed loading communication suppressions: ${res.ErrorMessage ?? 'RunView failed'}`);
    }
    return res.Results;
  }

  /**
   * Loads each principal's choice for a preference across the whole sender chain (the sender, its
   * ancestors, and sender-less rows), the same reach suppressions have. See
   * {@link PickEffectivePrincipalPreference} for which row wins.
   */
  private async loadPrincipalPreferences(
    principals: PrincipalRecordRef[],
    preferenceID: string,
    senderChain: MJCommunicationSenderEntity[],
    contextUser: UserInfo,
  ): Promise<Map<string, MJCommunicationPrincipalPreferenceEntity>> {
    const out = new Map<string, MJCommunicationPrincipalPreferenceEntity>();
    if (principals.length === 0) return out;

    const metadataProvider = this.getMetadataProvider();
    const quoted = BuildPrincipalRecordIdSqlInList(principals, metadataProvider);
    const senderIds = senderChain.map((s) => `'${EscapeSQLString(s.ID)}'`).join(',');
    const rv = this.getRunView();
    const res = await rv.RunView<MJCommunicationPrincipalPreferenceEntity>(
      {
        EntityName: 'MJ: Communication Principal Preferences',
        ExtraFilter: `CommunicationPreferenceID='${EscapeSQLString(preferenceID)}' AND RecordID IN (${quoted}) AND (CommunicationSenderID IN (${senderIds}) OR CommunicationSenderID IS NULL)`,
        ResultType: 'entity_object',
      },
      contextUser,
    );
    if (!res.Success) {
      throw new Error(`Failed loading communication principal preferences: ${res.ErrorMessage ?? 'RunView failed'}`);
    }
    const byPrincipal = new Map<string, MJCommunicationPrincipalPreferenceEntity[]>();
    for (const pp of res.Results) {
      const key = PrincipalRecordKey({ EntityID: pp.EntityID, RecordID: pp.RecordID }, metadataProvider);
      byPrincipal.set(key, [...(byPrincipal.get(key) ?? []), pp]);
    }
    const chainIds = senderChain.map((s) => s.ID);
    for (const [key, rows] of byPrincipal) {
      const winner = PickEffectivePrincipalPreference(rows, chainIds);
      if (winner) out.set(key, winner);
    }
    return out;
  }

  private checkTransactionalAuthorization(
    contextUser: UserInfo,
  ): { Allowed: boolean; ErrorMessage?: string } {
    if (contextUser.IsOwner) {
      return { Allowed: true };
    }
    const authorizations = CommunicationEngineBase.Instance.ProviderToUse?.Authorizations ?? [];
    const targetAuth =
      authorizations.find((a) => a.Name?.trim().toLowerCase() === 'communications: send transactional') ??
      authorizations.find((a) => a.Name?.trim().toLowerCase() === 'communications: admin');
    if (targetAuth && new AuthorizationEvaluator().UserCanExecuteWithAncestors(targetAuth, contextUser, authorizations)) {
      return { Allowed: true };
    }
    return {
      Allowed: false,
      ErrorMessage: 'Owner privileges or "Communications: Send Transactional" authorization required for Transactional sends',
    };
  }

  private async checkSenderPermission(
    sender: MJCommunicationSenderEntity,
    contextUser: UserInfo,
    providerOverride?: IMetadataProvider,
  ): Promise<{ Allowed: boolean; ErrorMessage?: string }> {
    const provider = providerOverride ?? this.getMetadataProvider();
    const chain = await this.loadSenderAncestry(sender, contextUser, provider);
    const ancestorIds = chain.slice(1).map((s) => `'${EscapeSQLString(s.ID)}'`);
    const filter =
      ancestorIds.length > 0
        ? `CommunicationSenderID='${EscapeSQLString(sender.ID)}' OR (CommunicationSenderID IN (${ancestorIds.join(',')}) AND AppliesToChildSenders=1)`
        : `CommunicationSenderID='${EscapeSQLString(sender.ID)}'`;

    const rv = this.getRunView(provider);
    const res = await rv.RunView<MJCommunicationSenderPermissionEntity>(
      {
        EntityName: 'MJ: Communication Sender Permissions',
        ExtraFilter: filter,
        ResultType: 'entity_object',
      },
      contextUser,
    );
    if (!res.Success) {
      return {
        Allowed: false,
        ErrorMessage: `Failed verifying sender permissions: ${res.ErrorMessage ?? 'RunView failed'}`,
      };
    }
    if (res.Results.length === 0) {
      // No ACL rows configured on sender chain — sender is unrestricted
      return { Allowed: true };
    }

    const userRoleIds = new UUIDSet((contextUser.UserRoles ?? []).map((ur) => ur.RoleID));
    const hasSend = res.Results.some((perm) => {
      if (perm.PermissionLevel !== 'Send' && perm.PermissionLevel !== 'Manage') {
        return false;
      }
      if (perm.UserID !== null && UUIDsEqual(perm.UserID, contextUser.ID)) {
        return true;
      }
      return perm.RoleID !== null && userRoleIds.Has(perm.RoleID);
    });

    if (!hasSend) {
      return {
        Allowed: false,
        ErrorMessage: `User lacks Send permission for sender '${sender.Name}'`,
      };
    }
    return { Allowed: true };
  }

  private async verifySendingDomain(
    providerID: string,
    domain: string | null,
    credentialID: string | null,
    contextUser: UserInfo,
  ): Promise<boolean> {
    if (!domain) return false;
    const credClause = credentialID
      ? `CredentialID='${EscapeSQLString(credentialID)}'`
      : `CredentialID IS NULL`;
    const rv = this.getRunView();
    const res = await rv.RunView<MJCommunicationSendingDomainEntity>(
      {
        EntityName: 'MJ: Communication Sending Domains',
        ExtraFilter: `CommunicationProviderID='${EscapeSQLString(providerID)}' AND Domain='${EscapeSQLString(domain)}' AND ${credClause} AND Status='Verified'`,
        ResultType: 'simple',
        Fields: ['ID'],
      },
      contextUser,
    );
    return res.Success && res.Results.length > 0;
  }

  /**
   * Loads the run's existing logs for these endpoints only (one read per 200 endpoints, so a
   * normal chunk is one read). Returns `undefined` when a read fails; callers then look each log
   * up individually.
   */
  private async batchLoadRunLogs(
    runID: string,
    endpointIds: string[],
    contextUser: UserInfo,
  ): Promise<Map<string, MJCommunicationLogEntity> | undefined> {
    const map = new Map<string, MJCommunicationLogEntity>();
    const unique = [...new UUIDSet(endpointIds)];
    const rv = this.getRunView();
    for (let i = 0; i < unique.length; i += RUN_LOG_ENDPOINT_CHUNK) {
      const quoted = unique.slice(i, i + RUN_LOG_ENDPOINT_CHUNK).map((id) => `'${EscapeSQLString(id)}'`).join(',');
      const res = await rv.RunView<MJCommunicationLogEntity>(
        {
          EntityName: 'MJ: Communication Logs',
          ExtraFilter: `CommunicationRunID='${EscapeSQLString(runID)}' AND CommunicationEndpointID IN (${quoted})`,
          ResultType: 'entity_object',
        },
        contextUser,
      );
      if (!res.Success) {
        return undefined;
      }
      for (const log of res.Results) {
        if (log.CommunicationEndpointID) {
          map.set(log.CommunicationEndpointID.toLowerCase(), log);
        }
      }
    }
    return map;
  }

  private async claimOrCreateCommunicationLog(
    params: SendToPrincipalsParams,
    sender: MJCommunicationSenderEntity,
    providerID: string,
    pmtID: string | undefined,
    runID: string,
    target: SendableRecipient,
    initialStatus: 'In-Progress' | 'Pending',
    contextUser: UserInfo,
    deferredPayload?: MessagePayload,
    existingLogsByEndpoint?: Map<string, MJCommunicationLogEntity>,
    delegatedContext?: ResolvedDelegatedSendContext,
    recipientCorrelationData?: RecipientSendTarget['CorrelationData'],
  ): Promise<{
    Log?: MJCommunicationLogEntity;
    AlreadySent?: boolean;
    FailureReason?: string;
    FailureDetail?: string;
  }> {
    if (!pmtID) {
      return { FailureReason: 'MissingProviderMessageType', FailureDetail: 'No provider message type found for channel' };
    }

    const findExisting = async (): Promise<{
      Success: boolean;
      Log?: MJCommunicationLogEntity;
      ErrorMessage?: string;
    }> => {
      const rv = this.getRunView();
      const existingRes = await rv.RunView<MJCommunicationLogEntity>(
        {
          EntityName: 'MJ: Communication Logs',
          ExtraFilter: `CommunicationRunID='${EscapeSQLString(runID)}' AND CommunicationEndpointID='${EscapeSQLString(target.Endpoint.CommunicationEndpointID)}'`,
          MaxRows: 1,
          ResultType: 'entity_object',
        },
        contextUser,
      );
      if (!existingRes.Success) {
        return { Success: false, ErrorMessage: existingRes.ErrorMessage ?? 'RunView failed' };
      }
      return { Success: true, Log: existingRes.Results[0] };
    };

    const handleExisting = async (
      existing: MJCommunicationLogEntity,
    ): Promise<{
      Log?: MJCommunicationLogEntity;
      AlreadySent?: boolean;
      FailureReason?: string;
      FailureDetail?: string;
    }> => {
      if (existing.Status === 'Complete' || Boolean(existing.ProviderMessageID)) {
        return { Log: existing, AlreadySent: true };
      }
      const existingIsDelegated = isDelegatedComplianceDecision(existing.ComplianceDecision);
      if (existingIsDelegated) {
        // Delegated logs can NEVER be re-claimed or resent (neither under org credentials nor under
        // delegated credentials), because providers such as Microsoft Graph return no ProviderMessageID
        // and replaying an uncertain or failed delegated send risks duplicate sends or credential drift.
        if (existing.Status === 'In-Progress') {
          return {
            FailureReason: IsStaleInProgressLog(existing) ? 'OutcomeUnknown' : 'LogAlreadyInProgress',
            FailureDetail: `Delegated CommunicationLog ${existing.ID} is In-Progress and cannot be re-claimed or resent`,
          };
        }
        return {
          FailureReason: 'DelegatedLogCannotBeReclaimed',
          FailureDetail: `Delegated CommunicationLog ${existing.ID} (${existing.Status}) cannot be re-claimed or resent`,
        };
      }
      if (params.Envelope.DelegatedSender) {
        return {
          FailureReason: 'DelegatedLogMismatch',
          FailureDetail: `CommunicationLog ${existing.ID} was created without DelegatedSender and cannot be re-claimed by a delegated send`,
        };
      }
      if (initialStatus === 'Pending') {
        return { Log: existing };
      }
      let reclaimStale = false;
      if (existing.Status === 'In-Progress') {
        if (!IsStaleInProgressLog(existing)) {
          return {
            FailureReason: 'LogAlreadyInProgress',
            FailureDetail: `CommunicationLog ${existing.ID} is already In-Progress without a ProviderMessageID`,
          };
        }
        const guarantee = await this.ResolveDeliveryGuarantee(params.Envelope, runID, sender, providerID, contextUser);
        if (guarantee !== 'At Least Once') {
          return {
            FailureReason: 'OutcomeUnknown',
            FailureDetail: `CommunicationLog ${existing.ID} has been In-Progress for over ${STALE_IN_PROGRESS_MINUTES} minutes without a ProviderMessageID. The provider may already have the message, and the delivery guarantee is ${guarantee}, so it was not resent.`,
          };
        }
        reclaimStale = true;
      }
      const claimed = await this.tryAtomicClaimLog(existing.ID, contextUser, reclaimStale);
      if (claimed.Result === 'claimed') {
        existing.Status = 'In-Progress';
        return { Log: existing };
      }
      if (claimed.Result === 'already-claimed') {
        return {
          FailureReason: 'LogAlreadyInProgress',
          FailureDetail: `CommunicationLog ${existing.ID} was claimed concurrently`,
        };
      }
      LogError(`CommunicationSendService: could not claim CommunicationLog ${existing.ID}: ${claimed.Detail}`);
      return { FailureReason: 'LogClaimFailed', FailureDetail: claimed.Detail };
    };

    if (params.CommunicationRunID) {
      const preloaded = existingLogsByEndpoint?.get(target.Endpoint.CommunicationEndpointID.toLowerCase());
      if (preloaded) {
        return handleExisting(preloaded);
      }
      if (!existingLogsByEndpoint) {
        const lookup = await findExisting();
        if (!lookup.Success) {
          return { FailureReason: 'LogLookupFailed', FailureDetail: lookup.ErrorMessage };
        }
        if (lookup.Log) {
          return handleExisting(lookup.Log);
        }
      }
    }

    const md = CommunicationEngineBase.Instance.ProviderToUse;
    const bookkeepingUser = CommunicationEngineBase.Instance.ContextUser ?? contextUser;
    const log = await md.GetEntityObject<MJCommunicationLogEntity>(
      'MJ: Communication Logs',
      bookkeepingUser,
    );
    log.CommunicationRunID = runID;
    log.CommunicationProviderID = providerID;
    log.CommunicationProviderMessageTypeID = pmtID;
    log.CommunicationSenderID = sender.ID;
    log.CommunicationPreferenceID = params.Envelope.PreferenceID ?? null;
    log.CommunicationEndpointID = target.Endpoint.CommunicationEndpointID;
    log.RecipientAddress = target.Endpoint.NormalizedValue;
    log.EntityID = target.Principal?.EntityID ?? null;
    log.RecordID = target.Principal
      ? NormalizePrincipalRecordID(target.Principal.EntityID, target.Principal.RecordID, md)
      : null;
    log.MessageClass = params.Envelope.MessageClass;
    log.ScheduledAt = target.DeferUntil ?? params.Envelope.ScheduledAt ?? null;
    log.UnsubscribeToken = randomUUID();
    log.TrackingToken = randomUUID();
    log.Direction = 'Sending';
    log.Status = initialStatus;
    log.MessageDate = new Date();
    log.IsDryRun = Boolean(params.Envelope.DryRun);
    log.DeferredPayload = initialStatus === 'Pending' && deferredPayload ? JSON.stringify(deferredPayload) : null;
    const mergedCorrelation = mergeCorrelationData(params.Envelope.CorrelationData, recipientCorrelationData);
    log.CorrelationData = mergedCorrelation ? JSON.stringify(mergedCorrelation) : null;
    log.ComplianceDecision = JSON.stringify({
      Decision: target.Decision,
      Obligations: target.Obligations,
      ...target.AuditSnapshot,
      ...(delegatedContext
        ? {
            [DELEGATED_SENDER_DECISION_KEY]: {
              UserID: delegatedContext.UserID,
              ConnectedAccountID: delegatedContext.ConnectedAccountID,
            },
          }
        : {}),
    });

    if (await log.Save()) {
      return { Log: log };
    }

    const saveErr = log.LatestResult?.CompleteMessage ?? 'Failed to save CommunicationLog';
    // Re-check for a concurrent winner on (CommunicationRunID, CommunicationEndpointID)
    const winner = await findExisting();
    if (winner.Success && winner.Log) {
      return handleExisting(winner.Log);
    }
    LogError(`CommunicationSendService: ${saveErr}`);
    return { FailureReason: 'LogCreationFailed', FailureDetail: saveErr };
  }

  /**
   * Records that one chunk of a run has finished, as a `MJ: Communication Run Chunks` row, and ends
   * the run when every chunk is recorded.
   *
   * - A redelivered chunk finds its existing row (unique on run and chunk index) and is not counted
   *   twice. A chunk that was refused (`Failed`) and later succeeds on a retry has its row updated.
   * - When the run's `ChunkCount` chunks are recorded, the run's `Status` becomes `Complete`, or
   *   `Failed` if any chunk was refused, and `EndedAt` is set. Two chunks finishing together may
   *   both write that same final state, which is harmless.
   * - Logs cannot be counted instead: blocked recipients write none, and recipients sharing an
   *   address share one.
   *
   * Failures are logged and leave the run open; they never fail the chunk's send.
   *
   * @returns `true` when this call ended the run.
   */
  public async RecordRunChunkDone(
    runID: string,
    chunk: RunChunkPosition,
    outcome: RunChunkOutcome,
    contextUser: UserInfo,
  ): Promise<boolean> {
    try {
      const recorded = await this.upsertRunChunk(runID, chunk, outcome, contextUser);
      if (!recorded) return false;
      return await this.endRunIfAllChunksRecorded(runID, chunk.Count, contextUser);
    } catch (err) {
      LogError(`CommunicationSendService: failed recording chunk ${chunk.Index} of run ${runID}: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  }

  /** Creates or updates the chunk's row. Returns false (already logged) when it could not be saved. */
  private async upsertRunChunk(
    runID: string,
    chunk: RunChunkPosition,
    outcome: RunChunkOutcome,
    contextUser: UserInfo,
  ): Promise<boolean> {
    const existing = await this.loadRunChunk(runID, chunk.Index, contextUser);
    if (existing) {
      if (existing.Status === 'Complete' || outcome.Status === 'Failed') return true;
      return this.saveRunChunk(existing, outcome, runID, chunk);
    }
    const md = CommunicationEngineBase.Instance.ProviderToUse;
    const row = await md.GetEntityObject<MJCommunicationRunChunkEntity>('MJ: Communication Run Chunks', contextUser);
    row.CommunicationRunID = runID;
    row.ChunkIndex = chunk.Index;
    if (await this.saveRunChunk(row, outcome, runID, chunk)) return true;
    // Lost a race with a concurrent redelivery of the same chunk: its row now exists.
    return (await this.loadRunChunk(runID, chunk.Index, contextUser)) !== undefined;
  }

  private async saveRunChunk(
    row: MJCommunicationRunChunkEntity,
    outcome: RunChunkOutcome,
    runID: string,
    chunk: RunChunkPosition,
  ): Promise<boolean> {
    row.Status = outcome.Status;
    row.RecipientCount = outcome.RecipientCount;
    row.ErrorMessage = outcome.ErrorMessage ?? null;
    row.CompletedAt = new Date();
    if (await row.Save()) return true;
    LogError(`CommunicationSendService: failed saving chunk ${chunk.Index} of run ${runID}: ${row.LatestResult?.CompleteMessage ?? 'unknown error'}`);
    return false;
  }

  private async loadRunChunk(
    runID: string,
    chunkIndex: number,
    contextUser: UserInfo,
  ): Promise<MJCommunicationRunChunkEntity | undefined> {
    const res = await this.getRunView().RunView<MJCommunicationRunChunkEntity>(
      {
        EntityName: 'MJ: Communication Run Chunks',
        ExtraFilter: `CommunicationRunID='${EscapeSQLString(runID)}' AND ChunkIndex=${Math.trunc(chunkIndex)}`,
        MaxRows: 1,
        ResultType: 'entity_object',
        BypassCache: true,
      },
      contextUser,
    );
    if (!res.Success) throw new Error(res.ErrorMessage || 'Failed loading the communication run chunk');
    return res.Results[0];
  }

  /** Ends the run when every chunk is recorded. Returns true when this call changed the run. */
  private async endRunIfAllChunksRecorded(runID: string, chunkCount: number, contextUser: UserInfo): Promise<boolean> {
    const rv = this.getRunView();
    const [runRes, chunksRes] = await rv.RunViews(
      [
        {
          EntityName: 'MJ: Communication Runs',
          ExtraFilter: `ID='${EscapeSQLString(runID)}'`,
          MaxRows: 1,
          ResultType: 'entity_object',
          BypassCache: true,
        },
        {
          EntityName: 'MJ: Communication Run Chunks',
          ExtraFilter: `CommunicationRunID='${EscapeSQLString(runID)}'`,
          Fields: ['ID', 'Status'],
          ResultType: 'simple',
          IgnoreMaxRows: true,
          BypassCache: true,
        },
      ],
      contextUser,
    );
    if (!runRes.Success || !chunksRes.Success) {
      throw new Error(runRes.ErrorMessage || chunksRes.ErrorMessage || 'Failed loading run progress');
    }
    const run = runRes.Results[0] as MJCommunicationRunEntity | undefined;
    if (!run) throw new Error('run not found');
    const chunks = chunksRes.Results as Array<{ ID: string; Status: MJCommunicationRunChunkEntity['Status'] }>;
    const expected = run.ChunkCount ?? chunkCount;
    if (chunks.length < expected) return false;
    const finalStatus: MJCommunicationRunEntity['Status'] = chunks.some((c) => c.Status === 'Failed') ? 'Failed' : 'Complete';
    if (run.Status === finalStatus && run.EndedAt) return false;
    run.Status = finalStatus;
    run.EndedAt = run.EndedAt ?? new Date();
    if (run.ChunkCount == null) run.ChunkCount = expected;
    if (await run.Save()) return true;
    throw new Error(run.LatestResult?.CompleteMessage || 'Failed ending the communication run');
  }

  /**
   * Stores the chunk count (and the envelope's delivery guarantee, when it sets one) on a run before
   * its chunks are queued, so the last chunk knows when the run is finished.
   */
  private async prepareChunkedRun(
    run: MJCommunicationRunEntity,
    chunkCount: number,
    deliveryGuarantee: DeliveryGuarantee | undefined,
  ): Promise<{ Success: boolean; ErrorMessage?: string }> {
    run.ChunkCount = chunkCount;
    if (deliveryGuarantee) run.DeliveryGuarantee = deliveryGuarantee;
    if (await run.Save()) return { Success: true };
    return {
      Success: false,
      ErrorMessage: `Failed to record the chunk count on communication run ${run.ID}: ${run.LatestResult?.CompleteMessage ?? 'unknown error'}`,
    };
  }

  /**
   * Resolves the delivery guarantee for a send: the envelope's, then the run's, then the sender's
   * and its ancestors' (nearest first), then the provider's, then {@link DEFAULT_DELIVERY_GUARANTEE}.
   * A lookup that fails resolves to At Most Once, the setting that never sends twice.
   */
  public async ResolveDeliveryGuarantee(
    envelope: SendingEnvelope,
    runID: string | undefined,
    sender: MJCommunicationSenderEntity,
    providerID: string,
    contextUser: UserInfo,
  ): Promise<DeliveryGuarantee> {
    if (envelope.DelegatedSender) return 'At Most Once';
    if (envelope.DeliveryGuarantee) return envelope.DeliveryGuarantee;
    try {
      const runGuarantee = runID ? await this.loadRunDeliveryGuarantee(runID, contextUser) : null;
      const chain = await this.loadSenderAncestry(sender, contextUser);
      const provider = CommunicationEngineBase.Instance.Providers.find((p) => UUIDsEqual(p.ID, providerID));
      return PickDeliveryGuarantee([runGuarantee, ...chain.map((c) => c.DeliveryGuarantee), provider?.DeliveryGuarantee]);
    } catch (err) {
      LogError(`CommunicationSendService: could not resolve the delivery guarantee; using At Most Once: ${err instanceof Error ? err.message : String(err)}`);
      return 'At Most Once';
    }
  }

  private async loadRunDeliveryGuarantee(runID: string, contextUser: UserInfo): Promise<DeliveryGuarantee | null> {
    const res = await this.getRunView().RunView<{ ID: string; DeliveryGuarantee: DeliveryGuarantee | null }>(
      {
        EntityName: 'MJ: Communication Runs',
        ExtraFilter: `ID='${EscapeSQLString(runID)}'`,
        Fields: ['ID', 'DeliveryGuarantee'],
        MaxRows: 1,
        ResultType: 'simple',
      },
      contextUser,
    );
    if (!res.Success) throw new Error(res.ErrorMessage || 'Failed loading the communication run');
    return res.Results[0]?.DeliveryGuarantee ?? null;
  }

  private getRunView(provider?: IMetadataProvider): RunView {
    return RunView.FromMetadataProvider(provider ?? this.getMetadataProvider());
  }

  /**
   * Pre-send compliance gate method for direct `SendSingleMessage` / `SendMessages` callers
   * (triggered when `Message.CheckComplianceGate` is `true` or `MJ_COMMS_COMPLIANCE_GATE=true`):
   * checks endpoint status and active suppressions for a single recipient address.
   */
  public async CheckComplianceGate(
    channelID: string,
    recipientAddress: string,
    messageClass: MessageClass,
    contextUser: UserInfo,
  ): Promise<{ Allowed: boolean; Reason?: string; Detail?: string }> {
    return this.CheckComplianceGateBatch(channelID, [recipientAddress], messageClass, contextUser);
  }

  /**
   * Batched pre-send compliance gate method for direct `SendSingleMessage` / `SendMessages` callers:
   * checks endpoint status and active suppressions across all recipient addresses
   * in at most two RunView calls instead of querying inside a per-recipient loop.
   */
  public async CheckComplianceGateBatch(
    channelID: string,
    recipientAddresses: ReadonlyArray<string>,
    messageClass: MessageClass,
    contextUser: UserInfo,
  ): Promise<{ Allowed: boolean; Reason?: string; Detail?: string }> {
    const channelType = this.resolveChannelType(channelID);
    const hashes = new Set<string>();
    for (const raw of recipientAddresses) {
      const trimmed = raw.trim();
      if (!trimmed) continue;
      const norm = NormalizeEndpointAddress(trimmed, channelType);
      hashes.add(norm?.ValueHash ?? ComputeEndpointHash(trimmed.toLowerCase()));
    }
    if (hashes.size === 0) {
      return { Allowed: true };
    }

    const hashList = Array.from(hashes)
      .map((h) => `'${EscapeSQLString(h)}'`)
      .join(',');
    const rv = this.getRunView();
    const epRes = await rv.RunView<MJCommunicationEndpointEntity>(
      {
        EntityName: 'MJ: Communication Endpoints',
        ExtraFilter: `BaseMessageTypeID='${EscapeSQLString(channelID)}' AND ValueHash IN (${hashList})`,
        ResultType: 'entity_object',
      },
      contextUser,
    );
    if (!epRes.Success) {
      return {
        Allowed: false,
        Reason: 'GateLookupFailed',
        Detail: epRes.ErrorMessage ?? 'Failed to query communication endpoints',
      };
    }
    if (epRes.Results.length === 0) {
      return { Allowed: true };
    }

    for (const endpoint of epRes.Results) {
      if (endpoint.Status === 'Hard Bounced' || endpoint.Status === 'Invalid' || endpoint.Status === 'Erased') {
        return {
          Allowed: false,
          Reason: endpoint.Status,
          Detail: `Blocked by endpoint status '${endpoint.Status}'`,
        };
      }
      if (endpoint.Status === 'Complained' && messageClass !== 'Transactional') {
        return {
          Allowed: false,
          Reason: 'Spam Complaint',
          Detail: `Blocked by endpoint status 'Complained'`,
        };
      }
    }

    const supRes = await this.loadActiveSuppressions(epRes.Results.map((e) => e.ID), contextUser);
    if (!supRes.Suppressions) {
      return { Allowed: false, Reason: 'GateLookupFailed', Detail: supRes.ErrorMessage };
    }
    return this.evaluateSuppressions(supRes.Suppressions, messageClass);
  }

  /**
   * Active suppressions that reach these endpoints: those on the endpoint itself, and those on any
   * principal that has used it (through `MJ: Communication Endpoint Principals`), so a principal
   * that unsubscribed is not mailed at an address recorded under it. Fails closed on any read error.
   */
  private async loadActiveSuppressions(
    endpointIds: string[],
    contextUser: UserInfo,
  ): Promise<{ Suppressions?: MJCommunicationSuppressionEntity[]; ErrorMessage?: string }> {
    const rv = this.getRunView();
    const epList = endpointIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
    const linkRes = await rv.RunView<{ ID: string; EntityID: string; RecordID: string }>(
      {
        EntityName: 'MJ: Communication Endpoint Principals',
        ExtraFilter: `CommunicationEndpointID IN (${epList})`,
        Fields: ['ID', 'EntityID', 'RecordID'],
        ResultType: 'simple',
      },
      contextUser,
    );
    if (!linkRes.Success) {
      return { ErrorMessage: linkRes.ErrorMessage ?? 'Failed to query communication endpoint principals' };
    }
    const metadataProvider = this.getMetadataProvider();
    const clauses = [`CommunicationEndpointID IN (${epList})`];
    for (const link of linkRes.Results) {
      const recordClause = BuildPrincipalRecordIdSqlFilter('RecordID', link.EntityID, link.RecordID, metadataProvider);
      clauses.push(`(EntityID='${EscapeSQLString(link.EntityID)}' AND ${recordClause})`);
    }
    const supRes = await rv.RunView<MJCommunicationSuppressionEntity>(
      {
        EntityName: 'MJ: Communication Suppressions',
        ExtraFilter: `Status='Active' AND (${clauses.join(' OR ')})`,
        ResultType: 'entity_object',
      },
      contextUser,
    );
    if (!supRes.Success) {
      return { ErrorMessage: supRes.ErrorMessage ?? 'Failed to query communication suppressions' };
    }
    return { Suppressions: supRes.Results };
  }

  private evaluateSuppressions(
    suppressions: MJCommunicationSuppressionEntity[],
    messageClass: MessageClass,
  ): { Allowed: boolean; Reason?: string; Detail?: string } {
    const nowMs = Date.now();
    for (const s of suppressions) {
      if (s.ExpiresAt && s.ExpiresAt.getTime() <= nowMs) continue;
      const alwaysBlocks = s.Reason === 'Hard Bounce' || s.Reason === 'Invalid Address';
      if (alwaysBlocks || messageClass !== 'Transactional') {
        return { Allowed: false, Reason: s.Reason, Detail: `Suppressed by ${s.Reason}` };
      }
    }
    return { Allowed: true };
  }

  private validateBodyObligations(
    finalPayload: MessagePayload,
    obligations: ComplianceObligations,
  ): string | undefined {
    if (obligations.RequireFooterUnsubscribe) {
      const unsubUrl = obligations.UnsubscribeURL?.trim();
      if (!unsubUrl) {
        return 'Missing required UnsubscribeURL for footer obligation';
      }
      const hasHtmlUnsub = finalPayload.HTMLBody ? finalPayload.HTMLBody.includes(unsubUrl) : false;
      const hasTextUnsub = finalPayload.Body ? finalPayload.Body.includes(unsubUrl) : false;
      if (finalPayload.HTMLBody && !hasHtmlUnsub) {
        return 'HTML body is missing required footer unsubscribe link';
      }
      if (!finalPayload.HTMLBody && !hasTextUnsub) {
        return 'Text body is missing required footer unsubscribe link';
      }
    }

    if (obligations.RequireSenderPostalAddress) {
      const postal = obligations.SenderPostalAddress?.trim();
      if (!postal) {
        return 'Missing required SenderPostalAddress for compliance footer obligation';
      }
      const hasHtmlPostal = finalPayload.HTMLBody ? finalPayload.HTMLBody.includes(postal) : false;
      const hasTextPostal = finalPayload.Body ? finalPayload.Body.includes(postal) : false;
      if (finalPayload.HTMLBody && !hasHtmlPostal) {
        return 'HTML body is missing required sender postal address';
      }
      if (!finalPayload.HTMLBody && !hasTextPostal) {
        return 'Text body is missing required sender postal address';
      }
    }

    return undefined;
  }

  private assertProtectedElementsIntact(
    finalPayload: MessagePayload,
    snapshot: ProtectedComplianceSnapshot,
  ): void {
    const headers = finalPayload.Headers ?? {};
    if (snapshot.ListUnsubscribe && headers['List-Unsubscribe'] !== snapshot.ListUnsubscribe) {
      throw new Error('Protected List-Unsubscribe header failed integrity check');
    }
    if (snapshot.ListUnsubscribePost && headers['List-Unsubscribe-Post'] !== snapshot.ListUnsubscribePost) {
      throw new Error('Protected List-Unsubscribe-Post header failed integrity check');
    }
    if (snapshot.FooterHTML && finalPayload.HTMLBody && !finalPayload.HTMLBody.includes(snapshot.FooterHTML)) {
      throw new Error('Protected compliance HTML footer failed integrity check');
    }
    if (snapshot.FooterText && !finalPayload.HTMLBody && finalPayload.Body && !finalPayload.Body.includes(snapshot.FooterText)) {
      throw new Error('Protected compliance text footer failed integrity check');
    }
  }

  /**
   * Fail-closed upfront gate for envelopes carrying `DelegatedSender`.
   *
   * - Self-send (`DelegatedSender.UserID === contextUser.ID`): allowed.
   * - Cross-user send (`DelegatedSender.UserID !== contextUser.ID`): allowed ONLY for the platform
   *   `System` account (`WellKnownUserSource.Instance.IsSystemUser(contextUser)` — explicitly NOT
   *   human `Owner` users) AND only with a valid `AgentID` (which forces explicit connected-account
   *   binding checks in the token resolver).
   * - Requires `CommunicationDispatchConfig.ResolveDelegatedToken` to be configured (never falls back to org
   *   credentials) and rejects future `ScheduledAt` (scheduled deferral sweeps have no delegated
   *   token context).
   */
  private validateDelegatedSenderEnvelope(
    envelope: SendingEnvelope,
    contextUser: UserInfo,
  ): { Allowed: boolean; ErrorMessage?: string } {
    const delegated = envelope.DelegatedSender;
    if (!delegated) {
      return { Allowed: true };
    }
    const targetUserId = (delegated.UserID ?? '').trim();
    if (!IsValidUUID(targetUserId)) {
      return { Allowed: false, ErrorMessage: 'DelegatedSender.UserID must be a valid UUID' };
    }
    const agentId = (delegated.AgentID ?? '').trim();
    if (delegated.AgentID !== undefined && !IsValidUUID(agentId)) {
      return { Allowed: false, ErrorMessage: 'DelegatedSender.AgentID must be a valid UUID when provided' };
    }
    const isSelfSend = Boolean(contextUser?.ID) && UUIDsEqual(targetUserId, contextUser.ID);
    if (!isSelfSend) {
      const isSystemCaller = WellKnownUserSource.Instance.IsSystemUser(contextUser);
      if (!isSystemCaller || !agentId) {
        return {
          Allowed: false,
          ErrorMessage:
            'DelegatedSender for another user is only permitted for the System caller with an explicit AgentID',
        };
      }
    }
    if (!this.config.ResolveDelegatedToken) {
      return {
        Allowed: false,
        ErrorMessage:
          'Delegated sending is not configured on CommunicationEngine (ResolveDelegatedToken is unset)',
      };
    }
    if (envelope.ScheduledAt != null && envelope.ScheduledAt.getTime() > Date.now()) {
      return {
        Allowed: false,
        ErrorMessage: 'ScheduledAt is not supported with DelegatedSender',
      };
    }
    return { Allowed: true };
  }

  /**
   * Resolves per-user delegated OAuth credentials through the configured `ResolveDelegatedToken`
   * callback. Fails closed on denial, missing account, missing access token, missing mailbox email,
   * or resolver exceptions — never falls back to organization sender credentials.
   *
   * Intentionally runs on `DryRun` sends too (matching provider dry-run semantics such as
   * `MSGraphProvider`), so dry-run truthfully validates connected-account existence, explicit
   * binding, and required OAuth scopes before stopping at the transport boundary.
   */
  private async resolveDelegatedSenderCredentials(
    providerName: string,
    delegated: NonNullable<SendingEnvelope['DelegatedSender']>,
    contextUser: UserInfo,
  ): Promise<
    | { Success: true; Credentials: DelegatedProviderCredentials; Context: ResolvedDelegatedSendContext }
    | { Success: false; ErrorMessage: string }
  > {
    const resolver = this.config.ResolveDelegatedToken;
    if (!resolver) {
      return {
        Success: false,
        ErrorMessage:
          'Delegated sending is not configured on CommunicationEngine (ResolveDelegatedToken is unset)',
      };
    }
    const targetUserId = delegated.UserID.trim();
    const agentId = delegated.AgentID?.trim() || undefined;
    const isSelfSend = Boolean(contextUser?.ID) && UUIDsEqual(targetUserId, contextUser.ID);
    const requireExplicitBinding = Boolean(agentId) || !isSelfSend;

    try {
      const resolved = await resolver({
        ProviderName: providerName,
        UserID: targetUserId,
        AgentID: agentId,
        RequiredScopes: delegated.RequiredScopes,
        RequireExplicitBinding: requireExplicitBinding,
        ContextUser: contextUser,
        Provider: CommunicationEngineBase.Instance.ProviderToUse,
      });
      if (resolved.Status !== 'resolved') {
        return {
          Success: false,
          ErrorMessage: `Delegated sender token resolution failed (${resolved.Status}): ${resolved.Reason}`,
        };
      }
      const accessToken = (resolved.AccessToken ?? '').trim();
      const externalEmail = (resolved.ExternalEmail ?? '').trim();
      if (!accessToken) {
        return {
          Success: false,
          ErrorMessage: `Delegated sender account '${resolved.ConnectedAccountID}' returned an empty access token`,
        };
      }
      if (!externalEmail) {
        return {
          Success: false,
          ErrorMessage: `Delegated sender account '${resolved.ConnectedAccountID}' has no connected mailbox email address`,
        };
      }
      return {
        Success: true,
        Credentials: {
          delegatedAccessToken: accessToken,
          allowDelegatedSend: true,
          disableEnvironmentFallback: true,
        },
        Context: {
          FromEmail: externalEmail,
          FromName: resolved.DisplayName?.trim() || undefined,
          UserID: targetUserId,
          ConnectedAccountID: resolved.ConnectedAccountID,
          SaveToSentItems: delegated.SaveToSentItems ?? true,
        },
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      LogError(`CommunicationSendService: delegated token resolution threw: ${msg}`);
      return {
        Success: false,
        ErrorMessage: `Delegated sender token resolution error: ${msg}`,
      };
    }
  }

  private async resolveSenderCredentials(
    sender: MJCommunicationSenderEntity,
    contextUser: UserInfo,
  ): Promise<ProviderCredentialsBase | undefined> {
    if (!sender.CredentialID) {
      return undefined;
    }
    await CredentialEngine.Instance.Config(false, contextUser);
    const resolved = await CredentialEngine.Instance.GetCredential('', {
      credentialId: sender.CredentialID,
      contextUser,
      subsystem: 'Communication',
    });
    const values: ProviderCredentialsBase = { ...resolved.values };
    values.disableEnvironmentFallback = true;
    return values;
  }

  /**
   * Queries due `Pending` CommunicationLog rows (`ScheduledAt <= nowUtc`) created by
   * quiet-hours deferrals or future `Envelope.ScheduledAt`, re-evaluates compliance eligibility,
   * and dispatches each eligible message (or marks Failed / re-defers if still in quiet hours).
   *
   * A log for a principal whose driver this server does not have is not claimed: it stays `Pending`
   * for a server that has the driver, or for this one after its next deploy.
   */
  public async ProcessDueScheduledLogs(
    contextUser: UserInfo,
    getProvider: (name: string) => BaseCommunicationProvider,
    batchSize = 50,
    asOfUtc?: Date,
  ): Promise<{ Processed: number; Sent: number; Failed: number; Redeferred: number }> {
    const bookkeepingUser = CommunicationEngineBase.Instance.ContextUser ?? contextUser;
    const claimedLogs = await this.claimDueDeferredLogs(batchSize, bookkeepingUser, asOfUtc);
    if (claimedLogs.length === 0) {
      return { Processed: 0, Sent: 0, Failed: 0, Redeferred: 0 };
    }

    let sent = 0;
    let failed = 0;
    let redeferred = 0;
    const providersById = IndexByUUID(CommunicationEngineBase.Instance.Providers, (p) => p.ID);
    const pmtsById = IndexByUUID(
      CommunicationEngineBase.Instance.Providers.flatMap((p) => p.MessageTypes),
      (m) => m.ID,
    );

    const saveLogChecked = async (log: MJCommunicationLogEntity, context: string): Promise<void> => {
      if (!(await log.Save())) {
        LogError(`CommunicationSendService.ProcessDueScheduledLogs (${context}) failed to save log ${log.ID}: ${log.LatestResult?.CompleteMessage ?? 'unknown error'}`);
      }
    };

    for (const log of claimedLogs) {
      try {
        const payload = parseDeferredPayload(log.DeferredPayload);
        const dryRun = log.IsDryRun;
        const correlationData = parseCorrelationData(log.CorrelationData);
        if (isDelegatedComplianceDecision(log.ComplianceDecision)) {
          log.Status = 'Failed';
          log.ErrorMessage = 'Delegated communication logs cannot be dispatched by the scheduled deferral sweep';
          log.DeferredPayload = null;
          await saveLogChecked(log, 'delegated-log-refused');
          failed++;
          continue;
        }
        if (!payload || !log.CommunicationSenderID || !log.RecipientAddress) {
          log.Status = 'Failed';
          log.ErrorMessage = 'Deferred log is missing payload, sender, or recipient address';
          log.DeferredPayload = null;
          await saveLogChecked(log, 'invalid-payload');
          failed++;
          continue;
        }

        const sender = await this.resolveSender(log.CommunicationSenderID, bookkeepingUser);
        const providerEntity = log.CommunicationProviderID
          ? providersById.Get(log.CommunicationProviderID)
          : undefined;
        if (!sender || !providerEntity) {
          log.Status = 'Failed';
          log.ErrorMessage = 'Deferred log sender or provider no longer exists';
          log.DeferredPayload = null;
          await saveLogChecked(log, 'missing-sender-or-provider');
          failed++;
          continue;
        }

        const pmt = (log.CommunicationProviderMessageTypeID
          ? pmtsById.Get(log.CommunicationProviderMessageTypeID)
          : undefined) ?? providerEntity.MessageTypes[0];
        const channelID = pmt?.CommunicationBaseMessageTypeID ?? '';
        if (!channelID) {
          log.Status = 'Failed';
          log.ErrorMessage = 'Unable to resolve channel for deferred communication log';
          log.DeferredPayload = null;
          await saveLogChecked(log, 'missing-channel');
          failed++;
          continue;
        }

        const envelope: SendingEnvelope = {
          SenderID: sender.ID,
          ProviderID: providerEntity.ID,
          ChannelID: channelID,
          PreferenceID: log.CommunicationPreferenceID ?? undefined,
          MessageClass: (log.MessageClass as MessageClass) ?? 'Operational',
          DryRun: dryRun || undefined,
          CorrelationData: correlationData,
        };
        const recipient = {
          Principal: log.EntityID && log.RecordID ? { EntityID: log.EntityID, RecordID: log.RecordID } : undefined,
          Endpoint: {
            ...(log.CommunicationEndpointID ? { CommunicationEndpointID: log.CommunicationEndpointID } : {}),
            Address: log.RecipientAddress,
          },
        };

        const eligibility = await this.EvaluateEligibility(
          { Envelope: envelope, Recipients: [recipient] },
          bookkeepingUser,
        );
        if (eligibility.Blocked.length > 0 || eligibility.Sendable.length === 0) {
          const block = eligibility.Blocked[0];
          if (block?.Reason === 'PrincipalEligibilityError') {
            if (block.EligibilityErrorKind === 'UnregisteredDriver') {
              // Unregistered Agent owner driver (direct principals are already excluded by
              // entitiesWithoutPrincipalDriver): leave Pending with DeferredPayload intact and push
              // ScheduledAt forward so stuck rows cannot starve later due logs on every sweep while
              // a server with the driver registered can still claim and deliver them (#7922).
              const ownerEntityId = block.Endpoint?.EndpointEntity?.OwnerPrincipalEntityID;
              if (ownerEntityId && !this.missingPrincipalDriverLogged.Has(ownerEntityId)) {
                this.missingPrincipalDriverLogged.Add(ownerEntityId);
                LogError(
                  `CommunicationSendService: deferred message ${log.ID} for Agent owner entity ${ownerEntityId} stays Pending because its principal driver is not registered on this server.`,
                );
              }
              log.Status = 'Pending';
              log.ScheduledAt = new Date((asOfUtc ?? new Date()).getTime() + UNREGISTERED_OWNER_DRIVER_REDEFER_DELAY_MS);
              await saveLogChecked(log, 'redefer-unregistered-driver');
              redeferred++;
              continue;
            }
            // Eligibility driver error: mark Failed while keeping DeferredPayload content intact.
            // The sweep only claims Pending rows, so this log is not automatically retried
            // (matching any other error thrown during a sweep today).
            log.Status = 'Failed';
            log.ErrorMessage = block.Detail ?? PRINCIPAL_ELIGIBILITY_ERROR_DETAIL;
            await saveLogChecked(log, 'eligibility-error');
            failed++;
            continue;
          }
          log.Status = 'Failed';
          log.ErrorMessage = block?.Detail ?? block?.Reason ?? 'Blocked during scheduled dispatch';
          log.DeferredPayload = null;
          await saveLogChecked(log, 'eligibility-blocked');
          failed++;
          continue;
        }

        const target = eligibility.Sendable[0];
        if (target.Decision === 'Deferred' && target.DeferUntil) {
          log.Status = 'Pending';
          log.ScheduledAt = target.DeferUntil;
          await saveLogChecked(log, 'redefer');
          redeferred++;
          continue;
        }

        const provider = getProvider(providerEntity.Name);
        const senderCredentials = await this.resolveSenderCredentials(sender, bookkeepingUser);

        // Clear the stored body before dispatch so the rendered message is not kept on the log.
        log.DeferredPayload = null;

        const outcome = await this.dispatchSingleRecipient(
          {
            CommunicationRunID: log.CommunicationRunID ?? undefined,
            Envelope: envelope,
            Payload: payload,
            Recipients: [recipient],
          },
          sender,
          providerEntity.ID,
          pmt,
          log.CommunicationRunID ?? '',
          target,
          undefined,
          provider,
          bookkeepingUser,
          senderCredentials,
          undefined,
          log,
        );
        if (outcome.Status === 'Sent' || outcome.Status === 'Queued') {
          sent++;
        } else if (outcome.Status !== 'DryRun') {
          failed++;
        }
      } catch (err) {
        log.Status = 'Failed';
        log.ErrorMessage = err instanceof Error ? err.message : String(err);
        await saveLogChecked(log, 'unexpected-error');
        failed++;
      }
    }

    return {
      Processed: claimedLogs.length,
      Sent: sent,
      Failed: failed,
      Redeferred: redeferred,
    };
  }

  /**
   * Claims a Pending or Failed log for sending with one conditional UPDATE, so two workers cannot
   * both win. With `reclaimStale` (delivery guarantee At Least Once) it may also take over a log
   * stuck In-Progress, with no ProviderMessageID, for longer than {@link STALE_IN_PROGRESS_MINUTES}.
   * There is no fallback: without `ExecuteSQL` a claim would be read-then-write, which cannot
   * exclude a concurrent sender, so the claim fails and nothing is sent.
   */
  private async tryAtomicClaimLog(
    logId: string,
    contextUser: UserInfo,
    reclaimStale = false,
    asOfUtc?: Date,
  ): Promise<{ Result: 'claimed' | 'already-claimed' | 'failed'; Detail?: string }> {
    const provider = CommunicationEngineBase.Instance.ProviderToUse;
    if (!isSqlCapableProvider(provider)) {
      return { Result: 'failed', Detail: 'Atomic log claim needs a provider with ExecuteSQL; refusing a non-atomic claim' };
    }
    const schema = provider.MJCoreSchemaName ?? '__mj';
    const isPostgres = provider.PlatformKey === 'postgresql';
    try {
      let claimSql: string;
      let claimParams: Array<string | number>;
      if (asOfUtc) {
        const nowUtcIso = asOfUtc.toISOString();
        const staleCutoffIso = new Date(asOfUtc.getTime() - STALE_IN_PROGRESS_MINUTES * 60_000).toISOString();
        claimSql = isPostgres
          ? `UPDATE "${schema}"."CommunicationLog"
             SET "Status" = 'In-Progress', "__mj_UpdatedAt" = $3::timestamptz
             WHERE "ID" = $1
               AND ("Status" IN ('Pending', 'Failed')
                    OR ($2 = 1 AND "Status" = 'In-Progress' AND "ProviderMessageID" IS NULL
                        AND "__mj_UpdatedAt" < $4::timestamptz))
             RETURNING "ID"`
          : // OUTPUT goes INTO a table variable: CommunicationLog has CodeGen's update trigger, and
            // SQL Server refuses a bare OUTPUT clause on a table with an enabled trigger.
            `DECLARE @Claimed TABLE (ID UNIQUEIDENTIFIER);
             UPDATE [${schema}].[CommunicationLog]
             SET Status = 'In-Progress', __mj_UpdatedAt = CAST(@p2 AS DATETIMEOFFSET(7))
             OUTPUT INSERTED.ID INTO @Claimed
             WHERE ID = @p0
               AND (Status IN ('Pending', 'Failed')
                    OR (@p1 = 1 AND Status = 'In-Progress' AND ProviderMessageID IS NULL
                        AND __mj_UpdatedAt < CAST(@p3 AS DATETIMEOFFSET(7))));
             SELECT ID FROM @Claimed;`;
        claimParams = [logId, reclaimStale ? 1 : 0, nowUtcIso, staleCutoffIso];
      } else {
        // Compute stale cutoff using the database clock so app-vs-DB clock skew cannot prematurely
        // reclaim active In-Progress rows or delay genuine stale recovery.
        claimSql = isPostgres
          ? `UPDATE "${schema}"."CommunicationLog"
             SET "Status" = 'In-Progress', "__mj_UpdatedAt" = CURRENT_TIMESTAMP
             WHERE "ID" = $1
               AND ("Status" IN ('Pending', 'Failed')
                    OR ($2 = 1 AND "Status" = 'In-Progress' AND "ProviderMessageID" IS NULL
                        AND "__mj_UpdatedAt" < CURRENT_TIMESTAMP - ($3 * INTERVAL '1 minute')))
             RETURNING "ID"`
          : `DECLARE @Claimed TABLE (ID UNIQUEIDENTIFIER);
             UPDATE [${schema}].[CommunicationLog]
             SET Status = 'In-Progress', __mj_UpdatedAt = SYSDATETIMEOFFSET()
             OUTPUT INSERTED.ID INTO @Claimed
             WHERE ID = @p0
               AND (Status IN ('Pending', 'Failed')
                    OR (@p1 = 1 AND Status = 'In-Progress' AND ProviderMessageID IS NULL
                        AND __mj_UpdatedAt < DATEADD(MINUTE, -@p2, SYSDATETIMEOFFSET())));
             SELECT ID FROM @Claimed;`;
        claimParams = [logId, reclaimStale ? 1 : 0, STALE_IN_PROGRESS_MINUTES];
      }
      const rows = await provider.ExecuteSQL<{ ID: string }>(
        claimSql,
        claimParams,
        { isMutation: true, description: 'CommunicationSendService.tryAtomicClaimLog' },
        contextUser,
      );
      return { Result: rows.length > 0 ? 'claimed' : 'already-claimed' };
    } catch (err) {
      return { Result: 'failed', Detail: err instanceof Error ? err.message : String(err) };
    }
  }

  /**
   * The claim's condition that leaves out logs addressed to a principal of an unservable entity. Their
   * IDs are the parameters after the batch size and the time. A log with no principal needs no driver.
   */
  private servableLogPredicate(unservableCount: number, isPostgres: boolean): string {
    if (unservableCount === 0) return '';
    const placeholders = Array.from({ length: unservableCount }, (_, i) => (isPostgres ? `$${i + 3}::uuid` : `@p${i + 2}`)).join(', ');
    return isPostgres
      ? ` AND ("EntityID" IS NULL OR "RecordID" IS NULL OR "EntityID" NOT IN (${placeholders}))`
      : ` AND (EntityID IS NULL OR RecordID IS NULL OR EntityID NOT IN (${placeholders}))`;
  }

  /**
   * Entities whose active principal names a driver this process does not have. Logged once per entity,
   * and again only if the driver was there in between.
   */
  private entitiesWithoutPrincipalDriver(): string[] {
    const factory = MJGlobal.Instance.ClassFactory;
    const missing: string[] = [];
    for (const principal of CommunicationEngineBase.Instance.Principals) {
      if (principal.Status !== 'Active') continue;
      const driverClass = PrincipalDriverClass(principal);
      if (factory.GetRegistration(BaseCommunicationPrincipal, driverClass)) {
        this.missingPrincipalDriverLogged.Delete(principal.EntityID);
        continue;
      }
      missing.push(principal.EntityID);
      if (!this.missingPrincipalDriverLogged.Has(principal.EntityID)) {
        this.missingPrincipalDriverLogged.Add(principal.EntityID);
        LogError(
          `CommunicationSendService: deferred messages for entity ${principal.EntityID} stay Pending on this server. ` +
            factory.DescribeMissingRegistration(BaseCommunicationPrincipal, driverClass),
        );
      }
    }
    return missing;
  }

  /**
   * Reloads the engine's metadata when its principals differ from the database. A migration or an Open
   * App install writes them without a cache event, and a server that still has the old rows would send a
   * new principal's messages through the default driver (#7922).
   * @throws when the rows cannot be read or reloaded, so that the sweep claims nothing on a guess.
   */
  private async refreshStalePrincipals(contextUser: UserInfo): Promise<void> {
    const live = await this.getRunView().RunView<PrincipalDriverRow>(
      {
        EntityName: 'MJ: Communication Principals',
        Fields: ['ID', 'EntityID', 'Status', 'DriverClass'],
        ResultType: 'simple',
        BypassCache: true,
        Telemetry: { Exempt: true, Reason: 'Detects principal rows written without a cache event' },
      },
      contextUser,
    );
    if (!live.Success) {
      throw new Error(`Reading the communication principals failed, so no deferred message was claimed: ${live.ErrorMessage}`);
    }
    if (this.principalsMatch(live.Results)) return;
    await CommunicationEngineBase.Instance.Config(true, contextUser);
    // Compared again because a failed engine load is logged, not thrown, and leaves the old rows in memory.
    if (!this.principalsMatch(live.Results)) {
      throw new Error('Reloading the communication principals did not bring in the rows in the database, so no deferred message was claimed');
    }
  }

  /** Whether the engine's principals in memory are the given rows, in everything that selects a driver. */
  private principalsMatch(rows: PrincipalDriverRow[]): boolean {
    const principals = CommunicationEngineBase.Instance.Principals;
    const cached = IndexByUUID(principals, (p) => p.ID);
    return (
      rows.length === principals.length &&
      rows.every((row) => {
        const known = cached.Get(row.ID);
        return (
          known !== undefined &&
          known.Status === row.Status &&
          UUIDsEqual(known.EntityID, row.EntityID) &&
          PrincipalDriverClass(known) === PrincipalDriverClass(row)
        );
      })
    );
  }

  private async claimDueDeferredLogs(
    batchSize: number,
    bookkeepingUser: UserInfo,
    asOfUtc?: Date,
  ): Promise<MJCommunicationLogEntity[]> {
    const provider = CommunicationEngineBase.Instance.ProviderToUse;
    const rv = this.getRunView();
    if (isSqlCapableProvider(provider)) {
      const schema = provider.MJCoreSchemaName ?? '__mj';
      const isPostgres = provider.PlatformKey === 'postgresql';
      const nowUtcIso = (asOfUtc ?? new Date()).toISOString();
      // Left out before the claim, not after it: a claimed log can only be sent or failed (#7922).
      await this.refreshStalePrincipals(bookkeepingUser);
      const unservable = this.entitiesWithoutPrincipalDriver();
      const servable = this.servableLogPredicate(unservable.length, isPostgres);
      const claimDueSql = isPostgres
        ? `WITH "Due" AS (
             SELECT "ID"
             FROM "${schema}"."CommunicationLog"
             WHERE "Status" = 'Pending' AND "ScheduledAt" IS NOT NULL AND "ScheduledAt" <= $2::timestamptz AND "Direction" = 'Sending'${servable}
             ORDER BY "ScheduledAt" ASC
             LIMIT $1
             FOR UPDATE SKIP LOCKED
           )
           UPDATE "${schema}"."CommunicationLog" AS target
           SET "Status" = 'In-Progress', "__mj_UpdatedAt" = $2::timestamptz
           FROM "Due"
           WHERE target."ID" = "Due"."ID" AND target."Status" = 'Pending'
           RETURNING target."ID"`
        : // OUTPUT INTO a table variable for the same trigger reason as tryAtomicClaimLog.
          // UPDLOCK + READPAST mirror PG's FOR UPDATE SKIP LOCKED, and target.Status = 'Pending'
          // guards against concurrent reclaim races.
          `DECLARE @Claimed TABLE (ID UNIQUEIDENTIFIER);
           WITH Due AS (
             SELECT TOP (@p0) ID
             FROM [${schema}].[CommunicationLog] WITH (UPDLOCK, READPAST)
             WHERE Status = 'Pending' AND ScheduledAt IS NOT NULL AND ScheduledAt <= CAST(@p1 AS DATETIMEOFFSET(7)) AND Direction = 'Sending'${servable}
             ORDER BY ScheduledAt ASC
           )
           UPDATE target
           SET Status = 'In-Progress', __mj_UpdatedAt = CAST(@p1 AS DATETIMEOFFSET(7))
           OUTPUT INSERTED.ID INTO @Claimed
           FROM [${schema}].[CommunicationLog] target
           INNER JOIN Due ON target.ID = Due.ID
           WHERE target.Status = 'Pending';
           SELECT ID FROM @Claimed;`;
      const claimedIds = await provider.ExecuteSQL<{ ID: string }>(
        claimDueSql,
        [batchSize, nowUtcIso, ...unservable],
        { isMutation: true, description: 'CommunicationSendService.claimDueDeferredLogs' },
        bookkeepingUser,
      );
      if (claimedIds.length === 0) {
        return [];
      }
      const idList = claimedIds.map((r) => `'${EscapeSQLString(r.ID)}'`).join(',');
      const loadedRes = await rv.RunView<MJCommunicationLogEntity>(
        {
          EntityName: 'MJ: Communication Logs',
          ExtraFilter: `ID IN (${idList})`,
          OrderBy: 'ScheduledAt ASC',
          ResultType: 'entity_object',
        },
        bookkeepingUser,
      );
      if (!loadedRes.Success) {
        throw new Error(`Failed loading claimed deferred logs: ${loadedRes.ErrorMessage ?? 'RunView failed'}`);
      }
      return loadedRes.Results;
    }

    // Without ExecuteSQL two sweepers could both read-then-save the same due log and both send it.
    LogError('CommunicationSendService.claimDueDeferredLogs: the provider has no ExecuteSQL, so due logs cannot be claimed atomically; none were sent');
    return [];
  }
}

/**
 * Minutes a log may stay In-Progress with no ProviderMessageID before it is treated as stuck: its
 * worker died, or saving the log failed after the provider call, so the send's outcome is unknown.
 */
const STALE_IN_PROGRESS_MINUTES = 15;

/** Delivery guarantee used when no envelope, run, sender or provider sets one. */
export const DEFAULT_DELIVERY_GUARANTEE: DeliveryGuarantee = 'At Most Once';

/** True when an In-Progress log with no ProviderMessageID has been stuck past the stale threshold. */
export function IsStaleInProgressLog(log: MJCommunicationLogEntity, now: number = Date.now()): boolean {
  const updatedAtMs = log.__mj_UpdatedAt ? new Date(log.__mj_UpdatedAt).getTime() : NaN;
  return Number.isFinite(updatedAtMs) && now - updatedAtMs > STALE_IN_PROGRESS_MINUTES * 60_000;
}

/**
 * Returns the first delivery guarantee that is set, in precedence order (envelope, run, sender,
 * ancestor senders nearest first, provider), or {@link DEFAULT_DELIVERY_GUARANTEE}.
 */
export function PickDeliveryGuarantee(
  candidates: ReadonlyArray<DeliveryGuarantee | null | undefined>,
): DeliveryGuarantee {
  for (const candidate of candidates) {
    if (candidate) return candidate;
  }
  return DEFAULT_DELIVERY_GUARANTEE;
}
/**
 * Picks the principal-preference row that governs a send, from rows for the sending sender, its
 * ancestors (`senderChainIds[0]` is the sender itself) and sender-less rows.
 *
 * - An opt-out anywhere in the chain wins: someone who opted out under a parent sender has not
 *   opted back in just because a child sender sends.
 * - Otherwise the nearest row wins: the sender's own, then the closest ancestor, then sender-less.
 */
export function PickEffectivePrincipalPreference(
  rows: MJCommunicationPrincipalPreferenceEntity[],
  senderChainIds: string[],
): MJCommunicationPrincipalPreferenceEntity | undefined {
  if (rows.length === 0) return undefined;
  const optOut = rows.find((r) => r.State === 'Opted Out');
  if (optOut) return optOut;
  const chainDepth = new Map<string, number>();
  senderChainIds.forEach((id, index) => {
    const key = NormalizeUUID(id);
    if (!chainDepth.has(key)) chainDepth.set(key, index);
  });
  const depth = (r: MJCommunicationPrincipalPreferenceEntity): number => {
    if (r.CommunicationSenderID === null) return senderChainIds.length;
    return chainDepth.get(NormalizeUUID(r.CommunicationSenderID)) ?? senderChainIds.length + 1;
  };
  return [...rows].sort((a, b) => depth(a) - depth(b))[0];
}

/** Attempts to record a send's result on its log before giving up (see `saveLogAfterSend`). */
const MAX_POST_SEND_SAVE_ATTEMPTS = 3;
/** What a chunk did, as recorded on its `MJ: Communication Run Chunks` row. */
export interface RunChunkOutcome {
  Status: MJCommunicationRunChunkEntity['Status'];
  RecipientCount: number;
  ErrorMessage?: string;
}

/**
 * Describes a finished chunk from its send result. A chunk is `Failed` only when it was refused
 * before any recipient was processed (a pre-send check failed, or the send threw); a chunk whose
 * recipients were individually blocked or failed is still `Complete`.
 */
export function DescribeChunkOutcome(
  recipientCount: number,
  result: CommunicationSendResult | undefined,
  thrown: unknown,
): RunChunkOutcome {
  if (thrown !== undefined) {
    return { Status: 'Failed', RecipientCount: recipientCount, ErrorMessage: thrown instanceof Error ? thrown.message : String(thrown) };
  }
  if (!result) {
    return { Status: 'Failed', RecipientCount: recipientCount, ErrorMessage: 'The chunk returned no result' };
  }
  // An inline chunk that reached its recipients always reports per-recipient Outcomes; a pre-send
  // refusal reports none (and counts every recipient as blocked), so the counts cannot be used here.
  const processed = (result.Outcomes?.length ?? 0) > 0;
  if (!result.Success && !processed) {
    return { Status: 'Failed', RecipientCount: recipientCount, ErrorMessage: result.ErrorMessage ?? 'The chunk was refused' };
  }
  return { Status: 'Complete', RecipientCount: recipientCount };
}

/** Endpoint IDs per `IN (...)` list when preloading a run's logs. */
const RUN_LOG_ENDPOINT_CHUNK = 200;

interface SqlCapableProvider {
  MJCoreSchemaName?: string;
  PlatformKey?: string;
  ExecuteSQL<T = Record<string, unknown>>(
    sql: string,
    parameters?: unknown[],
    options?: { isMutation?: boolean; description?: string },
    contextUser?: UserInfo,
  ): Promise<T[]>;
}

function isSqlCapableProvider(provider: unknown): provider is SqlCapableProvider {
  return (
    typeof provider === 'object' &&
    provider !== null &&
    'ExecuteSQL' in provider &&
    typeof (provider as { ExecuteSQL?: unknown }).ExecuteSQL === 'function'
  );
}

/**
 * Lays a per-recipient override over the send's payload. `Headers` and `TemplateData` are merged
 * key by key so an override adds to the caller's values; every other field is replaced.
 */
function mergeMessagePayload(base: MessagePayload | undefined, override: Partial<MessagePayload> | undefined): MessagePayload {
  const merged: MessagePayload = {
    ...base,
    ...override,
    Headers: { ...(base?.Headers ?? {}), ...(override?.Headers ?? {}) },
  };
  if (base?.TemplateData || override?.TemplateData) {
    merged.TemplateData = { ...base?.TemplateData, ...override?.TemplateData };
  }
  return merged;
}

/** Reads a deferred log's stored message. Undefined when it is missing or not valid JSON. */
function parseDeferredPayload(raw: string | null | undefined): MessagePayload | undefined {
  if (!raw) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as MessagePayload) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Collects all direct principals plus any owning principals of AI Agent endpoints (`EndpointKind === 'Agent'`),
 * deduplicated by `PrincipalRecordKey`, so owner opt-outs and suppressions are preloaded alongside direct ones.
 */
function collectPrincipalsWithAgentOwners(
  directPrincipals: ReadonlyArray<PrincipalRecordRef>,
  endpoints: ReadonlyArray<MJCommunicationEndpointEntity>,
  provider?: IMetadataProvider,
): PrincipalRecordRef[] {
  const byKey = new Map<string, PrincipalRecordRef>();
  for (const p of directPrincipals) {
    byKey.set(PrincipalRecordKey(p, provider), p);
  }
  for (const ep of endpoints) {
    if (ep.EndpointKind === 'Agent' && ep.OwnerPrincipalEntityID && ep.OwnerPrincipalRecordID) {
      const owner: PrincipalRecordRef = {
        EntityID: ep.OwnerPrincipalEntityID,
        RecordID: ep.OwnerPrincipalRecordID,
      };
      const key = PrincipalRecordKey(owner, provider);
      if (!byKey.has(key)) {
        byKey.set(key, owner);
      }
    }
  }
  return Array.from(byKey.values());
}

function parseAgentEndpointMetadata(
  endpoint: MJCommunicationEndpointEntity,
): MJCommunicationEndpointEntity_ICommunicationAgentEndpointMetadata | null {
  if (!endpoint.AgentMetadataJSON) return null;
  try {
    const parsed = JSON.parse(
      endpoint.AgentMetadataJSON,
    ) as MJCommunicationEndpointEntity_ICommunicationAgentEndpointMetadata | null;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed
      : null;
  } catch {
    return null;
  }
}

interface StructuredAgentEnvelope {
  '@context': 'https://schema.org';
  '@type': 'Message';
  protocol: string;
  schema: string;
  action: string;
  subject: string;
  text: string;
  data: CommunicationJsonObject;
  compliance?: Record<string, string>;
  correlationData?: CommunicationJsonObject;
  agentCardUrl?: string;
}

interface AgentEndpointDispatchContext {
  AgentEndpoint: {
    EndpointKind: MJCommunicationEndpointEntity['EndpointKind'];
    AgentProtocol: string;
    OwnerPrincipalEntityID: string | null;
    OwnerPrincipalRecordID: string | null;
    Metadata: MJCommunicationEndpointEntity_ICommunicationAgentEndpointMetadata | null;
  };
  AgentPayload: StructuredAgentEnvelope;
}

/** Default agent protocol header value when omitted or rejected by header validation. */
const DEFAULT_AGENT_PROTOCOL = 'Email';

/** Default JSON-LD agent message schema URI when omitted or rejected by header validation. */
const DEFAULT_AGENT_MESSAGE_SCHEMA_URI = 'https://memberjunction.org/schemas/agent-message/v1';

/** Maximum character length for outbound `X-MJ-Agent-Protocol` and `X-MJ-Agent-Schema` headers. */
const MAX_AGENT_HEADER_VALUE_LENGTH = 256; // bounded header length preventing header-bloat and MIME folding abuse

const AGENT_HEADER_CONTROL_CHAR_REGEX = /[\x00-\x1f\x7f]/;
const AGENT_PROTOCOL_HEADER_REGEX = /^[A-Za-z0-9._:/-]+$/;
const AGENT_SCHEMA_HEADER_REGEX = /^[^\s\x00-\x1f\x7f]+$/;

function sanitizeAgentHeaderValue(
  raw: string | null | undefined,
  pattern: RegExp,
  fallback: string,
): string {
  if (typeof raw !== 'string') {
    return fallback;
  }
  const trimmed = raw.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > MAX_AGENT_HEADER_VALUE_LENGTH ||
    AGENT_HEADER_CONTROL_CHAR_REGEX.test(trimmed) ||
    !pattern.test(trimmed)
  ) {
    return fallback;
  }
  return trimmed;
}

/**
 * Formats an outgoing payload for an AI Agent endpoint (`EndpointKind === 'Agent'`).
 * Produces dual-format human HTML/text + embedded JSON-LD structured agent payload (`PreferDualFormat !== false`)
 * along with sanitized `X-MJ-Endpoint-Kind` / `X-MJ-Agent-Protocol` / `X-MJ-Agent-Schema` headers and
 * `ContextData.AgentPayload`. Only caller-explicit `AgentPayload.CorrelationData` is included in the
 * outbound envelope — internal `CommunicationLog.CorrelationData` is never leaked externally.
 */
function applyAgentEndpointDualFormat(
  payload: MessagePayload,
  endpoint: MJCommunicationEndpointEntity | undefined,
  agentPayload: StructuredAgentPayload | undefined,
  compliance?: { Obligations: ComplianceObligations; FooterText?: string },
): { Payload: MessagePayload; AgentContext?: AgentEndpointDispatchContext } {
  if (!endpoint || endpoint.EndpointKind !== 'Agent') {
    return { Payload: payload };
  }

  const metadata = parseAgentEndpointMetadata(endpoint);
  const protocol = sanitizeAgentHeaderValue(
    agentPayload?.Protocol ?? endpoint.AgentProtocol,
    AGENT_PROTOCOL_HEADER_REGEX,
    DEFAULT_AGENT_PROTOCOL,
  );
  const schema = sanitizeAgentHeaderValue(
    agentPayload?.Schema ?? metadata?.SupportedSchemas?.[0],
    AGENT_SCHEMA_HEADER_REGEX,
    DEFAULT_AGENT_MESSAGE_SCHEMA_URI,
  );

  const complianceEnvelope: Record<string, string> = {};
  if (compliance?.Obligations.RequireFooterUnsubscribe && compliance.Obligations.UnsubscribeURL) {
    complianceEnvelope.unsubscribeUrl = compliance.Obligations.UnsubscribeURL;
  }
  if (compliance?.Obligations.RequireSenderPostalAddress && compliance.Obligations.SenderPostalAddress) {
    complianceEnvelope.senderPostalAddress = compliance.Obligations.SenderPostalAddress;
  }

  const footerText = compliance?.FooterText;
  const rawTextBody = payload.Body ?? '';
  const humanTextWithoutFooter =
    footerText && rawTextBody.endsWith(footerText)
      ? rawTextBody.slice(0, rawTextBody.length - footerText.length)
      : rawTextBody;

  const structuredEnvelope: StructuredAgentEnvelope = {
    '@context': 'https://schema.org',
    '@type': 'Message',
    protocol,
    schema,
    action: agentPayload?.Action ?? 'notify',
    subject: payload.Subject ?? '',
    text: humanTextWithoutFooter,
    data: agentPayload?.Data ?? {},
    ...(Object.keys(complianceEnvelope).length > 0 ? { compliance: complianceEnvelope } : {}),
    ...(agentPayload?.CorrelationData ? { correlationData: agentPayload.CorrelationData } : {}),
    ...(metadata?.AgentCardURL ? { agentCardUrl: metadata.AgentCardURL } : {}),
  };

  const headers: Record<string, string> = {
    ...(payload.Headers ?? {}),
    'X-MJ-Endpoint-Kind': 'Agent',
    'X-MJ-Agent-Protocol': protocol,
    'X-MJ-Agent-Schema': schema,
  };

  let htmlBody = payload.HTMLBody;
  let textBody = payload.Body;
  const hasHtml = Boolean(htmlBody && htmlBody.trim().length > 0);
  const preferDualFormat = metadata?.PreferDualFormat !== false;

  if (!preferDualFormat) {
    // Standalone mode: clear HTML so agent receivers get the structured JSON envelope
    // followed by any required compliance footer text without duplicating the footer inside `text`.
    const serializedEnvelope = JSON.stringify(structuredEnvelope);
    htmlBody = undefined;
    textBody = footerText ? `${serializedEnvelope}${footerText}` : serializedEnvelope;
  } else if (hasHtml && htmlBody) {
    // HTML dual-format mode: embed JSON-LD structured payload alongside the human HTML body.
    const safeJsonLd = JSON.stringify(structuredEnvelope).replace(/</g, '\\u003c');
    const scriptTag = `<script type="application/ld+json" data-mj-agent-payload="true">${safeJsonLd}</script>`;
    htmlBody = /<\/body>/i.test(htmlBody)
      ? htmlBody.replace(/<\/body>/i, () => `${scriptTag}</body>`)
      : `${htmlBody}${scriptTag}`;
  } else {
    // Plain-text dual-format mode: preserve non-empty human text and required compliance footer
    // while appending the serialized structured agent envelope.
    const serializedEnvelope = JSON.stringify(structuredEnvelope);
    const bodyWithEnvelope =
      humanTextWithoutFooter.trim().length > 0
        ? `${humanTextWithoutFooter}\n\n${serializedEnvelope}`
        : serializedEnvelope;
    textBody = footerText ? `${bodyWithEnvelope}${footerText}` : bodyWithEnvelope;
  }

  return {
    Payload: {
      ...payload,
      Body: textBody,
      HTMLBody: htmlBody,
      Headers: headers,
    },
    AgentContext: {
      AgentEndpoint: {
        EndpointKind: endpoint.EndpointKind,
        AgentProtocol: protocol,
        OwnerPrincipalEntityID: endpoint.OwnerPrincipalEntityID ?? null,
        OwnerPrincipalRecordID: endpoint.OwnerPrincipalRecordID ?? null,
        Metadata: metadata,
      },
      AgentPayload: structuredEnvelope,
    },
  };
}

/**
 * Matches a sendable target back to its original `RecipientSendTarget` entry so per-recipient
 * overrides (`PayloadOverride`, `CorrelationData`) are preserved for principals, explicit endpoint IDs,
 * CommunicationEndpointID-to-Address fallbacks, and shared/multi-endpoint batches without consuming any
 * recipient index more than once.
 */
function findMatchingRecipient(
  recipients: ReadonlyArray<RecipientSendTarget>,
  target: SendableRecipient,
  matchedIndices: Set<number>,
  channelType?: string,
): RecipientSendTarget | undefined {
  for (let idx = 0; idx < recipients.length; idx++) {
    if (matchedIndices.has(idx)) {
      continue;
    }
    const r = recipients[idx];
    if (Boolean(r.Principal) !== Boolean(target.Principal)) {
      continue;
    }
    if (r.Principal && target.Principal && PrincipalRecordKey(r.Principal) !== PrincipalRecordKey(target.Principal)) {
      continue;
    }
    if (r.Endpoint) {
      const idMatches = Boolean(
        r.Endpoint.CommunicationEndpointID &&
          UUIDsEqual(r.Endpoint.CommunicationEndpointID, target.Endpoint.CommunicationEndpointID),
      );
      const addrMatches = Boolean(
        r.Endpoint.Address &&
          NormalizeEndpointAddress(r.Endpoint.Address, channelType)?.NormalizedValue === target.Endpoint.NormalizedValue,
      );
      if (!idMatches && !addrMatches) {
        continue;
      }
    }
    matchedIndices.add(idx);
    return r;
  }
  return undefined;
}

/**
 * Merges base and override `CorrelationData` objects (override keys win). Returns `undefined`
 * when both inputs are empty or absent.
 */
function mergeCorrelationData(
  base: RecipientSendTarget['CorrelationData'],
  override: RecipientSendTarget['CorrelationData'],
): RecipientSendTarget['CorrelationData'] {
  const hasBase = base && Object.keys(base).length > 0;
  const hasOverride = override && Object.keys(override).length > 0;
  if (!hasBase && !hasOverride) {
    return undefined;
  }
  return {
    ...(hasBase ? base : {}),
    ...(hasOverride ? override : {}),
  };
}

/** Reads a log's caller correlation data back into the object the caller passed. */
function parseCorrelationData(raw: string | null | undefined): RecipientSendTarget['CorrelationData'] {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as RecipientSendTarget['CorrelationData'];
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** Typed BrandKit projection injected into outbound `Sender` template context. */
export interface SenderBrandKitTemplateContext {
  BrandKitID: string;
  BrandKitName?: string;
  BrandID: string | null;
  BrandName: string | null;
  VersionID: string | null;
  VersionNumber: number | null;
  WebTokens?: IBrandWebTokens;
  AssetSnapshot?: IBrandKitAssetSnapshotItem[];
  EditorialVoice?: IBrandEditorialVoice;
  Style?: IBrandVersionStyle | null;
  NeverInvent?: string[];
}

function canCallerReadEntity(
  provider: IMetadataProvider | undefined,
  entityName: string,
  contextUser: UserInfo | null | undefined,
): boolean {
  if (!contextUser || !contextUser.ID) {
    return false;
  }
  if (!provider || typeof provider.EntityByName !== 'function') {
    return true;
  }
  const entity: EntityInfo | undefined = provider.EntityByName(entityName);
  if (!entity) {
    return true;
  }
  return Boolean(entity.GetUserPermisions(contextUser)?.CanRead);
}

function clonePlainJsonRecord(value: Record<string, unknown>): Record<string, unknown> {
  return JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
}

function clonePlainJsonValue<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

interface ProjectedResolvedBrandKit {
  BrandKitID: string;
  BrandKitName?: string;
  BrandID: string | null;
  BrandName: string | null;
  VersionID: string | null;
  VersionNumber: number | null;
  WebTokens?: IBrandWebTokens;
  AssetSnapshot?: IBrandKitAssetSnapshotItem[];
  EditorialVoice?: IBrandEditorialVoice;
  Style?: IBrandVersionStyle | null;
  NeverInvent?: string[];
}

function projectEntityShape<T extends object>(
  provider: IMetadataProvider | undefined,
  entityInfo: EntityInfo | undefined,
  obj: T,
  user: UserInfo,
): Partial<T> {
  if (!provider || !entityInfo) {
    return obj;
  }
  const projected = ProjectEntityValuesForUser(provider, entityInfo, obj, user);
  return projected ?? {};
}

interface RawBrandKitPayloadShape {
  WebTokens?: IBrandWebTokens;
  EditorialVoice?: IBrandEditorialVoice;
  Style: IBrandVersionStyle | null;
  NeverInvent: string[];
  Configuration?: ResolvedBrandKit['Configuration'];
}

function hasRunViewCapability(provider: IMetadataProvider | undefined): boolean {
  return Boolean(provider && 'RunView' in provider && typeof provider.RunView === 'function');
}

function doesRowVisibilityApply(
  provider: IMetadataProvider | undefined,
  entityName: string,
  contextUser: UserInfo,
): boolean {
  if (!provider || typeof provider.EntityByName !== 'function') {
    return false;
  }
  const entity = provider.EntityByName(entityName);
  if (!entity) {
    return false;
  }
  return (
    HasRegisteredVisibilityRule(entity, provider) ||
    (typeof entity.UserExemptFromRowLevelSecurity === 'function' &&
      !entity.UserExemptFromRowLevelSecurity(contextUser, EntityPermissionType.Read))
  );
}

async function isRecordVisibleToCaller(
  provider: IMetadataProvider | undefined,
  entityName: 'MJ: Communication Senders' | 'MJ: Brand Kits' | 'MJ: Brand Kit Versions' | 'MJ: Brands',
  recordId: string,
  contextUser: UserInfo,
  skipBaseRowCheck: boolean,
): Promise<boolean> {
  if (!provider || typeof provider.EntityByName !== 'function') {
    return true;
  }
  const entity = provider.EntityByName(entityName);
  if (!entity) {
    return true;
  }
  if (HasRegisteredVisibilityRule(entity, provider)) {
    const decisions = await ResolveVisibility([{ EntityName: entityName, RecordID: recordId }], contextUser, {
      Provider: provider,
      Caller: 'CommunicationSendService.ResolveSenderTemplateContext',
      SkipBaseRowCheck: skipBaseRowCheck,
    });
    for (const decision of decisions.values()) {
      return decision.Outcome !== 'Hidden';
    }
    return false;
  }
  if (
    !skipBaseRowCheck &&
    typeof entity.UserExemptFromRowLevelSecurity === 'function' &&
    !entity.UserExemptFromRowLevelSecurity(contextUser, EntityPermissionType.Read)
  ) {
    if (!hasRunViewCapability(provider)) {
      return false;
    }
    const res = await RunView.FromMetadataProvider(provider).RunView<{ ID: string }>(
      {
        EntityName: entityName,
        ExtraFilter: `ID='${EscapeSQLString(recordId)}'`, // pk-filter-ok: caller union restricts to MJ core Brand/BrandKit entities
        Fields: ['ID'], // pk-filter-ok: caller union restricts to MJ core Brand/BrandKit entities
        MaxRows: 1,
        ResultType: 'simple',
      },
      contextUser,
    );
    return res.Success && res.Results.length > 0;
  }
  return true;
}

async function filterVisibleRecords<T>(
  provider: IMetadataProvider | undefined,
  entityName: string,
  records: readonly T[],
  getId: (item: T) => string,
  contextUser: UserInfo,
  skipBaseRowCheck: boolean,
): Promise<T[]> {
  if (records.length === 0 || !provider || typeof provider.EntityByName !== 'function') {
    return [...records];
  }
  const entity = provider.EntityByName(entityName);
  if (!entity || !HasRegisteredVisibilityRule(entity, provider)) {
    return [...records];
  }
  const refs = records.map((r) => ({ EntityName: entityName, RecordID: getId(r) }));
  const decisions = await ResolveVisibility(refs, contextUser, {
    Provider: provider,
    Caller: 'CommunicationSendService.ResolveSenderTemplateContext',
    SkipBaseRowCheck: skipBaseRowCheck,
  });
  const allowedIds = new UUIDSet();
  for (const decision of decisions.values()) {
    if (decision.Outcome !== 'Hidden') {
      allowedIds.Add(decision.Ref.RecordID);
    }
  }
  return records.filter((r) => allowedIds.Has(getId(r)));
}

async function loadVisibleBrandKitAssetIds(
  brandKitId: string,
  provider: IMetadataProvider,
  contextUser: UserInfo,
): Promise<UUIDSet | null> {
  if (!doesRowVisibilityApply(provider, 'MJ: Brand Kit Assets', contextUser) || !hasRunViewCapability(provider)) {
    return null;
  }
  try {
    const res = await RunView.FromMetadataProvider(provider).RunView<{ ID: string }>(
      {
        EntityName: 'MJ: Brand Kit Assets',
        ExtraFilter: `BrandKitID='${EscapeSQLString(brandKitId)}'`,
        Fields: ['ID'],
        ResultType: 'simple',
      },
      contextUser,
    );
    if (!res.Success) {
      return new UUIDSet();
    }
    const visibleRows = await filterVisibleRecords(
      provider,
      'MJ: Brand Kit Assets',
      res.Results,
      (r) => r.ID,
      contextUser,
      true,
    );
    return new UUIDSet(visibleRows.map((r) => r.ID));
  } catch {
    return new UUIDSet();
  }
}

function isEntityFieldReadable(
  entityInfo: EntityInfo | undefined,
  entityObj: object,
  fieldName: string,
  contextUser: UserInfo,
): boolean {
  if (entityInfo?.EffectiveReadFieldSecurityApplies) {
    const denied = entityInfo.GetEffectiveDeniedReadFields(contextUser);
    if (denied.has(fieldName.trim().toLowerCase())) {
      return false;
    }
  }
  const candidate = entityObj as { IsFieldReadableByActiveUser?: (name: string) => boolean };
  if (typeof candidate.IsFieldReadableByActiveUser === 'function') {
    if (!candidate.IsFieldReadableByActiveUser(fieldName)) {
      return false;
    }
  }
  return true;
}

function readReadableScalarField<T>(
  entityInfo: EntityInfo | undefined,
  entityObj: object,
  fieldName: string,
  contextUser: UserInfo,
  readVal: () => T,
): T | undefined {
  if (!isEntityFieldReadable(entityInfo, entityObj, fieldName, contextUser)) {
    return undefined;
  }
  return readVal();
}

function readReadableRawOrObjectColumn(
  entityInfo: EntityInfo | undefined,
  entityObj: object,
  fieldName: string,
  contextUser: UserInfo,
  readRaw: () => string | null | undefined,
  readObj: () => unknown,
): { readable: boolean; value: unknown } {
  if (!isEntityFieldReadable(entityInfo, entityObj, fieldName, contextUser)) {
    return { readable: false, value: undefined };
  }
  return {
    readable: true,
    value: readRawOrObjectColumn(readRaw(), readObj),
  };
}

function getBrandKitVersionCacheTag(
  brandKitId: string,
  brandKitsEntity: EntityInfo | undefined,
  kit: MJBrandKitEntity,
  contextUser: UserInfo,
): string {
  if (!isEntityFieldReadable(brandKitsEntity, kit, 'CurrentPublishedVersionID', contextUser)) {
    return `${brandKitId.toLowerCase()}:ptr-denied`;
  }
  const currentVer = readReadableScalarField(
    brandKitsEntity,
    kit,
    'CurrentPublishedVersionID',
    contextUser,
    () => kit.CurrentPublishedVersionID,
  );
  const trimmed = typeof currentVer === 'string' ? currentVer.trim() : '';
  return `${brandKitId.toLowerCase()}:${trimmed.length > 0 ? trimmed.toLowerCase() : 'live'}`;
}

function buildSingleEntityFieldSecurityTag(
  provider: IMetadataProvider | undefined,
  entityName: string,
  contextUser: UserInfo,
): string {
  if (!provider || typeof provider.EntityByName !== 'function') {
    return `${entityName}:open`;
  }
  const entity = provider.EntityByName(entityName);
  if (!entity) {
    return `${entityName}:open`;
  }
  const canRead = Boolean(entity.GetUserPermisions(contextUser)?.CanRead);
  if (!canRead) {
    return `${entityName}:deny`;
  }
  const rlsTag = doesRowVisibilityApply(provider, entityName, contextUser) ? 'rls' : 'exempt';
  if (!entity.EffectiveReadFieldSecurityApplies) {
    return `${entityName}:R:${rlsTag}`;
  }
  const denied = Array.from(entity.GetEffectiveDeniedReadFields(contextUser))
    .map((f) => f.trim().toLowerCase())
    .sort()
    .join(',');
  return `${entityName}:R:${rlsTag}:${denied}`;
}

function buildBrandKitContextFieldSecurityTag(
  provider: IMetadataProvider | undefined,
  contextUser: UserInfo,
): string {
  return [
    'MJ: Communication Senders',
    'MJ: Brand Kits',
    'MJ: Brand Kit Versions',
    'MJ: Brands',
    'MJ: Brand Kit Assets',
  ]
    .map((entityName) => buildSingleEntityFieldSecurityTag(provider, entityName, contextUser))
    .join(';');
}

async function isCachedSenderTemplateContextValid(
  cached: CachedSenderTemplateContext,
  provider: IMetadataProvider | undefined,
  contextUser: UserInfo,
): Promise<boolean> {
  if (doesRowVisibilityApply(provider, 'MJ: Communication Senders', contextUser)) {
    for (const sid of cached.senderIds) {
      if (!(await isRecordVisibleToCaller(provider, 'MJ: Communication Senders', sid, contextUser, false))) {
        return false;
      }
    }
  }
  if (cached.linkedVersionIds.length > 0 && doesRowVisibilityApply(provider, 'MJ: Brand Kit Versions', contextUser)) {
    for (const vid of cached.linkedVersionIds) {
      if (!(await isRecordVisibleToCaller(provider, 'MJ: Brand Kit Versions', vid, contextUser, false))) {
        return false;
      }
    }
  }
  if (cached.linkedBrandIds.length > 0 && doesRowVisibilityApply(provider, 'MJ: Brands', contextUser)) {
    for (const bid of cached.linkedBrandIds) {
      if (!(await isRecordVisibleToCaller(provider, 'MJ: Brands', bid, contextUser, false))) {
        return false;
      }
    }
  }
  if (cached.linkedAssetIdsByKit.length > 0 && provider && hasRunViewCapability(provider) && doesRowVisibilityApply(provider, 'MJ: Brand Kit Assets', contextUser)) {
    for (const entry of cached.linkedAssetIdsByKit) {
      const currentVisible = await loadVisibleBrandKitAssetIds(entry.brandKitId, provider, contextUser);
      if (!currentVisible) {
        continue;
      }
      if (currentVisible.Size !== entry.assetIds.length || entry.assetIds.some((id) => !currentVisible.Has(id))) {
        return false;
      }
    }
  }
  return true;
}

function readRawOrObjectColumn(rawText: string | null | undefined, readObj: () => unknown): unknown {
  if (typeof rawText === 'string' && rawText.trim().length > 0) {
    return rawText;
  }
  try {
    const objVal = readObj();
    if (objVal !== undefined && objVal !== null) {
      return clonePlainJsonValue(objVal);
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function parseJsonPlainObject<T extends object>(raw: unknown): T | undefined {
  if (isPlainObjectRecord(raw)) {
    return clonePlainJsonValue(raw as T);
  }
  if (typeof raw === 'string' && raw.trim().length > 0) {
    try {
      const parsed: unknown = JSON.parse(raw);
      return isPlainObjectRecord(parsed) ? (parsed as T) : undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function parseJsonArray<T>(raw: unknown): T[] | undefined {
  if (Array.isArray(raw)) {
    return clonePlainJsonValue(raw as T[]);
  }
  if (typeof raw === 'string' && raw.trim().length > 0) {
    try {
      const parsed: unknown = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as T[]) : undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function projectAssetSnapshotItemForUser(
  item: IBrandKitAssetSnapshotItem,
  provider: IMetadataProvider | undefined,
  assetsEntity: EntityInfo | undefined,
  contextUser: UserInfo,
): IBrandKitAssetSnapshotItem {
  const cleanItem = clonePlainJsonValue(item);
  const allowedCols = projectEntityShape(
    provider,
    assetsEntity,
    {
      ID: true,
      FileID: true,
      ExternalURL: true,
      Name: true,
      AssetType: true,
      IsPrimary: true,
      Configuration: true,
    },
    contextUser,
  );
  const out: Partial<IBrandKitAssetSnapshotItem> = {};
  if ('ID' in allowedCols) {
    out.AssetID = cleanItem.AssetID;
  }
  if ('FileID' in allowedCols) {
    out.FileID = cleanItem.FileID;
  }
  if ('ExternalURL' in allowedCols && cleanItem.ExternalURL !== undefined) {
    out.ExternalURL = cleanItem.ExternalURL;
  }
  if ('Name' in allowedCols) {
    out.Name = cleanItem.Name;
  }
  if ('AssetType' in allowedCols) {
    out.AssetType = cleanItem.AssetType;
  }
  if ('IsPrimary' in allowedCols) {
    out.IsPrimary = cleanItem.IsPrimary;
  }
  if ('Configuration' in allowedCols) {
    if (cleanItem.PublicURL !== undefined) {
      out.PublicURL = cleanItem.PublicURL;
    }
    if (cleanItem.AltText !== undefined) {
      out.AltText = cleanItem.AltText;
    }
  }
  return projectEntityShape(provider, assetsEntity, out, contextUser) as IBrandKitAssetSnapshotItem;
}

function projectLiveAssetForUser(
  asset: MJBrandKitAssetEntity,
  provider: IMetadataProvider | undefined,
  assetsEntity: EntityInfo | undefined,
  contextUser: UserInfo,
): IBrandKitAssetSnapshotItem {
  const rawCols: Record<string, unknown> = {};
  if (isEntityFieldReadable(assetsEntity, asset, 'ID', contextUser)) {
    rawCols['ID'] = asset.ID;
  }
  if (isEntityFieldReadable(assetsEntity, asset, 'BrandKitID', contextUser)) {
    rawCols['BrandKitID'] = asset.BrandKitID;
  }
  if (isEntityFieldReadable(assetsEntity, asset, 'FileID', contextUser)) {
    rawCols['FileID'] = asset.FileID;
  }
  if (isEntityFieldReadable(assetsEntity, asset, 'ExternalURL', contextUser)) {
    rawCols['ExternalURL'] = asset.ExternalURL;
  }
  if (isEntityFieldReadable(assetsEntity, asset, 'Name', contextUser)) {
    rawCols['Name'] = asset.Name;
  }
  if (isEntityFieldReadable(assetsEntity, asset, 'AssetType', contextUser)) {
    rawCols['AssetType'] = asset.AssetType;
  }
  if (isEntityFieldReadable(assetsEntity, asset, 'IsPrimary', contextUser)) {
    rawCols['IsPrimary'] = Boolean(asset.IsPrimary);
  }
  const configCol = readReadableRawOrObjectColumn(
    assetsEntity,
    asset,
    'Configuration',
    contextUser,
    () => asset.Configuration,
    () => asset.ConfigurationObject,
  );
  if (configCol.readable) {
    rawCols['Configuration'] = configCol.value;
  }
  const projected = projectEntityShape(provider, assetsEntity, rawCols, contextUser);
  const config =
    'Configuration' in projected ? parseJsonPlainObject<Record<string, unknown>>(projected['Configuration']) : undefined;
  const out: Partial<IBrandKitAssetSnapshotItem> = {};
  if ('ID' in projected && typeof projected['ID'] === 'string') {
    out.AssetID = projected['ID'];
  }
  if ('FileID' in projected) {
    out.FileID = typeof projected['FileID'] === 'string' ? projected['FileID'] : null;
  }
  if ('ExternalURL' in projected && typeof projected['ExternalURL'] === 'string' && projected['ExternalURL'].trim().length > 0) {
    out.ExternalURL = projected['ExternalURL'].trim();
  }
  if ('Name' in projected && typeof projected['Name'] === 'string') {
    out.Name = projected['Name'];
  }
  if ('AssetType' in projected && typeof projected['AssetType'] === 'string') {
    out.AssetType = projected['AssetType'];
  }
  if ('IsPrimary' in projected) {
    out.IsPrimary = Boolean(projected['IsPrimary']);
  }
  if (config) {
    const pubUrl = config['PublicURL'];
    const altText = config['AltText'];
    if (typeof pubUrl === 'string' && pubUrl.trim().length > 0) {
      out.PublicURL = pubUrl.trim();
    }
    if (typeof altText === 'string' && altText.trim().length > 0) {
      out.AltText = altText.trim();
    }
  }
  if (!out.PublicURL && out.ExternalURL) {
    out.PublicURL = out.ExternalURL;
  }
  return out as IBrandKitAssetSnapshotItem;
}

function projectResolvedBrandKitForUser(
  resolved: ResolvedBrandKit,
  provider: IMetadataProvider | undefined,
  contextUser: UserInfo,
): ProjectedResolvedBrandKit | null {
  if (!canCallerReadEntity(provider, 'MJ: Brand Kits', contextUser)) {
    return null;
  }
  const hasEntityLookup = Boolean(provider && typeof provider.EntityByName === 'function');
  const brandKitsEntity = hasEntityLookup ? provider!.EntityByName('MJ: Brand Kits') : undefined;
  const brandsEntity = hasEntityLookup ? provider!.EntityByName('MJ: Brands') : undefined;
  const versionsEntity = hasEntityLookup ? provider!.EntityByName('MJ: Brand Kit Versions') : undefined;
  const assetsEntity = hasEntityLookup ? provider!.EntityByName('MJ: Brand Kit Assets') : undefined;

  const canReadVersion = !resolved.BrandKitVersion || canCallerReadEntity(provider, 'MJ: Brand Kit Versions', contextUser);
  const canReadBrand = !resolved.Brand || canCallerReadEntity(provider, 'MJ: Brands', contextUser);
  const canReadAssets = canCallerReadEntity(provider, 'MJ: Brand Kit Assets', contextUser);

  const allowedKitCols = projectEntityShape(
    provider,
    brandKitsEntity,
    {
      ID: true,
      Name: true,
      BrandID: true,
      CurrentPublishedVersionID: true,
      Style: true,
      Voice: true,
      Configuration: true,
      NeverInvent: true,
    },
    contextUser,
  );
  if (
    !('CurrentPublishedVersionID' in allowedKitCols) ||
    !isEntityFieldReadable(brandKitsEntity, resolved.BrandKit, 'CurrentPublishedVersionID', contextUser)
  ) {
    return null;
  }

  const rawKitHeader: Record<string, unknown> = {};
  if (isEntityFieldReadable(brandKitsEntity, resolved.BrandKit, 'ID', contextUser)) {
    rawKitHeader['ID'] = resolved.BrandKit.ID;
  }
  if (isEntityFieldReadable(brandKitsEntity, resolved.BrandKit, 'Name', contextUser)) {
    rawKitHeader['Name'] = resolved.BrandKit.Name;
  }
  if (isEntityFieldReadable(brandKitsEntity, resolved.BrandKit, 'BrandID', contextUser)) {
    rawKitHeader['BrandID'] = resolved.BrandKit.BrandID ?? null;
  }
  const projectedKitHeader = projectEntityShape(
    provider,
    brandKitsEntity,
    rawKitHeader,
    contextUser,
  );

  let brandName: string | null = null;
  let brandId: string | null =
    'BrandID' in projectedKitHeader ? ((projectedKitHeader['BrandID'] as string | null) ?? null) : null;
  if (canReadBrand && resolved.Brand) {
    const rawBrand: Record<string, unknown> = {};
    if (isEntityFieldReadable(brandsEntity, resolved.Brand, 'ID', contextUser)) {
      rawBrand['ID'] = resolved.Brand.ID;
    }
    if (isEntityFieldReadable(brandsEntity, resolved.Brand, 'Name', contextUser)) {
      rawBrand['Name'] = resolved.Brand.Name;
    }
    const projectedBrand = projectEntityShape(
      provider,
      brandsEntity,
      rawBrand,
      contextUser,
    );
    if ('ID' in projectedBrand && typeof projectedBrand['ID'] === 'string') {
      brandId = projectedBrand['ID'];
    }
    if ('Name' in projectedBrand && typeof projectedBrand['Name'] === 'string') {
      brandName = projectedBrand['Name'];
    }
  }

  let versionId: string | null = null;
  let versionNumber: number | null = null;
  let allowedVersionCols: Partial<{ ID: boolean; VersionNumber: boolean; Configuration: boolean; AssetSnapshot: boolean }> = {};
  if (resolved.BrandKitVersion) {
    if (!canReadVersion) {
      return null;
    }
    allowedVersionCols = projectEntityShape(
      provider,
      versionsEntity,
      { ID: true, VersionNumber: true, Configuration: true, AssetSnapshot: true },
      contextUser,
    );
    const rawVersionMeta: Record<string, unknown> = {};
    if (isEntityFieldReadable(versionsEntity, resolved.BrandKitVersion, 'ID', contextUser)) {
      rawVersionMeta['ID'] = resolved.BrandKitVersion.ID;
    }
    if (isEntityFieldReadable(versionsEntity, resolved.BrandKitVersion, 'VersionNumber', contextUser)) {
      rawVersionMeta['VersionNumber'] = resolved.VersionNumber;
    }
    const projectedVersionMeta = projectEntityShape(
      provider,
      versionsEntity,
      rawVersionMeta,
      contextUser,
    );
    versionId =
      'CurrentPublishedVersionID' in allowedKitCols && typeof projectedVersionMeta['ID'] === 'string'
        ? projectedVersionMeta['ID']
        : null;
    versionNumber = typeof projectedVersionMeta['VersionNumber'] === 'number' ? projectedVersionMeta['VersionNumber'] : null;
  }

  // Enforce source column permissions BEFORE deriving template fields (both live kits and versioned kits)
  const rawPayload: RawBrandKitPayloadShape = {
    WebTokens: undefined,
    EditorialVoice: undefined,
    Style: null,
    NeverInvent: [],
    Configuration: undefined,
  };
  let hasStyle = false;
  let hasNeverInvent = false;

  if (resolved.BrandKitVersion) {
    if ('Configuration' in allowedVersionCols) {
      rawPayload.WebTokens = resolved.WebTokens ? clonePlainJsonValue(resolved.WebTokens) : undefined;
      rawPayload.EditorialVoice = resolved.EditorialVoice ? clonePlainJsonValue(resolved.EditorialVoice) : undefined;
      rawPayload.Style = resolved.Style ? clonePlainJsonValue(resolved.Style) : null;
      rawPayload.NeverInvent = Array.isArray(resolved.NeverInvent) ? [...resolved.NeverInvent] : [];
      rawPayload.Configuration = resolved.Configuration ? clonePlainJsonValue(resolved.Configuration) : undefined;
      hasStyle = true;
      hasNeverInvent = true;
    }
  } else {
    if ('Configuration' in allowedKitCols) {
      rawPayload.WebTokens = resolved.WebTokens ? clonePlainJsonValue(resolved.WebTokens) : undefined;
      rawPayload.EditorialVoice = resolved.EditorialVoice ? clonePlainJsonValue(resolved.EditorialVoice) : undefined;
      rawPayload.Configuration = resolved.Configuration ? clonePlainJsonValue(resolved.Configuration) : undefined;
    }
    if ('Style' in allowedKitCols) {
      rawPayload.Style = resolved.Style ? clonePlainJsonValue(resolved.Style) : null;
      hasStyle = true;
    }
    if ('NeverInvent' in allowedKitCols) {
      rawPayload.NeverInvent = Array.isArray(resolved.NeverInvent) ? [...resolved.NeverInvent] : [];
      hasNeverInvent = true;
    }
  }

  let projectedPayload: Partial<RawBrandKitPayloadShape> = projectEntityShape(
    provider,
    brandKitsEntity,
    rawPayload,
    contextUser,
  );
  if (resolved.BrandKitVersion) {
    projectedPayload = projectEntityShape(
      provider,
      versionsEntity,
      projectedPayload,
      contextUser,
    );
  }

  let projectedAssets: IBrandKitAssetSnapshotItem[] | undefined;
  if (canReadAssets) {
    const canReadAssetSnapshot = !resolved.BrandKitVersion || 'AssetSnapshot' in allowedVersionCols;
    if (canReadAssetSnapshot && Array.isArray(resolved.AssetSnapshot)) {
      projectedAssets = resolved.AssetSnapshot.map((item) =>
        projectAssetSnapshotItemForUser(item, provider, assetsEntity, contextUser),
      );
    }
  }

  return {
    BrandKitID: typeof projectedKitHeader['ID'] === 'string' ? projectedKitHeader['ID'] : resolved.BrandKit.ID,
    BrandKitName: typeof projectedKitHeader['Name'] === 'string' ? projectedKitHeader['Name'] : undefined,
    BrandID: brandId,
    BrandName: brandName,
    VersionID: versionId,
    VersionNumber: versionNumber,
    WebTokens: isPlainObjectRecord(projectedPayload.WebTokens) ? projectedPayload.WebTokens : undefined,
    AssetSnapshot: projectedAssets,
    EditorialVoice: isPlainObjectRecord(projectedPayload.EditorialVoice)
      ? projectedPayload.EditorialVoice
      : undefined,
    Style: hasStyle
      ? isPlainObjectRecord(projectedPayload.Style)
        ? projectedPayload.Style
        : 'Style' in projectedPayload
          ? null
          : undefined
      : undefined,
    NeverInvent: hasNeverInvent && Array.isArray(projectedPayload.NeverInvent) ? projectedPayload.NeverInvent : undefined,
  };
}

function isPlainObjectRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function findPrimaryLogoUrl(assets: readonly IBrandKitAssetSnapshotItem[]): string | undefined {
  const ordered = [...assets].sort((a, b) => (a.IsPrimary === b.IsPrimary ? 0 : a.IsPrimary ? -1 : 1));
  for (const asset of ordered) {
    const type = asset.AssetType?.trim().toLowerCase();
    if ((type === 'logomark' || type === 'logo') && typeof asset.PublicURL === 'string' && asset.PublicURL.trim().length > 0) {
      return asset.PublicURL.trim();
    }
  }
  return undefined;
}

function findPaletteColor(style: IBrandVersionStyle | null | undefined, roleName: string): string | undefined {
  if (!style?.Palette) {
    return undefined;
  }
  const target = roleName.toLowerCase();
  const match = style.Palette.find((c) => c.Name?.trim().toLowerCase() === target);
  return typeof match?.Value === 'string' && match.Value.trim().length > 0 ? match.Value.trim() : undefined;
}

function mergeBrandKitIntoSenderContext(target: Record<string, unknown>, resolved: ProjectedResolvedBrandKit): void {
  const existingWebTokens = isPlainObjectRecord(target['WebTokens']) ? target['WebTokens'] : {};
  const existingEditorialVoice = isPlainObjectRecord(target['EditorialVoice']) ? target['EditorialVoice'] : {};

  const mergedWebTokens = resolved.WebTokens
    ? ({ ...(existingWebTokens as IBrandWebTokens), ...resolved.WebTokens } as IBrandWebTokens)
    : undefined;
  const mergedEditorialVoice = resolved.EditorialVoice
    ? ({ ...(existingEditorialVoice as IBrandEditorialVoice), ...resolved.EditorialVoice } as IBrandEditorialVoice)
    : undefined;
  const assetSnapshot = resolved.AssetSnapshot ? resolved.AssetSnapshot.map((item) => ({ ...item })) : undefined;

  const brandKitContext: SenderBrandKitTemplateContext = {
    BrandKitID: resolved.BrandKitID,
    BrandID: resolved.BrandID,
    BrandName: resolved.BrandName,
    VersionID: resolved.VersionID,
    VersionNumber: resolved.VersionNumber,
  };
  if (resolved.BrandKitName !== undefined) {
    brandKitContext.BrandKitName = resolved.BrandKitName;
  }
  if (mergedWebTokens !== undefined) {
    brandKitContext.WebTokens = mergedWebTokens;
    target['WebTokens'] = mergedWebTokens;
  }
  if (assetSnapshot !== undefined) {
    brandKitContext.AssetSnapshot = assetSnapshot;
    target['AssetSnapshot'] = assetSnapshot;
  }
  if (mergedEditorialVoice !== undefined) {
    brandKitContext.EditorialVoice = mergedEditorialVoice;
    target['EditorialVoice'] = mergedEditorialVoice;
  }
  if (resolved.Style !== undefined) {
    brandKitContext.Style = resolved.Style;
  }
  if (resolved.NeverInvent !== undefined) {
    brandKitContext.NeverInvent = [...resolved.NeverInvent];
    target['NeverInvent'] = [...resolved.NeverInvent];
  }

  target['BrandKit'] = brandKitContext;

  if (assetSnapshot) {
    const logoUrl = findPrimaryLogoUrl(assetSnapshot);
    if (logoUrl) {
      target['LogoURL'] = logoUrl;
    }
  }
  const primaryColor = findPaletteColor(resolved.Style, 'primary');
  if (primaryColor) {
    target['PrimaryColor'] = primaryColor;
  }
  const accentColor = findPaletteColor(resolved.Style, 'accent');
  if (accentColor) {
    target['AccentColor'] = accentColor;
  }
}

/** True when a persisted `MJ: Communication Logs.ComplianceDecision` JSON blob marks a delegated send. */
function isDelegatedComplianceDecision(raw: string | null | undefined): boolean {
  const parsed = parseCorrelationData(raw);
  if (!parsed) return false;
  const marker = parsed[DELEGATED_SENDER_DECISION_KEY];
  return Boolean(marker && typeof marker === 'object' && !Array.isArray(marker));
}

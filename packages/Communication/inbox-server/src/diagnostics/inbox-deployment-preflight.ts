import { createHmac } from 'node:crypto';
import { GetAIAPIKey } from '@memberjunction/ai';
import { VectorDBBase } from '@memberjunction/ai-vectordb';
import { LogError, LogStatus, RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { MJGlobal, TrimTrailingSlashes } from '@memberjunction/global';
import { INBOX_HMAC_SECRET_ENV } from '../engine/inbox-service.js';
import {
  INBOX_INTERNAL_DOMAINS_ENV,
  INBOX_INTERNAL_DOMAINS_SETTING_NAME,
  LoadAndResolveOrgInboxPolicy,
  LoadOrgBaselineInternalDomains,
} from '../governance/governance-policy-engine.js';
import { DescribeInboxVectorDbIncompatibility } from '../search/inbox-semantic-search.js';

/** Minimum recommended character length (256 bits) for production HMAC signing secrets. */
const MIN_RECOMMENDED_SECRET_LENGTH = 32; // aligns with connectedAccountStateCrypto.MIN_HMAC_SECRET_LENGTH
/** Non-reversible fingerprint hex length logged to verify cross-replica secret parity safely. */
const SECRET_FINGERPRINT_HEX_LENGTH = 8; // 32 bits of HMAC-SHA256 output; safe to log without revealing key bytes
/** Fixed HMAC domain separation label for secret fingerprints. */
const SECRET_FINGERPRINT_LABEL = 'mj-inbox-preflight-fp-v1';
/** Default age threshold (minutes) before a message in `OutboxState='Sending'` is flagged stale. */
const DEFAULT_STALE_SENDING_THRESHOLD_MINUTES = 15; // well beyond any normal Graph send round-trip
/** Default count threshold for `MJ: User Settings` `Inbox/PVD/%` rows before warning operators. */
const DEFAULT_PENDING_VECTOR_DELETE_WARN_THRESHOLD = 100; // flags runaway vector delete queue growth
/** Milliseconds per minute used for stale-Sending age computation. */
const MS_PER_MINUTE = 60_000;
/** Bounded row cap for preflight metadata discovery queries. */
const PREFLIGHT_DISCOVERY_MAX_ROWS = 50; // plenty for channel types, vector DBs, and embedding models
/** Bounded row cap for counting pending vector delete rows during preflight. */
const PREFLIGHT_QUEUE_SCAN_MAX_ROWS = 500; // prevents heavy scans on large User Settings tables

/** Severity level emitted by each check in {@link RunInboxDeploymentPreflight}. */
export type InboxPreflightLevel = 'OK' | 'INFO' | 'WARN' | 'ERROR';

/** Single structured check item returned by {@link RunInboxDeploymentPreflight}. */
export interface InboxPreflightCheck {
  Check: string;
  Level: InboxPreflightLevel;
  Detail: string;
  Metadata?: Record<string, string | number | boolean | null>;
}

/** Complete report returned by {@link RunInboxDeploymentPreflight}. */
export interface InboxDeploymentPreflightReport {
  Status: 'OK' | 'WARN' | 'ERROR';
  CheckedAt: string;
  Checks: InboxPreflightCheck[];
}

/** Optional host context passed to {@link RunInboxDeploymentPreflight}. */
export interface InboxDeploymentPreflightOptions {
  /** Environment variable map to inspect (defaults to `process.env`). */
  Env?: Readonly<Record<string, string | undefined>>;
  /** Configured public URL for MJAPI (defaults to `Env.MJAPI_PUBLIC_URL`). */
  PublicUrl?: string | null;
  /** Configured MJAPI base path (defaults to `Env.MJAPI_BASE_PATH`). */
  ApiBasePath?: string | null;
  /** Exact Microsoft 365 OAuth callback URI computed by `ApiRoute('/oauth/connected-accounts/microsoft365/callback', { absolute: true })`. */
  ComputedRedirectUri?: string | null;
  /** Effective allowlisted Explorer origins for `/oauth/connected-accounts/*` CORS. */
  AllowedExplorerOrigins?: ReadonlyArray<string>;
  /** Whether `/oauth/connected-accounts/*` routes were mounted by MJServer. */
  OAuthRoutesMounted?: boolean;
  /** Whether `InboxOutboxDispatcher` was started on this replica. */
  OutboxDispatcherStarted?: boolean;
  /** Active native database RLS enforcement mode (`'off' | 'shadow' | 'sensitive' | 'all'`). */
  RlsEnforcementMode?: string | null;
  /** Age threshold in minutes before `OutboxState='Sending'` rows are flagged stale (default 15). */
  StaleSendingThresholdMinutes?: number;
  /** Count threshold before `Inbox/PVD/%` delete-queue rows emit a warning (default 100). */
  PendingVectorDeleteWarnThreshold?: number;
}

/**
 * Compute a short, non-reversible 8-hex HMAC fingerprint for a secret value so operators can
 * confirm replica parity across pods and detect accidental secret reuse across cryptographic roles
 * WITHOUT ever printing or returning secret bytes.
 */
export function ComputeSecretFingerprint(secret: string): string {
  return createHmac('sha256', secret)
    .update(SECRET_FINGERPRINT_LABEL, 'utf8')
    .digest('hex')
    .slice(0, SECRET_FINGERPRINT_HEX_LENGTH);
}

function classifySecretLengthBand(secret: string): 'missing' | '<32 chars' | '>=32 chars' {
  if (!secret) {
    return 'missing';
  }
  return secret.length >= MIN_RECOMMENDED_SECRET_LENGTH ? '>=32 chars' : '<32 chars';
}

function isNonLoopbackUrl(rawUrl: string | null | undefined): boolean {
  const candidate = (rawUrl ?? '').trim();
  if (!candidate) {
    return false;
  }
  try {
    const parsed = new URL(candidate);
    const host = parsed.hostname.toLowerCase();
    return !(
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '[::1]' ||
      host === '0.0.0.0' ||
      host.endsWith('.localhost')
    );
  } catch {
    return true;
  }
}

function normalizeApiBasePath(rawBasePath: string | null | undefined): string {
  const trimmed = (rawBasePath ?? '').trim();
  if (!trimmed || trimmed === '/') {
    return '';
  }
  return TrimTrailingSlashes(trimmed.startsWith('/') ? trimmed : `/${trimmed}`);
}

function computeMicrosoft365RedirectUri(
  publicUrl: string | null | undefined,
  apiBasePath: string | null | undefined,
): string {
  const cleanPublic = (publicUrl ?? '').trim();
  if (cleanPublic) {
    return `${TrimTrailingSlashes(cleanPublic)}/oauth/connected-accounts/microsoft365/callback`;
  }
  const basePath = normalizeApiBasePath(apiBasePath);
  return `http://localhost:4000${basePath}/oauth/connected-accounts/microsoft365/callback`;
}

function computeDomainListFingerprint(domains: ReadonlyArray<string>): string {
  const canonical = [...domains].map((d) => d.trim().toLowerCase()).sort().join(',');
  return createHmac('sha256', 'mj-inbox-domains-v1')
    .update(canonical, 'utf8')
    .digest('hex')
    .slice(0, SECRET_FINGERPRINT_HEX_LENGTH);
}

/**
 * Execute a zero-secret-leaking Enterprise Stage/Production deployment preflight check for
 * MemberJunction Unified Inbox. Covers cryptographic secrets, Entra ID OAuth & redirect URIs,
 * Explorer CORS allowlist, `Microsoft Graph` communication provider policy, channel safety,
 * Organization `InternalDomains`, Vector DB capability & embedding egress disclosure, Outbox
 * dispatcher health, multi-replica coordination, native RLS / retention posture, and pending
 * vector delete queue health.
 */
export async function RunInboxDeploymentPreflight(
  provider: IMetadataProvider | null | undefined,
  systemUser: UserInfo | null | undefined,
  options?: InboxDeploymentPreflightOptions,
): Promise<InboxDeploymentPreflightReport> {
  const env = options?.Env ?? process.env;
  const checks: InboxPreflightCheck[] = [];

  const nodeEnv = (env['NODE_ENV'] ?? '').trim().toLowerCase();
  const isProduction = nodeEnv === 'production';
  const isMultiInstance = (env['MJ_MULTI_INSTANCE'] ?? '').trim().toLowerCase() === 'true';
  const publicUrl = (options?.PublicUrl ?? env['MJAPI_PUBLIC_URL'] ?? '').trim();
  const apiBasePath = options?.ApiBasePath ?? env['MJAPI_BASE_PATH'] ?? '';
  const isNonLoopback = isNonLoopbackUrl(publicUrl);
  const isDeployedEnvironment = isProduction || isMultiInstance || isNonLoopback;

  // M5: Detect whether Unified Inbox is actually configured/in-use before emitting ERROR-level
  // alerts on deployments that never enabled Inbox (0 active MJ: Inbox Accounts and no secret).
  let activeInboxAccountCount = 0;
  if (provider && systemUser && provider.EntityByName('MJ: Inbox Accounts')) {
    try {
      const rvAcct = RunView.FromMetadataProvider(provider);
      const acctRes = await rvAcct.RunView<{ ID: string }>(
        {
          EntityName: 'MJ: Inbox Accounts',
          ExtraFilter: 'IsActive = 1',
          Fields: ['ID'],
          MaxRows: 1,
          ResultType: 'simple',
        },
        systemUser,
      );
      if (acctRes.Success && Array.isArray(acctRes.Results)) {
        activeInboxAccountCount = acctRes.Results.length;
      }
    } catch {
      // Non-fatal
    }
  }

  // 1. Cryptographic Secrets & Reuse Detection (zero secret values ever exposed; L6: never fingerprint <32-char secrets)
  const inboxHmac = (env[INBOX_HMAC_SECRET_ENV] ?? '').trim();
  const oauthStateHmac = (env['MJ_OAUTH_STATE_HMAC_SECRET'] ?? '').trim();
  const baseEncryptionKey = (env['MJ_BASE_ENCRYPTION_KEY'] ?? '').trim();
  const inboxInUse = Boolean(inboxHmac) || activeInboxAccountCount > 0;

  const secretRoleFingerprints: Array<{ Role: string; Fingerprint: string }> = [];

  if (!inboxHmac) {
    checks.push({
      Check: 'secrets.inboxHmac',
      Level: inboxInUse ? 'ERROR' : 'INFO',
      Detail: inboxInUse
        ? `${INBOX_HMAC_SECRET_ENV} is missing while active MJ: Inbox Accounts exist — Unified Inbox fails closed and InboxOutboxDispatcher is NOT started. Generate a >=32-char secret (e.g. 'openssl rand -hex 32') and share identically across all replicas.`
        : `${INBOX_HMAC_SECRET_ENV} is unset and no active MJ: Inbox Accounts exist — Unified Inbox is inactive and InboxOutboxDispatcher was not started.`,
      Metadata: { LengthBand: 'missing', Fingerprint: null, InboxInUse: inboxInUse },
    });
  } else {
    const band = classifySecretLengthBand(inboxHmac);
    if (inboxHmac.length < MIN_RECOMMENDED_SECRET_LENGTH) {
      checks.push({
        Check: 'secrets.inboxHmac',
        Level: isDeployedEnvironment ? 'ERROR' : 'WARN',
        Detail: `${INBOX_HMAC_SECRET_ENV} is shorter than ${MIN_RECOMMENDED_SECRET_LENGTH} characters (${band}; fingerprint omitted for weak secrets). Rotate to a >=32-char CSPRNG secret before production rollout.`,
        Metadata: { LengthBand: band, Fingerprint: null },
      });
    } else {
      const fp = ComputeSecretFingerprint(inboxHmac);
      secretRoleFingerprints.push({ Role: INBOX_HMAC_SECRET_ENV, Fingerprint: fp });
      checks.push({
        Check: 'secrets.inboxHmac',
        Level: 'OK',
        Detail: `${INBOX_HMAC_SECRET_ENV} configured (${band}, fp=${fp}).`,
        Metadata: { LengthBand: band, Fingerprint: fp },
      });
    }
  }

  if (!oauthStateHmac) {
    checks.push({
      Check: 'secrets.oauthStateHmac',
      Level: isDeployedEnvironment ? 'ERROR' : 'INFO',
      Detail: isDeployedEnvironment
        ? 'MJ_OAUTH_STATE_HMAC_SECRET is missing — required (>=32 chars) in production, multi-instance, or non-loopback deployments for stateless OAuth PKCE/state sealing.'
        : 'MJ_OAUTH_STATE_HMAC_SECRET unset (local loopback dev ephemeral fallback active).',
      Metadata: { LengthBand: 'missing', Fingerprint: null },
    });
  } else {
    const band = classifySecretLengthBand(oauthStateHmac);
    if (oauthStateHmac.length < MIN_RECOMMENDED_SECRET_LENGTH) {
      checks.push({
        Check: 'secrets.oauthStateHmac',
        Level: isDeployedEnvironment ? 'ERROR' : 'WARN',
        Detail: `MJ_OAUTH_STATE_HMAC_SECRET is shorter than ${MIN_RECOMMENDED_SECRET_LENGTH} characters (${band}; fingerprint omitted for weak secrets).`,
        Metadata: { LengthBand: band, Fingerprint: null },
      });
    } else {
      const fp = ComputeSecretFingerprint(oauthStateHmac);
      secretRoleFingerprints.push({ Role: 'MJ_OAUTH_STATE_HMAC_SECRET', Fingerprint: fp });
      checks.push({
        Check: 'secrets.oauthStateHmac',
        Level: 'OK',
        Detail: `MJ_OAUTH_STATE_HMAC_SECRET configured (${band}, fp=${fp}).`,
        Metadata: { LengthBand: band, Fingerprint: fp },
      });
    }
  }

  if (!baseEncryptionKey) {
    checks.push({
      Check: 'secrets.baseEncryptionKey',
      Level: isDeployedEnvironment ? 'WARN' : 'INFO',
      Detail: isDeployedEnvironment
        ? 'MJ_BASE_ENCRYPTION_KEY is unset (if using MJ env-var Encryption Key Source or PII pseudonymization, configure an identical key across all replicas or bind Azure Key Vault / AWS Secrets Manager).'
        : 'MJ_BASE_ENCRYPTION_KEY unset (optional in local dev unless using env-backed encryption keys).',
      Metadata: { LengthBand: 'missing', Fingerprint: null },
    });
  } else {
    const band = classifySecretLengthBand(baseEncryptionKey);
    const fp = baseEncryptionKey.length >= MIN_RECOMMENDED_SECRET_LENGTH ? ComputeSecretFingerprint(baseEncryptionKey) : null;
    if (fp) {
      secretRoleFingerprints.push({ Role: 'MJ_BASE_ENCRYPTION_KEY', Fingerprint: fp });
    }
    checks.push({
      Check: 'secrets.baseEncryptionKey',
      Level: 'OK',
      Detail: fp
        ? `MJ_BASE_ENCRYPTION_KEY configured (${band}, fp=${fp}).`
        : `MJ_BASE_ENCRYPTION_KEY configured (${band}; fingerprint omitted for <${MIN_RECOMMENDED_SECRET_LENGTH}-char values).`,
      Metadata: { LengthBand: band, Fingerprint: fp },
    });
  }

  const reusedPairs: string[] = [];
  for (let i = 0; i < secretRoleFingerprints.length; i++) {
    for (let j = i + 1; j < secretRoleFingerprints.length; j++) {
      if (secretRoleFingerprints[i]!.Fingerprint === secretRoleFingerprints[j]!.Fingerprint) {
        reusedPairs.push(`${secretRoleFingerprints[i]!.Role} == ${secretRoleFingerprints[j]!.Role}`);
      }
    }
  }
  if (reusedPairs.length > 0) {
    checks.push({
      Check: 'secrets.reuse',
      Level: 'WARN',
      Detail: `Identical secret value reused across distinct cryptographic roles (${reusedPairs.join(', ')}). Provision independent secrets per role.`,
      Metadata: { ReusedPairCount: reusedPairs.length },
    });
  }

  // 2. Public URL, Redirect URI & Explorer CORS (L2: prefer exact ApiRoute-computed callback URI when provided)
  const computedRedirectUri =
    (options?.ComputedRedirectUri ?? '').trim() || computeMicrosoft365RedirectUri(publicUrl, apiBasePath);
  if (options?.OAuthRoutesMounted === false) {
    checks.push({
      Check: 'urls.publicAndRedirect',
      Level: 'ERROR',
      Detail: 'Connected-account OAuth routes were NOT mounted (missing MJAPI public URL). Microsoft 365 OAuth cannot complete.',
      Metadata: { OAuthRoutesMounted: false, ComputedRedirectUri: computedRedirectUri },
    });
  } else if (isProduction && (!publicUrl || !publicUrl.toLowerCase().startsWith('https://') || !isNonLoopback)) {
    checks.push({
      Check: 'urls.publicAndRedirect',
      Level: 'ERROR',
      Detail: `MJAPI_PUBLIC_URL must be an external HTTPS URL in production (got '${publicUrl || '(unset)'}'). Computed Entra ID Web Redirect URI: ${computedRedirectUri}.`,
      Metadata: { PublicUrlConfigured: Boolean(publicUrl), ComputedRedirectUri: computedRedirectUri },
    });
  } else {
    checks.push({
      Check: 'urls.publicAndRedirect',
      Level: 'OK',
      Detail: `Entra ID Web Redirect URI: ${computedRedirectUri} (MJAPI_BASE_PATH='${normalizeApiBasePath(apiBasePath) || '/'}').`,
      Metadata: { PublicUrlConfigured: Boolean(publicUrl), ComputedRedirectUri: computedRedirectUri },
    });
  }

  const explorerOrigins =
    options?.AllowedExplorerOrigins !== undefined
      ? [...options.AllowedExplorerOrigins]
      : [
          env['MJ_EXPLORER_URL'],
          env['MJ_EXPLORER_PUBLIC_URL'],
          env['MJ_MAGIC_LINK_EXPLORER_URL'],
        ]
          .map((v) => (v ?? '').trim())
          .filter(Boolean);
  if (isDeployedEnvironment && explorerOrigins.length === 0) {
    checks.push({
      Check: 'urls.explorerCors',
      Level: 'ERROR',
      Detail:
        'No explicit Explorer frontend origins configured for /oauth/connected-accounts/* credentialed CORS. Set MJ_EXPLORER_URL (or add your Explorer origin to cors.allowedOrigins) or OAuth connect will fail with 403.',
      Metadata: { AllowedOriginCount: 0 },
    });
  } else {
    checks.push({
      Check: 'urls.explorerCors',
      Level: 'OK',
      Detail: `Connected-account CORS allowlist has ${explorerOrigins.length} configured Explorer origin(s).`,
      Metadata: { AllowedOriginCount: explorerOrigins.length },
    });
  }

  // 3. Channel Prod Safety (env check runs even without DB provider)
  const mockCommDir = (env['MJ_MOCK_COMM_DIR'] ?? '').trim();
  if (mockCommDir && isDeployedEnvironment) {
    checks.push({
      Check: 'channels.mockCommDir',
      Level: 'ERROR',
      Detail: 'MJ_MOCK_COMM_DIR is set in a deployed environment — unset it in Stage/Prod to prevent local mock communication routing.',
      Metadata: { MockCommDirSet: true },
    });
  }

  // 4. Multi-replica Redis check
  const redisUrlConfigured = Boolean((env['REDIS_URL'] ?? '').trim());
  if (isMultiInstance && !redisUrlConfigured) {
    checks.push({
      Check: 'cluster.multiReplica',
      Level: 'ERROR',
      Detail: 'MJ_MULTI_INSTANCE=true without REDIS_URL — OAuth replay protection and distributed token refresh leases require Redis.',
      Metadata: { MultiInstance: true, RedisConfigured: false },
    });
  }

  // Database-backed metadata checks when provider + systemUser are available
  let anyAutoSendEnabled = false;
  if (provider && systemUser) {
    const rv = RunView.FromMetadataProvider(provider);

    // 5. Microsoft 365 OAuth & Communication Provider readiness
    await appendMicrosoft365Checks(provider, rv, systemUser, env, checks);

    // 6. Active Channel Types
    await appendChannelTypeChecks(provider, rv, systemUser, isDeployedEnvironment, checks);

    // 7. Organization InternalDomains
    anyAutoSendEnabled = await appendGovernanceAndInternalDomainsChecks(provider, systemUser, checks);

    // 8. Vector DB capability & embedding egress disclosure
    await appendVectorStoreChecks(provider, rv, systemUser, env, checks);

    // 9. Outbox health (stale Sending + Pending Approval counts)
    await appendOutboxHealthChecks(
      provider,
      rv,
      systemUser,
      options?.OutboxDispatcherStarted,
      Boolean(inboxHmac),
      inboxInUse,
      options?.StaleSendingThresholdMinutes ?? DEFAULT_STALE_SENDING_THRESHOLD_MINUTES,
      checks,
    );

    // 10. Pending vector delete queue health
    await appendDeleteQueueChecks(
      provider,
      rv,
      systemUser,
      options?.PendingVectorDeleteWarnThreshold ?? DEFAULT_PENDING_VECTOR_DELETE_WARN_THRESHOLD,
      checks,
    );
  } else {
    checks.push({
      Check: 'outbox.health',
      Level: options?.OutboxDispatcherStarted === false ? 'WARN' : 'INFO',
      Detail:
        options?.OutboxDispatcherStarted === false
          ? 'InboxOutboxDispatcher is NOT running on this process (Undo Outbox, Approvals, and Snooze wakeups are inactive).'
          : 'Database metadata provider not supplied to preflight; skipped DB-backed checks.',
      Metadata: { OutboxDispatcherStarted: options?.OutboxDispatcherStarted ?? null },
    });
  }

  if (isMultiInstance && redisUrlConfigured) {
    checks.push({
      Check: 'cluster.multiReplica',
      Level: anyAutoSendEnabled ? 'WARN' : 'OK',
      Detail: anyAutoSendEnabled
        ? 'Multi-instance mode with REDIS_URL active, but agent auto-send is enabled — note MaxAutoSendsPerHour and read-state push debouncing are currently per-pod.'
        : 'Multi-instance mode with REDIS_URL active (OAuth replay store & 35s distributed refresh lease active; DB atomic outbox claim guards sends).',
      Metadata: { MultiInstance: true, RedisConfigured: true, AnyAutoSendEnabled: anyAutoSendEnabled },
    });
  }

  // 11. Compliance & Native DB RLS disclosure
  const rlsMode = (options?.RlsEnforcementMode ?? '').trim() || 'unknown';
  checks.push({
    Check: 'compliance.rlsAndRetention',
    Level: isDeployedEnvironment ? 'WARN' : 'INFO',
    Detail:
      `Native DB RLS mode='${rlsMode}': MJ: Inbox * entities enforce application-layer per-user RLS (MJ: Row Level Security Filters) and are not yet included in default native DB SENSITIVE_RLS_ENTITY_NAMES. ` +
      'Message bodies are stored in relational columns (not field-encrypted at rest by MJ) and BodyRetentionDays does not yet run an automated purge sweeper.',
    Metadata: { RlsEnforcementMode: rlsMode },
  });

  const hasError = checks.some((c) => c.Level === 'ERROR');
  const hasWarn = checks.some((c) => c.Level === 'WARN');
  return {
    Status: hasError ? 'ERROR' : hasWarn ? 'WARN' : 'OK',
    CheckedAt: new Date().toISOString(),
    Checks: checks,
  };
}

async function appendMicrosoft365Checks(
  provider: IMetadataProvider,
  rv: RunView,
  systemUser: UserInfo,
  env: Readonly<Record<string, string | undefined>>,
  checks: InboxPreflightCheck[],
): Promise<void> {
  let typeEnabledForOrg: boolean | null = null;
  let hasOrgAppCredentialId = false;
  let defaultTenantId = 'common';
  let defaultScopes = '';
  let envPrefix = 'OAUTH_MICROSOFT365';
  let credentialNames: string[] = [];

  if (provider.EntityByName('MJ: User Connected Account Types')) {
    try {
      const typeRes = await rv.RunView<{
        ID: string;
        Code: string;
        Status: string;
        IsEnabledForOrg?: boolean;
        OrgAppCredentialID?: string | null;
        OAuthConfigJSON?: string | null;
      }>(
        {
          EntityName: 'MJ: User Connected Account Types',
          ExtraFilter: "Code = 'microsoft365'",
          Fields: ['ID', 'Code', 'Status', 'IsEnabledForOrg', 'OrgAppCredentialID', 'OAuthConfigJSON'],
          MaxRows: 1,
          ResultType: 'simple',
        },
        systemUser,
      );
      const row = typeRes.Success ? typeRes.Results?.[0] : null;
      if (row) {
        typeEnabledForOrg = Boolean(row.IsEnabledForOrg && row.Status === 'Active');
        hasOrgAppCredentialId = Boolean(row.OrgAppCredentialID);
        if (row.OAuthConfigJSON) {
          try {
            const cfg = JSON.parse(row.OAuthConfigJSON) as {
              defaultTenantId?: string;
              defaultScopes?: string;
              envPrefix?: string;
              credentialNames?: string[];
            };
            if (typeof cfg.defaultTenantId === 'string' && cfg.defaultTenantId.trim()) {
              defaultTenantId = cfg.defaultTenantId.trim();
            }
            if (typeof cfg.defaultScopes === 'string') {
              defaultScopes = cfg.defaultScopes;
            }
            if (typeof cfg.envPrefix === 'string' && cfg.envPrefix.trim()) {
              envPrefix = cfg.envPrefix.trim();
            }
            if (Array.isArray(cfg.credentialNames)) {
              credentialNames = cfg.credentialNames.filter((n): n is string => typeof n === 'string' && n.trim().length > 0);
            }
          } catch {
            // Keep defaults
          }
        }
      }
    } catch {
      // Non-fatal
    }
  }

  let allowDelegated: boolean | null = null;
  let enterpriseScopeMode: string | null = null;
  let allowedTenantIdsRaw: string | null = null;
  if (provider.EntityByName('MJ: Communication Providers')) {
    try {
      const commRes = await rv.RunView<{
        Name: string;
        Status?: string;
        AllowUserDelegatedOAuth?: boolean;
        EnterpriseScopeMode?: string | null;
        AllowedOAuthTenantIDs?: string | null;
      }>(
        {
          EntityName: 'MJ: Communication Providers',
          ExtraFilter: "Name = 'Microsoft Graph'",
          Fields: ['Name', 'Status', 'AllowUserDelegatedOAuth', 'EnterpriseScopeMode', 'AllowedOAuthTenantIDs'],
          MaxRows: 1,
          ResultType: 'simple',
        },
        systemUser,
      );
      const commRow = commRes.Success ? commRes.Results?.[0] : null;
      if (commRow) {
        allowDelegated = Boolean(commRow.AllowUserDelegatedOAuth);
        enterpriseScopeMode = commRow.EnterpriseScopeMode ?? null;
        allowedTenantIdsRaw = commRow.AllowedOAuthTenantIDs ?? null;
      }
    } catch {
      // Non-fatal
    }
  }

  const envClientIdPresent = Boolean((env[`${envPrefix}_CLIENT_ID`] ?? '').trim());
  const envClientSecretPresent = Boolean((env[`${envPrefix}_CLIENT_SECRET`] ?? '').trim());
  const envTenantId = (env[`${envPrefix}_TENANT_ID`] ?? '').trim();
  const effectiveTenant = envTenantId || defaultTenantId;
  const isMultiTenantAuthority = ['common', 'organizations', 'consumers'].includes(effectiveTenant.toLowerCase());
  const hasAllowedTenants = Boolean(allowedTenantIdsRaw && allowedTenantIdsRaw.trim().length > 0);
  const credsConfigured = hasOrgAppCredentialId || (envClientIdPresent && envClientSecretPresent);

  const notes: string[] = [];
  let level: InboxPreflightLevel = 'OK';

  if (typeEnabledForOrg === false) {
    level = 'WARN';
    notes.push("Microsoft 365 connected account type is disabled (IsEnabledForOrg=0) — enable in My Connected Accounts -> Organization Connectors.");
  }
  if (!credsConfigured) {
    level = 'WARN';
    const namedHint =
      credentialNames.length > 0
        ? ` (may still be supplied via named MJ: Credentials row: ${credentialNames.join(', ')})`
        : '';
    notes.push(`Microsoft 365 OAuth client credentials not detected in env (${envPrefix}_CLIENT_ID/SECRET) or OrgAppCredentialID${namedHint}.`);
  }
  if (allowDelegated === false) {
    level = 'WARN';
    notes.push("MJ: Communication Providers ('Microsoft Graph') has AllowUserDelegatedOAuth=0 — all delegated Outlook/Teams sync & send will fail until enabled.");
  }
  if (enterpriseScopeMode === 'UtilityMailboxesOnly') {
    if (level === 'OK') level = 'WARN';
    notes.push("EnterpriseScopeMode='UtilityMailboxesOnly' blocks personal Outlook mail sync (Teams chat still works via SkipMailboxScopeCheck). Set to 'TenantWide' (or 'SecurityGroupScoped') to enable personal Outlook Inbox.");
  }
  if (isMultiTenantAuthority && !hasAllowedTenants) {
    if (level === 'OK') level = 'WARN';
    notes.push(`Entra authority is '${effectiveTenant}' with empty AllowedOAuthTenantIDs — set ${envPrefix}_TENANT_ID to your single-tenant GUID or populate AllowedOAuthTenantIDs.`);
  }

  const missingOptInScopes: string[] = [];
  if (defaultScopes && !defaultScopes.includes('Mail.Send')) missingOptInScopes.push('Mail.Send');
  if (defaultScopes && !defaultScopes.includes('Chat.Read')) missingOptInScopes.push('Chat.Read');
  if (missingOptInScopes.length > 0) {
    notes.push(`Opt-in scopes not in defaultScopes (${missingOptInScopes.join(', ')}): users select them in Connect Account Wizard or admins append to defaultScopes.`);
  }

  checks.push({
    Check: 'oauth.microsoft365',
    Level: level,
    Detail:
      notes.length > 0
        ? notes.join(' ')
        : `Microsoft 365 OAuth ready (authority='${effectiveTenant}', AllowUserDelegatedOAuth=1, EnterpriseScopeMode='${enterpriseScopeMode ?? 'TenantWide'}').`,
    Metadata: {
      TypeEnabledForOrg: typeEnabledForOrg,
      CredentialsConfigured: credsConfigured,
      AllowUserDelegatedOAuth: allowDelegated,
      EnterpriseScopeMode: enterpriseScopeMode,
      EffectiveTenantAuthority: isMultiTenantAuthority ? effectiveTenant : 'single-tenant',
      HasAllowedOAuthTenantIDs: hasAllowedTenants,
    },
  });
}

async function appendChannelTypeChecks(
  provider: IMetadataProvider,
  rv: RunView,
  systemUser: UserInfo,
  isDeployedEnvironment: boolean,
  checks: InboxPreflightCheck[],
): Promise<void> {
  if (!provider.EntityByName('MJ: Inbox Channel Types')) {
    return;
  }
  try {
    const chRes = await rv.RunView<{ Name: string; DriverClass: string; IsActive: boolean }>(
      {
        EntityName: 'MJ: Inbox Channel Types',
        ExtraFilter: 'IsActive = 1',
        Fields: ['Name', 'DriverClass', 'IsActive'],
        MaxRows: PREFLIGHT_DISCOVERY_MAX_ROWS,
        ResultType: 'simple',
      },
      systemUser,
    );
    if (!chRes.Success || !Array.isArray(chRes.Results)) {
      return;
    }
    const activeDrivers = chRes.Results.map((r) => r.DriverClass);
    if (isDeployedEnvironment && activeDrivers.includes('LocalJsonMultiSource')) {
      checks.push({
        Check: 'channels.productionSafety',
        Level: 'ERROR',
        Detail: 'Demo channel LocalJsonMultiSource is IsActive=1 in a deployed environment — disable it in Stage/Prod.',
        Metadata: { ActiveDrivers: activeDrivers.join(',') },
      });
    } else if (activeDrivers.includes('SharedMailbox')) {
      checks.push({
        Check: 'channels.productionSafety',
        Level: 'WARN',
        Detail: `Active channels: [${activeDrivers.join(', ')}]. SharedMailbox is active — scope any application-permission CredentialID with Exchange RBAC for Applications and verify shared-mailbox attachment requirements.`,
        Metadata: { ActiveDrivers: activeDrivers.join(',') },
      });
    } else {
      checks.push({
        Check: 'channels.productionSafety',
        Level: 'OK',
        Detail: `Active Inbox channels: [${activeDrivers.join(', ') || 'none'}].`,
        Metadata: { ActiveDrivers: activeDrivers.join(',') },
      });
    }
  } catch {
    // Non-fatal
  }
}

async function appendGovernanceAndInternalDomainsChecks(
  provider: IMetadataProvider,
  systemUser: UserInfo,
  checks: InboxPreflightCheck[],
): Promise<boolean> {
  if (!provider.EntityByName('MJ: Inbox Governance Policies')) {
    return false;
  }
  try {
    const [baseline, orgPolicy] = await Promise.all([
      LoadOrgBaselineInternalDomains(provider, systemUser),
      LoadAndResolveOrgInboxPolicy(provider, systemUser),
    ]);
    const effectiveOrgDomains = orgPolicy.EffectivePolicy.InternalDomains;
    const domainFp = computeDomainListFingerprint(effectiveOrgDomains);
    if (baseline.Rejected.length > 0) {
      const detail = baseline.Rejected.map((r) => `'${r.Raw}' (${r.Reason})`).join('; ');
      checks.push({
        Check: 'governance.internalDomains',
        Level: 'ERROR',
        Detail: `Invalid domain entries rejected from ${INBOX_INTERNAL_DOMAINS_ENV}/${INBOX_INTERNAL_DOMAINS_SETTING_NAME}: ${detail}. Valid org domains: [${effectiveOrgDomains.join(', ')}] (fp=${domainFp}).`,
        Metadata: { DomainCount: effectiveOrgDomains.length, RejectedCount: baseline.Rejected.length, Fingerprint: domainFp },
      });
    } else if (effectiveOrgDomains.length === 0) {
      checks.push({
        Check: 'governance.internalDomains',
        Level: 'WARN',
        Detail: `Organization InternalDomains is empty (fp=${domainFp}). Single-domain corporate mailboxes rely on non-consumer domain inference; set ${INBOX_INTERNAL_DOMAINS_ENV} or MJ: Application Settings '${INBOX_INTERNAL_DOMAINS_SETTING_NAME}' (or Org Governance Policy ConfigJSON.InternalDomains) for multi-domain enterprises or *.onmicrosoft.com UPN tenants.`,
        Metadata: { DomainCount: 0, Fingerprint: domainFp },
      });
    } else {
      checks.push({
        Check: 'governance.internalDomains',
        Level: 'OK',
        Detail: `Organization InternalDomains configured: [${effectiveOrgDomains.join(', ')}] (fp=${domainFp}).`,
        Metadata: { DomainCount: effectiveOrgDomains.length, Fingerprint: domainFp },
      });
    }
    return Boolean(
      orgPolicy.EffectivePolicy.AllowExternalAutoSend || orgPolicy.EffectivePolicy.AllowInternalAutoSend,
    );
  } catch {
    return false;
  }
}

async function appendVectorStoreChecks(
  provider: IMetadataProvider,
  rv: RunView,
  systemUser: UserInfo,
  env: Readonly<Record<string, string | undefined>>,
  checks: InboxPreflightCheck[],
): Promise<void> {
  if (!provider.EntityByName('MJ: Vector Databases')) {
    return;
  }
  try {
    const vdbRes = await rv.RunView<{ ID: string; Name: string; ClassKey: string }>(
      {
        EntityName: 'MJ: Vector Databases',
        Fields: ['ID', 'Name', 'ClassKey'],
        MaxRows: PREFLIGHT_DISCOVERY_MAX_ROWS,
        ResultType: 'simple',
      },
      systemUser,
    );
    const rows = vdbRes.Success && Array.isArray(vdbRes.Results) ? vdbRes.Results : [];
    const compatibleClasses: string[] = [];
    const skippedReasons: string[] = [];

    for (const row of rows) {
      const ck = (row.ClassKey ?? '').trim();
      if (!ck) continue;
      const directKey = (env[`VECTOR_DB_API_KEY__${ck.toUpperCase()}`] ?? '').trim();
      const apiKey =
        directKey || (ck.toLowerCase().includes('pinecone') ? (env['PINECONE_API_KEY'] ?? '').trim() : '');
      try {
        const instance = MJGlobal.Instance.ClassFactory.CreateInstance<VectorDBBase>(VectorDBBase, ck, apiKey);
        if (!instance) continue;
        if (instance.RequiresAPIKey === true && !apiKey) {
          skippedReasons.push(`${ck} (missing API key)`);
          continue;
        }
        const reason = DescribeInboxVectorDbIncompatibility(instance, provider);
        if (reason) {
          skippedReasons.push(`${ck} (${reason})`);
        } else {
          compatibleClasses.push(ck);
        }
      } catch {
        skippedReasons.push(`${ck} (missing API key or unavailable)`);
      }
    }

    if (compatibleClasses.length === 0) {
      checks.push({
        Check: 'search.vectorStore',
        Level: 'INFO',
        Detail: `Inbox semantic vector indexing is disabled (SQL keyword search remains active): no writable pre-filtering Vector DB available.${skippedReasons.length > 0 ? ` Skipped: ${skippedReasons.join('; ')}.` : ''}`,
        Metadata: { SemanticSearchReady: false, CompatibleCount: 0 },
      });
      return;
    }

    let activeEmbedderDrivers: string[] = [];
    if (provider.EntityByName('MJ: AI Models')) {
      const modelRes = await rv.RunView<{ DriverClass: string }>(
        {
          EntityName: 'MJ: AI Models',
          ExtraFilter: "IsActive = 1 AND AIModelType = 'Embeddings'",
          Fields: ['DriverClass'],
          MaxRows: PREFLIGHT_DISCOVERY_MAX_ROWS,
          ResultType: 'simple',
        },
        systemUser,
      );
      if (modelRes.Success && Array.isArray(modelRes.Results)) {
        activeEmbedderDrivers = Array.from(
          new Set(
            modelRes.Results.map((m) => (m.DriverClass ?? '').trim()).filter(
              (dc) => dc && (dc.toLowerCase().includes('local') || Boolean((GetAIAPIKey(dc) ?? '').trim())),
            ),
          ),
        );
      }
    }

    if (activeEmbedderDrivers.length > 0) {
      checks.push({
        Check: 'search.vectorStore',
        Level: 'WARN',
        Detail: `Inbox semantic vector indexing ACTIVE via [${compatibleClasses.join(', ')}] + embeddings driver [${activeEmbedderDrivers.join(', ')}] — PII-scrubbed message text will be sent to the configured embeddings provider on sync (verify DPA/data residency).`,
        Metadata: {
          SemanticSearchReady: true,
          CompatibleVectorDbs: compatibleClasses.join(','),
          EmbeddingDrivers: activeEmbedderDrivers.join(','),
        },
      });
    } else {
      checks.push({
        Check: 'search.vectorStore',
        Level: 'INFO',
        Detail: `Writable Vector DB [${compatibleClasses.join(', ')}] found, but no active Embeddings model has a configured API key — semantic indexing remains idle (SQL keyword search active).`,
        Metadata: { SemanticSearchReady: false, CompatibleVectorDbs: compatibleClasses.join(',') },
      });
    }
  } catch {
    // Non-fatal
  }
}

async function appendOutboxHealthChecks(
  provider: IMetadataProvider,
  rv: RunView,
  systemUser: UserInfo,
  outboxDispatcherStarted: boolean | undefined,
  hasInboxHmac: boolean,
  inboxInUse: boolean,
  staleMinutes: number,
  checks: InboxPreflightCheck[],
): Promise<void> {
  let staleSendingCount = 0;
  let pendingApprovalCount = 0;
  if (provider.EntityByName('MJ: Inbox Messages')) {
    try {
      const cutoffIso = new Date(Date.now() - Math.max(1, staleMinutes) * MS_PER_MINUTE).toISOString();
      const [sendingRes, pendingRes] = await Promise.all([
        rv.RunView<{ ID: string; OutboxClaimedAt?: Date | string | null; __mj_UpdatedAt?: Date | string | null }>(
          {
            EntityName: 'MJ: Inbox Messages',
            ExtraFilter: "OutboxState = 'Sending'",
            Fields: ['ID', 'OutboxClaimedAt', '__mj_UpdatedAt'],
            MaxRows: PREFLIGHT_QUEUE_SCAN_MAX_ROWS,
            ResultType: 'simple',
          },
          systemUser,
        ),
        rv.RunView<{ ID: string }>(
          {
            EntityName: 'MJ: Inbox Messages',
            ExtraFilter: "OutboxState = 'Pending Approval'",
            Fields: ['ID'],
            MaxRows: PREFLIGHT_QUEUE_SCAN_MAX_ROWS,
            ResultType: 'simple',
          },
          systemUser,
        ),
      ]);
      const cutoffMs = Date.parse(cutoffIso);
      if (sendingRes.Success && Array.isArray(sendingRes.Results)) {
        for (const row of sendingRes.Results) {
          const tsRaw = row.OutboxClaimedAt ?? row.__mj_UpdatedAt;
          const tsMs = tsRaw ? Date.parse(String(tsRaw)) : Number.NaN;
          if (!Number.isFinite(tsMs) || tsMs <= cutoffMs) {
            staleSendingCount++;
          }
        }
      }
      if (pendingRes.Success && Array.isArray(pendingRes.Results)) {
        pendingApprovalCount = pendingRes.Results.length;
      }
    } catch {
      // Non-fatal
    }
  }

  if (outboxDispatcherStarted === false || !hasInboxHmac) {
    checks.push({
      Check: 'outbox.health',
      Level: inboxInUse ? 'ERROR' : 'INFO',
      Detail: inboxInUse
        ? `InboxOutboxDispatcher is NOT running (stale Sending=${staleSendingCount}, Pending Approval=${pendingApprovalCount}).`
        : 'InboxOutboxDispatcher not started (Unified Inbox is inactive on this deployment).',
      Metadata: {
        OutboxDispatcherStarted: false,
        StaleSendingCount: staleSendingCount,
        PendingApprovalCount: pendingApprovalCount,
      },
    });
  } else if (staleSendingCount > 0) {
    checks.push({
      Check: 'outbox.health',
      Level: 'WARN',
      Detail: `InboxOutboxDispatcher running, but ${staleSendingCount} message(s) have been stuck in OutboxState='Sending' for >${staleMinutes}m (Pending Approval=${pendingApprovalCount}). Inspect Sent Items and reconcile stuck rows.`,
      Metadata: {
        OutboxDispatcherStarted: true,
        StaleSendingCount: staleSendingCount,
        PendingApprovalCount: pendingApprovalCount,
      },
    });
  } else {
    checks.push({
      Check: 'outbox.health',
      Level: 'OK',
      Detail: `InboxOutboxDispatcher healthy (stale Sending=0, Pending Approval=${pendingApprovalCount}).`,
      Metadata: {
        OutboxDispatcherStarted: true,
        StaleSendingCount: 0,
        PendingApprovalCount: pendingApprovalCount,
      },
    });
  }
}

async function appendDeleteQueueChecks(
  provider: IMetadataProvider,
  rv: RunView,
  systemUser: UserInfo,
  warnThreshold: number,
  checks: InboxPreflightCheck[],
): Promise<void> {
  if (!provider.EntityByName('MJ: User Settings')) {
    return;
  }
  try {
    const res = await rv.RunView<{ ID: string }>(
      {
        EntityName: 'MJ: User Settings',
        ExtraFilter: "Setting LIKE 'Inbox/PVD/%'",
        Fields: ['ID'],
        MaxRows: PREFLIGHT_QUEUE_SCAN_MAX_ROWS,
        ResultType: 'simple',
      },
      systemUser,
    );
    if (!res.Success || !Array.isArray(res.Results)) {
      return;
    }
    const count = res.Results.length;
    if (count >= warnThreshold) {
      checks.push({
        Check: 'search.deleteQueue',
        Level: 'WARN',
        Detail: `Found ${count}+ queued Inbox vector delete rows (MJ: User Settings Setting LIKE 'Inbox/PVD/%'). Verify Vector DB connectivity or purge obsolete rows from prior SimpleVectorServiceProvider runs.`,
        Metadata: { PendingVectorDeleteRows: count },
      });
    } else {
      checks.push({
        Check: 'search.deleteQueue',
        Level: 'OK',
        Detail: `Pending vector delete queue healthy (${count} row(s)).`,
        Metadata: { PendingVectorDeleteRows: count },
      });
    }
  } catch {
    // Non-fatal
  }
}

/**
 * Emit concise, zero-secret-leaking startup log lines for a completed
 * {@link InboxDeploymentPreflightReport}.
 */
export function LogInboxDeploymentPreflightReport(report: InboxDeploymentPreflightReport): void {
  const errCount = report.Checks.filter((c) => c.Level === 'ERROR').length;
  const warnCount = report.Checks.filter((c) => c.Level === 'WARN').length;
  const header = `[UnifiedInbox Preflight] Status=${report.Status} (${errCount} error(s), ${warnCount} warning(s), ${report.Checks.length} checks)`;
  if (errCount > 0) {
    LogError(header);
  } else {
    LogStatus(header);
  }
  for (const item of report.Checks) {
    if (item.Level === 'ERROR') {
      LogError(`  [ERROR] ${item.Check}: ${item.Detail}`);
    } else if (item.Level === 'WARN') {
      LogStatus(`  [WARN]  ${item.Check}: ${item.Detail}`);
    }
  }
}

/**
 * @fileoverview `RealtimeSessionVerificationService` — the production wiring of mid-session identity
 * verification: the real {@link VerificationPorts} (session read/write, email, event publish, audit)
 * behind a process-wide singleton the GraphQL resolver and the public verify route both call.
 *
 * The decisions live in `verificationWorkflow.ts`; this file is deliberately thin glue. See that
 * module's header for the operation table, what verification does and does not do, and the
 * concurrency contract; see `README.md` in this folder for the end-to-end flow and security model.
 *
 * The session-facing half of the ports (reads, trusted writes, event publish, audit — and the reasoning
 * for which identity performs which) is {@link SessionVerificationPortsBase}; this file adds the server
 * configuration to it.
 *
 * @module @memberjunction/server/realtimeSessions
 */

import { LogError, type UserInfo } from '@memberjunction/core';
import { BaseSingleton, TrimTrailingSlashes } from '@memberjunction/global';
import { CommunicationEngine } from '@memberjunction/communication-engine';
import { Message } from '@memberjunction/communication-types';
import { UserCache } from '@memberjunction/generic-database-provider';
import { configInfo } from '../config.js';
import { ResolveConfiguredPrincipal } from '../auth/principals.js';
import { SessionVerificationPortsBase } from './SessionVerificationPortsBase.js';
import { ReadIdentityVerificationPolicyLayer, ValidatePublicBaseUrl } from './verificationPolicy.js';
import {
    RealtimeSessionVerificationWorkflow,
    type OutboundEmail,
    type OutboundSms,
    type PrincipalCaller,
    type RequestChallengeVerificationInput,
    type SubmitChallengeCodeInput,
    type VerificationOperationResult,
    type VerificationPorts,
    type VerificationSettings,
} from './verificationWorkflow.js';
import type { VerificationChallengeStore } from './verificationChallengeStore.js';
import { RedactProviderErrorText } from './verificationCore.js';
import { ConfiguredPublicUrl } from '../apiRoot.js';

/** Purpose label for principal-resolution diagnostics. */
const PRINCIPAL_PURPOSE = 'RealtimeVerification';

/** The base URL emailed links are built from: explicit setting, else the server's public URL (same derivation magic links use). */
function resolvePublicBaseUrl(explicit: string | undefined): string | undefined {
    const candidate =
        explicit?.trim() || ConfiguredPublicUrl();
    return candidate ? TrimTrailingSlashes(candidate) : undefined;
}

/** The shortest `hmacSecret` accepted. */
const MIN_HMAC_SECRET_LENGTH = 16;

/** True when the configured HMAC secret is long enough to protect the stored code hash. */
function hasUsableHmacSecret(secret: string | undefined): boolean {
    return !!secret && secret.length >= MIN_HMAC_SECRET_LENGTH;
}

/** Last invalid `publicBaseUrl` value already logged, so repeated `GetSettings()` calls log once per value. */
let lastLoggedInvalidPublicBaseUrl: string | undefined;

/** Reads the live settings from server config. */
function readSettings(): VerificationSettings {
    const cfg = configInfo.realtime?.identityVerification;
    const limits = cfg?.rateLimits;
    const emailEnabled = !!cfg?.communicationProvider;
    const smsEnabled = !!cfg?.smsCommunicationProvider;
    const explicitPublicBaseUrl = cfg?.publicBaseUrl?.trim();
    let publicBaseUrlValid = true;
    let resolvedPublicBaseUrl: string | undefined;

    if (cfg?.enabled && explicitPublicBaseUrl) {
        const checked = ValidatePublicBaseUrl(explicitPublicBaseUrl);
        if ('Reason' in checked) {
            publicBaseUrlValid = false;
            if (lastLoggedInvalidPublicBaseUrl !== explicitPublicBaseUrl) {
                lastLoggedInvalidPublicBaseUrl = explicitPublicBaseUrl;
                LogError(
                    `RealtimeSessionVerification: invalid realtime.identityVerification.publicBaseUrl (${checked.Reason}); identity verification is disabled until fixed.`,
                );
            }
        } else {
            lastLoggedInvalidPublicBaseUrl = undefined;
            resolvedPublicBaseUrl = checked.Url;
        }
    } else {
        lastLoggedInvalidPublicBaseUrl = undefined;
        resolvedPublicBaseUrl = resolvePublicBaseUrl(cfg?.publicBaseUrl);
    }

    return {
        // A feature that cannot deliver on either email or SMS, has an invalid publicBaseUrl, or cannot protect issued codes, is unavailable — whatever `enabled` says.
        Enabled: !!cfg?.enabled && publicBaseUrlValid && (emailEnabled || smsEnabled) && hasUsableHmacSecret(cfg.hmacSecret),
        EmailEnabled: emailEnabled,
        SmsEnabled: smsEnabled,
        CodeHashKey: cfg?.hmacSecret ?? '',
        PolicyDefaults: ReadIdentityVerificationPolicyLayer(cfg?.policy),
        PublicBaseUrl: resolvedPublicBaseUrl,
        RateLimits: {
            SendWindowMs: limits?.sendWindowMs ?? 3_600_000,
            PerIpSends: limits?.perIpSends ?? 10,
            PerEmailDomainSends: limits?.perEmailDomainSends ?? 30,
            PerEmailSends: limits?.perEmailSends ?? 3,
            CodeAttemptWindowMs: limits?.codeAttemptWindowMs ?? 600_000,
            PerSessionCodeAttempts: limits?.perSessionCodeAttempts ?? 10,
        },
    };
}

/** Configuration passed to {@link RealtimeSessionVerificationService.ConfigureChallengeStore}. */
export interface ChallengeStoreConfiguration {
    /** Tenant-neutral durable challenge & lockout store. */
    ChallengeStore: VerificationChallengeStore;
    /** Mandatory fail-closed scope authorizer invoked before store reads/writes or delivery. */
    AuthorizeScope: NonNullable<VerificationPorts['AuthorizeScope']>;
}

/**
 * The production ports: {@link SessionVerificationPortsBase} plus the server configuration — the settings
 * read from `realtime.identityVerification`, the configured service principal, and delivery through the
 * configured communication provider. Exported for tests and for hosts that want to compose their own
 * workflow around them; application code should use {@link RealtimeSessionVerificationService}.
 */
export class RuntimeVerificationPorts extends SessionVerificationPortsBase {
    public ChallengeStore?: VerificationChallengeStore;
    public AuthorizeScope?: VerificationPorts['AuthorizeScope'];

    constructor(storeConfig?: ChallengeStoreConfiguration) {
        super();
        if (storeConfig) {
            this.SetChallengeStore(storeConfig);
        }
    }

    /**
     * Attaches (at startup before serving traffic) or clears (`null`, for test teardown) the
     * pluggable `ChallengeStore` and mandatory `AuthorizeScope` callback on this ports instance.
     * Refuses a second non-null call so in-flight challenges are never orphaned under a swapped store.
     */
    public SetChallengeStore(config: ChallengeStoreConfiguration | null): void {
        if (config === null) {
            this.ChallengeStore = undefined;
            this.AuthorizeScope = undefined;
            return;
        }
        if (this.ChallengeStore !== undefined) {
            throw new Error(
                'RealtimeSessionVerificationService: ChallengeStore is already configured. Configure once at startup before serving traffic, or pass null to clear in tests.',
            );
        }
        if (!config.ChallengeStore || typeof config.AuthorizeScope !== 'function') {
            throw new TypeError(
                'RealtimeSessionVerificationService: ConfigureChallengeStore requires both ChallengeStore and an AuthorizeScope function.',
            );
        }
        this.ChallengeStore = config.ChallengeStore;
        this.AuthorizeScope = config.AuthorizeScope;
    }

    public GetSettings(): VerificationSettings {
        return readSettings();
    }

    public async SendEmail(email: OutboundEmail): Promise<{ Success: boolean; ErrorMessage?: string }> {
        const cfg = configInfo.realtime?.identityVerification;
        const user = this.ResolveServiceUser();
        if (!cfg?.communicationProvider || !user) {
            return { Success: false, ErrorMessage: 'No communication provider or service principal is configured.' };
        }
        try {
            const engine = CommunicationEngine.Instance;
            await engine.Config(false, user);
            const message = new Message();
            // Rehearsal mode: the engine builds and LOGS the message but never delivers it (see the config docs).
            message.DryRun = cfg.deliveryMode === 'dry-run';
            // A delivered email keeps its link and code out of the Communication Log; a rehearsal logs them.
            message.ContainsSecrets = !message.DryRun;
            message.From = cfg.fromAddress ?? '';
            message.To = email.To;
            message.Subject = email.Subject;
            message.Body = email.Text;
            message.HTMLBody = email.Html;
            const result = await engine.SendSingleMessage(cfg.communicationProvider, 'Email', message);
            return result?.Success ? { Success: true } : { Success: false, ErrorMessage: RedactProviderErrorText(result?.Error, [email.To]) };
        } catch (error) {
            return { Success: false, ErrorMessage: RedactProviderErrorText(error instanceof Error ? error.message : String(error), [email.To]) };
        }
    }

    public async SendSms(sms: OutboundSms): Promise<{ Success: boolean; ErrorMessage?: string }> {
        const cfg = configInfo.realtime?.identityVerification;
        const user = this.ResolveServiceUser();
        if (!cfg?.smsCommunicationProvider || !user) {
            return { Success: false, ErrorMessage: 'No SMS communication provider or service principal is configured.' };
        }
        try {
            const engine = CommunicationEngine.Instance;
            await engine.Config(false, user);
            const message = new Message();
            message.DryRun = cfg.deliveryMode === 'dry-run';
            message.ContainsSecrets = !message.DryRun;
            message.From = cfg.smsFromNumber ?? '';
            message.To = sms.To;
            message.Body = sms.Body;
            const result = await engine.SendSingleMessage(cfg.smsCommunicationProvider, 'SMS', message);
            return result?.Success ? { Success: true } : { Success: false, ErrorMessage: RedactProviderErrorText(result?.Error, [sms.To]) };
        } catch (error) {
            return { Success: false, ErrorMessage: RedactProviderErrorText(error instanceof Error ? error.message : String(error), [sms.To]) };
        }
    }


    /** The configured service principal (see {@link SessionVerificationPortsBase}). */
    protected ResolveServiceUser(): UserInfo | null {
        const configured = configInfo.realtime?.identityVerification?.contextUserForVerification;
        return ResolveConfiguredPrincipal(configured, PRINCIPAL_PURPOSE) ?? UserCache.Instance.GetSystemUser() ?? null;
    }
}

/**
 * The process-wide verification service. Call it from the `RealtimeSessionVerificationResolver`
 * (authenticated principal) and the public `/realtime/verify` router (link capability).
 */
export class RealtimeSessionVerificationService extends BaseSingleton<RealtimeSessionVerificationService> {
    private ports: RuntimeVerificationPorts | undefined;
    private workflow: RealtimeSessionVerificationWorkflow | undefined;

    protected constructor() {
        super();
    }

    /** The process-wide instance. */
    public static get Instance(): RealtimeSessionVerificationService {
        return super.getInstance<RealtimeSessionVerificationService>();
    }

    /** Whether verification is switched on and able to deliver on at least one configured channel (email or SMS). */
    public get IsEnabled(): boolean {
        return readSettings().Enabled;
    }

    /**
     * Attaches a pluggable {@link VerificationChallengeStore} and mandatory `AuthorizeScope` guard
     * to the single process-wide workflow instance (sharing one per-session lock map and one set of
     * rate limiters with the built-in flow and the shipped `/realtime/verify` router).
     *
     * Must be called once at server startup before accepting traffic. Calling a second time with a
     * non-null configuration throws `Error` to avoid swapping stores underneath in-flight challenges;
     * pass `null` to clear in tests.
     */
    public ConfigureChallengeStore(config: ChallengeStoreConfiguration | null): void {
        this.getPorts().SetChallengeStore(config);
    }

    /** See {@link RealtimeSessionVerificationWorkflow.RequestVerification}. */
    public RequestVerification(
        input: { AgentSessionID: string; Name: string; Email: string },
        caller: PrincipalCaller,
    ): Promise<VerificationOperationResult> {
        return this.getWorkflow().RequestVerification(input, caller);
    }

    /** See {@link RealtimeSessionVerificationWorkflow.SubmitCode}. */
    public SubmitCode(input: { AgentSessionID: string; Code: string }, caller: PrincipalCaller): Promise<VerificationOperationResult> {
        return this.getWorkflow().SubmitCode(input, caller);
    }

    /** See {@link RealtimeSessionVerificationWorkflow.RedeemLink}. */
    public RedeemLink(token: string, clientIp?: string): Promise<VerificationOperationResult> {
        return this.getWorkflow().RedeemLink(token, { Kind: 'link', ClientIp: clientIp });
    }

    /** See {@link RealtimeSessionVerificationWorkflow.GetStatus}. */
    public GetStatus(input: { AgentSessionID: string }, caller: PrincipalCaller): Promise<VerificationOperationResult> {
        return this.getWorkflow().GetStatus(input, caller);
    }

    /** See {@link RealtimeSessionVerificationWorkflow.RequestChallengeVerification}. */
    public RequestChallengeVerification(
        input: RequestChallengeVerificationInput,
        caller: PrincipalCaller,
    ): Promise<VerificationOperationResult> {
        return this.getWorkflow().RequestChallengeVerification(input, caller);
    }

    /** See {@link RealtimeSessionVerificationWorkflow.SubmitChallengeCode}. */
    public SubmitChallengeCode(
        input: SubmitChallengeCodeInput,
        caller: PrincipalCaller,
    ): Promise<VerificationOperationResult> {
        return this.getWorkflow().SubmitChallengeCode(input, caller);
    }

    /** See {@link RealtimeSessionVerificationWorkflow.GetChallengeStatus}. */
    public GetChallengeStatus(
        input: { ScopeKey: string },
        caller: PrincipalCaller,
    ): Promise<VerificationOperationResult> {
        return this.getWorkflow().GetChallengeStatus(input, caller);
    }

    /** Returns the single shared production ports instance. */
    private getPorts(): RuntimeVerificationPorts {
        if (!this.ports) {
            this.ports = new RuntimeVerificationPorts();
        }
        return this.ports;
    }

    /** The workflow is created on first use so its limiters pick up the loaded config. */
    private getWorkflow(): RealtimeSessionVerificationWorkflow {
        if (!this.workflow) {
            this.workflow = new RealtimeSessionVerificationWorkflow(this.getPorts());
        }
        return this.workflow;
    }
}

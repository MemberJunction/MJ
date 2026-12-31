import {
    BaseCommunicationProvider,
    CommunicationEngineBase,
    ConsentChangeEvent,
    CreateDraftResult,
    EvaluateEligibilityParams,
    EvaluateEligibilityResult,
    Message,
    MessageClass,
    MessageRecipient,
    MessageResult,
    MJCommunicationProviderEntityExtended,
    PrincipalRecordRef,
    ProviderCredentialsBase,
    ResolvedEndpoint,
    SendToPrincipalsParams,
    CommunicationSendResult,
} from "@memberjunction/communication-types";
import { MJCommunicationBaseMessageTypeEntity, MJCommunicationLogEntity, MJCommunicationProviderMessageTypeEntity, MJCommunicationRunEntity } from "@memberjunction/core-entities";
import { IMetadataProvider, LogError, LogStatus, UserInfo } from "@memberjunction/core";
import { BaseSingleton, MJGlobal } from "@memberjunction/global";
import { ProcessedMessageServer } from "./BaseProvider";
import { CommunicationDispatchConfig, CommunicationSendService } from "./CommunicationSendService";
import {
    SendToAudience as SendToAudienceImpl,
    type SendAudienceParams,
    type SendToAudienceResult,
} from "./SendToAudience";
import {
    BulkImportConsent,
    InitiateDoubleOptIn,
    RecordPublicConsent,
    SyncExternalConsent,
    type BulkImportConsentParams,
    type BulkImportConsentResult,
    type InitiateDoubleOptInParams,
    type InitiateDoubleOptInResult,
    type RecordPublicConsentParams,
    type RecordPublicConsentResult,
    type SyncExternalConsentOptions,
    type SyncExternalConsentResult,
} from "./ConsentService";
import {
    LOCAL_JSON_COMMUNICATION_PROVIDER_NAME,
    LoadLocalJsonCommunicationProvider,
    MJ_MOCK_COMM_DIR_ENV,
} from "./LocalJsonCommunicationProvider";

LoadLocalJsonCommunicationProvider();
 

/**
 * Base class for communications. This class can be sub-classed if desired if you would like to modify the logic across ALL actions. To do so, sub-class this class and use the 
 * @RegisterClass decorator from the @memberjunction/global package to register your sub-class with the ClassFactory. This will cause your sub-class to be used instead of this base class when the Metadata object insantiates the ActionEngine.
 */
export class CommunicationEngine extends BaseSingleton<CommunicationEngine> {
    public static get Instance(): CommunicationEngine {
        return super.getInstance<CommunicationEngine>();
    }

    /**
     * Composition over inheritance (mirrors AIEngine/AIEngineBase): CommunicationEngine is the server-side
     * send/draft layer and caches NO metadata of its own. CommunicationEngineBase is the single cache; this
     * proxies its collections + delegates Config to it. Previously this extended the base, so
     * CommunicationEngine.Instance was a SECOND BaseEngine singleton issuing a duplicate RunViews batch and
     * holding a second copy of all 5 communication arrays.
     */
    private get base(): CommunicationEngineBase {
        return CommunicationEngineBase.Instance;
    }

    /**
     * Server-side context user, captured on Config() and settable directly (mirrors AIEngine's own
     * _contextUser). Falls back to the base's when not explicitly set.
     */
    private _contextUser?: UserInfo;

    /** Ensures the single CommunicationEngineBase cache is loaded. Delegates entirely to the base. */
    public async Config(forceRefresh: boolean = false, contextUser?: UserInfo, provider?: IMetadataProvider): Promise<void> {
        if (contextUser) {
            this._contextUser = contextUser;
        }
        await this.base.Config(forceRefresh, contextUser, provider);
    }

    /** True once the underlying CommunicationEngineBase cache has loaded. */
    public get Loaded(): boolean { return this.base.Loaded; }

    public get ContextUser(): UserInfo { return this._contextUser ?? this.base.ContextUser; }
    public set ContextUser(value: UserInfo) { this._contextUser = value; }

    /**
     * Cache of provider instances, keyed by provider name. Providers are stateless aside from
     * their own internal SDK-client caches (e.g. TwilioProvider/GmailProvider/MSGraphProvider's
     * `MJLruCache`), and those caches only pay off if the provider instance itself survives
     * across calls. Without this cache, `GetProvider()` asked `ClassFactory.CreateInstance` for
     * a brand-new instance on every single send — including once per recipient during a bulk
     * `SendMessages` — so each provider's client-caching fix was silently thrown away the moment
     * the call returned. Bounded by the number of distinct registered provider names (a handful,
     * admin-managed via `MJ: Communication Providers`), so no eviction is needed.
     */
    private _providerInstanceCache: Map<string, BaseCommunicationProvider> = new Map();
    private _sendService = new CommunicationSendService();
    private _scheduledSweepTimer: ReturnType<typeof setInterval> | undefined;
    private _scheduledSweepRunning = false;

    /**
     * Configures dispatch behavior (chunk fan-out, tracking base URL, HMAC secret, instance enforcement mode).
     */
    public ConfigureDispatch(config: CommunicationDispatchConfig): void {
        this._sendService.Configure(config);
    }

    /**
     * Returns the configured public `/comms` base URL set via {@link ConfigureDispatch}, when present.
     */
    public get BaseTrackingURL(): string | undefined {
        return this._sendService.BaseTrackingURL;
    }

    /**
     * Processes due `Pending` communication logs whose `ScheduledAt` has arrived.
     */
    public async ProcessDueScheduledLogs(
        contextUser?: UserInfo,
        batchSize = 50,
        asOfUtc?: Date,
    ): Promise<{ Processed: number; Sent: number; Failed: number; Redeferred: number }> {
        if (!this.Loaded) {
            throw new Error(`Metadata not loaded. Call Config() before accessing metadata.`);
        }
        const user = contextUser ?? this.ContextUser;
        if (!user) {
            throw new Error('ContextUser is required to process due scheduled logs');
        }
        return this._sendService.ProcessDueScheduledLogs(
            user,
            (name) => this.GetProvider(name),
            batchSize,
            asOfUtc,
        );
    }

    /**
     * Starts a periodic background sweep that dispatches due `Pending` scheduled/deferred communication logs.
     */
    public StartScheduledDeferralSweep(intervalMs = 60_000): void {
        if (this._scheduledSweepTimer) {
            return;
        }
        this._scheduledSweepTimer = setInterval(() => {
            if (this._scheduledSweepRunning || !this.Loaded || !this.ContextUser) {
                return;
            }
            this._scheduledSweepRunning = true;
            this.ProcessDueScheduledLogs(this.ContextUser)
                .catch((err) => {
                    LogError(`CommunicationEngine.StartScheduledDeferralSweep error: ${err instanceof Error ? err.message : String(err)}`);
                })
                .finally(() => {
                    this._scheduledSweepRunning = false;
                });
        }, intervalMs);
        if (typeof this._scheduledSweepTimer.unref === 'function') {
            this._scheduledSweepTimer.unref();
        }
    }

    /**
     * Stops the periodic background sweep for scheduled/deferred communication logs.
     */
    public StopScheduledDeferralSweep(): void {
        if (this._scheduledSweepTimer) {
            clearInterval(this._scheduledSweepTimer);
            this._scheduledSweepTimer = undefined;
        }
    }

    /**
     * Resolves and persists communication endpoints for a batch of principal records.
     */
    public async ResolveEndpoints(
        records: PrincipalRecordRef[],
        channelID: string,
        contextUser?: UserInfo,
    ): Promise<Map<string, ResolvedEndpoint[]>> {
        if (!this.Loaded) {
            throw new Error(`Metadata not loaded. Call Config() before accessing metadata.`);
        }
        return this._sendService.ResolveEndpoints(records, channelID, contextUser ?? this.ContextUser);
    }

    /**
     * Evaluates pre-flight compliance eligibility for a batch of recipients without sending.
     */
    public async EvaluateEligibility(
        params: EvaluateEligibilityParams,
        contextUser?: UserInfo,
    ): Promise<EvaluateEligibilityResult> {
        if (!this.Loaded) {
            throw new Error(`Metadata not loaded. Call Config() before accessing metadata.`);
        }
        return this._sendService.EvaluateEligibility(params, contextUser ?? this.ContextUser);
    }

    /**
     * Pre-send compliance gate method for direct sends (`SendSingleMessage` / `SendMessages`, opted in via
     * `Message.CheckComplianceGate` or `MJ_COMMS_COMPLIANCE_GATE=true`): checks endpoint status and active
     * suppressions for a recipient address.
     */
    public async CheckComplianceGate(
        channelID: string,
        recipientAddress: string,
        messageClass: MessageClass = 'Transactional',
        contextUser?: UserInfo,
    ): Promise<{ Allowed: boolean; Reason?: string; Detail?: string }> {
        return this._sendService.CheckComplianceGate(
            channelID,
            recipientAddress,
            messageClass,
            contextUser ?? this.ContextUser,
        );
    }

    /**
     * Batched pre-send compliance gate method for direct sends: checks endpoint status and active
     * suppressions across all recipient addresses.
     */
    public async CheckComplianceGateBatch(
        channelID: string,
        recipientAddresses: ReadonlyArray<string>,
        messageClass: MessageClass = 'Transactional',
        contextUser?: UserInfo,
    ): Promise<{ Allowed: boolean; Reason?: string; Detail?: string }> {
        return this._sendService.CheckComplianceGateBatch(
            channelID,
            recipientAddresses,
            messageClass,
            contextUser ?? this.ContextUser,
        );
    }

    /**
     * Resolves the merged template context for `senderID` (parent sender chain, linked
     * `BrandKitID` WebTokens/AssetSnapshot/EditorialVoice, `TemplateContext` JSON, and
     * sender-type driver extensions).
     */
    public async ResolveSenderTemplateContext(
        senderID?: string,
        contextUser?: UserInfo,
    ): Promise<Record<string, unknown>> {
        if (!this.Loaded) {
            throw new Error(`Metadata not loaded. Call Config() before accessing metadata.`);
        }
        return this._sendService.ResolveSenderTemplateContext(senderID, contextUser ?? this.ContextUser);
    }

    /**
     * Resolves an audience source (minus any `ExcludeSources` holdouts), injects optional
     * `PerRecipientCorrelation`, and either returns a `PreviewOnly` dry-run estimate or dispatches
     * messages via `Send()` (when `Envelope` is supplied) or `SendMessages()`.
     */
    public async SendToAudience(
        params: Omit<SendAudienceParams, 'ContextUser'> & { ContextUser?: UserInfo },
    ): Promise<SendToAudienceResult> {
        const user = params.ContextUser ?? this.ContextUser;
        if (!user) {
            throw new Error('ContextUser is required for SendToAudience');
        }
        return SendToAudienceImpl({
            ...params,
            Provider: params.Provider ?? this.base.ProviderToUse,
            ContextUser: user,
        });
    }

    /**
     * Compliance-gated, endpoint-resolved send pipeline with link/open tracking and chunked fan-out.
     */
    public async Send(
        params: SendToPrincipalsParams,
        contextUser?: UserInfo,
    ): Promise<CommunicationSendResult> {
        if (!this.Loaded) {
            throw new Error(`Metadata not loaded. Call Config() before accessing metadata.`);
        }
        return this._sendService.Send(
            params,
            contextUser ?? this.ContextUser,
            (name) => this.GetProvider(name),
        );
    }

    /**
     * Initiates a double opt-in flow: creates or updates a `Pending` principal preference with
     * `OptInMethod = 'Double'`, issues a random UUIDv4 `ConfirmationToken`, and appends an
     * immutable `MJ: Communication Consent Audit Logs` entry.
     */
    public async InitiateDoubleOptIn(
        params: InitiateDoubleOptInParams,
        contextUser?: UserInfo,
    ): Promise<InitiateDoubleOptInResult> {
        const user = contextUser ?? this.ContextUser;
        return InitiateDoubleOptIn(params, user);
    }

    /**
     * Records a public self-service consent decision (`'Opted In'` or `'Opted Out'`),
     * writing an immutable consent audit log entry and notifying registered consent bridges.
     */
    public async RecordPublicConsent(
        params: RecordPublicConsentParams,
        contextUser?: UserInfo,
    ): Promise<RecordPublicConsentResult> {
        const user = contextUser ?? this.ContextUser;
        return RecordPublicConsent(params, user);
    }

    /**
     * Ingests historical consent records in chronological `ConsentAt` order into
     * `MJ: Communication Principal Preferences` and `MJ: Communication Consent Audit Logs`.
     */
    public async BulkImportConsent(
        params: BulkImportConsentParams,
        contextUser?: UserInfo,
    ): Promise<BulkImportConsentResult> {
        const user = contextUser ?? this.ContextUser;
        return BulkImportConsent(params, user);
    }

    /**
     * Synchronizes an external consent change from a registered `BaseCommunicationConsentBridge`
     * into MJ with timestamp recency enforcement and `OriginBridgeKey` echo-loop prevention.
     */
    public async SyncExternalConsent(
        event: ConsentChangeEvent,
        contextUser?: UserInfo,
        options?: SyncExternalConsentOptions,
    ): Promise<SyncExternalConsentResult> {
        const user = contextUser ?? this.ContextUser;
        return SyncExternalConsent(event, user, options);
    }

    // ── Proxied cached collections (single source of truth: CommunicationEngineBase.Instance) ──
    public get BaseMessageTypes(): MJCommunicationBaseMessageTypeEntity[] { return this.base.BaseMessageTypes; }
    public get Providers(): MJCommunicationProviderEntityExtended[] { return this.base.Providers; }
    public get ProviderMessageTypes(): MJCommunicationProviderMessageTypeEntity[] { return this.base.ProviderMessageTypes; }
    public get Metadata() { return this.base.Metadata; }

     /**
      * Gets an instance of the class for the specified provider. The provider must be one of the providers that are configured in the system.
      * @param providerName 
      * @returns 
      */
     public GetProvider(providerName: string): BaseCommunicationProvider {
        if (!this.Loaded){
            throw new Error(`Metadata not loaded. Call Config() before accessing metadata.`);
        }

        const cached = this._providerInstanceCache.get(providerName);
        if (cached) {
            return cached;
        }

        const instance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseCommunicationProvider>(BaseCommunicationProvider, providerName);
        if (instance) {
            // make sure the class we got back is NOT an instance of the base class, that is the default behavior of CreateInstance if we
            // dont have a registration for the class we are looking for
            if (instance.constructor.name === 'BaseCommunicationProvider'){
                throw new Error(`Provider ${providerName} not found.`);
            }
            else {
                this._providerInstanceCache.set(providerName, instance);
                return instance; // we got a valid instance of the sub-class we were looking for
            }
        }
        else {
            throw new Error(`Provider ${providerName} not found.`);
        }
     }

 
     /**
      * Sends multiple messages using the specified provider. The provider must be one of the providers that are configured in the
      * system.
      * @param providerName - Name of the communication provider to use
      * @param providerMessageTypeName - Type of message to send
      * @param message - Base message (To will be replaced with each recipient). Set
      *                  `message.DryRun = true` for a DRY RUN: every per-recipient copy keeps the
      *                  flag, so the full pipeline (run + per-message audit log lifecycle, template
      *                  processing, provider payload construction) executes but no provider contacts
      *                  its external service; each MessageResult comes back with `DryRun: true` and
      *                  the Communication Log rows carry a `DryRun: true` marker in MessageContent.
      * @param recipients - Array of recipients to send to
      * @param previewOnly - If true, only preview without sending (stops BEFORE the provider and
      *                      writes no Communication Log — see `Message.DryRun` for the deeper
      *                      no-external-send rehearsal that still exercises provider + audit)
      * @param credentials - Optional credentials override for this request.
      *                      Provider-specific credential object (e.g., SendGridCredentials).
      *                      If not provided, uses environment variables.
      *                      Set `credentials.disableEnvironmentFallback = true` to require explicit credentials.
      * @param contextUser - Optional user the messages are processed as (template rendering and its
      *                      extensions). Defaults to this engine's context user; pass it whenever the send
      *                      is on behalf of a specific user, since the engine is shared across requests.
      */
     public async SendMessages(
        providerName: string,
        providerMessageTypeName: string,
        message: Message,
        recipients: MessageRecipient[],
        previewOnly: boolean = false,
        credentials?: ProviderCredentialsBase,
        contextUser?: UserInfo
     ): Promise<MessageResult[]> {
        const run = await this.base.StartRun(contextUser);
        if (!run)
            throw new Error(`Failed to start communication run.`);

        const results: MessageResult[] = [];
        let unexpectedError: unknown = undefined;
        try {
            for (const r of recipients) {
                const messageCopy = new Message(message);
                messageCopy.To = r.To;
                messageCopy.ContextData = r.ContextData;
                if (r.CorrelationData || message.CorrelationData) {
                    messageCopy.CorrelationData = {
                        ...(message.CorrelationData ?? {}),
                        ...(r.CorrelationData ?? {}),
                    };
                }
                try {
                    const result = await this.SendSingleMessage(providerName, providerMessageTypeName, messageCopy, run, previewOnly, credentials, contextUser);
                    results.push(result);
                } catch (error) {
                    const errorMessage = error instanceof Error ? error.message : String(error);
                    LogError(`CommunicationEngine.SendMessages failed for recipient ${r.To}: ${errorMessage}`);
                    results.push({
                        Message: new ProcessedMessageServer(messageCopy),
                        Success: false,
                        Error: errorMessage,
                    });
                }
            }
        } catch (error) {
            unexpectedError = error;
            throw error;
        } finally {
            await this.finalizeRun(run, results, unexpectedError);
        }

        return results;
     }

     /**
      * Sends a single message using the specified provider. The provider must be one of the providers that are configured in the system.
      * @param providerName - Name of the communication provider to use
      * @param providerMessageTypeName - Type of message to send
      * @param message - The message to send. Set `message.DryRun = true` for a DRY RUN: the message
      *                  is processed, the Communication Log is written (marked `DryRun: true` in its
      *                  MessageContent), and the provider constructs its full payload — but never
      *                  contacts its external service; the returned MessageResult has `DryRun: true`.
      * @param run - Optional communication run entity for logging
      * @param previewOnly - If true, only preview without sending (stops BEFORE the provider and
      *                      writes no Communication Log — see `Message.DryRun` for the deeper
      *                      no-external-send rehearsal that still exercises provider + audit)
      * @param credentials - Optional credentials override for this request.
      *                      Provider-specific credential object (e.g., SendGridCredentials).
      *                      If not provided, uses environment variables.
      *                      Set `credentials.disableEnvironmentFallback = true` to require explicit credentials.
      * @param contextUser - Optional user the message is processed as. Defaults to this engine's context user.
      */
     public async SendSingleMessage(
        providerName: string,
        providerMessageTypeName: string,
        message: Message,
        run?: MJCommunicationRunEntity,
        previewOnly?: boolean,
        credentials?: ProviderCredentialsBase,
        contextUser?: UserInfo
     ): Promise<MessageResult> {
        if (!this.Loaded){
            throw new Error(`Metadata not loaded. Call Config() before accessing metadata.`);
        }

        const provider = this.GetProvider(providerName);
        if (!provider){
            throw new Error(`Provider ${providerName} not found.`);
        }

        const providerEntity = this.Providers.find((p) => p.Name === providerName);
        if (!providerEntity){
            throw new Error(`Provider ${providerName} not found.`);
        }

        if (!message.MessageType) {
            // find the message type
            const providerMessageType = providerEntity.MessageTypes.find((pmt) => pmt.Name.trim().toLowerCase() === providerMessageTypeName.trim().toLowerCase());
            if (!providerMessageType){
                throw new Error(`Provider message type ${providerMessageTypeName} not found.`);
            }

            message.MessageType = providerMessageType;
        }

        // Enrich template context with linked CommunicationSender BrandKit metadata when SenderID is supplied
        const enrichedMessage = await this.enrichMessageWithSenderContext(message, contextUser ?? this.ContextUser);

        // now, process the message
        const processedMessage = new ProcessedMessageServer(enrichedMessage);
        const processResult = await processedMessage.Process(false, contextUser ?? this.ContextUser);
        if (!processResult.Success) {
            return {
                Success: false,
                Error: `Failed to process message: ${processResult.Message}`,
                Message: processedMessage,
                ProcessingFailed: true,
            };
        }

        if (previewOnly) {
            return { Success: true, Error: '', Message: processedMessage };
        }

        const { log, error: startLogError } = await this.startLogSafely(processedMessage, run, contextUser);
        if (log && message.CorrelationData && Object.keys(message.CorrelationData).length > 0) {
            log.CorrelationData = JSON.stringify(message.CorrelationData);
        }

        const blockedResult = await this.evaluateDirectComplianceGate(message, processedMessage, log, startLogError, contextUser);
        if (blockedResult) {
            return blockedResult;
        }

        const sendResult = await provider.SendSingleMessage(processedMessage, credentials);
        if (log) {
            sendResult.CommunicationLogID = log.ID;
            log.Status = sendResult.Success ? 'Complete' : 'Failed';
            log.ProviderMessageID = sendResult.ProviderMessageID ?? log.ProviderMessageID;
            log.ErrorMessage = sendResult.Error;
            const completeLogError = await this.saveLogSafely(log, 'complete log for message');
            if (completeLogError) {
                sendResult.AuditError = this.appendAuditError(sendResult.AuditError, completeLogError);
            }
        } else if (startLogError) {
            sendResult.AuditError = this.appendAuditError(sendResult.AuditError, startLogError);
        }
        return sendResult;
     }

     private async evaluateDirectComplianceGate(
        message: Message,
        processedMessage: ProcessedMessageServer,
        log: MJCommunicationLogEntity | null,
        startLogError: string | undefined,
        contextUser?: UserInfo,
     ): Promise<MessageResult | null> {
        const effectiveUser = contextUser ?? this.ContextUser;
        const channelID = message.MessageType?.CommunicationBaseMessageTypeID;
        const messageClass: MessageClass = message.MessageClass ?? 'Transactional';
        const shouldCheckComplianceGate =
            message.CheckComplianceGate === true ||
            process.env.MJ_COMMS_COMPLIANCE_GATE === 'true';

        if (!shouldCheckComplianceGate || !channelID || !effectiveUser) {
            return null;
        }

        const recipientsToCheck = [
            ...(message.To ? [message.To] : []),
            ...(message.CCRecipients ?? []),
            ...(message.BCCRecipients ?? []),
        ];
        const gateResult = await this.CheckComplianceGateBatch(
            channelID,
            recipientsToCheck,
            messageClass,
            effectiveUser,
        );
        if (gateResult.Allowed) {
            return null;
        }

        const blockMsg = gateResult.Detail ?? gateResult.Reason ?? 'Blocked by compliance gate';
        const blockedResult: MessageResult = {
            Success: false,
            Error: blockMsg,
            Message: processedMessage,
            ComplianceBlocked: true,
        };
        if (log) {
            blockedResult.CommunicationLogID = log.ID;
            log.Status = 'Failed';
            log.ErrorMessage = blockMsg;
            // Marks the failure as a compliance block, so it is not read as a provider failure.
            log.ComplianceDecision = JSON.stringify({
                Decision: 'Blocked',
                ...(gateResult.Reason ? { Reason: gateResult.Reason } : {}),
                ...(gateResult.Detail ? { Detail: gateResult.Detail } : {}),
            });
            const saveError = await this.saveLogSafely(log, `save blocked CommunicationLog ${log.ID}`);
            if (saveError) {
                blockedResult.AuditError = this.appendAuditError(blockedResult.AuditError, saveError);
            }
        } else if (startLogError) {
            blockedResult.AuditError = this.appendAuditError(blockedResult.AuditError, startLogError);
        }
        return blockedResult;
     }

     private async startLogSafely(
        processedMessage: ProcessedMessageServer,
        run?: MJCommunicationRunEntity,
        contextUser?: UserInfo,
     ): Promise<{ log: MJCommunicationLogEntity | null; error?: string }> {
        try {
            const log = await this.base.StartLog(processedMessage, run, contextUser);
            if (log) {
                return { log };
            }
            const error = 'Failed to start log for message.';
            LogError(error);
            return { log: null, error };
        } catch (err) {
            const detail = err instanceof Error ? err.message : String(err);
            const error = `Failed to start log for message: ${detail}`;
            LogError(error);
            return { log: null, error };
        }
     }

     private async saveLogSafely(
        log: MJCommunicationLogEntity,
        action: string,
     ): Promise<string | undefined> {
        try {
            if (await log.Save()) {
                return undefined;
            }
            const detail = log.LatestResult?.CompleteMessage ?? log.LatestResult?.Message ?? 'unknown error';
            const error = `Failed to ${action}: ${detail}`;
            LogError(error);
            return error;
        } catch (err) {
            const detail = err instanceof Error ? err.message : String(err);
            const error = `Failed to ${action}: ${detail}`;
            LogError(error);
            return error;
        }
     }

     private appendAuditError(existing: string | undefined, next: string): string {
        return existing ? `${existing}; ${next}` : next;
     }

     private async finalizeRun(
        run: MJCommunicationRunEntity,
        results: MessageResult[],
        unexpectedError?: unknown,
     ): Promise<void> {
        const failedResults = results.filter((r) => !r.Success);
        let status: MJCommunicationRunEntity['Status'] = 'Complete';
        let errorMessage: string | undefined;

        if (unexpectedError !== undefined) {
            status = 'Failed';
            errorMessage = unexpectedError instanceof Error ? unexpectedError.message : String(unexpectedError);
        } else if (failedResults.length > 0) {
            status = 'Failed';
            const maxErrorSamples = 3; // Limit sampled error messages so CommunicationRun.ErrorMessage stays concise
            const sampleErrors = failedResults
                .map((r) => r.Error)
                .filter((msg) => msg.length > 0)
                .slice(0, maxErrorSamples)
                .join('; ');
            errorMessage = sampleErrors
                ? `${failedResults.length} of ${results.length} message(s) failed: ${sampleErrors}`
                : `${failedResults.length} of ${results.length} message(s) failed`;
        }

        try {
            if (!(await this.base.EndRun(run, status, errorMessage))) {
                LogError(`Failed to end communication run ${run.ID}.`);
            }
        } catch (err) {
            const detail = err instanceof Error ? err.message : String(err);
            LogError(`Failed to end communication run ${run.ID}: ${detail}`);
        }
     }

     /**
      * Creates a draft message using the specified provider
      * @param message - The message to save as a draft
      * @param providerName - Name of the provider to use
      * @param contextUser - Optional user context for server-side operations
      * @param credentials - Optional credentials override for this request.
      *                      Provider-specific credential object (e.g., MSGraphCredentials).
      *                      If not provided, uses environment variables.
      *                      Set `credentials.disableEnvironmentFallback = true` to require explicit credentials.
      * @returns Promise<CreateDraftResult> - Result containing draft ID if successful
      */
     public async CreateDraft(
         message: Message,
         providerName: string,
         contextUser?: UserInfo,
         credentials?: ProviderCredentialsBase
     ): Promise<CreateDraftResult> {
         try {
             if (!this.Loaded) {
                 return {
                     Success: false,
                     ErrorMessage: 'Metadata not loaded. Call Config() before creating drafts.'
                 };
             }

             // Get provider instance
             const provider = this.GetProvider(providerName);
             if (!provider) {
                 return {
                     Success: false,
                     ErrorMessage: `Provider ${providerName} not found`
                 };
             }

             // Check if provider supports drafts
             const providerEntity = this.Providers.find(p => p.Name === providerName);
             const isLocalJsonMockActive =
                 providerName === LOCAL_JSON_COMMUNICATION_PROVIDER_NAME &&
                 Boolean(process.env[MJ_MOCK_COMM_DIR_ENV]?.trim());
             if (!providerEntity?.SupportsDrafts && !isLocalJsonMockActive) {
                 return {
                     Success: false,
                     ErrorMessage: `Provider ${providerName} does not support creating drafts`
                 };
             }

             // Process message (render templates)
             const enrichedMessage = await this.enrichMessageWithSenderContext(message, contextUser || this.ContextUser);
             const processedMessage = new ProcessedMessageServer(enrichedMessage);
             const processResult = await processedMessage.Process(false, contextUser || this.ContextUser);

             if (!processResult.Success) {
                 return {
                     Success: false,
                     ErrorMessage: `Failed to process message: ${processResult.Message}`
                 };
             }

             // Create draft via provider
             const result = await provider.CreateDraft({
                 Message: processedMessage,
                 ContextData: message.ContextData
             }, credentials);

             if (result.Success) {
                 LogStatus(`Draft created successfully via ${providerName}. Draft ID: ${result.DraftID}`);
             } else {
                 LogError(`Failed to create draft via ${providerName}`, undefined, result.ErrorMessage);
             }

             return result;
         } catch (error: unknown) {
             const errorMessage = error instanceof Error ? error.message : 'Error creating draft';
             LogError('Error creating draft', undefined, error);
             return {
                 Success: false,
                 ErrorMessage: errorMessage
             };
         }
     }

     private async enrichMessageWithSenderContext(
         message: Message,
         contextUser: UserInfo,
     ): Promise<Message> {
         const hasTemplate = Boolean(message.BodyTemplate || message.HTMLBodyTemplate || message.SubjectTemplate);
         const ctx: unknown = message.ContextData;
         if (!hasTemplate || !ctx || typeof ctx !== 'object' || Array.isArray(ctx)) {
             return message;
         }
         if ('Sender' in ctx && Reflect.get(ctx, 'Sender') !== undefined) {
             return message;
         }
         const rawSenderId: unknown = Reflect.get(ctx, 'SenderID') ?? Reflect.get(ctx, 'CommunicationSenderID');
         if (typeof rawSenderId !== 'string' || rawSenderId.trim().length === 0) {
             return message;
         }
         const senderContext = await this.ResolveSenderTemplateContext(rawSenderId.trim(), contextUser);
         if (Object.keys(senderContext).length === 0) {
             return message;
         }
         const copy = new Message(message);
         copy.ContextData = {
             ...Object.fromEntries(Object.entries(ctx)),
             Sender: senderContext,
         };
         return copy;
     }
}
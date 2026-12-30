import { BaseCommunicationProvider, CommunicationEngineBase, CreateDraftResult, Message, MessageRecipient, MessageResult, MJCommunicationProviderEntityExtended, ProviderCredentialsBase } from "@memberjunction/communication-types";
import { MJCommunicationBaseMessageTypeEntity, MJCommunicationProviderMessageTypeEntity, MJCommunicationRunEntity } from "@memberjunction/core-entities";
import { IMetadataProvider, LogError, LogStatus, RunView, UserInfo } from "@memberjunction/core";
import { BaseSingleton, EscapeSQLString, MJGlobal } from "@memberjunction/global";
import { ProcessedMessageServer } from "./BaseProvider";
 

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
    private get Base(): CommunicationEngineBase {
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
        await this.Base.Config(forceRefresh, contextUser, provider);
    }

    /** True once the underlying CommunicationEngineBase cache has loaded. */
    public get Loaded(): boolean { return this.Base.Loaded; }

    public get ContextUser(): UserInfo { return this._contextUser ?? this.Base.ContextUser; }
    public set ContextUser(value: UserInfo) { this._contextUser = value; }

    // ── Proxied cached collections (single source of truth: CommunicationEngineBase.Instance) ──
    public get BaseMessageTypes(): MJCommunicationBaseMessageTypeEntity[] { return this.Base.BaseMessageTypes; }
    public get Providers(): MJCommunicationProviderEntityExtended[] { return this.Base.Providers; }

    private async resolveProviderMetadata(
        providerName: string,
        contextUser?: UserInfo,
        metadataProvider?: IMetadataProvider
    ): Promise<MJCommunicationProviderEntityExtended | undefined> {
        const useSingletonCache = !metadataProvider || !this.Base.Loaded || this.Base.ProviderToUse === metadataProvider;
        if (useSingletonCache) {
            return this.Providers.find((p) => p.Name === providerName);
        }
        if (typeof (metadataProvider as { RunView?: unknown }).RunView !== 'function') {
            return this.Providers.find((p) => p.Name === providerName);
        }
        const rv = RunView.FromMetadataProvider(metadataProvider);
        const res = await rv.RunView<MJCommunicationProviderEntityExtended>({
            EntityName: 'MJ: Communication Providers',
            ExtraFilter: `Name='${EscapeSQLString(providerName)}'`,
            ResultType: 'entity_object',
            MaxRows: 1,
        }, contextUser);
        if (!res.Success) {
            throw new Error(`Failed to load communication provider '${providerName}': ${res.ErrorMessage ?? 'unknown error'}`);
        }
        return res.Results[0];
    }

    private async resolveProviderMessageType(
        providerEntity: MJCommunicationProviderEntityExtended,
        providerMessageTypeName: string,
        contextUser?: UserInfo,
        metadataProvider?: IMetadataProvider
    ): Promise<MJCommunicationProviderMessageTypeEntity | undefined> {
        const targetLower = providerMessageTypeName.trim().toLowerCase();
        const useSingletonCache = !metadataProvider || !this.Base.Loaded || this.Base.ProviderToUse === metadataProvider;
        if (useSingletonCache || typeof (metadataProvider as { RunView?: unknown }).RunView !== 'function') {
            return providerEntity.MessageTypes.find((pmt) => pmt.Name.trim().toLowerCase() === targetLower);
        }
        const rv = RunView.FromMetadataProvider(metadataProvider);
        const res = await rv.RunView<MJCommunicationProviderMessageTypeEntity>({
            EntityName: 'MJ: Communication Provider Message Types',
            ExtraFilter: `CommunicationProviderID='${EscapeSQLString(providerEntity.ID)}'`,
            ResultType: 'entity_object',
        }, contextUser);
        if (!res.Success) {
            throw new Error(`Failed to load communication provider message types: ${res.ErrorMessage ?? 'unknown error'}`);
        }
        return res.Results.find((pmt) => pmt.Name.trim().toLowerCase() === targetLower);
    }
    public get ProviderMessageTypes(): MJCommunicationProviderMessageTypeEntity[] { return this.Base.ProviderMessageTypes; }
    public get Metadata() { return this.Base.Metadata; }

     /**
      * Gets an instance of the class for the specified provider. The provider must be one of the providers that are configured in the system.
      * @param providerName 
      * @returns 
      */
     public GetProvider(providerName: string): BaseCommunicationProvider {
        if (!this.Loaded){
            throw new Error(`Metadata not loaded. Call Config() before accessing metadata.`);
        }

        const instance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseCommunicationProvider>(BaseCommunicationProvider, providerName);
        if (instance) {
            // make sure the class we got back is NOT an instance of the base class, that is the default behavior of CreateInstance if we 
            // dont have a registration for the class we are looking for
            if (instance.constructor.name === 'BaseCommunicationProvider'){
                throw new Error(`Provider ${providerName} not found.`);
            }
            else {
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
      *                      is on behalf of a specific user.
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
        const run = await this.Base.StartRun();
        if (!run)
            throw new Error(`Failed to start communication run.`);

        const results: MessageResult[] = [];
        for (const r of recipients) {
            const messageCopy = new Message(message);
            messageCopy.To = r.To;
            messageCopy.ContextData = r.ContextData;
            const result = await this.SendSingleMessage(providerName, providerMessageTypeName, messageCopy, run, previewOnly, credentials, contextUser);
            results.push(result);
        }

        if (!await this.Base.EndRun(run))
            throw new Error(`Failed to end communication run.`);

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
        contextUser?: UserInfo,
        metadataProvider?: IMetadataProvider
     ): Promise<MessageResult> {
        if (!this.Loaded){
            throw new Error(`Metadata not loaded. Call Config() before accessing metadata.`);
        }

        const provider = this.GetProvider(providerName);
        if (!provider){
            throw new Error(`Provider ${providerName} not found.`);
        }

        const effectiveUser = contextUser ?? this.ContextUser;
        const effectiveProvider = metadataProvider ?? this.Base.ProviderToUse;
        const providerEntity = await this.resolveProviderMetadata(providerName, effectiveUser, metadataProvider);
        if (!providerEntity){
            throw new Error(`Provider ${providerName} not found.`);
        }

        if (!message.MessageType) {
            // find the message type
            const providerMessageType = await this.resolveProviderMessageType(providerEntity, providerMessageTypeName, effectiveUser, metadataProvider);
            if (!providerMessageType){
                throw new Error(`Provider message type ${providerMessageTypeName} not found.`);
            }

            message.MessageType = providerMessageType;
        }

        // now, process the message
        const processedMessage = new ProcessedMessageServer(message);
        const processResult = await processedMessage.Process(false, effectiveUser, effectiveProvider);
        if (processResult.Success) {
            if (previewOnly) {
                return { Success: true, Error: '', Message: processedMessage };
            }
            else {
                const log = await this.Base.StartLog(processedMessage, run, effectiveUser, effectiveProvider);
                if (log) {
                    const sendResult = await provider.SendSingleMessage(processedMessage, credentials);
                    log.Status = sendResult.Success ? 'Complete' : 'Failed';
                    log.ErrorMessage = sendResult.Error;
                    if (!await log.Save()){
                        throw new Error(`Failed to complete log for message: ${log.LatestResult?.Message}`);
                    }
                    else{
                        return sendResult;
                    }
                }
                else{
                    throw new Error(`Failed to start log for message.`);
                }
            }
        }
        else{
            throw new Error(`Failed to process message: ${processResult.Message}`);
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
         credentials?: ProviderCredentialsBase,
         metadataProvider?: IMetadataProvider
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
             const effectiveUser = contextUser || this.ContextUser;
             const providerEntity = await this.resolveProviderMetadata(providerName, effectiveUser, metadataProvider);
             if (!providerEntity?.SupportsDrafts) {
                 return {
                     Success: false,
                     ErrorMessage: `Provider ${providerName} does not support creating drafts`
                 };
             }

             // Process message (render templates)
             const effectiveProvider = metadataProvider ?? this.Base.ProviderToUse;
             const processedMessage = new ProcessedMessageServer(message);
             const processResult = await processedMessage.Process(false, effectiveUser, effectiveProvider);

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
}
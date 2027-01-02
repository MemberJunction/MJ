import {
    CommunicationEngine,
    EvaluatePrincipalEligibilityBatch,
    FormatPrincipalEligibilityErrorDetail,
    PrincipalRecordKey,
    ProcessedMessageServer,
} from "@memberjunction/communication-engine";
import { MJCommunicationProviderEntityExtended, Message, MessageRecipient, PrincipalRecordRef, RenderAndSendParams, SendingEnvelope, CommunicationSendResult } from "@memberjunction/communication-types";
import { EntityInfo, FieldSecurityError, IMetadataProvider, IRunViewProvider, IsClientSafeRefusal, LogError, LogStatus, Metadata, RunView, RunViewParams, RunViewResult, UserInfo } from "@memberjunction/core";
import { UUIDsEqual } from "@memberjunction/global";
import { MJListDetailEntityType, MJListEntityType, MJTemplateEntityExtended, MJTemplateParamEntity } from "@memberjunction/core-entities";
import { MJEntityCommunicationMessageTypeEntityExtended, EntityCommunicationParams, EntityCommunicationResult, EntityCommunicationResultItem, EntityCommunicationsEngineBase } from "@memberjunction/entity-communications-base";
import { TemplatedCommunicationService } from "./TemplatedCommunicationService";

 
/** One row of a recipient or related-entity view, as RunView returns it with `ResultType: 'simple'`. */
export type EntityCommunicationRecord = Record<string, unknown>;

/** One recipient built from a record: ready to send, or skipped with the reason why. */
export type EntityCommunicationRecipient = { Recipient: MessageRecipient; SkipReason?: string };

/**
 * The per-recipient result when the sender cannot read the field that holds the recipient's
 * address. It names neither the field nor its value.
 */
export const RECIPIENT_ADDRESS_UNREADABLE_MESSAGE = 'Recipient skipped: the sender cannot read the address field';

/** The provider of the request a communication serves: metadata lookups and reads both go through it. */
export type RequestProvider = IMetadataProvider & IRunViewProvider;

/**
 * Server-side implementation of the entity communications engine
 */
export class EntityCommunicationsEngine extends EntityCommunicationsEngineBase {

    /** A RunView on the request's provider, or on the process default for an in-process caller that passed none. */
    protected RunViewFor(provider?: RequestProvider): RunView {
        return new RunView(provider); // global-provider-ok: falls back to the default only when no request provider was passed
    }

    /** Entity metadata from the request's provider, or from the process default for an in-process caller that passed none. */
    protected EntityLookupFor(provider?: RequestProvider): Pick<IMetadataProvider, 'Entities' | 'EntityByName'> {
        return provider ?? new Metadata(); // global-provider-ok: falls back to the default only when no request provider was passed
    }

    public static get Instance(): EntityCommunicationsEngine {
        return super.getInstance<EntityCommunicationsEngine>();
    }

    /**
     * Executes a given message request against a view of records for a given entity.
     *
     * Every read runs as `params.ContextUser`, the acting user, so row-level security, entity
     * permissions and field-level security apply. A request without one is refused rather than run
     * under the engine's own context user, which would let a preview read past all three.
     */
    public async RunEntityCommunication(params: EntityCommunicationParams): Promise<EntityCommunicationResult> {
        try {
            this.TryThrowIfNotLoaded();
            const contextUser = params.ContextUser;
            if (!contextUser)
                throw new Error('EntityCommunicationParams.ContextUser is required: entity communications run as the acting user');

            const provider = params.Provider;
            const entityInfo = this.EntityLookupFor(provider).Entities.find(e => UUIDsEqual(e.ID, params.EntityID));
            if (!entityInfo)
                throw new Error(`Entity ${params.EntityID} not found`);
            if (!this.EntitySupportsCommunication(params.EntityID)) {
                // Refresh once in case an entity communication mapping was just created at runtime
                await this.Config(true, contextUser, provider);
                if (!this.EntitySupportsCommunication(params.EntityID))
                    throw new Error(`Entity ${params.EntityID} does not support communication`);
            }

            await CommunicationEngine.Instance.Config(false, contextUser);
            const entityMessageType = this.ResolveEntityMessageType(params);
            const records = await this.RunRecipientView(entityInfo, params.RunViewParams, contextUser, provider);

            const useCompliancePipeline =
                params.UseCompliancePipeline === true ||
                params.Message.ContextData?.['UseCompliancePipeline'] === true;
            const usesLegacyOnlyFeatures = Boolean(
                params.Message.From ||
                (params.Message.CCRecipients && params.Message.CCRecipients.length > 0) ||
                (params.Message.BCCRecipients && params.Message.BCCRecipients.length > 0) ||
                (params.Message.Subject && (params.Message.BodyTemplate || params.Message.HTMLBodyTemplate) && !params.Message.SubjectTemplate),
            );
            if (useCompliancePipeline && !usesLegacyOnlyFeatures) {
                return await this.runEntityCommunicationWithCompliancePipeline(params, entityInfo, entityMessageType, records, contextUser, provider);
            }

            // Default path (UseCompliancePipeline: false): enforce BaseCommunicationPrincipal.CheckEligibility
            // in one batch before loading related template data or calling SendMessages (including PreviewOnly).
            const ineligibleByIndex = new Map<number, string>();
            const eligibleRecords: EntityCommunicationRecord[] = [];
            const pkField = entityInfo.FirstPrimaryKey; // first-pk-ok: recipient key is single-column PK (matches PopulateRecipientContextData and compliance pipeline)
            if (records.length > 0 && pkField) {
                const pkName = pkField.Name;
                const refsWithIndex: Array<{ index: number; ref: PrincipalRecordRef }> = [];
                for (let i = 0; i < records.length; i++) {
                    const rawPk = records[i][pkName];
                    if (rawPk !== null && rawPk !== undefined && String(rawPk).trim().length > 0) {
                        refsWithIndex.push({
                            index: i,
                            ref: { EntityID: entityInfo.ID, RecordID: String(rawPk) },
                        });
                    }
                }
                if (refsWithIndex.length > 0) {
                    const eligibility = await EvaluatePrincipalEligibilityBatch(
                        refsWithIndex.map(x => x.ref),
                        {
                            ChannelID: entityMessageType.BaseMessageTypeID,
                            MessageClass: params.Message.MessageClass ?? 'Operational',
                        },
                        contextUser,
                        provider,
                    );
                    const entityErr = eligibility.EntityErrors.get(entityInfo.ID.toLowerCase());
                    if (entityErr) {
                        throw new Error(FormatPrincipalEligibilityErrorDetail(entityErr));
                    }
                    for (const { index, ref } of refsWithIndex) {
                        const dec = eligibility.Decisions.get(PrincipalRecordKey(ref, provider));
                        if (dec && !dec.Eligible) {
                            ineligibleByIndex.set(
                                index,
                                dec.Detail ?? dec.ReasonCode ?? 'Principal is not eligible to receive communications',
                            );
                        }
                    }
                }
                for (let i = 0; i < records.length; i++) {
                    if (!ineligibleByIndex.has(i)) {
                        eligibleRecords.push(records[i]);
                    }
                }
            } else {
                eligibleRecords.push(...records);
            }

            const populatedEligible = eligibleRecords.length > 0
                ? await this.PopulateRecipientContextData(entityInfo, entityMessageType, params.Message, eligibleRecords, contextUser, provider)
                : [];
            const recipients: EntityCommunicationRecipient[] = [];
            let nextPopulated = 0;
            for (let i = 0; i < records.length; i++) {
                const skipReason = ineligibleByIndex.get(i);
                if (skipReason) {
                    recipients.push({
                        Recipient: { To: undefined, ContextData: {} } as MessageRecipient,
                        SkipReason: skipReason,
                    });
                } else {
                    recipients.push(populatedEligible[nextPopulated++]);
                }
            }
            return await this.SendToRecipients(params, recipients, contextUser);
        }
        catch (e) {
            return {
                Success: false,
                ErrorMessage: e instanceof Error ? e.message : String(e)
            }
        }
    }

    /**
     * Sends (or previews) the message to every recipient that is not skipped, and reports one result
     * per recipient in the original order. A skipped recipient is reported with its reason (in its
     * result item and in `ErrorMessage`) but never stops the others: the run succeeds when every
     * recipient that was not skipped succeeded and at least one was sent, so a partial preview
     * still shows the messages that could be built.
     */
    protected async SendToRecipients(params: EntityCommunicationParams, recipients: EntityCommunicationRecipient[], contextUser: UserInfo): Promise<EntityCommunicationResult> {
        const sendable = recipients.filter(r => !r.SkipReason).map(r => r.Recipient);
        const gatedMessage: Message = Object.assign(
            Object.create(Object.getPrototypeOf(params.Message) as object),
            params.Message,
            {
                MessageClass: params.Message.MessageClass ?? 'Operational',
                CheckComplianceGate: params.Message.CheckComplianceGate ?? true,
            },
        );
        const sendResult = sendable.length === 0 ? [] :
            await CommunicationEngine.Instance.SendMessages(params.ProviderName, params.ProviderMessageTypeName, gatedMessage, sendable, params.PreviewOnly, undefined, contextUser);
        if (!sendResult || sendResult.length !== sendable.length) {
            return {
                Success: false,
                ErrorMessage: `Communication engine returned ${sendResult?.length ?? 0} results for ${sendable.length} recipients`
            };
        }

        const results: EntityCommunicationResultItem[] = [];
        const errors: string[] = [];
        let nextSent = 0;
        for (const r of recipients) {
            if (r.SkipReason) {
                results.push({ RecipientData: r.Recipient, Message: undefined, Skipped: true, SkipReason: r.SkipReason });
                continue;
            }
            const sent = sendResult[nextSent++];
            results.push({ RecipientData: r.Recipient, Message: sent.Message });
            if (!sent.Success)
                errors.push(sent.Error);
        }
        const sendFailed = errors.length > 0;
        errors.push(...this.SummarizeSkips(recipients));
        return { Success: !sendFailed && sendable.length > 0, ErrorMessage: errors.join('; '), Results: results };
    }

    /** One line per distinct skip reason, with how many recipients it applied to. */
    protected SummarizeSkips(recipients: EntityCommunicationRecipient[]): string[] {
        const counts = new Map<string, number>();
        for (const r of recipients) {
            if (r.SkipReason)
                counts.set(r.SkipReason, (counts.get(r.SkipReason) ?? 0) + 1);
        }
        return [...counts].map(([reason, count]) => `${reason} (${count} recipient${count === 1 ? '' : 's'})`);
    }

    /**
     * Finds the provider and the entity's message type the request names, validating that the
     * provider can send (and schedule, when the message asks for it).
     */
    protected ResolveEntityMessageType(params: EntityCommunicationParams): MJEntityCommunicationMessageTypeEntityExtended {
        const provider: MJCommunicationProviderEntityExtended = CommunicationEngine.Instance.Providers.find(p => p.Name.trim().toLowerCase() === params.ProviderName.trim().toLowerCase());
        if (!provider)
            throw new Error(`Provider ${params.ProviderName} not found`);
        if (!provider.SupportsSending)
            throw new Error(`Provider ${params.ProviderName} does not support sending messages`);
        if (params.Message.SendAt && !provider.SupportsScheduledSending)
            throw new Error(`Provider ${params.ProviderName} does not support scheduled sending`);

        const providerMessageType = provider.MessageTypes.find(mt => mt.Name.trim().toLowerCase() === params.ProviderMessageTypeName.trim().toLowerCase());
        if (!providerMessageType)
            throw new Error(`Provider ${params.ProviderName} does not have message type ${params.ProviderMessageTypeName}`);
        const entityMessageType = this.GetEntityCommunicationMessageTypes(params.EntityID).find(m => UUIDsEqual(m.BaseMessageTypeID, providerMessageType.CommunicationBaseMessageTypeID));
        if (!entityMessageType)
            throw new Error(`Entity ${params.EntityID} does not support message type ${providerMessageType.CommunicationBaseMessageType}`);
        return entityMessageType;
    }

    /**
     * Runs the caller's view of recipient records as `contextUser`, asking for every field of the
     * entity. The provider narrows that list to the fields the user may read; the rows are stripped
     * again here so a denied field can never reach a message.
     */
    protected async RunRecipientView(entityInfo: EntityInfo, runViewParams: RunViewParams, contextUser: UserInfo, provider?: RequestProvider): Promise<EntityCommunicationRecord[]> {
        const rvParams: RunViewParams = {
            ...runViewParams,
            EntityName: entityInfo.Name,
            Fields: entityInfo.Fields.map(f => f.Name),
            ResultType: 'simple'
        };
        const viewLabel = runViewParams.ViewName ?? runViewParams.ViewID ?? entityInfo.Name;
        const result = await this.RunViewFor(provider).RunView<EntityCommunicationRecord>(rvParams, contextUser).catch((e: unknown) => {
            if (e instanceof Error && e.name === FieldSecurityError.ErrorName) throw e;
            LogError(`Failed to run view ${viewLabel}: ${e instanceof Error ? e.message : String(e)}`);
            return null;
        });
        if (!result || !result.Success) {
            // The provider's message stays in the server log: this result goes back to the caller.
            if (result && IsClientSafeRefusal(result)) throw new Error(result.ErrorMessage);
            if (result) LogError(`Failed to run view ${viewLabel}: ${result.ErrorMessage}`);
            throw new Error(`Failed to run view ${viewLabel}. Details are in the server log.`);
        }
        return this.StripDeniedReadFields(entityInfo, result.Results, contextUser);
    }

    /**
     * Returns copies of `rows` without any field `contextUser` may not read on `entityInfo` (a
     * hidden declared column included), so a template that references a denied
     * field renders it empty.
     */
    protected StripDeniedReadFields(entityInfo: EntityInfo, rows: EntityCommunicationRecord[], contextUser: UserInfo): EntityCommunicationRecord[] {
        if (!entityInfo.EffectiveReadFieldSecurityApplies)
            return rows;
        const denied = entityInfo.GetEffectiveDeniedReadFields(contextUser);
        if (denied.size === 0)
            return rows;
        return rows.map(row => Object.fromEntries(Object.entries(row).filter(([key]) => !denied.has(key.trim().toLowerCase()))));
    }

    /**
     * Builds one recipient per record, with the template context data each needs. `contextUser` is
     * the acting user; related-entity data is read as that user. A record whose address field the
     * acting user cannot read is returned as a skipped recipient, with no address and no context data.
     */
    protected async PopulateRecipientContextData(entityInfo: EntityInfo, entityMessageType: MJEntityCommunicationMessageTypeEntityExtended, message: Message, records: any[], contextUser?: UserInfo, provider?: RequestProvider): Promise<EntityCommunicationRecipient[]> {
        // we have now validated we are good on the message type requested...
        // next up we will figure out which field to use for the entity, starting at the entity level and then going to the record level, IF the entity has
        // a PreferredCommunicationField we will flag that here as recordLevelPref = true
        const recordLevelPref = entityInfo.PreferredCommunicationField?.length > 0;
        // get the highest priority field within the entityMessageType.communicationFields property
        const entityLevelPrefField = entityMessageType.CommunicationFields.sort((a, b) => a.Priority - b.Priority)[0];
        const hasTemplates = message.BodyTemplate || message.HTMLBodyTemplate || message.SubjectTemplate;
        if (hasTemplates) {
            this.ValidateTemplateContextParamAlignment(message);
        }
        const relatedData = await this.GetRelatedData(message, records, entityInfo.FirstPrimaryKey.Name, entityInfo.FirstPrimaryKey.NeedsQuotes, contextUser, provider); // first-pk-ok: the recipient key is the FK target of each Entity-param's LinkedParameterField; FK targets are single-column by design
        // assume that the template(s) if there are multiple, ALL use the same parameters for their contexts, that is validated above
        const templates: MJTemplateEntityExtended[] = [];
        if (message.BodyTemplate) {
            templates.push(message.BodyTemplate);
        }
        if (message.HTMLBodyTemplate) {
            templates.push(message.HTMLBodyTemplate);
        }
        if (message.SubjectTemplate) {
            templates.push(message.SubjectTemplate);
        }
        const params = [];
        templates.forEach(t => {
            t.Params.forEach(p => {
                if (!params.includes(p)) {
                    params.push(p);
                }
            });
        });

        const deniedRead = contextUser && entityInfo.EffectiveReadFieldSecurityApplies ? entityInfo.GetEffectiveDeniedReadFields(contextUser) : new Set<string>();
        const recipients: EntityCommunicationRecipient[] = [];
        for (const r of records) {
            // the address field is the record level preferred field if the entity has one, otherwise the entity level preferred field
            const addressField = !recordLevelPref ? entityLevelPrefField.FieldName : r[entityInfo.PreferredCommunicationField];
            if (!this.IsAddressFieldReadable(entityInfo, addressField, deniedRead, recordLevelPref)) {
                recipients.push({ Recipient: { To: undefined, ContextData: {} }, SkipReason: RECIPIENT_ADDRESS_UNREADABLE_MESSAGE });
                continue;
            }
            // we have mapped the address based on preferences, next up, we need to populate the context data, if there are any templates
            // if there are no templates, we skip this step to save time
            const pkey = r[entityInfo.FirstPrimaryKey.Name]; // first-pk-ok: compared against LinkedParameterField, an FK back to the recipient entity — single-column by design
            const retVal: MessageRecipient = {
                To: r[addressField],
                ContextData: {}
            }
            if (hasTemplates) {
                retVal.ContextData = await this.PopulateSingleRecipientContextData(r, relatedData, pkey, params);                
            }
            recipients.push({ Recipient: retVal });
        }

        return recipients;
    }

    /**
     * Whether the acting user may read the field holding a recipient's address. With a record level
     * preference, the field naming the address field must be readable too: when it is denied the
     * record does not say which field holds the address.
     */
    protected IsAddressFieldReadable(entityInfo: EntityInfo, addressField: string | undefined, deniedRead: Set<string>, recordLevelPref: boolean): boolean {
        if (recordLevelPref && deniedRead.has(entityInfo.PreferredCommunicationField.trim().toLowerCase()))
            return false;
        if (!addressField)
            return true; // no address configured: the provider reports it, as before
        return !deniedRead.has(String(addressField).trim().toLowerCase());
    }

    protected async PopulateSingleRecipientContextData(record: any, relatedData: {paramName: string, data: any[]}[], pkey: any, params: MJTemplateParamEntity[]): Promise<{[key: string]: any}> {
        // now, go through each template, and populate the context data for that param, but only do if we've not already processed that parameter since templates across Body/BodyHTML/Subject can share parameters
        const contextData = {};
        for (const p of params) {
            if (!contextData[p.Name]) {
                // we have not processed this parameter yet, so we will do so now.
                // Params have various types, so we will switch on that here
                switch (p.Type) {
                    case "Record":
                        // this one is simple, we create a property by the provided name, and set the value to the record we are currently processing
                        contextData[p.Name] = record;
                        break;
                    case "Entity":
                        // here we need to grab the related data from another entity and filter it down for the record we are current processing so it only shows the related data
                        // the metadata in the param tells us what we need to know
                        const d = relatedData.find(rd => rd.paramName === p.Name);
                        // now filter down the data in d to just this record
                        const relatedDataForRecord = d.data.filter(rdfr => rdfr[p.LinkedParameterField] === pkey);
                        // and set the value of the context data to the filtered data
                        contextData[p.Name] = relatedDataForRecord;
                        break;
                    case "Array":
                    case "Scalar":
                    case "Object":
                        // do nothing here, we don't directly support these param types from messaging. These param types are used
                        // when programs directly invoke the templating engine, but are not used by the Communication Engine
                        break;
                }
            }
        }
        return contextData;
    }

    /**
     * Returns an array of objects that have the distinct param names across all templates in use, and the complete data for
     * those relationships for all of the recipient records provided to the method.
     * Each related entity is read as `contextUser`, and its rows are stripped of fields that user may
     * not read.
     * @param message 
     * @param records 
     * @param contextUser the acting user; required, the read never falls back to the engine's own user
     */
    protected async GetRelatedData(message: Message, recipients: any[], recipientPrimaryKeyFieldName: string, recipientPrimaryKeyNeedsQuotes: boolean, contextUser?: UserInfo, provider?: RequestProvider): Promise<{paramName: string, data: any[]}[]> {
        if (!contextUser)
            throw new Error('GetRelatedData requires the acting user');
        // First, get a distinct list of params of type Entity
        const templates: MJTemplateEntityExtended[] = [];
        if (message.BodyTemplate) {
            templates.push(message.BodyTemplate);
        }
        if (message.HTMLBodyTemplate) {
            templates.push(message.HTMLBodyTemplate);
        }
        if (message.SubjectTemplate) {
            templates.push(message.SubjectTemplate);
        }
        const entityParams: MJTemplateParamEntity[] = [];
        templates.forEach(t => {
            t.Params.forEach(p => {
                if (p.Type === "Entity" && !entityParams.includes(p)) {
                    entityParams.push(p);
                }
            });
        });

        const data: {paramName: string, data: any[]}[] = [];
        // now we have a distinct list of params that are of type Entity, we need to get the related data for each of these params
        for (const p of entityParams) {
            // we need to get the related data for this param, and filter it down to just the records we are currently processing
            // the metadata in the param tells us what we need to know
            const relatedEntity = p.Entity;
            const relatedField = p.LinkedParameterField;
            // construct a filter for the related field so that we constrain the results to just the set of records linked to our recipients
            const quotes = recipientPrimaryKeyNeedsQuotes ? "'" : "";
            const filter = `${relatedField} in (${recipients.map(r => `${quotes}${r[recipientPrimaryKeyFieldName]}${quotes}`).join(',')})`;
            const finalFilter = p.ExtraFilter ? `(${filter}) AND (${p.ExtraFilter})` : filter;
            const params: RunViewParams = {
                EntityName: relatedEntity,
                ExtraFilter: finalFilter,
                ResultType: 'simple'
            }
            const result = await this.RunViewFor(provider).RunView<EntityCommunicationRecord>(params, contextUser);
            if (result && result.Success) {
                const relatedEntityInfo = this.EntityLookupFor(provider).EntityByName(relatedEntity);
                data.push({
                    paramName: p.Name,
                    data: relatedEntityInfo ? this.StripDeniedReadFields(relatedEntityInfo, result.Results, contextUser) : result.Results
                });
            }
        }

        return data;
    }   

    /**
     * This method is resposnible for determining if the template(s) used in the message have aligned parameters, meaning they don't have overlapping parameter names that have 
     * different meanings. It is okay for scenarios where there are > 1 template in use for a message to have different parameter names, but if they have the SAME parameter names
     * they must not have different settings.
     */
    protected ValidateTemplateContextParamAlignment(message: Message): boolean {
        // go through each template, and compare it's parameters to look for OVERLAP on param names with the other templates. If there is overlap
        // make sure the definitions are the same, if they are not, throw an error.
        const templates = []; 
        if (message.BodyTemplate) {
            templates.push(message.BodyTemplate);
        }
        if (message.HTMLBodyTemplate) {
            templates.push(message.HTMLBodyTemplate);
        }
        if (message.SubjectTemplate) {
            templates.push(message.SubjectTemplate);
        }
        // the params are defined in each template they will be in the Params property of the template
        const paramNames = [];
        for (const t of templates) {
            for (const p of t.Params) {
                if (paramNames.includes(p.Name)) {
                    // we have a duplicate parameter name, now we need to check if the definitions are the same
                    const otherParam = paramNames.find(p2 => p2.Name === p.Name);
                    if (otherParam.Type !== p.Type) {
                        throw new Error(`Parameter ${p.Name} has different types in different templates`);
                    }
                }
                else {
                    paramNames.push(p);
                }
            }
        }
        // if we get here, we are good, otherwise we will have thrown an exception
        return true;
    }

    /**
     * Routes `RunEntityCommunication()` through the compliance-gated send pipeline, preserving the
     * `EntityCommunicationResult` shape. The envelope uses the default sender (`IsDefault = 1`),
     * `MessageClass = 'Operational'`, no preference, and the provider named in `params`.
     * Messages without templates go straight to `CommunicationEngine.Send()`; templated messages go
     * through `TemplatedCommunicationService` with `AutoAppendComplianceFooter = true`.
     */
    private async runEntityCommunicationWithCompliancePipeline(
        params: EntityCommunicationParams,
        entityInfo: EntityInfo,
        entityMessageType: MJEntityCommunicationMessageTypeEntityExtended,
        records: EntityCommunicationRecord[],
        contextUser: UserInfo,
        provider?: RequestProvider,
    ): Promise<EntityCommunicationResult> {
        const recordLevelPref = (entityInfo.PreferredCommunicationField?.length ?? 0) > 0;
        const entityLevelPrefField = [...entityMessageType.CommunicationFields].sort((a, b) => a.Priority - b.Priority)[0];
        const deniedRead = entityInfo.EffectiveReadFieldSecurityApplies ? entityInfo.GetEffectiveDeniedReadFields(contextUser) : new Set<string>();
        const pkFieldName = entityInfo.FirstPrimaryKey.Name; // first-pk-ok: recipient key is single-column PK

        const skippedUnreadable: EntityCommunicationResultItem[] = [];
        const readableRecipients: RenderAndSendParams['Recipients'] = [];

        for (const r of records) {
            const addressField = !recordLevelPref
                ? entityLevelPrefField?.FieldName
                : (r[entityInfo.PreferredCommunicationField] as string | undefined);
            if (!this.IsAddressFieldReadable(entityInfo, addressField, deniedRead, recordLevelPref)) {
                skippedUnreadable.push({
                    RecipientData: { To: undefined, ContextData: {} },
                    Message: undefined,
                    Skipped: true,
                    SkipReason: RECIPIENT_ADDRESS_UNREADABLE_MESSAGE,
                });
                continue;
            }
            const hasTemplatesForQueue = Boolean(
                params.Message.SubjectTemplate ||
                params.Message.BodyTemplate ||
                params.Message.HTMLBodyTemplate,
            );
            const rawAddress = addressField ? r[addressField] : undefined;
            readableRecipients.push({
                Principal: {
                    EntityID: params.EntityID,
                    RecordID: String(r[pkFieldName] ?? ''),
                    ...(hasTemplatesForQueue && !params.PreviewOnly ? {} : { RecordData: r }),
                },
                Endpoint: rawAddress ? { Address: String(rawAddress) } : undefined,
                ContextData: params.Message.ContextData,
            });
        }

        if (readableRecipients.length === 0) {
            return {
                Success: false,
                ErrorMessage: `${RECIPIENT_ADDRESS_UNREADABLE_MESSAGE} (${skippedUnreadable.length} recipient${skippedUnreadable.length === 1 ? '' : 's'})`,
                Results: skippedUnreadable,
            };
        }

        const providerEntity = CommunicationEngine.Instance.Providers.find(
            (p) => p.Name.trim().toLowerCase() === params.ProviderName.trim().toLowerCase(),
        );

        const envelope: SendingEnvelope = {
            SenderID: undefined, // CommunicationSendService defaults to IsDefault = 1
            MessageClass: 'Operational',
            ChannelID: entityMessageType.BaseMessageTypeID,
            ProviderID: providerEntity?.ID,
            ScheduledAt: params.Message.SendAt,
            DryRun: params.Message.DryRun,
        };

        const hasTemplates = Boolean(
            params.Message.SubjectTemplate ||
            params.Message.BodyTemplate ||
            params.Message.HTMLBodyTemplate,
        );

        if (!hasTemplates && !params.PreviewOnly) {
            const sendResult = await CommunicationEngine.Instance.Send(
                {
                    Envelope: envelope,
                    Payload: {
                        Subject: params.Message.Subject,
                        Body: params.Message.Body,
                        HTMLBody: params.Message.HTMLBody,
                        Headers: params.Message.Headers,
                    },
                    Recipients: readableRecipients.map((r) => ({
                        Principal: r.Principal,
                        Endpoint: r.Endpoint,
                    })),
                },
                contextUser,
            );
            return this.MapSendResult(params, sendResult, skippedUnreadable);
        }

        const renderParams: RenderAndSendParams = {
            Envelope: envelope,
            EntityID: params.EntityID,
            Recipients: readableRecipients,
            Templates: {
                SubjectTemplateID: params.Message.SubjectTemplate?.ID,
                BodyTemplateID: params.Message.BodyTemplate?.ID,
                HTMLBodyTemplateID: params.Message.HTMLBodyTemplate?.ID,
                SharedContextData: params.Message.ContextData,
            },
            AutoAppendComplianceFooter: true,
            RenderMode: params.PreviewOnly || params.IncludeProcessedMessages ? 'Inline' : 'WorkQueue',
        };

        if (params.PreviewOnly) {
            const preview = await TemplatedCommunicationService.Instance.RenderAndPreview(
                renderParams,
                contextUser,
                provider,
            );
            const previewItems: EntityCommunicationResultItem[] = [
                ...skippedUnreadable,
                ...preview.Blocked.map((b) => ({
                    RecipientData: { To: b.Endpoint?.RawValue, ContextData: {} },
                    Message: undefined,
                    Skipped: true,
                    SkipReason: b.Reason,
                })),
                ...preview.Rendered.filter((r) => r.RenderError === undefined).map((r) => {
                    const msg = new ProcessedMessageServer(params.Message);
                    msg.To = r.Recipient.Endpoint.RawValue;
                    msg.ProcessedSubject = r.Subject ?? params.Message.Subject ?? '';
                    msg.ProcessedBody = r.Body ?? params.Message.Body ?? '';
                    msg.ProcessedHTMLBody = r.HTMLBody ?? params.Message.HTMLBody ?? '';
                    return {
                        RecipientData: { To: r.Recipient.Endpoint.RawValue, ContextData: r.Recipient.ContextData ?? {} },
                        Message: msg,
                    };
                }),
            ];
            // Mirror direct-send semantics: a recipient whose message could not be built keeps its result item and its
            // error, and fails the run; recipients that were skipped do not.
            const renderFailures = preview.Rendered.filter((r) => r.RenderError !== undefined);
            for (const r of renderFailures) {
                previewItems.push({
                    RecipientData: { To: r.Recipient.Endpoint.RawValue, ContextData: r.Recipient.ContextData ?? {} },
                    Message: undefined,
                });
            }
            const previewErrors = [
                ...renderFailures.map((r) => `${r.Recipient.Endpoint.RawValue}: ${r.RenderError}`),
                ...previewItems.filter((i) => i.Skipped).map((i) => i.SkipReason),
            ];
            return {
                Success: renderFailures.length === 0 && preview.Rendered.length > renderFailures.length,
                ErrorMessage: previewErrors.join('; '),
                Results: previewItems,
            };
        }

        const sendResult = await TemplatedCommunicationService.Instance.RenderAndSend(
            renderParams,
            contextUser,
            provider,
        );

        return this.MapSendResult(params, sendResult, skippedUnreadable);
    }

    /**
     * Maps a `CommunicationSendResult` onto `EntityCommunicationResult` with direct-send failure semantics:
     * `Blocked` and `Deferred` recipients are skipped; a `Failed` recipient keeps its result item,
     * adds its error to `ErrorMessage` and makes the whole result unsuccessful, as a failed send
     * does in `SendToRecipients`.
     */
    protected MapSendResult(
        params: EntityCommunicationParams,
        sendResult: CommunicationSendResult,
        skippedUnreadable: EntityCommunicationResultItem[],
    ): EntityCommunicationResult {
        const results: EntityCommunicationResultItem[] = [...skippedUnreadable];
        const errors: string[] = [];
        for (const o of sendResult.Outcomes ?? []) {
            const to = o.Endpoint?.RawValue;
            if (o.Status === 'Blocked' || o.Status === 'Deferred') {
                results.push({ RecipientData: { To: to, ContextData: {} }, Message: undefined, Skipped: true, SkipReason: o.Reason ?? o.Status });
                continue;
            }
            // 'Sent' and 'DryRun' are successes (a direct dry run also reports a successful result with
            // its message); 'Failed', including 'OutcomeUnknown', is a failure.
            const msg = new ProcessedMessageServer(params.Message);
            msg.To = to ?? '';
            results.push({ RecipientData: { To: to, ContextData: {} }, Message: msg });
            if (o.Status === 'Failed') {
                errors.push(`${to ?? 'recipient'}: ${[o.Reason, o.Detail].filter(Boolean).join(' - ') || 'Failed'}`);
            }
        }
        if (sendResult.ErrorMessage) errors.unshift(sendResult.ErrorMessage);
        const anyFailed = (sendResult.Outcomes ?? []).some((o) => o.Status === 'Failed');
        const skipReasons = results.filter((i) => i.Skipped).map((i) => i.SkipReason ?? '');
        return {
            Success: sendResult.Success && !anyFailed && sendResult.QueuedCount + (sendResult.DryRunCount ?? 0) > 0,
            ErrorMessage: [...errors, ...skipReasons].filter(Boolean).join('; '),
            Results: results,
        };
    }
}

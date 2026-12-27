import { BaseEngine, BaseEnginePropertyConfig, IMetadataProvider, Metadata, UserInfo } from "@memberjunction/core";
import { UUIDsEqual } from "@memberjunction/global";
import {
   MJCommunicationBaseMessageTypeEntity,
   MJCommunicationComplianceRegimeEntity,
   MJCommunicationComplianceRegimeJurisdictionEntity,
   MJCommunicationComplianceRegimeRuleEntity,
   MJCommunicationComplianceRuleTypeEntity,
   MJCommunicationLogEntity,
   MJCommunicationPrincipalEntity,
   MJCommunicationProviderMessageTypeEntity,
   MJCommunicationRunEntity,
   MJCommunicationSenderTypeEntity,
   MJCommunicationSuppressionPolicyEntity,
   MJEntityCommunicationFieldEntity,
   MJEntityCommunicationMessageTypeEntity,
   MJJurisdictionEntity,
   MJJurisdictionMemberEntity,
} from "@memberjunction/core-entities";
import { MJCommunicationProviderEntityExtended, ProcessedMessage } from "./BaseProvider";

/** The body text a Communication Log keeps for a message that carries a secret. */
export const SECRET_BODY_PLACEHOLDER = '[omitted: message contains a secret]';
 

/**
 * Base class for communications. This class can be sub-classed if desired if you would like to modify the logic across ALL actions. To do so, sub-class this class and use the 
 * @RegisterClass decorator from the @memberjunction/global package to register your sub-class with the ClassFactory. This will cause your sub-class to be used instead of this base class when the Metadata object insantiates the ActionEngine.
 */
export class CommunicationEngineBase extends BaseEngine<CommunicationEngineBase> {
   /**
    * Returns the global instance of the class. This is a singleton class, so there is only one instance of it in the application. Do not directly create new instances of it, always use this method to get the instance.
    */
   public static get Instance(): CommunicationEngineBase {
      return super.getInstance<CommunicationEngineBase>();
   }
   
   private _baseMessageTypes: MJCommunicationBaseMessageTypeEntity[] = [];
   private _providers: MJCommunicationProviderEntityExtended[] = [];
   private _providerMessageTypes: MJCommunicationProviderMessageTypeEntity[] = [];
   private _entityCommunicationMessageTypes: MJEntityCommunicationMessageTypeEntity[] = [];
   private _entityCommunicationFields: MJEntityCommunicationFieldEntity[] = [];
   private _principals: MJCommunicationPrincipalEntity[] = [];
   private _senderTypes: MJCommunicationSenderTypeEntity[] = [];
   private _jurisdictions: MJJurisdictionEntity[] = [];
   private _jurisdictionMembers: MJJurisdictionMemberEntity[] = [];
   private _complianceRegimes: MJCommunicationComplianceRegimeEntity[] = [];
   private _complianceRuleTypes: MJCommunicationComplianceRuleTypeEntity[] = [];
   private _complianceRegimeRules: MJCommunicationComplianceRegimeRuleEntity[] = [];
   private _complianceRegimeJurisdictions: MJCommunicationComplianceRegimeJurisdictionEntity[] = [];
   private _suppressionPolicies: MJCommunicationSuppressionPolicyEntity[] = [];

   /**
    * This method is called to configure the engine. It loads the metadata and caches it in the GlobalObjectStore. You must call this method before doing anything else with the engine.
    * If this method was previously run on the instance of the engine, it will return immediately without re-loading the metadata. If you want to force a reload of the metadata, you can pass true for the forceReload parameter.
    * @param forceRefresh If true, the metadata will be loaded from the database even if it was previously loaded.
    * @param contextUser If you are running on the server side you must pass this in, but it is not required in an environment where a user is authenticated directly, e.g. a browser or other client.
    */
   public async Config(forceRefresh: boolean = false, contextUser?: UserInfo, provider?: IMetadataProvider): Promise<void> {
      const config: Partial<BaseEnginePropertyConfig>[] = [
         {
            Type: 'entity',
            EntityName: 'MJ: Communication Base Message Types',
            PropertyName: '_baseMessageTypes',
            CacheLocal: true
         },
         {
            Type: 'entity',
            EntityName: 'MJ: Communication Providers',
            PropertyName: '_providers',
            CacheLocal: true
         },
         {
            Type: 'entity',
            EntityName: 'MJ: Communication Provider Message Types',
            PropertyName: '_providerMessageTypes',
            CacheLocal: true
         },
         {
            Type: 'entity',
            EntityName: 'MJ: Entity Communication Message Types',
            PropertyName: '_entityCommunicationMessageTypes',
            CacheLocal: true
         },
         {
            Type: 'entity',
            EntityName: 'MJ: Entity Communication Fields',
            PropertyName: '_entityCommunicationFields',
            CacheLocal: true
         },
         {
            Type: 'entity',
            EntityName: 'MJ: Communication Principals',
            PropertyName: '_principals',
            CacheLocal: true
         },
         {
            Type: 'entity',
            EntityName: 'MJ: Communication Sender Types',
            PropertyName: '_senderTypes',
            CacheLocal: true
         },
         {
            Type: 'entity',
            EntityName: 'MJ: Jurisdictions',
            PropertyName: '_jurisdictions',
            CacheLocal: true
         },
         {
            Type: 'entity',
            EntityName: 'MJ: Jurisdiction Members',
            PropertyName: '_jurisdictionMembers',
            CacheLocal: true
         },
         {
            Type: 'entity',
            EntityName: 'MJ: Communication Compliance Regimes',
            PropertyName: '_complianceRegimes',
            CacheLocal: true
         },
         {
            Type: 'entity',
            EntityName: 'MJ: Communication Compliance Rule Types',
            PropertyName: '_complianceRuleTypes',
            CacheLocal: true
         },
         {
            Type: 'entity',
            EntityName: 'MJ: Communication Compliance Regime Rules',
            PropertyName: '_complianceRegimeRules',
            CacheLocal: true
         },
         {
            Type: 'entity',
            EntityName: 'MJ: Communication Compliance Regime Jurisdictions',
            PropertyName: '_complianceRegimeJurisdictions',
            CacheLocal: true
         },
         {
            Type: 'entity',
            EntityName: 'MJ: Communication Suppression Policies',
            PropertyName: '_suppressionPolicies',
            CacheLocal: true
         }
      ];

      await this.Load(config, provider, forceRefresh, contextUser);
   }

   protected override async AdditionalLoading(contextUser?: UserInfo) {
      // a little post-processing done within the context of the base classes loading architecture...
      this._providers.forEach((provider) => {
         provider.MessageTypes = this._providerMessageTypes.filter((pmt) => UUIDsEqual(pmt.CommunicationProviderID, provider.ID));
      });
   }

   public get BaseMessageTypes(): MJCommunicationBaseMessageTypeEntity[] {
      return this._baseMessageTypes;
   }
   public get Providers(): MJCommunicationProviderEntityExtended[] {
      return this._providers;
   }
   public get ProviderMessageTypes(): MJCommunicationProviderMessageTypeEntity[] {
      return this._providerMessageTypes;
   }
   /**
    * Cached `MJ: Communication Principals` rows: the entities registered as message recipients and
    * their driver classes.
    */
   public get Principals(): MJCommunicationPrincipalEntity[] {
      return this._principals;
   }
   /** Cached `MJ: Communication Sender Types` rows. */
   public get SenderTypes(): MJCommunicationSenderTypeEntity[] {
      return this._senderTypes;
   }
   /** Cached `MJ: Jurisdictions` rows. */
   public get Jurisdictions(): MJJurisdictionEntity[] {
      return this._jurisdictions;
   }
   /** Cached `MJ: Jurisdiction Members` rows: which jurisdictions belong to which groups. */
   public get JurisdictionMembers(): MJJurisdictionMemberEntity[] {
      return this._jurisdictionMembers;
   }
   /** Cached `MJ: Communication Compliance Regimes` rows, including disabled ones. */
   public get ComplianceRegimes(): MJCommunicationComplianceRegimeEntity[] {
      return this._complianceRegimes;
   }
   /** Cached `MJ: Communication Compliance Rule Types` rows. */
   public get ComplianceRuleTypes(): MJCommunicationComplianceRuleTypeEntity[] {
      return this._complianceRuleTypes;
   }
   /** Cached `MJ: Communication Compliance Regime Rules` rows. */
   public get ComplianceRegimeRules(): MJCommunicationComplianceRegimeRuleEntity[] {
      return this._complianceRegimeRules;
   }
   /**
    * Cached `MJ: Communication Compliance Regime Jurisdictions` rows: which jurisdictions each
    * regime is attached to.
    */
   public get ComplianceRegimeJurisdictions(): MJCommunicationComplianceRegimeJurisdictionEntity[] {
      return this._complianceRegimeJurisdictions;
   }
   /** Cached `MJ: Communication Suppression Policies` rows. */
   public get SuppressionPolicies(): MJCommunicationSuppressionPolicyEntity[] {
      return this._suppressionPolicies;
   }

   /**
    * Returns the communication metadata as a structured object.
    * Maintained for backward compatibility with consumers that access Metadata.EntityCommunicationFields etc.
    */
   public get Metadata() {
      return {
         BaseMessageTypes: this._baseMessageTypes,
         Providers: this._providers,
         ProviderMessageTypes: this._providerMessageTypes,
         EntityCommunicationMessageTypes: this._entityCommunicationMessageTypes,
         EntityCommunicationFields: this._entityCommunicationFields
      };
   }
 

   // NOTE: StartRun / EndRun / StartLog are public so the composed server engine
   // (CommunicationEngine, which COMPOSES this base rather than extending it — see AIEngine pattern)
   // can drive the send-run/log lifecycle via `this.Base.StartRun(...)`. They operate purely on this
   // base's own ProviderToUse / ContextUser state.

   /**
   * Starts a communication run
   * @param contextUser - Optional per-call user context (avoids relying on shared singleton ContextUser)
   */
   public async StartRun(contextUser?: UserInfo): Promise<MJCommunicationRunEntity> {
      const md = this.ProviderToUse;
      const effectiveUser = contextUser ?? this.ContextUser;
      const run = await md.GetEntityObject<MJCommunicationRunEntity>('MJ: Communication Runs', effectiveUser);
      run.Status = 'Pending';
      run.Direction = 'Sending';
      run.StartedAt = new Date();
      run.UserID = effectiveUser?.ID;
      if (await run.Save()) {
         return run;
      }
      else {
         if (run.LatestResult) {
            console.error('Failed to save communication run:', run.LatestResult.CompleteMessage);
            
            if (run.LatestResult.CompleteMessage) {
               console.error('  Original error:', run.LatestResult.CompleteMessage);
            }
         }
         else {
               console.error('Failed to save communication run: No error details available');
         }
         return null; 
      }
   }

   /**
   * Ends a communication run
   * @param run - The communication run entity to finalize
   * @param status - Terminal status for the run (defaults to `'Complete'`)
   * @param errorMessage - Optional error summary recorded when the run failed
   * @returns Whether saving the run succeeded
   */
   public async EndRun(
      run: MJCommunicationRunEntity,
      status: MJCommunicationRunEntity['Status'] = 'Complete',
      errorMessage?: string
   ): Promise<boolean> {
      run.Status = status;
      run.EndedAt = new Date();
      if (errorMessage !== undefined) {
         run.ErrorMessage = errorMessage;
      }
      return await run.Save();
   }

   /**
   * This method creates a new Communication Log record and saves it to the database with a status of pending. It returns the new Communication Log record.
   * @param processedMessage 
   * @param run 
   * @param contextUser - Optional per-call user context (avoids relying on shared singleton ContextUser)
   */
   public async StartLog(processedMessage: ProcessedMessage, run?: MJCommunicationRunEntity, contextUser?: UserInfo): Promise<MJCommunicationLogEntity> {
      const md = this.ProviderToUse;
      const log = await md.GetEntityObject<MJCommunicationLogEntity>('MJ: Communication Logs', contextUser ?? this.ContextUser);
      log.CommunicationRunID = run?.ID;
      log.Status = 'Pending';
      log.CommunicationProviderID = processedMessage.MessageType.CommunicationProviderID;
      log.CommunicationProviderMessageTypeID = processedMessage.MessageType.ID;
      log.MessageDate = new Date();
      log.Direction = 'Sending';
      // The column is what Monitor and Logs filter on; the marker inside MessageContent is not.
      log.IsDryRun = Boolean(processedMessage.DryRun);
      // The address column is what a GDPR erasure finds this log by: a classic send has no
      // endpoint link, and the recipient would otherwise sit only inside MessageContent.
      log.RecipientAddress = processedMessage.To?.trim() || null;
      if (processedMessage.CorrelationData && Object.keys(processedMessage.CorrelationData).length > 0) {
         log.CorrelationData = JSON.stringify(processedMessage.CorrelationData);
      }
      // A message that carries a secret is logged without its body.
      const omitBody = processedMessage.ContainsSecrets === true;
      log.MessageContent = JSON.stringify({
            To: processedMessage.To,
            From: processedMessage.From,
            Subject: processedMessage.ProcessedSubject,
            HTMLBody: omitBody ? SECRET_BODY_PLACEHOLDER : processedMessage.ProcessedHTMLBody,
            TextBody: omitBody ? SECRET_BODY_PLACEHOLDER : processedMessage.ProcessedBody,
            ...(omitBody ? { ContainsSecrets: true } : {}),
            // Dry-run sends are audited like real sends but explicitly marked so the log row can
            // never be mistaken for a real delivery (see Message.DryRun on the base contract).
            ...(processedMessage.DryRun ? { DryRun: true } : {}),
      });
      
      if (await log.Save()) {
         return log;
      }
      else {
         if (log.LatestResult) {
            console.error('Failed to save communication log:', log.LatestResult.CompleteMessage);
            
            if (log.LatestResult.CompleteMessage) {
               console.error('  Original error:', log.LatestResult.CompleteMessage);
            }
         }
         else {
               console.error('Failed to save communication log: No error details available');
         }
         return null; 
      }
   }
}
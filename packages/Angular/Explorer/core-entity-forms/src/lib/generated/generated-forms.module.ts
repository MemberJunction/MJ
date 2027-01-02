/**********************************************************************************
* GENERATED FILE - This file is automatically managed by the MJ CodeGen tool, 
* 
* DO NOT MODIFY THIS FILE - any changes you make will be wiped out the next time the file is
* generated
* 
**********************************************************************************/
import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';

// MemberJunction Imports
import { BaseFormsModule } from '@memberjunction/ng-base-forms';
import { EntityViewerModule } from '@memberjunction/ng-entity-viewer';
import { LinkDirectivesModule } from '@memberjunction/ng-link-directives';

// Import Generated Components
import { MJAIActionFormComponent } from "./Entities/MJAIAction/mjaiaction.form.component";
import { MJAIAgentActionFormComponent } from "./Entities/MJAIAgentAction/mjaiagentaction.form.component";
import { MJAIAgentArtifactTypeFormComponent } from "./Entities/MJAIAgentArtifactType/mjaiagentartifacttype.form.component";
import { MJAIAgentCategoryFormComponent } from "./Entities/MJAIAgentCategory/mjaiagentcategory.form.component";
import { MJAIAgentChannelFormComponent } from "./Entities/MJAIAgentChannel/mjaiagentchannel.form.component";
import { MJAIAgentChannelPolicyRuleFormComponent } from "./Entities/MJAIAgentChannelPolicyRule/mjaiagentchannelpolicyrule.form.component";
import { MJAIAgentChannelRateLedgerFormComponent } from "./Entities/MJAIAgentChannelRateLedger/mjaiagentchannelrateledger.form.component";
import { MJAIAgentClientToolFormComponent } from "./Entities/MJAIAgentClientTool/mjaiagentclienttool.form.component";
import { MJAIAgentCoAgentFormComponent } from "./Entities/MJAIAgentCoAgent/mjaiagentcoagent.form.component";
import { MJAIAgentConfigurationFormComponent } from "./Entities/MJAIAgentConfiguration/mjaiagentconfiguration.form.component";
import { MJAIAgentContextItemFormComponent } from "./Entities/MJAIAgentContextItem/mjaiagentcontextitem.form.component";
import { MJAIAgentCredentialFormComponent } from "./Entities/MJAIAgentCredential/mjaiagentcredential.form.component";
import { MJAIAgentDataSourceFormComponent } from "./Entities/MJAIAgentDataSource/mjaiagentdatasource.form.component";
import { MJAIAgentExampleFormComponent } from "./Entities/MJAIAgentExample/mjaiagentexample.form.component";
import { MJAIAgentFormComponent } from "./Entities/MJAIAgent/mjaiagent.form.component";
import { MJAIAgentHarnessFormComponent } from "./Entities/MJAIAgentHarness/mjaiagentharness.form.component";
import { MJAIAgentLearningCycleFormComponent } from "./Entities/MJAIAgentLearningCycle/mjaiagentlearningcycle.form.component";
import { MJAIAgentLearningCycleProposalFormComponent } from "./Entities/MJAIAgentLearningCycleProposal/mjaiagentlearningcycleproposal.form.component";
import { MJAIAgentLearningCycleProposalSourceFormComponent } from "./Entities/MJAIAgentLearningCycleProposalSource/mjaiagentlearningcycleproposalsource.form.component";
import { MJAIAgentModalityFormComponent } from "./Entities/MJAIAgentModality/mjaiagentmodality.form.component";
import { MJAIAgentModelFormComponent } from "./Entities/MJAIAgentModel/mjaiagentmodel.form.component";
import { MJAIAgentNoteFormComponent } from "./Entities/MJAIAgentNote/mjaiagentnote.form.component";
import { MJAIAgentNoteSourceFormComponent } from "./Entities/MJAIAgentNoteSource/mjaiagentnotesource.form.component";
import { MJAIAgentNoteTypeFormComponent } from "./Entities/MJAIAgentNoteType/mjaiagentnotetype.form.component";
import { MJAIAgentPermissionFormComponent } from "./Entities/MJAIAgentPermission/mjaiagentpermission.form.component";
import { MJAIAgentPersonaFormComponent } from "./Entities/MJAIAgentPersona/mjaiagentpersona.form.component";
import { MJAIAgentPromptFormComponent } from "./Entities/MJAIAgentPrompt/mjaiagentprompt.form.component";
import { MJAIAgentProposalBlindReviewFormComponent } from "./Entities/MJAIAgentProposalBlindReview/mjaiagentproposalblindreview.form.component";
import { MJAIAgentRelationshipFormComponent } from "./Entities/MJAIAgentRelationship/mjaiagentrelationship.form.component";
import { MJAIAgentRequestFormComponent } from "./Entities/MJAIAgentRequest/mjaiagentrequest.form.component";
import { MJAIAgentRequestTypeFormComponent } from "./Entities/MJAIAgentRequestType/mjaiagentrequesttype.form.component";
import { MJAIAgentRhythmTemplateFormComponent } from "./Entities/MJAIAgentRhythmTemplate/mjaiagentrhythmtemplate.form.component";
import { MJAIAgentRubricFormComponent } from "./Entities/MJAIAgentRubric/mjaiagentrubric.form.component";
import { MJAIAgentRunFormComponent } from "./Entities/MJAIAgentRun/mjaiagentrun.form.component";
import { MJAIAgentRunMediaFormComponent } from "./Entities/MJAIAgentRunMedia/mjaiagentrunmedia.form.component";
import { MJAIAgentRunStepFormComponent } from "./Entities/MJAIAgentRunStep/mjaiagentrunstep.form.component";
import { MJAIAgentSearchScopeFormComponent } from "./Entities/MJAIAgentSearchScope/mjaiagentsearchscope.form.component";
import { MJAIAgentSessionBridgeFormComponent } from "./Entities/MJAIAgentSessionBridge/mjaiagentsessionbridge.form.component";
import { MJAIAgentSessionBridgeParticipantFormComponent } from "./Entities/MJAIAgentSessionBridgeParticipant/mjaiagentsessionbridgeparticipant.form.component";
import { MJAIAgentSessionChannelFormComponent } from "./Entities/MJAIAgentSessionChannel/mjaiagentsessionchannel.form.component";
import { MJAIAgentSessionFormComponent } from "./Entities/MJAIAgentSession/mjaiagentsession.form.component";
import { MJAIAgentSessionRecordingShardFormComponent } from "./Entities/MJAIAgentSessionRecordingShard/mjaiagentsessionrecordingshard.form.component";
import { MJAIAgentSkillFormComponent } from "./Entities/MJAIAgentSkill/mjaiagentskill.form.component";
import { MJAIAgentStepFormComponent } from "./Entities/MJAIAgentStep/mjaiagentstep.form.component";
import { MJAIAgentStepPathFormComponent } from "./Entities/MJAIAgentStepPath/mjaiagentsteppath.form.component";
import { MJAIAgentStepTypeFormComponent } from "./Entities/MJAIAgentStepType/mjaiagentsteptype.form.component";
import { MJAIAgentSuggestionFormComponent } from "./Entities/MJAIAgentSuggestion/mjaiagentsuggestion.form.component";
import { MJAIAgentTypeFormComponent } from "./Entities/MJAIAgentType/mjaiagenttype.form.component";
import { MJAIAgentUserPolicyCommunicationChannelFormComponent } from "./Entities/MJAIAgentUserPolicyCommunicationChannel/mjaiagentuserpolicycommunicationchannel.form.component";
import { MJAIAgentUserPolicyFormComponent } from "./Entities/MJAIAgentUserPolicy/mjaiagentuserpolicy.form.component";
import { MJAIAgentUserPolicyProjectFormComponent } from "./Entities/MJAIAgentUserPolicyProject/mjaiagentuserpolicyproject.form.component";
import { MJAIArchitectureFormComponent } from "./Entities/MJAIArchitecture/mjaiarchitecture.form.component";
import { MJAIBridgeAgentIdentityFormComponent } from "./Entities/MJAIBridgeAgentIdentity/mjaibridgeagentidentity.form.component";
import { MJAIBridgeProviderChannelFormComponent } from "./Entities/MJAIBridgeProviderChannel/mjaibridgeproviderchannel.form.component";
import { MJAIBridgeProviderFormComponent } from "./Entities/MJAIBridgeProvider/mjaibridgeprovider.form.component";
import { MJAIClientToolDefinitionFormComponent } from "./Entities/MJAIClientToolDefinition/mjaiclienttooldefinition.form.component";
import { MJAIConfigurationFormComponent } from "./Entities/MJAIConfiguration/mjaiconfiguration.form.component";
import { MJAIConfigurationParamFormComponent } from "./Entities/MJAIConfigurationParam/mjaiconfigurationparam.form.component";
import { MJAICredentialBindingFormComponent } from "./Entities/MJAICredentialBinding/mjaicredentialbinding.form.component";
import { MJAIModalityFormComponent } from "./Entities/MJAIModality/mjaimodality.form.component";
import { MJAIModelActionFormComponent } from "./Entities/MJAIModelAction/mjaimodelaction.form.component";
import { MJAIModelArchitectureFormComponent } from "./Entities/MJAIModelArchitecture/mjaimodelarchitecture.form.component";
import { MJAIModelCostFormComponent } from "./Entities/MJAIModelCost/mjaimodelcost.form.component";
import { MJAIModelFormComponent } from "./Entities/MJAIModel/mjaimodel.form.component";
import { MJAIModelModalityFormComponent } from "./Entities/MJAIModelModality/mjaimodelmodality.form.component";
import { MJAIModelPersonaFormComponent } from "./Entities/MJAIModelPersona/mjaimodelpersona.form.component";
import { MJAIModelPriceTypeFormComponent } from "./Entities/MJAIModelPriceType/mjaimodelpricetype.form.component";
import { MJAIModelPriceUnitTypeFormComponent } from "./Entities/MJAIModelPriceUnitType/mjaimodelpriceunittype.form.component";
import { MJAIModelTypeFormComponent } from "./Entities/MJAIModelType/mjaimodeltype.form.component";
import { MJAIModelVendorFormComponent } from "./Entities/MJAIModelVendor/mjaimodelvendor.form.component";
import { MJAIPersonaFormComponent } from "./Entities/MJAIPersona/mjaipersona.form.component";
import { MJAIPersonaVendorFormComponent } from "./Entities/MJAIPersonaVendor/mjaipersonavendor.form.component";
import { MJAIPrivacyRequirementFormComponent } from "./Entities/MJAIPrivacyRequirement/mjaiprivacyrequirement.form.component";
import { MJAIPromptCategoryFormComponent } from "./Entities/MJAIPromptCategory/mjaipromptcategory.form.component";
import { MJAIPromptFormComponent } from "./Entities/MJAIPrompt/mjaiprompt.form.component";
import { MJAIPromptModelFormComponent } from "./Entities/MJAIPromptModel/mjaipromptmodel.form.component";
import { MJAIPromptRunFormComponent } from "./Entities/MJAIPromptRun/mjaipromptrun.form.component";
import { MJAIPromptRunMediaFormComponent } from "./Entities/MJAIPromptRunMedia/mjaipromptrunmedia.form.component";
import { MJAIPromptTypeFormComponent } from "./Entities/MJAIPromptType/mjaiprompttype.form.component";
import { MJAIRemoteBrowserProviderFormComponent } from "./Entities/MJAIRemoteBrowserProvider/mjairemotebrowserprovider.form.component";
import { MJAIResultCacheFormComponent } from "./Entities/MJAIResultCache/mjairesultcache.form.component";
import { MJAISkillActionFormComponent } from "./Entities/MJAISkillAction/mjaiskillaction.form.component";
import { MJAISkillFormComponent } from "./Entities/MJAISkill/mjaiskill.form.component";
import { MJAISkillPermissionFormComponent } from "./Entities/MJAISkillPermission/mjaiskillpermission.form.component";
import { MJAISkillSearchScopeFormComponent } from "./Entities/MJAISkillSearchScope/mjaiskillsearchscope.form.component";
import { MJAISkillSubAgentFormComponent } from "./Entities/MJAISkillSubAgent/mjaiskillsubagent.form.component";
import { MJAIUsageTypeFormComponent } from "./Entities/MJAIUsageType/mjaiusagetype.form.component";
import { MJAIVendorAgreementCredentialFormComponent } from "./Entities/MJAIVendorAgreementCredential/mjaivendoragreementcredential.form.component";
import { MJAIVendorAgreementFormComponent } from "./Entities/MJAIVendorAgreement/mjaivendoragreement.form.component";
import { MJAIVendorAgreementTermFormComponent } from "./Entities/MJAIVendorAgreementTerm/mjaivendoragreementterm.form.component";
import { MJAIVendorFormComponent } from "./Entities/MJAIVendor/mjaivendor.form.component";
import { MJAIVendorTypeDefinitionFormComponent } from "./Entities/MJAIVendorTypeDefinition/mjaivendortypedefinition.form.component";
import { MJAIVendorTypeFormComponent } from "./Entities/MJAIVendorType/mjaivendortype.form.component";
import { MJAPIApplicationFormComponent } from "./Entities/MJAPIApplication/mjapiapplication.form.component";
import { MJAPIApplicationScopeFormComponent } from "./Entities/MJAPIApplicationScope/mjapiapplicationscope.form.component";
import { MJAPIKeyApplicationFormComponent } from "./Entities/MJAPIKeyApplication/mjapikeyapplication.form.component";
import { MJAPIKeyFormComponent } from "./Entities/MJAPIKey/mjapikey.form.component";
import { MJAPIKeyScopeFormComponent } from "./Entities/MJAPIKeyScope/mjapikeyscope.form.component";
import { MJAPIKeyUsageLogFormComponent } from "./Entities/MJAPIKeyUsageLog/mjapikeyusagelog.form.component";
import { MJAPIScopeFormComponent } from "./Entities/MJAPIScope/mjapiscope.form.component";
import { MJAccessControlRuleFormComponent } from "./Entities/MJAccessControlRule/mjaccesscontrolrule.form.component";
import { MJActionAuthorizationFormComponent } from "./Entities/MJActionAuthorization/mjactionauthorization.form.component";
import { MJActionCategoryFormComponent } from "./Entities/MJActionCategory/mjactioncategory.form.component";
import { MJActionContextFormComponent } from "./Entities/MJActionContext/mjactioncontext.form.component";
import { MJActionContextTypeFormComponent } from "./Entities/MJActionContextType/mjactioncontexttype.form.component";
import { MJActionExecutionLogFormComponent } from "./Entities/MJActionExecutionLog/mjactionexecutionlog.form.component";
import { MJActionFilterFormComponent } from "./Entities/MJActionFilter/mjactionfilter.form.component";
import { MJActionFormComponent } from "./Entities/MJAction/mjaction.form.component";
import { MJActionLibraryFormComponent } from "./Entities/MJActionLibrary/mjactionlibrary.form.component";
import { MJActionParamFormComponent } from "./Entities/MJActionParam/mjactionparam.form.component";
import { MJActionResultCodeFormComponent } from "./Entities/MJActionResultCode/mjactionresultcode.form.component";
import { MJAgentChannelFormComponent } from "./Entities/MJAgentChannel/mjagentchannel.form.component";
import { MJAgentChannelParticipantFormComponent } from "./Entities/MJAgentChannelParticipant/mjagentchannelparticipant.form.component";
import { MJAgentDecisionLogFormComponent } from "./Entities/MJAgentDecisionLog/mjagentdecisionlog.form.component";
import { MJApplicationEntityFormComponent } from "./Entities/MJApplicationEntity/mjapplicationentity.form.component";
import { MJApplicationFormComponent } from "./Entities/MJApplication/mjapplication.form.component";
import { MJApplicationRoleFormComponent } from "./Entities/MJApplicationRole/mjapplicationrole.form.component";
import { MJApplicationSettingFormComponent } from "./Entities/MJApplicationSetting/mjapplicationsetting.form.component";
import { MJArchiveConfigurationEntityFormComponent } from "./Entities/MJArchiveConfigurationEntity/mjarchiveconfigurationentity.form.component";
import { MJArchiveConfigurationFormComponent } from "./Entities/MJArchiveConfiguration/mjarchiveconfiguration.form.component";
import { MJArchiveRunDetailFormComponent } from "./Entities/MJArchiveRunDetail/mjarchiverundetail.form.component";
import { MJArchiveRunFormComponent } from "./Entities/MJArchiveRun/mjarchiverun.form.component";
import { MJArtifactFormComponent } from "./Entities/MJArtifact/mjartifact.form.component";
import { MJArtifactGuestShareLinkFormComponent } from "./Entities/MJArtifactGuestShareLink/mjartifactguestsharelink.form.component";
import { MJArtifactPermissionFormComponent } from "./Entities/MJArtifactPermission/mjartifactpermission.form.component";
import { MJArtifactRenditionFormComponent } from "./Entities/MJArtifactRendition/mjartifactrendition.form.component";
import { MJArtifactTypeFormComponent } from "./Entities/MJArtifactType/mjartifacttype.form.component";
import { MJArtifactUseFormComponent } from "./Entities/MJArtifactUse/mjartifactuse.form.component";
import { MJArtifactVersionAttributeFormComponent } from "./Entities/MJArtifactVersionAttribute/mjartifactversionattribute.form.component";
import { MJArtifactVersionFormComponent } from "./Entities/MJArtifactVersion/mjartifactversion.form.component";
import { MJArtifactWorkingStateFormComponent } from "./Entities/MJArtifactWorkingState/mjartifactworkingstate.form.component";
import { MJAuditLogFormComponent } from "./Entities/MJAuditLog/mjauditlog.form.component";
import { MJAuditLogTypeFormComponent } from "./Entities/MJAuditLogType/mjauditlogtype.form.component";
import { MJAuthenticationProviderFormComponent } from "./Entities/MJAuthenticationProvider/mjauthenticationprovider.form.component";
import { MJAuthorizationFormComponent } from "./Entities/MJAuthorization/mjauthorization.form.component";
import { MJAuthorizationRoleFormComponent } from "./Entities/MJAuthorizationRole/mjauthorizationrole.form.component";
import { MJAvailabilityScheduleFormComponent } from "./Entities/MJAvailabilitySchedule/mjavailabilityschedule.form.component";
import { MJBrandFormComponent } from "./Entities/MJBrand/mjbrand.form.component";
import { MJBrandKitAssetFormComponent } from "./Entities/MJBrandKitAsset/mjbrandkitasset.form.component";
import { MJBrandKitFormComponent } from "./Entities/MJBrandKit/mjbrandkit.form.component";
import { MJBrandKitVersionFormComponent } from "./Entities/MJBrandKitVersion/mjbrandkitversion.form.component";
import { MJCalendarAvailabilityAccountFormComponent } from "./Entities/MJCalendarAvailabilityAccount/mjcalendaravailabilityaccount.form.component";
import { MJCalendarAvailabilityProjectionFormComponent } from "./Entities/MJCalendarAvailabilityProjection/mjcalendaravailabilityprojection.form.component";
import { MJCalendarEventLinkFormComponent } from "./Entities/MJCalendarEventLink/mjcalendareventlink.form.component";
import { MJCalendarSyncStateFormComponent } from "./Entities/MJCalendarSyncState/mjcalendarsyncstate.form.component";
import { MJClusterAnalysisClusterFormComponent } from "./Entities/MJClusterAnalysisCluster/mjclusteranalysiscluster.form.component";
import { MJClusterAnalysisFormComponent } from "./Entities/MJClusterAnalysis/mjclusteranalysis.form.component";
import { MJCollectionArtifactFormComponent } from "./Entities/MJCollectionArtifact/mjcollectionartifact.form.component";
import { MJCollectionFormComponent } from "./Entities/MJCollection/mjcollection.form.component";
import { MJCollectionPermissionFormComponent } from "./Entities/MJCollectionPermission/mjcollectionpermission.form.component";
import { MJCommentFormComponent } from "./Entities/MJComment/mjcomment.form.component";
import { MJCommentTypeFormComponent } from "./Entities/MJCommentType/mjcommenttype.form.component";
import { MJCommunicationActivityFormComponent } from "./Entities/MJCommunicationActivity/mjcommunicationactivity.form.component";
import { MJCommunicationBaseMessageTypeFormComponent } from "./Entities/MJCommunicationBaseMessageType/mjcommunicationbasemessagetype.form.component";
import { MJCommunicationComplianceRegimeFormComponent } from "./Entities/MJCommunicationComplianceRegime/mjcommunicationcomplianceregime.form.component";
import { MJCommunicationComplianceRegimeJurisdictionFormComponent } from "./Entities/MJCommunicationComplianceRegimeJurisdiction/mjcommunicationcomplianceregimejurisdiction.form.component";
import { MJCommunicationComplianceRegimeRuleFormComponent } from "./Entities/MJCommunicationComplianceRegimeRule/mjcommunicationcomplianceregimerule.form.component";
import { MJCommunicationComplianceRuleTypeFormComponent } from "./Entities/MJCommunicationComplianceRuleType/mjcommunicationcomplianceruletype.form.component";
import { MJCommunicationConsentAuditLogFormComponent } from "./Entities/MJCommunicationConsentAuditLog/mjcommunicationconsentauditlog.form.component";
import { MJCommunicationEndpointFormComponent } from "./Entities/MJCommunicationEndpoint/mjcommunicationendpoint.form.component";
import { MJCommunicationEndpointPrincipalFormComponent } from "./Entities/MJCommunicationEndpointPrincipal/mjcommunicationendpointprincipal.form.component";
import { MJCommunicationLogFormComponent } from "./Entities/MJCommunicationLog/mjcommunicationlog.form.component";
import { MJCommunicationPreferenceFormComponent } from "./Entities/MJCommunicationPreference/mjcommunicationpreference.form.component";
import { MJCommunicationPrincipalFormComponent } from "./Entities/MJCommunicationPrincipal/mjcommunicationprincipal.form.component";
import { MJCommunicationPrincipalPreferenceFormComponent } from "./Entities/MJCommunicationPrincipalPreference/mjcommunicationprincipalpreference.form.component";
import { MJCommunicationProviderEventFormComponent } from "./Entities/MJCommunicationProviderEvent/mjcommunicationproviderevent.form.component";
import { MJCommunicationProviderFormComponent } from "./Entities/MJCommunicationProvider/mjcommunicationprovider.form.component";
import { MJCommunicationProviderMessageTypeFormComponent } from "./Entities/MJCommunicationProviderMessageType/mjcommunicationprovidermessagetype.form.component";
import { MJCommunicationRunChunkFormComponent } from "./Entities/MJCommunicationRunChunk/mjcommunicationrunchunk.form.component";
import { MJCommunicationRunFormComponent } from "./Entities/MJCommunicationRun/mjcommunicationrun.form.component";
import { MJCommunicationSenderFormComponent } from "./Entities/MJCommunicationSender/mjcommunicationsender.form.component";
import { MJCommunicationSenderPermissionFormComponent } from "./Entities/MJCommunicationSenderPermission/mjcommunicationsenderpermission.form.component";
import { MJCommunicationSenderTypeFormComponent } from "./Entities/MJCommunicationSenderType/mjcommunicationsendertype.form.component";
import { MJCommunicationSendingDomainFormComponent } from "./Entities/MJCommunicationSendingDomain/mjcommunicationsendingdomain.form.component";
import { MJCommunicationSubscriptionFormComponent } from "./Entities/MJCommunicationSubscription/mjcommunicationsubscription.form.component";
import { MJCommunicationSuppressionFormComponent } from "./Entities/MJCommunicationSuppression/mjcommunicationsuppression.form.component";
import { MJCommunicationSuppressionListFormComponent } from "./Entities/MJCommunicationSuppressionList/mjcommunicationsuppressionlist.form.component";
import { MJCommunicationSuppressionPolicyFormComponent } from "./Entities/MJCommunicationSuppressionPolicy/mjcommunicationsuppressionpolicy.form.component";
import { MJCompanyFormComponent } from "./Entities/MJCompany/mjcompany.form.component";
import { MJCompanyIntegrationEntityMapFormComponent } from "./Entities/MJCompanyIntegrationEntityMap/mjcompanyintegrationentitymap.form.component";
import { MJCompanyIntegrationFieldMapFormComponent } from "./Entities/MJCompanyIntegrationFieldMap/mjcompanyintegrationfieldmap.form.component";
import { MJCompanyIntegrationFormComponent } from "./Entities/MJCompanyIntegration/mjcompanyintegration.form.component";
import { MJCompanyIntegrationObjectFieldFormComponent } from "./Entities/MJCompanyIntegrationObjectField/mjcompanyintegrationobjectfield.form.component";
import { MJCompanyIntegrationObjectFormComponent } from "./Entities/MJCompanyIntegrationObject/mjcompanyintegrationobject.form.component";
import { MJCompanyIntegrationRecordMapFormComponent } from "./Entities/MJCompanyIntegrationRecordMap/mjcompanyintegrationrecordmap.form.component";
import { MJCompanyIntegrationRunAPILogFormComponent } from "./Entities/MJCompanyIntegrationRunAPILog/mjcompanyintegrationrunapilog.form.component";
import { MJCompanyIntegrationRunDetailFormComponent } from "./Entities/MJCompanyIntegrationRunDetail/mjcompanyintegrationrundetail.form.component";
import { MJCompanyIntegrationRunFormComponent } from "./Entities/MJCompanyIntegrationRun/mjcompanyintegrationrun.form.component";
import { MJCompanyIntegrationSyncWatermarkFormComponent } from "./Entities/MJCompanyIntegrationSyncWatermark/mjcompanyintegrationsyncwatermark.form.component";
import { MJComponentDependencyFormComponent } from "./Entities/MJComponentDependency/mjcomponentdependency.form.component";
import { MJComponentFormComponent } from "./Entities/MJComponent/mjcomponent.form.component";
import { MJComponentLibraryFormComponent } from "./Entities/MJComponentLibrary/mjcomponentlibrary.form.component";
import { MJComponentLibraryLinkFormComponent } from "./Entities/MJComponentLibraryLink/mjcomponentlibrarylink.form.component";
import { MJComponentRegistryFormComponent } from "./Entities/MJComponentRegistry/mjcomponentregistry.form.component";
import { MJContentFileTypeFormComponent } from "./Entities/MJContentFileType/mjcontentfiletype.form.component";
import { MJContentItemAttributeFormComponent } from "./Entities/MJContentItemAttribute/mjcontentitemattribute.form.component";
import { MJContentItemChunkFormComponent } from "./Entities/MJContentItemChunk/mjcontentitemchunk.form.component";
import { MJContentItemDuplicateFormComponent } from "./Entities/MJContentItemDuplicate/mjcontentitemduplicate.form.component";
import { MJContentItemFormComponent } from "./Entities/MJContentItem/mjcontentitem.form.component";
import { MJContentItemTagFormComponent } from "./Entities/MJContentItemTag/mjcontentitemtag.form.component";
import { MJContentProcessRunDetailFormComponent } from "./Entities/MJContentProcessRunDetail/mjcontentprocessrundetail.form.component";
import { MJContentProcessRunFormComponent } from "./Entities/MJContentProcessRun/mjcontentprocessrun.form.component";
import { MJContentProcessRunPromptRunFormComponent } from "./Entities/MJContentProcessRunPromptRun/mjcontentprocessrunpromptrun.form.component";
import { MJContentSourceFormComponent } from "./Entities/MJContentSource/mjcontentsource.form.component";
import { MJContentSourceParamFormComponent } from "./Entities/MJContentSourceParam/mjcontentsourceparam.form.component";
import { MJContentSourceTypeFormComponent } from "./Entities/MJContentSourceType/mjcontentsourcetype.form.component";
import { MJContentSourceTypeParamFormComponent } from "./Entities/MJContentSourceTypeParam/mjcontentsourcetypeparam.form.component";
import { MJContentTypeAttributeFormComponent } from "./Entities/MJContentTypeAttribute/mjcontenttypeattribute.form.component";
import { MJContentTypeFormComponent } from "./Entities/MJContentType/mjcontenttype.form.component";
import { MJConversationArtifactFormComponent } from "./Entities/MJConversationArtifact/mjconversationartifact.form.component";
import { MJConversationArtifactPermissionFormComponent } from "./Entities/MJConversationArtifactPermission/mjconversationartifactpermission.form.component";
import { MJConversationArtifactVersionFormComponent } from "./Entities/MJConversationArtifactVersion/mjconversationartifactversion.form.component";
import { MJConversationBranchFormComponent } from "./Entities/MJConversationBranch/mjconversationbranch.form.component";
import { MJConversationCompactionRunFormComponent } from "./Entities/MJConversationCompactionRun/mjconversationcompactionrun.form.component";
import { MJConversationDetailArtifactFormComponent } from "./Entities/MJConversationDetailArtifact/mjconversationdetailartifact.form.component";
import { MJConversationDetailAttachmentFormComponent } from "./Entities/MJConversationDetailAttachment/mjconversationdetailattachment.form.component";
import { MJConversationDetailFormComponent } from "./Entities/MJConversationDetail/mjconversationdetail.form.component";
import { MJConversationDetailRatingFormComponent } from "./Entities/MJConversationDetailRating/mjconversationdetailrating.form.component";
import { MJConversationDetailSourceTypeFormComponent } from "./Entities/MJConversationDetailSourceType/mjconversationdetailsourcetype.form.component";
import { MJConversationFormComponent } from "./Entities/MJConversation/mjconversation.form.component";
import { MJConversationSkillFormComponent } from "./Entities/MJConversationSkill/mjconversationskill.form.component";
import { MJConversationTypeFormComponent } from "./Entities/MJConversationType/mjconversationtype.form.component";
import { MJConversationWidgetInstanceFormComponent } from "./Entities/MJConversationWidgetInstance/mjconversationwidgetinstance.form.component";
import { MJCountryFormComponent } from "./Entities/MJCountry/mjcountry.form.component";
import { MJCredentialCategoryFormComponent } from "./Entities/MJCredentialCategory/mjcredentialcategory.form.component";
import { MJCredentialFormComponent } from "./Entities/MJCredential/mjcredential.form.component";
import { MJCredentialTypeFormComponent } from "./Entities/MJCredentialType/mjcredentialtype.form.component";
import { MJDashboardCategoryFormComponent } from "./Entities/MJDashboardCategory/mjdashboardcategory.form.component";
import { MJDashboardCategoryLinkFormComponent } from "./Entities/MJDashboardCategoryLink/mjdashboardcategorylink.form.component";
import { MJDashboardCategoryPermissionFormComponent } from "./Entities/MJDashboardCategoryPermission/mjdashboardcategorypermission.form.component";
import { MJDashboardFormComponent } from "./Entities/MJDashboard/mjdashboard.form.component";
import { MJDashboardPartTypeFormComponent } from "./Entities/MJDashboardPartType/mjdashboardparttype.form.component";
import { MJDashboardPermissionFormComponent } from "./Entities/MJDashboardPermission/mjdashboardpermission.form.component";
import { MJDashboardUserPreferenceFormComponent } from "./Entities/MJDashboardUserPreference/mjdashboarduserpreference.form.component";
import { MJDashboardUserStateFormComponent } from "./Entities/MJDashboardUserState/mjdashboarduserstate.form.component";
import { MJDataContextFormComponent } from "./Entities/MJDataContext/mjdatacontext.form.component";
import { MJDataContextItemFormComponent } from "./Entities/MJDataContextItem/mjdatacontextitem.form.component";
import { MJDatasetFormComponent } from "./Entities/MJDataset/mjdataset.form.component";
import { MJDatasetItemFormComponent } from "./Entities/MJDatasetItem/mjdatasetitem.form.component";
import { MJDiagnosticBundleFormComponent } from "./Entities/MJDiagnosticBundle/mjdiagnosticbundle.form.component";
import { MJDiagnosticSenderRegistrationFormComponent } from "./Entities/MJDiagnosticSenderRegistration/mjdiagnosticsenderregistration.form.component";
import { MJDiagnosticSessionChunkFormComponent } from "./Entities/MJDiagnosticSessionChunk/mjdiagnosticsessionchunk.form.component";
import { MJDiagnosticSessionFormComponent } from "./Entities/MJDiagnosticSession/mjdiagnosticsession.form.component";
import { MJDocumentSequenceCounterFormComponent } from "./Entities/MJDocumentSequenceCounter/mjdocumentsequencecounter.form.component";
import { MJDuplicateRunDetailFormComponent } from "./Entities/MJDuplicateRunDetail/mjduplicaterundetail.form.component";
import { MJDuplicateRunDetailMatchFormComponent } from "./Entities/MJDuplicateRunDetailMatch/mjduplicaterundetailmatch.form.component";
import { MJDuplicateRunFormComponent } from "./Entities/MJDuplicateRun/mjduplicaterun.form.component";
import { MJEmployeeCompanyIntegrationFormComponent } from "./Entities/MJEmployeeCompanyIntegration/mjemployeecompanyintegration.form.component";
import { MJEmployeeFormComponent } from "./Entities/MJEmployee/mjemployee.form.component";
import { MJEmployeeRoleFormComponent } from "./Entities/MJEmployeeRole/mjemployeerole.form.component";
import { MJEmployeeSkillFormComponent } from "./Entities/MJEmployeeSkill/mjemployeeskill.form.component";
import { MJEncryptionAlgorithmFormComponent } from "./Entities/MJEncryptionAlgorithm/mjencryptionalgorithm.form.component";
import { MJEncryptionKeyFormComponent } from "./Entities/MJEncryptionKey/mjencryptionkey.form.component";
import { MJEncryptionKeySourceFormComponent } from "./Entities/MJEncryptionKeySource/mjencryptionkeysource.form.component";
import { MJEngagementEventFormComponent } from "./Entities/MJEngagementEvent/mjengagementevent.form.component";
import { MJEntityAIActionFormComponent } from "./Entities/MJEntityAIAction/mjentityaiaction.form.component";
import { MJEntityAccessPolicyFormComponent } from "./Entities/MJEntityAccessPolicy/mjentityaccesspolicy.form.component";
import { MJEntityActionFilterFormComponent } from "./Entities/MJEntityActionFilter/mjentityactionfilter.form.component";
import { MJEntityActionFormComponent } from "./Entities/MJEntityAction/mjentityaction.form.component";
import { MJEntityActionInvocationFormComponent } from "./Entities/MJEntityActionInvocation/mjentityactioninvocation.form.component";
import { MJEntityActionInvocationTypeFormComponent } from "./Entities/MJEntityActionInvocationType/mjentityactioninvocationtype.form.component";
import { MJEntityActionParamFormComponent } from "./Entities/MJEntityActionParam/mjentityactionparam.form.component";
import { MJEntityAlternateBaseViewFormComponent } from "./Entities/MJEntityAlternateBaseView/mjentityalternatebaseview.form.component";
import { MJEntityCommunicationFieldFormComponent } from "./Entities/MJEntityCommunicationField/mjentitycommunicationfield.form.component";
import { MJEntityCommunicationMessageTypeFormComponent } from "./Entities/MJEntityCommunicationMessageType/mjentitycommunicationmessagetype.form.component";
import { MJEntityDocumentFormComponent } from "./Entities/MJEntityDocument/mjentitydocument.form.component";
import { MJEntityDocumentRunFormComponent } from "./Entities/MJEntityDocumentRun/mjentitydocumentrun.form.component";
import { MJEntityDocumentSettingFormComponent } from "./Entities/MJEntityDocumentSetting/mjentitydocumentsetting.form.component";
import { MJEntityDocumentTypeFormComponent } from "./Entities/MJEntityDocumentType/mjentitydocumenttype.form.component";
import { MJEntityFieldFormComponent } from "./Entities/MJEntityField/mjentityfield.form.component";
import { MJEntityFieldPermissionFormComponent } from "./Entities/MJEntityFieldPermission/mjentityfieldpermission.form.component";
import { MJEntityFieldValueFormComponent } from "./Entities/MJEntityFieldValue/mjentityfieldvalue.form.component";
import { MJEntityFormComponent } from "./Entities/MJEntity/mjentity.form.component";
import { MJEntityFormContributionFormComponent } from "./Entities/MJEntityFormContribution/mjentityformcontribution.form.component";
import { MJEntityFormOverrideFormComponent } from "./Entities/MJEntityFormOverride/mjentityformoverride.form.component";
import { MJEntityIndexFieldFormComponent } from "./Entities/MJEntityIndexField/mjentityindexfield.form.component";
import { MJEntityIndexFormComponent } from "./Entities/MJEntityIndex/mjentityindex.form.component";
import { MJEntityOrganicKeyFormComponent } from "./Entities/MJEntityOrganicKey/mjentityorganickey.form.component";
import { MJEntityOrganicKeyRelatedEntityFormComponent } from "./Entities/MJEntityOrganicKeyRelatedEntity/mjentityorganickeyrelatedentity.form.component";
import { MJEntityPermissionFormComponent } from "./Entities/MJEntityPermission/mjentitypermission.form.component";
import { MJEntityRecordDocumentFormComponent } from "./Entities/MJEntityRecordDocument/mjentityrecorddocument.form.component";
import { MJEntityRelationshipDisplayComponentFormComponent } from "./Entities/MJEntityRelationshipDisplayComponent/mjentityrelationshipdisplaycomponent.form.component";
import { MJEntityRelationshipFormComponent } from "./Entities/MJEntityRelationship/mjentityrelationship.form.component";
import { MJEntitySettingFormComponent } from "./Entities/MJEntitySetting/mjentitysetting.form.component";
import { MJEntityUniqueKeyFormComponent } from "./Entities/MJEntityUniqueKey/mjentityuniquekey.form.component";
import { MJEnvironmentFormComponent } from "./Entities/MJEnvironment/mjenvironment.form.component";
import { MJErrorLogFormComponent } from "./Entities/MJErrorLog/mjerrorlog.form.component";
import { MJExperimentFormComponent } from "./Entities/MJExperiment/mjexperiment.form.component";
import { MJExperimentSessionFormComponent } from "./Entities/MJExperimentSession/mjexperimentsession.form.component";
import { MJExperimentSessionIterationFormComponent } from "./Entities/MJExperimentSessionIteration/mjexperimentsessioniteration.form.component";
import { MJExplorerNavigationItemFormComponent } from "./Entities/MJExplorerNavigationItem/mjexplorernavigationitem.form.component";
import { MJExternalDataSourceFormComponent } from "./Entities/MJExternalDataSource/mjexternaldatasource.form.component";
import { MJExternalDataSourceTypeFormComponent } from "./Entities/MJExternalDataSourceType/mjexternaldatasourcetype.form.component";
import { MJFeaturePipelineRederivationLeaseFormComponent } from "./Entities/MJFeaturePipelineRederivationLease/mjfeaturepipelinerederivationlease.form.component";
import { MJFeaturePipelineTypeFormComponent } from "./Entities/MJFeaturePipelineType/mjfeaturepipelinetype.form.component";
import { MJFeaturePipelineVersionFormComponent } from "./Entities/MJFeaturePipelineVersion/mjfeaturepipelineversion.form.component";
import { MJFeatureValueCacheFormComponent } from "./Entities/MJFeatureValueCache/mjfeaturevaluecache.form.component";
import { MJFeatureValueFormComponent } from "./Entities/MJFeatureValue/mjfeaturevalue.form.component";
import { MJFieldSuggestionFormComponent } from "./Entities/MJFieldSuggestion/mjfieldsuggestion.form.component";
import { MJFileCategoryFormComponent } from "./Entities/MJFileCategory/mjfilecategory.form.component";
import { MJFileEntityRecordLinkFormComponent } from "./Entities/MJFileEntityRecordLink/mjfileentityrecordlink.form.component";
import { MJFileFormComponent } from "./Entities/MJFile/mjfile.form.component";
import { MJFileStorageAccountFormComponent } from "./Entities/MJFileStorageAccount/mjfilestorageaccount.form.component";
import { MJFileStorageAccountPermissionFormComponent } from "./Entities/MJFileStorageAccountPermission/mjfilestorageaccountpermission.form.component";
import { MJFileStorageProviderFormComponent } from "./Entities/MJFileStorageProvider/mjfilestorageprovider.form.component";
import { MJFormChromeRuleFormComponent } from "./Entities/MJFormChromeRule/mjformchromerule.form.component";
import { MJGeneratedCodeCategoryFormComponent } from "./Entities/MJGeneratedCodeCategory/mjgeneratedcodecategory.form.component";
import { MJGeneratedCodeFormComponent } from "./Entities/MJGeneratedCode/mjgeneratedcode.form.component";
import { MJGraphAuthorityTierFormComponent } from "./Entities/MJGraphAuthorityTier/mjgraphauthoritytier.form.component";
import { MJGraphConceptFormComponent } from "./Entities/MJGraphConcept/mjgraphconcept.form.component";
import { MJGraphConceptTypeFormComponent } from "./Entities/MJGraphConceptType/mjgraphconcepttype.form.component";
import { MJGraphContradictionSweepVerdictFormComponent } from "./Entities/MJGraphContradictionSweepVerdict/mjgraphcontradictionsweepverdict.form.component";
import { MJGraphDecisionClassFormComponent } from "./Entities/MJGraphDecisionClass/mjgraphdecisionclass.form.component";
import { MJGraphEdgeFormComponent } from "./Entities/MJGraphEdge/mjgraphedge.form.component";
import { MJGraphEdgeProviderFormComponent } from "./Entities/MJGraphEdgeProvider/mjgraphedgeprovider.form.component";
import { MJGraphEdgeTypeEndpointFormComponent } from "./Entities/MJGraphEdgeTypeEndpoint/mjgraphedgetypeendpoint.form.component";
import { MJGraphEdgeTypeFormComponent } from "./Entities/MJGraphEdgeType/mjgraphedgetype.form.component";
import { MJGraphExtractionEvaluationItemFormComponent } from "./Entities/MJGraphExtractionEvaluationItem/mjgraphextractionevaluationitem.form.component";
import { MJGraphExtractionEvaluationRunFormComponent } from "./Entities/MJGraphExtractionEvaluationRun/mjgraphextractionevaluationrun.form.component";
import { MJGraphFormComponent } from "./Entities/MJGraph/mjgraph.form.component";
import { MJGraphLinkFormComponent } from "./Entities/MJGraphLink/mjgraphlink.form.component";
import { MJGraphMetricTriggerEventFormComponent } from "./Entities/MJGraphMetricTriggerEvent/mjgraphmetrictriggerevent.form.component";
import { MJGraphMetricTriggerFormComponent } from "./Entities/MJGraphMetricTrigger/mjgraphmetrictrigger.form.component";
import { MJGraphPermissionFormComponent } from "./Entities/MJGraphPermission/mjgraphpermission.form.component";
import { MJGraphScorecardMeasureFormComponent } from "./Entities/MJGraphScorecardMeasure/mjgraphscorecardmeasure.form.component";
import { MJGraphScorecardRunFormComponent } from "./Entities/MJGraphScorecardRun/mjgraphscorecardrun.form.component";
import { MJGraphTypeFormComponent } from "./Entities/MJGraphType/mjgraphtype.form.component";
import { MJIdentityClaimFormComponent } from "./Entities/MJIdentityClaim/mjidentityclaim.form.component";
import { MJIdentityClaimTypeFormComponent } from "./Entities/MJIdentityClaimType/mjidentityclaimtype.form.component";
import { MJInboxAccountFormComponent } from "./Entities/MJInboxAccount/mjinboxaccount.form.component";
import { MJInboxAgentExtensionFormComponent } from "./Entities/MJInboxAgentExtension/mjinboxagentextension.form.component";
import { MJInboxCategoryFormComponent } from "./Entities/MJInboxCategory/mjinboxcategory.form.component";
import { MJInboxChannelTypeFormComponent } from "./Entities/MJInboxChannelType/mjinboxchanneltype.form.component";
import { MJInboxEntityLinkFormComponent } from "./Entities/MJInboxEntityLink/mjinboxentitylink.form.component";
import { MJInboxEntityResolverFormComponent } from "./Entities/MJInboxEntityResolver/mjinboxentityresolver.form.component";
import { MJInboxGovernancePolicyFormComponent } from "./Entities/MJInboxGovernancePolicy/mjinboxgovernancepolicy.form.component";
import { MJInboxMessageFormComponent } from "./Entities/MJInboxMessage/mjinboxmessage.form.component";
import { MJInboxPromotionSinkFormComponent } from "./Entities/MJInboxPromotionSink/mjinboxpromotionsink.form.component";
import { MJInboxRuleFormComponent } from "./Entities/MJInboxRule/mjinboxrule.form.component";
import { MJInboxThreadFormComponent } from "./Entities/MJInboxThread/mjinboxthread.form.component";
import { MJInstanceConfigurationFormComponent } from "./Entities/MJInstanceConfiguration/mjinstanceconfiguration.form.component";
import { MJIntegrationFormComponent } from "./Entities/MJIntegration/mjintegration.form.component";
import { MJIntegrationObjectFieldFormComponent } from "./Entities/MJIntegrationObjectField/mjintegrationobjectfield.form.component";
import { MJIntegrationObjectFormComponent } from "./Entities/MJIntegrationObject/mjintegrationobject.form.component";
import { MJIntegrationSourceTypeFormComponent } from "./Entities/MJIntegrationSourceType/mjintegrationsourcetype.form.component";
import { MJIntegrationURLFormatFormComponent } from "./Entities/MJIntegrationURLFormat/mjintegrationurlformat.form.component";
import { MJInteractionEventFormComponent } from "./Entities/MJInteractionEvent/mjinteractionevent.form.component";
import { MJInteractionFormComponent } from "./Entities/MJInteraction/mjinteraction.form.component";
import { MJInteractionLinkFormComponent } from "./Entities/MJInteractionLink/mjinteractionlink.form.component";
import { MJInteractionOfferFormComponent } from "./Entities/MJInteractionOffer/mjinteractionoffer.form.component";
import { MJJurisdictionFormComponent } from "./Entities/MJJurisdiction/mjjurisdiction.form.component";
import { MJJurisdictionMemberFormComponent } from "./Entities/MJJurisdictionMember/mjjurisdictionmember.form.component";
import { MJKnowledgeHubSavedSearchFormComponent } from "./Entities/MJKnowledgeHubSavedSearch/mjknowledgehubsavedsearch.form.component";
import { MJLibraryFormComponent } from "./Entities/MJLibrary/mjlibrary.form.component";
import { MJLibraryItemFormComponent } from "./Entities/MJLibraryItem/mjlibraryitem.form.component";
import { MJListCategoryFormComponent } from "./Entities/MJListCategory/mjlistcategory.form.component";
import { MJListDetailFormComponent } from "./Entities/MJListDetail/mjlistdetail.form.component";
import { MJListFormComponent } from "./Entities/MJList/mjlist.form.component";
import { MJListInvitationFormComponent } from "./Entities/MJListInvitation/mjlistinvitation.form.component";
import { MJListShareFormComponent } from "./Entities/MJListShare/mjlistshare.form.component";
import { MJLiveKitRoomRegistryFormComponent } from "./Entities/MJLiveKitRoomRegistry/mjlivekitroomregistry.form.component";
import { MJMCPServerConnectionFormComponent } from "./Entities/MJMCPServerConnection/mjmcpserverconnection.form.component";
import { MJMCPServerConnectionPermissionFormComponent } from "./Entities/MJMCPServerConnectionPermission/mjmcpserverconnectionpermission.form.component";
import { MJMCPServerConnectionToolFormComponent } from "./Entities/MJMCPServerConnectionTool/mjmcpserverconnectiontool.form.component";
import { MJMCPServerFormComponent } from "./Entities/MJMCPServer/mjmcpserver.form.component";
import { MJMCPServerToolFormComponent } from "./Entities/MJMCPServerTool/mjmcpservertool.form.component";
import { MJMCPToolExecutionLogFormComponent } from "./Entities/MJMCPToolExecutionLog/mjmcptoolexecutionlog.form.component";
import { MJMCPToolFavoriteFormComponent } from "./Entities/MJMCPToolFavorite/mjmcptoolfavorite.form.component";
import { MJMLAlgorithmFormComponent } from "./Entities/MJMLAlgorithm/mjmlalgorithm.form.component";
import { MJMLAlgorithmUseCaseFormComponent } from "./Entities/MJMLAlgorithmUseCase/mjmlalgorithmusecase.form.component";
import { MJMLAlgorithmUseCaseRankingFormComponent } from "./Entities/MJMLAlgorithmUseCaseRanking/mjmlalgorithmusecaseranking.form.component";
import { MJMLBuildApprovalClaimFormComponent } from "./Entities/MJMLBuildApprovalClaim/mjmlbuildapprovalclaim.form.component";
import { MJMLEvaluationProtocolFormComponent } from "./Entities/MJMLEvaluationProtocol/mjmlevaluationprotocol.form.component";
import { MJMLModelFormComponent } from "./Entities/MJMLModel/mjmlmodel.form.component";
import { MJMLModelPublishRecordFormComponent } from "./Entities/MJMLModelPublishRecord/mjmlmodelpublishrecord.form.component";
import { MJMLModelScoringBindingFormComponent } from "./Entities/MJMLModelScoringBinding/mjmlmodelscoringbinding.form.component";
import { MJMLMonitoringResultFormComponent } from "./Entities/MJMLMonitoringResult/mjmlmonitoringresult.form.component";
import { MJMLOutputBindingFormComponent } from "./Entities/MJMLOutputBinding/mjmloutputbinding.form.component";
import { MJMLPredictionUnitFormComponent } from "./Entities/MJMLPredictionUnit/mjmlpredictionunit.form.component";
import { MJMLScoringRunFormComponent } from "./Entities/MJMLScoringRun/mjmlscoringrun.form.component";
import { MJMLSearchStrategyComparisonFormComponent } from "./Entities/MJMLSearchStrategyComparison/mjmlsearchstrategycomparison.form.component";
import { MJMLTrainingPipelineFormComponent } from "./Entities/MJMLTrainingPipeline/mjmltrainingpipeline.form.component";
import { MJMLTrainingRunFormComponent } from "./Entities/MJMLTrainingRun/mjmltrainingrun.form.component";
import { MJMLTrainingSnapshotFormComponent } from "./Entities/MJMLTrainingSnapshot/mjmltrainingsnapshot.form.component";
import { MJMagicLinkInviteAllowedDomainFormComponent } from "./Entities/MJMagicLinkInviteAllowedDomain/mjmagiclinkinvitealloweddomain.form.component";
import { MJMagicLinkInviteAllowedPathFormComponent } from "./Entities/MJMagicLinkInviteAllowedPath/mjmagiclinkinviteallowedpath.form.component";
import { MJMagicLinkInviteApplicationFormComponent } from "./Entities/MJMagicLinkInviteApplication/mjmagiclinkinviteapplication.form.component";
import { MJMagicLinkInviteFormComponent } from "./Entities/MJMagicLinkInvite/mjmagiclinkinvite.form.component";
import { MJMagicLinkInviteRoleFormComponent } from "./Entities/MJMagicLinkInviteRole/mjmagiclinkinviterole.form.component";
import { MJMagicLinkRedemptionFormComponent } from "./Entities/MJMagicLinkRedemption/mjmagiclinkredemption.form.component";
import { MJMaterializedResultFormComponent } from "./Entities/MJMaterializedResult/mjmaterializedresult.form.component";
import { MJMaterializedResultQueryFormComponent } from "./Entities/MJMaterializedResultQuery/mjmaterializedresultquery.form.component";
import { MJMeetingChatMessageFormComponent } from "./Entities/MJMeetingChatMessage/mjmeetingchatmessage.form.component";
import { MJMeetingFormComponent } from "./Entities/MJMeeting/mjmeeting.form.component";
import { MJMeetingParticipantFormComponent } from "./Entities/MJMeetingParticipant/mjmeetingparticipant.form.component";
import { MJMeetingProviderAccountFormComponent } from "./Entities/MJMeetingProviderAccount/mjmeetingprovideraccount.form.component";
import { MJMeetingProviderFormComponent } from "./Entities/MJMeetingProvider/mjmeetingprovider.form.component";
import { MJMeetingRecordingSegmentFormComponent } from "./Entities/MJMeetingRecordingSegment/mjmeetingrecordingsegment.form.component";
import { MJMeetingWaitingRoomEntryFormComponent } from "./Entities/MJMeetingWaitingRoomEntry/mjmeetingwaitingroomentry.form.component";
import { MJMessagingAppAgentFormComponent } from "./Entities/MJMessagingAppAgent/mjmessagingappagent.form.component";
import { MJMessagingAppFormComponent } from "./Entities/MJMessagingApp/mjmessagingapp.form.component";
import { MJMessagingAppUserConversationFormComponent } from "./Entities/MJMessagingAppUserConversation/mjmessagingappuserconversation.form.component";
import { MJMetadataOverrideFormComponent } from "./Entities/MJMetadataOverride/mjmetadataoverride.form.component";
import { MJNotetakerNoteFormComponent } from "./Entities/MJNotetakerNote/mjnotetakernote.form.component";
import { MJNotetakerRecordingShardFormComponent } from "./Entities/MJNotetakerRecordingShard/mjnotetakerrecordingshard.form.component";
import { MJNotetakerSessionFormComponent } from "./Entities/MJNotetakerSession/mjnotetakersession.form.component";
import { MJNotetakerSessionParticipantFormComponent } from "./Entities/MJNotetakerSessionParticipant/mjnotetakersessionparticipant.form.component";
import { MJNotetakerTemplateFormComponent } from "./Entities/MJNotetakerTemplate/mjnotetakertemplate.form.component";
import { MJNotetakerTypeFormComponent } from "./Entities/MJNotetakerType/mjnotetakertype.form.component";
import { MJNumberPoolFormComponent } from "./Entities/MJNumberPool/mjnumberpool.form.component";
import { MJOAuthAuthServerMetadataCacheFormComponent } from "./Entities/MJOAuthAuthServerMetadataCache/mjoauthauthservermetadatacache.form.component";
import { MJOAuthAuthorizationStateFormComponent } from "./Entities/MJOAuthAuthorizationState/mjoauthauthorizationstate.form.component";
import { MJOAuthClientRegistrationFormComponent } from "./Entities/MJOAuthClientRegistration/mjoauthclientregistration.form.component";
import { MJOAuthTokenFormComponent } from "./Entities/MJOAuthToken/mjoauthtoken.form.component";
import { MJOpenAppDependencyFormComponent } from "./Entities/MJOpenAppDependency/mjopenappdependency.form.component";
import { MJOpenAppFormComponent } from "./Entities/MJOpenApp/mjopenapp.form.component";
import { MJOpenAppInstallHistoryFormComponent } from "./Entities/MJOpenAppInstallHistory/mjopenappinstallhistory.form.component";
import { MJOutputDeliveryTypeFormComponent } from "./Entities/MJOutputDeliveryType/mjoutputdeliverytype.form.component";
import { MJOutputFormatTypeFormComponent } from "./Entities/MJOutputFormatType/mjoutputformattype.form.component";
import { MJPageDomainFormComponent } from "./Entities/MJPageDomain/mjpagedomain.form.component";
import { MJPageFormComponent } from "./Entities/MJPage/mjpage.form.component";
import { MJPageVersionFormComponent } from "./Entities/MJPageVersion/mjpageversion.form.component";
import { MJPageWidgetTypeFormComponent } from "./Entities/MJPageWidgetType/mjpagewidgettype.form.component";
import { MJPermissionDomainFormComponent } from "./Entities/MJPermissionDomain/mjpermissiondomain.form.component";
import { MJPhoneNumberFormComponent } from "./Entities/MJPhoneNumber/mjphonenumber.form.component";
import { MJPrincipalGroupMemberFormComponent } from "./Entities/MJPrincipalGroupMember/mjprincipalgroupmember.form.component";
import { MJProcessRunDetailFormComponent } from "./Entities/MJProcessRunDetail/mjprocessrundetail.form.component";
import { MJProcessRunFormComponent } from "./Entities/MJProcessRun/mjprocessrun.form.component";
import { MJProcessRunItemFormComponent } from "./Entities/MJProcessRunItem/mjprocessrunitem.form.component";
import { MJProcessScheduleStateFormComponent } from "./Entities/MJProcessScheduleState/mjprocessschedulestate.form.component";
import { MJProjectFormComponent } from "./Entities/MJProject/mjproject.form.component";
import { MJProjectLinkTypeFormComponent } from "./Entities/MJProjectLinkType/mjprojectlinktype.form.component";
import { MJProjectRecordLinkFormComponent } from "./Entities/MJProjectRecordLink/mjprojectrecordlink.form.component";
import { MJPublicEndpointFormComponent } from "./Entities/MJPublicEndpoint/mjpublicendpoint.form.component";
import { MJPublicLinkFormComponent } from "./Entities/MJPublicLink/mjpubliclink.form.component";
import { MJQueryCategoryFormComponent } from "./Entities/MJQueryCategory/mjquerycategory.form.component";
import { MJQueryDependencyFormComponent } from "./Entities/MJQueryDependency/mjquerydependency.form.component";
import { MJQueryEntityFormComponent } from "./Entities/MJQueryEntity/mjqueryentity.form.component";
import { MJQueryFieldFormComponent } from "./Entities/MJQueryField/mjqueryfield.form.component";
import { MJQueryFormComponent } from "./Entities/MJQuery/mjquery.form.component";
import { MJQueryParameterFormComponent } from "./Entities/MJQueryParameter/mjqueryparameter.form.component";
import { MJQueryPermissionFormComponent } from "./Entities/MJQueryPermission/mjquerypermission.form.component";
import { MJQuerySQLFormComponent } from "./Entities/MJQuerySQL/mjquerysql.form.component";
import { MJQueueFormComponent } from "./Entities/MJQueue/mjqueue.form.component";
import { MJQueueTaskFormComponent } from "./Entities/MJQueueTask/mjqueuetask.form.component";
import { MJQueueTypeFormComponent } from "./Entities/MJQueueType/mjqueuetype.form.component";
import { MJRSUPendingWorkFormComponent } from "./Entities/MJRSUPendingWork/mjrsupendingwork.form.component";
import { MJRecommendationFormComponent } from "./Entities/MJRecommendation/mjrecommendation.form.component";
import { MJRecommendationItemFormComponent } from "./Entities/MJRecommendationItem/mjrecommendationitem.form.component";
import { MJRecommendationProviderFormComponent } from "./Entities/MJRecommendationProvider/mjrecommendationprovider.form.component";
import { MJRecommendationRunFormComponent } from "./Entities/MJRecommendationRun/mjrecommendationrun.form.component";
import { MJRecordAccessGrantFormComponent } from "./Entities/MJRecordAccessGrant/mjrecordaccessgrant.form.component";
import { MJRecordArtifactFormComponent } from "./Entities/MJRecordArtifact/mjrecordartifact.form.component";
import { MJRecordChangeFormComponent } from "./Entities/MJRecordChange/mjrecordchange.form.component";
import { MJRecordChangeReplayRunFormComponent } from "./Entities/MJRecordChangeReplayRun/mjrecordchangereplayrun.form.component";
import { MJRecordCloneLogFormComponent } from "./Entities/MJRecordCloneLog/mjrecordclonelog.form.component";
import { MJRecordCloneLogItemFormComponent } from "./Entities/MJRecordCloneLogItem/mjrecordclonelogitem.form.component";
import { MJRecordDigestCitationFormComponent } from "./Entities/MJRecordDigestCitation/mjrecorddigestcitation.form.component";
import { MJRecordDigestDocumentFormComponent } from "./Entities/MJRecordDigestDocument/mjrecorddigestdocument.form.component";
import { MJRecordDigestEpochFormComponent } from "./Entities/MJRecordDigestEpoch/mjrecorddigestepoch.form.component";
import { MJRecordDigestFormComponent } from "./Entities/MJRecordDigest/mjrecorddigest.form.component";
import { MJRecordDigestRequestFormComponent } from "./Entities/MJRecordDigestRequest/mjrecorddigestrequest.form.component";
import { MJRecordDigestTypeFormComponent } from "./Entities/MJRecordDigestType/mjrecorddigesttype.form.component";
import { MJRecordDigestTypeSourceFormComponent } from "./Entities/MJRecordDigestTypeSource/mjrecorddigesttypesource.form.component";
import { MJRecordGeoCodeFormComponent } from "./Entities/MJRecordGeoCode/mjrecordgeocode.form.component";
import { MJRecordHierarchyClosureFormComponent } from "./Entities/MJRecordHierarchyClosure/mjrecordhierarchyclosure.form.component";
import { MJRecordLinkFormComponent } from "./Entities/MJRecordLink/mjrecordlink.form.component";
import { MJRecordMergeDeletionLogFormComponent } from "./Entities/MJRecordMergeDeletionLog/mjrecordmergedeletionlog.form.component";
import { MJRecordMergeLogFormComponent } from "./Entities/MJRecordMergeLog/mjrecordmergelog.form.component";
import { MJRecordProcessCategoryFormComponent } from "./Entities/MJRecordProcessCategory/mjrecordprocesscategory.form.component";
import { MJRecordProcessFormComponent } from "./Entities/MJRecordProcess/mjrecordprocess.form.component";
import { MJRecordProcessWatermarkFormComponent } from "./Entities/MJRecordProcessWatermark/mjrecordprocesswatermark.form.component";
import { MJRedactionModeFormComponent } from "./Entities/MJRedactionMode/mjredactionmode.form.component";
import { MJRemoteOperationCategoryFormComponent } from "./Entities/MJRemoteOperationCategory/mjremoteoperationcategory.form.component";
import { MJRemoteOperationFormComponent } from "./Entities/MJRemoteOperation/mjremoteoperation.form.component";
import { MJResourceLinkFormComponent } from "./Entities/MJResourceLink/mjresourcelink.form.component";
import { MJResourcePermissionFormComponent } from "./Entities/MJResourcePermission/mjresourcepermission.form.component";
import { MJResourceTypeFormComponent } from "./Entities/MJResourceType/mjresourcetype.form.component";
import { MJRoleFormComponent } from "./Entities/MJRole/mjrole.form.component";
import { MJRowLevelSecurityFilterFormComponent } from "./Entities/MJRowLevelSecurityFilter/mjrowlevelsecurityfilter.form.component";
import { MJRubricBandFormComponent } from "./Entities/MJRubricBand/mjrubricband.form.component";
import { MJRubricCategoryFormComponent } from "./Entities/MJRubricCategory/mjrubriccategory.form.component";
import { MJRubricCriterionExampleFormComponent } from "./Entities/MJRubricCriterionExample/mjrubriccriterionexample.form.component";
import { MJRubricCriterionFormComponent } from "./Entities/MJRubricCriterion/mjrubriccriterion.form.component";
import { MJRubricCriterionLevelFormComponent } from "./Entities/MJRubricCriterionLevel/mjrubriccriterionlevel.form.component";
import { MJRubricEvaluationFormComponent } from "./Entities/MJRubricEvaluation/mjrubricevaluation.form.component";
import { MJRubricEvaluationScoreFormComponent } from "./Entities/MJRubricEvaluationScore/mjrubricevaluationscore.form.component";
import { MJRubricFormComponent } from "./Entities/MJRubric/mjrubric.form.component";
import { MJRubricScaleFormComponent } from "./Entities/MJRubricScale/mjrubricscale.form.component";
import { MJRubricScaleLevelFormComponent } from "./Entities/MJRubricScaleLevel/mjrubricscalelevel.form.component";
import { MJRubricVersionFormComponent } from "./Entities/MJRubricVersion/mjrubricversion.form.component";
import { MJSQLDialectFormComponent } from "./Entities/MJSQLDialect/mjsqldialect.form.component";
import { MJScheduledJobFormComponent } from "./Entities/MJScheduledJob/mjscheduledjob.form.component";
import { MJScheduledJobRunFormComponent } from "./Entities/MJScheduledJobRun/mjscheduledjobrun.form.component";
import { MJScheduledJobTypeFormComponent } from "./Entities/MJScheduledJobType/mjscheduledjobtype.form.component";
import { MJSchedulingBookingFormComponent } from "./Entities/MJSchedulingBooking/mjschedulingbooking.form.component";
import { MJSchedulingEventTypeFormComponent } from "./Entities/MJSchedulingEventType/mjschedulingeventtype.form.component";
import { MJSchedulingHostPoolFormComponent } from "./Entities/MJSchedulingHostPool/mjschedulinghostpool.form.component";
import { MJSchedulingHostPoolMemberFormComponent } from "./Entities/MJSchedulingHostPoolMember/mjschedulinghostpoolmember.form.component";
import { MJSchemaInfoFormComponent } from "./Entities/MJSchemaInfo/mjschemainfo.form.component";
import { MJScopedNotificationConfigFormComponent } from "./Entities/MJScopedNotificationConfig/mjscopednotificationconfig.form.component";
import { MJScopedNotificationTargetFormComponent } from "./Entities/MJScopedNotificationTarget/mjscopednotificationtarget.form.component";
import { MJScopedPromptConfigFormComponent } from "./Entities/MJScopedPromptConfig/mjscopedpromptconfig.form.component";
import { MJScopedPromptPartFormComponent } from "./Entities/MJScopedPromptPart/mjscopedpromptpart.form.component";
import { MJSearchExecutionLogFormComponent } from "./Entities/MJSearchExecutionLog/mjsearchexecutionlog.form.component";
import { MJSearchProviderFormComponent } from "./Entities/MJSearchProvider/mjsearchprovider.form.component";
import { MJSearchScopeEntityFormComponent } from "./Entities/MJSearchScopeEntity/mjsearchscopeentity.form.component";
import { MJSearchScopeExternalIndexFormComponent } from "./Entities/MJSearchScopeExternalIndex/mjsearchscopeexternalindex.form.component";
import { MJSearchScopeFormComponent } from "./Entities/MJSearchScope/mjsearchscope.form.component";
import { MJSearchScopeGraphFormComponent } from "./Entities/MJSearchScopeGraph/mjsearchscopegraph.form.component";
import { MJSearchScopePermissionFormComponent } from "./Entities/MJSearchScopePermission/mjsearchscopepermission.form.component";
import { MJSearchScopeProviderFormComponent } from "./Entities/MJSearchScopeProvider/mjsearchscopeprovider.form.component";
import { MJSearchScopeStorageAccountFormComponent } from "./Entities/MJSearchScopeStorageAccount/mjsearchscopestorageaccount.form.component";
import { MJSearchScopeTestQueryFormComponent } from "./Entities/MJSearchScopeTestQuery/mjsearchscopetestquery.form.component";
import { MJSignatureAccountFormComponent } from "./Entities/MJSignatureAccount/mjsignatureaccount.form.component";
import { MJSignatureProviderFormComponent } from "./Entities/MJSignatureProvider/mjsignatureprovider.form.component";
import { MJSignatureRequestDocumentFormComponent } from "./Entities/MJSignatureRequestDocument/mjsignaturerequestdocument.form.component";
import { MJSignatureRequestFormComponent } from "./Entities/MJSignatureRequest/mjsignaturerequest.form.component";
import { MJSignatureRequestLogFormComponent } from "./Entities/MJSignatureRequestLog/mjsignaturerequestlog.form.component";
import { MJSignatureRequestRecipientFormComponent } from "./Entities/MJSignatureRequestRecipient/mjsignaturerequestrecipient.form.component";
import { MJSkillFormComponent } from "./Entities/MJSkill/mjskill.form.component";
import { MJSplitTestAssignmentFormComponent } from "./Entities/MJSplitTestAssignment/mjsplittestassignment.form.component";
import { MJSplitTestFormComponent } from "./Entities/MJSplitTest/mjsplittest.form.component";
import { MJSplitTestGoalFormComponent } from "./Entities/MJSplitTestGoal/mjsplittestgoal.form.component";
import { MJSplitTestGroupFormComponent } from "./Entities/MJSplitTestGroup/mjsplittestgroup.form.component";
import { MJSplitTestRunObservationFormComponent } from "./Entities/MJSplitTestRunObservation/mjsplittestrunobservation.form.component";
import { MJSplitTestRunScoreFormComponent } from "./Entities/MJSplitTestRunScore/mjsplittestrunscore.form.component";
import { MJSplitTestSnapshotFormComponent } from "./Entities/MJSplitTestSnapshot/mjsplittestsnapshot.form.component";
import { MJSplitTestVariantFormComponent } from "./Entities/MJSplitTestVariant/mjsplittestvariant.form.component";
import { MJStateProvinceFormComponent } from "./Entities/MJStateProvince/mjstateprovince.form.component";
import { MJTagAuditLogFormComponent } from "./Entities/MJTagAuditLog/mjtagauditlog.form.component";
import { MJTagCoOccurrenceFormComponent } from "./Entities/MJTagCoOccurrence/mjtagcooccurrence.form.component";
import { MJTagFormComponent } from "./Entities/MJTag/mjtag.form.component";
import { MJTagScopeFormComponent } from "./Entities/MJTagScope/mjtagscope.form.component";
import { MJTagSuggestionFormComponent } from "./Entities/MJTagSuggestion/mjtagsuggestion.form.component";
import { MJTagSynonymFormComponent } from "./Entities/MJTagSynonym/mjtagsynonym.form.component";
import { MJTaggedItemFormComponent } from "./Entities/MJTaggedItem/mjtaggeditem.form.component";
import { MJTaskDependencyFormComponent } from "./Entities/MJTaskDependency/mjtaskdependency.form.component";
import { MJTaskFormComponent } from "./Entities/MJTask/mjtask.form.component";
import { MJTaskTypeFormComponent } from "./Entities/MJTaskType/mjtasktype.form.component";
import { MJTelemetryAuditLogFormComponent } from "./Entities/MJTelemetryAuditLog/mjtelemetryauditlog.form.component";
import { MJTelemetryConfigFormComponent } from "./Entities/MJTelemetryConfig/mjtelemetryconfig.form.component";
import { MJTelemetryOutboundQueueFormComponent } from "./Entities/MJTelemetryOutboundQueue/mjtelemetryoutboundqueue.form.component";
import { MJTelemetryWatermarkFormComponent } from "./Entities/MJTelemetryWatermark/mjtelemetrywatermark.form.component";
import { MJTemplateCategoryFormComponent } from "./Entities/MJTemplateCategory/mjtemplatecategory.form.component";
import { MJTemplateContentFormComponent } from "./Entities/MJTemplateContent/mjtemplatecontent.form.component";
import { MJTemplateContentTypeFormComponent } from "./Entities/MJTemplateContentType/mjtemplatecontenttype.form.component";
import { MJTemplateFormComponent } from "./Entities/MJTemplate/mjtemplate.form.component";
import { MJTemplateParamFormComponent } from "./Entities/MJTemplateParam/mjtemplateparam.form.component";
import { MJTestFormComponent } from "./Entities/MJTest/mjtest.form.component";
import { MJTestRubricFormComponent } from "./Entities/MJTestRubric/mjtestrubric.form.component";
import { MJTestRunFeedbackFormComponent } from "./Entities/MJTestRunFeedback/mjtestrunfeedback.form.component";
import { MJTestRunFormComponent } from "./Entities/MJTestRun/mjtestrun.form.component";
import { MJTestRunOutputFormComponent } from "./Entities/MJTestRunOutput/mjtestrunoutput.form.component";
import { MJTestRunOutputTypeFormComponent } from "./Entities/MJTestRunOutputType/mjtestrunoutputtype.form.component";
import { MJTestSuiteFormComponent } from "./Entities/MJTestSuite/mjtestsuite.form.component";
import { MJTestSuiteRunFormComponent } from "./Entities/MJTestSuiteRun/mjtestsuiterun.form.component";
import { MJTestSuiteTestFormComponent } from "./Entities/MJTestSuiteTest/mjtestsuitetest.form.component";
import { MJTestTypeFormComponent } from "./Entities/MJTestType/mjtesttype.form.component";
import { MJThemeFormComponent } from "./Entities/MJTheme/mjtheme.form.component";
import { MJTourFormComponent } from "./Entities/MJTour/mjtour.form.component";
import { MJTourLearningPathFormComponent } from "./Entities/MJTourLearningPath/mjtourlearningpath.form.component";
import { MJTourLearningPathTourLinkFormComponent } from "./Entities/MJTourLearningPathTourLink/mjtourlearningpathtourlink.form.component";
import { MJTourOverrideFormComponent } from "./Entities/MJTourOverride/mjtouroverride.form.component";
import { MJTourPrerequisiteFormComponent } from "./Entities/MJTourPrerequisite/mjtourprerequisite.form.component";
import { MJTourRunFormComponent } from "./Entities/MJTourRun/mjtourrun.form.component";
import { MJTourRunStepFormComponent } from "./Entities/MJTourRunStep/mjtourrunstep.form.component";
import { MJTourStepFormComponent } from "./Entities/MJTourStep/mjtourstep.form.component";
import { MJTourStepPathFormComponent } from "./Entities/MJTourStepPath/mjtoursteppath.form.component";
import { MJTourStepTypeFormComponent } from "./Entities/MJTourStepType/mjtoursteptype.form.component";
import { MJTourSurfaceFormComponent } from "./Entities/MJTourSurface/mjtoursurface.form.component";
import { MJTourSurfaceTourFormComponent } from "./Entities/MJTourSurfaceTour/mjtoursurfacetour.form.component";
import { MJTourTriggerFormComponent } from "./Entities/MJTourTrigger/mjtourtrigger.form.component";
import { MJTourVersionFormComponent } from "./Entities/MJTourVersion/mjtourversion.form.component";
import { MJTranscriptFormComponent } from "./Entities/MJTranscript/mjtranscript.form.component";
import { MJTranscriptSegmentFormComponent } from "./Entities/MJTranscriptSegment/mjtranscriptsegment.form.component";
import { MJTranscriptionRunFormComponent } from "./Entities/MJTranscriptionRun/mjtranscriptionrun.form.component";
import { MJUserApplicationEntityFormComponent } from "./Entities/MJUserApplicationEntity/mjuserapplicationentity.form.component";
import { MJUserApplicationFormComponent } from "./Entities/MJUserApplication/mjuserapplication.form.component";
import { MJUserConnectedAccountBindingFormComponent } from "./Entities/MJUserConnectedAccountBinding/mjuserconnectedaccountbinding.form.component";
import { MJUserConnectedAccountFormComponent } from "./Entities/MJUserConnectedAccount/mjuserconnectedaccount.form.component";
import { MJUserConnectedAccountTokenFormComponent } from "./Entities/MJUserConnectedAccountToken/mjuserconnectedaccounttoken.form.component";
import { MJUserConnectedAccountTypeFormComponent } from "./Entities/MJUserConnectedAccountType/mjuserconnectedaccounttype.form.component";
import { MJUserFavoriteFormComponent } from "./Entities/MJUserFavorite/mjuserfavorite.form.component";
import { MJUserFormComponent } from "./Entities/MJUser/mjuser.form.component";
import { MJUserNotificationFormComponent } from "./Entities/MJUserNotification/mjusernotification.form.component";
import { MJUserNotificationPreferenceFormComponent } from "./Entities/MJUserNotificationPreference/mjusernotificationpreference.form.component";
import { MJUserNotificationTypeFormComponent } from "./Entities/MJUserNotificationType/mjusernotificationtype.form.component";
import { MJUserPushDeviceFormComponent } from "./Entities/MJUserPushDevice/mjuserpushdevice.form.component";
import { MJUserRecordLogFormComponent } from "./Entities/MJUserRecordLog/mjuserrecordlog.form.component";
import { MJUserRoleFormComponent } from "./Entities/MJUserRole/mjuserrole.form.component";
import { MJUserRoutineFormComponent } from "./Entities/MJUserRoutine/mjuserroutine.form.component";
import { MJUserRoutineRecipientFormComponent } from "./Entities/MJUserRoutineRecipient/mjuserroutinerecipient.form.component";
import { MJUserRoutineRunFormComponent } from "./Entities/MJUserRoutineRun/mjuserroutinerun.form.component";
import { MJUserSettingFormComponent } from "./Entities/MJUserSetting/mjusersetting.form.component";
import { MJUserViewCategoryFormComponent } from "./Entities/MJUserViewCategory/mjuserviewcategory.form.component";
import { MJUserViewFormComponent } from "./Entities/MJUserView/mjuserview.form.component";
import { MJUserViewRunDetailFormComponent } from "./Entities/MJUserViewRunDetail/mjuserviewrundetail.form.component";
import { MJUserViewRunFormComponent } from "./Entities/MJUserViewRun/mjuserviewrun.form.component";
import { MJUserWorkSurfacePreferenceFormComponent } from "./Entities/MJUserWorkSurfacePreference/mjuserworksurfacepreference.form.component";
import { MJVectorDatabaseFormComponent } from "./Entities/MJVectorDatabase/mjvectordatabase.form.component";
import { MJVectorIndexFormComponent } from "./Entities/MJVectorIndex/mjvectorindex.form.component";
import { MJVersionInstallationFormComponent } from "./Entities/MJVersionInstallation/mjversioninstallation.form.component";
import { MJVersionLabelFormComponent } from "./Entities/MJVersionLabel/mjversionlabel.form.component";
import { MJVersionLabelItemFormComponent } from "./Entities/MJVersionLabelItem/mjversionlabelitem.form.component";
import { MJVersionLabelRestoreFormComponent } from "./Entities/MJVersionLabelRestore/mjversionlabelrestore.form.component";
import { MJVideoArchetypeFormComponent } from "./Entities/MJVideoArchetype/mjvideoarchetype.form.component";
import { MJViewTypeFormComponent } from "./Entities/MJViewType/mjviewtype.form.component";
import { MJVisitorFormComponent } from "./Entities/MJVisitor/mjvisitor.form.component";
import { MJWebSearchProviderFormComponent } from "./Entities/MJWebSearchProvider/mjwebsearchprovider.form.component";
import { MJWorkActivityFormComponent } from "./Entities/MJWorkActivity/mjworkactivity.form.component";
import { MJWorkQueueDeduplicationFormComponent } from "./Entities/MJWorkQueueDeduplication/mjworkqueuededuplication.form.component";
import { MJWorkQueueDeliveryFormComponent } from "./Entities/MJWorkQueueDelivery/mjworkqueuedelivery.form.component";
import { MJWorkQueueMessageFormComponent } from "./Entities/MJWorkQueueMessage/mjworkqueuemessage.form.component";
import { MJWorkQueueSubscriptionFormComponent } from "./Entities/MJWorkQueueSubscription/mjworkqueuesubscription.form.component";
import { MJWorkQueueTopicFormComponent } from "./Entities/MJWorkQueueTopic/mjworkqueuetopic.form.component";
import { MJWorkQueueTransportFormComponent } from "./Entities/MJWorkQueueTransport/mjworkqueuetransport.form.component";
import { MJWorkSurfaceTypeFormComponent } from "./Entities/MJWorkSurfaceType/mjworksurfacetype.form.component";
import { MJWorkflowEnrollmentFormComponent } from "./Entities/MJWorkflowEnrollment/mjworkflowenrollment.form.component";
import { MJWorkspaceFormComponent } from "./Entities/MJWorkspace/mjworkspace.form.component";
import { MJWorkspaceItemFormComponent } from "./Entities/MJWorkspaceItem/mjworkspaceitem.form.component";
import { MJvwLatestFeatureValuesFormComponent } from "./Entities/MJvwLatestFeatureValues/mjvwlatestfeaturevalues.form.component";
import { JoinGridModule } from "@memberjunction/ng-join-grid"   

@NgModule({
declarations: [
    MJAIAgentRhythmTemplateFormComponent,
    MJAIAgentSessionFormComponent,
    MJAIConfigurationParamFormComponent,
    MJAIPromptModelFormComponent,
    MJActionContextFormComponent,
    MJBrandKitVersionFormComponent,
    MJCommunicationEndpointPrincipalFormComponent,
    MJEncryptionKeySourceFormComponent,
    MJEntityActionFormComponent,
    MJGraphAuthorityTierFormComponent,
    MJQueryDependencyFormComponent,
    MJRecordHierarchyClosureFormComponent,
    MJRubricFormComponent,
    MJRubricScaleFormComponent,
    MJRubricScaleLevelFormComponent,
    MJStateProvinceFormComponent,
    MJTelemetryConfigFormComponent,
    MJViewTypeFormComponent,
    MJWorkQueueSubscriptionFormComponent,
    MJWorkQueueTransportFormComponent
],
imports: [
    CommonModule,
    FormsModule,
    BaseFormsModule,
    EntityViewerModule,
    LinkDirectivesModule
],
exports: [
]
})
export class GeneratedForms_SubModule_0 { }
    


@NgModule({
declarations: [
    MJAIAgentCoAgentFormComponent,
    MJAIVendorAgreementTermFormComponent,
    MJArtifactFormComponent,
    MJCalendarSyncStateFormComponent,
    MJClusterAnalysisClusterFormComponent,
    MJCountryFormComponent,
    MJInboxAgentExtensionFormComponent,
    MJKnowledgeHubSavedSearchFormComponent,
    MJMagicLinkInviteFormComponent,
    MJMaterializedResultFormComponent,
    MJMeetingParticipantFormComponent,
    MJNotetakerSessionParticipantFormComponent,
    MJTourVersionFormComponent,
    MJUserConnectedAccountBindingFormComponent,
    MJVisitorFormComponent
],
imports: [
    CommonModule,
    FormsModule,
    BaseFormsModule,
    EntityViewerModule,
    LinkDirectivesModule
],
exports: [
]
})
export class GeneratedForms_SubModule_1 { }
    


@NgModule({
declarations: [
    MJAIAgentNoteFormComponent,
    MJAIAgentSuggestionFormComponent,
    MJAIAgentTypeFormComponent,
    MJAgentDecisionLogFormComponent,
    MJAuditLogTypeFormComponent,
    MJCommunicationSuppressionListFormComponent,
    MJComponentFormComponent,
    MJContentTypeAttributeFormComponent,
    MJConversationArtifactVersionFormComponent,
    MJConversationCompactionRunFormComponent,
    MJEntityAIActionFormComponent,
    MJEntityFormComponent,
    MJIntegrationSourceTypeFormComponent,
    MJMLEvaluationProtocolFormComponent,
    MJMessagingAppFormComponent,
    MJPageWidgetTypeFormComponent,
    MJScopedPromptPartFormComponent,
    MJSearchScopePermissionFormComponent,
    MJSignatureRequestFormComponent,
    MJTemplateContentTypeFormComponent,
    MJTranscriptSegmentFormComponent
],
imports: [
    CommonModule,
    FormsModule,
    BaseFormsModule,
    EntityViewerModule,
    LinkDirectivesModule
],
exports: [
]
})
export class GeneratedForms_SubModule_2 { }
    


@NgModule({
declarations: [
    MJAIAgentRunFormComponent,
    MJAIAgentRunMediaFormComponent,
    MJAIPromptTypeFormComponent,
    MJAIVendorTypeFormComponent,
    MJCommunicationBaseMessageTypeFormComponent,
    MJContentSourceTypeFormComponent,
    MJEmployeeFormComponent,
    MJEmployeeRoleFormComponent,
    MJGraphEdgeTypeEndpointFormComponent,
    MJInboxThreadFormComponent,
    MJOAuthTokenFormComponent,
    MJQueryCategoryFormComponent,
    MJRecommendationItemFormComponent,
    MJRecordProcessWatermarkFormComponent,
    MJRubricCriterionFormComponent,
    MJSearchScopeFormComponent,
    MJSearchScopeStorageAccountFormComponent,
    MJTelemetryAuditLogFormComponent,
    MJUserNotificationTypeFormComponent,
    MJUserWorkSurfacePreferenceFormComponent
],
imports: [
    CommonModule,
    FormsModule,
    BaseFormsModule,
    EntityViewerModule,
    LinkDirectivesModule
],
exports: [
]
})
export class GeneratedForms_SubModule_3 { }
    


@NgModule({
declarations: [
    MJAIAgentContextItemFormComponent,
    MJAIAgentLearningCycleFormComponent,
    MJAISkillActionFormComponent,
    MJArtifactPermissionFormComponent,
    MJCommentFormComponent,
    MJCommunicationComplianceRegimeJurisdictionFormComponent,
    MJCommunicationEndpointFormComponent,
    MJCommunicationSenderFormComponent,
    MJCredentialTypeFormComponent,
    MJDiagnosticSessionFormComponent,
    MJEngagementEventFormComponent,
    MJEntityRelationshipFormComponent,
    MJExperimentSessionFormComponent,
    MJMCPServerConnectionToolFormComponent,
    MJMLSearchStrategyComparisonFormComponent,
    MJMeetingWaitingRoomEntryFormComponent,
    MJMetadataOverrideFormComponent,
    MJTourLearningPathTourLinkFormComponent
],
imports: [
    CommonModule,
    FormsModule,
    BaseFormsModule,
    EntityViewerModule,
    LinkDirectivesModule
],
exports: [
]
})
export class GeneratedForms_SubModule_4 { }
    


@NgModule({
declarations: [
    MJAIAgentChannelPolicyRuleFormComponent,
    MJAIAgentCredentialFormComponent,
    MJAIAgentDataSourceFormComponent,
    MJAIAgentRunStepFormComponent,
    MJAIBridgeAgentIdentityFormComponent,
    MJAPIApplicationFormComponent,
    MJArchiveRunDetailFormComponent,
    MJCalendarEventLinkFormComponent,
    MJCommunicationPrincipalFormComponent,
    MJComponentLibraryFormComponent,
    MJContentItemAttributeFormComponent,
    MJContentItemFormComponent,
    MJContentItemTagFormComponent,
    MJContentProcessRunDetailFormComponent,
    MJDashboardUserPreferenceFormComponent,
    MJDuplicateRunFormComponent,
    MJEntityDocumentSettingFormComponent,
    MJFileFormComponent,
    MJFileStorageAccountFormComponent,
    MJIdentityClaimTypeFormComponent,
    MJInboxRuleFormComponent,
    MJMCPToolExecutionLogFormComponent,
    MJNotetakerRecordingShardFormComponent,
    MJOpenAppInstallHistoryFormComponent,
    MJRubricBandFormComponent,
    MJUserRoutineRunFormComponent,
    MJVectorDatabaseFormComponent,
    MJWorkspaceItemFormComponent
],
imports: [
    CommonModule,
    FormsModule,
    BaseFormsModule,
    EntityViewerModule,
    LinkDirectivesModule
],
exports: [
]
})
export class GeneratedForms_SubModule_5 { }
    


@NgModule({
declarations: [
    MJAIModelFormComponent,
    MJArchiveRunFormComponent,
    MJCollectionPermissionFormComponent,
    MJCommunicationProviderEventFormComponent,
    MJContentFileTypeFormComponent,
    MJContentProcessRunFormComponent,
    MJDataContextFormComponent,
    MJEntityAlternateBaseViewFormComponent,
    MJJurisdictionMemberFormComponent,
    MJMessagingAppUserConversationFormComponent,
    MJOAuthAuthServerMetadataCacheFormComponent,
    MJResourcePermissionFormComponent,
    MJRubricVersionFormComponent,
    MJTourLearningPathFormComponent
],
imports: [
    CommonModule,
    FormsModule,
    BaseFormsModule,
    EntityViewerModule,
    LinkDirectivesModule
],
exports: [
]
})
export class GeneratedForms_SubModule_6 { }
    


@NgModule({
declarations: [
    MJAIAgentSessionBridgeFormComponent,
    MJAIAgentSkillFormComponent,
    MJArchiveConfigurationFormComponent,
    MJCalendarAvailabilityAccountFormComponent,
    MJCalendarAvailabilityProjectionFormComponent,
    MJCollectionFormComponent,
    MJCommunicationComplianceRegimeFormComponent,
    MJComponentRegistryFormComponent,
    MJDatasetFormComponent,
    MJGeneratedCodeCategoryFormComponent,
    MJInboxCategoryFormComponent,
    MJQueryFieldFormComponent,
    MJRSUPendingWorkFormComponent,
    MJRecordDigestTypeSourceFormComponent,
    MJResourceTypeFormComponent,
    MJSchedulingHostPoolMemberFormComponent,
    MJTourPrerequisiteFormComponent
],
imports: [
    CommonModule,
    FormsModule,
    BaseFormsModule,
    EntityViewerModule,
    LinkDirectivesModule
],
exports: [
]
})
export class GeneratedForms_SubModule_7 { }
    


@NgModule({
declarations: [
    MJAIModelVendorFormComponent,
    MJActionContextTypeFormComponent,
    MJActionLibraryFormComponent,
    MJAuthenticationProviderFormComponent,
    MJCommunicationPreferenceFormComponent,
    MJCredentialCategoryFormComponent,
    MJDashboardPartTypeFormComponent,
    MJEntityFieldFormComponent,
    MJMLOutputBindingFormComponent,
    MJMeetingRecordingSegmentFormComponent,
    MJOAuthClientRegistrationFormComponent,
    MJOutputDeliveryTypeFormComponent,
    MJProjectFormComponent,
    MJUserPushDeviceFormComponent
],
imports: [
    CommonModule,
    FormsModule,
    BaseFormsModule,
    EntityViewerModule,
    LinkDirectivesModule
],
exports: [
]
})
export class GeneratedForms_SubModule_8 { }
    


@NgModule({
declarations: [
    MJApplicationFormComponent,
    MJArtifactRenditionFormComponent,
    MJArtifactTypeFormComponent,
    MJCollectionArtifactFormComponent,
    MJCommunicationSenderPermissionFormComponent,
    MJConversationDetailFormComponent,
    MJEntityActionParamFormComponent,
    MJLiveKitRoomRegistryFormComponent,
    MJMagicLinkInviteRoleFormComponent,
    MJMeetingChatMessageFormComponent,
    MJProcessRunFormComponent,
    MJRecordDigestRequestFormComponent,
    MJRubricCriterionExampleFormComponent,
    MJTestRunFeedbackFormComponent,
    MJUserViewCategoryFormComponent,
    MJVideoArchetypeFormComponent
],
imports: [
    CommonModule,
    FormsModule,
    BaseFormsModule,
    EntityViewerModule,
    LinkDirectivesModule
],
exports: [
]
})
export class GeneratedForms_SubModule_9 { }
    


@NgModule({
declarations: [
    MJAIAgentFormComponent,
    MJAIAgentNoteTypeFormComponent,
    MJAIResultCacheFormComponent,
    MJActionAuthorizationFormComponent,
    MJArchiveConfigurationEntityFormComponent,
    MJAuditLogFormComponent,
    MJBrandKitFormComponent,
    MJCompanyFormComponent,
    MJContentItemChunkFormComponent,
    MJDatasetItemFormComponent,
    MJEntityAccessPolicyFormComponent,
    MJInstanceConfigurationFormComponent,
    MJMeetingProviderAccountFormComponent,
    MJQueryParameterFormComponent,
    MJRecordArtifactFormComponent,
    MJRubricEvaluationScoreFormComponent,
    MJTagCoOccurrenceFormComponent,
    MJTemplateContentFormComponent,
    MJTourRunFormComponent
],
imports: [
    CommonModule,
    FormsModule,
    BaseFormsModule,
    EntityViewerModule,
    LinkDirectivesModule
],
exports: [
]
})
export class GeneratedForms_SubModule_10 { }
    


@NgModule({
declarations: [
    MJAIAgentPermissionFormComponent,
    MJAIPromptCategoryFormComponent,
    MJCommunicationProviderMessageTypeFormComponent,
    MJCompanyIntegrationRunFormComponent,
    MJDashboardUserStateFormComponent,
    MJDataContextItemFormComponent,
    MJDocumentSequenceCounterFormComponent,
    MJExperimentSessionIterationFormComponent,
    MJGraphMetricTriggerFormComponent,
    MJListCategoryFormComponent,
    MJQueryFormComponent,
    MJRecordCloneLogFormComponent,
    MJSplitTestSnapshotFormComponent,
    MJTestRunOutputFormComponent,
    MJTestRunOutputTypeFormComponent,
    MJTourStepFormComponent,
    MJTourStepTypeFormComponent
],
imports: [
    CommonModule,
    FormsModule,
    BaseFormsModule,
    EntityViewerModule,
    LinkDirectivesModule
],
exports: [
]
})
export class GeneratedForms_SubModule_11 { }
    


@NgModule({
declarations: [
    MJAIAgentArtifactTypeFormComponent,
    MJAIAgentHarnessFormComponent,
    MJAIAgentPromptFormComponent,
    MJAIAgentRelationshipFormComponent,
    MJAIBridgeProviderChannelFormComponent,
    MJAIPromptRunFormComponent,
    MJAIUsageTypeFormComponent,
    MJAIVendorTypeDefinitionFormComponent,
    MJAccessControlRuleFormComponent,
    MJAuthorizationRoleFormComponent,
    MJCommentTypeFormComponent,
    MJCommunicationSenderTypeFormComponent,
    MJContentSourceTypeParamFormComponent,
    MJCredentialFormComponent,
    MJGraphScorecardRunFormComponent,
    MJInboxEntityResolverFormComponent,
    MJJurisdictionFormComponent,
    MJMLAlgorithmUseCaseFormComponent,
    MJOAuthAuthorizationStateFormComponent,
    MJProcessRunItemFormComponent,
    MJProjectLinkTypeFormComponent,
    MJScopedNotificationConfigFormComponent,
    MJTagSynonymFormComponent,
    MJUserNotificationPreferenceFormComponent,
    MJVectorIndexFormComponent
],
imports: [
    CommonModule,
    FormsModule,
    BaseFormsModule,
    EntityViewerModule,
    LinkDirectivesModule
],
exports: [
]
})
export class GeneratedForms_SubModule_12 { }
    


@NgModule({
declarations: [
    MJAIAgentNoteSourceFormComponent,
    MJAIModelPriceUnitTypeFormComponent,
    MJApplicationSettingFormComponent,
    MJArtifactVersionAttributeFormComponent,
    MJArtifactVersionFormComponent,
    MJAvailabilityScheduleFormComponent,
    MJCommunicationComplianceRegimeRuleFormComponent,
    MJCommunicationSendingDomainFormComponent,
    MJEncryptionAlgorithmFormComponent,
    MJEntityFieldPermissionFormComponent,
    MJFileStorageProviderFormComponent,
    MJIdentityClaimFormComponent,
    MJInboxGovernancePolicyFormComponent,
    MJIntegrationFormComponent,
    MJInteractionOfferFormComponent,
    MJMagicLinkInviteAllowedDomainFormComponent,
    MJRowLevelSecurityFilterFormComponent,
    MJSignatureRequestRecipientFormComponent,
    MJTelemetryOutboundQueueFormComponent,
    MJTourFormComponent
],
imports: [
    CommonModule,
    FormsModule,
    BaseFormsModule,
    EntityViewerModule,
    LinkDirectivesModule
],
exports: [
]
})
export class GeneratedForms_SubModule_13 { }
    


@NgModule({
declarations: [
    MJAIAgentExampleFormComponent,
    MJAIModelTypeFormComponent,
    MJAPIKeyFormComponent,
    MJConversationDetailAttachmentFormComponent,
    MJConversationDetailRatingFormComponent,
    MJDashboardPermissionFormComponent,
    MJDiagnosticSenderRegistrationFormComponent,
    MJFeatureValueCacheFormComponent,
    MJInboxAccountFormComponent,
    MJInboxEntityLinkFormComponent,
    MJLibraryFormComponent,
    MJMCPServerConnectionFormComponent,
    MJMLScoringRunFormComponent,
    MJNotetakerNoteFormComponent,
    MJPageDomainFormComponent,
    MJQueryEntityFormComponent,
    MJRemoteOperationCategoryFormComponent,
    MJSchemaInfoFormComponent,
    MJSignatureProviderFormComponent,
    MJTaggedItemFormComponent,
    MJTelemetryWatermarkFormComponent,
    MJTourStepPathFormComponent,
    MJUserFormComponent,
    MJWebSearchProviderFormComponent
],
imports: [
    CommonModule,
    FormsModule,
    BaseFormsModule,
    EntityViewerModule,
    LinkDirectivesModule
],
exports: [
]
})
export class GeneratedForms_SubModule_14 { }
    


@NgModule({
declarations: [
    MJAIActionFormComponent,
    MJAIAgentModalityFormComponent,
    MJAIModelArchitectureFormComponent,
    MJAIModelPriceTypeFormComponent,
    MJAIPersonaVendorFormComponent,
    MJAISkillPermissionFormComponent,
    MJAPIScopeFormComponent,
    MJDashboardCategoryLinkFormComponent,
    MJFeaturePipelineTypeFormComponent,
    MJGeneratedCodeFormComponent,
    MJGraphConceptTypeFormComponent,
    MJGraphLinkFormComponent,
    MJGraphMetricTriggerEventFormComponent,
    MJInteractionLinkFormComponent,
    MJMLTrainingRunFormComponent,
    MJUserApplicationEntityFormComponent
],
imports: [
    CommonModule,
    FormsModule,
    BaseFormsModule,
    EntityViewerModule,
    LinkDirectivesModule
],
exports: [
]
})
export class GeneratedForms_SubModule_15 { }
    


@NgModule({
declarations: [
    MJAIAgentSearchScopeFormComponent,
    MJAIAgentStepTypeFormComponent,
    MJAIModelPersonaFormComponent,
    MJAIPrivacyRequirementFormComponent,
    MJAgentChannelParticipantFormComponent,
    MJArtifactUseFormComponent,
    MJCommunicationRunFormComponent,
    MJContentTypeFormComponent,
    MJGraphEdgeTypeFormComponent,
    MJIntegrationObjectFormComponent,
    MJPageVersionFormComponent,
    MJSearchScopeExternalIndexFormComponent,
    MJSearchScopeProviderFormComponent,
    MJSkillFormComponent,
    MJThemeFormComponent,
    MJUserSettingFormComponent,
    MJVersionLabelItemFormComponent
],
imports: [
    CommonModule,
    FormsModule,
    BaseFormsModule,
    EntityViewerModule,
    LinkDirectivesModule
],
exports: [
]
})
export class GeneratedForms_SubModule_16 { }
    


@NgModule({
declarations: [
    MJAIModelCostFormComponent,
    MJAPIApplicationScopeFormComponent,
    MJActionCategoryFormComponent,
    MJActionResultCodeFormComponent,
    MJApplicationRoleFormComponent,
    MJCommunicationRunChunkFormComponent,
    MJCompanyIntegrationEntityMapFormComponent,
    MJCompanyIntegrationRunAPILogFormComponent,
    MJComponentDependencyFormComponent,
    MJEntityDocumentFormComponent,
    MJMLAlgorithmFormComponent,
    MJMLModelFormComponent,
    MJMagicLinkRedemptionFormComponent,
    MJScheduledJobTypeFormComponent,
    MJSchedulingEventTypeFormComponent,
    MJScopedNotificationTargetFormComponent,
    MJSignatureRequestDocumentFormComponent,
    MJTourTriggerFormComponent,
    MJUserViewFormComponent
],
imports: [
    CommonModule,
    FormsModule,
    BaseFormsModule,
    EntityViewerModule,
    LinkDirectivesModule
],
exports: [
]
})
export class GeneratedForms_SubModule_17 { }
    


@NgModule({
declarations: [
    MJAIAgentLearningCycleProposalFormComponent,
    MJAIPromptRunMediaFormComponent,
    MJCompanyIntegrationFormComponent,
    MJConversationTypeFormComponent,
    MJEntityActionInvocationFormComponent,
    MJEntityIndexFieldFormComponent,
    MJInboxMessageFormComponent,
    MJMCPServerFormComponent,
    MJPermissionDomainFormComponent,
    MJRecordChangeReplayRunFormComponent,
    MJUserRoleFormComponent
],
imports: [
    CommonModule,
    FormsModule,
    BaseFormsModule,
    EntityViewerModule,
    LinkDirectivesModule
],
exports: [
]
})
export class GeneratedForms_SubModule_18 { }
    


@NgModule({
declarations: [
    MJAIAgentModelFormComponent,
    MJAIAgentProposalBlindReviewFormComponent,
    MJAICredentialBindingFormComponent,
    MJAIModelModalityFormComponent,
    MJAIPromptFormComponent,
    MJAISkillSubAgentFormComponent,
    MJAIVendorFormComponent,
    MJClusterAnalysisFormComponent,
    MJCompanyIntegrationRecordMapFormComponent,
    MJContentSourceFormComponent,
    MJEncryptionKeyFormComponent,
    MJEntityPermissionFormComponent,
    MJErrorLogFormComponent,
    MJFileEntityRecordLinkFormComponent,
    MJLibraryItemFormComponent,
    MJListFormComponent,
    MJMLBuildApprovalClaimFormComponent,
    MJMeetingProviderFormComponent,
    MJPublicEndpointFormComponent,
    MJTagScopeFormComponent,
    MJUserNotificationFormComponent,
    MJVersionInstallationFormComponent,
    MJVersionLabelRestoreFormComponent,
    MJWorkActivityFormComponent,
    MJWorkQueueDeliveryFormComponent
],
imports: [
    CommonModule,
    FormsModule,
    BaseFormsModule,
    EntityViewerModule,
    LinkDirectivesModule
],
exports: [
]
})
export class GeneratedForms_SubModule_19 { }
    


@NgModule({
declarations: [
    MJAIAgentPersonaFormComponent,
    MJAIAgentUserPolicyCommunicationChannelFormComponent,
    MJAIModalityFormComponent,
    MJAISkillSearchScopeFormComponent,
    MJArtifactGuestShareLinkFormComponent,
    MJBrandFormComponent,
    MJCommunicationActivityFormComponent,
    MJCommunicationSubscriptionFormComponent,
    MJCompanyIntegrationRunDetailFormComponent,
    MJConversationArtifactFormComponent,
    MJEntityIndexFormComponent,
    MJEntityOrganicKeyRelatedEntityFormComponent,
    MJEntitySettingFormComponent,
    MJMagicLinkInviteAllowedPathFormComponent,
    MJRecordDigestTypeFormComponent,
    MJTaskFormComponent,
    MJTestSuiteRunFormComponent,
    MJTranscriptionRunFormComponent,
    MJUserConnectedAccountFormComponent,
    MJWorkQueueDeduplicationFormComponent
],
imports: [
    CommonModule,
    FormsModule,
    BaseFormsModule,
    EntityViewerModule,
    LinkDirectivesModule
],
exports: [
]
})
export class GeneratedForms_SubModule_20 { }
    


@NgModule({
declarations: [
    MJAIAgentClientToolFormComponent,
    MJAIAgentStepPathFormComponent,
    MJAIPersonaFormComponent,
    MJActionExecutionLogFormComponent,
    MJArtifactWorkingStateFormComponent,
    MJCompanyIntegrationSyncWatermarkFormComponent,
    MJComponentLibraryLinkFormComponent,
    MJExternalDataSourceTypeFormComponent,
    MJFeaturePipelineRederivationLeaseFormComponent,
    MJInboxPromotionSinkFormComponent,
    MJMCPToolFavoriteFormComponent,
    MJMLMonitoringResultFormComponent,
    MJMLPredictionUnitFormComponent,
    MJMaterializedResultQueryFormComponent,
    MJOutputFormatTypeFormComponent,
    MJQueueTaskFormComponent,
    MJRecommendationProviderFormComponent,
    MJRecordDigestEpochFormComponent,
    MJRecordProcessCategoryFormComponent,
    MJRedactionModeFormComponent,
    MJRubricCriterionLevelFormComponent,
    MJTemplateCategoryFormComponent,
    MJUserViewRunDetailFormComponent,
    MJVersionLabelFormComponent
],
imports: [
    CommonModule,
    FormsModule,
    BaseFormsModule,
    EntityViewerModule,
    LinkDirectivesModule
],
exports: [
]
})
export class GeneratedForms_SubModule_21 { }
    


@NgModule({
declarations: [
    MJAIAgentConfigurationFormComponent,
    MJAIAgentUserPolicyProjectFormComponent,
    MJAPIKeyApplicationFormComponent,
    MJContentItemDuplicateFormComponent,
    MJConversationDetailSourceTypeFormComponent,
    MJDashboardCategoryPermissionFormComponent,
    MJDiagnosticBundleFormComponent,
    MJDuplicateRunDetailFormComponent,
    MJEmployeeCompanyIntegrationFormComponent,
    MJEntityDocumentRunFormComponent,
    MJGraphPermissionFormComponent,
    MJIntegrationObjectFieldFormComponent,
    MJListInvitationFormComponent,
    MJNumberPoolFormComponent,
    MJPrincipalGroupMemberFormComponent,
    MJQueueFormComponent,
    MJRecordAccessGrantFormComponent,
    MJRecordCloneLogItemFormComponent,
    MJSearchScopeEntityFormComponent,
    MJSignatureRequestLogFormComponent,
    MJUserApplicationFormComponent,
    MJUserViewRunFormComponent,
    MJWorkQueueMessageFormComponent
],
imports: [
    CommonModule,
    FormsModule,
    BaseFormsModule,
    EntityViewerModule,
    LinkDirectivesModule
],
exports: [
]
})
export class GeneratedForms_SubModule_22 { }
    


@NgModule({
declarations: [
    MJAIAgentSessionChannelFormComponent,
    MJAIAgentSessionRecordingShardFormComponent,
    MJAIConfigurationFormComponent,
    MJAPIKeyUsageLogFormComponent,
    MJActionFilterFormComponent,
    MJCompanyIntegrationObjectFieldFormComponent,
    MJConversationSkillFormComponent,
    MJDashboardCategoryFormComponent,
    MJFieldSuggestionFormComponent,
    MJGraphFormComponent,
    MJGraphScorecardMeasureFormComponent,
    MJGraphTypeFormComponent,
    MJInteractionFormComponent,
    MJMLModelPublishRecordFormComponent,
    MJMLModelScoringBindingFormComponent,
    MJRoleFormComponent,
    MJScopedPromptConfigFormComponent,
    MJSearchExecutionLogFormComponent,
    MJSearchScopeTestQueryFormComponent,
    MJTaskDependencyFormComponent,
    MJTestFormComponent,
    MJTestTypeFormComponent,
    MJvwLatestFeatureValuesFormComponent
],
imports: [
    CommonModule,
    FormsModule,
    BaseFormsModule,
    EntityViewerModule,
    LinkDirectivesModule
],
exports: [
]
})
export class GeneratedForms_SubModule_23 { }
    


@NgModule({
declarations: [
    MJAIAgentActionFormComponent,
    MJAIAgentChannelRateLedgerFormComponent,
    MJAIAgentStepFormComponent,
    MJAIArchitectureFormComponent,
    MJAPIKeyScopeFormComponent,
    MJApplicationEntityFormComponent,
    MJAuthorizationFormComponent,
    MJCommunicationComplianceRuleTypeFormComponent,
    MJCommunicationConsentAuditLogFormComponent,
    MJCompanyIntegrationFieldMapFormComponent,
    MJEntityFormOverrideFormComponent,
    MJFileStorageAccountPermissionFormComponent,
    MJGraphEdgeFormComponent,
    MJMCPServerToolFormComponent,
    MJMLAlgorithmUseCaseRankingFormComponent,
    MJMLTrainingPipelineFormComponent,
    MJNotetakerTemplateFormComponent,
    MJProcessScheduleStateFormComponent,
    MJRecordChangeFormComponent,
    MJRecordLinkFormComponent,
    MJSchedulingBookingFormComponent,
    MJSplitTestRunObservationFormComponent,
    MJSplitTestVariantFormComponent,
    MJTestRubricFormComponent,
    MJTestRunFormComponent,
    MJTourRunStepFormComponent,
    MJUserRoutineFormComponent,
    MJWorkflowEnrollmentFormComponent,
    MJWorkspaceFormComponent
],
imports: [
    CommonModule,
    FormsModule,
    BaseFormsModule,
    EntityViewerModule,
    LinkDirectivesModule
],
exports: [
]
})
export class GeneratedForms_SubModule_24 { }
    


@NgModule({
declarations: [
    MJAIAgentChannelFormComponent,
    MJAIAgentRubricFormComponent,
    MJAIAgentUserPolicyFormComponent,
    MJActionFormComponent,
    MJCommunicationLogFormComponent,
    MJConversationArtifactPermissionFormComponent,
    MJEntityDocumentTypeFormComponent,
    MJEntityFieldValueFormComponent,
    MJFormChromeRuleFormComponent,
    MJGraphDecisionClassFormComponent,
    MJOpenAppDependencyFormComponent,
    MJSQLDialectFormComponent,
    MJScheduledJobFormComponent,
    MJSchedulingHostPoolFormComponent,
    MJTranscriptFormComponent
],
imports: [
    CommonModule,
    FormsModule,
    BaseFormsModule,
    EntityViewerModule,
    LinkDirectivesModule
],
exports: [
]
})
export class GeneratedForms_SubModule_25 { }
    


@NgModule({
declarations: [
    MJActionParamFormComponent,
    MJCommunicationPrincipalPreferenceFormComponent,
    MJConversationBranchFormComponent,
    MJConversationFormComponent,
    MJEntityActionInvocationTypeFormComponent,
    MJEntityCommunicationFieldFormComponent,
    MJEntityFormContributionFormComponent,
    MJEntityOrganicKeyFormComponent,
    MJEntityRecordDocumentFormComponent,
    MJEntityUniqueKeyFormComponent,
    MJOpenAppFormComponent,
    MJPageFormComponent,
    MJProcessRunDetailFormComponent,
    MJQueryPermissionFormComponent,
    MJRecordMergeLogFormComponent,
    MJRemoteOperationFormComponent,
    MJRubricEvaluationFormComponent,
    MJTagAuditLogFormComponent,
    MJWorkQueueTopicFormComponent
],
imports: [
    CommonModule,
    FormsModule,
    BaseFormsModule,
    EntityViewerModule,
    LinkDirectivesModule
],
exports: [
]
})
export class GeneratedForms_SubModule_26 { }
    


@NgModule({
declarations: [
    MJAIAgentRequestFormComponent,
    MJAIAgentRequestTypeFormComponent,
    MJAgentChannelFormComponent,
    MJCompanyIntegrationObjectFormComponent,
    MJConversationWidgetInstanceFormComponent,
    MJDuplicateRunDetailMatchFormComponent,
    MJEntityCommunicationMessageTypeFormComponent,
    MJFeaturePipelineVersionFormComponent,
    MJGraphContradictionSweepVerdictFormComponent,
    MJGraphExtractionEvaluationRunFormComponent,
    MJInteractionEventFormComponent,
    MJMagicLinkInviteApplicationFormComponent,
    MJSearchScopeGraphFormComponent,
    MJTagSuggestionFormComponent,
    MJTestSuiteFormComponent,
    MJTestSuiteTestFormComponent,
    MJUserRecordLogFormComponent,
    MJUserRoutineRecipientFormComponent
],
imports: [
    CommonModule,
    FormsModule,
    BaseFormsModule,
    EntityViewerModule,
    LinkDirectivesModule
],
exports: [
]
})
export class GeneratedForms_SubModule_27 { }
    


@NgModule({
declarations: [
    MJAIAgentSessionBridgeParticipantFormComponent,
    MJAIModelActionFormComponent,
    MJAIRemoteBrowserProviderFormComponent,
    MJAIVendorAgreementCredentialFormComponent,
    MJBrandKitAssetFormComponent,
    MJCommunicationProviderFormComponent,
    MJCommunicationSuppressionPolicyFormComponent,
    MJContentSourceParamFormComponent,
    MJEmployeeSkillFormComponent,
    MJEnvironmentFormComponent,
    MJListDetailFormComponent,
    MJMeetingFormComponent,
    MJNotetakerSessionFormComponent,
    MJPhoneNumberFormComponent,
    MJPublicLinkFormComponent,
    MJRecordDigestFormComponent,
    MJRecordMergeDeletionLogFormComponent,
    MJRubricCategoryFormComponent,
    MJSearchProviderFormComponent,
    MJSignatureAccountFormComponent,
    MJSplitTestAssignmentFormComponent,
    MJSplitTestRunScoreFormComponent,
    MJTaskTypeFormComponent,
    MJTourSurfaceFormComponent,
    MJUserConnectedAccountTypeFormComponent
],
imports: [
    CommonModule,
    FormsModule,
    BaseFormsModule,
    EntityViewerModule,
    LinkDirectivesModule,
    JoinGridModule
],
exports: [
]
})
export class GeneratedForms_SubModule_28 { }
    


@NgModule({
declarations: [
    MJAIAgentLearningCycleProposalSourceFormComponent,
    MJAIBridgeProviderFormComponent,
    MJAIClientToolDefinitionFormComponent,
    MJContentProcessRunPromptRunFormComponent,
    MJDiagnosticSessionChunkFormComponent,
    MJExplorerNavigationItemFormComponent,
    MJExternalDataSourceFormComponent,
    MJFileCategoryFormComponent,
    MJRecordProcessFormComponent,
    MJTemplateFormComponent,
    MJTourOverrideFormComponent,
    MJUserConnectedAccountTokenFormComponent
],
imports: [
    CommonModule,
    FormsModule,
    BaseFormsModule,
    EntityViewerModule,
    LinkDirectivesModule
],
exports: [
]
})
export class GeneratedForms_SubModule_29 { }
    


@NgModule({
declarations: [
    MJAIAgentCategoryFormComponent,
    MJAISkillFormComponent,
    MJCommunicationSuppressionFormComponent,
    MJEntityActionFilterFormComponent,
    MJExperimentFormComponent,
    MJFeatureValueFormComponent,
    MJInboxChannelTypeFormComponent,
    MJListShareFormComponent,
    MJMLTrainingSnapshotFormComponent,
    MJNotetakerTypeFormComponent,
    MJQueueTypeFormComponent,
    MJRecommendationFormComponent,
    MJRecordGeoCodeFormComponent,
    MJScheduledJobRunFormComponent,
    MJSplitTestGoalFormComponent,
    MJSplitTestGroupFormComponent,
    MJTemplateParamFormComponent,
    MJTourSurfaceTourFormComponent,
    MJUserFavoriteFormComponent
],
imports: [
    CommonModule,
    FormsModule,
    BaseFormsModule,
    EntityViewerModule,
    LinkDirectivesModule
],
exports: [
]
})
export class GeneratedForms_SubModule_30 { }
    


@NgModule({
declarations: [
    MJAIVendorAgreementFormComponent,
    MJConversationDetailArtifactFormComponent,
    MJDashboardFormComponent,
    MJEntityRelationshipDisplayComponentFormComponent,
    MJGraphConceptFormComponent,
    MJGraphEdgeProviderFormComponent,
    MJGraphExtractionEvaluationItemFormComponent,
    MJIntegrationURLFormatFormComponent,
    MJMCPServerConnectionPermissionFormComponent,
    MJMessagingAppAgentFormComponent,
    MJProjectRecordLinkFormComponent,
    MJQuerySQLFormComponent,
    MJRecommendationRunFormComponent,
    MJRecordDigestCitationFormComponent,
    MJRecordDigestDocumentFormComponent,
    MJResourceLinkFormComponent,
    MJSplitTestFormComponent,
    MJTagFormComponent,
    MJWorkSurfaceTypeFormComponent
],
imports: [
    CommonModule,
    FormsModule,
    BaseFormsModule,
    EntityViewerModule,
    LinkDirectivesModule
],
exports: [
]
})
export class GeneratedForms_SubModule_31 { }
    


@NgModule({
declarations: [
],
imports: [
    GeneratedForms_SubModule_0,
    GeneratedForms_SubModule_1,
    GeneratedForms_SubModule_2,
    GeneratedForms_SubModule_3,
    GeneratedForms_SubModule_4,
    GeneratedForms_SubModule_5,
    GeneratedForms_SubModule_6,
    GeneratedForms_SubModule_7,
    GeneratedForms_SubModule_8,
    GeneratedForms_SubModule_9,
    GeneratedForms_SubModule_10,
    GeneratedForms_SubModule_11,
    GeneratedForms_SubModule_12,
    GeneratedForms_SubModule_13,
    GeneratedForms_SubModule_14,
    GeneratedForms_SubModule_15,
    GeneratedForms_SubModule_16,
    GeneratedForms_SubModule_17,
    GeneratedForms_SubModule_18,
    GeneratedForms_SubModule_19,
    GeneratedForms_SubModule_20,
    GeneratedForms_SubModule_21,
    GeneratedForms_SubModule_22,
    GeneratedForms_SubModule_23,
    GeneratedForms_SubModule_24,
    GeneratedForms_SubModule_25,
    GeneratedForms_SubModule_26,
    GeneratedForms_SubModule_27,
    GeneratedForms_SubModule_28,
    GeneratedForms_SubModule_29,
    GeneratedForms_SubModule_30,
    GeneratedForms_SubModule_31
]
})
export class CoreGeneratedFormsModule { }
    
// Note: LoadXXXGeneratedForms() functions have been removed. Tree-shaking prevention
// is now handled by the pre-built class registration manifest system.
// See packages/CodeGenLib/CLASS_MANIFEST_GUIDE.md for details.
    
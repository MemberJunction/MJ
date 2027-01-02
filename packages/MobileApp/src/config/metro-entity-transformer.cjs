/**
 * @fileoverview Metro Babel transformer that trims unreferenced admin/server-only
 * generated entity boilerplate from `@memberjunction/core-entities/dist/generated/entities/__mj.js`
 * inside the React Native Hermes bundle (ADR-3).
 *
 * All ~156 entity subclasses referenced by MobileApp, MJCore, GraphQLDataProvider,
 * ConversationsRuntime, RealtimeRuntime, AI/CorePlus, AI/BaseAIEngine, and kept
 * MJCoreEntities engines/extensions remain 100% intact with every generated property
 * and `@RegisterClass(BaseEntity, 'MJ: ...')` decorator.
 *
 * The remaining ~410 server/admin-only generated classes (pure `Get`/`Set` boilerplate)
 * are collapsed to 1-line `export class MJ...Entity extends BaseEntity {}` declarations
 * so exports never break and Data Explorer continues to load, inspect, and edit every
 * entity dynamically through `BaseEntity`.
 */

const path = require('node:path');
const upstreamTransformer = require('@expo/metro-config/babel-transformer');

const CORE_ENTITIES_FILE_PATTERN = /(?:^|\/)MJCoreEntities\/dist\/generated\/entities\/__mj\.js$/;

/**
 * Generated entity subclasses kept verbatim (with all getters/setters and `@RegisterClass`)
 * in the MobileApp Hermes bundle.
 *
 * Verified statically by `src/__tests__/bundle-diet.test.ts` against every kept runtime
 * module in MobileApp and its workspace dependencies.
 */
const KEPT_MOBILE_ENTITY_CLASSES = new Set([
  'MJAIAgentActionEntity',
  'MJAIAgentCategoryEntity',
  'MJAIAgentChannelEntity',
  'MJAIAgentClientToolEntity',
  'MJAIAgentCoAgentEntity',
  'MJAIAgentConfigurationEntity',
  'MJAIAgentDataSourceEntity',
  'MJAIAgentEntity',
  'MJAIAgentExampleEntity',
  'MJAIAgentModalityEntity',
  'MJAIAgentNoteEntity',
  'MJAIAgentNoteTypeEntity',
  'MJAIAgentPermissionEntity',
  'MJAIAgentPersonaEntity',
  'MJAIAgentPromptEntity',
  'MJAIAgentRelationshipEntity',
  'MJAIAgentRequestEntity',
  'MJAIAgentRequestTypeEntity',
  'MJAIAgentRunEntity',
  'MJAIAgentRunStepEntity',
  'MJAIAgentSessionEntity',
  'MJAIAgentSkillEntity',
  'MJAIAgentStepEntity',
  'MJAIAgentStepPathEntity',
  'MJAIAgentStepTypeEntity',
  'MJAIAgentTypeEntity',
  'MJAIAgentUserPolicyCommunicationChannelEntity',
  'MJAIAgentUserPolicyEntity',
  'MJAIAgentUserPolicyProjectEntity',
  'MJAIClientToolDefinitionEntity',
  'MJAIConfigurationEntity',
  'MJAIConfigurationParamEntity',
  'MJAICredentialBindingEntity',
  'MJAIModalityEntity',
  'MJAIModelCostEntity',
  'MJAIModelEntity',
  'MJAIModelModalityEntity',
  'MJAIModelPersonaEntity',
  'MJAIModelPriceTypeEntity',
  'MJAIModelPriceUnitTypeEntity',
  'MJAIModelTypeEntity',
  'MJAIModelVendorEntity',
  'MJAIPersonaEntity',
  'MJAIPersonaVendorEntity',
  'MJAIPrivacyRequirementEntity',
  'MJAIPromptCategoryEntity',
  'MJAIPromptEntity',
  'MJAIPromptModelEntity',
  'MJAIPromptRunEntity',
  'MJAIPromptTypeEntity',
  'MJAIResultCacheEntity',
  'MJAISkillActionEntity',
  'MJAISkillEntity',
  'MJAISkillPermissionEntity',
  'MJAISkillSubAgentEntity',
  'MJAIUsageTypeEntity',
  'MJAIVendorAgreementCredentialEntity',
  'MJAIVendorAgreementEntity',
  'MJAIVendorAgreementTermEntity',
  'MJAIVendorEntity',
  'MJAIVendorTypeDefinitionEntity',
  'MJAccessControlRuleEntity',
  'MJActionEntity',
  'MJActionExecutionLogEntity',
  'MJAgentChannelParticipantEntity',
  'MJApplicationEntity',
  'MJApplicationRoleEntity',
  'MJApplicationSettingEntity',
  'MJArtifactEntity',
  'MJArtifactPermissionEntity',
  'MJArtifactTypeEntity',
  'MJArtifactVersionEntity',
  'MJAuditLogEntity',
  'MJCollectionArtifactEntity',
  'MJCollectionEntity',
  'MJCollectionPermissionEntity',
  'MJCommentEntity',
  'MJCommentTypeEntity',
  'MJComponentDependencyEntity',
  'MJComponentEntity',
  'MJComponentLibraryEntity',
  'MJComponentLibraryLinkEntity',
  'MJComponentRegistryEntity',
  'MJContentItemChunkEntity',
  'MJContentItemEntity',
  'MJConversationArtifactEntity',
  'MJConversationArtifactVersionEntity',
  'MJConversationBranchEntity',
  'MJConversationDetailArtifactEntity',
  'MJConversationDetailAttachmentEntity',
  'MJConversationDetailEntity',
  'MJConversationDetailRatingEntity',
  'MJConversationDetailSourceTypeEntity',
  'MJConversationEntity',
  'MJConversationTypeEntity',
  'MJCountryEntity',
  'MJCredentialEntity',
  'MJDashboardCategoryEntity',
  'MJDashboardCategoryLinkEntity',
  'MJDashboardCategoryPermissionEntity',
  'MJDashboardEntity',
  'MJDashboardPartTypeEntity',
  'MJDashboardPermissionEntity',
  'MJDashboardUserPreferenceEntity',
  'MJDashboardUserStateEntity',
  'MJDocumentSequenceCounterEntity',
  'MJEncryptionKeyEntity',
  'MJEntityDocumentEntity',
  'MJEntityEntity',
  'MJEntityFieldEntity',
  'MJEntityIndexEntity',
  'MJEntityIndexFieldEntity',
  'MJEntityPermissionEntity',
  'MJEntityRecordDocumentEntity',
  'MJEnvironmentEntity',
  'MJFieldSuggestionEntity',
  'MJFileEntity',
  'MJFileEntityRecordLinkEntity',
  'MJFileStorageAccountEntity',
  'MJFileStorageProviderEntity',
  'MJGraphPermissionEntity',
  'MJInstanceConfigurationEntity',
  'MJListDetailEntity',
  'MJListEntity',
  'MJMLModelEntity',
  'MJMeetingProviderEntity',
  'MJPermissionDomainEntity',
  'MJProjectEntity',
  'MJProjectLinkTypeEntity',
  'MJProjectRecordLinkEntity',
  'MJQueryCategoryEntity',
  'MJQueryDependencyEntity',
  'MJQueryEntity',
  'MJQueryEntityEntity',
  'MJQueryFieldEntity',
  'MJQueryParameterEntity',
  'MJQueryPermissionEntity',
  'MJQuerySQLEntity',
  'MJRecordChangeEntity',
  'MJRemoteOperationEntity',
  'MJResourcePermissionEntity',
  'MJResourceTypeEntity',
  'MJSQLDialectEntity',
  'MJScopedPromptConfigEntity',
  'MJScopedPromptPartEntity',
  'MJStateProvinceEntity',
  'MJTemplateCategoryEntity',
  'MJTemplateContentEntity',
  'MJTemplateContentTypeEntity',
  'MJTemplateEntity',
  'MJTemplateParamEntity',
  'MJTestRunEntity',
  'MJTranscriptEntity',
  'MJUserApplicationEntity',
  'MJUserConnectedAccountBindingEntity',
  'MJUserConnectedAccountEntity',
  'MJUserConnectedAccountTokenEntity',
  'MJUserConnectedAccountTypeEntity',
  'MJUserEntity',
  'MJUserFavoriteEntity',
  'MJUserNotificationEntity',
  'MJUserNotificationPreferenceEntity',
  'MJUserNotificationTypeEntity',
  'MJUserPushDeviceEntity',
  'MJUserRecordLogEntity',
  'MJUserRoleEntity',
  'MJUserSettingEntity',
  'MJUserViewEntity',
  'MJUserWorkSurfacePreferenceEntity',
  'MJVectorDatabaseEntity',
  'MJVectorIndexEntity',
  'MJViewTypeEntity',
  'MJWorkActivityEntity',
  'MJWorkSurfaceTypeEntity',
  'MJWorkspaceEntity',
]);

function toPosix(filePath) {
  return typeof filePath === 'string' ? filePath.split(path.sep).join('/') : '';
}

/**
 * Collapses unreferenced `let MJ*Entity = class MJ*Entity extends BaseEntity { ... }; ... export { MJ*Entity };`
 * blocks in `MJCoreEntities/dist/generated/entities/__mj.js` to 1-line BaseEntity subclasses while
 * leaving every class in `keepSet` untouched.
 *
 * @param {string} src Compiled JS source of `generated/entities/__mj.js`.
 * @param {Set<string>} keepSet Entity class names to preserve verbatim.
 * @returns {{ code: string; keptCount: number; trimmedCount: number }}
 */
function TrimCoreEntitiesSource(src, keepSet = KEPT_MOBILE_ENTITY_CLASSES) {
  const blockPattern =
    /let (MJ[A-Za-z0-9_]+Entity) = class \1 extends BaseEntity \{[\s\S]*?export \{ \1 \};/g;

  let keptCount = 0;
  let trimmedCount = 0;

  const trimmed = src.replace(blockPattern, (match, className) => {
    if (keepSet.has(className)) {
      keptCount += 1;
      return match;
    }
    trimmedCount += 1;
    return `export class ${className} extends BaseEntity {}`;
  });

  // Also strip the Zod schema re-export line (already stubbed by metro-bundle-diet.cjs).
  const code = trimmed.replace(/^export \* from ['"]\.\.\/schemas\/__mj\.js['"];?\s*$/m, '');

  return { code, keptCount, trimmedCount };
}

/**
 * Metro `babelTransformerPath` entry point chaining into `@expo/metro-config/babel-transformer`.
 */
function transform(args) {
  const normalizedFilename = toPosix(args && args.filename);
  if (CORE_ENTITIES_FILE_PATTERN.test(normalizedFilename) && typeof args.src === 'string') {
    const { code } = TrimCoreEntitiesSource(args.src);
    return upstreamTransformer.transform({
      ...args,
      src: code,
    });
  }
  return upstreamTransformer.transform(args);
}

module.exports = {
  CORE_ENTITIES_FILE_PATTERN,
  KEPT_MOBILE_ENTITY_CLASSES,
  TrimCoreEntitiesSource,
  transform,
};

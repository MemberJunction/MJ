/**
 * No-op loader stub for desktop/server-only `@memberjunction/core-entities` engines and
 * Zod schema barrels excluded from the React Native Hermes bundle (ADR-3).
 *
 * `packages/MJCoreEntities/dist/index.js` calls these registration loaders at barrel
 * evaluation time; exporting no-ops keeps barrel evaluation clean while preserving
 * 100% of generated entity subclasses in `generated/entities/__mj.js`.
 */
function noop() {}

module.exports = {
  LoadPermissionProviders: noop,
  LoadPermissionEntityExtensions: noop,
  LoadAuthorizationCheckOperation: noop,
  LoadArtifactPermissionDelegates: noop,
  LoadDocumentLiveBlocks: noop,
  LoadSpreadsheetEngine: noop,
  LoadGraphEdgeProviders: noop,
  LoadBrandKitThemeSync: noop,
  // Graph sub-module loaders & helpers imported by graph/index.js & BaseGraphEdgeProvider.js
  // while keeping graph/policies/AIAccessHelpers.js unstubbed for agent/skill RBAC evaluation.
  IsCanonStateAdmitted: () => true,
  LoadForeignKeyEdgeProvider: noop,
  LoadInboxEntityLinkEdgeProvider: noop,
  LoadJoinEntityEdgeProvider: noop,
  LoadQueryEdgeProvider: noop,
  LoadRecordLinkEdgeProvider: noop,
  LoadEntityMetadataEdgeProvider: noop,
  LoadQueryMetadataEdgeProvider: noop,
  LoadAlternateBaseViewEdgeProvider: noop,
  LoadSharedConceptEdgeProvider: noop,
  LoadU2GraphEdgeProviders: noop,
  LoadLineageGraphEdgeProviders: noop,
  LoadProvenanceAccessPolicies: noop,
  LoadCoreVisibilityRules: noop,
  LoadCoreCanonMemberAdapters: noop,
};

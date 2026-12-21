import type { LazyFeatureChunk } from '../services/lazy-module-registry';

/** Stable chunk identifier for the lazy Conversations/Library/Artifact resource wrappers. */
export const CONVERSATIONS_LAZY_CHUNK_ID = '@memberjunction/ng-explorer-core/conversations-resources.module';

// Category #1 (Angular lazy-loaded chunk): keep `@memberjunction/ng-conversations` and its
// resource wrappers out of the eager `ExplorerCoreModule` initial bundle until opened or
// silently warmed by `LazyModuleRegistry.ScheduleIdlePrefetch(...)` after first paint.
const loadConversationsResourcesChunk: LazyFeatureChunk = {
  chunkId: CONVERSATIONS_LAZY_CHUNK_ID,
  load: () =>
    import('./conversations-resources.module').then((mod) => {
      void mod.ConversationsResourcesModule;
    }),
};

/**
 * Lazy feature registry entries for the Conversations/Library/Artifact/Tasks/Feedback resource
 * wrappers severed from eager `ExplorerCoreModule`. Registered automatically by
 * `ExplorerCoreModule` and also exported for explicit `LazyModuleRegistry.RegisterBulk(...)`.
 */
export const CONVERSATIONS_LAZY_FEATURE_CONFIG: Record<string, LazyFeatureChunk> = {
  'BaseResourceComponent::ChatConversationsResource': loadConversationsResourcesChunk,
  'BaseResourceComponent::ChatCollectionsResource': loadConversationsResourcesChunk,
  'BaseResourceComponent::LibraryResource': loadConversationsResourcesChunk,
  'BaseResourceComponent::ChatTasksResource': loadConversationsResourcesChunk,
  'BaseResourceComponent::ArtifactResource': loadConversationsResourcesChunk,
  'BaseResourceComponent::ConversationFeedbackResource': loadConversationsResourcesChunk,
  'BaseResourceComponent::FileBrowserResource': loadConversationsResourcesChunk,
};

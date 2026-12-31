/**
 * Explorer Modules Bundle
 *
 * Consolidates all MemberJunction Explorer modules into a single import.
 * This dramatically reduces boilerplate in application module files and provides
 * a consistent set of MJ functionality across all applications.
 *
 * @example
 * ```typescript
 * import { MJExplorerModulesBundle } from '@memberjunction/ng-explorer-modules';
 *
 * @NgModule({
 *   imports: [
 *     BrowserModule,
 *     MJExplorerModulesBundle,  // ← Replaces 20+ individual module imports
 *     // ... your app-specific modules
 *   ]
 * })
 * export class AppModule {}
 * ```
 */

import { NgModule, inject } from '@angular/core';

// Import MemberJunction Explorer modules (CoreGeneratedFormsModule is lazy-loaded on demand
// and warmed during browser idle via LazyModuleRegistry to keep initial startup bundles lean)
import { ExplorerCoreModule, LazyModuleRegistry, LazyFeatureChunk, ShellModule } from '@memberjunction/ng-explorer-core';
import { WorkspaceInitializerModule } from '@memberjunction/ng-workspace-initializer';
import { LinkDirectivesModule } from '@memberjunction/ng-link-directives';
import { ContainerDirectivesModule } from '@memberjunction/ng-container-directives';

/** Stable chunk identifier for `@memberjunction/ng-core-entity-forms`. */
export const CORE_FORMS_LAZY_CHUNK_ID = '@memberjunction/ng-core-entity-forms';

// Category #1 (Angular lazy-loaded chunk): keep 500+ generated & custom core entity forms out of
// initial AppModule bootstrap until a record form opens or idle prefetch warms the chunk.
export const CORE_FORMS_LAZY_CHUNK: LazyFeatureChunk = {
  chunkId: CORE_FORMS_LAZY_CHUNK_ID,
  load: () =>
    import('@memberjunction/ng-core-entity-forms').then((mod) => {
      void mod.CoreGeneratedFormsModule;
      void mod.MemberJunctionCoreEntityFormsModule;
    }),
};

/** Base class names registered inside `@memberjunction/ng-core-entity-forms`. */
export const CORE_FORMS_WILDCARD_BASE_CLASSES: readonly string[] = [
  'BaseFormComponent',
  'BaseFormSectionComponent',
  'BaseFormPanel',
  'BaseFormToolbarAction',
];

/**
 * Registers `@memberjunction/ng-core-entity-forms` as a wildcard lazy chunk in `LazyModuleRegistry`.
 * Idempotent — safe to call from both `MJExplorerModulesBundle` and host `AppModule`.
 */
export function RegisterCoreFormsLazyChunk(lazyRegistry: LazyModuleRegistry | null | undefined): void {
  if (!lazyRegistry) return;
  for (const baseClassName of CORE_FORMS_WILDCARD_BASE_CLASSES) {
    lazyRegistry.RegisterWildcard(baseClassName, CORE_FORMS_LAZY_CHUNK);
  }
}


/**
 * MJExplorerModulesBundle - Consolidated bundle of all MJ Explorer modules
 *
 * Re-exports all commonly used MJ Explorer modules to drastically
 * reduce boilerplate in application module files.
 *
 * This module provides:
 * - MemberJunction Explorer shell, routing, grids, directives, and workspace initialization
 * - Automatic wildcard lazy-loading registration for `@memberjunction/ng-core-entity-forms`
 *
 * @module MJExplorerModulesBundle
 */
@NgModule({
  exports: [
    // MemberJunction Explorer Modules
    ExplorerCoreModule,
    WorkspaceInitializerModule,
    LinkDirectivesModule,
    ContainerDirectivesModule,
    ShellModule,
  ]
})
export class MJExplorerModulesBundle {
  constructor() {
    RegisterCoreFormsLazyChunk(inject(LazyModuleRegistry, { optional: true }));
  }
}

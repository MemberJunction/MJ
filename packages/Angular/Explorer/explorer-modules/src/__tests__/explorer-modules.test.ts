/**
 * Tests for explorer-modules package:
 * - Module bundle export verification
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('@angular/core', () => ({
  NgModule: () => (target: Function) => target,
  inject: vi.fn(() => null),
}));

vi.mock('@memberjunction/ng-explorer-core', () => ({
  ExplorerCoreModule: class {},
  LazyModuleRegistry: class {},
  ShellModule: class {},
}));

vi.mock('@memberjunction/ng-core-entity-forms', () => ({
  CoreGeneratedFormsModule: class {},
  MemberJunctionCoreEntityFormsModule: class {},
}));

vi.mock('@memberjunction/ng-workspace-initializer', () => ({
  WorkspaceInitializerModule: class {},
}));

vi.mock('@memberjunction/ng-link-directives', () => ({
  LinkDirectivesModule: class {},
}));

vi.mock('@memberjunction/ng-container-directives', () => ({
  ContainerDirectivesModule: class {},
}));

describe('MJExplorerModulesBundle', () => {
  it('should export the bundle module and lazy core forms chunk registration helper', async () => {
    const mod = await import('../lib/explorer-modules.module');
    expect(mod.MJExplorerModulesBundle).toBeDefined();
    expect(mod.CORE_FORMS_LAZY_CHUNK.chunkId).toBe('@memberjunction/ng-core-entity-forms');

    const registerWildcard = vi.fn();
    mod.RegisterCoreFormsLazyChunk({ RegisterWildcard: registerWildcard } as never);
    expect(registerWildcard).toHaveBeenCalledTimes(mod.CORE_FORMS_WILDCARD_BASE_CLASSES.length);
  });
});

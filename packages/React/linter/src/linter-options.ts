import type { UserInfo } from '@memberjunction/core';
import type {
  ComponentSpec,
  ComponentUtilities,
  SimpleEntityInfo,
} from '@memberjunction/interactive-component-types';
import type { EntityMetadataResolver, TsxTypeCheckExtensions } from './tsx/types';

/**
 * Options accepted by the linter and individual lint rules at runtime.
 *
 * This is a strict subset of the fields the linter actually reads — the
 * companion `@memberjunction/react-test-harness` package extends this
 * interface with browser-execution-specific fields (Playwright timeouts,
 * onPageReady callbacks, etc.) that are irrelevant to static analysis.
 *
 * Keeping the linter's surface narrow avoids dragging Playwright-shaped
 * options into server-side action callers that only want static checks.
 */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface LinterOptions {
  /** Component spec being analyzed (linter walks `code`, `dataRequirements`, etc.). */
  componentSpec?: ComponentSpec;

  /** Auth/context — required by rules that resolve entity metadata. */
  contextUser?: UserInfo;

  /**
   * Optional array of entity metadata providing complete field lists per entity.
   * Used by the linter to validate field usage with two-tier severity:
   * - Medium: Field exists in entity but not declared in dataRequirements
   * - Critical: Field does not exist in entity at all
   *
   * If not provided, linter only checks against dataRequirements.fieldMetadata
   * which may cause false-positive critical errors for valid but undeclared fields.
   */
  entityMetadata?: SimpleEntityInfo[];

  /**
   * Runtime utility hub forwarded to rules that need live metadata access
   * (e.g. utilities.md.Entities). Optional — rules guard against absence.
   */
  utilities?: ComponentUtilities;

  /**
   * Optional resolver for dependency components referenced by name (+ optional
   * namespace + registry). Lint rules call this when a dep is `location:
   * 'registry'` and the parent spec didn't denormalize the dep's props/events
   * inline — most commonly to verify props passed to a child component match
   * the child's declared property contract.
   *
   * The linter never does I/O itself; it asks this resolver. Callers wire it
   * however suits their side of the wire:
   *   - server-side: close over `ComponentMetadataEngineServer.Instance.FindComponent(...)?.spec`
   *   - client-side: close over a pre-loaded array or a GQL cache
   *
   * If absent, rules that rely on registry lookup degrade gracefully
   * (they simply skip the cross-component check).
   */
  componentResolver?: (
    name: string,
    namespace?: string,
    registry?: string,
  ) => ComponentSpec | undefined;

  /**
   * Optional entity metadata resolver used in TSX mode when `dataRequirements.entities[].fieldMetadata`
   * is missing or incomplete.
   */
  entityMetadataResolver?: EntityMetadataResolver;

  /**
   * When true, TSX linting runs security and policy rules without invoking `TypeCheckTsxComponentSpec`.
   * Defaults to false (TSX mode runs full Gate G8 TypeScript checks alongside security/policy rules).
   */
  skipTsxTypeCheck?: boolean;

  /**
   * TSX type-check extension points forwarded to `TypeCheckTsxComponentSpec`: real library typings,
   * extra ambient sources, a diagnostic filter and severity overrides.
   */
  tsxTypeCheck?: TsxTypeCheckExtensions;
}

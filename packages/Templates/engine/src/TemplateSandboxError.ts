/**
 * `TemplateSandboxError` is defined in `@memberjunction/nunjucks-sandbox`, which is what throws it.
 *
 * This re-export is a deliberate exception to the rule against re-exporting between packages:
 * `TemplateSandboxError` has shipped from `@memberjunction/templates` in released versions, and
 * callers check `error instanceof TemplateSandboxError`. A local subclass would break that check,
 * because the sandbox throws the base class; re-exporting the same class keeps it working.
 * New code should import it from `@memberjunction/nunjucks-sandbox`.
 */
export { TemplateSandboxError } from '@memberjunction/nunjucks-sandbox';

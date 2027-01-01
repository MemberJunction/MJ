import { AssertTemplateTreeIsSafe as AssertTemplateTreeIsSafeCore } from '@memberjunction/nunjucks-sandbox';

/** @deprecated Import directly from `@memberjunction/nunjucks-sandbox`. */
export function AssertTemplateTreeIsSafe(tree: unknown): void {
  AssertTemplateTreeIsSafeCore(tree);
}

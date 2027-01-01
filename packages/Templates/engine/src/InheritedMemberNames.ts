import { IsInheritedMemberName as IsInheritedMemberNameCore } from '@memberjunction/nunjucks-sandbox';

/** @deprecated Import directly from `@memberjunction/nunjucks-sandbox`. */
export function IsInheritedMemberName(name: string): boolean {
  return IsInheritedMemberNameCore(name);
}

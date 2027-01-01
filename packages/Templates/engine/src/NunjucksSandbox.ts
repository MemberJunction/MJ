import {
  HardenNunjucksRuntime as HardenNunjucksRuntimeCore,
  ResolveSafeMemberLookup as ResolveSafeMemberLookupCore,
  ResolveSafeRootBinding as ResolveSafeRootBindingCore,
} from '@memberjunction/nunjucks-sandbox';

/** @deprecated Import directly from `@memberjunction/nunjucks-sandbox`. */
export function HardenNunjucksRuntime(): void {
  HardenNunjucksRuntimeCore();
}

/** @deprecated Import directly from `@memberjunction/nunjucks-sandbox`. */
export function ResolveSafeMemberLookup(obj: unknown, key: string): unknown {
  return ResolveSafeMemberLookupCore(obj, key);
}

/** @deprecated Import directly from `@memberjunction/nunjucks-sandbox`. */
export function ResolveSafeRootBinding(
  ...args: Parameters<typeof ResolveSafeRootBindingCore>
): ReturnType<typeof ResolveSafeRootBindingCore> {
  return ResolveSafeRootBindingCore(...args);
}

import { booleanAttribute } from '@angular/core'; // mj-ui-layers-allow: optional ./angular tracer subpath binding isolated from L0 ./core

export type BooleanInputValue = boolean | string | null | undefined;

/** Like Angular's `booleanAttribute`, but keeps null and undefined as null so "not set" stays distinct from false. */
export function OptionalBooleanAttribute(value: BooleanInputValue): boolean | null {
  if (value === null || value === undefined) {
    return null;
  }
  return booleanAttribute(value);
}

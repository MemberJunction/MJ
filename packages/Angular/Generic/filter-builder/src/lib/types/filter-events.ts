/**
 * Canonical L0-backed Before/After cancelable event argument classes for `@memberjunction/ng-filter-builder`.
 */

import { MJCancellableEventArgs, MJEventArgs } from '@memberjunction/display-core';
import type { CompositeFilterDescriptor } from './filter-protocol';

/** Fired BEFORE a filter change commits. Set `Cancel = true` to veto the update. */
export class BeforeFilterChangeEventArgs<TSource = unknown> extends MJCancellableEventArgs<TSource | null> {
  constructor(
    public readonly NextFilter: CompositeFilterDescriptor,
    public readonly PreviousFilter: CompositeFilterDescriptor,
    source: TSource | null = null,
  ) {
    super(source);
  }
}

/** Fired AFTER a non-canceled filter change commits. */
export class AfterFilterChangeEventArgs<TSource = unknown> extends MJEventArgs<TSource | null> {
  constructor(
    public readonly Filter: CompositeFilterDescriptor,
    public readonly FilterCount: number,
    source: TSource | null = null,
  ) {
    super(source);
  }
}

/** Fired BEFORE applying the filter expression. Set `Cancel = true` to veto Apply. */
export class BeforeFilterApplyEventArgs<TSource = unknown> extends MJCancellableEventArgs<TSource | null> {
  constructor(
    public readonly Filter: CompositeFilterDescriptor,
    source: TSource | null = null,
  ) {
    super(source);
  }
}

/** Fired AFTER a non-canceled filter apply completes. */
export class AfterFilterApplyEventArgs<TSource = unknown> extends MJEventArgs<TSource | null> {
  constructor(
    public readonly Filter: CompositeFilterDescriptor,
    source: TSource | null = null,
  ) {
    super(source);
  }
}

/** Fired BEFORE clearing all filters. Set `Cancel = true` to veto Clear. */
export class BeforeFilterClearEventArgs<TSource = unknown> extends MJCancellableEventArgs<TSource | null> {
  constructor(
    public readonly PreviousFilter: CompositeFilterDescriptor,
    source: TSource | null = null,
  ) {
    super(source);
  }
}

/** Fired AFTER a non-canceled filter clear completes. */
export class AfterFilterClearEventArgs<TSource = unknown> extends MJEventArgs<TSource | null> {
  constructor(source: TSource | null = null) {
    super(source);
  }
}

/** Serializable snapshot of filter builder UI state for `GetState()` / `ApplyState()`. */
export interface FilterBuilderViewState {
  Filter: CompositeFilterDescriptor;
  IsSummaryExpanded: boolean;
}

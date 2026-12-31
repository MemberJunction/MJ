/**
 * @memberjunction/ng-filter-builder
 *
 * A modern, intuitive filter builder component for Angular applications.
 * Creates complex boolean filter expressions. The filter payload shapes
 * (`CompositeFilterDescriptor` et al.) come from `@memberjunction/core` — import them
 * from there; this package exports only the builder and its UI-facing types.
 *
 * @packageDocumentation
 */

// Module
export { FilterBuilderModule } from './lib/filter-builder.module';

// Components
export { FilterBuilderComponent } from './lib/filter-builder/filter-builder.component';
export { FilterGroupComponent } from './lib/filter-group/filter-group.component';
export { FilterRuleComponent } from './lib/filter-rule/filter-rule.component';
export { GenericFilterBuilderComponent } from './lib/filter-builder/generic-filter-builder.component';

// Types
export {
  FilterFieldType,
  FilterFieldInfo,
  FilterValueOption,
  FilterBuilderConfig,
  FilterSource,
  FilterRelatedOption,
  FilterListOption,
  CreateEmptyFilter,
  CreateFilterRule,
  CreateRelatedFilter,
  CreateListFilter,
  RelatedOptionKey,
  ResolveRelatedOptionFields,
  ResolveNestedRelatedOptions
} from './lib/types/filter.types';

// Events
export {
  BeforeFilterChangeEventArgs,
  AfterFilterChangeEventArgs,
  BeforeFilterApplyEventArgs,
  AfterFilterApplyEventArgs,
  BeforeFilterClearEventArgs,
  AfterFilterClearEventArgs,
  FilterBuilderViewState
} from './lib/types/filter-events';

// Operators
export {
  OperatorInfo,
  STRING_OPERATORS,
  NUMBER_OPERATORS,
  BOOLEAN_OPERATORS,
  DATE_OPERATORS,
  LOOKUP_OPERATORS,
  GetOperatorsForType,
  GetOperatorInfo,
  OperatorRequiresValue
} from './lib/types/operators';

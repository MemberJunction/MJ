/**
 * @memberjunction/ng-base-forms
 *
 * Modern form components for rendering and editing MemberJunction entity records.
 * Provides configurable toolbar, inline-editing fields, collapsible panels with
 * IS-A inheritance support, and event-driven navigation.
 *
 * Zero Explorer dependencies - usable in any Angular application.
 * Uses only native HTML elements with custom styling (no PrimeNG dependency).
 */

// Module
export * from './module';

// Types and interfaces
export * from './lib/types/form-types';
export * from './lib/types/navigation-events';
export * from './lib/types/toolbar-config';
export * from './lib/types/form-events';
export * from './lib/types/form-toolbar-item';
export * from './lib/types/entity-form-config';

// Section indicators (unsaved-changes dot + invalid-field count on panels and the chrome rail)
export * from './lib/section-indicators/form-section-indicators';
export * from './lib/section-indicators/form-section-indicator-coordinator.service';
export * from './lib/section-indicators/form-section-field-host';

// Form resolution (form-variant / interactive-override picker — Generic, no Explorer deps)
export * from './lib/resolver/form-resolver.service';
export * from './lib/resolver/form-variants';

// Presentation-agnostic form host (resolve → load → create → wire → teardown)
export * from './lib/host/entity-form-host.component';

// Overlay shells (dialog / slide-in) + imperative presenter (Layer 3 + 4)
export * from './lib/overlays/base-form-overlay';
export * from './lib/overlays/form-dialog.component';
export * from './lib/overlays/form-slide-in.component';
export * from './lib/overlays/form-window.component';
export * from './lib/overlays/form-presenter.types';
export * from './lib/overlays/form-presenter.service';

// Base classes
export * from './lib/base-record-component';
export * from './lib/base-form-component';
export * from './lib/base-form-section-component';
export * from './lib/base-form-section-info';

// State management
export * from './lib/form-state.interface';
export * from './lib/form-state.service';
export * from './lib/form-record-refresh.coordinator';
export * from './lib/form-field-edit.coordinator';

// Entry-time duplicate check (flags possible duplicates while a new record is entered)
export * from './lib/duplicate-entry-check/duplicate-entry-check';

// Components
export * from './lib/toolbar/form-toolbar.component';
export * from './lib/toolbar/base-form-toolbar-action';
export * from './lib/toolbar/actions/record-links-toolbar-action';
export * from './lib/toolbar/actions/record-comments-toolbar-action';
export * from './lib/comments/form-record-comments-coordinator.service';
export * from './lib/comments/comment-card-driver-host.component';
export * from './lib/comments/field-suggestion-coalescing';
export * from './lib/comments/field-suggestion-card.component';
export * from './lib/comments/record-comments.component';
export * from './lib/comments/unified-comment-composer/comment-mention-tokens';
export * from './lib/comments/unified-comment-composer/comment-mention-text.component';
export * from './lib/comments/unified-comment-composer/comment-composer.component';
// Shared inline in-app link chips (records / apps / mentions) — token grammar lives in @memberjunction/global
export * from './lib/inline-links/inline-link-model';
export * from './lib/inline-links/inline-link-search';
export * from './lib/inline-links/inline-link-editor-dom';
export * from './lib/inline-links/inline-link-chip.component';
export * from './lib/inline-links/inline-link-text.component';
export * from './lib/inline-links/inline-link-picker.component';
export * from './lib/inline-links/inline-link-editor.component';
export * from './lib/metadata-overrides/form-record-metadata-overrides-coordinator.service';
export * from './lib/metadata-overrides/field-override-badge.component';
export * from './lib/field/form-field.component';
export * from './lib/field/fk-search-utils';
export * from './lib/field/fk-lookup-strategy';
export * from './lib/field/default-fk-lookup-strategy';
export * from './lib/field/linked-field-options';
export * from './lib/panel/collapsible-panel.component';
export * from './lib/container/form-anchor-navigator';
export * from './lib/container/record-form-container.component';
export * from './lib/section-manager/section-manager.component';
export * from './lib/section-loader-component';
export * from './lib/explorer-entity-data-grid.component';
export * from './lib/isa-related-panel/isa-hierarchy-utils';
export * from './lib/isa-related-panel/isa-related-card.component';
export * from './lib/isa-related-panel/isa-related-panel.component';
export * from './lib/subtype-ui-driver/entity-subtype-ui-driver';
export * from './lib/subtype-ui-driver/folded-subtype-section.component';
export * from './lib/links/record-links.component';
export * from './lib/links/record-links-drawer.component';
export * from './lib/links/record-link-utils';
export * from './lib/links/record-link.directive';
export * from './lib/links/record-link.component';
export * from './lib/preview-popover/record-preview-popover.component';
export * from './lib/preview-popover/record-preview-popover.service';

// Dynamic slot-injection extension point for form panels.
// See packages/Angular/Generic/base-forms/PANELS.md for the architecture +
// authoring guide.
export * from './lib/panel-slot/form-panel-host.interface';
export * from './lib/panel-slot/base-form-panel';
export * from './lib/panel-slot/form-panel-slot.component';
export * from './lib/panel-slot/form-field-panel-slot.component';
export * from './lib/panel-slot/mount-form-contribution';
export * from './lib/panel-slot/form-slot-coordinator.service';
export * from './lib/panel-slot/form-contribution';
export * from './lib/panel-slot/collect-form-panel-registrations';
export * from './lib/panel-slot/collect-form-contribution-registrations';
export * from './lib/panel-slot/panel-hides';
export * from './lib/panel-slot/placement-preview';
export * from './lib/panel-slot/placement-preview-panel.component';
export * from './lib/panel-slot/form-contributions.component';
export * from './lib/panel-slot/related-entity-grid-panel.component';
export * from './lib/interactive-form/interactive-form.component';

// Form chrome (accordion / left-nav / More grouping)
export * from './lib/chrome/form-chrome';
export * from './lib/chrome/more-rail-items';
export * from './lib/chrome/base-form-policy';
export * from './lib/chrome/resolve-form-chrome';
export * from './lib/section-counts/form-section-counts';
export * from './lib/chrome/load-form-chrome-rules';
export * from './lib/chrome/form-chrome-coordinator.service';
export * from './lib/chrome/form-chrome-rail-pref';
export * from './lib/related-grid-height';
export * from './lib/interactive-form/interactive-form-panel.component';
export * from './lib/interactive-form/form-panel-host-props.builder';
export * from './lib/chrome/form-composition-snapshot';
export * from './lib/chrome/form-composition-registry';

// Placing a panel: the dialog, its form preview and the form probe, the types a host passes in
// and gets back, and the helpers that seed the dialog and apply its answer. The other placement
// rules stay internal.
export {
    ApplyDecisionToSpec,
    PlacementStateFromContribution,
    type FormPlacementContext,
    type FormPlacementDecision,
    type FormPlacementDroppedClaim,
    type FormPlacementExisting,
    type FormPlacementField,
    type FormPlacementRailItem,
    type FormPlacementRelated,
    type FormPlacementReplaceMode,
    type FormPlacementSection,
    type FormPlacementState,
} from './lib/apply/form-placement';
export * from './lib/apply/form-placement-dialog.component';
export * from './lib/apply/form-placement-preview.component';
export * from './lib/apply/form-slot-probe.service';

// Managing a form: the drawer and the service it writes through, with the types of their
// inputs and results. The inventory and audience rules behind them stay internal.
export type { FormAudience } from './lib/panel-manager/form-audience';
export type {
    FormOverrideRow,
    FormPanelCompiledRow,
    FormPanelContributionRow,
    FormPanelRendering,
    FormPanelStockGridRow,
} from './lib/panel-manager/form-panel-inventory';
export * from './lib/panel-manager/form-panel-admin.service';
export * from './lib/panel-manager/manage-form-authorization';
export * from './lib/panel-manager/panel-manager.component';
export * from './lib/record-inspector-drawer/rich-record-inspector-drawer.component';
export * from './lib/detail-contribution/embedded-form-panel-host-adapter';
export * from './lib/detail-contribution/angular-form-detail-contribution.driver';

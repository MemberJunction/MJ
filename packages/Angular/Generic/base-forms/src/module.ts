import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';

import { MjFormToolbarComponent } from './lib/toolbar/form-toolbar.component';
import { MjFormFieldComponent } from './lib/field/form-field.component';
import { MjCollapsiblePanelComponent } from './lib/panel/collapsible-panel.component';
import { MjRecordFormContainerComponent } from './lib/container/record-form-container.component';
import { MjSectionManagerComponent } from './lib/section-manager/section-manager.component';
import { MjPanelManagerComponent } from './lib/panel-manager/panel-manager.component';
import { SectionLoaderComponent } from './lib/section-loader-component';
import { ExplorerEntityDataGridComponent } from './lib/explorer-entity-data-grid.component';
import { MjIsaRelatedCardComponent } from './lib/isa-related-panel/isa-related-card.component';
import { MjIsaRelatedPanelComponent } from './lib/isa-related-panel/isa-related-panel.component';
import { FormPanelSlotComponent } from './lib/panel-slot/form-panel-slot.component';
import { FormFieldPanelSlotComponent } from './lib/panel-slot/form-field-panel-slot.component';
import { FormContributionsComponent } from './lib/panel-slot/form-contributions.component';
import { RelatedEntityGridPanelComponent } from './lib/panel-slot/related-entity-grid-panel.component';
import { RecordChangesModule } from '@memberjunction/ng-record-changes';
import { ListManagementModule } from '@memberjunction/ng-list-management';
import { EntityViewerModule } from '@memberjunction/ng-entity-viewer';
import { RecordTagsModule } from '@memberjunction/ng-record-tags';
import { FileStorageModule } from '@memberjunction/ng-file-storage';
import { MJReactModule } from '@memberjunction/ng-react';
import { MarkdownModule } from '@memberjunction/ng-markdown';
import { CodeEditorModule } from '@memberjunction/ng-code-editor';
import { HtmlEditorComponent } from '@memberjunction/ng-html-editor';
import { MJSafeRichHtmlPipe, SharedGenericModule } from '@memberjunction/ng-shared-generic';
import { MJEmptyStateComponent, MJAlertComponent, MJButtonDirective, MJViewToggleComponent, MjIconPickerComponent, MJBottomSheetComponent, MJConfirmDialogComponent } from '@memberjunction/ng-ui-components';
import { InteractiveFormComponent } from './lib/interactive-form/interactive-form.component';
import { InteractiveFormPanelComponent } from './lib/interactive-form/interactive-form-panel.component';
import { MjEntityFormHostComponent } from './lib/host/entity-form-host.component';
import { MjFormPlacementDialogComponent } from './lib/apply/form-placement-dialog.component';
import { MjFormPlacementPreviewComponent } from './lib/apply/form-placement-preview.component';
import { PlacementPreviewPanelComponent } from './lib/panel-slot/placement-preview-panel.component';
import { RecordCloneSlideInComponent } from '@memberjunction/ng-record-clone';
import { MjRecordLinksComponent } from './lib/links/record-links.component';
import { MjRecordLinksDrawerComponent } from './lib/links/record-links-drawer.component';
import { MjRecordLinkDirective } from './lib/links/record-link.directive';
import { MjRecordLinkComponent } from './lib/links/record-link.component';
import { MjRecordPreviewPopoverComponent } from './lib/preview-popover/record-preview-popover.component';
import { MjRecordCommentsComponent } from './lib/comments/record-comments.component';
import { MjCommentCardDriverHostComponent } from './lib/comments/comment-card-driver-host.component';
import { FieldSuggestionCardComponent } from './lib/comments/field-suggestion-card.component';
import { CommentComposerComponent } from './lib/comments/unified-comment-composer/comment-composer.component';
import { CommentMentionTextComponent } from './lib/comments/unified-comment-composer/comment-mention-text.component';
import { MjInlineLinkChipComponent } from './lib/inline-links/inline-link-chip.component';
import { MjInlineLinkTextComponent } from './lib/inline-links/inline-link-text.component';
import { MjInlineLinkEditorComponent } from './lib/inline-links/inline-link-editor.component';
import { MjInlineLinkPickerComponent } from './lib/inline-links/inline-link-picker.component';
import { MjFoldedSubtypeSectionComponent } from './lib/subtype-ui-driver/folded-subtype-section.component';
import { MjFieldOverrideBadgeComponent } from './lib/metadata-overrides/field-override-badge.component';
import {
  RichRecordInspectorDrawerComponent,
  LoadRichRecordInspectorDrawer,
} from './lib/record-inspector-drawer/rich-record-inspector-drawer.component';

LoadRichRecordInspectorDrawer();

/**
 * BaseFormsModule - Form components and base classes for rendering and editing MemberJunction entity records.
 *
 * Provides:
 * - **MjRecordFormContainerComponent** (`<mj-record-form-container>`): Top-level container
 *   with sticky toolbar, section state management, and content slots.
 * - **MjFormToolbarComponent** (`<mj-form-toolbar>`): Configurable toolbar with read/edit mode
 *   actions, IS-A hierarchy breadcrumb, section controls, and inline delete dialog.
 * - **MjCollapsiblePanelComponent** (`<mj-collapsible-panel>`): Collapsible section with
 *   drag-to-reorder, search filtering, and inherited/related variants.
 * - **MjFormFieldComponent** (`<mj-form-field>`): Entity field renderer with clean read-only
 *   display and modern edit-mode inputs (native HTML with custom select and autocomplete).
 * - **SectionLoaderComponent** (`<mj-form-section>`): Dynamic section loader via ClassFactory.
 * - **ExplorerEntityDataGridComponent** (`<mj-explorer-entity-data-grid>`): Data grid wrapper
 *   for related entity sections with Navigate event support.
 *
 * All navigation actions are emitted as events via {@link FormNavigationEvent}.
 * The host application subscribes and maps to its own routing system.
 */
@NgModule({
  declarations: [
    MjFormToolbarComponent,
    MjFormFieldComponent,
    MjCollapsiblePanelComponent,
    MjRecordFormContainerComponent,
    MjSectionManagerComponent,
    MjPanelManagerComponent,
    SectionLoaderComponent,
    ExplorerEntityDataGridComponent,
    MjIsaRelatedCardComponent,
    MjIsaRelatedPanelComponent,
    FormPanelSlotComponent,
    FormFieldPanelSlotComponent,
    FormContributionsComponent,
    RelatedEntityGridPanelComponent,
    InteractiveFormComponent,
    InteractiveFormPanelComponent,
    MjEntityFormHostComponent,
    MjFormPlacementDialogComponent,
    MjFormPlacementPreviewComponent,
    PlacementPreviewPanelComponent,
    MjRecordLinksComponent,
    MjRecordLinksDrawerComponent,
    MjRecordLinkDirective,
    MjRecordLinkComponent,
    MjRecordPreviewPopoverComponent,
    MjRecordCommentsComponent,
    MjCommentCardDriverHostComponent,
    FieldSuggestionCardComponent,
    MjFoldedSubtypeSectionComponent,
    MjFieldOverrideBadgeComponent,
    RichRecordInspectorDrawerComponent
  ],
  imports: [
    CommonModule,
    FormsModule,
    MJEmptyStateComponent,
    MJAlertComponent,
    MJButtonDirective,
    MJViewToggleComponent,
    RecordChangesModule,
    ListManagementModule,
    EntityViewerModule,
    RecordTagsModule,
    FileStorageModule,
    MJReactModule,
    MarkdownModule,
    CodeEditorModule,
    HtmlEditorComponent,
    MJSafeRichHtmlPipe,
    SharedGenericModule,
    MJButtonDirective,
    MjIconPickerComponent,
    MJBottomSheetComponent,
    MJConfirmDialogComponent,
    RecordCloneSlideInComponent,
    CommentComposerComponent,
    CommentMentionTextComponent,
    MjInlineLinkChipComponent,
    MjInlineLinkTextComponent,
    MjInlineLinkEditorComponent,
    MjInlineLinkPickerComponent
  ],
  exports: [
    MjFormToolbarComponent,
    MjFormFieldComponent,
    MjCollapsiblePanelComponent,
    MjRecordFormContainerComponent,
    MjSectionManagerComponent,
    MjPanelManagerComponent,
    SectionLoaderComponent,
    ExplorerEntityDataGridComponent,
    MjIsaRelatedCardComponent,
    MjIsaRelatedPanelComponent,
    FormPanelSlotComponent,
    FormFieldPanelSlotComponent,
    FormContributionsComponent,
    RelatedEntityGridPanelComponent,
    InteractiveFormComponent,
    InteractiveFormPanelComponent,
    MjEntityFormHostComponent,
    MjFormPlacementDialogComponent,
    MjFormPlacementPreviewComponent,
    PlacementPreviewPanelComponent,
    MjRecordLinksComponent,
    MjRecordLinksDrawerComponent,
    MjRecordLinkDirective,
    MjRecordLinkComponent,
    MjRecordPreviewPopoverComponent,
    MjRecordCommentsComponent,
    MjCommentCardDriverHostComponent,
    FieldSuggestionCardComponent,
    MjFoldedSubtypeSectionComponent,
    MjFieldOverrideBadgeComponent,
    RichRecordInspectorDrawerComponent,
    CommentComposerComponent,
    CommentMentionTextComponent,
    MjInlineLinkChipComponent,
    MjInlineLinkTextComponent,
    MjInlineLinkEditorComponent,
    MjInlineLinkPickerComponent
  ]
})
export class BaseFormsModule { }

import { Component, EventEmitter, Input, Output } from '@angular/core';
import type { CompositeKey, IMetadataProvider } from '@memberjunction/core';
import type { FrozenBlockSnapshot, MJArtifactVersionEntity, MJUserViewEntityExtended } from '@memberjunction/core-entities';
import type { BuiltInViewTypeName, EmbedContractSpec, EmbedDisplayMode } from '@memberjunction/viewing-core';
import type { EmbedChrome, PreparedMediaPlayback } from '@memberjunction/artifacts-core';
import type { EmbedOpenInTabEvent, EmbedViewerCompletion } from './artifact-embed-frame.component';
import type {
  UniversalEmbedCatalogItem,
  UniversalEmbedPickerTab,
  UniversalEmbedSelectionEvent,
} from '../universal-embed-picker/universal-embed-picker.component';
import type { NavigationRequest } from '../base-artifact-viewer.component';

@Component({
  standalone: true,
  selector: 'mj-artifact-embed-frame',
  template: `<div
    class="stub-artifact-embed-frame"
    data-testid="stub-artifact-embed-frame"
    [attr.data-source-kind]="Spec?.SourceKind || ''"
    [attr.data-display-mode]="PresentationMode ? 'snapshot' : Spec?.DisplayMode || ''"
    [attr.data-presentation-mode]="PresentationMode"
  ></div>`,
})
export class StubArtifactEmbedFrameComponent {
  @Input() RefreshTrigger = 0;
  @Output() ViewerCompleted = new EventEmitter<EmbedViewerCompletion>();
  @Output() LiveDataCompleted = this.ViewerCompleted;
  @Input() Provider: IMetadataProvider | null = null;
  @Input() Spec: EmbedContractSpec | null = null;
  @Input() EntityName: string | null = null;
  @Input() ViewEntity: MJUserViewEntityExtended | null = null;
  @Input() ExtraFilter: string | null = null;
  @Input() ArtifactVersion: MJArtifactVersionEntity | null = null;
  @Input() ArtifactTypeName: string | null = null;
  @Input() DriverClass: string | null = null;
  @Input() FrozenSnapshot: FrozenBlockSnapshot | null = null;
  @Input() SnapshotVerified: boolean | null = null;
  @Input() PresentationMode = false;
  @Input() EmbedChrome: EmbedChrome | null = null;
  @Input() DefaultEmbedChrome: EmbedChrome = 'full';
  @Input() PreparedMedia: PreparedMediaPlayback | null = null;
  @Output() EmbedChromeChanged = new EventEmitter<EmbedChrome>();
  @Input() public IsSlideSlot = false;
  @Input() Editable = false;
  @Input() ShowHeader = true;
  @Input() ShowSnapshotBar = true;
  @Input() Compact = false;
  @Input() AncestorArtifactIDs: ReadonlySet<string> | null = null;
  @Input() QueryParameters: Record<string, string | number | boolean | null> | null = null;
  @Output() RefreshRequested = new EventEmitter<void>();
  @Output() DisplayModeChanged = new EventEmitter<EmbedDisplayMode>();
  @Output() ViewTypeOverrideChanged = new EventEmitter<BuiltInViewTypeName | null>();
  @Output() OpenInTabRequested = new EventEmitter<EmbedOpenInTabEvent>();
  @Output() RemoveRequested = new EventEmitter<void>();
  @Output() FreezeRequested = new EventEmitter<void>();
  @Output() OpenEntityRecord = new EventEmitter<{ entityName: string; compositeKey: CompositeKey }>();
  @Output() NavigationRequested = new EventEmitter<NavigationRequest>();
  @Output() ContentCommitted = new EventEmitter<string>();
}

@Component({
  standalone: true,
  selector: 'mj-universal-embed-picker',
  template: `@if (Visible) { <div class="stub-universal-embed-picker" data-testid="stub-universal-embed-picker"></div> }`,
})
export class StubUniversalEmbedPickerComponent {
  @Input() Provider: IMetadataProvider | null = null;
  @Input() Visible = false;
  @Input() AllowedTabs: ReadonlyArray<UniversalEmbedPickerTab> | null = null;
  @Input() InitialTab: UniversalEmbedPickerTab = 'user_views';
  @Input() ExcludeArtifactIDs: ReadonlySet<string> | null = null;
  @Input() CatalogItems: UniversalEmbedCatalogItem[] | null = null;
  @Input() Title = '';
  @Output() EmbedSelected = new EventEmitter<UniversalEmbedSelectionEvent>();
  @Output() Cancelled = new EventEmitter<void>();
}

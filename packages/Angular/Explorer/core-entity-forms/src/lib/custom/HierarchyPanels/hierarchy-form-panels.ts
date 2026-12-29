import { Component, ChangeDetectionStrategy, Directive } from '@angular/core';
import { CommonModule } from '@angular/common';
import { BaseEntity } from '@memberjunction/core';
import {
  AreHierarchyGroupDescriptorsEqual,
  type HierarchyGroupDescriptor,
} from '@memberjunction/display-core';
import { RegisterClassEx } from '@memberjunction/global';
import { BaseFormPanel, BaseFormsModule, FormNavigationEvent } from '@memberjunction/ng-base-forms';
import {
  HierarchyTreeComponent,
  type HierarchyTreeConfig,
  type HierarchyTreeOrientation,
} from '@memberjunction/ng-hierarchy-tree';
import {
  UserInfoEngine,
  MJAIAgentCategoryEntity,
  MJAIPromptCategoryEntity,
  MJActionCategoryEntity,
  MJDashboardCategoryEntity,
  MJQueryCategoryEntity,
  MJTagEntity,
  MJProjectEntity,
  MJContentItemEntity,
  MJFileCategoryEntity,
  MJListCategoryEntity,
  MJRecordProcessCategoryEntity,
  MJSkillEntity,
  MJTemplateCategoryEntity,
  MJTestSuiteEntity,
  MJUserViewCategoryEntity,
} from '@memberjunction/core-entities';

const HIERARCHY_PANEL_STYLES = [
  `:host { display: flex; flex-direction: column; width: 100%; height: 100%; min-height: 640px; min-height: calc(100vh - 280px); flex: 1; margin-bottom: 20px; }`,
];

const EMPTY_HIERARCHY_GROUPS: HierarchyGroupDescriptor[] = [];
Object.freeze(EMPTY_HIERARCHY_GROUPS);

/**
 * Shared base class for all 15 hierarchy entity form panels.
 * Wires the upgraded upstream L2A `<mj-hierarchy-tree>` (backed by pure L1A
 * `<mj-hierarchy-canvas>`) with per-entity zoom & orientation persistence via
 * `UserInfoEngine.Instance` and unified record navigation.
 */
@Directive()
export abstract class BaseHierarchyFormPanel<TRecord extends BaseEntity> extends BaseFormPanel<TRecord> {
  private cachedTreeConfig: HierarchyTreeConfig | null = null;
  private cachedRecordId: string | null = null;
  private cachedBuiltGroups: HierarchyGroupDescriptor[] | null = null;
  private cachedGroupsRecordId: string | null = null;
  private cachedInitialZoomLevel: number | undefined = undefined;
  private cachedZoomRecordId: string | null = null;
  private hasLoadedInitialZoom = false;
  private explicitGroups: HierarchyGroupDescriptor[] = EMPTY_HIERARCHY_GROUPS;

  /** Explicit host-supplied Department/Division group descriptors (never inferred from label text). */
  public get HierarchyGroups(): HierarchyGroupDescriptor[] {
    if (this.explicitGroups.length > 0) {
      return this.explicitGroups;
    }
    const recId = this.currentRecordKey();
    if (this.cachedBuiltGroups === null || this.cachedGroupsRecordId !== recId) {
      this.cachedGroupsRecordId = recId;
      const built = this.BuildHierarchyGroups();
      this.cachedBuiltGroups = built.length > 0 ? built : EMPTY_HIERARCHY_GROUPS;
    }
    return this.cachedBuiltGroups;
  }

  /** Binds explicit Department/Division group descriptors onto the embedded `<mj-hierarchy-tree>`. */
  public SetExplicitGroups(groups: readonly HierarchyGroupDescriptor[]): void {
    const next = Array.isArray(groups) && groups.length > 0 ? [...groups] : EMPTY_HIERARCHY_GROUPS;
    if (AreHierarchyGroupDescriptorsEqual(this.explicitGroups, next)) {
      return;
    }
    this.explicitGroups = next;
  }

  /** Protected extension point for subclasses with explicit domain group metadata. */
  protected BuildHierarchyGroups(): HierarchyGroupDescriptor[] {
    return EMPTY_HIERARCHY_GROUPS;
  }

  public get treeConfig(): HierarchyTreeConfig {
    const recId = this.currentRecordKey();
    if (!this.cachedTreeConfig || this.cachedRecordId !== recId) {
      this.cachedRecordId = recId;
      this.cachedTreeConfig = {
        ...this.buildTreeConfig(),
        Orientation: this.persistedOrientation,
      };
    }
    return this.cachedTreeConfig;
  }

  protected abstract buildTreeConfig(): HierarchyTreeConfig;

  protected get settingKey(): string {
    const entityName = this.Record?.EntityInfo?.Name || this.cachedTreeConfig?.EntityName || 'default';
    const sanitized = entityName.toLowerCase().replace(/[^a-z0-9_]/g, '_');
    return `mj.hierarchyTree.zoom.${sanitized}`;
  }

  protected get orientationSettingKey(): string {
    const entityName = this.Record?.EntityInfo?.Name || this.cachedTreeConfig?.EntityName || 'default';
    const sanitized = entityName.toLowerCase().replace(/[^a-z0-9_]/g, '_');
    return `mj.hierarchyTree.orientation.${sanitized}`;
  }

  /** Reads persisted zoom once per record so live wheel/trackpad zoom never feeds rounded values back into the canvas. */
  public get persistedZoomLevel(): number | undefined {
    const recId = this.currentRecordKey();
    if (!this.hasLoadedInitialZoom || this.cachedZoomRecordId !== recId) {
      this.cachedZoomRecordId = recId;
      this.hasLoadedInitialZoom = true;
      const raw = UserInfoEngine.Instance.GetSetting(this.settingKey);
      const parsed = raw ? parseFloat(raw) : NaN;
      this.cachedInitialZoomLevel = Number.isFinite(parsed) ? parsed : undefined;
    }
    return this.cachedInitialZoomLevel;
  }

  public get persistedOrientation(): HierarchyTreeOrientation {
    const raw = UserInfoEngine.Instance.GetSetting(this.orientationSettingKey);
    if (raw === 'top-to-bottom' || raw === 'left-to-right' || raw === 'radial') {
      return raw;
    }
    return 'top-to-bottom';
  }

  public onZoomChange(zoom: number): void {
    UserInfoEngine.Instance.SetSettingDebounced(this.settingKey, zoom.toFixed(2));
  }

  public onOrientationChange(orientation: HierarchyTreeOrientation): void {
    UserInfoEngine.Instance.SetSettingDebounced(this.orientationSettingKey, orientation);
    if (this.cachedTreeConfig) {
      this.cachedTreeConfig = { ...this.cachedTreeConfig, Orientation: orientation };
    }
  }

  public onNavigate(event: FormNavigationEvent): void {
    if (this.FormComponent?.OnFormNavigate) {
      this.FormComponent.OnFormNavigate(event);
    }
  }

  private currentRecordKey(): string | null {
    return this.Record?.PrimaryKey ? this.Record.PrimaryKey.ToString() : null;
  }
}

function buildPanelConfig(
  entityName: string,
  parentField: string,
  defaultIcon: string,
  defaultColor: string,
  activeRecordId?: string,
): HierarchyTreeConfig {
  return {
    EntityName: entityName,
    ParentField: parentField,
    SubtitleField: 'Description',
    DefaultIcon: defaultIcon,
    DefaultColor: defaultColor,
    ActiveRecordID: activeRecordId,
    Height: '100%',
    MinHeight: '640px',
    ShowSearch: true,
    ShowToolbar: true,
    NavigateOnNodeClick: true,
  };
}

// ============================================================================
// 1. AI Agent Categories
// ============================================================================
@RegisterClassEx(BaseFormPanel, {
  key: 'form-panel:AI Agent Categories:hierarchy',
  metadata: {
    entity: 'MJ: AI Agent Categories',
    slot: 'after-related',
    sortKey: 50,
    relatedEntity: 'MJ: AI Agent Categories',
    relatedJoinField: 'ParentID',
  },
})
@Component({
  selector: 'mj-ai-agent-category-hierarchy-panel',
  standalone: true,
  imports: [CommonModule, BaseFormsModule, HierarchyTreeComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mj-collapsible-panel SectionKey="agentCategoryHierarchy" [Order]="DisplayOrder" SectionName="Hierarchy" Icon="fa-solid fa-sitemap" Variant="related-entity" [Form]="FormComponent" [FormContext]="FormContext" [DefaultExpanded]="true">
      @if (Record.IsSaved) {
        <mj-hierarchy-tree [Config]="treeConfig" [Groups]="HierarchyGroups" [ZoomLevel]="persistedZoomLevel" (ZoomChange)="onZoomChange($event)" (OrientationChange)="onOrientationChange($event)" (Navigate)="onNavigate($event)"></mj-hierarchy-tree>
      }
    </mj-collapsible-panel>
  `,
  styles: HIERARCHY_PANEL_STYLES,
})
export class AIAgentCategoryHierarchyPanel extends BaseHierarchyFormPanel<MJAIAgentCategoryEntity> {
  protected buildTreeConfig(): HierarchyTreeConfig {
    return buildPanelConfig('MJ: AI Agent Categories', 'ParentID', 'fa-solid fa-robot', 'var(--mj-brand-primary)', this.Record?.ID || undefined);
  }
}

// ============================================================================
// 2. AI Prompt Categories
// ============================================================================
@RegisterClassEx(BaseFormPanel, {
  key: 'form-panel:AI Prompt Categories:hierarchy',
  metadata: {
    entity: 'MJ: AI Prompt Categories',
    slot: 'after-related',
    sortKey: 50,
    relatedEntity: 'MJ: AI Prompt Categories',
    relatedJoinField: 'ParentID',
  },
})
@Component({
  selector: 'mj-ai-prompt-category-hierarchy-panel',
  standalone: true,
  imports: [CommonModule, BaseFormsModule, HierarchyTreeComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mj-collapsible-panel SectionKey="promptCategoryHierarchy" [Order]="DisplayOrder" SectionName="Hierarchy" Icon="fa-solid fa-sitemap" Variant="related-entity" [Form]="FormComponent" [FormContext]="FormContext" [DefaultExpanded]="true">
      @if (Record.IsSaved) {
        <mj-hierarchy-tree [Config]="treeConfig" [Groups]="HierarchyGroups" [ZoomLevel]="persistedZoomLevel" (ZoomChange)="onZoomChange($event)" (OrientationChange)="onOrientationChange($event)" (Navigate)="onNavigate($event)"></mj-hierarchy-tree>
      }
    </mj-collapsible-panel>
  `,
  styles: HIERARCHY_PANEL_STYLES,
})
export class AIPromptCategoryHierarchyPanel extends BaseHierarchyFormPanel<MJAIPromptCategoryEntity> {
  protected buildTreeConfig(): HierarchyTreeConfig {
    return buildPanelConfig('MJ: AI Prompt Categories', 'ParentID', 'fa-solid fa-wand-magic-sparkles', 'var(--mj-text-violet)', this.Record?.ID || undefined);
  }
}

// ============================================================================
// 3. Action Categories
// ============================================================================
@RegisterClassEx(BaseFormPanel, {
  key: 'form-panel:Action Categories:hierarchy',
  metadata: {
    entity: 'MJ: Action Categories',
    slot: 'after-related',
    sortKey: 50,
    relatedEntity: 'MJ: Action Categories',
    relatedJoinField: 'ParentID',
  },
})
@Component({
  selector: 'mj-action-category-hierarchy-panel',
  standalone: true,
  imports: [CommonModule, BaseFormsModule, HierarchyTreeComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mj-collapsible-panel SectionKey="actionCategoryHierarchy" [Order]="DisplayOrder" SectionName="Hierarchy" Icon="fa-solid fa-sitemap" Variant="related-entity" [Form]="FormComponent" [FormContext]="FormContext" [DefaultExpanded]="true">
      @if (Record.IsSaved) {
        <mj-hierarchy-tree [Config]="treeConfig" [Groups]="HierarchyGroups" [ZoomLevel]="persistedZoomLevel" (ZoomChange)="onZoomChange($event)" (OrientationChange)="onOrientationChange($event)" (Navigate)="onNavigate($event)"></mj-hierarchy-tree>
      }
    </mj-collapsible-panel>
  `,
  styles: HIERARCHY_PANEL_STYLES,
})
export class ActionCategoryHierarchyPanel extends BaseHierarchyFormPanel<MJActionCategoryEntity> {
  protected buildTreeConfig(): HierarchyTreeConfig {
    return buildPanelConfig('MJ: Action Categories', 'ParentID', 'fa-solid fa-bolt', 'var(--mj-status-warning)', this.Record?.ID || undefined);
  }
}

// ============================================================================
// 4. Dashboard Categories
// ============================================================================
@RegisterClassEx(BaseFormPanel, {
  key: 'form-panel:Dashboard Categories:hierarchy',
  metadata: {
    entity: 'MJ: Dashboard Categories',
    slot: 'after-related',
    sortKey: 50,
    relatedEntity: 'MJ: Dashboard Categories',
    relatedJoinField: 'ParentID',
  },
})
@Component({
  selector: 'mj-dashboard-category-hierarchy-panel',
  standalone: true,
  imports: [CommonModule, BaseFormsModule, HierarchyTreeComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mj-collapsible-panel SectionKey="dashboardCategoryHierarchy" [Order]="DisplayOrder" SectionName="Hierarchy" Icon="fa-solid fa-sitemap" Variant="related-entity" [Form]="FormComponent" [FormContext]="FormContext" [DefaultExpanded]="true">
      @if (Record.IsSaved) {
        <mj-hierarchy-tree [Config]="treeConfig" [Groups]="HierarchyGroups" [ZoomLevel]="persistedZoomLevel" (ZoomChange)="onZoomChange($event)" (OrientationChange)="onOrientationChange($event)" (Navigate)="onNavigate($event)"></mj-hierarchy-tree>
      }
    </mj-collapsible-panel>
  `,
  styles: HIERARCHY_PANEL_STYLES,
})
export class DashboardCategoryHierarchyPanel extends BaseHierarchyFormPanel<MJDashboardCategoryEntity> {
  protected buildTreeConfig(): HierarchyTreeConfig {
    return buildPanelConfig('MJ: Dashboard Categories', 'ParentID', 'fa-solid fa-chart-pie', 'var(--mj-status-info)', this.Record?.ID || undefined);
  }
}

// ============================================================================
// 5. Query Categories
// ============================================================================
@RegisterClassEx(BaseFormPanel, {
  key: 'form-panel:Query Categories:hierarchy',
  metadata: {
    entity: 'MJ: Query Categories',
    slot: 'after-related',
    sortKey: 50,
    relatedEntity: 'MJ: Query Categories',
    relatedJoinField: 'ParentID',
  },
})
@Component({
  selector: 'mj-query-category-hierarchy-panel',
  standalone: true,
  imports: [CommonModule, BaseFormsModule, HierarchyTreeComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mj-collapsible-panel SectionKey="queryCategoryHierarchy" [Order]="DisplayOrder" SectionName="Hierarchy" Icon="fa-solid fa-sitemap" Variant="related-entity" [Form]="FormComponent" [FormContext]="FormContext" [DefaultExpanded]="true">
      @if (Record.IsSaved) {
        <mj-hierarchy-tree [Config]="treeConfig" [Groups]="HierarchyGroups" [ZoomLevel]="persistedZoomLevel" (ZoomChange)="onZoomChange($event)" (OrientationChange)="onOrientationChange($event)" (Navigate)="onNavigate($event)"></mj-hierarchy-tree>
      }
    </mj-collapsible-panel>
  `,
  styles: HIERARCHY_PANEL_STYLES,
})
export class QueryCategoryHierarchyPanel extends BaseHierarchyFormPanel<MJQueryCategoryEntity> {
  protected buildTreeConfig(): HierarchyTreeConfig {
    return buildPanelConfig('MJ: Query Categories', 'ParentID', 'fa-solid fa-database', 'var(--mj-status-success)', this.Record?.ID || undefined);
  }
}

// ============================================================================
// 6. Tags
// ============================================================================
@RegisterClassEx(BaseFormPanel, {
  key: 'form-panel:Tags:hierarchy',
  metadata: {
    entity: 'MJ: Tags',
    slot: 'after-related',
    sortKey: 50,
    relatedEntity: 'MJ: Tags',
    relatedJoinField: 'ParentID',
  },
})
@Component({
  selector: 'mj-tag-hierarchy-panel',
  standalone: true,
  imports: [CommonModule, BaseFormsModule, HierarchyTreeComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mj-collapsible-panel SectionKey="tagHierarchy" [Order]="DisplayOrder" SectionName="Hierarchy" Icon="fa-solid fa-sitemap" Variant="related-entity" [Form]="FormComponent" [FormContext]="FormContext" [DefaultExpanded]="true">
      @if (Record.IsSaved) {
        <mj-hierarchy-tree [Config]="treeConfig" [Groups]="HierarchyGroups" [ZoomLevel]="persistedZoomLevel" (ZoomChange)="onZoomChange($event)" (OrientationChange)="onOrientationChange($event)" (Navigate)="onNavigate($event)"></mj-hierarchy-tree>
      }
    </mj-collapsible-panel>
  `,
  styles: HIERARCHY_PANEL_STYLES,
})
export class TagHierarchyPanel extends BaseHierarchyFormPanel<MJTagEntity> {
  protected buildTreeConfig(): HierarchyTreeConfig {
    return buildPanelConfig('MJ: Tags', 'ParentID', 'fa-solid fa-tag', 'var(--mj-brand-primary)', this.Record?.ID || undefined);
  }
}

// ============================================================================
// 7. Projects (WBS / Subprojects)
// ============================================================================
@RegisterClassEx(BaseFormPanel, {
  key: 'form-panel:Projects:hierarchy',
  metadata: {
    entity: 'MJ: Projects',
    slot: 'after-related',
    sortKey: 50,
    relatedEntity: 'MJ: Projects',
    relatedJoinField: 'ParentID',
  },
})
@Component({
  selector: 'mj-project-hierarchy-panel',
  standalone: true,
  imports: [CommonModule, BaseFormsModule, HierarchyTreeComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mj-collapsible-panel SectionKey="projectHierarchy" [Order]="DisplayOrder" SectionName="Hierarchy" Icon="fa-solid fa-sitemap" Variant="related-entity" [Form]="FormComponent" [FormContext]="FormContext" [DefaultExpanded]="true">
      @if (Record.IsSaved) {
        <mj-hierarchy-tree [Config]="treeConfig" [Groups]="HierarchyGroups" [ZoomLevel]="persistedZoomLevel" (ZoomChange)="onZoomChange($event)" (OrientationChange)="onOrientationChange($event)" (Navigate)="onNavigate($event)"></mj-hierarchy-tree>
      }
    </mj-collapsible-panel>
  `,
  styles: HIERARCHY_PANEL_STYLES,
})
export class ProjectHierarchyPanel extends BaseHierarchyFormPanel<MJProjectEntity> {
  protected buildTreeConfig(): HierarchyTreeConfig {
    return buildPanelConfig('MJ: Projects', 'ParentID', 'fa-solid fa-diagram-project', 'var(--mj-status-info)', this.Record?.ID || undefined);
  }
}

// ============================================================================
// 8. Content Items
// ============================================================================
@RegisterClassEx(BaseFormPanel, {
  key: 'form-panel:Content Items:hierarchy',
  metadata: {
    entity: 'MJ: Content Items',
    slot: 'after-related',
    sortKey: 50,
    relatedEntity: 'MJ: Content Items',
    relatedJoinField: 'ParentID',
  },
})
@Component({
  selector: 'mj-content-item-hierarchy-panel',
  standalone: true,
  imports: [CommonModule, BaseFormsModule, HierarchyTreeComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mj-collapsible-panel SectionKey="contentItemHierarchy" [Order]="DisplayOrder" SectionName="Hierarchy" Icon="fa-solid fa-sitemap" Variant="related-entity" [Form]="FormComponent" [FormContext]="FormContext" [DefaultExpanded]="true">
      @if (Record.IsSaved) {
        <mj-hierarchy-tree [Config]="treeConfig" [Groups]="HierarchyGroups" [ZoomLevel]="persistedZoomLevel" (ZoomChange)="onZoomChange($event)" (OrientationChange)="onOrientationChange($event)" (Navigate)="onNavigate($event)"></mj-hierarchy-tree>
      }
    </mj-collapsible-panel>
  `,
  styles: HIERARCHY_PANEL_STYLES,
})
export class ContentItemHierarchyPanel extends BaseHierarchyFormPanel<MJContentItemEntity> {
  protected buildTreeConfig(): HierarchyTreeConfig {
    return buildPanelConfig('MJ: Content Items', 'ParentID', 'fa-solid fa-newspaper', 'var(--mj-status-success)', this.Record?.ID || undefined);
  }
}

// ============================================================================
// 9. File Categories
// ============================================================================
@RegisterClassEx(BaseFormPanel, {
  key: 'form-panel:File Categories:hierarchy',
  metadata: {
    entity: 'MJ: File Categories',
    slot: 'after-related',
    sortKey: 50,
    relatedEntity: 'MJ: File Categories',
    relatedJoinField: 'ParentID',
  },
})
@Component({
  selector: 'mj-file-category-hierarchy-panel',
  standalone: true,
  imports: [CommonModule, BaseFormsModule, HierarchyTreeComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mj-collapsible-panel SectionKey="fileCategoryHierarchy" [Order]="DisplayOrder" SectionName="Hierarchy" Icon="fa-solid fa-sitemap" Variant="related-entity" [Form]="FormComponent" [FormContext]="FormContext" [DefaultExpanded]="true">
      @if (Record.IsSaved) {
        <mj-hierarchy-tree [Config]="treeConfig" [Groups]="HierarchyGroups" [ZoomLevel]="persistedZoomLevel" (ZoomChange)="onZoomChange($event)" (OrientationChange)="onOrientationChange($event)" (Navigate)="onNavigate($event)"></mj-hierarchy-tree>
      }
    </mj-collapsible-panel>
  `,
  styles: HIERARCHY_PANEL_STYLES,
})
export class FileCategoryHierarchyPanel extends BaseHierarchyFormPanel<MJFileCategoryEntity> {
  protected buildTreeConfig(): HierarchyTreeConfig {
    return buildPanelConfig('MJ: File Categories', 'ParentID', 'fa-solid fa-folder-tree', 'var(--mj-status-info)', this.Record?.ID || undefined);
  }
}

// ============================================================================
// 10. List Categories
// ============================================================================
@RegisterClassEx(BaseFormPanel, {
  key: 'form-panel:List Categories:hierarchy',
  metadata: {
    entity: 'MJ: List Categories',
    slot: 'after-related',
    sortKey: 50,
    relatedEntity: 'MJ: List Categories',
    relatedJoinField: 'ParentID',
  },
})
@Component({
  selector: 'mj-list-category-hierarchy-panel',
  standalone: true,
  imports: [CommonModule, BaseFormsModule, HierarchyTreeComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mj-collapsible-panel SectionKey="listCategoryHierarchy" [Order]="DisplayOrder" SectionName="Hierarchy" Icon="fa-solid fa-sitemap" Variant="related-entity" [Form]="FormComponent" [FormContext]="FormContext" [DefaultExpanded]="true">
      @if (Record.IsSaved) {
        <mj-hierarchy-tree [Config]="treeConfig" [Groups]="HierarchyGroups" [ZoomLevel]="persistedZoomLevel" (ZoomChange)="onZoomChange($event)" (OrientationChange)="onOrientationChange($event)" (Navigate)="onNavigate($event)"></mj-hierarchy-tree>
      }
    </mj-collapsible-panel>
  `,
  styles: HIERARCHY_PANEL_STYLES,
})
export class ListCategoryHierarchyPanel extends BaseHierarchyFormPanel<MJListCategoryEntity> {
  protected buildTreeConfig(): HierarchyTreeConfig {
    return buildPanelConfig('MJ: List Categories', 'ParentID', 'fa-solid fa-list-check', 'var(--mj-status-success)', this.Record?.ID || undefined);
  }
}

// ============================================================================
// 11. Record Process Categories
// ============================================================================
@RegisterClassEx(BaseFormPanel, {
  key: 'form-panel:Record Process Categories:hierarchy',
  metadata: {
    entity: 'MJ: Record Process Categories',
    slot: 'after-related',
    sortKey: 50,
    relatedEntity: 'MJ: Record Process Categories',
    relatedJoinField: 'ParentID',
  },
})
@Component({
  selector: 'mj-record-process-category-hierarchy-panel',
  standalone: true,
  imports: [CommonModule, BaseFormsModule, HierarchyTreeComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mj-collapsible-panel SectionKey="recordProcessCategoryHierarchy" [Order]="DisplayOrder" SectionName="Hierarchy" Icon="fa-solid fa-sitemap" Variant="related-entity" [Form]="FormComponent" [FormContext]="FormContext" [DefaultExpanded]="true">
      @if (Record.IsSaved) {
        <mj-hierarchy-tree [Config]="treeConfig" [Groups]="HierarchyGroups" [ZoomLevel]="persistedZoomLevel" (ZoomChange)="onZoomChange($event)" (OrientationChange)="onOrientationChange($event)" (Navigate)="onNavigate($event)"></mj-hierarchy-tree>
      }
    </mj-collapsible-panel>
  `,
  styles: HIERARCHY_PANEL_STYLES,
})
export class RecordProcessCategoryHierarchyPanel extends BaseHierarchyFormPanel<MJRecordProcessCategoryEntity> {
  protected buildTreeConfig(): HierarchyTreeConfig {
    return buildPanelConfig('MJ: Record Process Categories', 'ParentID', 'fa-solid fa-gears', 'var(--mj-status-warning)', this.Record?.ID || undefined);
  }
}

// ============================================================================
// 12. Skills
// ============================================================================
@RegisterClassEx(BaseFormPanel, {
  key: 'form-panel:Skills:hierarchy',
  metadata: {
    entity: 'MJ: Skills',
    slot: 'after-related',
    sortKey: 50,
    relatedEntity: 'MJ: Skills',
    relatedJoinField: 'ParentID',
  },
})
@Component({
  selector: 'mj-skill-hierarchy-panel',
  standalone: true,
  imports: [CommonModule, BaseFormsModule, HierarchyTreeComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mj-collapsible-panel SectionKey="skillHierarchy" [Order]="DisplayOrder" SectionName="Hierarchy" Icon="fa-solid fa-sitemap" Variant="related-entity" [Form]="FormComponent" [FormContext]="FormContext" [DefaultExpanded]="true">
      @if (Record.IsSaved) {
        <mj-hierarchy-tree [Config]="treeConfig" [Groups]="HierarchyGroups" [ZoomLevel]="persistedZoomLevel" (ZoomChange)="onZoomChange($event)" (OrientationChange)="onOrientationChange($event)" (Navigate)="onNavigate($event)"></mj-hierarchy-tree>
      }
    </mj-collapsible-panel>
  `,
  styles: HIERARCHY_PANEL_STYLES,
})
export class SkillHierarchyPanel extends BaseHierarchyFormPanel<MJSkillEntity> {
  protected buildTreeConfig(): HierarchyTreeConfig {
    return buildPanelConfig('MJ: Skills', 'ParentID', 'fa-solid fa-brain', 'var(--mj-text-violet)', this.Record?.ID || undefined);
  }
}

// ============================================================================
// 13. Template Categories
// ============================================================================
@RegisterClassEx(BaseFormPanel, {
  key: 'form-panel:Template Categories:hierarchy',
  metadata: {
    entity: 'MJ: Template Categories',
    slot: 'after-related',
    sortKey: 50,
    relatedEntity: 'MJ: Template Categories',
    relatedJoinField: 'ParentID',
  },
})
@Component({
  selector: 'mj-template-category-hierarchy-panel',
  standalone: true,
  imports: [CommonModule, BaseFormsModule, HierarchyTreeComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mj-collapsible-panel SectionKey="templateCategoryHierarchy" [Order]="DisplayOrder" SectionName="Hierarchy" Icon="fa-solid fa-sitemap" Variant="related-entity" [Form]="FormComponent" [FormContext]="FormContext" [DefaultExpanded]="true">
      @if (Record.IsSaved) {
        <mj-hierarchy-tree [Config]="treeConfig" [Groups]="HierarchyGroups" [ZoomLevel]="persistedZoomLevel" (ZoomChange)="onZoomChange($event)" (OrientationChange)="onOrientationChange($event)" (Navigate)="onNavigate($event)"></mj-hierarchy-tree>
      }
    </mj-collapsible-panel>
  `,
  styles: HIERARCHY_PANEL_STYLES,
})
export class TemplateCategoryHierarchyPanel extends BaseHierarchyFormPanel<MJTemplateCategoryEntity> {
  protected buildTreeConfig(): HierarchyTreeConfig {
    return buildPanelConfig('MJ: Template Categories', 'ParentID', 'fa-solid fa-file-code', 'var(--mj-status-info)', this.Record?.ID || undefined);
  }
}

// ============================================================================
// 14. Test Suites
// ============================================================================
@RegisterClassEx(BaseFormPanel, {
  key: 'form-panel:Test Suites:hierarchy',
  metadata: {
    entity: 'MJ: Test Suites',
    slot: 'after-related',
    sortKey: 50,
    relatedEntity: 'MJ: Test Suites',
    relatedJoinField: 'ParentSuiteID',
  },
})
@Component({
  selector: 'mj-test-suite-hierarchy-panel',
  standalone: true,
  imports: [CommonModule, BaseFormsModule, HierarchyTreeComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mj-collapsible-panel SectionKey="testSuiteHierarchy" [Order]="DisplayOrder" SectionName="Hierarchy" Icon="fa-solid fa-sitemap" Variant="related-entity" [Form]="FormComponent" [FormContext]="FormContext" [DefaultExpanded]="true">
      @if (Record.IsSaved) {
        <mj-hierarchy-tree [Config]="treeConfig" [Groups]="HierarchyGroups" [ZoomLevel]="persistedZoomLevel" (ZoomChange)="onZoomChange($event)" (OrientationChange)="onOrientationChange($event)" (Navigate)="onNavigate($event)"></mj-hierarchy-tree>
      }
    </mj-collapsible-panel>
  `,
  styles: HIERARCHY_PANEL_STYLES,
})
export class TestSuiteHierarchyPanel extends BaseHierarchyFormPanel<MJTestSuiteEntity> {
  protected buildTreeConfig(): HierarchyTreeConfig {
    return buildPanelConfig('MJ: Test Suites', 'ParentSuiteID', 'fa-solid fa-vial-circle-check', 'var(--mj-status-success)', this.Record?.ID || undefined);
  }
}

// ============================================================================
// 15. User View Categories
// ============================================================================
@RegisterClassEx(BaseFormPanel, {
  key: 'form-panel:User View Categories:hierarchy',
  metadata: {
    entity: 'MJ: User View Categories',
    slot: 'after-related',
    sortKey: 50,
    relatedEntity: 'MJ: User View Categories',
    relatedJoinField: 'ParentID',
  },
})
@Component({
  selector: 'mj-user-view-category-hierarchy-panel',
  standalone: true,
  imports: [CommonModule, BaseFormsModule, HierarchyTreeComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mj-collapsible-panel SectionKey="userViewCategoryHierarchy" [Order]="DisplayOrder" SectionName="Hierarchy" Icon="fa-solid fa-sitemap" Variant="related-entity" [Form]="FormComponent" [FormContext]="FormContext" [DefaultExpanded]="true">
      @if (Record.IsSaved) {
        <mj-hierarchy-tree [Config]="treeConfig" [Groups]="HierarchyGroups" [ZoomLevel]="persistedZoomLevel" (ZoomChange)="onZoomChange($event)" (OrientationChange)="onOrientationChange($event)" (Navigate)="onNavigate($event)"></mj-hierarchy-tree>
      }
    </mj-collapsible-panel>
  `,
  styles: HIERARCHY_PANEL_STYLES,
})
export class UserViewCategoryHierarchyPanel extends BaseHierarchyFormPanel<MJUserViewCategoryEntity> {
  protected buildTreeConfig(): HierarchyTreeConfig {
    return buildPanelConfig('MJ: User View Categories', 'ParentID', 'fa-solid fa-table-list', 'var(--mj-brand-primary)', this.Record?.ID || undefined);
  }
}

/** Array of all 15 hierarchy form panel components for registration and module imports. */
export const HIERARCHY_FORM_PANELS = [
  AIAgentCategoryHierarchyPanel,
  AIPromptCategoryHierarchyPanel,
  ActionCategoryHierarchyPanel,
  DashboardCategoryHierarchyPanel,
  QueryCategoryHierarchyPanel,
  TagHierarchyPanel,
  ProjectHierarchyPanel,
  ContentItemHierarchyPanel,
  FileCategoryHierarchyPanel,
  ListCategoryHierarchyPanel,
  RecordProcessCategoryHierarchyPanel,
  SkillHierarchyPanel,
  TemplateCategoryHierarchyPanel,
  TestSuiteHierarchyPanel,
  UserViewCategoryHierarchyPanel,
];

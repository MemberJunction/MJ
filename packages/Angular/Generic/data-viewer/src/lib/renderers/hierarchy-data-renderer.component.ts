import { ChangeDetectionStrategy, Component } from '@angular/core';
import type { DisplayRecord, HierarchyViewConfigSpec } from '@memberjunction/display-core';
import {
  HierarchyCanvasComponent,
  type AfterHierarchyNodeSelectEventArgs,
  type AfterNodeReparentEventArgs,
  type BeforeHierarchyNodeSelectEventArgs,
  type BeforeNodeReparentEventArgs,
  type HierarchyCanvasNode,
  type HierarchyNodeInteractionEventArgs,
} from '@memberjunction/ng-hierarchy-canvas';
import { DataViewerNodeReparentEventArgs, DataViewerRowEventArgs } from '../contracts/data-viewer.events';
import { FilterVisibleSchemaFields } from '../helpers';
import { BaseDataRendererComponent } from './base-data-renderer.directive';

/** L2A Hierarchy renderer (`HierarchyViewType`) powered by pure L1A `<mj-hierarchy-canvas>`. */
@Component({
  standalone: true,
  selector: 'mj-hierarchy-data-renderer',
  imports: [HierarchyCanvasComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mj-hierarchy-canvas
      [Nodes]="Nodes"
      [Orientation]="Config.orientation ?? 'top-to-bottom'"
      [NodeStyle]="Config.nodeStyle ?? 'card'"
      [InitialExpandDepth]="Config.initialExpandDepth ?? 0"
      [FocusNodeId]="Config.focusRecordId ?? null"
      [SelectedNodeId]="SelectedKeys.length > 0 ? SelectedKeys[0] : null"
      [AllowDragDropReparent]="!ReadOnly && (Config.allowDragDropReparent ?? false) && CanReparent"
      [ShowSearch]="Config.showSearch ?? true"
      [IsLoading]="Loading"
      [AriaLabel]="AriaLabel"
      [AriaLabelledBy]="AriaLabelledBy"
      [Summary]="Summary"
      [HideTableToggle]="HideTableToggle"
      (BeforeNodeSelect)="OnBeforeNodeSelect($event)"
      (AfterNodeSelect)="OnAfterNodeSelect($event)"
      (NodeDoubleClick)="OnNodeDoubleClick($event)"
      (BeforeNodeReparent)="OnBeforeNodeReparent($event)"
      (AfterNodeReparent)="OnAfterNodeReparent($event)">
    </mj-hierarchy-canvas>
  `,
  styles: [`:host { display: block; width: 100%; height: 100%; min-height: 400px; }`],
})
export class HierarchyDataRendererComponent extends BaseDataRendererComponent<HierarchyViewConfigSpec> {
  public readonly ViewTypeName = 'Hierarchy' as const;

  public Nodes: HierarchyCanvasNode<DisplayRecord>[] = [];
  public ActiveParentField = '';

  public get CanReparent(): boolean {
    return this.CanMutateField(this.ActiveParentField);
  }

  protected override OnRendererInputsChanged(): void {
    const fields = FilterVisibleSchemaFields(this.EffectiveSchema);
    const parentField =
      this.Config.parentField ??
      fields.find((f) => f.SemanticRole === 'parent-key')?.Name ??
      this.EffectiveSchema?.Hints?.DefaultParentKeyField ??
      '';
    this.ActiveParentField = parentField;

    const nameField = this.Config.nameField ?? this.TitleField;
    const subtitleField = this.Config.subtitleField;
    const iconField = this.Config.iconField;
    const colorField = this.Config.colorField;

    this.Nodes = this.SafeRows.map((rec, idx) => {
      const rawParent = parentField ? rec[parentField] : null;
      return {
        ID: this.GetRowKey(rec, idx),
        Name: String(rec[nameField] ?? `Node ${idx + 1}`),
        ParentID: rawParent != null && String(rawParent).trim() ? String(rawParent).trim() : null,
        Subtitle: subtitleField && rec[subtitleField] != null ? String(rec[subtitleField]) : undefined,
        Icon: iconField && rec[iconField] != null ? String(rec[iconField]) : undefined,
        Color: colorField && rec[colorField] != null ? String(rec[colorField]) : undefined,
        Data: rec,
      };
    });
  }

  public OnBeforeNodeSelect(args: BeforeHierarchyNodeSelectEventArgs<DisplayRecord, HierarchyCanvasComponent<DisplayRecord>>): void {
    const rec = args.Node?.Data ?? {};
    const key = args.Node?.ID ?? '';
    const fwd = new DataViewerRowEventArgs(this, rec, key);
    this.BeforeRowSelect.emit(fwd);
    if (fwd.Cancel) {
      args.Cancel = true;
      args.CancelReason = fwd.CancelReason;
    }
  }

  public OnAfterNodeSelect(args: AfterHierarchyNodeSelectEventArgs<DisplayRecord, HierarchyCanvasComponent<DisplayRecord>>): void {
    const rec = args.Node?.Data ?? {};
    const key = args.Node?.ID ?? '';
    this.AfterRowSelect.emit(new DataViewerRowEventArgs(this, rec, key, -1, false, key ? [key] : []));
  }

  public OnNodeDoubleClick(args: HierarchyNodeInteractionEventArgs<DisplayRecord, HierarchyCanvasComponent<DisplayRecord>>): void {
    const rec = args.Node.Data ?? {};
    const fwd = new DataViewerRowEventArgs(this, rec, args.Node.ID);
    this.BeforeRowOpen.emit(fwd);
    if (!fwd.Cancel) {
      this.AfterRowOpen.emit(new DataViewerRowEventArgs(this, rec, args.Node.ID));
    }
  }

  public OnBeforeNodeReparent(args: BeforeNodeReparentEventArgs<DisplayRecord, HierarchyCanvasComponent<DisplayRecord>>): void {
    if (!this.CanReparent) {
      args.Cancel = true;
      args.CancelReason = `Parent field '${this.ActiveParentField}' is read-only or restricted by FLS.`;
      return;
    }
    const fwd = new DataViewerNodeReparentEventArgs(
      this,
      args.Node.ID,
      this.ActiveParentField,
      args.OldParentID,
      args.NewParentID,
    );
    this.BeforeNodeReparent.emit(fwd);
    if (fwd.Cancel) {
      args.Cancel = true;
      args.CancelReason = fwd.CancelReason;
    }
  }

  public OnAfterNodeReparent(args: AfterNodeReparentEventArgs<DisplayRecord, HierarchyCanvasComponent<DisplayRecord>>): void {
    this.AfterNodeReparent.emit(
      new DataViewerNodeReparentEventArgs(
        this,
        args.Node.ID,
        this.ActiveParentField,
        args.OldParentID,
        args.NewParentID,
      ),
    );
  }
}

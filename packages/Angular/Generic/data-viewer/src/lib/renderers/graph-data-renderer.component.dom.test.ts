import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import type { DisplayRecord, GraphViewConfigSpec, IDatasetSchema } from '@memberjunction/display-core';
import type { DataViewerRowEventArgs } from '../contracts/data-viewer.events';
import { GraphDataRendererComponent } from './graph-data-renderer.component';
import { SAMPLE_RENDERER_RECORDS, SAMPLE_RENDERER_SCHEMA } from './renderers-smoke-helper';

describe('GraphDataRendererComponent (DOM)', () => {
  it('mounts and renders Graph view type with dataset schema and records', () => {
    TestBed.configureTestingModule({ imports: [GraphDataRendererComponent] });
    const fixture = TestBed.createComponent(GraphDataRendererComponent);
    fixture.componentInstance.Schema = SAMPLE_RENDERER_SCHEMA;
    fixture.componentInstance.Data = SAMPLE_RENDERER_RECORDS;
    fixture.componentInstance.AriaLabel = 'Projects Graph';
    fixture.detectChanges();

    expect(fixture.componentInstance.ViewTypeName).toBe('Graph');
    expect(fixture.nativeElement.querySelector('mj-graph-view')).not.toBeNull();
  });

  it('handles empty data cleanly without throwing', () => {
    TestBed.configureTestingModule({ imports: [GraphDataRendererComponent] });
    const fixture = TestBed.createComponent(GraphDataRendererComponent);
    fixture.componentInstance.Schema = SAMPLE_RENDERER_SCHEMA;
    fixture.componentInstance.Data = [];
    fixture.detectChanges();

    expect(fixture.componentInstance.Data).toEqual([]);
  });

  it('F-1: preserves graph multi-selection when host writes AfterRowSelect back into SelectedKeys', () => {
    const graphSchema: IDatasetSchema = {
      Name: 'ICF Links',
      DisplayName: 'ICF Links',
      KeyFields: ['ID'],
      Fields: [
        { Name: 'ID', DisplayName: 'ID', DataType: 'string' },
        { Name: 'SourceID', DisplayName: 'Source', DataType: 'string', SemanticRole: 'source-key' },
        { Name: 'TargetID', DisplayName: 'Target', DataType: 'string', SemanticRole: 'target-key' },
        { Name: 'Label', DisplayName: 'Label', DataType: 'string' },
      ],
    };
    const graphRows: DisplayRecord[] = [
      { ID: 'edge-1', SourceID: 'icf-alpha', TargetID: 'icf-beta', Label: 'Governs' },
      { ID: 'edge-2', SourceID: 'icf-beta', TargetID: 'icf-gamma', Label: 'Triggers' },
    ];
    const emittedMulti: string[][] = [];

    @Component({
      standalone: true,
      imports: [GraphDataRendererComponent],
      template: `
        <mj-graph-data-renderer
          [Schema]="Schema"
          [Data]="Data"
          [Config]="Config"
          [SelectedKeys]="SelectedKeys"
          [EnableSendToDiagram]="true"
          (AfterRowSelect)="OnAfterRowSelect($event)"
          (SelectionChange)="OnSelectionChange($event)">
        </mj-graph-data-renderer>
      `,
    })
    class HostDataViewerComponent {
      public Schema = graphSchema;
      public Data = graphRows;
      public Config: GraphViewConfigSpec = { layoutMode: 'grid', sourceField: 'SourceID', targetField: 'TargetID', edgeLabelField: 'Label' };
      public SelectedKeys: string[] = [];
      public OnAfterRowSelect(ev: DataViewerRowEventArgs): void {
        // Simulates a single-key host echoing only the clicked key back into SelectedKeys
        this.SelectedKeys = [ev.RowKey];
      }
      public OnSelectionChange(keys: string[]): void {
        emittedMulti.push(keys);
      }
    }

    TestBed.configureTestingModule({ imports: [HostDataViewerComponent] });
    const fixture = TestBed.createComponent(HostDataViewerComponent);
    fixture.detectChanges();

    const alphaEl = fixture.nativeElement.querySelector('.mj-node-group[data-node-id="icf-alpha"]') as Element;
    const betaEl = fixture.nativeElement.querySelector('.mj-node-group[data-node-id="icf-beta"]') as Element;
    const gammaEl = fixture.nativeElement.querySelector('.mj-node-group[data-node-id="icf-gamma"]') as Element;
    expect(alphaEl).not.toBeNull();
    expect(betaEl).not.toBeNull();
    expect(gammaEl).not.toBeNull();

    alphaEl.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    fixture.detectChanges();

    betaEl.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[data-testid="graph-multiselect-badge"]')?.textContent).toContain('2 nodes selected');

    gammaEl.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[data-testid="graph-multiselect-badge"]')?.textContent).toContain('3 nodes selected');
    expect(emittedMulti[emittedMulti.length - 1]).toEqual(['icf-alpha', 'icf-beta', 'icf-gamma']);

    fixture.destroy();
  });
});

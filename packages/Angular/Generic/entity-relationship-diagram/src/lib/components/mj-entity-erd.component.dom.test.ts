import { describe, it, expect } from 'vitest';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { By } from '@angular/platform-browser';
import type { EntityFieldInfo, EntityInfo, IMetadataProvider, UserInfo } from '@memberjunction/core';
import { renderComponentFixture, capture } from '@memberjunction/ng-test-utils';
import type { ERDNode } from '../interfaces/erd-types';
import { MJEntityERDComponent } from './mj-entity-erd.component';

/**
 * DOM coverage for <mj-entity-erd> — the adapter that turns EntityInfo[] into ERD nodes and forwards
 * them to the <mj-erd-diagram> renderer, re-emitting its events (~6×). The heavy diagram renderer is
 * stubbed. Verifies the entities→nodes computation is passed through, the empty case, pass-through of
 * display inputs, and the deselect / refresh output forwarding.
 */

@Component({ standalone: true, selector: 'mj-erd-diagram', template: '' })
class DiagramStub {
  @Input() nodes: unknown[] = [];
  @Input() selectedNodeId: string | null = null;
  @Input() highlightedNodeIds: string[] = [];
  @Input() focusNodeId: string | null = null;
  @Input() focusDepth = 1;
  @Input() config: unknown; @Input() showHeader = true; @Input() headerTitle = '';
  @Input() isRefreshing = false; @Input() readOnly = false; @Input() ShowSaveAsEditableDiagram = false;
  @Input() DeniedFieldsByEntityId?: ReadonlyMap<string, ReadonlySet<string>>;
  @Output() nodeClick = new EventEmitter<unknown>();
  @Output() nodeDoubleClick = new EventEmitter<unknown>();
  @Output() nodeSelected = new EventEmitter<unknown>();
  @Output() nodeDeselected = new EventEmitter<void>();
  @Output() zoomChange = new EventEmitter<unknown>();
  @Output() stateChange = new EventEmitter<unknown>();
  @Output() refreshRequested = new EventEmitter<void>(); @Output() SaveAsEditableDiagramClick = new EventEmitter<void>();
}

const entity = (id: string, name: string): EntityInfo =>
  ({ ID: id, Name: name, DisplayName: name, BaseTable: name, Description: '', SchemaName: 'dbo', Status: 'Active', Fields: [], RelatedEntities: [] } as unknown as EntityInfo);

const render = (inputs: Record<string, unknown> = {}) =>
  renderComponentFixture(MJEntityERDComponent, {
    imports: [DiagramStub],
    declarations: [MJEntityERDComponent],
    inputs,
  });
type Fx = ReturnType<typeof render>;
const diagram = (f: Fx) => f.debugElement.query(By.directive(DiagramStub)).componentInstance as DiagramStub;

describe('MJEntityERDComponent (DOM)', () => {
  it('computes one ERD node per entity and passes them to the diagram', () => {
    const ents = [entity('e1', 'Accounts'), entity('e2', 'Contacts')];
    const g = diagram(render({ entities: ents, allEntities: ents }));
    expect(g.nodes.length).toBe(2);
  });

  it('passes an empty node set to the diagram when there are no entities', () => {
    expect(diagram(render({ entities: [], allEntities: [] })).nodes.length).toBe(0);
  });

  it('passes display inputs (selectedEntityId, showHeader, headerTitle) through to the diagram', () => {
    const ents = [entity('e1', 'Accounts')];
    const g = diagram(render({ entities: ents, allEntities: ents, selectedEntityId: 'e1', showHeader: false, headerTitle: 'My ERD' }));
    expect(g.selectedNodeId).toBe('e1');
    expect(g.showHeader).toBe(false);
    expect(g.headerTitle).toBe('My ERD');
  });

  it('forwards the diagram nodeDeselected as entityDeselected', () => {
    const ents = [entity('e1', 'Accounts')];
    const f = render({ entities: ents, allEntities: ents });
    const out = capture(f.componentInstance.entityDeselected);
    diagram(f).nodeDeselected.emit();
    expect(out.length).toBe(1);
  });

  it('forwards the diagram refreshRequested', () => {
    const ents = [entity('e1', 'Accounts')];
    const f = render({ entities: ents, allEntities: ents });
    const out = capture(f.componentInstance.refreshRequested);
    diagram(f).refreshRequested.emit();
    expect(out.length).toBe(1);
  });

  it('derives denied read fields automatically from EntityInfo.GetDeniedReadFields(ProviderToUse.CurrentUser) (F-3)', () => {
    const restrictedUser = { ID: 'user-claire-restricted', Name: 'Claire Dubois (Guest)' } as unknown as UserInfo;
    const entityId = 'A1B2C3D4-E5F6-47A8-9B0C-1D2E3F4A5B6C';
    const fields: EntityFieldInfo[] = [
      { ID: 'f1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, AllowsNull: false } as unknown as EntityFieldInfo,
      { ID: 'f2', Name: 'CredentialLevel', Type: 'nvarchar(80)', IsPrimaryKey: false, AllowsNull: false } as unknown as EntityFieldInfo,
      { ID: 'f3', Name: 'RestrictedDuesRate', Type: 'decimal(18,2)', IsPrimaryKey: false, AllowsNull: true } as unknown as EntityFieldInfo,
    ];
    const securedEntity = {
      ID: entityId,
      Name: 'ICF Members',
      DisplayName: 'ICF Members',
      BaseTable: 'ICFMembers',
      Description: '',
      SchemaName: 'icf',
      Status: 'Active',
      Fields: fields,
      RelatedEntities: [],
      FieldLevelSecurityApplies: true,
      EffectiveReadFieldSecurityApplies: true,
      GetDeniedReadFields: (u: UserInfo) => (u === restrictedUser ? new Set(['restrictedduesrate']) : new Set<string>()),
      GetEffectiveDeniedReadFields: (u: UserInfo) => (u === restrictedUser ? new Set(['restrictedduesrate']) : new Set<string>()),
    } as unknown as EntityInfo;

    const restrictedProvider = {
      CurrentUser: restrictedUser,
      Entities: [securedEntity],
    } as unknown as IMetadataProvider;

    const f = render({ entities: [securedEntity], allEntities: [securedEntity], Provider: restrictedProvider });
    const g = diagram(f);
    const renderedNodes = g.nodes as ERDNode[];
    expect(renderedNodes).toHaveLength(1);
    expect(renderedNodes[0]!.fields.map((fld) => fld.name)).toEqual(['ID', 'CredentialLevel']);
    expect(g.DeniedFieldsByEntityId?.get(entityId.toLowerCase())?.has('restrictedduesrate')).toBe(true);
  });
});

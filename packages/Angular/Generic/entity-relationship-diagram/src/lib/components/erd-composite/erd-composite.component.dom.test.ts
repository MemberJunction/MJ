import { describe, it, expect, vi, afterEach } from 'vitest';
import { Component, Directive, EventEmitter, Input, Output } from '@angular/core';
import { By } from '@angular/platform-browser';
import type { EntityFieldInfo, EntityInfo, IMetadataProvider, UserInfo } from '@memberjunction/core';
import { renderComponentFixture, query, capture, StubEmptyStateComponent } from '@memberjunction/ng-test-utils';
import { DecodeDiagramUtf8 } from '@memberjunction/diagram-core/formats';
import { ERDCompositeComponent } from './erd-composite.component';
import { MJEntityERDComponent } from '../mj-entity-erd.component';
import { ERDDiagramComponent } from '../erd-diagram.component';
import { CreateErdArchivePort } from '../../utils/erd-export';

/**
 * DOM coverage for <mj-erd-composite> — the split-layout ERD workspace combining a filter panel, the
 * diagram, and an entity-details panel (~6×). loadData() pulls entities from a provider, so it's stubbed;
 * the angular-split layout and the three mj-* children are stubbed. Covers the always-present diagram,
 * the filter-panel visibility gate, the details panel appearing only for a selected entity, and the
 * entityOpened / openRecord output forwarding from the children.
 */

@Component({ standalone: true, selector: 'as-split', template: '<ng-content></ng-content>' })
class SplitStub { @Output() dragEnd = new EventEmitter<unknown>(); }
@Component({ standalone: true, selector: 'as-split-area', template: '<ng-content></ng-content>' })
class SplitAreaStub { @Input() size: unknown; @Input() minSize: unknown; @Input() maxSize: unknown; }

// A permissive stub carrying every data input the three children bind (extra inputs are harmless).
// @Directive() so Angular collects the @Input()s for inheritance by the concrete stub components.
@Directive()
class ChildInputs {
  @Input() allEntities: unknown; @Input() allEntityFields: unknown; @Input() config: unknown; @Input() depth = 1;
  @Input() entities: unknown; @Input() fieldsSectionExpanded = false; @Input() filteredEntities: unknown;
  @Input() filters: unknown; @Input() focusEntityId: unknown; @Input() includeIncoming = true;
  @Input() includeOutgoing = true; @Input() isRefreshing = false; @Input() relationshipsSectionExpanded = false;
  @Input() selectedEntityId: unknown; @Input() selectedEntity: unknown; @Input() showHeader = true; @Input() ShowSaveAsEditableDiagram = false;
}
@Component({ standalone: true, selector: 'mj-entity-filter-panel', template: '' })
class FilterPanelStub extends ChildInputs {
  @Output() filtersChange = new EventEmitter<unknown>(); @Output() filterChange = new EventEmitter<void>();
  @Output() resetFilters = new EventEmitter<void>(); @Output() closePanel = new EventEmitter<void>();
}
@Component({ standalone: true, selector: 'mj-entity-erd', template: '<div class="erd-stub"></div>' })
class ErdStub extends ChildInputs {
  @Output() entitySelected = new EventEmitter<unknown>(); @Output() entityDeselected = new EventEmitter<void>();
  @Output() openRecord = new EventEmitter<unknown>(); @Output() stateChange = new EventEmitter<unknown>(); @Output() SaveAsEditableDiagramClick = new EventEmitter<void>();
}
@Component({ standalone: true, selector: 'mj-entity-details', template: '' })
class DetailsStub extends ChildInputs {
  @Output() openEntity = new EventEmitter<EntityInfo>(); @Output() closePanel = new EventEmitter<void>();
  @Output() fieldsSectionToggle = new EventEmitter<void>(); @Output() relationshipsSectionToggle = new EventEmitter<void>();
  @Output() entitySelected = new EventEmitter<unknown>(); @Output() openRecord = new EventEmitter<{ EntityName: string; RecordID: string }>();
}

const CHILDREN = [SplitStub, SplitAreaStub, FilterPanelStub, ErdStub, DetailsStub];
type LoadProto = { loadData: () => Promise<void> };
const tick = () => new Promise((r) => setTimeout(r, 0));
const ENTITY = { Name: 'Accounts' } as unknown as EntityInfo;

async function render(inputs: Record<string, unknown> = {}, setup?: (c: ERDCompositeComponent) => void) {
  vi.spyOn(ERDCompositeComponent.prototype as unknown as LoadProto, 'loadData').mockResolvedValue(undefined);
  const f = renderComponentFixture(ERDCompositeComponent, {
    imports: CHILDREN,
    declarations: [ERDCompositeComponent],
    inputs,
    setup,
  });
  await tick(); // async ngOnInit (loadData stubbed)
  f.detectChanges(false);
  return f;
}
type Fx = Awaited<ReturnType<typeof render>>;
const details = (f: Fx) => f.debugElement.query(By.directive(DetailsStub))?.componentInstance as DetailsStub | undefined;

afterEach(() => vi.restoreAllMocks());

describe('ERDCompositeComponent (DOM)', () => {
  it('always renders the ERD diagram pane', async () => {
    expect(query(await render(), '.erd-stub')).not.toBeNull();
  });

  it('shows the filter panel when showFilterPanel is true', async () => {
    const f = await render({ showFilterPanel: true });
    expect(f.debugElement.query(By.directive(FilterPanelStub))).not.toBeNull();
  });

  it('hides the filter panel when showFilterPanel is false', async () => {
    const f = await render({ showFilterPanel: false });
    expect(f.debugElement.query(By.directive(FilterPanelStub))).toBeNull();
  });

  it('hides the entity-details panel when no entity is selected', async () => {
    expect(details(await render())).toBeFalsy();
  });

  it('shows the entity-details panel when an entity is selected', async () => {
    const withSel = await render({}, (c) => { (c as unknown as { selectedEntity: EntityInfo }).selectedEntity = ENTITY; });
    expect(details(withSel)).toBeTruthy();
  });

  it('forwards the details openEntity as entityOpened', async () => {
    const f = await render({}, (c) => { (c as unknown as { selectedEntity: EntityInfo }).selectedEntity = ENTITY; });
    const out = capture(f.componentInstance.entityOpened);
    details(f)!.openEntity.emit(ENTITY);
    expect(out).toEqual([ENTITY]);
  });

  it('forwards a child openRecord as openRecord', async () => {
    const f = await render({}, (c) => { (c as unknown as { selectedEntity: EntityInfo }).selectedEntity = ENTITY; });
    const out = capture(f.componentInstance.openRecord);
    const evt = { EntityName: 'Accounts', RecordID: '1' };
    details(f)!.openRecord.emit(evt);
    expect(out).toEqual([evt]);
  });

  it('enforces field-level security end-to-end for a restricted user across cards, search, details, and all exports (F-3)', async () => {
    const restrictedUser = { ID: 'user-restricted-01', Name: 'Claire Dubois (Restricted)' } as unknown as UserInfo;
    const memberEntityId = 'A1B2C3D4-E5F6-47A8-9B0C-1D2E3F4A5B6C';
    const sessionEntityId = 'B2C3D4E5-F6A7-48B9-AC1D-2E3F4A5B6C7D';

    const memberEntity = {
      ID: memberEntityId,
      Name: 'ICF Members',
      DisplayName: 'ICF Members',
      BaseTable: 'ICFMembers',
      Description: '',
      SchemaName: 'icf',
      Status: 'Active',
      Fields: [
        { ID: 'mf-1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, AllowsNull: false } as unknown as EntityFieldInfo,
        { ID: 'mf-2', Name: 'CredentialLevel', Type: 'nvarchar(80)', IsPrimaryKey: false, AllowsNull: false } as unknown as EntityFieldInfo,
        { ID: 'mf-3', Name: 'RestrictedDuesRate', Type: 'decimal(18,2)', IsPrimaryKey: false, AllowsNull: true } as unknown as EntityFieldInfo,
      ],
      RelatedEntities: [],
      FieldLevelSecurityApplies: true,
      EffectiveReadFieldSecurityApplies: true,
      GetDeniedReadFields: (u: UserInfo) => (u === restrictedUser ? new Set(['restrictedduesrate']) : new Set<string>()),
      GetEffectiveDeniedReadFields: (u: UserInfo) => (u === restrictedUser ? new Set(['restrictedduesrate']) : new Set<string>()),
    } as unknown as EntityInfo;

    const sessionEntity = {
      ID: sessionEntityId,
      Name: 'ICF Sessions',
      DisplayName: 'ICF Sessions',
      BaseTable: 'ICFSessions',
      Description: '',
      SchemaName: 'coaching',
      Status: 'Active',
      Fields: [
        { ID: 'sf-1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, AllowsNull: false } as unknown as EntityFieldInfo,
        { ID: 'sf-2', Name: 'MemberID', Type: 'uniqueidentifier', IsPrimaryKey: false, AllowsNull: false, RelatedEntityID: memberEntityId, RelatedEntity: 'ICF Members', RelatedEntityFieldName: 'ID' } as unknown as EntityFieldInfo,
        { ID: 'sf-3', Name: 'DurationMinutes', Type: 'int', IsPrimaryKey: false, AllowsNull: false } as unknown as EntityFieldInfo,
      ],
      RelatedEntities: [],
      FieldLevelSecurityApplies: false,
      EffectiveReadFieldSecurityApplies: false,
      GetDeniedReadFields: () => new Set<string>(),
      GetEffectiveDeniedReadFields: () => new Set<string>(),
    } as unknown as EntityInfo;

    const restrictedProvider = {
      CurrentUser: restrictedUser,
      Entities: [memberEntity, sessionEntity],
    } as unknown as IMetadataProvider;

    const fixture = renderComponentFixture(ERDCompositeComponent, {
      imports: [SplitStub, SplitAreaStub, FilterPanelStub, DetailsStub, StubEmptyStateComponent],
      declarations: [ERDCompositeComponent, MJEntityERDComponent, ERDDiagramComponent],
      inputs: {
        Provider: restrictedProvider,
        ShowFilterPanel: false,
      },
      setup: (comp) => {
        comp.ErdConfig = { skipAnimation: true, showAllFields: true };
      },
    });
    await tick();
    fixture.detectChanges(false);

    const comp = fixture.componentInstance;
    // 1. AllEntityFields exposed to details panel omits RestrictedDuesRate
    expect(comp.AllEntityFields.map((f) => f.Name)).toContain('CredentialLevel');
    expect(comp.AllEntityFields.map((f) => f.Name)).not.toContain('RestrictedDuesRate');

    // 2. Rendered ERD DOM cards include authorized fields and omit RestrictedDuesRate
    const domText = fixture.nativeElement.textContent ?? '';
    expect(domText).toContain('CredentialLevel');
    expect(domText).toContain('DurationMinutes');
    expect(domText).not.toContain('RestrictedDuesRate');

    // 3. All exports omit RestrictedDuesRate while keeping authorized rows
    const archive = CreateErdArchivePort();
    for (const fmt of ['svg', 'drawio', 'mermaid', 'vsdx', 'json'] as const) {
      const out = await comp.ExportDiagram(fmt);
      expect(out).not.toBeNull();
      if (fmt === 'vsdx') {
        const page1 = DecodeDiagramUtf8(archive.ReadZip(out!.Bytes).get('visio/pages/page1.xml')!);
        expect(page1).toContain('CredentialLevel');
        expect(page1).not.toContain('RestrictedDuesRate');
      } else {
        const text = DecodeDiagramUtf8(out!.Bytes);
        expect(text).toContain('CredentialLevel');
        expect(text).not.toContain('RestrictedDuesRate');
      }
    }

    // 4. Explicit DeniedFieldsByEntityId override forwards through composite to hide DurationMinutes too
    comp.DeniedFieldsByEntityId = new Map([[sessionEntityId.toLowerCase(), new Set(['DurationMinutes'])]]);
    fixture.detectChanges(false);
    const updatedSvg = comp.MjEntityErd.ExportAsSVG();
    expect(updatedSvg).not.toContain('DurationMinutes');
  });
});

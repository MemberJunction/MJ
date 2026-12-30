import { ChangeDetectorRef } from '@angular/core';
import { By } from '@angular/platform-browser';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderComponentFixture } from '@memberjunction/ng-test-utils';
import { Metadata, RunView } from '@memberjunction/core';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { HierarchyTreeComponent } from '@memberjunction/ng-hierarchy-tree';
import { AIAgentCategoryHierarchyPanel } from './hierarchy-form-panels';

/**
 * F-1 & F-7 rendered-panel DOM regression tests for Explorer's `HIERARCHY_FORM_PANELS`:
 * - Panning the rendered `AIAgentCategoryHierarchyPanel` canvas and clicking a node
 *   (triggering OnPush change detection) preserves both the SVG viewport transform and
 *   card DOM element identity without rebuilding the canvas.
 * - Sending a series of fine wheel deltas (each individually below the 0.005 `toFixed(2)`
 *   rounding threshold) accumulates smoothly even when `UserInfoEngine.GetSetting`
 *   immediately reflects `SetSettingDebounced`.
 */

const ICF_CATEGORY_ROWS: Record<string, unknown>[] = [
  { ID: '11111111-1111-1111-1111-111111111111', Name: 'ICF Governance', ParentID: null, Description: 'Root' },
  { ID: '22222222-2222-2222-2222-222222222222', Name: 'World Cheese Cup', ParentID: '11111111-1111-1111-1111-111111111111', Description: 'Competitions' },
  { ID: '33333333-3333-3333-3333-333333333333', Name: 'Raw-Milk Standards', ParentID: '11111111-1111-1111-1111-111111111111', Description: 'Standards' },
];

describe('HierarchyFormPanels rendered DOM regressions (F-1 & F-7)', () => {
  const settingsStore = new Map<string, string>();

  beforeEach(() => {
    settingsStore.clear();
    // Simulate live UserInfoEngine behavior where SetSettingDebounced updates the pending value immediately
    vi.spyOn(UserInfoEngine, 'Instance', 'get').mockReturnValue({
      GetSetting: (key: string) => settingsStore.get(key),
      SetSettingDebounced: (key: string, value: string) => {
        settingsStore.set(key, value);
      },
    } as unknown as UserInfoEngine);

    const mockProvider = {
      Entities: [],
      RunView: vi.fn().mockResolvedValue({ Success: true, Results: ICF_CATEGORY_ROWS }),
    };
    vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue(mockProvider as unknown as typeof Metadata.Provider);
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn().mockResolvedValue({ Success: true, Results: ICF_CATEGORY_ROWS }),
    } as unknown as RunView);
  });

  function mountPanel() {
    const record = {
      ID: '11111111-1111-1111-1111-111111111111',
      IsSaved: true,
      PrimaryKey: { ToString: () => '11111111-1111-1111-1111-111111111111' },
      EntityInfo: { Name: 'MJ: AI Agent Categories' },
    } as unknown as AIAgentCategoryHierarchyPanel['Record'];

    const fixture = renderComponentFixture(AIAgentCategoryHierarchyPanel, {
      imports: [AIAgentCategoryHierarchyPanel],
      inputs: {
        Record: record,
      },
    });
    fixture.detectChanges();

    const treeDe = fixture.debugElement.query(By.directive(HierarchyTreeComponent));
    const tree = treeDe.componentInstance as HierarchyTreeComponent;
    tree.BuildTreeFromData(ICF_CATEGORY_ROWS);
    fixture.detectChanges();
    return { fixture, tree };
  }

  it('F-1: panning then clicking a node and running change detection keeps transform and card element identity unchanged', () => {
    const { fixture } = mountPanel();
    const hostEl = fixture.nativeElement as HTMLElement;
    const svg = hostEl.querySelector<SVGSVGElement>('svg.mj-hc-svg')!;
    const zoomLayer = hostEl.querySelector<SVGGElement>('g.mj-hc-zoom-layer')!;
    const targetCard = hostEl.querySelector<HTMLElement>('[data-node-id="22222222-2222-2222-2222-222222222222"]')!;
    expect(svg).not.toBeNull();
    expect(targetCard).not.toBeNull();

    const transformBeforePan = zoomLayer.getAttribute('transform') ?? '';

    const mkPtr = (type: string, x: number, y: number): Event => {
      const ev = new MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y });
      Object.defineProperty(ev, 'pointerId', { value: 3 });
      return ev;
    };
    svg.dispatchEvent(mkPtr('pointerdown', 120, 120));
    svg.dispatchEvent(mkPtr('pointermove', 270, 200));
    svg.dispatchEvent(mkPtr('pointerup', 270, 200));

    const transformAfterPan = zoomLayer.getAttribute('transform') ?? '';
    expect(transformAfterPan).not.toBe(transformBeforePan);

    // Click a node and run OnPush change detection across the panel
    targetCard.click();
    fixture.debugElement.injector.get(ChangeDetectorRef).markForCheck();
    fixture.detectChanges();

    // Pan transform is preserved and card DOM element was NOT replaced
    expect(hostEl.querySelector<SVGGElement>('g.mj-hc-zoom-layer')?.getAttribute('transform')).toBe(transformAfterPan);
    expect(hostEl.querySelector<HTMLElement>('[data-node-id="22222222-2222-2222-2222-222222222222"]')).toBe(targetCard);
  });

  it('F-7: small wheel deltas accumulate smoothly through the rendered panel without stalling on rounded UserInfoEngine persistence', () => {
    // Seed initial persisted scale at 1.00 so every tiny deltaY=-2 tick individually rounds to "1.00"
    settingsStore.set('mj.hierarchyTree.zoom.mj__ai_agent_categories', '1.00');
    const { fixture, tree } = mountPanel();
    const hostEl = fixture.nativeElement as HTMLElement;
    const svg = hostEl.querySelector<SVGSVGElement>('svg.mj-hc-svg')!;
    const canvas = tree.Canvas!;
    expect(canvas.GetState().ZoomLevel).toBeCloseTo(1.0, 3);

    let previousScale = canvas.GetState().ZoomLevel;
    for (let i = 0; i < 12; i++) {
      svg.dispatchEvent(new WheelEvent('wheel', { deltaY: -2, clientX: 400, clientY: 260, bubbles: true, cancelable: true }));
      fixture.debugElement.injector.get(ChangeDetectorRef).markForCheck();
      fixture.detectChanges();
      const nextScale = canvas.GetState().ZoomLevel;
      expect(nextScale).toBeGreaterThan(previousScale);
      previousScale = nextScale;
    }

    // 12 ticks of exp(0.003) -> ~1.0367 (never stalled at 1.00)
    expect(previousScale).toBeGreaterThan(1.03);
    expect(settingsStore.get('mj.hierarchyTree.zoom.mj__ai_agent_categories')).toBe(previousScale.toFixed(2));
  });
});

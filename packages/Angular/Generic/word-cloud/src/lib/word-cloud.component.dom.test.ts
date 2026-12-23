import { describe, it, expect, vi } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MJWordCloudComponent } from './word-cloud.component';
import { WordCloudItem, WordCloudItemEvent } from './word-cloud.types';

/**
 * DOM-level tests for <mj-word-cloud> (thin L1A containment shell over MJWordCloudController).
 */

const SAMPLE_ITEMS: WordCloudItem[] = [
  { Text: 'alpha', Weight: 1.0, Category: 'A' },
  { Text: 'beta', Weight: 0.5, Category: 'B' },
];

function renderWordCloud(
  setInputs: (fixture: ComponentFixture<MJWordCloudComponent>) => void = (f) => f.componentRef.setInput('Items', SAMPLE_ITEMS),
): ComponentFixture<MJWordCloudComponent> {
  const fixture = TestBed.createComponent(MJWordCloudComponent);
  setInputs(fixture);
  fixture.detectChanges();
  return fixture;
}

function wordGroups(fixture: ComponentFixture<MJWordCloudComponent>): SVGGElement[] {
  return Array.from(fixture.nativeElement.querySelectorAll('g.mj-wc-word')) as SVGGElement[];
}

function textNodes(fixture: ComponentFixture<MJWordCloudComponent>): SVGTextElement[] {
  return Array.from(fixture.nativeElement.querySelectorAll('text.mj-wc-text')) as SVGTextElement[];
}

describe('MJWordCloudComponent (DOM — L1A Containment)', () => {
  describe('L1 controller lifecycle & rendering', () => {
    it('mounts MJWordCloudController into .mj-ng-l1-host and destroys cleanly on unmount', () => {
      const fixture = renderWordCloud();
      const ctrl = fixture.componentInstance.Controller;
      expect(ctrl).not.toBeNull();
      expect(ctrl?.IsMounted).toBe(true);
      expect(fixture.nativeElement.querySelector('[data-mj-word-cloud="true"]')).not.toBeNull();

      fixture.destroy();
      expect(ctrl?.IsDestroyed).toBe(true);
      expect(fixture.componentInstance.Controller).toBeNull();
    });

    it('renders one <g.mj-wc-word> and <text.mj-wc-text> per item', () => {
      const fixture = renderWordCloud();
      expect(wordGroups(fixture)).toHaveLength(2);
      expect(textNodes(fixture)).toHaveLength(2);
    });

    it('renders the item text content', () => {
      const fixture = renderWordCloud();
      const texts = textNodes(fixture).map((t) => t.textContent?.trim());
      expect(texts).toContain('alpha');
      expect(texts).toContain('beta');
    });

    it('renders empty state for an empty Items array', () => {
      const fixture = renderWordCloud((f) => f.componentRef.setInput('Items', []));
      expect(textNodes(fixture)).toHaveLength(0);
      expect(fixture.nativeElement.querySelector('[data-mj-empty="true"]')).not.toBeNull();
    });

    it('sets the svg viewBox from the computed L1 layout', () => {
      const fixture = renderWordCloud();
      const svg = fixture.nativeElement.querySelector('svg.mj-wc-svg') as SVGSVGElement;
      expect(svg).not.toBeNull();
      expect(svg.getAttribute('viewBox')).toBe(fixture.componentInstance.ViewBox);
      expect(svg.getAttribute('viewBox')).not.toBe('0 0 100 100');
    });

    it('positions each word group with transform and font-size', () => {
      const fixture = renderWordCloud();
      for (const group of wordGroups(fixture)) {
        expect(group.getAttribute('transform')).toMatch(/^translate\(/);
        const text = group.querySelector('text.mj-wc-text') as SVGTextElement;
        expect(Number(text.getAttribute('font-size'))).toBeGreaterThan(0);
      }
    });
  });

  describe('ColorMode token mapping', () => {
    it('uses brand token fill in brand mode', () => {
      const fixture = renderWordCloud((f) => {
        f.componentRef.setInput('Items', SAMPLE_ITEMS);
        f.componentRef.setInput('ColorMode', 'brand');
      });
      for (const node of textNodes(fixture)) {
        expect(node.getAttribute('fill')).toContain('--mj-brand-primary');
      }
    });

    it('assigns distinct palette tokens in categorical mode', () => {
      const fixture = renderWordCloud((f) => {
        f.componentRef.setInput('Items', SAMPLE_ITEMS);
        f.componentRef.setInput('ColorMode', 'categorical');
      });
      const fills = textNodes(fixture).map((n) => n.getAttribute('fill'));
      expect(new Set(fills).size).toBe(2);
    });

    it('uses color-mix() gradient in weight-gradient mode', () => {
      const fixture = renderWordCloud((f) => {
        f.componentRef.setInput('Items', SAMPLE_ITEMS);
        f.componentRef.setInput('ColorMode', 'weight-gradient');
      });
      for (const node of textNodes(fixture)) {
        expect(node.getAttribute('fill')).toMatch(/^color-mix\(/);
      }
    });
  });

  describe('@Output emission on DOM events', () => {
    it('emits ItemClick and AfterWordSelect with the clicked item when Interactive', () => {
      const fixture = renderWordCloud();
      const clickSpy = vi.fn();
      const afterSpy = vi.fn();
      fixture.componentInstance.ItemClick.subscribe((e: WordCloudItemEvent) => clickSpy(e));
      fixture.componentInstance.AfterWordSelect.subscribe(afterSpy);

      wordGroups(fixture)[0].dispatchEvent(new MouseEvent('click', { bubbles: true }));

      expect(clickSpy).toHaveBeenCalledTimes(1);
      expect(afterSpy).toHaveBeenCalledTimes(1);
      const payload = clickSpy.mock.calls[0][0] as WordCloudItemEvent;
      expect(payload.Item.Text).toBe(fixture.componentInstance.LayoutItems[0].Text);
      expect(payload.Event).toBeInstanceOf(MouseEvent);
    });

    it('emits ItemHover on mouseover and ItemLeave on mouseout', () => {
      const fixture = renderWordCloud();
      const hover = vi.fn();
      const leave = vi.fn();
      fixture.componentInstance.ItemHover.subscribe(hover);
      fixture.componentInstance.ItemLeave.subscribe(leave);

      const group = wordGroups(fixture)[0];
      group.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      group.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));

      expect(hover).toHaveBeenCalledTimes(1);
      expect(leave).toHaveBeenCalledTimes(1);
    });

    it('does NOT emit ItemClick when Interactive is false', () => {
      const fixture = renderWordCloud((f) => {
        f.componentRef.setInput('Items', SAMPLE_ITEMS);
        f.componentRef.setInput('Interactive', false);
      });
      const spy = vi.fn();
      fixture.componentInstance.ItemClick.subscribe(spy);

      wordGroups(fixture)[0].dispatchEvent(new MouseEvent('click', { bubbles: true }));

      expect(spy).not.toHaveBeenCalled();
    });
  });

  describe('L1A cancelable events, imperative API & WCAG 2.1 AA', () => {
    it('vetoes word selection when BeforeWordSelect sets Cancel = true', async () => {
      const { MJCancellableEventArgs } = await import('@memberjunction/display-core');
      const fixture = renderWordCloud();
      const clicked = vi.fn();
      const after = vi.fn();
      fixture.componentInstance.ItemClick.subscribe(clicked);
      fixture.componentInstance.AfterWordSelect.subscribe(after);
      fixture.componentInstance.BeforeWordSelect.subscribe((e) => {
        expect(e).toBeInstanceOf(MJCancellableEventArgs);
        e.Cancel = true;
        e.CancelReason = 'Blocked by policy';
      });

      wordGroups(fixture)[0].dispatchEvent(new MouseEvent('click', { bubbles: true }));

      expect(clicked).not.toHaveBeenCalled();
      expect(after).not.toHaveBeenCalled();
      expect(fixture.componentInstance.SelectedItem).toBeNull();
    });

    it('renders accessible fallback table, supports keyboard Enter, and exposes imperative state/export', () => {
      const fixture = renderWordCloud();
      const rows = fixture.nativeElement.querySelectorAll('table tbody tr');
      expect(rows.length).toBe(2);

      const group = wordGroups(fixture)[0];
      group.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      fixture.detectChanges();
      expect(fixture.componentInstance.SelectedItem?.Text).toBe(fixture.componentInstance.LayoutItems[0].Text);
      expect(fixture.componentInstance.LiveAnnouncement).toContain('Selected');

      const state = fixture.componentInstance.GetState();
      fixture.componentInstance.FilterByCategory('A');
      expect(fixture.componentInstance.LayoutItems).toHaveLength(1);
      fixture.componentInstance.ApplyState(state);
      expect(fixture.componentInstance.ActiveCategoryFilter).toBeNull();
      expect(fixture.componentInstance.LayoutItems).toHaveLength(2);
      expect(fixture.componentInstance.ExportCsv()).toContain('Text,Weight,Category');
    });

    it('updates dynamically when Inputs change via setter without ngOnChanges', () => {
      const fixture = renderWordCloud();
      expect(wordGroups(fixture)).toHaveLength(2);

      fixture.componentRef.setInput('Items', [
        ...SAMPLE_ITEMS,
        { Text: 'gamma', Weight: 0.8, Category: 'C' },
      ]);
      fixture.detectChanges();
      expect(wordGroups(fixture)).toHaveLength(3);
    });
  });
});

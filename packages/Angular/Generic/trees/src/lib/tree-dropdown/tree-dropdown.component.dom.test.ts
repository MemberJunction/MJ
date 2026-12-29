import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Component, ComponentRef, Input } from '@angular/core';
import type { CompositeKey } from '@memberjunction/core';
import { MJDialogComponent } from '@memberjunction/ng-ui-components';
import { renderComponentFixture, query, text, attr, hasClass, click, capture } from '@memberjunction/ng-test-utils';
import { TreeDropdownComponent } from './tree-dropdown.component';
import { TreeViewComponent } from '@memberjunction/ng-tree-view';
import { TreeComponent } from '../tree/tree.component';
import { NgTreesModule } from '../ng-trees.module';
import { CreateDefaultTreeNode, TreeNode, TreeBranchConfig, TreeDropdownConfig } from '../models/tree-types';

/**
 * DOM tests for the mj-tree-dropdown component — the CLOSED-trigger surface only.
 *
 * The trigger (placeholder vs. selected text, display icon, chevron direction,
 * clear button gating, disabled state, combobox a11y attributes) is pure
 * @Input/state-driven template logic and is fully unit-testable.
 *
 * The OPEN dropdown panel (`@if (IsOpen)`) is intentionally NOT covered here:
 * Open() runs a real getBoundingClientRect-based positioning pass and renders the
 * inner <mj-tree> whose AutoLoad path fires a RunView against a provider, plus the
 * component builds a body-attached portal via Renderer2. That is overlay/positioning
 * behavior outside the fixture and belongs in a live/integration test. We keep the
 * dropdown closed for every assertion, so `mj-tree` is never instantiated and no
 * provider/RunView is touched. (See ANGULAR_TESTING_GUIDE §5, §7.)
 *
 * A minimal BranchConfig is supplied because the input is declared required; the
 * tree it feeds is never rendered while closed.
 */
const BRANCH_CONFIG: TreeBranchConfig = {
  EntityName: 'Categories',
  DisplayField: 'Name',
};

function renderDropdown(
  options: {
    inputs?: Record<string, unknown>;
    setup?: (i: TreeDropdownComponent, r: ComponentRef<TreeDropdownComponent>) => void;
  } = {},
) {
  return renderComponentFixture(TreeDropdownComponent, {
    imports: [CommonModule, FormsModule, TreeViewComponent],
    declarations: [TreeDropdownComponent, TreeComponent],
    inputs: { AutoLoad: false, BranchConfig: BRANCH_CONFIG, ...(options.inputs ?? {}) },
    setup: options.setup,
  });
}

function leaf(partial: Partial<TreeNode>): TreeNode {
  return CreateDefaultTreeNode({ Type: 'leaf', ...partial });
}

describe('TreeDropdownComponent (DOM, closed trigger surface)', () => {
  describe('placeholder vs. selected text', () => {
    it('renders the placeholder text with the placeholder modifier class when nothing is selected', () => {
      const fixture = renderDropdown({ inputs: { Placeholder: 'Pick one' } });
      expect(text(fixture, '.tree-dropdown-trigger__text')).toBe('Pick one');
      expect(hasClass(fixture, '.tree-dropdown-trigger__text', 'tree-dropdown-trigger__text--placeholder')).toBe(true);
    });

    it("renders the selected node's label (no placeholder class) when a node is selected", () => {
      const fixture = renderDropdown({
        inputs: { Placeholder: 'Pick one' },
        setup: (i) => {
          i.SelectedNodes = [leaf({ ID: 'x', Label: 'Chosen' })];
        },
      });
      expect(text(fixture, '.tree-dropdown-trigger__text')).toBe('Chosen');
      expect(hasClass(fixture, '.tree-dropdown-trigger__text', 'tree-dropdown-trigger__text--placeholder')).toBe(false);
    });

    it('shows the multi-selection count when more than one node is selected', () => {
      const fixture = renderDropdown({
        inputs: { SelectionMode: 'multiple' },
        setup: (i) => {
          i.SelectedNodes = [leaf({ ID: 'a', Label: 'A' }), leaf({ ID: 'b', Label: 'B' })];
        },
      });
      expect(text(fixture, '.tree-dropdown-trigger__text')).toBe('2 items selected');
    });
  });

  describe('display icon', () => {
    it('renders the trigger icon for a single selected node when ShowIconInDisplay is true', () => {
      const fixture = renderDropdown({
        setup: (i) => {
          i.SelectedNodes = [leaf({ ID: 'x', Label: 'X', Icon: 'fa-solid fa-star' })];
        },
      });
      expect(query(fixture, '.tree-dropdown-trigger__icon')).not.toBeNull();
      expect(attr(fixture, '.tree-dropdown-trigger__icon i', 'class')).toContain('fa-star');
    });

    it('omits the trigger icon when ShowIconInDisplay is false', () => {
      const fixture = renderDropdown({
        inputs: { ShowIconInDisplay: false },
        setup: (i) => {
          i.SelectedNodes = [leaf({ ID: 'x', Label: 'X', Icon: 'fa-solid fa-star' })];
        },
      });
      expect(query(fixture, '.tree-dropdown-trigger__icon')).toBeNull();
    });
  });

  describe('chevron direction', () => {
    it('shows the down chevron while closed', () => {
      const fixture = renderDropdown();
      expect(attr(fixture, '.tree-dropdown-trigger__chevron i', 'class')).toContain('fa-chevron-down');
    });
  });

  describe('clear button gating', () => {
    it('renders the clear button when Clearable, a selection exists, and not disabled', () => {
      const fixture = renderDropdown({
        inputs: { Clearable: true },
        setup: (i) => {
          i.SelectedNodes = [leaf({ ID: 'x', Label: 'X' })];
        },
      });
      expect(query(fixture, '.tree-dropdown-trigger__clear')).not.toBeNull();
    });

    it('hides the clear button when there is no selection', () => {
      const fixture = renderDropdown({ inputs: { Clearable: true } });
      expect(query(fixture, '.tree-dropdown-trigger__clear')).toBeNull();
    });

    it('hides the clear button when Clearable is false even with a selection', () => {
      const fixture = renderDropdown({
        inputs: { Clearable: false },
        setup: (i) => {
          i.SelectedNodes = [leaf({ ID: 'x', Label: 'X' })];
        },
      });
      expect(query(fixture, '.tree-dropdown-trigger__clear')).toBeNull();
    });

    it('hides the clear button when disabled even with a selection', () => {
      const fixture = renderDropdown({
        inputs: { Clearable: true, Disabled: true },
        setup: (i) => {
          i.SelectedNodes = [leaf({ ID: 'x', Label: 'X' })];
        },
      });
      expect(query(fixture, '.tree-dropdown-trigger__clear')).toBeNull();
    });

    it('clearing emits ValueChange(null) and SelectionChange(null) and removes the selected text', () => {
      // Drive display via SelectedNodes only — setting Value here would invoke the
      // provider-backed display-text lookup, which is out of scope for this surface test.
      const fixture = renderDropdown({
        inputs: { Clearable: true },
        setup: (i) => {
          i.SelectedNodes = [leaf({ ID: 'x', Label: 'Chosen' })];
        },
      });
      const valueEvents = capture<CompositeKey | CompositeKey[] | null>(fixture.componentInstance.ValueChange);
      const selectionEvents = capture<TreeNode | TreeNode[] | null>(fixture.componentInstance.SelectionChange);

      click(fixture, '.tree-dropdown-trigger__clear');
      fixture.detectChanges();

      expect(valueEvents.length).toBe(1);
      expect(valueEvents[0]).toBeNull();
      expect(selectionEvents.length).toBe(1);
      expect(selectionEvents[0]).toBeNull();
      // placeholder shows again now that selection is cleared
      expect(hasClass(fixture, '.tree-dropdown-trigger__text', 'tree-dropdown-trigger__text--placeholder')).toBe(true);
    });
  });

  describe('disabled state', () => {
    it('adds the disabled modifier class to the wrapper and sets aria-disabled', () => {
      const fixture = renderDropdown({ inputs: { Disabled: true } });
      expect(hasClass(fixture, '.tree-dropdown', 'tree-dropdown--disabled')).toBe(true);
      expect(attr(fixture, '[role="combobox"]', 'aria-disabled')).toBe('true');
    });

    it('does not open the dropdown when a disabled trigger is clicked', () => {
      const fixture = renderDropdown({ inputs: { Disabled: true } });
      click(fixture, '[role="combobox"]');
      fixture.detectChanges();
      expect(fixture.componentInstance.IsOpen).toBe(false);
      expect(query(fixture, '.tree-dropdown-panel')).toBeNull();
    });
  });

  describe('combobox accessibility', () => {
    it('exposes combobox role with aria-expanded=false and aria-haspopup=tree while closed', () => {
      const fixture = renderDropdown();
      expect(attr(fixture, '.tree-dropdown-trigger', 'role')).toBe('combobox');
      expect(attr(fixture, '[role="combobox"]', 'aria-expanded')).toBe('false');
      expect(attr(fixture, '[role="combobox"]', 'aria-haspopup')).toBe('tree');
    });
  });

  describe('loading indicator in trigger', () => {
    it('shows the spinner when IsLoading and ShowLoadingInTrigger are both true', () => {
      const fixture = renderDropdown({
        inputs: { ShowLoadingInTrigger: true },
        setup: (i) => {
          i.IsLoading = true;
        },
      });
      expect(query(fixture, '.tree-dropdown-trigger__loading')).not.toBeNull();
    });

    it('hides the spinner when ShowLoadingInTrigger is false', () => {
      const fixture = renderDropdown({
        inputs: { ShowLoadingInTrigger: false },
        setup: (i) => {
          i.IsLoading = true;
        },
      });
      expect(query(fixture, '.tree-dropdown-trigger__loading')).toBeNull();
    });
  });

  describe('panel positioning classes', () => {
    it('renders the panel with the open + below classes when opened (no measured position)', () => {
      const fixture = renderDropdown({
        setup: (i) => {
          i.IsOpen = true;
        },
      });
      const panel = query(fixture, '.tree-dropdown-panel');
      expect(panel).not.toBeNull();
      expect(panel!.classList.contains('tree-dropdown-panel--open')).toBe(true);
      // Position is null (IsOpen set directly, no calculatePosition) -> defaults to below
      expect(panel!.classList.contains('tree-dropdown-panel--below')).toBe(true);
      expect(panel!.classList.contains('tree-dropdown-panel--above')).toBe(false);
    });

    it('renders the panel above when the computed position is renderAbove', () => {
      const fixture = renderDropdown({
        setup: (i) => {
          i.IsOpen = true;
          i.Position = { top: 0, left: 0, width: 100, maxHeight: 200, renderAbove: true };
        },
      });
      const panel = query(fixture, '.tree-dropdown-panel');
      expect(panel!.classList.contains('tree-dropdown-panel--above')).toBe(true);
      expect(panel!.classList.contains('tree-dropdown-panel--below')).toBe(false);
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────

/** A real mj-dialog (which listens on document:keydown.escape) hosting a tree dropdown. */
@Component({
  standalone: true,
  imports: [MJDialogComponent, NgTreesModule],
  template: `
    <mj-dialog [Visible]="true" [AutoFocus]="false" Title="Pick Category" (Close)="DialogCloses = DialogCloses + 1">
      <mj-tree-dropdown
        [BranchConfig]="BranchConfig"
        [AutoLoad]="false"
        [EnableSearch]="EnableSearch"
        [DropdownConfig]="DropdownConfig">
      </mj-tree-dropdown>
    </mj-dialog>
  `,
})
class TreeDropdownInClosingDialogHostComponent {
  BranchConfig = BRANCH_CONFIG;
  @Input() EnableSearch = true;
  @Input() DropdownConfig: TreeDropdownConfig = {};
  DialogCloses = 0;
}

/** A host wrapper listening for keydown around a tree dropdown; specs also register an earlier document listener. */
@Component({
  standalone: true,
  imports: [NgTreesModule],
  template: `
    <div class="escape-host" (keydown)="OnHostKeyDown($event)">
      <mj-tree-dropdown
        [BranchConfig]="BranchConfig"
        [AutoLoad]="false"
        [EnableSearch]="EnableSearch"
        [DropdownConfig]="DropdownConfig">
      </mj-tree-dropdown>
    </div>
  `,
})
class TreeDropdownEscapeHostComponent {
  BranchConfig = BRANCH_CONFIG;
  @Input() EnableSearch = true;
  @Input() DropdownConfig: TreeDropdownConfig = {};
  HostKeys: string[] = [];
  OnHostKeyDown(event: KeyboardEvent): void {
    this.HostKeys.push(event.key);
  }
}

/**
 * #5415: Escape while an mj-tree-dropdown panel is open must close ONLY the panel and return
 * focus to the trigger — even inside an mj-dialog whose document Escape listener was registered
 * before the dropdown opened. When closed, Escape must propagate normally to close the dialog.
 */
describe('TreeDropdownComponent — Escape inside mj-dialog (DOM)', () => {
  let pageKeys: string[] = [];
  const onPageKeyDown = (event: KeyboardEvent): void => {
    pageKeys.push(event.key);
  };
  beforeEach(() => {
    pageKeys = [];
    document.addEventListener('keydown', onPageKeyDown);
  });
  afterEach(() => {
    document.removeEventListener('keydown', onPageKeyDown);
  });

  const pressEscape = (target: EventTarget): KeyboardEvent => {
    const event = new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true, cancelable: true });
    target.dispatchEvent(event);
    return event;
  };

  it('Escape on the trigger while open closes only the panel and leaves mj-dialog open; second Escape closes the dialog', () => {
    const f = renderComponentFixture(TreeDropdownInClosingDialogHostComponent, {
      imports: [TreeDropdownInClosingDialogHostComponent],
      inputs: { EnableSearch: false },
    });
    const trigger = query(f, '.tree-dropdown-trigger') as HTMLElement;
    trigger.focus();
    trigger.click();
    f.detectChanges();
    expect(query(f, '.tree-dropdown-panel')).not.toBeNull();

    const firstEscape = pressEscape(trigger);
    f.detectChanges();

    expect(firstEscape.defaultPrevented).toBe(true);
    expect(query(f, '.tree-dropdown-panel')).toBeNull();
    expect(attr(f, '.tree-dropdown-trigger', 'aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(trigger);
    expect(f.componentInstance.DialogCloses).toBe(0);

    pressEscape(trigger);
    f.detectChanges();

    expect(f.componentInstance.DialogCloses).toBe(1);
  });

  it('Escape in the search input closes only the panel, returns focus to the trigger, and leaves mj-dialog open', () => {
    const f = renderComponentFixture(TreeDropdownInClosingDialogHostComponent, {
      imports: [TreeDropdownInClosingDialogHostComponent],
      inputs: { EnableSearch: true },
    });
    const trigger = query(f, '.tree-dropdown-trigger') as HTMLElement;
    trigger.click();
    f.detectChanges();
    const searchInput = query(f, '.tree-dropdown-search__input') as HTMLInputElement;
    expect(searchInput).not.toBeNull();
    searchInput.focus();

    const firstEscape = pressEscape(searchInput);
    f.detectChanges();

    expect(firstEscape.defaultPrevented).toBe(true);
    expect(query(f, '.tree-dropdown-panel')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(f.componentInstance.DialogCloses).toBe(0);

    pressEscape(trigger);
    f.detectChanges();

    expect(f.componentInstance.DialogCloses).toBe(1);
  });

  it('Escape inside the inner tree closes only the panel before the dialog listener runs and returns focus to the trigger', () => {
    const f = renderComponentFixture(TreeDropdownInClosingDialogHostComponent, {
      imports: [TreeDropdownInClosingDialogHostComponent],
      inputs: { EnableSearch: false },
    });
    const trigger = query(f, '.tree-dropdown-trigger') as HTMLElement;
    trigger.click();
    f.detectChanges();
    const treeContainer = query(f, '.tree-container') as HTMLElement;
    expect(treeContainer).not.toBeNull();
    treeContainer.focus();

    const firstEscape = pressEscape(treeContainer);
    f.detectChanges();

    expect(firstEscape.defaultPrevented).toBe(true);
    expect(query(f, '.tree-dropdown-panel')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(f.componentInstance.DialogCloses).toBe(0);

    pressEscape(trigger);
    f.detectChanges();

    expect(f.componentInstance.DialogCloses).toBe(1);
  });

  it('Escape on document.body while open closes only the panel BEFORE the earlier mj-dialog listener fires', () => {
    // This is the core race from #5415: mj-dialog registered its document listener when opened,
    // BEFORE mj-tree-dropdown opened and registered its listener.
    const f = renderComponentFixture(TreeDropdownInClosingDialogHostComponent, {
      imports: [TreeDropdownInClosingDialogHostComponent],
    });
    const trigger = query(f, '.tree-dropdown-trigger') as HTMLElement;
    trigger.click();
    f.detectChanges();
    expect(query(f, '.tree-dropdown-panel')).not.toBeNull();

    (document.activeElement as HTMLElement | null)?.blur();
    expect(document.activeElement).toBe(document.body);

    const firstEscape = pressEscape(document.body);
    f.detectChanges();

    expect(firstEscape.defaultPrevented).toBe(true);
    expect(query(f, '.tree-dropdown-panel')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(f.componentInstance.DialogCloses).toBe(0);
    expect(pageKeys).toEqual([]);

    pressEscape(trigger);
    f.detectChanges();

    expect(f.componentInstance.DialogCloses).toBe(1);
  });

  it('Escape while closed reaches both the host wrapper and document listeners', () => {
    const f = renderComponentFixture(TreeDropdownEscapeHostComponent, {
      imports: [TreeDropdownEscapeHostComponent],
    });
    const trigger = query(f, '.tree-dropdown-trigger') as HTMLElement;
    trigger.focus();
    expect(query(f, '.tree-dropdown-panel')).toBeNull();

    const escape = pressEscape(trigger);
    f.detectChanges();

    expect(escape.defaultPrevented).toBe(false);
    expect(f.componentInstance.HostKeys).toEqual(['Escape']);
    expect(pageKeys).toEqual(['Escape']);
  });

  it('Escape while open does not reach the host wrapper or earlier document listener', () => {
    const f = renderComponentFixture(TreeDropdownEscapeHostComponent, {
      imports: [TreeDropdownEscapeHostComponent],
    });
    const trigger = query(f, '.tree-dropdown-trigger') as HTMLElement;
    trigger.click();
    f.detectChanges();
    const searchInput = query(f, '.tree-dropdown-search__input') as HTMLInputElement;
    searchInput.focus();

    const escape = pressEscape(searchInput);
    f.detectChanges();

    expect(escape.defaultPrevented).toBe(true);
    expect(query(f, '.tree-dropdown-panel')).toBeNull();
    expect(f.componentInstance.HostKeys).toEqual([]);
    expect(pageKeys).toEqual([]);
    expect(document.activeElement).toBe(trigger);
  });

  it('honours DropdownConfig.CloseOnEscape = false and lets Escape reach the dialog', () => {
    const f = renderComponentFixture(TreeDropdownInClosingDialogHostComponent, {
      imports: [TreeDropdownInClosingDialogHostComponent],
      inputs: { DropdownConfig: { CloseOnEscape: false } },
    });
    const trigger = query(f, '.tree-dropdown-trigger') as HTMLElement;
    trigger.click();
    f.detectChanges();
    expect(query(f, '.tree-dropdown-panel')).not.toBeNull();

    pressEscape(trigger);
    f.detectChanges();

    expect(query(f, '.tree-dropdown-panel')).not.toBeNull();
    expect(f.componentInstance.DialogCloses).toBe(1);
  });
});

/**
 * @fileoverview L1 framework-free vanilla DOM Filter Pill Bar controller.
 * Displays active `CompositeFilterDescriptor` rules/groups as removable semantic pills.
 * @module @memberjunction/filter-core/dom
 */

import {
  BuildGenericFilterPills,
  CloneCompositeFilter,
  CreateEmptyFilter,
  RemoveFilterAtPath,
  type FilterFieldInfo,
} from "../filter-types.js";
import type { CompositeFilterDescriptor } from "../filter-protocol.js";

export interface MJFilterPillBarControllerOptions {
  Container: HTMLElement;
  Fields: ReadonlyArray<FilterFieldInfo>;
  Value?: CompositeFilterDescriptor | null;
  Disabled?: boolean;
  ShowClearAll?: boolean;
  OnChange?: (next: CompositeFilterDescriptor) => void;
  OnClearAll?: () => void;
}

export class MJFilterPillBarController {
  private readonly container: HTMLElement;
  private fields: ReadonlyArray<FilterFieldInfo>;
  private value: CompositeFilterDescriptor;
  private disabled: boolean;
  private showClearAll: boolean;
  private onChange?: (next: CompositeFilterDescriptor) => void;
  private onClearAll?: () => void;
  private destroyed = false;

  public constructor(options: MJFilterPillBarControllerOptions) {
    this.container = options.Container;
    this.fields = options.Fields;
    this.value = CloneCompositeFilter(options.Value);
    this.disabled = Boolean(options.Disabled);
    this.showClearAll = options.ShowClearAll ?? true;
    this.onChange = options.OnChange;
    this.onClearAll = options.OnClearAll;
    this.render();
  }

  public Update(patch: {
    Fields?: ReadonlyArray<FilterFieldInfo>;
    Value?: CompositeFilterDescriptor | null;
    Disabled?: boolean;
  }): void {
    if (this.destroyed) return;
    if (patch.Fields) this.fields = patch.Fields;
    if (patch.Value !== undefined) this.value = CloneCompositeFilter(patch.Value);
    if (patch.Disabled !== undefined) this.disabled = patch.Disabled;
    this.render();
  }

  public Destroy(): void {
    this.destroyed = true;
    this.container.replaceChildren();
  }

  private render(): void {
    if (this.destroyed) return;
    const pills = BuildGenericFilterPills(this.value, this.fields);
    if (pills.length === 0) {
      this.container.replaceChildren();
      return;
    }

    const bar = document.createElement("div");
    bar.className = "mj-flt-pill-bar";
    bar.setAttribute("role", "region");
    bar.setAttribute("aria-label", "Active filter rules");
    bar.setAttribute("data-testid", "mj-filter-pill-bar");

    const list = document.createElement("div");
    list.className = "mj-flt-pill-list";
    for (const pill of pills) {
      const chip = document.createElement("span");
      chip.className = `mj-flt-pill${pill.Kind === "group" ? " mj-flt-pill--group" : ""}`;
      chip.setAttribute("data-pill-id", pill.Id);
      const text = document.createElement("span");
      text.className = "mj-flt-pill__text";
      text.textContent = pill.Label;
      chip.append(text);

      if (pill.Removable && !this.disabled) {
        const rm = document.createElement("button");
        rm.type = "button";
        rm.className = "mj-flt-pill__remove";
        rm.setAttribute("aria-label", `Remove filter: ${pill.Label}`);
        rm.textContent = "×";
        rm.addEventListener("click", () => {
          const next = RemoveFilterAtPath(this.value, pill.Path);
          this.value = next;
          this.render();
          this.onChange?.(next);
        });
        chip.append(rm);
      }
      list.append(chip);
    }
    bar.append(list);

    if (this.showClearAll && !this.disabled) {
      const clearBtn = document.createElement("button");
      clearBtn.type = "button";
      clearBtn.className = "mj-flt-pill-clear";
      clearBtn.textContent = "Clear all";
      clearBtn.addEventListener("click", () => {
        const empty = CreateEmptyFilter(this.value.logic);
        this.value = empty;
        this.render();
        this.onChange?.(empty);
        this.onClearAll?.();
      });
      bar.append(clearBtn);
    }

    this.container.replaceChildren(bar);
  }
}

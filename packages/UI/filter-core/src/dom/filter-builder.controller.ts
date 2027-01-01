/**
 * @fileoverview L1 framework-free vanilla DOM Filter Builder controller.
 * Standard MJ visual `CompositeFilterDescriptor` builder supporting nested AND/OR groups,
 * typed value pickers (boolean, valueList, number, date, string, list `in`/`notin`),
 * per-field or global `AllowedOperators`, natural-language summary preview, and `--mj-*` tokens.
 * @module @memberjunction/filter-core/dom
 */

import {
  FILTER_OPERATOR_LABELS,
  IsCompositeFilter,
  IsSimpleFilter,
  type CompositeFilterDescriptor,
  type FilterDescriptor,
  type FilterLogic,
  type FilterOperator,
} from "../filter-protocol.js";
import {
  CloneCompositeFilter,
  CreateEmptyFilter,
  CreateFilterRule,
  type FilterFieldInfo,
} from "../filter-types.js";
import { GetOperatorsForType, OperatorRequiresValue } from "../operators.js";

export interface MJFilterBuilderControllerOptions {
  Container: HTMLElement;
  Fields: ReadonlyArray<FilterFieldInfo>;
  Value?: CompositeFilterDescriptor | null;
  AllowedOperators?: ReadonlyArray<FilterOperator>;
  AllowGroups?: boolean;
  MaxDepth?: number;
  Disabled?: boolean;
  ShowSummary?: boolean;
  ShowClearButton?: boolean;
  ShowApplyButton?: boolean;
  AriaLabel?: string;
  OnChange?: (next: CompositeFilterDescriptor) => void;
  OnApply?: (current: CompositeFilterDescriptor) => void;
  OnClear?: () => void;
}

export class MJFilterBuilderController {
  private readonly container: HTMLElement;
  private fields: ReadonlyArray<FilterFieldInfo>;
  private value: CompositeFilterDescriptor;
  private allowedOperators?: ReadonlyArray<FilterOperator>;
  private allowGroups: boolean;
  private maxDepth: number;
  private disabled: boolean;
  private showSummary: boolean;
  private showClearButton: boolean;
  private showApplyButton: boolean;
  private ariaLabel: string;
  private onChange?: (next: CompositeFilterDescriptor) => void;
  private onApply?: (current: CompositeFilterDescriptor) => void;
  private onClear?: () => void;
  private destroyed = false;

  public constructor(options: MJFilterBuilderControllerOptions) {
    this.container = options.Container;
    this.fields = options.Fields;
    this.value = CloneCompositeFilter(options.Value);
    this.allowedOperators = options.AllowedOperators;
    this.allowGroups = options.AllowGroups ?? true;
    this.maxDepth = options.MaxDepth ?? 3;
    this.disabled = Boolean(options.Disabled);
    this.showSummary = options.ShowSummary ?? true;
    this.showClearButton = options.ShowClearButton ?? false;
    this.showApplyButton = options.ShowApplyButton ?? false;
    this.ariaLabel = options.AriaLabel ?? "Filter builder";
    this.onChange = options.OnChange;
    this.onApply = options.OnApply;
    this.onClear = options.OnClear;
    this.render();
  }

  public Update(patch: {
    Fields?: ReadonlyArray<FilterFieldInfo>;
    Value?: CompositeFilterDescriptor | null;
    AllowedOperators?: ReadonlyArray<FilterOperator>;
    AllowGroups?: boolean;
    MaxDepth?: number;
    Disabled?: boolean;
    ShowSummary?: boolean;
  }): void {
    if (this.destroyed) return;
    if (patch.Fields) this.fields = patch.Fields;
    if (patch.Value !== undefined) this.value = CloneCompositeFilter(patch.Value);
    if (patch.AllowedOperators !== undefined) this.allowedOperators = patch.AllowedOperators;
    if (patch.AllowGroups !== undefined) this.allowGroups = patch.AllowGroups;
    if (patch.MaxDepth !== undefined) this.maxDepth = patch.MaxDepth;
    if (patch.Disabled !== undefined) this.disabled = patch.Disabled;
    if (patch.ShowSummary !== undefined) this.showSummary = patch.ShowSummary;
    this.render();
  }

  public GetValue(): CompositeFilterDescriptor {
    return CloneCompositeFilter(this.value);
  }

  public Destroy(): void {
    this.destroyed = true;
    this.container.replaceChildren();
  }

  private emitChange(): void {
    this.render();
    this.onChange?.(CloneCompositeFilter(this.value));
  }

  private defaultRule(): FilterDescriptor {
    const first = this.fields[0];
    if (!first) return CreateFilterRule("", "eq", "");
    const ops = GetOperatorsForType(first.type, first.allowedOperators ?? this.allowedOperators);
    const op: FilterOperator = ops[0]?.value ?? "eq";
    const defaultVal =
      first.type === "boolean"
        ? true
        : first.valueList && first.valueList.length > 0
          ? first.valueList[0].value
          : first.type === "number"
            ? 0
            : "";
    return CreateFilterRule(first.name, op, defaultVal);
  }

  private render(): void {
    if (this.destroyed) return;
    const shell = document.createElement("div");
    shell.className = "mj-flt-builder";
    shell.setAttribute("role", "region");
    shell.setAttribute("aria-label", this.ariaLabel);
    shell.setAttribute("data-testid", "mj-filter-builder");

    shell.append(this.renderGroup(this.value, 0, null));

    if (this.showSummary && this.value.filters.length > 0) {
      const sumBox = document.createElement("div");
      sumBox.className = "mj-flt-summary";
      sumBox.setAttribute("data-testid", "mj-filter-summary");
      const label = document.createElement("div");
      label.className = "mj-flt-summary__label";
      label.textContent = "FILTER EXPRESSION";
      const pre = document.createElement("pre");
      pre.className = "mj-flt-summary__code";
      pre.textContent = this.formatPlainTextSummary(this.value, 0);
      sumBox.append(label, pre);
      shell.append(sumBox);
    }

    if (this.showClearButton || this.showApplyButton) {
      const footer = document.createElement("div");
      footer.className = "mj-flt-footer";
      if (this.showClearButton) {
        const clearBtn = document.createElement("button");
        clearBtn.type = "button";
        clearBtn.className = "mj-flt-btn mj-flt-btn--outline";
        clearBtn.disabled = this.disabled;
        clearBtn.textContent = "Clear";
        clearBtn.addEventListener("click", () => {
          this.value = CreateEmptyFilter("and");
          this.emitChange();
          this.onClear?.();
        });
        footer.append(clearBtn);
      }
      if (this.showApplyButton) {
        const applyBtn = document.createElement("button");
        applyBtn.type = "button";
        applyBtn.className = "mj-flt-btn mj-flt-btn--primary";
        applyBtn.disabled = this.disabled;
        applyBtn.textContent = "Apply";
        applyBtn.addEventListener("click", () => this.onApply?.(CloneCompositeFilter(this.value)));
        footer.append(applyBtn);
      }
      shell.append(footer);
    }

    this.container.replaceChildren(shell);
  }

  private renderGroup(
    group: CompositeFilterDescriptor,
    depth: number,
    removeSelf: (() => void) | null,
  ): HTMLElement {
    const box = document.createElement("div");
    box.className = `mj-flt-group${depth > 0 ? " mj-flt-group--nested" : ""}`;
    box.setAttribute("data-filter-depth", String(depth));

    const header = document.createElement("div");
    header.className = "mj-flt-group__header";

    const logicWrap = document.createElement("div");
    logicWrap.className = "mj-flt-logic-toggle";
    logicWrap.setAttribute("role", "group");
    logicWrap.setAttribute("aria-label", "Match logic");

    const makeLogicBtn = (logic: FilterLogic, text: string) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `mj-flt-logic-btn${group.logic === logic ? " mj-flt-logic-btn--active" : ""}`;
      b.disabled = this.disabled;
      b.textContent = text;
      b.setAttribute("aria-pressed", String(group.logic === logic));
      b.addEventListener("click", () => {
        if (group.logic !== logic) {
          group.logic = logic;
          this.emitChange();
        }
      });
      return b;
    };
    logicWrap.append(
      makeLogicBtn("and", "Match ALL (AND)"),
      makeLogicBtn("or", "Match ANY (OR)"),
    );
    header.append(logicWrap);

    const actions = document.createElement("div");
    actions.className = "mj-flt-group__actions";

    const addRuleBtn = document.createElement("button");
    addRuleBtn.type = "button";
    addRuleBtn.className = "mj-flt-btn mj-flt-btn--outline mj-flt-btn--xs";
    addRuleBtn.disabled = this.disabled || this.fields.length === 0;
    addRuleBtn.setAttribute("data-testid", depth === 0 ? "mj-filter-add-rule" : `mj-filter-add-rule-d${depth}`);
    addRuleBtn.textContent = "+ Add Rule";
    addRuleBtn.addEventListener("click", () => {
      group.filters.push(this.defaultRule());
      this.emitChange();
    });
    actions.append(addRuleBtn);

    if (this.allowGroups && depth < this.maxDepth) {
      const addGroupBtn = document.createElement("button");
      addGroupBtn.type = "button";
      addGroupBtn.className = "mj-flt-btn mj-flt-btn--outline mj-flt-btn--xs";
      addGroupBtn.disabled = this.disabled || this.fields.length === 0;
      addGroupBtn.setAttribute("data-testid", depth === 0 ? "mj-filter-add-group" : `mj-filter-add-group-d${depth}`);
      addGroupBtn.textContent = "+ Add Group";
      addGroupBtn.addEventListener("click", () => {
        group.filters.push({
          logic: group.logic === "and" ? "or" : "and",
          filters: [this.defaultRule()],
        });
        this.emitChange();
      });
      actions.append(addGroupBtn);
    }

    if (removeSelf) {
      const rmGroupBtn = document.createElement("button");
      rmGroupBtn.type = "button";
      rmGroupBtn.className = "mj-flt-icon-btn";
      rmGroupBtn.disabled = this.disabled;
      rmGroupBtn.setAttribute("aria-label", "Remove filter group");
      rmGroupBtn.textContent = "×";
      rmGroupBtn.addEventListener("click", removeSelf);
      actions.append(rmGroupBtn);
    }

    header.append(actions);
    box.append(header);

    const body = document.createElement("div");
    body.className = "mj-flt-group__body";

    if (group.filters.length === 0) {
      const empty = document.createElement("div");
      empty.className = "mj-flt-empty";
      empty.textContent = "No filter rules yet. Click + Add Rule to match conditions.";
      body.append(empty);
    } else {
      group.filters.forEach((item, idx) => {
        const removeItem = () => {
          group.filters.splice(idx, 1);
          this.emitChange();
        };
        if (IsCompositeFilter(item)) {
          body.append(this.renderGroup(item, depth + 1, removeItem));
        } else if (IsSimpleFilter(item)) {
          body.append(this.renderRuleRow(item, idx, removeItem));
        }
      });
    }

    box.append(body);
    return box;
  }

  private renderRuleRow(rule: FilterDescriptor, idx: number, onRemove: () => void): HTMLElement {
    const row = document.createElement("div");
    row.className = "mj-flt-rule-row";
    row.setAttribute("data-testid", `mj-filter-rule-row-${idx}`);

    const fieldInfo = this.fields.find((f) => f.name === rule.field) ?? this.fields[0];

    // 1. Field select
    const fieldSelect = document.createElement("select");
    fieldSelect.className = "mj-flt-select mj-flt-select--field";
    fieldSelect.disabled = this.disabled;
    fieldSelect.setAttribute("aria-label", "Filter field");
    for (const f of this.fields) {
      const opt = document.createElement("option");
      opt.value = f.name;
      opt.textContent = f.displayName;
      if (f.name === rule.field) opt.selected = true;
      fieldSelect.append(opt);
    }
    fieldSelect.addEventListener("change", () => {
      const nextField = this.fields.find((f) => f.name === fieldSelect.value);
      rule.field = fieldSelect.value;
      if (nextField) {
        const nextOps = GetOperatorsForType(nextField.type, nextField.allowedOperators ?? this.allowedOperators);
        if (!nextOps.some((o) => o.value === rule.operator)) {
          rule.operator = nextOps[0]?.value ?? "eq";
        }
        rule.value =
          nextField.type === "boolean"
            ? true
            : nextField.valueList && nextField.valueList.length > 0
              ? nextField.valueList[0].value
              : nextField.type === "number"
                ? 0
                : "";
      }
      this.emitChange();
    });
    row.append(fieldSelect);

    // 2. Operator select
    const ops = fieldInfo
      ? GetOperatorsForType(fieldInfo.type, fieldInfo.allowedOperators ?? this.allowedOperators)
      : GetOperatorsForType("string", this.allowedOperators);
    const opSelect = document.createElement("select");
    opSelect.className = "mj-flt-select mj-flt-select--op";
    opSelect.disabled = this.disabled;
    opSelect.setAttribute("aria-label", "Filter operator");
    for (const o of ops) {
      const opt = document.createElement("option");
      opt.value = o.value;
      opt.textContent = o.label;
      if (o.value === rule.operator) opt.selected = true;
      opSelect.append(opt);
    }
    opSelect.addEventListener("change", () => {
      rule.operator = opSelect.value as FilterOperator;
      if (!OperatorRequiresValue(rule.operator)) {
        rule.value = null;
      }
      this.emitChange();
    });
    row.append(opSelect);

    // 3. Typed value control
    if (OperatorRequiresValue(rule.operator)) {
      row.append(this.renderValueControl(rule, fieldInfo));
    }

    // 4. Remove button
    const rmBtn = document.createElement("button");
    rmBtn.type = "button";
    rmBtn.className = "mj-flt-icon-btn";
    rmBtn.disabled = this.disabled;
    rmBtn.setAttribute("aria-label", "Remove rule");
    rmBtn.textContent = "×";
    rmBtn.addEventListener("click", onRemove);
    row.append(rmBtn);

    return row;
  }

  private renderValueControl(rule: FilterDescriptor, fieldInfo: FilterFieldInfo | undefined): HTMLElement {
    const isListOp = rule.operator === "in" || rule.operator === "notin";

    if (!isListOp && fieldInfo?.type === "boolean") {
      const sel = document.createElement("select");
      sel.className = "mj-flt-select mj-flt-select--val";
      sel.disabled = this.disabled;
      sel.setAttribute("aria-label", "Boolean value");
      for (const [val, lbl] of [
        ["true", "true"],
        ["false", "false"],
      ]) {
        const opt = document.createElement("option");
        opt.value = val;
        opt.textContent = lbl;
        if (String(Boolean(rule.value)) === val) opt.selected = true;
        sel.append(opt);
      }
      sel.addEventListener("change", () => {
        rule.value = sel.value === "true";
        this.emitChange();
      });
      return sel;
    }

    if (!isListOp && fieldInfo?.valueList && fieldInfo.valueList.length > 0) {
      const sel = document.createElement("select");
      sel.className = "mj-flt-select mj-flt-select--val";
      sel.disabled = this.disabled;
      sel.setAttribute("aria-label", "Select value");
      for (const item of fieldInfo.valueList) {
        const opt = document.createElement("option");
        opt.value = String(item.value);
        opt.textContent = item.label;
        if (String(rule.value) === String(item.value)) opt.selected = true;
        sel.append(opt);
      }
      sel.addEventListener("change", () => {
        const found = fieldInfo.valueList?.find((v) => String(v.value) === sel.value);
        rule.value = found ? found.value : sel.value;
        this.emitChange();
      });
      return sel;
    }

    const input = document.createElement("input");
    input.className = "mj-flt-input";
    input.disabled = this.disabled;
    input.setAttribute("aria-label", "Filter value");
    if (rule.operator === "between") {
      const wrap = document.createElement("div");
      wrap.className = "mj-flt-between-row";
      const pair = Array.isArray(rule.value) ? rule.value : ["", ""];
      const inputType = fieldInfo?.type === "number" ? "number" : fieldInfo?.type === "date" ? "date" : "text";
      const lo = document.createElement("input");
      lo.className = "mj-flt-input";
      lo.type = inputType;
      lo.disabled = this.disabled;
      lo.value = pair[0] === null || pair[0] === undefined ? "" : String(pair[0]);
      const hi = document.createElement("input");
      hi.className = "mj-flt-input";
      hi.type = inputType;
      hi.disabled = this.disabled;
      hi.value = pair[1] === null || pair[1] === undefined ? "" : String(pair[1]);
      const syncPair = () => {
        const parseVal = (raw: string) =>
          fieldInfo?.type === "number" && raw.trim() !== "" && Number.isFinite(Number(raw)) ? Number(raw) : raw;
        rule.value = [parseVal(lo.value), parseVal(hi.value)];
        this.emitChange();
      };
      lo.addEventListener("change", syncPair);
      hi.addEventListener("change", syncPair);
      wrap.append(lo, hi);
      return wrap;
    }

    if (isListOp) {
      input.type = "text";
      input.placeholder = "comma-separated values";
      input.value = Array.isArray(rule.value)
        ? rule.value.map(String).join(", ")
        : rule.value === null || rule.value === undefined
          ? ""
          : String(rule.value);
      input.addEventListener("change", () => {
        const tokens = input.value
          .split(",")
          .map((s) => s.trim())
          .filter((s) => s.length > 0);
        rule.value =
          fieldInfo?.type === "number"
            ? tokens.map((t) => (Number.isFinite(Number(t)) ? Number(t) : t))
            : tokens;
        this.emitChange();
      });
    } else if (fieldInfo?.type === "number") {
      input.type = "number";
      input.value = rule.value === null || rule.value === undefined ? "" : String(rule.value);
      input.addEventListener("change", () => {
        const parsed = Number(input.value);
        rule.value = Number.isFinite(parsed) ? parsed : 0;
        this.emitChange();
      });
    } else if (fieldInfo?.type === "date") {
      input.type = "date";
      input.value = rule.value === null || rule.value === undefined ? "" : String(rule.value);
      input.addEventListener("change", () => {
        rule.value = input.value;
        this.emitChange();
      });
    } else {
      input.type = "text";
      input.placeholder = "Enter value...";
      input.value = rule.value === null || rule.value === undefined ? "" : String(rule.value);
      input.addEventListener("change", () => {
        rule.value = input.value;
        this.emitChange();
      });
    }
    return input;
  }

  private formatPlainTextSummary(group: CompositeFilterDescriptor, depth: number): string {
    const indent = "  ".repeat(depth);
    const parts: string[] = [];
    for (const item of group.filters) {
      if (IsCompositeFilter(item)) {
        const inner = this.formatPlainTextSummary(item, depth + 1);
        if (inner) parts.push(`(
${inner}
${indent})`);
      } else if (IsSimpleFilter(item) && item.field) {
        const f = this.fields.find((fld) => fld.name === item.field);
        const label = f?.displayName || item.field;
        const op = FILTER_OPERATOR_LABELS[item.operator] || item.operator;
        if (!OperatorRequiresValue(item.operator)) {
          parts.push(`${label} ${op}`);
        } else {
          const val = Array.isArray(item.value) ? `[${item.value.map(String).join(", ")}]` : String(item.value ?? "");
          parts.push(`${label} ${op} ${val}`);
        }
      }
    }
    const joiner = `
${indent}${group.logic === "or" ? "OR" : "AND"}
${indent}`;
    return `${indent}${parts.join(joiner)}`;
  }
}

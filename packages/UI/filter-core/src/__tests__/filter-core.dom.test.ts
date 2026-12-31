import { describe, it, expect, vi } from "vitest";
import {
  BuildGenericFilterPills,
  CountFilterRules,
  CreateFilterRule,
  type FilterFieldInfo,
} from "../filter-types.js";
import { MJFilterBuilderController } from "../dom/filter-builder.controller.js";
import { MJFilterPillBarController } from "../dom/filter-pill-bar.controller.js";

const FIELDS: FilterFieldInfo[] = [
  { name: "Sender.IsColleague", displayName: "Sender is colleague", type: "boolean", allowedOperators: ["eq", "neq"] },
  {
    name: "Sender.TrustLevel",
    displayName: "Sender trust level",
    type: "string",
    valueList: [
      { value: "owner", label: "Owner" },
      { value: "colleague", label: "Colleague" },
      { value: "external", label: "External" },
    ],
  },
];

describe("@memberjunction/filter-core — MJFilterBuilderController & MJFilterPillBarController", () => {
  it("supports adding rules, nested groups, summary preview, and pill removal", () => {
    const builderHost = document.createElement("div");
    const onChange = vi.fn();

    const builder = new MJFilterBuilderController({
      Container: builderHost,
      Fields: FIELDS,
      Value: {
        logic: "and",
        filters: [CreateFilterRule("Sender.IsColleague", "eq", true)],
      },
      AllowGroups: true,
      ShowSummary: true,
      OnChange: onChange,
    });

    expect(builderHost.querySelector("[data-testid=\"mj-filter-summary\"]")?.textContent).toContain("Sender is colleague");
    builderHost.querySelector<HTMLButtonElement>("[data-testid=\"mj-filter-add-group\"]")?.click();
    expect(onChange).toHaveBeenCalledTimes(1);
    const updated = builder.GetValue();
    expect(CountFilterRules(updated)).toBe(2);

    const pillHost = document.createElement("div");
    const pillChange = vi.fn();
    const pills = new MJFilterPillBarController({
      Container: pillHost,
      Fields: FIELDS,
      Value: updated,
      OnChange: pillChange,
    });
    expect(BuildGenericFilterPills(updated, FIELDS)).toHaveLength(2);
    pillHost.querySelector<HTMLButtonElement>(".mj-flt-pill__remove")?.click();
    expect(pillChange).toHaveBeenCalledTimes(1);
    expect(pillChange.mock.calls[0][0].filters).toHaveLength(1);

    builder.Destroy();
    pills.Destroy();
  });
});

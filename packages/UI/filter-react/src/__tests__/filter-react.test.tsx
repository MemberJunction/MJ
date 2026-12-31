import { describe, it, expect, vi } from "vitest";
import { render, fireEvent } from "@testing-library/react";
import { CreateFilterRule, type FilterFieldInfo } from "@memberjunction/filter-core";
import { MJFilterBuilder } from "../MJFilterBuilder.js";
import { MJFilterPillBar } from "../MJFilterPillBar.js";

const FIELDS: FilterFieldInfo[] = [
  { name: "Sender.IsColleague", displayName: "Sender is colleague", type: "boolean" },
];

describe("@memberjunction/filter-react", () => {
  it("renders MJFilterBuilder and MJFilterPillBar and relays mutations", () => {
    const onChange = vi.fn();
    const initial = { logic: "and" as const, filters: [CreateFilterRule("Sender.IsColleague", "eq", true)] };
    const { getByTestId } = render(
      <div>
        <MJFilterPillBar Fields={FIELDS} Value={initial} OnChange={onChange} />
        <MJFilterBuilder Fields={FIELDS} Value={initial} OnChange={onChange} />
      </div>,
    );
    expect(getByTestId("mj-filter-pill-bar").textContent).toContain("Sender is colleague");
    fireEvent.click(getByTestId("mj-filter-add-rule"));
    expect(onChange).toHaveBeenCalledTimes(1);
  });
});

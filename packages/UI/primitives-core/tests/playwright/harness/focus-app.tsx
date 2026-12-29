import { createElement, useEffect } from "react"; // mj-ui-layers-allow: G6 Playwright browser harness exercises ./react tracer binding
import { createRoot } from "react-dom/client"; // mj-ui-layers-allow: G6 Playwright browser harness exercises ./react tracer binding
import { Badge, Card, CardBody, CardHeader, Row, RowContent, RowLeading, RowTrailing, StatTile, Surface } from "../../../dist/react/index.js";

function FocusHarnessApp() {
  useEffect(() => {
    document.body.dataset["focusHarnessReady"] = "true";
  }, []);

  return createElement(
    "div",
    { className: "focus-list" },
    createElement(
      Surface,
      {
        id: "focus-surface",
        Level: "base",
        Interactive: true,
        Padding: "md",
        role: "button",
        tabIndex: 0,
        "aria-label": "Interactive Surface",
      },
      createElement("span", null, "Interactive Surface"),
    ),
    createElement(
      Row,
      {
        id: "focus-row",
        Interactive: true,
        ItemRole: "button",
        "aria-label": "Interactive Row",
      },
      createElement(RowLeading, null, "Active"),
      createElement(RowContent, null, "Interactive Row"),
      createElement(RowTrailing, null, "Action"),
    ),
    createElement(
      "div",
      null,
      createElement(
        Badge,
        {
          id: "focus-badge",
          Tone: "info",
          Variant: "subtle",
          Size: "md",
          Pill: true,
          Interactive: true,
          AriaLabel: "Interactive Badge",
        },
        "Interactive Badge",
      ),
    ),
    createElement(
      Card,
      {
        id: "focus-card",
        Level: "elevated",
        Elevation: "sm",
        Interactive: true,
        Padding: "md",
        Gap: "xs",
        AriaLabel: "Interactive Card",
      },
      createElement(CardHeader, null, createElement("span", null, "Interactive Card")),
      createElement(CardBody, null, createElement("span", null, "Focusable card surface")),
    ),
    createElement(StatTile, {
      id: "focus-stat-tile",
      Interactive: true,
      Size: "sm",
      Tone: "success",
      Label: "Throughput",
      Value: 984,
      Unit: "req/s",
      FormattedDelta: "+12%",
      Trend: "up",
      BadgeText: "Live",
      IconName: "activity",
      SparklineValues: [4, 8, 6, 12, 14],
    }),
  );
}

const rootEl = document.getElementById("focus-root");
if (rootEl) {
  createRoot(rootEl).render(createElement(FocusHarnessApp));
}

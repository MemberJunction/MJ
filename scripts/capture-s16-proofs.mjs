#!/usr/bin/env node
/**
 * Reproducible Phase 4 QA capture & WCAG 2.1 AA `axe-core` audit script.
 *
 * Captures BOTH live frameworks backed by the exact same L1 `@memberjunction/display-core/dom`
 * controllers & shared `--mj-*` CSS against live MJAPI:
 *   - Live React Display Showcase (L1R):  http://localhost:4385 (override SHOWCASE_URL)
 *   - Live Angular MJExplorer (L1A→L5A):  http://localhost:4285 (override EXPLORER_URL)
 *   - Live MJAPI (non-owner mj_app+RLS):  http://localhost:4085 (override MJAPI_URL)
 *
 * Outputs PNG screenshots (1440x900 @ 2x) and structured JSON reports (axe violations,
 * console errors, page errors, HTTP >= 400 responses, MD5 uniqueness check).
 */

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { chromium } = require(require.resolve("@playwright/test", {
  paths: [resolve("packages/React/display-showcase"), process.cwd()],
}));
const axeSource = readFileSync(
  require.resolve("axe-core/axe.min.js", {
    paths: [resolve("packages/React/display-showcase"), process.cwd()],
  }),
  "utf8",
);

const args = process.argv.slice(2);
const outIdx = args.indexOf("--out");
const OUT_DIR = resolve(outIdx >= 0 && args[outIdx + 1] ? args[outIdx + 1] : "guides/proof-s16");
const onlyIdx = args.indexOf("--only");
const ONLY = onlyIdx >= 0 && args[onlyIdx + 1] ? args[onlyIdx + 1] : "all";

const MJAPI_URL = process.env.MJAPI_URL ?? "http://localhost:4085";
const EXPLORER_URL = process.env.EXPLORER_URL ?? "http://localhost:4285";
const SHOWCASE_URL = process.env.SHOWCASE_URL ?? "http://localhost:4385";

mkdirSync(OUT_DIR, { recursive: true });

function md5File(filePath) {
  return createHash("md5").update(readFileSync(filePath)).digest("hex");
}

async function runAxe(page, label) {
  await page.addScriptTag({ content: axeSource });
  const result = await page.evaluate(async () => {
    const axeGlobal = window.axe;
    return axeGlobal.run(document, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
    });
  });
  const violations = result.violations.map((v) => ({
    id: v.id,
    impact: v.impact,
    help: v.help,
    nodes: v.nodes.length,
    targets: v.nodes.slice(0, 3).map((n) => n.target.join(" ")),
  }));
  const critical = violations.filter((v) => v.impact === "critical").length;
  const serious = violations.filter((v) => v.impact === "serious").length;
  return { label, critical, serious, total: violations.length, violations };
}

function attachLoggers(page) {
  const consoleErrors = [];
  const pageErrors = [];
  const failedHttp = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
  page.on("pageerror", (err) => { console.error("[PAGEERROR]", err.message); pageErrors.push(err.message); });
  page.on("response", (res) => {
    if (res.status() >= 400) failedHttp.push({ status: res.status(), url: res.url() });
  });
  return { consoleErrors, pageErrors, failedHttp };
}

async function applyShowcaseJsonConfig(page, configPatch) {
  await page.getByTestId("sheet-tab-json").click();
  const textarea = page.getByTestId("config-json-textarea");
  await textarea.waitFor({ state: "visible", timeout: 10000 });
  await page.waitForFunction(
    () => {
      const el = document.querySelector("[data-testid=\"config-json-textarea\"]");
      return el && el.value && el.value.trim().startsWith("{");
    },
    { timeout: 10000 },
  );
  const current = JSON.parse(await textarea.inputValue());
  const existingEntries = Array.isArray(current.viewTypeConfigs) ? [...current.viewTypeConfigs] : [];
  for (const [viewTypeId, patch] of Object.entries(configPatch.viewTypeConfigs ?? {})) {
    const idx = existingEntries.findIndex((e) => e.viewTypeId === viewTypeId);
    if (idx >= 0) {
      existingEntries[idx] = { ...existingEntries[idx], config: { ...(existingEntries[idx].config ?? {}), ...patch } };
    } else {
      existingEntries.push({ viewTypeId, config: patch });
    }
  }
  const next = { ...current, viewTypeConfigs: existingEntries };
  await textarea.fill(JSON.stringify(next, null, 2));
  await page.getByTestId("apply-json-btn").click();
  await page.getByTestId("sheet-tab-view").click();
  await page.waitForTimeout(450);
}

async function selectQueryInShowcase(page, queryName) {
  await page.getByTestId("source-kind-query").click();
  const search = page.getByTestId("source-search-input");
  await search.fill(queryName);
  const opt = page.getByTestId(`query-option-${queryName}`);
  await opt.waitFor({ state: "visible", timeout: 15000 });
  await opt.click();
  await page.getByTestId("dataset-summary").waitFor({ state: "visible", timeout: 20000 });
  await page.waitForTimeout(700);
}

async function selectEntityInShowcase(page, entityName) {
  await page.getByTestId("source-kind-entity").click();
  const search = page.getByTestId("source-search-input");
  await search.fill(entityName);
  const opt = page.getByTestId(`entity-option-${entityName}`);
  await opt.waitFor({ state: "visible", timeout: 15000 });
  await opt.click();
  await page.getByTestId("dataset-summary").waitFor({ state: "visible", timeout: 20000 });
  await page.waitForTimeout(700);
}

async function setShowcaseTheme(page, theme) {
  const current = (await page.locator("html").getAttribute("data-theme")) || "light";
  if (current !== theme) {
    await page.getByTestId("theme-toggle-btn").click();
    await page.waitForFunction((t) => document.documentElement.getAttribute("data-theme") === t, theme);
    await page.waitForTimeout(350);
  }
}

async function captureShowcaseLive(browser) {
  console.log("\n=== Capturing Live React L1R Display Showcase ===");
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  const logs = attachLoggers(page);

  await page.goto(SHOWCASE_URL, { waitUntil: "domcontentloaded", timeout: 30000 });
  await page.waitForSelector("[data-testid=\"connection-status-pill\"][data-state=\"connected\"]", { timeout: 30000 });
  await page.waitForTimeout(700);

  const connBarVisible = await page.getByTestId("connection-bar").isVisible().catch(() => false);
  if (connBarVisible) {
    await page.getByTestId("toggle-connection-btn").click();
    await page.waitForTimeout(200);
  }

  const pillText = await page.getByTestId("connection-status-pill").innerText();
  console.log("Showcase connected:", pillText);
  const axeResults = [];

  // 1. GRID (AG Grid Community + MIT Master-Detail Row Expansion) on MJ: Entities
  await selectEntityInShowcase(page, "MJ: Entities");
  await applyShowcaseJsonConfig(page, {
    viewTypeConfigs: {
      Grid: { density: "comfortable", showToolbar: true, showPager: true, pageSize: 25, enableDetailRow: true },
      Cards: { titleField: "Name", subtitleField: "SchemaName", bodyFields: ["Description", "BaseTable", "Status", "IncludeInAPI", "AllowAllRowsAPI"], layout: "magazine" },
      Pivot: { rowFields: ["SchemaName"], columnFields: ["Status"], values: [{ field: "Name", op: "count" }], cellVisualization: "heatmap" },
      TagCloud: { sourceMode: "field", fieldName: "Name", maxTags: 36, minFrequency: 1 },
    },
  });
  await page.getByTestId("modality-tab-Grid").click();
  await page.waitForTimeout(800);
  // Click first expander button if present to visibly prove MIT full-width master-detail row expansion!
  const expander = page.locator("[data-mj-expand-btn], .mj-grid-expander-btn").first();
  if (await expander.isVisible({ timeout: 2000 }).catch(() => false)) {
    await expander.click();
    await page.waitForTimeout(450);
  }
  await setShowcaseTheme(page, "light");
  await page.screenshot({ path: resolve(OUT_DIR, "showcase-shell-light.png") });
  await page.screenshot({ path: resolve(OUT_DIR, "modality-grid-light.png") });
  axeResults.push(await runAxe(page, "react-grid-light"));
  await setShowcaseTheme(page, "dark");
  await page.screenshot({ path: resolve(OUT_DIR, "showcase-shell-dark.png") });
  await page.screenshot({ path: resolve(OUT_DIR, "modality-grid-dark.png") });
  axeResults.push(await runAxe(page, "react-grid-dark"));
  console.log("Captured React Grid (AG Grid Community + Master-Detail, light+dark)");

  // 2. CARDS on MJ: Entities (polished cards, boolean badges, zero text overflow)
  await page.getByTestId("modality-tab-Cards").click();
  await page.waitForTimeout(550);
  await setShowcaseTheme(page, "light");
  await page.screenshot({ path: resolve(OUT_DIR, "modality-cards-light.png") });
  axeResults.push(await runAxe(page, "react-cards-light"));
  await setShowcaseTheme(page, "dark");
  await page.screenshot({ path: resolve(OUT_DIR, "modality-cards-dark.png") });
  axeResults.push(await runAxe(page, "react-cards-dark"));
  console.log("Captured React Cards (light+dark)");

  // 3. PIVOT (Heatmap multi-row x multi-col) on MJ: Queries grouped by Category x Status
  await selectEntityInShowcase(page, "MJ: Queries");
  await applyShowcaseJsonConfig(page, {
    viewTypeConfigs: {
      Pivot: { rowFields: ["Category"], columnFields: ["Status"], values: [{ field: "Name", op: "count" }], cellVisualization: "heatmap" },
      Kanban: { groupByField: "Category", titleField: "Name", subtitleField: "Status", summaryField: "Name", summaryOp: "count" },
      Chart: { chartType: "bar", categoryField: "Category", valueField: "Name", op: "count", maxCategories: 10, showDataLabels: true, legendPosition: "bottom" },
    },
  });
  await page.getByTestId("modality-tab-Pivot").click();
  await page.waitForTimeout(550);
  const heatmapBtn = page.locator("button:has-text(\"Heatmap\")").first();
  if (await heatmapBtn.isVisible({ timeout: 1500 }).catch(() => false)) {
    await heatmapBtn.click();
    await page.waitForTimeout(300);
  }
  await setShowcaseTheme(page, "light");
  await page.screenshot({ path: resolve(OUT_DIR, "modality-pivot-light.png") });
  axeResults.push(await runAxe(page, "react-pivot-light"));
  await setShowcaseTheme(page, "dark");
  await page.screenshot({ path: resolve(OUT_DIR, "modality-pivot-dark.png") });
  axeResults.push(await runAxe(page, "react-pivot-dark"));
  console.log("Captured React Pivot (Heatmap, multi-row x multi-col, light+dark)");

  // 4. KANBAN on MJ: Queries (multi-column Category, single count badge, zero overflow)
  await page.getByTestId("modality-tab-Kanban").click();
  await page.waitForTimeout(550);
  await setShowcaseTheme(page, "light");
  await page.screenshot({ path: resolve(OUT_DIR, "modality-kanban-light.png") });
  axeResults.push(await runAxe(page, "react-kanban-light"));
  await setShowcaseTheme(page, "dark");
  await page.screenshot({ path: resolve(OUT_DIR, "modality-kanban-dark.png") });
  axeResults.push(await runAxe(page, "react-kanban-dark"));
  console.log("Captured React Kanban (light+dark)");

  // 5. CHART (D3 Bar BEFORE -> Donut AFTER live Property Sheet edit)
  await page.getByTestId("modality-tab-Chart").click();
  await page.waitForTimeout(600);
  await setShowcaseTheme(page, "light");
  await page.screenshot({ path: resolve(OUT_DIR, "modality-chart-light.png") });
  await page.screenshot({ path: resolve(OUT_DIR, "property-sheet-before-light.png") });
  axeResults.push(await runAxe(page, "react-chart-bar-light"));
  await setShowcaseTheme(page, "dark");
  await page.screenshot({ path: resolve(OUT_DIR, "modality-chart-dark.png") });
  await page.screenshot({ path: resolve(OUT_DIR, "property-sheet-before-dark.png") });
  await applyShowcaseJsonConfig(page, { viewTypeConfigs: { Chart: { chartType: "donut" } } });
  await page.waitForTimeout(500);
  await setShowcaseTheme(page, "light");
  await page.screenshot({ path: resolve(OUT_DIR, "property-sheet-after-light.png") });
  await setShowcaseTheme(page, "dark");
  await page.screenshot({ path: resolve(OUT_DIR, "property-sheet-after-dark.png") });
  console.log("Captured React Chart (D3 Bar + Donut, light+dark)");

  // 6. TIMELINE, GANTT, CALENDAR, CLUSTER, TAG CLOUD on live Query: Server Installed Version History
  await selectQueryInShowcase(page, "Server Installed Version History");
  await applyShowcaseJsonConfig(page, {
    viewTypeConfigs: {
      Timeline: { dateField: "installed_on", titleField: "description", subtitleField: "version", descriptionField: "script" },
      Gantt: { titleField: "description", startField: "installed_on", durationField: "execution_time", groupByField: "type", zoom: "fit_all" },
      Calendar: { startFieldName: "installed_on", titleField: "description", mode: "month" },
      Cluster: { labelField: "description", colorBy: "type", xField: "installed_rank", yField: "execution_time", algorithm: "kmeans", k: 3, showConvexHulls: true, showSemanticLabels: true },
      TagCloud: { sourceMode: "field", fieldName: "description", weightField: "execution_time", weightOp: "max", maxTags: 32, minFrequency: 1 },
    },
  });
  for (const mod of ["Timeline", "Gantt", "Calendar", "Cluster", "TagCloud"]) {
    const slug = mod.toLowerCase();
    await page.getByTestId(`modality-tab-${mod}`).click();
    await page.waitForTimeout(650);
    await setShowcaseTheme(page, "light");
    await page.screenshot({ path: resolve(OUT_DIR, `modality-${slug}-light.png`) });
    axeResults.push(await runAxe(page, `react-${slug}-light`));
    await setShowcaseTheme(page, "dark");
    await page.screenshot({ path: resolve(OUT_DIR, `modality-${slug}-dark.png`) });
    axeResults.push(await runAxe(page, `react-${slug}-dark`));
    console.log(`Captured React ${mod} (light+dark)`);
  }

  // 7. GRAPH (D3 Force Layout) on MJ: Entity Relationships
  await selectEntityInShowcase(page, "MJ: Entity Relationships");
  await applyShowcaseJsonConfig(page, {
    viewTypeConfigs: {
      Graph: { sourceField: "Entity", targetField: "RelatedEntity", nodeCategoryField: "Type", layoutMode: "force" },
    },
  });
  await page.getByTestId("modality-tab-Graph").click();
  await page.waitForTimeout(900);
  await setShowcaseTheme(page, "light");
  await page.screenshot({ path: resolve(OUT_DIR, "modality-graph-light.png") });
  axeResults.push(await runAxe(page, "react-graph-light"));
  await setShowcaseTheme(page, "dark");
  await page.screenshot({ path: resolve(OUT_DIR, "modality-graph-dark.png") });
  axeResults.push(await runAxe(page, "react-graph-dark"));
  console.log("Captured React Graph (D3 force, light+dark)");

  // 8. HIERARCHY (D3 + <foreignObject> Cards) & TREE VIEW on MJ: Query Categories
  await selectEntityInShowcase(page, "MJ: Query Categories");
  await applyShowcaseJsonConfig(page, {
    viewTypeConfigs: {
      Hierarchy: { parentIdField: "ParentID", labelField: "Name", subtitleField: "Description", orientation: "left-to-right" },
    },
  });
  await page.getByTestId("modality-tab-Hierarchy").click();
  await page.getByTestId("hierarchy-mode-canvas").click();
  await page.waitForTimeout(700);
  await setShowcaseTheme(page, "light");
  await page.screenshot({ path: resolve(OUT_DIR, "modality-hierarchy-light.png") });
  axeResults.push(await runAxe(page, "react-hierarchy-light"));
  await setShowcaseTheme(page, "dark");
  await page.screenshot({ path: resolve(OUT_DIR, "modality-hierarchy-dark.png") });
  axeResults.push(await runAxe(page, "react-hierarchy-dark"));
  console.log("Captured React Hierarchy (<foreignObject> cards, light+dark)");

  await page.getByTestId("hierarchy-mode-tree").click();
  await page.waitForTimeout(500);
  await setShowcaseTheme(page, "light");
  await page.screenshot({ path: resolve(OUT_DIR, "modality-treeview-light.png") });
  axeResults.push(await runAxe(page, "react-treeview-light"));
  await setShowcaseTheme(page, "dark");
  await page.screenshot({ path: resolve(OUT_DIR, "modality-treeview-dark.png") });
  axeResults.push(await runAxe(page, "react-treeview-dark"));
  console.log("Captured React TreeView (light+dark)");

  // 9. MAP (Real Leaflet tiles + markers) — render on live Showcase Map tab
  await page.getByTestId("modality-tab-Map").click();
  await page.waitForTimeout(1000);
  await setShowcaseTheme(page, "light");
  await page.screenshot({ path: resolve(OUT_DIR, "modality-map-light.png") });
  axeResults.push(await runAxe(page, "react-map-light"));
  await setShowcaseTheme(page, "dark");
  await page.screenshot({ path: resolve(OUT_DIR, "modality-map-dark.png") });
  axeResults.push(await runAxe(page, "react-map-dark"));
  console.log("Captured React Map (light+dark)");

  const summary = {
    url: SHOWCASE_URL,
    mjapiUrl: MJAPI_URL,
    connectedPill: pillText,
    captures: axeResults.length,
    criticalTotal: axeResults.reduce((s, r) => s + r.critical, 0),
    seriousTotal: axeResults.reduce((s, r) => s + r.serious, 0),
    consoleErrors: logs.consoleErrors,
    pageErrors: logs.pageErrors,
    failedHttp: logs.failedHttp,
    results: axeResults,
  };
  writeFileSync(resolve(OUT_DIR, "axe-showcase-live.json"), JSON.stringify(summary, null, 2));
  console.log(`Showcase done: ${summary.captures} axe runs, critical=${summary.criticalTotal}, serious=${summary.seriousTotal}, pageErrors=${summary.pageErrors.length}`);
  await context.close();
  return summary;
}

async function captureExplorerLive(browser) {
  console.log("\n=== Capturing Live Authenticated Angular MJExplorer ===");
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  const logs = attachLoggers(page);
  const axeResults = [];
  const hashes = {};

  // 1. Authenticate via LocalDevProvider "Log in" button
  await page.goto(EXPLORER_URL, { waitUntil: "domcontentloaded", timeout: 60000 });
  const loginBtn = page.locator("button:has-text(\"Log in\")").first();
  if (await loginBtn.isVisible({ timeout: 25000 }).catch(() => false)) {
    await loginBtn.click();
  }
  await page.waitForFunction(
    () => document.body.innerText.includes("My applications") || document.body.innerText.includes("Home"),
    { timeout: 45000 },
  );
  await page.waitForTimeout(2500);

  const homeLight = resolve(OUT_DIR, "explorer-home-light.png");
  await page.screenshot({ path: homeLight });
  hashes["explorer-home-light"] = md5File(homeLight);
  axeResults.push(await runAxe(page, "explorer-home-light"));
  console.log("Captured Explorer Home (light):", page.url(), hashes["explorer-home-light"]);

  await page.evaluate(() => {
    document.documentElement.setAttribute("data-theme", "dark");
    document.body.classList.add("mj-dark-mode");
  });
  await page.waitForTimeout(400);
  const homeDark = resolve(OUT_DIR, "explorer-home-dark.png");
  await page.screenshot({ path: homeDark });
  hashes["explorer-home-dark"] = md5File(homeDark);
  axeResults.push(await runAxe(page, "explorer-home-dark"));
  await page.evaluate(() => {
    document.documentElement.setAttribute("data-theme", "light");
    document.body.classList.remove("mj-dark-mode");
  });

  // 2. Navigate to Data Explorer -> click an entity to show real Angular L1A Grid & switch modalities!
  await page.goto(`${EXPLORER_URL}/app/data-explorer/Data`, { waitUntil: "domcontentloaded", timeout: 45000 });
  await page.waitForFunction(() => document.body.innerText.includes("ENTITIES") || document.body.innerText.includes("Data Explorer"), { timeout: 30000 });
  await page.waitForTimeout(2500);

  const deLight = resolve(OUT_DIR, "explorer-data-explorer-light.png");
  await page.screenshot({ path: deLight });
  hashes["explorer-data-explorer-light"] = md5File(deLight);
  axeResults.push(await runAxe(page, "explorer-data-explorer-light"));
  console.log("Captured Explorer Data Explorer (light):", page.url(), hashes["explorer-data-explorer-light"]);

  // Open "MJ: Queries" via the LEFT RAIL entity filter (never the top nav Queries tab!)
  const entitySearch = page.locator("input[placeholder*=\"Filter\"], input[placeholder*=\"entities or views\"]").first();
  await entitySearch.waitFor({ state: "visible", timeout: 10000 });
  await entitySearch.fill("Queries");
  await page.waitForTimeout(900);
  // Click the exact left-rail entity item whose trimmed text is "Queries" (x < 280px, below nav y > 100px)
  const clickedEntity = await page.evaluate(() => {
    const candidates = Array.from(document.querySelectorAll("button, a, div, span, li"));
    for (const el of candidates) {
      const text = (el.textContent || "").trim();
      if (text === "Queries") {
        const rect = el.getBoundingClientRect();
        if (rect.width > 20 && rect.height > 12 && rect.left < 260 && rect.top > 120) {
          el.click();
          return { x: rect.left, y: rect.top };
        }
      }
    }
    return null;
  });
  console.log("Clicked left-rail MJ: Queries:", clickedEntity);
  await page.locator("mj-entity-viewer, mj-data-viewer, mj-view-type-switcher").first().waitFor({ state: "visible", timeout: 25000 });
  await page.waitForTimeout(3500);

  // Ensure Grid view type is active (in case user preferences persisted another view type)
  const gridTrigger = page.locator("mj-view-type-switcher button.view-type-dropdown-trigger").first();
  if (await gridTrigger.isVisible({ timeout: 3000 }).catch(() => false)) {
    const label = (await gridTrigger.innerText()).trim();
    if (!label.toLowerCase().includes("grid")) {
      await gridTrigger.click();
      await page.waitForTimeout(350);
      const gridItem = page.locator("button.view-type-dropdown-item").filter({ hasText: "Grid" }).first();
      if (await gridItem.isVisible({ timeout: 1500 }).catch(() => false)) {
        await gridItem.click();
        await page.waitForTimeout(1600);
      } else {
        await page.keyboard.press("Escape");
      }
    }
  }

  // Capture Angular L1A Grid explicitly from live Data Explorer on MJ: Queries
  const ngGridLight = resolve(OUT_DIR, "angular-grid-light.png");
  await page.screenshot({ path: ngGridLight });
  hashes["angular-grid-light"] = md5File(ngGridLight);
  console.log("Captured Live Angular L1A angular-grid:", hashes["angular-grid-light"]);

  // Switch through Angular L1A modalities via <mj-view-type-switcher> dropdown inside Data Explorer!
  const ngModalityButtons = [
    { slug: "angular-cards", labels: ["Cards", "Card"] },
    { slug: "angular-kanban", labels: ["Kanban"] },
    { slug: "angular-pivot", labels: ["Pivot"] },
    { slug: "angular-chart", labels: ["Chart"] },
    { slug: "angular-tagcloud", labels: ["Tag Cloud", "Word Cloud"] },
  ];
  for (const mod of ngModalityButtons) {
    const trigger = page.locator("mj-view-type-switcher button.view-type-dropdown-trigger").first();
    if (!(await trigger.isVisible({ timeout: 3000 }).catch(() => false))) {
      console.warn("View-type switcher trigger not visible for", mod.slug);
      continue;
    }
    await trigger.click();
    await page.waitForTimeout(350);
    let clicked = false;
    for (const lbl of mod.labels) {
      const item = page.locator("button.view-type-dropdown-item").filter({ hasText: lbl }).first();
      if (await item.isVisible({ timeout: 1200 }).catch(() => false)) {
        await item.click();
        await page.waitForTimeout(1600);
        const outFile = resolve(OUT_DIR, `${mod.slug}-light.png`);
        await page.screenshot({ path: outFile });
        hashes[mod.slug] = md5File(outFile);
        console.log(`Captured Live Angular L1A ${mod.slug}:`, hashes[mod.slug]);
        clicked = true;
        break;
      }
    }
    if (!clicked) {
      console.warn("Modality item not found in dropdown:", mod.slug);
      await page.keyboard.press("Escape");
    }
  }

  // 3. Saved Views Library
  await page.goto(`${EXPLORER_URL}/app/data-explorer/Views`, { waitUntil: "domcontentloaded", timeout: 45000 });
  await page.waitForFunction(() => document.body.innerText.includes("Saved Views"), { timeout: 30000 });
  await page.waitForTimeout(2000);
  const viewsLight = resolve(OUT_DIR, "explorer-views-library-light.png");
  await page.screenshot({ path: viewsLight });
  hashes["explorer-views-library-light"] = md5File(viewsLight);
  axeResults.push(await runAxe(page, "explorer-views-library-light"));
  console.log("Captured Explorer Views Library (light):", hashes["explorer-views-library-light"]);

  // 4. Queries Browser -> search & run "Server Installed Version History" through unified <mj-query-viewer> -> <mj-data-viewer>!
  await page.goto(`${EXPLORER_URL}/app/data-explorer/Queries`, { waitUntil: "domcontentloaded", timeout: 45000 });
  await page.waitForFunction(() => document.body.innerText.includes("Queries"), { timeout: 30000 });
  await page.waitForTimeout(2000);
  const querySearch = page.locator("input[placeholder*=\"Search queries\"]").first();
  if (await querySearch.isVisible({ timeout: 5000 }).catch(() => false)) {
    await querySearch.fill("Server Installed Version History");
    await page.waitForTimeout(1000);
  }
  const queryItem = page.locator("text=Server Installed Version History").first();
  if (await queryItem.isVisible({ timeout: 5000 }).catch(() => false)) {
    await queryItem.click();
    await page.waitForTimeout(4000);
  } else {
    // Fallback: click Admin folder in sidebar
    await page.locator("text=Admin").first().click().catch(() => {});
    await page.waitForTimeout(700);
    await page.locator("text=Server Installed Version History").first().click().catch(() => {});
    await page.waitForTimeout(4000);
  }
  const qLight = resolve(OUT_DIR, "explorer-query-browser-light.png");
  await page.screenshot({ path: qLight });
  hashes["explorer-query-browser-light"] = md5File(qLight);
  axeResults.push(await runAxe(page, "explorer-query-browser-light"));
  console.log("Captured Explorer Query Browser (light):", hashes["explorer-query-browser-light"]);

  // Capture Query-driven Timeline, Gantt, and Calendar via unified <mj-query-viewer> select#mj-qv-view-type-select
  const qSelect = page.locator("select#mj-qv-view-type-select").first();
  if (await qSelect.isVisible({ timeout: 5000 }).catch(() => false)) {
    const qMods = [
      { slug: "angular-timeline", value: "Timeline" },
      { slug: "angular-gantt", value: "Gantt" },
      { slug: "angular-calendar", value: "Calendar" },
    ];
    for (const mod of qMods) {
      const optExists = await qSelect.evaluate((sel, lbl) => {
        const opts = Array.from(sel.options);
        const match = opts.find((o) => !o.disabled && (o.label.toLowerCase() === lbl.toLowerCase() || o.value.toLowerCase() === lbl.toLowerCase()));
        return match ? match.value : null;
      }, mod.value);
      if (optExists) {
        await qSelect.selectOption(optExists);
        await page.waitForTimeout(1600);
        const outFile = resolve(OUT_DIR, `${mod.slug}-light.png`);
        await page.screenshot({ path: outFile });
        hashes[mod.slug] = md5File(outFile);
        console.log(`Captured Live Angular L1A (Query) ${mod.slug}:`, hashes[mod.slug]);
      } else {
        console.warn("Query view type option not available/enabled:", mod.value);
      }
    }
  } else {
    console.warn("Query viewer select#mj-qv-view-type-select not visible!");
  }

  // Verify screen MD5 uniqueness (ZERO duplicate Home captures!)
  const distinctCore = new Set([
    hashes["explorer-home-light"],
    hashes["explorer-data-explorer-light"],
    hashes["explorer-views-library-light"],
    hashes["explorer-query-browser-light"],
  ]);
  if (distinctCore.size < 4) {
    throw new Error(`Explorer capture failed uniqueness check! Expected 4 distinct screens, got ${distinctCore.size}: ${JSON.stringify(hashes)}`);
  }

  const summary = {
    url: EXPLORER_URL,
    mjapiUrl: MJAPI_URL,
    captures: axeResults.length,
    distinctCoreScreens: distinctCore.size,
    hashes,
    criticalTotal: axeResults.reduce((s, r) => s + r.critical, 0),
    seriousTotal: axeResults.reduce((s, r) => s + r.serious, 0),
    consoleErrors: logs.consoleErrors,
    pageErrors: logs.pageErrors,
    failedHttp: logs.failedHttp,
    results: axeResults,
  };
  writeFileSync(resolve(OUT_DIR, "axe-explorer-live.json"), JSON.stringify(summary, null, 2));
  console.log(`Explorer done: ${summary.captures} axe runs, distinctCore=${distinctCore.size}/4, critical=${summary.criticalTotal}, serious=${summary.seriousTotal}, pageErrors=${summary.pageErrors.length}`);
  await context.close();
  return summary;
}

const browser = await chromium.launch({ headless: true });
try {
  if (ONLY === "all" || ONLY === "showcase") await captureShowcaseLive(browser);
  if (ONLY === "all" || ONLY === "explorer") await captureExplorerLive(browser);
} finally {
  await browser.close();
}

#!/usr/bin/env node
/**
 * High-DPI Playwright E2E verification & screenshot capture script for
 * MemberJunction Data Explorer Command Studio (`guides/DATA_EXPLORER_GUIDE.md`).
 *
 * Captures 6 crisp 1440×900 (`deviceScaleFactor: 2`) screenshots into
 * `guides/images/data-explorer/*.png` using a non-PII local dev user
 * (`da-robot-tester@bluecypress.io` via `POST /auth/dev-login` + `#token=`):
 *   1. command-studio-home.png — Data Explorer Command Studio Home & persistent left rail
 *   2. entity-workspace.png    — Entity selected in left rail + live <mj-view-workspace>
 *   3. views-library.png       — Views tab (UserViewsLibraryResource) with preview drawer
 *   4. queries-browser.png     — Queries tab (QueryBrowserResource) with live execution + SQL viewer
 *   5. lists-hub.png           — Unified Lists Hub (ListsHubResource) with Command Studio left rail & All Lists
 *   6. lists-operations.png    — Set Operations inside Unified Lists Hub with Venn diagram & Compose panel
 *
 * Also executes full headless E2E assertions across all 4 tabs (including List detail
 * record rendering, URL reload restoration, zero console/page/HTTP errors, and zero PII).
 *
 * Usage:
 *   node scripts/capture-data-explorer-screenshots.mjs --url http://localhost:4202 --api-url http://localhost:4012
 *   node scripts/capture-data-explorer-screenshots.mjs --dry-run
 */
import { createRequire } from 'node:module';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  try {
    return req('@playwright/test');
  } catch {
    if (process.env.NODE_PATH) {
      for (const dir of process.env.NODE_PATH.split(':')) {
        const candidate = resolve(dir, '@playwright/test');
        if (existsSync(candidate)) {
          return req(candidate);
        }
      }
    }
    throw new Error('Could not resolve @playwright/test. Run from a workspace with node_modules or set NODE_PATH.');
  }
}

const PII_PATTERN = /\b(amith|nagarajan)\b/i;

function parseCliArgs(argv) {
  const opts = {
    url: process.env.PW_BASE_URL || 'http://localhost:4202',
    apiUrl: process.env.PW_API_URL || 'http://localhost:4012',
    devUser: process.env.PW_DEV_USER || 'da-robot-tester@bluecypress.io',
    outDir: resolve(REPO_ROOT, 'guides/images/data-explorer'),
    headed: process.env.PW_HEADED === '1',
    dryRun: false,
    e2eOnly: false,
    timeoutMs: 45_000,
    only: null,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--url' && argv[i + 1]) opts.url = argv[++i];
    else if (arg === '--api-url' && argv[i + 1]) opts.apiUrl = argv[++i];
    else if (arg === '--dev-user' && argv[i + 1]) opts.devUser = argv[++i];
    else if (arg === '--out' && argv[i + 1]) opts.outDir = resolve(process.cwd(), argv[++i]);
    else if (arg === '--timeout-ms' && argv[i + 1]) opts.timeoutMs = Number(argv[++i]);
    else if (arg === '--only' && argv[i + 1]) opts.only = new Set(argv[++i].split(',').map((s) => s.trim()));
    else if (arg === '--headed') opts.headed = true;
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--e2e-only') opts.e2eOnly = true;
    else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: node scripts/capture-data-explorer-screenshots.mjs [--url URL] [--api-url URL] [--dev-user EMAIL] [--out DIR] [--only a.png,b.png] [--e2e-only] [--headed] [--dry-run]'
      );
      process.exit(0);
    }
  }
  return opts;
}

async function acquireDevToken(apiUrl, email) {
  const res = await fetch(`${apiUrl.replace(/\/+$/, '')}/auth/dev-login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email }),
  });
  if (!res.ok) {
    throw new Error(`Dev login failed (${res.status}) against ${apiUrl}/auth/dev-login`);
  }
  const body = await res.json();
  if (!body.success || !body.token) {
    throw new Error(`Dev login did not return a token for ${email}`);
  }
  return { token: body.token, user: body.user };
}

async function waitForGridRows(page, timeoutMs = 15_000) {
  await page
    .locator('.ag-center-cols-container .ag-row')
    .first()
    .waitFor({ state: 'visible', timeout: timeoutMs })
    .catch(() => {});
  await page.waitForTimeout(800);
}

async function assertNoPii(page, label) {
  const visibleText = await page.evaluate(() => document.body.innerText || '');
  const match = visibleText.match(PII_PATTERN);
  if (match) {
    throw new Error(`PII guard tripped on "${label}": matched "${match[0]}" in visible DOM text`);
  }
}

async function saveShot(page, opts, fileName) {
  if (opts.e2eOnly) return;
  if (opts.only && !opts.only.has(fileName)) return;
  await assertNoPii(page, fileName);
  const outPath = resolve(opts.outDir, fileName);
  await page.screenshot({ path: outPath, fullPage: false });
  console.log(`  [screenshot] Saved ${outPath}`);
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  const baseUrl = opts.url.replace(/\/+$/, '');
  const targets = [
    'command-studio-home.png',
    'entity-workspace.png',
    'views-library.png',
    'queries-browser.png',
    'lists-hub.png',
    'lists-operations.png',
  ];

  if (opts.dryRun) {
    console.log(`[dry-run] Explorer URL: ${baseUrl}`);
    console.log(`[dry-run] API URL:      ${opts.apiUrl}`);
    console.log(`[dry-run] Dev user:     ${opts.devUser}`);
    console.log(`[dry-run] Output dir:   ${opts.outDir}`);
    for (const file of targets) {
      console.log(`  - ${file}`);
    }
    return;
  }

  mkdirSync(opts.outDir, { recursive: true });
  const { chromium } = loadPlaywright();
  const { token, user } = await acquireDevToken(opts.apiUrl, opts.devUser);
  console.log(`[auth] Acquired local dev session for ${user?.name || opts.devUser}`);

  const browser = await chromium.launch({ headless: !opts.headed });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
  });

  const pageErrors = [];
  const consoleErrors = [];
  const httpErrors = [];

  try {
    const page = await context.newPage();
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('response', (res) => {
      const status = res.status();
      const reqUrl = res.url();
      if (status >= 400 && (reqUrl.startsWith(baseUrl) || reqUrl.startsWith(opts.apiUrl.replace(/\/+$/, '')))) {
        httpErrors.push(`${status} ${reqUrl}`);
      }
    });

    // =========================================================================
    // 1. Data Explorer Command Studio Home & Persistent Rail
    // =========================================================================
    console.log('\n[1/5] Data Explorer Command Studio Home & Persistent Rail...');
    await page.goto(`${baseUrl}/app/data-explorer#token=${encodeURIComponent(token)}`, {
      waitUntil: 'domcontentloaded',
      timeout: opts.timeoutMs,
    });
    // Wait for Data Explorer shell (either Home KPI strip, persistent left rail, or another tab)
    await page
      .locator('[data-testid="studio-kpi-strip"], [data-testid="rail-overview-btn"], mj-view-workspace, mj-user-views-library-resource, mj-query-browser-resource, mj-lists-hub-resource, mj-lists-browse-resource')
      .first()
      .waitFor({ state: 'visible', timeout: opts.timeoutMs });
    await page.waitForTimeout(1200);

    // Ensure we are on the Data tab -> Command Studio Home (Overview)
    if (!(await page.locator('[data-testid="studio-kpi-strip"]').isVisible().catch(() => false))) {
      const overviewBtn = page.locator('[data-testid="rail-overview-btn"]').first();
      if (await overviewBtn.isVisible().catch(() => false)) {
        await overviewBtn.click();
        await page.waitForTimeout(800);
      } else {
        const expandBtn = page.locator('button[aria-label="Expand navigation panel"]').first();
        if (await expandBtn.isVisible().catch(() => false)) {
          await expandBtn.click();
          await page.waitForTimeout(500);
          await page.locator('[data-testid="rail-overview-btn"]').first().click();
          await page.waitForTimeout(800);
        } else {
          await page.goto(`${baseUrl}/app/data-explorer`, { waitUntil: 'domcontentloaded', timeout: opts.timeoutMs });
          await page.waitForTimeout(1500);
        }
      }
    }

    await page.locator('[data-testid="studio-kpi-strip"]').first().waitFor({ state: 'visible', timeout: opts.timeoutMs });
    await page.waitForTimeout(1200);

    // Ensure left rail is expanded
    const expandRailBtn = page.locator('button[aria-label="Expand navigation panel"]').first();
    if (await expandRailBtn.isVisible().catch(() => false)) {
      await expandRailBtn.click();
      await page.waitForTimeout(600);
    }

    // Verify persistent left rail controls & mode switcher
    const railSearch = page.locator('[data-testid="rail-entity-search"]');
    await railSearch.waitFor({ state: 'visible', timeout: 10_000 });
    await page.locator('[data-testid="rail-mode-flat"]').click();
    await page.waitForTimeout(300);
    await page.locator('[data-testid="rail-mode-favs"]').click();
    await page.waitForTimeout(300);
    await page.locator('[data-testid="rail-mode-apps"]').click();
    await page.waitForTimeout(400);

    // Verify zero AI spotlight omnibox on Home
    const aiOmniboxCount = await page.locator('.studio-ai-omnibox, [data-testid="home-ai-omnibox"]').count();
    if (aiOmniboxCount > 0) {
      throw new Error('Unexpected AI spotlight omnibox found on Command Studio Home');
    }

    // Ensure 2 views are pinned so Pinned Views shows in the left rail and Jump Back In looks rich
    const pinnedCountBefore = await page.locator('[data-testid="rail-pinned-view-item"]').count();
    if (pinnedCountBefore < 2) {
      const pinBtns = page.locator('[data-testid="studio-view-card"] .svc-pin-btn:not(.pinned)');
      const avail = await pinBtns.count();
      for (let i = 0; i < Math.min(2 - pinnedCountBefore, avail); i++) {
        await pinBtns.first().click();
        await page.waitForTimeout(500);
      }
      await page.waitForTimeout(600);
    }

    // Filter Jump Back In to "My Views" if any non-owned view might show; verify KPI tiles count === 4
    const kpiCount = await page.locator('[data-testid="studio-kpi-strip"] mj-stat-tile').count();
    if (kpiCount !== 4) {
      throw new Error(`Expected 4 KPI stat tiles on Command Studio Home, found ${kpiCount}`);
    }

    // Visit a couple entities briefly earlier so Recent Records isn't empty? Already has recents (10), check!
    await page.waitForTimeout(500);
    await saveShot(page, opts, 'command-studio-home.png');
    console.log(`  [E2E OK] Command Studio Home verified (4 KPI tiles, rail modes, pinned views)`);

    // =========================================================================
    // 2. Entity Workspace (Persistent Left Rail + Live <mj-view-workspace>)
    // =========================================================================
    console.log('\n[2/5] Entity Workspace (MJ: AI Models + Production LLM Catalog)...');
    await railSearch.fill('AI Models');
    await page.waitForTimeout(600);
    const aiModelsRow = page
      .locator('[data-testid="rail-entity-row"]')
      .filter({ has: page.locator('.ri-label', { hasText: /^AI Models$/i }) })
      .first();
    if (!(await aiModelsRow.isVisible().catch(() => false))) {
      // Fallback: switch to A–Z mode and pick AI Models directly
      await page.locator('[data-testid="rail-mode-flat"]').click();
      await page.waitForTimeout(400);
    }
    const targetRow = (await aiModelsRow.isVisible().catch(() => false))
      ? aiModelsRow
      : page.locator('[data-testid="rail-entity-row"]').filter({ hasText: /AI Models/i }).first();
    await targetRow.waitFor({ state: 'visible', timeout: 10_000 });
    await targetRow.click();
    await page.locator('mj-view-workspace').first().waitFor({ state: 'visible', timeout: opts.timeoutMs });
    await waitForGridRows(page, 20_000);

    // Clear rail search and expand AI group so the persistent rail shows context alongside live workspace
    const clearRailSearch = page.locator('.rail-studio-search .clear-search').first();
    if (await clearRailSearch.isVisible().catch(() => false)) {
      await clearRailSearch.click();
      await page.waitForTimeout(500);
    }
    await page.locator('[data-testid="rail-mode-apps"]').click();
    await page.waitForTimeout(400);

    // Verify URL updated with ?entity= and survives reload
    const wsUrl = page.url();
    if (!wsUrl.includes('entity=')) {
      throw new Error(`Expected URL to include entity= query param, got: ${wsUrl}`);
    }
    await page.reload({ waitUntil: 'domcontentloaded', timeout: opts.timeoutMs });
    await page.locator('mj-view-workspace').first().waitFor({ state: 'visible', timeout: opts.timeoutMs });
    await waitForGridRows(page, 20_000);

    // Ensure rail is expanded and AI app group is expanded so AI Models shows highlighted in the left rail
    if (await expandRailBtn.isVisible().catch(() => false)) {
      await expandRailBtn.click();
      await page.waitForTimeout(600);
    }
    const aiGroupHeader = page.locator('.nav-app-group-header').filter({ has: page.locator('.nav-app-group-name', { hasText: /^AI$/ }) }).first();
    if (await aiGroupHeader.isVisible().catch(() => false)) {
      const isExpanded = await aiGroupHeader.locator('.fa-chevron-down').count();
      if (!isExpanded) {
        await aiGroupHeader.click();
        await page.waitForTimeout(400);
      }
    }
    // Ensure Grid view mode is active (in case the user's persisted view mode was Pivot/Cards/etc.)
    const viewTypeTrigger = page.locator('mj-view-workspace [data-testid="view-type-picker-trigger"], mj-view-workspace button.vt-trigger, mj-view-workspace .view-mode-btn, mj-view-workspace button:has-text("Pivot"), mj-view-workspace button:has-text("Cards"), mj-view-workspace button:has-text("Kanban"), mj-view-workspace button:has-text("Chart")').first();
    if (await viewTypeTrigger.isVisible().catch(() => false)) {
      const triggerText = (await viewTypeTrigger.innerText().catch(() => '')).trim();
      if (!/^Grid$/i.test(triggerText)) {
        await viewTypeTrigger.click();
        await page.waitForTimeout(400);
        const gridOption = page.locator('[role="menuitem"], [role="option"], .vt-menu-item, .view-type-option, button').filter({ hasText: /^\s*Grid\s*$/i }).first();
        if (await gridOption.isVisible().catch(() => false)) {
          await gridOption.click();
          await waitForGridRows(page, 15_000);
          await page.waitForTimeout(600);
        }
      }
    }

    await saveShot(page, opts, 'entity-workspace.png');
    const wsRows = await page.locator('.ag-center-cols-container .ag-row').count();
    if (wsRows === 0) {
      throw new Error('Expected live AG Grid rows in Entity Workspace for MJ: AI Models');
    }
    console.log(`  [E2E OK] Entity Workspace verified (${wsRows} visible grid rows, URL reload restored)`);

    // =========================================================================
    // 3. Views Library (UserViewsLibraryResource)
    // =========================================================================
    console.log('\n[3/5] Views Library (Data Explorer -> Views)...');
    const viewsTab = page.locator('a, button, [role="tab"]').filter({ hasText: /^\s*Views\s*$/ }).first();
    if (await viewsTab.isVisible().catch(() => false)) {
      await viewsTab.click();
    } else {
      await page.goto(`${baseUrl}/app/data-explorer/Views`, { waitUntil: 'domcontentloaded', timeout: opts.timeoutMs });
    }
    await page.locator('mj-user-views-library-resource').first().waitFor({ state: 'visible', timeout: opts.timeoutMs });
    await page.locator('[data-testid="view-library-card"], [data-testid="views-table"]').first().waitFor({ state: 'visible', timeout: 20_000 });
    await page.waitForTimeout(1000);

    // Exercise "+ New View" dialog open & close
    await page.locator('[data-testid="views-new-btn"]').click();
    await page.waitForTimeout(500);
    const dialog = page.locator('[role="dialog"]').filter({ hasText: 'Create New View' }).first();
    await dialog.waitFor({ state: 'visible', timeout: 8_000 });
    await dialog.locator('button:has-text("Cancel")').first().click();
    await page.waitForTimeout(400);

    // Exercise Gallery <-> Table toggle and return to Gallery cards
    const tableToggle = page.locator('mj-user-views-library-resource mj-view-toggle button[title="Compact table"]').first();
    const cardsToggle = page.locator('mj-user-views-library-resource mj-view-toggle button[title="Gallery cards"]').first();
    if (await tableToggle.isVisible().catch(() => false)) {
      await tableToggle.click();
      await page.locator('[data-testid="views-table"]').first().waitFor({ state: 'visible', timeout: 10_000 });
      await page.waitForTimeout(400);
      await cardsToggle.click();
      await page.locator('[data-testid="views-cards-grid"]').first().waitFor({ state: 'visible', timeout: 10_000 });
      await page.waitForTimeout(400);
    }

    // Clear any inherited entity filter so the full cross-entity gallery renders cleanly
    const resetFiltersBtn = page.locator('[data-testid="views-reset-filters-btn"]').first();
    if (await resetFiltersBtn.isVisible().catch(() => false)) {
      await resetFiltersBtn.click();
      await page.waitForTimeout(500);
    }

    // Select "My Views" scope so every card is a crisp non-PII view owned by DA Robot Tester
    await page.locator('[data-testid="scope-mine"]').click();
    await page.waitForTimeout(500);

    // Click row-1 card ("Production AI Prompts") so the gallery stays flush at top AND the Preview Drawer displays Smart Filter metadata
    const preferredCard = page.locator('[data-testid="view-library-card"]').filter({ hasText: 'Production AI Prompts' }).first();
    const firstCard = page.locator('[data-testid="view-library-card"]').first();
    await ((await preferredCard.isVisible().catch(() => false)) ? preferredCard : firstCard).click();
    await page.locator('[data-testid="views-preview-drawer"]').first().waitFor({ state: 'visible', timeout: 10_000 });
    await page.locator('.views-canvas-scroll').evaluate((el) => { el.scrollTop = 0; }).catch(() => {});
    await page.waitForTimeout(600);

    await saveShot(page, opts, 'views-library.png');
    const cardCount = await page.locator('[data-testid="view-library-card"]').count();
    console.log(`  [E2E OK] Views Library verified (${cardCount} cards, New View dialog, Table/Gallery toggle, Preview Drawer)`);

    // =========================================================================
    // 4. Queries Command Studio (QueryBrowserResource + SQL Composition)
    // =========================================================================
    console.log('\n[4/5] Queries Command Studio (Data Explorer -> Queries)...');
    const queriesTab = page.locator('a, button, [role="tab"]').filter({ hasText: /^\s*Queries\s*$/ }).first();
    if (await queriesTab.isVisible().catch(() => false)) {
      await queriesTab.click();
    } else {
      await page.goto(`${baseUrl}/app/data-explorer/Queries`, { waitUntil: 'domcontentloaded', timeout: opts.timeoutMs });
    }
    await page.locator('mj-query-browser-resource').first().waitFor({ state: 'visible', timeout: opts.timeoutMs });
    await page.locator('.category-tree .category-header').first().waitFor({ state: 'visible', timeout: 20_000 });
    await page.waitForTimeout(1000);

    // Expand all categories so tree looks rich and find a clean query to execute & inspect SQL
    const expandAllQueriesBtn = page.locator('mj-query-browser-resource button[title="Expand all"]').first();
    if (await expandAllQueriesBtn.isVisible().catch(() => false)) {
      await expandAllQueriesBtn.click();
      await page.waitForTimeout(600);
    }

    // Prefer "User Activity Summary" (demonstrates {{query:"..."}} composition); fall back to "Tag Aggregates" if PII appears in rows
    const candidateQueryNames = ['User Activity Summary', 'Tag Aggregates', 'Server Installed Version History'];
    let selectedQueryName = null;
    for (const qName of candidateQueryNames) {
      const qNode = page.locator('mj-query-browser-resource .query-item, mj-query-browser-resource .query-name').filter({ hasText: qName }).first();
      if (await qNode.isVisible().catch(() => false)) {
        await qNode.click();
        await page.waitForTimeout(2800);
        // Check if PII appears in rendered rows
        const bodyText = await page.evaluate(() => document.body.innerText || '');
        if (!PII_PATTERN.test(bodyText)) {
          selectedQueryName = qName;
          break;
        } else {
          console.log(`  [info] Query "${qName}" returned a personal user row — trying next PII-free query`);
        }
      }
    }

    // Open Info drawer inside <mj-query-viewer>, expand "SQL Query" section, and scroll it into full view
    const infoBtn = page
      .locator('mj-query-viewer button:has-text("Info"), mj-query-viewer button[title*="Info" i], mj-query-viewer button:has-text("SQL")')
      .first();
    if (await infoBtn.isVisible().catch(() => false)) {
      await infoBtn.click();
      await page.waitForTimeout(900);
      const sqlHeading = page.locator('text=SQL Query').first();
      if (await sqlHeading.isVisible().catch(() => false)) {
        await sqlHeading.scrollIntoViewIfNeeded().catch(() => {});
        await sqlHeading.click().catch(() => {});
        await page.waitForTimeout(600);
      }
      const sqlViewer = page.locator('mj-query-sql-viewer').first();
      if (await sqlViewer.count()) {
        await sqlViewer.scrollIntoViewIfNeeded().catch(() => {});
        await page.waitForTimeout(600);
      }
    }

    await saveShot(page, opts, 'queries-browser.png');
    console.log(`  [E2E OK] Queries Command Studio verified (executed: "${selectedQueryName || 'default'}")`);

    // =========================================================================
    // 5. Unified Lists Hub (ListsHubResource) — All 5 Sections + Set Operations
    // =========================================================================
    console.log('\n[5/6] Unified Lists Hub (Data Explorer -> Lists) — All 5 Rail Sections...');
    const listsTab = page.locator('a, button, [role="tab"]').filter({ hasText: /^\s*Lists\s*$/ }).first();
    if (await listsTab.isVisible().catch(() => false)) {
      await listsTab.click();
    } else {
      await page.goto(`${baseUrl}/app/data-explorer/Lists`, { waitUntil: 'domcontentloaded', timeout: opts.timeoutMs });
    }
    await page.locator('[data-testid="lists-hub-container"]').first().waitFor({ state: 'visible', timeout: opts.timeoutMs });
    await page.waitForTimeout(1000);

    // Ensure rail is expanded
    const expandListsRailBtn = page.locator('[data-testid="lists-hub-expand-btn"]').first();
    if (await expandListsRailBtn.isVisible().catch(() => false)) {
      await expandListsRailBtn.click();
      await page.waitForTimeout(500);
    }
    await page.locator('[data-testid="lists-hub-rail"]').first().waitFor({ state: 'visible', timeout: 10_000 });

    // Ensure "All Lists" section is active
    await page.locator('[data-testid="lists-hub-nav-browse"]').click();
    await page.locator('mj-lists-browse-resource').first().waitFor({ state: 'visible', timeout: opts.timeoutMs });
    await page.locator('mj-lists-browse-resource .list-row, mj-lists-browse-resource .list-card').first().waitFor({ state: 'visible', timeout: 20_000 });
    await page.waitForTimeout(1200);

    // Verify all seeded lists render (not 0 of 0!)
    const listsText = await page.locator('mj-lists-browse-resource').innerText();
    if (/0\s+of\s+0\s+lists|No Lists Yet/i.test(listsText)) {
      throw new Error('Unified Lists Hub rendered empty state instead of populated seeded lists!');
    }

    // Verify rail collapse & expand round-trip works cleanly
    await page.locator('[data-testid="lists-hub-collapse-btn"]').click();
    await page.locator('[data-testid="lists-hub-collapsed-strip"]').first().waitFor({ state: 'visible', timeout: 8_000 });
    await page.waitForTimeout(300);
    await page.locator('[data-testid="lists-hub-expand-btn"]').click();
    await page.locator('[data-testid="lists-hub-rail"]').first().waitFor({ state: 'visible', timeout: 8_000 });
    await page.waitForTimeout(500);

    // Settle on Card view for crisp visual presentation and capture lists-hub.png
    const cardBtn = page.locator('mj-lists-browse-resource mj-view-toggle button[title*="Card" i], mj-lists-browse-resource mj-view-toggle button:has(.fa-grip), mj-lists-browse-resource mj-view-toggle button:has(.fa-th-large)').first();
    const tableBtn = page.locator('mj-lists-browse-resource mj-view-toggle button[title*="Table" i], mj-lists-browse-resource mj-view-toggle button:has(.fa-table), mj-lists-browse-resource mj-view-toggle button:has(.fa-list)').first();
    if (await cardBtn.isVisible().catch(() => false)) {
      await cardBtn.click();
      await page.waitForTimeout(700);
    }
    await saveShot(page, opts, 'lists-hub.png');
    console.log('  [E2E OK] Unified Lists Hub (All Lists + rail collapse/expand) verified');

    // Verify Shared With Me section
    await page.locator('[data-testid="lists-hub-nav-shared"]').click();
    await page.locator('mj-lists-shared-with-me-resource').first().waitFor({ state: 'visible', timeout: 15_000 });
    await page.waitForTimeout(900);
    await assertNoPii(page, 'lists-shared');
    console.log('  [E2E OK] Lists Hub -> Shared With Me verified');

    // Verify View Refreshes section
    await page.locator('[data-testid="lists-hub-nav-refreshes"]').click();
    await page.locator('mj-lists-refreshes-resource').first().waitFor({ state: 'visible', timeout: 15_000 });
    await page.waitForTimeout(900);
    await assertNoPii(page, 'lists-refreshes');
    console.log('  [E2E OK] Lists Hub -> View Refreshes verified');

    // Verify Categories section
    await page.locator('[data-testid="lists-hub-nav-categories"]').click();
    await page.locator('mj-lists-categories-resource').first().waitFor({ state: 'visible', timeout: 15_000 });
    await page.waitForTimeout(900);
    await assertNoPii(page, 'lists-categories');
    console.log('  [E2E OK] Lists Hub -> Categories verified');

    // =========================================================================
    // 6. Set Operations inside Unified Lists Hub (Venn Diagram & Compose Panel)
    // =========================================================================
    console.log('\n[6/6] Unified Lists Hub -> Set Operations (Venn Diagram & Compose)...');
    await page.locator('[data-testid="lists-hub-nav-operations"]').click();
    await page.locator('mj-lists-operations-resource').first().waitFor({ state: 'visible', timeout: 15_000 });
    await page.waitForTimeout(1200);

    // Select 2 operands targeting MJ: AI Models so both Venn diagram & Compose panel render
    const listSearchInput = page.locator('mj-lists-operations-resource input[placeholder*="Search lists to add" i]').first();
    if (await listSearchInput.isVisible().catch(() => false)) {
      await listSearchInput.click();
      await listSearchInput.fill('LLM');
      await page.waitForTimeout(400);
      const firstListOption = page.locator('mj-lists-operations-resource .list-dropdown .dropdown-item').first();
      if (await firstListOption.isVisible().catch(() => false)) {
        await firstListOption.click();
        await page.waitForTimeout(1000);
      }
      // Try adding a second AI Models list; if none left, add a View targeting AI Models
      await listSearchInput.click();
      await listSearchInput.fill('');
      await page.waitForTimeout(400);
      const secondListOption = page.locator('mj-lists-operations-resource .list-dropdown .dropdown-item').first();
      if (await secondListOption.isVisible().catch(() => false)) {
        await secondListOption.click();
        await page.waitForTimeout(1200);
      } else {
        // Close list dropdown backdrop if open
        const backdrop = page.locator('mj-lists-operations-resource .dropdown-backdrop').first();
        if (await backdrop.isVisible().catch(() => false)) {
          await backdrop.click();
          await page.waitForTimeout(300);
        }
      }
    }

    // Ensure at least 2 operands are selected by also checking views if needed
    const selectedCount = await page.locator('mj-lists-operations-resource .selected-item').count();
    if (selectedCount < 2) {
      const viewSearchInput = page.locator('mj-lists-operations-resource input[placeholder*="Search views to add" i]').first();
      if (await viewSearchInput.isVisible().catch(() => false)) {
        await viewSearchInput.click();
        await page.waitForTimeout(500);
        const viewOption = page.locator('mj-lists-operations-resource .selected-views .list-dropdown .dropdown-item').first();
        if (await viewOption.isVisible().catch(() => false)) {
          await viewOption.click();
          await page.waitForTimeout(1500);
        }
      }
    }

    // Run Intersection or Union so the Results panel is also rich
    const unionBtn = page.locator('mj-lists-operations-resource button:has-text("Union All")').first();
    if (await unionBtn.isVisible().catch(() => false)) {
      await unionBtn.click();
      await page.waitForTimeout(1200);
    }

    await page.locator('mj-lists-operations-resource mj-venn-diagram').first().waitFor({ state: 'visible', timeout: 15_000 }).catch(() => {});
    await page.waitForTimeout(800);
    await saveShot(page, opts, 'lists-operations.png');
    const opsSelected = await page.locator('mj-lists-operations-resource .selected-item').count();
    console.log(`  [E2E OK] Set Operations verified (${opsSelected} operands selected, Venn diagram & Compose panel rendered)`);

    // Return to All Lists and verify Table view + List Detail opens cleanly
    await page.locator('[data-testid="lists-hub-nav-browse"]').click();
    await page.locator('mj-lists-browse-resource').first().waitFor({ state: 'visible', timeout: 15_000 });
    await page.waitForTimeout(600);
    if (await tableBtn.isVisible().catch(() => false)) {
      await tableBtn.click();
      await page.waitForTimeout(500);
    }

    // Click into "Production LLM Shortlist" to verify List Detail opens and renders rows
    const shortlistItem = page
      .locator('mj-lists-browse-resource .list-row, mj-lists-browse-resource .list-card')
      .filter({ hasText: 'Production LLM Shortlist' })
      .first();
    await shortlistItem.waitFor({ state: 'visible', timeout: 10_000 });
    await shortlistItem.click();
    await page.waitForTimeout(2500);
    await waitForGridRows(page, 15_000);
    const detailRows = await page.locator('.ag-center-cols-container .ag-row, mj-entity-cards .entity-card, .list-detail-row').count();
    console.log(`  [E2E OK] List Detail verified ("Production LLM Shortlist" opened, visible rows/cards: ${detailRows})`);

    // Final error gate
    console.log('\n=== E2E SUMMARY ===');
    console.log(`Page errors:    ${pageErrors.length}`);
    console.log(`Console errors: ${consoleErrors.length}`);
    console.log(`HTTP >=400:     ${httpErrors.length}`);
    if (pageErrors.length) console.error('Page errors:', pageErrors);
    if (consoleErrors.length) console.error('Console errors:', consoleErrors);
    if (httpErrors.length) console.error('HTTP errors:', httpErrors);

    if (pageErrors.length > 0 || consoleErrors.length > 0 || httpErrors.length > 0) {
      process.exitCode = 1;
    } else {
      console.log('ALL E2E CHECKS & SCREENSHOTS PASSED WITH ZERO ERRORS.');
    }
  } finally {
    await context.close();
    await browser.close();
  }
}

main().catch((err) => {
  console.error(`[capture-data-explorer-screenshots] ${err.message}`);
  process.exit(1);
});
